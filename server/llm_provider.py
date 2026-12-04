"""Pluggable streaming LLM providers for Xiaotao V3 gateway.

Supports:
- `openai_compat` (default): DeepSeek API (`https://api.deepseek.com/chat/completions`),
  local Ollama (`http://127.0.0.1:11434/v1/chat/completions`), or any OpenAI-compatible SSE endpoint.
  Automatically sets `reasoning_effort: "none"` for `deepseek-flash` and `deepseek-v4-pro`.
- `ollama`: Convenience preset for local Ollama OpenAI-compatible endpoint.
- `mock`: Deterministic streaming mock with configurable delay and `[mood:towel]`/`[mood:soft]`/`[mood:idle]` outputs.

All providers strictly respect `asyncio.CancelledError` for millisecond-level barge-in interruption.
"""

from __future__ import annotations

import asyncio
import json
import os
import re
import threading
import urllib.error
import urllib.parse
import urllib.request
from abc import ABC, abstractmethod
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

DEFAULT_DEEPSEEK_API_URL = "https://api.deepseek.com/chat/completions"
DEFAULT_OLLAMA_API_URL = "http://127.0.0.1:11434/v1/chat/completions"
DEFAULT_MODEL = "deepseek-flash"
DEFAULT_OLLAMA_MODEL = "qwen2.5:7b"

REASONING_EFFORT_NONE_MODELS = frozenset({"deepseek-flash", "deepseek-v4-pro"})


def load_env_file(env_path: Path | None = None) -> None:
    """Load key=value pairs from `server/.env` without overwriting existing env vars."""
    target = env_path or (Path(__file__).resolve().parent / ".env")
    if not target.is_file():
        return
    try:
        from dotenv import load_dotenv  # type: ignore

        load_dotenv(dotenv_path=target, override=False)
        return
    except ImportError:
        pass

    try:
        for raw_line in target.read_text(encoding="utf-8").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, value = line.split("=", 1)
            key = key.strip()
            value = value.strip()
            if len(value) >= 2 and value[0] == value[-1] and value[0] in {"'", '"'}:
                value = value[1:-1]
            if key and key not in os.environ:
                os.environ[key] = value
    except OSError:
        pass


class LLMProviderError(RuntimeError):
    """Structured error raised by LLM providers."""

    def __init__(
        self,
        message: str,
        *,
        status: int | None = None,
        code: str = "model_error",
        reason: str = "request_failed",
    ) -> None:
        super().__init__(message)
        self.message = message
        self.status = status
        self.code = code
        self.reason = reason


_SECRET_BEARER_RE = re.compile(r"Bearer\s+[A-Za-z0-9._~+/=-]{6,}", re.IGNORECASE)
_SECRET_SK_RE = re.compile(r"sk-[A-Za-z0-9_-]{6,}", re.IGNORECASE)
_SCHEME_WITH_SLASHES_RE = re.compile(r"^[a-z][a-z0-9+.-]*://", re.IGNORECASE)
_NON_HTTP_BARE_SCHEME_RE = re.compile(
    r"^(javascript|data|vbscript|mailto|blob|about|file|ftp|ws|wss):",
    re.IGNORECASE,
)
_LOCAL_HOST_PREFIX_RE = re.compile(
    r"^(localhost|127\.0\.0\.1|\[::1\]|::1|0\.0\.0\.0|host\.docker\.internal)(:\d+)?(/|$)",
    re.IGNORECASE,
)


def _redact_secret_text(text: str) -> str:
    if not text:
        return ""
    redacted = _SECRET_BEARER_RE.sub("[REDACTED]", text)
    return _SECRET_SK_RE.sub("[REDACTED]", redacted)


def format_http_error(status: int, detail: str = "") -> str:
    clean = _redact_secret_text((detail or "").strip())
    if status == 401:
        return "服务端 LLM API Key 无效或已过期，请检查 .env 中的配置。"
    if status == 402:
        return "模型账户余额不足，请先充值或切换本地 Ollama。"
    if status == 429:
        return "请求过于频繁或触发限流，请稍等几秒再试。"
    if status in (400, 404):
        return f"接口返回错误 ({status})：{clean or '模型名称或参数不受支持。'}"
    return f"模型请求失败 ({status})：{clean or '请稍后重试。'}"


def _is_local_url(url: str) -> bool:
    try:
        host = (urllib.parse.urlparse(url).hostname or "").lower()
        return (
            host in {"127.0.0.1", "localhost", "::1", "0.0.0.0", "host.docker.internal"}
            or host.endswith(".localhost")
        )
    except Exception:
        return False


