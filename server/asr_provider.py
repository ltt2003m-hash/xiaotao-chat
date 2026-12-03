"""Pluggable local open-source ASR providers for Xiaotao V3 gateway.

Supports (`XIAOTAO_ASR_PROVIDER`):
- `none` (default): Server-side ASR disabled; advises frontend to use browser Web Speech API or text input.
- `sensevoice`: Lazy-imports `funasr.AutoModel` (`iic/SenseVoiceSmall`) for emotion + paralinguistic event ASR.
- `sensevoice_http`: Forwards audio to a local SenseVoice HTTP service and parses emotion/event tags.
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
import re
import tempfile
import urllib.request
import uuid
from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any

from .llm_provider import load_env_file

_SENSEVOICE_TAG_RE = re.compile(r"<\|([^|<>]+)\|>")

_SENSEVOICE_LANGUAGES: frozenset[str] = frozenset(
    {"zh", "en", "yue", "ja", "ko", "nospeech"}
)

_SENSEVOICE_EMOTIONS: dict[str, str] = {
    "happy": "happy",
    "sad": "sad",
    "angry": "angry",
    "neutral": "neutral",
    "fearful": "fearful",
    "disgusted": "disgusted",
    "surprised": "surprised",
}

_SENSEVOICE_PARALINGUISTIC_EVENTS: dict[str, str] = {
    "sigh": "sigh",
    "cry": "cry",
    "laughter": "laughter",
    "cough": "cough",
    "applause": "applause",
    "sneeze": "sneeze",
    "bgm": "bgm",
}

_SENSEVOICE_CONTROL_TAGS: frozenset[str] = frozenset(
    {"speech", "withitn", "woitn", "emo_unknown", "event_unk"}
)


def parse_sensevoice_output(raw_text: str) -> dict[str, Any]:
    """Parse FunASR SenseVoice tagged output into clean text, emotion, events, and gentle Chinese hint.

    Example:
        '<|zh|><|SAD|><|Sigh|>今天好累啊' ->
        {
            'text': '今天好累啊',
            'language': 'zh',
            'emotion': 'sad',
            'events': ['sigh'],
            'emotionHint': '对方语音听起来有些低落或叹了口气，请立刻卸下古风架势，放低声音轻声安抚',
        }
    """
    source = str(raw_text or "")
    language: str | None = None
    emotion: str | None = None
    events: list[str] = []

    for match in _SENSEVOICE_TAG_RE.finditer(source):
        token = match.group(1).strip()
        if not token:
            continue
        lower = token.lower()

        if lower in _SENSEVOICE_LANGUAGES:
            if lower != "nospeech" and language is None:
                language = lower
            continue

        if lower in _SENSEVOICE_EMOTIONS:
            emotion = _SENSEVOICE_EMOTIONS[lower]
            continue

        if lower in _SENSEVOICE_PARALINGUISTIC_EVENTS:
            ev = _SENSEVOICE_PARALINGUISTIC_EVENTS[lower]
            if ev not in events:
                events.append(ev)
            continue

        if lower in _SENSEVOICE_CONTROL_TAGS:
            continue

    clean_text = _SENSEVOICE_TAG_RE.sub("", source).strip()

    emotion_hint: str | None = None
    event_set = set(events)
    if emotion == "sad" or "sigh" in event_set or "cry" in event_set:
        emotion_hint = "对方语音听起来有些低落或叹了口气，请立刻卸下古风架势，放低声音轻声安抚"
    elif emotion == "angry":
        emotion_hint = "对方语音里带着些气恼或委屈，请先护短顺毛、别顶嘴"
    elif emotion == "fearful":
        emotion_hint = "对方语音里带着些紧张或不安，请放缓语气稳稳护着、轻声安抚"
    elif emotion == "disgusted":
        emotion_hint = "对方语音听起来有些烦闷不适，请顺着话头温柔体贴些"
    elif emotion == "surprised":
        emotion_hint = "对方语音听起来有些惊讶，请温和接话回应"
    elif emotion == "happy" or "laughter" in event_set:
        emotion_hint = "对方语音听起来挺开心"
    elif "cough" in event_set:
        emotion_hint = "对方语音里听起来有些咳嗽，请顺口关切几句，叮嘱喝点热水别着凉"

    return {
        "text": clean_text,
        "language": language,
        "emotion": emotion,
        "events": events,
        "emotionHint": emotion_hint,
    }


@dataclass
class ASRResult:
    ok: bool
    text: str
    provider: str
    language: str = "zh"
    emotion: str | None = None
    events: list[str] = field(default_factory=list)
    emotion_hint: str | None = None
    fallback: str | None = None
    fallback_to_browser_asr: bool = False
    message: str | None = None

    def __post_init__(self) -> None:
        if self.fallback == "browser_asr":
            self.fallback_to_browser_asr = True
        elif self.fallback_to_browser_asr and self.fallback is None:
            self.fallback = "browser_asr"

    def to_payload(self) -> dict[str, Any]:
        payload: dict[str, Any] = {
            "ok": self.ok,
            "text": self.text,
            "provider": self.provider,
            "language": self.language,
            "emotion": self.emotion,
            "events": list(self.events),
            "emotionHint": self.emotion_hint,
            "fallbackToBrowserAsr": bool(self.fallback_to_browser_asr),
            "message": self.message,
        }
        if self.fallback:
            payload["fallback"] = self.fallback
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

    @property
    def supports_emotion_asr(self) -> bool:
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
            fallback_to_browser_asr=True,
            message="服务端未启用本地 ASR（XIAOTAO_ASR_PROVIDER=none），请使用浏览器语音识别或文字输入。",
        )


class SenseVoiceASRProvider(BaseASRProvider):
    """Lazy-loaded local FunASR SenseVoice-Small adapter with emotion & event detection."""

    name = "sensevoice"

    def __init__(
        self,
        *,
        model: str = "iic/SenseVoiceSmall",
        device: str = "cuda:0",
    ) -> None:
        self._model_id = model
        self._device = device
        self._model: Any = None

    @property
    def enabled(self) -> bool:
        return True

    @property
    def supports_emotion_asr(self) -> bool:
        return True

    @staticmethod
    def _extract_raw_text(result: Any) -> str:
        if isinstance(result, str):
            return result
        if isinstance(result, dict):
            return str(result.get("text") or result.get("raw_text") or "")
        if isinstance(result, list) and result:
            first = result[0]
            if isinstance(first, dict):
                return str(first.get("text") or first.get("raw_text") or "")
            return str(first)
        return ""

    def _transcribe_sync(self, audio_bytes: bytes, ext: str, language: str) -> ASRResult:
        try:
            from funasr import AutoModel  # type: ignore
        except ImportError:
            return ASRResult(
                ok=False,
                text="",
                provider=self.name,
                language=language,
                fallback="browser_asr",
                fallback_to_browser_asr=True,
                message=(
                    "本机未安装 funasr，已自动回退前端浏览器语音识别或文字输入"
                    "（请先安装匹配 CUDA 的 PyTorch，再运行 pip install funasr modelscope 启用 SenseVoice 情绪听觉）。"
                ),
            )

        if self._model is None:
            self._model = AutoModel(
                model=self._model_id,
                device=self._device,
                disable_update=True,
            )

        tmp_path: str | None = None
        try:
            with tempfile.NamedTemporaryFile(suffix=ext, delete=False) as tmp:
                tmp.write(audio_bytes)
                tmp_path = tmp.name

            raw_res = self._model.generate(
                input=tmp_path,
                language=language or "auto",
                use_itn=True,
            )
            raw_text = self._extract_raw_text(raw_res)
            parsed = parse_sensevoice_output(raw_text)
            clean_text = parsed["text"]
            return ASRResult(
                ok=bool(clean_text),
                text=clean_text,
                provider=self.name,
                language=parsed["language"] or language,
                emotion=parsed["emotion"],
                events=parsed["events"],
                emotion_hint=parsed["emotionHint"],
                fallback_to_browser_asr=False,
                message=None if clean_text else "未识别到清晰语音，请重试或改用文字输入。",
            )
        except Exception as exc:
            return ASRResult(
                ok=False,
                text="",
                provider=self.name,
                language=language,
                fallback="browser_asr",
                fallback_to_browser_asr=True,
                message=f"本地 SenseVoice 推理失败，已回退浏览器语音识别：{exc}",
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
                fallback_to_browser_asr=True,
                message="音频 Base64 解码失败，请重试。",
            )
        ext = _guess_extension(mime_type)
        return await asyncio.to_thread(self._transcribe_sync, audio_bytes, ext, language)


class SenseVoiceHTTPASRProvider(BaseASRProvider):
    """Forwards audio to an external local SenseVoice HTTP service and parses emotion/events."""

    name = "sensevoice_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:50001/api/v1/asr",
        api_key: str = "",
        timeout_sec: float = 25.0,
    ) -> None:
        self._base_url = base_url
        self._api_key = api_key.strip()
        self._timeout_sec = timeout_sec

    @property
    def enabled(self) -> bool:
        return True

    @property
    def supports_emotion_asr(self) -> bool:
        return True

    def _post_multipart_sync(self, audio_bytes: bytes, mime_type: str, language: str) -> Any:
        boundary = f"----XiaotaoSVBoundary{uuid.uuid4().hex}"
        ext = _guess_extension(mime_type)
        parts: list[bytes] = []

        if language:
            parts.append(
                f"--{boundary}\r\n"
                f'Content-Disposition: form-data; name="lang"\r\n\r\n'
                f"{language}\r\n".encode("utf-8")
            )

        parts.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="files"; filename="audio{ext}"\r\n'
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
            raw_body = resp.read().decode("utf-8", errors="replace")
            try:
                return json.loads(raw_body)
            except json.JSONDecodeError:
                return {"text": raw_body}

    @staticmethod
    def _extract_raw_text(data: Any) -> str:
        if isinstance(data, str):
            return data
        if isinstance(data, dict):
            if isinstance(data.get("raw_text"), str) and data["raw_text"]:
                return data["raw_text"]
            if isinstance(data.get("text"), str) and data["text"]:
                return data["text"]
            result = data.get("result")
            if isinstance(result, list) and result:
                first = result[0]
                if isinstance(first, dict):
                    return str(first.get("raw_text") or first.get("text") or "")
                return str(first)
            if isinstance(result, dict):
                return str(result.get("raw_text") or result.get("text") or "")
        if isinstance(data, list) and data:
            first = data[0]
            if isinstance(first, dict):
                return str(first.get("raw_text") or first.get("text") or "")
            return str(first)
        return ""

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
            raw_text = self._extract_raw_text(data)
            parsed = parse_sensevoice_output(raw_text)
            clean_text = parsed["text"]
            return ASRResult(
                ok=bool(clean_text),
                text=clean_text,
                provider=self.name,
                language=parsed["language"] or language,
                emotion=parsed["emotion"],
                events=parsed["events"],
                emotion_hint=parsed["emotionHint"],
                fallback_to_browser_asr=False,
                message=None if clean_text else "未识别到有效语音文本。",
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
                fallback_to_browser_asr=True,
                message=f"本地 SenseVoice HTTP 服务暂不可用，请改用浏览器语音识别或文字输入：{exc}",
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
                fallback_to_browser_asr=True,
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
                fallback_to_browser_asr=False,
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
                fallback_to_browser_asr=True,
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
                fallback_to_browser_asr=False,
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
                fallback_to_browser_asr=True,
                message=f"本地 ASR 服务暂不可用，请改用浏览器语音识别或文字输入：{exc}",
            )


def create_asr_provider_from_env() -> BaseASRProvider:
    """Instantiate ASR provider according to `XIAOTAO_ASR_PROVIDER`."""
    load_env_file()
    provider_name = os.getenv("XIAOTAO_ASR_PROVIDER", "none").strip().lower()

    if provider_name == "sensevoice":
        return SenseVoiceASRProvider(
            model=os.getenv("XIAOTAO_SENSEVOICE_MODEL", "iic/SenseVoiceSmall"),
            device=os.getenv("XIAOTAO_ASR_DEVICE", "cuda:0"),
        )
    if provider_name == "sensevoice_http":
        return SenseVoiceHTTPASRProvider(
            base_url=os.getenv("XIAOTAO_SENSEVOICE_URL", "http://127.0.0.1:50001/api/v1/asr"),
            api_key=os.getenv("XIAOTAO_ASR_API_KEY", ""),
        )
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
