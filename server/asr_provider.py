"""Pluggable local open-source ASR providers for Xiaotao V3 gateway.

Supports (`XIAOTAO_ASR_PROVIDER`):
- `none` (default): Server-side ASR disabled; advises frontend to use browser Web Speech API or text input.
- `faster_whisper`: Lazy-imports `faster_whisper` so missing packages never block server startup.
- `openai_compat_http`: Forwards audio to an OpenAI-compatible `/v1/audio/transcriptions` endpoint.

Privacy invariant: user voice audio is never persisted to disk (any temporary buffer required
by native decoders is unlinked immediately in a `finally` block).
"""

from __future__ import annotations

import asyncio
import base64
import json
import os
import tempfile
import urllib.request
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any

from .llm_provider import load_env_file


@dataclass
class ASRResult:
    ok: bool
    text: str
    provider: str
    language: str = "zh"
    fallback: str | None = None
    message: str | None = None

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ok": self.ok,
            "text": self.text,
            "provider": self.provider,
            "language": self.language,
        }
        if self.fallback:
            payload["fallback"] = self.fallback
        if self.message:
            payload["message"] = self.message
        return payload


def _decode_audio_base64(audio_base64: str) -> bytes:
    cleaned = audio_base64.strip()
    if "," in cleaned and cleaned.startswith("data:"):
        cleaned = cleaned.split(",", 1)[1]
    return base64.b64decode(cleaned)


def _guess_extension(mime_type: str) -> str:
    lower = (mime_type or "").lower()
    if "wav" in lower:
        return ".wav"
    if "mp3" in lower or "mpeg" in lower:
        return ".mp3"
    if "ogg" in lower:
        return ".ogg"
    if "mp4" in lower or "m4a" in lower:
        return ".m4a"
    return ".webm"


class BaseASRProvider(ABC):
    name: str = "none"

    @property
    def enabled(self) -> bool:
        return False

    @abstractmethod
    async def transcribe(
        self,
        audio_base64: str,
        *,
        mime_type: str = "audio/webm",
        language: str = "zh",
    ) -> ASRResult:
        raise NotImplementedError


class NoneASRProvider(BaseASRProvider):
    name = "none"

    @property
    def enabled(self) -> bool:
        return False

    async def transcribe(
        self,
        audio_base64: str,
        *,
        mime_type: str = "audio/webm",
        language: str = "zh",
    ) -> ASRResult:
        return ASRResult(
            ok=False,
            text="",
            provider=self.name,
            language=language,
            fallback="browser_asr",
            message="服务端未启用本地 ASR（XIAOTAO_ASR_PROVIDER=none），请使用浏览器语音识别或文字输入。",
        )


class FasterWhisperASRProvider(BaseASRProvider):
    """Lazy-loaded local Faster-Whisper ASR adapter."""

    name = "faster_whisper"

    def __init__(
        self,
        *,
        model_size: str = "small",
        device: str = "cpu",
        compute_type: str = "int8",
    ) -> None:
        self._model_size = model_size
        self._device = device
        self._compute_type = compute_type
        self._model: Any = None

    @property
    def enabled(self) -> bool:
        return True

    def _transcribe_sync(self, audio_bytes: bytes, ext: str, language: str) -> ASRResult:
        try:
            from faster_whisper import WhisperModel  # type: ignore
        except ImportError:
            return ASRResult(
                ok=False,
                text="",
                provider=self.name,
                language=language,
                fallback="browser_asr",
                message="本机未安装 faster-whisper，已自动回退前端浏览器语音识别或文字输入（可运行 pip install faster-whisper 启用）。",
            )

        if self._model is None:
            self._model = WhisperModel(
                self._model_size,
                device=self._device,
                compute_type=self._compute_type,
            )

        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
                tmp.write(audio_bytes)
                tmp_path = tmp.name

            segments, _info = self._model.transcribe(tmp_path, language=language or "zh", vad_filter=True)
            transcript = "".join(seg.text for seg in segments).strip()
            return ASRResult(
                ok=bool(transcript),
                text=transcript,
                provider=self.name,
                language=language,
                message=None if transcript else "未识别到清晰语音，请重试或改用文字输入。",
            )
        finally:
            if tmp_path and os.path.exists(tmp_path):
                try:
                    os.unlink(tmp_path)
                except OSError:
                    pass

    async def transcribe(
        self,
        audio_base64: str,
        *,
        mime_type: str = "audio/webm",
        language: str = "zh",
    ) -> ASRResult:
        try:
            audio_bytes = _decode_audio_base64(audio_base64)
        except Exception:
            return ASRResult(
                ok=False,
                text="",
                provider=self.name,
                language=language,
                fallback="browser_asr",
                message="音频 Base64 解码失败，请重试。",
            )
        ext = _guess_extension(mime_type)
        return await asyncio.to_thread(self._transcribe_sync, audio_bytes, ext, language)