def _effective_port(parsed: urllib.parse.ParseResult) -> int | None:
    if parsed.port is not None:
        return parsed.port
    scheme = parsed.scheme.lower()
    if scheme == "https":
        return 443
    if scheme == "http":
        return 80
    return None


def _same_origin(url_a: str, url_b: str) -> bool:
    if not url_a or not url_b:
        return False
    try:
        pa = urllib.parse.urlparse(url_a)
        pb = urllib.parse.urlparse(url_b)
        if not pa.scheme or not pa.netloc or not pb.scheme or not pb.netloc:
            return False
        return (
            pa.scheme.lower(),
            (pa.hostname or "").lower(),
            _effective_port(pa),
        ) == (
            pb.scheme.lower(),
            (pb.hostname or "").lower(),
            _effective_port(pb),
        )
    except Exception:
        return False


def normalize_chat_completions_url(raw_url: str) -> str:
    """Normalize an OpenAI-compatible base URL into a full /chat/completions endpoint."""
    trimmed = (raw_url or "").strip()
    if not trimmed or any(ch.isspace() for ch in trimmed):
        return ""
    if re.match(r"^https?://", trimmed, re.IGNORECASE):
        pass
    elif _SCHEME_WITH_SLASHES_RE.match(trimmed):
        return ""
    elif _NON_HTTP_BARE_SCHEME_RE.match(trimmed):
        return ""
    else:
        if _LOCAL_HOST_PREFIX_RE.match(trimmed):
            trimmed = f"http://{trimmed}"
        else:
            trimmed = f"https://{trimmed}"
    try:
        parsed = urllib.parse.urlparse(trimmed)
        if parsed.scheme.lower() not in {"http", "https"} or not parsed.netloc:
            return ""
        host = (parsed.hostname or "").lower()
        if not host:
            return ""
        port = parsed.port
        if port is not None and not (1 <= port <= 65535):
            return ""
        clean_path = (parsed.path or "").rstrip("/")
        if clean_path.lower().endswith("/chat/completions"):
            next_path = clean_path
        elif not clean_path:
            next_path = "/chat/completions" if host == "api.deepseek.com" else "/v1/chat/completions"
        else:
            next_path = f"{clean_path}/chat/completions"
        return urllib.parse.urlunparse(parsed._replace(path=next_path))
    except Exception:
        return ""


def messages_contain_image(messages: list[dict[str, Any]]) -> bool:
    """Return True if any chat message carries a non-empty image_url content part."""
    if not isinstance(messages, list):
        return False
    for msg in messages:
        if not isinstance(msg, dict):
            continue
        content = msg.get("content")
        if not isinstance(content, list):
            continue
        for part in content:
            if not isinstance(part, dict):
                continue
            if part.get("type") == "image_url" or "image_url" in part:
                img = part.get("image_url")
                url = img.get("url") if isinstance(img, dict) else img
                if isinstance(url, str) and url.strip():
                    return True
    return False


def _extract_sse_delta(raw_line: str) -> str | None:
    line = raw_line.strip()
    if not line or not line.startswith("data:"):
        return None
    data_str = line[5:].strip()
    if not data_str or data_str == "[DONE]":
        return None
    try:
        parsed = json.loads(data_str)
        choices = parsed.get("choices")
        if isinstance(choices, list) and choices:
            delta = choices[0].get("delta") or {}
            content = delta.get("content")
            if isinstance(content, str) and content:
                return content
    except json.JSONDecodeError:
        return None
    return None


class BaseLLMProvider(ABC):
    name: str = "base"

    @property
    @abstractmethod
    def default_model(self) -> str:
        raise NotImplementedError

    @property
    @abstractmethod
    def is_configured(self) -> bool:
        raise NotImplementedError

    @abstractmethod
    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
    ) -> AsyncIterator[str]:
        raise NotImplementedError


