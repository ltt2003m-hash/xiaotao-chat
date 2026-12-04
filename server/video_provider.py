"""Server-side Image-to-Video (I2V) proxy providers for Xiaotao Muse-style Living Avatar loops.

Supports:
- `apimart`   : APIMart Muse Video Ext (`POST /v1/videos/generations`, `GET /v1/tasks/{task_id}`, model `muse-video-ext`)
- `apimodels` : APIMODELS Muse Video (`POST /v1/video/generations`, `GET /v1/video/generations/{task_id}`, model `muse-video`)
- `apipod`    : APIPod Muse Video I2V (`POST /v1/videos/generations`, `GET /v1/tasks/{task_id}`, model `muse-video-i2v`)
- `custom`    : Any OpenAI-like async video endpoint configured via `XIAOTAO_VIDEO_*` env vars
- `mock`      : Deterministic local dry-run provider for automated tests (zero external network / zero billing)
- `none`      : Disabled when no video API key is configured

Security & privacy invariants:
- `XIAOTAO_VIDEO_API_KEY` is read exclusively from process environment / `server/.env`.
- Credentials are never returned in HTTP responses, capabilities, health checks, or error messages.
- Download proxy only fetches upstream URLs previously recorded for server-tracked task IDs.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import time
import urllib.error
import urllib.parse
import urllib.request
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

VIDEO_SLOTS: tuple[str, ...] = ("idle", "thinking", "speaking", "happy")
VALID_VIDEO_SLOT_SET: frozenset[str] = frozenset(VIDEO_SLOTS)

MAX_IMAGE_DATA_URL_BYTES = 12 * 1024 * 1024  # 12 MiB safety cap
MAX_VIDEO_DOWNLOAD_BYTES = 60 * 1024 * 1024  # 60 MiB safety cap
MAX_TRACKED_TASKS = 128

_BEARER_RE = re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{6,}", re.IGNORECASE)
_SK_RE = re.compile(r"sk-[A-Za-z0-9_\-]{6,}", re.IGNORECASE)

# Minimal valid ftyp+moov MP4 header stub used exclusively by MockVideoProvider in tests.
MOCK_MP4_BYTES = (
    b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom"
    b"\x00\x00\x00\x08free"
    b"\x00\x00\x00\x10mdatXIAOTAO_MOCK"
)

# Carefully crafted locked-camera portrait companion prompts for seamless state loops.
DEFAULT_SLOT_PROMPTS: dict[str, str] = {
    "idle": (
        "Locked-off static portrait camera, same character and background unchanged, "
        "soft natural breathing, gentle eye blinks, subtle warm relaxed smile, "
        "tiny organic hair and shoulder micro-movement, smoothly returning to resting pose. "
        "No camera movement, no scene cuts, no text, no subtitles."
    ),
    "thinking": (
        "Locked-off static portrait camera, same character and background unchanged, "
        "thoughtful contemplative expression, eyes gently glancing slightly upward and to the side, "
        "slight curious head tilt, soft breathing and natural blink, calm quiet mood. "
        "No camera movement, no scene cuts, no text, no subtitles."
    ),
    "speaking": (
        "Locked-off static portrait camera, same character and background unchanged, "
        "warm conversational talking motion, natural subtle lip movement as if speaking softly, "
        "gentle affirming head nods, expressive attentive eyes, soft breathing. "
        "No camera movement, no scene cuts, no text, no subtitles."
    ),
    "happy": (
        "Locked-off static portrait camera, same character and background unchanged, "
        "bright affectionate smile with gentle happy crescent eyes, slight joyful head tilt, "
        "soft warm glow, lively friendly micro-expression returning gently to calm smile. "
        "No camera movement, no scene cuts, no text, no subtitles."
    ),
}

PROVIDER_PRESETS: dict[str, dict[str, Any]] = {
    "muse2api": {
        "base_url": "http://127.0.0.1:18610",
        "submit_path": "/v1/videos",
        "status_path": "/v1/videos/{task_id}",
        "model": "muse-video",
        "image_field": "image_url",
        "size_field": "size",
        "duration_default": 5,
        "duration_min": 5,
        "duration_max": 10,
        "aspect_ratio_default": "9:16",
        "allowed_aspect_ratios": ("9:16", "16:9"),
        "include_resolution": False,
    },
    "apimart": {
        "base_url": "https://api.apimart.ai",
        "submit_path": "/v1/videos/generations",
        "status_path": "/v1/tasks/{task_id}",
        "model": "muse-video-ext",
        "image_field": "image_urls",
        "size_field": "aspect_ratio",
        "duration_default": 4,
        "duration_min": 2,
        "duration_max": 10,
        "aspect_ratio_default": "",  # Omit so APIMart auto-follows portrait reference ratio
        "allowed_aspect_ratios": ("1:1", "16:9", "9:16", "4:3", "3:4", "3:2", "2:3"),
        "include_resolution": True,
    },
    "apimodels": {
        "base_url": "https://api.apimodels.app",
        "submit_path": "/v1/video/generations",
        "status_path": "/v1/video/generations/{task_id}",
        "model": "muse-video",
        "image_field": "image_url",  # First-frame mode: clip starts directly from uploaded portrait
        "size_field": "aspect_ratio",
        "duration_default": 4,       # 4s request outputs a 5s 720p clip at $0.148
        "duration_min": 4,
        "duration_max": 20,
        "aspect_ratio_default": "9:16",
        "allowed_aspect_ratios": ("9:16", "16:9"),
        "include_resolution": True,
    },
    "apipod": {
        "base_url": "https://api.apipod.ai",
        "submit_path": "/v1/videos/generations",
        "status_path": "/v1/tasks/{task_id}",
        "model": "muse-video-i2v",
        "image_field": "image_url",
        "size_field": "aspect_ratio",
        "duration_default": 5,
        "duration_min": 5,
        "duration_max": 10,
        "aspect_ratio_default": "9:16",
        "allowed_aspect_ratios": ("9:16", "16:9", "1:1", "4:3", "3:4"),
        "include_resolution": True,
    },
    "custom": {
        "base_url": "",
        "submit_path": "/v1/videos",
        "status_path": "/v1/videos/{task_id}",
        "model": "muse-video",
        "image_field": "image_url",
        "size_field": "size",
        "duration_default": 5,
        "duration_min": 2,
        "duration_max": 20,
        "aspect_ratio_default": "9:16",
        "allowed_aspect_ratios": ("9:16", "16:9", "1:1", "4:3", "3:4", "3:2", "2:3"),
        "include_resolution": False,
    },
}


class VideoProviderError(RuntimeError):
    """Structured error raised by server-side video generation providers."""

    def __init__(
        self,
        message: str,
        *,
        status: int = 502,
        code: str = "video_error",
        reason: str = "request_failed",
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.reason = reason


@dataclass
class TrackedVideoTask:
    task_id: str
    slot: str
    provider: str
    model: str
    status: str = "queued"
    progress: int = 0
    video_url: str = ""
    error: str = ""
    created_at: float = field(default_factory=time.time)
    updated_at: float = field(default_factory=time.time)
    content_type: str = "video/mp4"


def sanitize_video_error(text: str, api_key: str = "") -> str:
    """Scrub API keys and bearer tokens from any outbound error text."""
    cleaned = str(text or "")
    if api_key and len(api_key) >= 6:
        cleaned = cleaned.replace(api_key, "[REDACTED]")
    cleaned = _BEARER_RE.sub("Bearer [REDACTED]", cleaned)
    cleaned = _SK_RE.sub("[REDACTED]", cleaned)
    return cleaned


def build_slot_prompt(slot: str, *, custom_prompt: str = "", character_name: str = "") -> str:
    """Build a steady-camera companion loop prompt for the given avatar state slot."""
    clean_custom = (custom_prompt or "").strip()
    if clean_custom:
        return clean_custom[:2000]
    base = DEFAULT_SLOT_PROMPTS.get(slot, DEFAULT_SLOT_PROMPTS["idle"])
    clean_name = (character_name or "").strip()
    if clean_name:
        return f"Portrait of {clean_name}. {base}"
    return base


def _first_nonempty_str(*candidates: Any) -> str:
    for item in candidates:
        if isinstance(item, str) and item.strip():
            return item.strip()
        if isinstance(item, list):
            for sub in item:
                if isinstance(sub, str) and sub.strip():
                    return sub.strip()
    return ""


def extract_task_id(payload: Any) -> str:
    """Extract async task ID across APIMart, APIMODELS, APIPod, and OpenAI-style responses."""
    if not isinstance(payload, dict):
        return ""
    data = payload.get("data")
    data0 = data[0] if isinstance(data, list) and data and isinstance(data[0], dict) else {}
    data_dict = data if isinstance(data, dict) else {}
    task_dict = payload.get("task") if isinstance(payload.get("task"), dict) else {}
    return _first_nonempty_str(
        data0.get("task_id"),
        data0.get("id"),
        data_dict.get("task_id"),
        data_dict.get("id"),
        task_dict.get("task_id"),
        task_dict.get("id"),
        payload.get("task_id"),
        payload.get("taskId"),
        payload.get("id"),
    )


def normalize_task_status(raw_status: Any) -> str:
    """Normalize upstream task status values into queued | processing | completed | failed."""
    s = str(raw_status or "").strip().lower()
    if s in {"completed", "succeeded", "succeed", "success", "done", "finished"}:
        return "completed"
    if s in {"failed", "failure", "error", "errored", "cancelled", "canceled", "rejected", "expired"}:
        return "failed"
    if s in {"processing", "running", "in_progress", "generating", "rendering"}:
        return "processing"
    return "queued"


def _is_local_or_lan_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(url).hostname or "").strip().lower()
    except Exception:
        return False
    if not host:
        return False
    if host in {"localhost", "::1"} or host.endswith(".local") or host.endswith(".lan"):
        return True
    if host.startswith(("127.", "10.", "192.168.")):
        return True
    if host.startswith("172."):
        parts = host.split(".")
        if len(parts) == 4 and parts[1].isdigit() and 16 <= int(parts[1]) <= 31:
            return True
    return False


def _join_api_url(base_url: str, path: str) -> str:
    base = (base_url or "").strip().rstrip("/")
    rel = path if path.startswith("/") else f"/{path}"
    if base.lower().endswith("/v1") and rel.lower().startswith("/v1/"):
        base = base[:-3]
    return f"{base}{rel}"


def extract_video_url(payload: Any, *, base_url: str = "") -> str:
    """Extract finished MP4/WebM URL from muse2api, APIMart, APIMODELS, APIPod, or generic task JSON."""
    if not isinstance(payload, dict):
        return ""
    raw_data = payload.get("data")
    data = raw_data if isinstance(raw_data, dict) else (
        raw_data[0] if isinstance(raw_data, list) and raw_data and isinstance(raw_data[0], dict) else {}
    )
    raw_result = data.get("result") if "result" in data else payload.get("result")
    result = raw_result if isinstance(raw_result, dict) else (
        raw_result[0] if isinstance(raw_result, list) and raw_result and isinstance(raw_result[0], dict) else {}
    )
    raw_output = data.get("output") if "output" in data else payload.get("output")
    output = raw_output if isinstance(raw_output, dict) else (
        raw_output[0] if isinstance(raw_output, list) and raw_output and isinstance(raw_output[0], dict) else {}
    )
    video_obj = data.get("video") if isinstance(data.get("video"), dict) else (
        payload.get("video") if isinstance(payload.get("video"), dict) else {}
    )

    videos_candidates: list[Any] = []
    if isinstance(raw_data, list) and raw_data and isinstance(raw_data[0], str):
        videos_candidates.append(raw_data[0])
    if isinstance(raw_output, str):
        videos_candidates.append(raw_output)

    for container in (result, data, output, video_obj, payload):
        for list_key in ("videos", "data", "files", "assets", "media"):
            items = container.get(list_key)
            if isinstance(items, list) and items:
                first = items[0]
                if isinstance(first, dict):
                    videos_candidates.extend(
                        [first.get("url"), first.get("video_url"), first.get("download_url"), first.get("media_url")]
                    )
                elif isinstance(first, str):
                    videos_candidates.append(first)
        videos_candidates.extend(
            [
                container.get("video_url"),
                container.get("videoUrl"),
                container.get("download_url"),
                container.get("media_url"),
                container.get("file_url"),
                container.get("url"),
            ]
        )

    url = _first_nonempty_str(*videos_candidates)
    if url.startswith(("http://", "https://")):
        return url
    if url.startswith("/") and base_url:
        parsed = urllib.parse.urlparse(base_url)
        if parsed.scheme in {"http", "https"} and parsed.netloc:
            return urllib.parse.urljoin(f"{parsed.scheme}://{parsed.netloc}", url)
    return ""


def extract_error_message(payload: Any) -> str:
    """Extract human-readable error message from upstream JSON response."""
    if not isinstance(payload, dict):
        return ""
    data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
    for container in (data, payload):
        err = container.get("error")
        if isinstance(err, dict):
            msg = _first_nonempty_str(err.get("message"), err.get("msg"), err.get("detail"), err.get("code"))
            if msg:
                return msg
        elif isinstance(err, str) and err.strip():
            return err.strip()
        msg = _first_nonempty_str(container.get("error_message"), container.get("message"), container.get("msg"))
        if msg and container.get("status") not in {"completed", "succeeded", "processing", "queued", "pending"}:
            return msg
    return ""


def extract_progress(payload: Any, status: str) -> int:
    if status == "completed":
        return 100
    if isinstance(payload, dict):
        data = payload.get("data") if isinstance(payload.get("data"), dict) else {}
        for candidate in (data.get("progress"), payload.get("progress")):
            if isinstance(candidate, (int, float)):
                val = int(candidate * 100) if 0 < candidate <= 1 else int(candidate)
                return max(0, min(99, val))
    return 45 if status == "processing" else 10


def _validate_http_url(url: str) -> str:
    cleaned = (url or "").strip()
    parsed = urllib.parse.urlparse(cleaned)
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        raise VideoProviderError("无效的视频服务地址（仅支持 http/https URL）", status=400, code="invalid_url")
    return cleaned


class BaseVideoProvider(ABC):
    name: str = "none"
    model: str = ""
    enabled: bool = False

    def __init__(self) -> None:
        self._tasks: dict[str, TrackedVideoTask] = {}

    def _remember_task(self, task: TrackedVideoTask) -> None:
        self._tasks[task.task_id] = task
        if len(self._tasks) > MAX_TRACKED_TASKS:
            oldest = sorted(self._tasks.values(), key=lambda t: t.created_at)[: len(self._tasks) - MAX_TRACKED_TASKS]
            for item in oldest:
                self._tasks.pop(item.task_id, None)

    def get_tracked_task(self, task_id: str) -> TrackedVideoTask | None:
        return self._tasks.get(task_id)

    @abstractmethod
    async def submit_generation(
        self,
        *,
        slot: str,
        image_data_url: str,
        prompt: str = "",
        character_name: str = "",
        duration: int | None = None,
        aspect_ratio: str | None = None,
    ) -> TrackedVideoTask:
        raise NotImplementedError

    @abstractmethod
    async def poll_task(self, task_id: str) -> TrackedVideoTask:
        raise NotImplementedError

    @abstractmethod
    async def download_video(self, task_id: str) -> tuple[bytes, str]:
        raise NotImplementedError


class DisabledVideoProvider(BaseVideoProvider):
    name = "none"
    model = ""
    enabled = False

    async def submit_generation(self, **kwargs: Any) -> TrackedVideoTask:
        raise VideoProviderError(
            "本机后端尚未配置图生视频 API Key。请在 server/.env 填写 XIAOTAO_VIDEO_PROVIDER 与 XIAOTAO_VIDEO_API_KEY 后重启后端。",
            status=503,
            code="video_not_configured",
            reason="not_configured",
        )

    async def poll_task(self, task_id: str) -> TrackedVideoTask:
        raise VideoProviderError("图生视频服务未配置", status=503, code="video_not_configured")

    async def download_video(self, task_id: str) -> tuple[bytes, str]:
        raise VideoProviderError("图生视频服务未配置", status=503, code="video_not_configured")


class MockVideoProvider(BaseVideoProvider):
    """Deterministic zero-cost mock provider for automated tests & local dry-runs."""

    name = "mock"
    model = "mock-muse-video"
    enabled = True

    def __init__(self, *, polls_until_done: int = 1) -> None:
        super().__init__()
        self._polls_until_done = max(0, int(polls_until_done))
        self._poll_counts: dict[str, int] = {}

    async def submit_generation(
        self,
        *,
        slot: str,
        image_data_url: str,
        prompt: str = "",
        character_name: str = "",
        duration: int | None = None,
        aspect_ratio: str | None = None,
    ) -> TrackedVideoTask:
        if slot not in VALID_VIDEO_SLOT_SET:
            raise VideoProviderError(f"不支持的视频槽位：{slot}", status=400, code="invalid_slot")
        if not image_data_url or not image_data_url.strip():
            raise VideoProviderError("缺少角色图片数据", status=400, code="missing_image")

        task_id = f"mock_vid_{slot}_{uuid.uuid4().hex[:10]}"
        task = TrackedVideoTask(
            task_id=task_id,
            slot=slot,
            provider=self.name,
            model=self.model,
            status="queued",
            progress=15,
            video_url=f"mock://video/{task_id}.mp4",
        )
        self._poll_counts[task_id] = 0
        self._remember_task(task)
        return task

    async def poll_task(self, task_id: str) -> TrackedVideoTask:
        task = self.get_tracked_task(task_id)
        if not task:
            raise VideoProviderError("未找到对应的视频生成任务", status=404, code="task_not_found")
        count = self._poll_counts.get(task_id, 0) + 1
        self._poll_counts[task_id] = count
        if count >= self._polls_until_done:
            task.status = "completed"
            task.progress = 100
        else:
            task.status = "processing"
            task.progress = 55
        task.updated_at = time.time()
        return task

    async def download_video(self, task_id: str) -> tuple[bytes, str]:
        task = self.get_tracked_task(task_id)
        if not task:
            raise VideoProviderError("未找到对应的视频生成任务", status=404, code="task_not_found")
        if task.status != "completed":
            raise VideoProviderError("视频仍在生成中，请稍候再试", status=409, code="task_not_ready")
        return MOCK_MP4_BYTES, "video/mp4"


class MuseVideoHttpProvider(BaseVideoProvider):
    """HTTP async proxy for muse2api / APIMart / APIMODELS / APIPod / Custom Muse Video endpoints."""

    def __init__(
        self,
        *,
        provider_name: str,
        api_key: str,
        base_url: str,
        submit_path: str,
        status_path: str,
        model: str,
        image_field: str = "image_url",
        size_field: str = "aspect_ratio",
        duration_default: int = 4,
        duration_min: int = 2,
        duration_max: int = 20,
        aspect_ratio_default: str = "9:16",
        allowed_aspect_ratios: tuple[str, ...] = ("9:16", "16:9"),
        include_resolution: bool = True,
        timeout_sec: float = 45.0,
    ) -> None:
        super().__init__()
        self.name = provider_name
        self._api_key = (api_key or "").strip()
        self.base_url = _validate_http_url(base_url).rstrip("/")
        self.submit_path = submit_path if submit_path.startswith("/") else f"/{submit_path}"
        self.status_path = status_path if status_path.startswith("/") else f"/{status_path}"
        self.model = model.strip()
        self.image_field = image_field.strip() or "image_url"
        self.size_field = size_field.strip() or "aspect_ratio"
        self.duration_default = int(duration_default)
        self.duration_min = int(duration_min)
        self.duration_max = int(duration_max)
        self.aspect_ratio_default = (aspect_ratio_default or "").strip()
        self.allowed_aspect_ratios = allowed_aspect_ratios
        self.include_resolution = bool(include_resolution)
        self.timeout_sec = float(timeout_sec)
        self.enabled = bool(self.base_url and self.model and (self._api_key or _is_local_or_lan_url(self.base_url)))

    def resolve_submit_url(self) -> str:
        return _join_api_url(self.base_url, self.submit_path)

    def resolve_status_url(self, task_id: str) -> str:
        safe_id = urllib.parse.quote(task_id, safe="")
        return _join_api_url(self.base_url, self.status_path.format(task_id=safe_id))

    def build_submit_payload(
        self,
        *,
        slot: str,
        image_data_url: str,
        prompt: str = "",
        character_name: str = "",
        duration: int | None = None,
        aspect_ratio: str | None = None,
    ) -> dict[str, Any]:
        """Construct provider-compliant JSON request body (never sets forbidden audio:false)."""
        resolved_prompt = build_slot_prompt(slot, custom_prompt=prompt, character_name=character_name)
        raw_dur = self.duration_default if duration is None else int(duration)
        clamped_dur = max(self.duration_min, min(self.duration_max, raw_dur))

        body: dict[str, Any] = {
            "model": self.model,
            "prompt": resolved_prompt,
            "duration": clamped_dur,
        }
        if self.include_resolution:
            body["resolution"] = "720p"

        if self.image_field in {"image_urls", "images", "reference_image_urls"}:
            body[self.image_field] = [image_data_url]
        else:
            body[self.image_field] = image_data_url

        req_ratio = (aspect_ratio or "").strip() or self.aspect_ratio_default
        if req_ratio:
            if self.allowed_aspect_ratios and req_ratio not in self.allowed_aspect_ratios:
                req_ratio = self.aspect_ratio_default or self.allowed_aspect_ratios[0]
            if req_ratio:
                body[self.size_field] = req_ratio

        return body

    async def _http_json(
        self,
        method: str,
        url: str,
        *,
        json_body: dict[str, Any] | None = None,
        extra_headers: dict[str, str] | None = None,
    ) -> tuple[int, Any]:
        headers = {
            "Accept": "application/json",
        }
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"
        if json_body is not None:
            headers["Content-Type"] = "application/json"
        if extra_headers:
            headers.update(extra_headers)

        try:
            import httpx  # type: ignore

            async with httpx.AsyncClient(timeout=self.timeout_sec, follow_redirects=True) as client:
                resp = await client.request(method, url, headers=headers, json=json_body)
                try:
                    data = resp.json()
                except Exception:
                    data = {"raw": resp.text[:400]}
                return resp.status_code, data
        except ImportError:
            pass
        except Exception as exc:
            raise VideoProviderError(
                sanitize_video_error(f"连接图生视频上游接口失败：{exc}", self._api_key),
                status=502,
                code="upstream_unreachable",
            ) from exc

        def _sync_req() -> tuple[int, Any]:
            encoded = json.dumps(json_body, ensure_ascii=False).encode("utf-8") if json_body is not None else None
            req = urllib.request.Request(url, data=encoded, headers=headers, method=method)
            try:
                with urllib.request.urlopen(req, timeout=self.timeout_sec) as resp:
                    raw = resp.read().decode("utf-8", errors="replace")
                    try:
                        return resp.status, json.loads(raw)
                    except Exception:
                        return resp.status, {"raw": raw[:400]}
            except urllib.error.HTTPError as err:
                raw = err.read().decode("utf-8", errors="replace")
                try:
                    return err.code, json.loads(raw)
                except Exception:
                    return err.code, {"raw": raw[:400]}
            except Exception as exc:
                raise VideoProviderError(
                    sanitize_video_error(f"连接图生视频上游接口失败：{exc}", self._api_key),
                    status=502,
                    code="upstream_unreachable",
                ) from exc

        return await asyncio.to_thread(_sync_req)

    async def _http_bytes(self, url: str) -> tuple[bytes, str]:
        safe_url = _validate_http_url(url)
        dl_headers: dict[str, str] = {}
        try:
            if self._api_key and urllib.parse.urlparse(safe_url).netloc == urllib.parse.urlparse(self.base_url).netloc:
                dl_headers["Authorization"] = f"Bearer {self._api_key}"
        except Exception:
            pass

        try:
            import httpx  # type: ignore

            async with httpx.AsyncClient(timeout=max(60.0, self.timeout_sec), follow_redirects=True) as client:
                resp = await client.get(safe_url, headers=dl_headers)
                if resp.status_code >= 400:
                    raise VideoProviderError(
                        sanitize_video_error(f"下载生成视频失败（HTTP {resp.status_code}）", self._api_key),
                        status=502,
                        code="download_failed",
                    )
                content = resp.content
                if len(content) > MAX_VIDEO_DOWNLOAD_BYTES:
                    raise VideoProviderError("生成的视频文件超过 60MB 限制", status=413, code="video_too_large")
                ctype = resp.headers.get("content-type", "video/mp4").split(";")[0].strip() or "video/mp4"
                return content, ctype
        except ImportError:
            pass
        except VideoProviderError:
            raise
        except Exception as exc:
            raise VideoProviderError(
                sanitize_video_error(f"下载生成视频失败：{exc}", self._api_key),
                status=502,
                code="download_failed",
            ) from exc

        def _sync_download() -> tuple[bytes, str]:
            req = urllib.request.Request(safe_url, headers=dl_headers, method="GET")
            try:
                with urllib.request.urlopen(req, timeout=max(60.0, self.timeout_sec)) as resp:
                    data = resp.read(MAX_VIDEO_DOWNLOAD_BYTES + 1)
                    if len(data) > MAX_VIDEO_DOWNLOAD_BYTES:
                        raise VideoProviderError("生成的视频文件超过 60MB 限制", status=413, code="video_too_large")
                    ctype = resp.headers.get_content_type() or "video/mp4"
                    return data, ctype
            except VideoProviderError:
                raise
            except Exception as exc:
                raise VideoProviderError(
                    sanitize_video_error(f"下载生成视频失败：{exc}", self._api_key),
                    status=502,
                    code="download_failed",
                ) from exc

        return await asyncio.to_thread(_sync_download)

    async def submit_generation(
        self,
        *,
        slot: str,
        image_data_url: str,
        prompt: str = "",
        character_name: str = "",
        duration: int | None = None,
        aspect_ratio: str | None = None,
    ) -> TrackedVideoTask:
        if slot not in VALID_VIDEO_SLOT_SET:
            raise VideoProviderError(f"不支持的视频槽位：{slot}", status=400, code="invalid_slot")
        img = (image_data_url or "").strip()
        if not img:
            raise VideoProviderError("请先为角色上传一张清晰图片", status=400, code="missing_image")
        if len(img.encode("utf-8")) > MAX_IMAGE_DATA_URL_BYTES:
            raise VideoProviderError("图片体积超过 12MB 限制，请先压缩后再试", status=413, code="image_too_large")

        payload = self.build_submit_payload(
            slot=slot,
            image_data_url=img,
            prompt=prompt,
            character_name=character_name,
            duration=duration,
            aspect_ratio=aspect_ratio,
        )
        submit_url = self.resolve_submit_url()
        status_code, data = await self._http_json(
            "POST",
            submit_url,
            json_body=payload,
            extra_headers={"Idempotency-Key": str(uuid.uuid4())},
        )
        if status_code >= 400:
            upstream_msg = extract_error_message(data) or (data.get("raw") if isinstance(data, dict) else "")
            raise VideoProviderError(
                sanitize_video_error(
                    f"图生视频任务提交失败（HTTP {status_code}）：{upstream_msg or '请检查 API Key、余额或模型名称'}",
                    self._api_key,
                ),
                status=502 if status_code >= 500 else status_code,
                code="upstream_submit_failed",
            )

        task_id = extract_task_id(data)
        if not task_id:
            raise VideoProviderError(
                sanitize_video_error("上游接口未返回有效的 task_id，请核对 XIAOTAO_VIDEO_PROVIDER 配置", self._api_key),
                status=502,
                code="missing_task_id",
            )

        initial_status = normalize_task_status(
            (data.get("data")[0].get("status") if isinstance(data.get("data"), list) and data.get("data") and isinstance(data["data"][0], dict) else None)
            or (data.get("data").get("status") if isinstance(data.get("data"), dict) else None)
            or data.get("status")
            or "queued"
        )
        video_url = extract_video_url(data, base_url=self.base_url)
        task = TrackedVideoTask(
            task_id=task_id,
            slot=slot,
            provider=self.name,
            model=self.model,
            status="completed" if video_url else initial_status,
            progress=100 if video_url else 10,
            video_url=video_url,
        )
        self._remember_task(task)
        return task

    async def poll_task(self, task_id: str) -> TrackedVideoTask:
        clean_id = (task_id or "").strip()
        if not clean_id:
            raise VideoProviderError("缺少 task_id", status=400, code="missing_task_id")

        tracked = self.get_tracked_task(clean_id)
        if tracked and tracked.status == "completed" and tracked.video_url:
            return tracked

        safe_id = urllib.parse.quote(clean_id, safe="")
        status_url = self.resolve_status_url(clean_id)
        status_code, data = await self._http_json("GET", status_url)

        # Compatibility fallback if /v1/video/generations/{id} returns 404
        if status_code == 404 and "/tasks/" not in self.status_path:
            fallback_url = _join_api_url(self.base_url, f"/v1/tasks/{safe_id}")
            status_code, data = await self._http_json("GET", fallback_url)

        if status_code >= 400:
            upstream_msg = extract_error_message(data) or (data.get("raw") if isinstance(data, dict) else "")
            raise VideoProviderError(
                sanitize_video_error(
                    f"查询视频任务失败（HTTP {status_code}）：{upstream_msg or '上游服务返回错误'}",
                    self._api_key,
                ),
                status=502 if status_code >= 500 else status_code,
                code="upstream_poll_failed",
            )

        data_dict = data.get("data") if isinstance(data, dict) and isinstance(data.get("data"), dict) else {}
        raw_status = data_dict.get("status") or (data.get("status") if isinstance(data, dict) else "")
        norm_status = normalize_task_status(raw_status)
        video_url = extract_video_url(data, base_url=self.base_url)
        err_msg = ""
        if norm_status == "failed":
            err_msg = sanitize_video_error(extract_error_message(data) or "上游视频生成失败（不扣费，可重试）", self._api_key)
        elif video_url:
            norm_status = "completed"

        if tracked is None:
            tracked = TrackedVideoTask(
                task_id=clean_id,
                slot="idle",
                provider=self.name,
                model=self.model,
            )
        tracked.status = norm_status
        tracked.progress = extract_progress(data, norm_status)
        if video_url:
            tracked.video_url = video_url
        tracked.error = err_msg
        tracked.updated_at = time.time()
        self._remember_task(tracked)
        return tracked

    async def download_video(self, task_id: str) -> tuple[bytes, str]:
        tracked = self.get_tracked_task(task_id)
        if not tracked or not tracked.video_url:
            tracked = await self.poll_task(task_id)
        if tracked.status != "completed" or not tracked.video_url:
            raise VideoProviderError("视频尚未生成完成", status=409, code="task_not_ready")
        data, content_type = await self._http_bytes(tracked.video_url)
        tracked.content_type = content_type
        return data, content_type


def create_video_provider_from_env() -> BaseVideoProvider:
    """Instantiate configured server-side Muse Video I2V provider from environment / server/.env."""
    provider_name = (os.getenv("XIAOTAO_VIDEO_PROVIDER", "") or "").strip().lower()
    api_key = (os.getenv("XIAOTAO_VIDEO_API_KEY", "") or "").strip()
    raw_base_env = (os.getenv("XIAOTAO_VIDEO_BASE_URL", "") or "").strip()

    if provider_name == "mock":
        return MockVideoProvider()

    if not provider_name or provider_name == "none":
        if not api_key and not (raw_base_env and _is_local_or_lan_url(raw_base_env)):
            return DisabledVideoProvider()
        raw_base_low = raw_base_env.lower()
        if "apimodels" in raw_base_low:
            provider_name = "apimodels"
        elif "apipod" in raw_base_low:
            provider_name = "apipod"
        elif raw_base_env and _is_local_or_lan_url(raw_base_env):
            provider_name = "muse2api"
        else:
            provider_name = "apimart"

    preset = PROVIDER_PRESETS.get(provider_name, PROVIDER_PRESETS["custom"])
    base_url = raw_base_env or str(preset["base_url"]).strip()
    if not base_url:
        return DisabledVideoProvider()

    if not api_key and not _is_local_or_lan_url(base_url):
        return DisabledVideoProvider()

    submit_path = (os.getenv("XIAOTAO_VIDEO_SUBMIT_PATH", "") or preset["submit_path"]).strip()
    status_path = (os.getenv("XIAOTAO_VIDEO_STATUS_PATH", "") or preset["status_path"]).strip()
    model = (os.getenv("XIAOTAO_VIDEO_MODEL", "") or preset["model"]).strip()
    image_field = (os.getenv("XIAOTAO_VIDEO_IMAGE_FIELD", "") or preset["image_field"]).strip()
    size_field = (os.getenv("XIAOTAO_VIDEO_SIZE_FIELD", "") or preset.get("size_field") or "aspect_ratio").strip()

    raw_dur = (os.getenv("XIAOTAO_VIDEO_DURATION", "") or "").strip()
    try:
        dur_default = int(raw_dur) if raw_dur else int(preset["duration_default"])
    except ValueError:
        dur_default = int(preset["duration_default"])

    aspect_default = os.getenv("XIAOTAO_VIDEO_ASPECT_RATIO")
    if aspect_default is None:
        aspect_default = str(preset["aspect_ratio_default"])
    else:
        aspect_default = aspect_default.strip()

    return MuseVideoHttpProvider(
        provider_name=provider_name,
        api_key=api_key,
        base_url=base_url,
        submit_path=submit_path,
        status_path=status_path,
        model=model,
        image_field=image_field,
        size_field=size_field,
        duration_default=dur_default,
        duration_min=int(preset["duration_min"]),
        duration_max=int(preset["duration_max"]),
        aspect_ratio_default=aspect_default,
        allowed_aspect_ratios=tuple(preset["allowed_aspect_ratios"]),
        include_resolution=bool(preset["include_resolution"]),
    )