class OpenAICompatHTTPASRProvider(BaseASRProvider):
    """Forwards audio to an OpenAI-compatible `/v1/audio/transcriptions` endpoint."""

    name = "openai_compat_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:8001/v1/audio/transcriptions",
        api_key: str = "",
        model: str = "whisper-1",
        timeout_sec: float = 25.0,
    ) -> None:
        self._base_url = base_url
        self._api_key = api_key.strip()
        self._model = model
        self._timeout_sec = timeout_sec

    @property
    def enabled(self) -> bool:
        return True

    def _post_multipart_sync(self, audio_bytes: bytes, mime_type: str, language: str) -> dict[str, Any]:
        boundary = f"----XiaotaoBoundary{uuid.uuid4().hex}"
        ext = _guess_extension(mime_type)
        parts: list[bytes] = []

        def add_field(name: str, value: str) -> None:
            parts.append(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="{name}"\r\n\r\n'
                f"{value}\r\n".encode("utf-8")
            )

        add_field("model", self._model)
        if language:
            add_field("language", language)

        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="file"; filename="audio{ext}"\r\n'
            f"Content-Type: {mime_type}\r\n\r\n".encode("utf-8")
        )
        parts.append(audio_bytes)
        parts.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
        body = b"".join(parts)

        headers = {"Content-Type": f"multipart/form-data; boundary={boundary}"}
        if self._api_key:
            headers["Authorization"] = f"Bearer {self._api_key}"

        req = urllib.request.Request(self._base_url, data=body, headers=headers, method="POST")
        with urllib.request.urlopen(req, timeout=self._timeout_sec) as resp:
            return json.loads(resp.read().decode("utf-8", errors="replace"))

    async def transcribe(
        self,
        audio_base64: str,
        *,
        mime_type: str = "audio/webm",
        language: str = "zh",
    ) -> ASRResult:
        try:
            audio_bytes = _decode_audio_base64(audio_base64)
            data = await asyncio.to_thread(self._post_multipart_sync, audio_bytes, mime_type, language)
            text = str(data.get("text") or "").strip()
            return ASRResult(
                ok=bool(text),
                text=text,
                provider=self.name,
                language=language,
                message=None if text else "未识别到有效语音文本。",
            )
        except asyncio.CancelledError:
            raise
        except Exception as exc:
            return ASRResult(
                ok=False,
                text="",
                provider=self.name,
                language=language,
                fallback="browser_asr",
                message=f"本地 ASR 服务暂不可用，请改用浏览器语音识别或文字输入：{exc}",
            )


def create_asr_provider_from_env() -> BaseASRProvider:
    """Instantiate ASR provider according to `XIAOTAO_ASR_PROVIDER`."""
    load_env_file()
    provider_name = os.getenv("XIAOTAO_ASR_PROVIDER", "none").strip().lower()

    if provider_name == "faster_whisper":
        return FasterWhisperASRProvider(
            model_size=os.getenv("XIAOTAO_WHISPER_MODEL", "small"),
            device=os.getenv("XIAOTAO_WHISPER_DEVICE", "cpu"),
            compute_type=os.getenv("XIAOTAO_WHISPER_COMPUTE_TYPE", "int8"),
        )
    if provider_name == "openai_compat_http":
        return OpenAICompatHTTPASRProvider(
            base_url=os.getenv("XIAOTAO_ASR_URL", "http://127.0.0.1:8001/v1/audio/transcriptions"),
            api_key=os.getenv("XIAOTAO_ASR_API_KEY", ""),
            model=os.getenv("XIAOTAO_ASR_MODEL", "whisper-1"),
        )
    return NoneASRProvider()