class OpenAICompatLLMProvider(BaseLLMProvider):
    """OpenAI-compatible SSE streaming provider (DeepSeek API, local Ollama, vLLM, etc.)."""

    def __init__(
        self,
        *,
        base_url: str = DEFAULT_DEEPSEEK_API_URL,
        api_key: str = "",
        default_model: str = DEFAULT_MODEL,
        vision_base_url: str = "",
        vision_api_key: str = "",
        vision_model: str = "",
        timeout_sec: float = 45.0,
        provider_name: str = "openai_compat",
    ) -> None:
        self.name = provider_name
        self._base_url = normalize_chat_completions_url(base_url) or DEFAULT_DEEPSEEK_API_URL
        self._api_key = api_key.strip()
        self._default_model = default_model.strip() or DEFAULT_MODEL
        self._vision_base_url = (
            normalize_chat_completions_url(vision_base_url) if vision_base_url.strip() else ""
        )
        self._vision_api_key = vision_api_key.strip()
        self._vision_model = vision_model.strip()
        self._timeout_sec = max(5.0, float(timeout_sec))

    @property
    def default_model(self) -> str:
        return self._default_model

    @property
    def is_configured(self) -> bool:
        return bool(self._api_key) or _is_local_url(self._base_url)

    def _resolve_vision_key(self, target_url: str) -> str:
        if self._vision_api_key:
            return self._vision_api_key
        if not self._vision_base_url or _same_origin(target_url, self._base_url):
            return self._api_key
        return ""

    @property
    def vision_configured(self) -> bool:
        if not (self._vision_model or self._vision_base_url):
            return False
        target_url = self._vision_base_url or self._base_url
        target_key = self._resolve_vision_key(target_url)
        return bool(target_key) or _is_local_url(target_url)

    def resolve_target(
        self,
        messages: list[dict[str, Any]],
        model: str | None = None,
    ) -> tuple[str, str, str, bool]:
        """Resolve (target_url, target_api_key, target_model, is_vision_route) for a request."""
        if messages_contain_image(messages) and (self._vision_model or self._vision_base_url):
            target_url = self._vision_base_url or self._base_url
            target_key = self._resolve_vision_key(target_url)
            target_model = self._vision_model or (model or "").strip() or self._default_model
            return target_url, target_key, target_model, True
        target_model = (model or "").strip() or self._default_model
        return self._base_url, self._api_key, target_model, False

    def _build_payload(self, messages: list[dict[str, Any]], model: str | None) -> dict[str, Any]:
        resolved_model = (model or "").strip() or self._default_model
        payload: dict[str, Any] = {
            "model": resolved_model,
            "messages": messages,
            "stream": True,
        }
        if resolved_model in REASONING_EFFORT_NONE_MODELS:
            payload["reasoning_effort"] = "none"
        return payload

    def _build_headers(self, api_key: str | None = None) -> dict[str, str]:
        resolved_key = self._api_key if api_key is None else api_key
        headers = {
            "Content-Type": "application/json",
            "Accept": "text/event-stream",
        }
        if resolved_key:
            headers["Authorization"] = f"Bearer {resolved_key}"
        return headers

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
    ) -> AsyncIterator[str]:
        target_url, target_key, target_model, _is_vision = self.resolve_target(messages, model)
        if not (target_key or _is_local_url(target_url)):
            raise LLMProviderError(
                "服务端未配置 LLM API Key（请在 server/.env 中设置 XIAOTAO_LLM_API_KEY 或切换本地 Ollama / mock 模式）。",
                status=401,
                code="missing_api_key",
                reason="missing_api_key",
            )

        payload = self._build_payload(messages, target_model)
        headers = self._build_headers(target_key)

        try:
            import httpx  # type: ignore

            async for delta in self._stream_via_httpx(httpx, payload, headers, target_url=target_url):
                yield delta
            return
        except ImportError:
            pass

        async for delta in self._stream_via_urllib(payload, headers, target_url=target_url):
            yield delta

    async def _stream_via_httpx(
        self,
        httpx_mod: Any,
        payload: dict[str, Any],
        headers: dict[str, str],
        *,
        target_url: str | None = None,
    ) -> AsyncIterator[str]:
        endpoint = target_url or self._base_url
        timeout = httpx_mod.Timeout(self._timeout_sec, connect=10.0)
        try:
            async with httpx_mod.AsyncClient(timeout=timeout) as client:
                async with client.stream("POST", endpoint, headers=headers, json=payload) as resp:
                    if resp.status_code >= 400:
                        body_bytes = await resp.aread()
                        detail = self._parse_error_detail(body_bytes)
                        raise LLMProviderError(
                            format_http_error(resp.status_code, detail),
                            status=resp.status_code,
                            code=f"http_{resp.status_code}",
                            reason="http_error",
                        )

                    content_type = (resp.headers.get("content-type") or "").lower()
                    if "application/json" in content_type:
                        data = json.loads((await resp.aread()).decode("utf-8", errors="replace"))
                        content = (((data.get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
                        if content:
                            yield content
                        return

                    async for line in resp.aiter_lines():
                        delta = _extract_sse_delta(line)
                        if delta:
                            yield delta
        except asyncio.CancelledError:
            raise
        except LLMProviderError:
            raise
        except Exception as exc:
            raise LLMProviderError(
                f"连接上游模型服务失败：{_redact_secret_text(str(exc))}",
                code="network_error",
                reason="network_error",
            ) from exc

    async def _stream_via_urllib(
        self,
        payload: dict[str, Any],
        headers: dict[str, str],
        *,
        target_url: str | None = None,
    ) -> AsyncIterator[str]:
        endpoint = target_url or self._base_url
        loop = asyncio.get_running_loop()
        queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
        stop_event = threading.Event()
        response_holder: dict[str, Any] = {"resp": None}

        def _worker() -> None:
            req = urllib.request.Request(
                endpoint,
                data=json.dumps(payload, ensure_ascii=False).encode("utf-8"),
                headers=headers,
                method="POST",
            )
            try:
                resp = urllib.request.urlopen(req, timeout=self._timeout_sec)
                response_holder["resp"] = resp
                with resp:
                    content_type = (resp.headers.get("Content-Type") or "").lower()
                    if "application/json" in content_type:
                        raw_body = resp.read().decode("utf-8", errors="replace")
                        data = json.loads(raw_body)
                        content = (((data.get("choices") or [{}])[0]).get("message") or {}).get("content") or ""
                        if content and not stop_event.is_set():
                            loop.call_soon_threadsafe(queue.put_nowait, ("chunk", content))
                    else:
                        while not stop_event.is_set():
                            raw_line = resp.readline()
                            if not raw_line:
                                break
                            line = raw_line.decode("utf-8", errors="replace")
                            delta = _extract_sse_delta(line)
                            if delta and not stop_event.is_set():
                                loop.call_soon_threadsafe(queue.put_nowait, ("chunk", delta))
                if not stop_event.is_set():
                    loop.call_soon_threadsafe(queue.put_nowait, ("done", None))
            except urllib.error.HTTPError as exc:
                if stop_event.is_set():
                    return
                try:
                    detail = self._parse_error_detail(exc.read())
                except Exception:
                    detail = str(exc.reason)
                err = LLMProviderError(
                    format_http_error(exc.code, detail),
                    status=exc.code,
                    code=f"http_{exc.code}",
                    reason="http_error",
                )
                loop.call_soon_threadsafe(queue.put_nowait, ("error", err))
            except Exception as exc:
                if stop_event.is_set():
                    return
                err = LLMProviderError(
                    f"连接上游模型服务失败：{_redact_secret_text(str(exc))}",
                    code="network_error",
                    reason="network_error",
                )
                loop.call_soon_threadsafe(queue.put_nowait, ("error", err))

        thread = threading.Thread(target=_worker, name="xiaotao-llm-sse", daemon=True)
        thread.start()

        try:
            while True:
                kind, value = await queue.get()
                if kind == "chunk":
                    yield value
                elif kind == "done":
                    break
                elif kind == "error":
                    raise value
        except asyncio.CancelledError:
            stop_event.set()
            resp = response_holder.get("resp")
            if resp is not None:
                try:
                    resp.close()
                except Exception:
                    pass
            raise
        finally:
            stop_event.set()

    @staticmethod
    def _parse_error_detail(body_bytes: bytes) -> str:
        text = body_bytes.decode("utf-8", errors="replace").strip()
        if not text:
            return ""
        try:
            parsed = json.loads(text)
            if isinstance(parsed, dict):
                err = parsed.get("error")
                if isinstance(err, dict) and err.get("message"):
                    return str(err["message"])
                if parsed.get("message"):
                    return str(parsed["message"])
        except json.JSONDecodeError:
            pass
        return text[:200]


class MockLLMProvider(BaseLLMProvider):
    """Deterministic streaming mock provider for offline demos and automated tests."""

    name = "mock"

    def __init__(self, *, chunk_delay_ms: float = 25.0, chunk_size: int = 4) -> None:
        self._chunk_delay_sec = max(0.0, float(chunk_delay_ms) / 1000.0)
        self._chunk_size = max(1, int(chunk_size))

    @property
    def default_model(self) -> str:
        return "xiaotao-mock-v3"

    @property
    def is_configured(self) -> bool:
        return True

    @staticmethod
    def _extract_user_text_and_image(content: Any) -> tuple[str, bool]:
        if isinstance(content, str):
            return content, False
        if isinstance(content, list):
            texts: list[str] = []
            has_image = False
            for part in content:
                if not isinstance(part, dict):
                    continue
                part_type = part.get("type")
                if part_type == "text" and isinstance(part.get("text"), str):
                    texts.append(part["text"])
                elif part_type == "image_url" or "image_url" in part:
                    img = part.get("image_url")
                    url = img.get("url") if isinstance(img, dict) else img
                    if isinstance(url, str) and url.strip():
                        has_image = True
            return "\n".join(texts), has_image
        return str(content or ""), False

    def _pick_script(self, messages: list[dict[str, Any]]) -> str:
        last_user = ""
        has_image = False
        for msg in reversed(messages):
            if msg.get("role") == "user":
                last_user, has_image = self._extract_user_text_and_image(msg.get("content"))
                break

        if has_image:
            return "[mood:idle]哟，这照片拍得挺有烟火气嘛，快收起来过来歇会儿。"

        if any(k in last_user for k in ("难过", "委屈", "累", "受气", "想哭", "烦", "压力")):
            return (
                "[mood:soft] 好啦，别自己硬撑着了，先坐过来靠一会儿。"
                "今天受的委屈慢慢说给本尊听，我一直都在。"
            )
        if any(k in last_user for k in ("慢一点", "长回复", "测试中断", "interrupt")):
            return (
                "[mood:towel] 站着别动，先把头发擦干了再说话。"
                "雨这么大也不知道早点打伞，锅里的姜汤已经给你温好了，"
                "喝完这一碗暖暖身子，剩下的事交给我就行。"
            )
        return (
            "[mood:towel] 怎么淋成这样才回来？先把这条烘热的干毛巾盖头上擦擦！"
            "厨房里温着排骨姜汤，换好拖鞋就过来喝。"
        )

    async def stream_chat(
        self,
        messages: list[dict[str, Any]],
        *,
        model: str | None = None,
    ) -> AsyncIterator[str]:
        script = self._pick_script(messages)
        for i in range(0, len(script), self._chunk_size):
            if self._chunk_delay_sec > 0:
                await asyncio.sleep(self._chunk_delay_sec)
            yield script[i : i + self._chunk_size]


def create_llm_provider_from_env() -> BaseLLMProvider:
    """Instantiate LLM provider according to environment variables."""
    load_env_file()
    provider_name = os.getenv("XIAOTAO_LLM_PROVIDER", "openai_compat").strip().lower()

    if provider_name == "mock":
        delay_ms = float(os.getenv("XIAOTAO_MOCK_DELAY_MS", "25"))
        chunk_size = int(os.getenv("XIAOTAO_MOCK_CHUNK_SIZE", "4"))
        return MockLLMProvider(chunk_delay_ms=delay_ms, chunk_size=chunk_size)

    vision_base_url = os.getenv("XIAOTAO_VISION_BASE_URL", "")
    vision_api_key = os.getenv("XIAOTAO_VISION_API_KEY", "")
    vision_model = os.getenv("XIAOTAO_VISION_MODEL", "")

    if provider_name == "ollama":
        base_url = os.getenv("XIAOTAO_LLM_BASE_URL", DEFAULT_OLLAMA_API_URL)
        model = os.getenv("XIAOTAO_LLM_MODEL", DEFAULT_OLLAMA_MODEL)
        api_key = os.getenv("XIAOTAO_LLM_API_KEY", "")
        timeout = float(os.getenv("XIAOTAO_LLM_TIMEOUT_SEC", "60"))
        return OpenAICompatLLMProvider(
            base_url=base_url,
            api_key=api_key,
            default_model=model,
            vision_base_url=vision_base_url,
            vision_api_key=vision_api_key,
            vision_model=vision_model,
            timeout_sec=timeout,
            provider_name="ollama",
        )

    base_url = os.getenv("XIAOTAO_LLM_BASE_URL", DEFAULT_DEEPSEEK_API_URL)
    api_key = os.getenv("XIAOTAO_LLM_API_KEY") or os.getenv("DEEPSEEK_API_KEY", "")
    model = os.getenv("XIAOTAO_LLM_MODEL", DEFAULT_MODEL)
    timeout = float(os.getenv("XIAOTAO_LLM_TIMEOUT_SEC", "45"))
    return OpenAICompatLLMProvider(
        base_url=base_url,
        api_key=api_key,
        default_model=model,
        vision_base_url=vision_base_url,
        vision_api_key=vision_api_key,
        vision_model=vision_model,
        timeout_sec=timeout,
        provider_name="openai_compat",
    )
