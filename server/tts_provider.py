"""Pluggable local & open-source TTS providers for Xiaotao V3 gateway.

Supports (`XIAOTAO_TTS_PROVIDER`):
- `mock` (zero-dependency default for testing/demo): synthesizes a gentle, lightweight
  WAV chime in pure Python stdlib (`wave` + `math`) so frontend playback & LipSync work out of the box.
- `edge_tts`: Microsoft Edge neural TTS via `edge-tts` package (lazy imported).
- `kokoro_http`: OpenAI-compatible `/v1/audio/speech` endpoint (e.g., Kokoro-FastAPI).
- `cosyvoice_http`: Local Fun-CosyVoice 3.0 / CosyVoice2-0.5B HTTP synthesis service with `instruct` emotion control.
- `qwen3_tts_http`: Local Qwen3-TTS HTTP synthesis service with `instruct` emotion control.
- `gptsovits_http`: Local GPT-SoVITS HTTP synthesis service.
- `none`: Text-only mode (no audio frames emitted).

Any external TTS unavailability or timeout gracefully degrades without blocking the text stream.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import logging
import math
import os
import struct
import urllib.parse
import urllib.request
import wave
from abc import ABC, abstractmethod
from dataclasses import dataclass
from typing import Any

from .llm_provider import load_env_file

logger = logging.getLogger("xiaotao.tts")

MOOD_TO_TTS_INSTRUCT: dict[str, str] = {
    "towel": "语气沉稳带点古风威严，嘴硬心软地叮嘱关心，语速适中",
    "soft": "放低声音，语速放缓，语气极其温柔轻缓地安抚",
    "idle": "语气温和自然，带着赤诚与从容的日常口吻",
}


def build_tts_instruct(mood: str | None) -> str:
    """Map Xiaotao mood (`towel` / `soft` / `idle`) to a natural-language TTS emotion instruct."""
    if not isinstance(mood, str):
        return MOOD_TO_TTS_INSTRUCT["idle"]
    return MOOD_TO_TTS_INSTRUCT.get(mood.strip().lower(), MOOD_TO_TTS_INSTRUCT["idle"])


@dataclass
class TTSChunk:
    audio_base64: str
    mime_type: str
    text: str
    duration_ms: int


def _http_post_bytes_sync(
    url: str,
    *,
    json_body: dict[str, Any] | None = None,
    timeout_sec: float = 15.0,
    headers: dict[str, str] | None = None,
) -> tuple[bytes, str]:
    req_headers = {"Accept": "*/*"}
    if headers:
        req_headers.update(headers)
    data = None
    if json_body is not None:
        data = json.dumps(json_body, ensure_ascii=False).encode("utf-8")
        req_headers.setdefault("Content-Type", "application/json")
    req = urllib.request.Request(url, data=data, headers=req_headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
        content_type = (resp.headers.get("Content-Type") or "audio/wav").split(";")[0].strip()
        return resp.read(), content_type


async def _http_post_bytes(
    url: str,
    *,
    json_body: dict[str, Any] | None = None,
    timeout_sec: float = 15.0,
    headers: dict[str, str] | None = None,
) -> tuple[bytes, str]:
    try:
        import httpx  # type: ignore

        async with httpx.AsyncClient(timeout=timeout_sec) as client:
            resp = await client.post(url, json=json_body, headers=headers)
            resp.raise_for_status()
            content_type = (resp.headers.get("content-type") or "audio/wav").split(";")[0].strip()
            return resp.content, content_type
    except ImportError:
        return await asyncio.to_thread(
            _http_post_bytes_sync,
            url,
            json_body=json_body,
            timeout_sec=timeout_sec,
            headers=headers,
        )


def _generate_soft_sine_wav_bytes(
    *,
    duration_ms: int = 160,
    sample_rate: int = 16000,
    freq_hz: float = 440.0,
    amplitude: float = 0.18,
) -> bytes:
    """Generate a gentle, fade-enveloped 16-bit mono PCM WAV in pure stdlib."""
    num_samples = max(160, int(sample_rate * duration_ms / 1000))
    fade_samples = min(num_samples // 4, int(sample_rate * 0.02))

    frames = bytearray()
    for n in range(num_samples):
        t = n / sample_rate
        # Warm fundamental + subtle octave overtone for soft chime tone
        raw = 0.8 * math.sin(2.0 * math.pi * freq_hz * t) + 0.2 * math.sin(2.0 * math.pi * (freq_hz * 1.5) * t)
        env = 1.0
        if fade_samples > 0:
            if n < fade_samples:
                env = n / fade_samples
            elif n > num_samples - fade_samples:
                env = (num_samples - n) / fade_samples
        sample = max(-1.0, min(1.0, raw * amplitude * env))
        frames.extend(struct.pack("<h", int(sample * 32767)))

    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        wf.writeframes(bytes(frames))
    return buf.getvalue()


class BaseTTSProvider(ABC):
    name: str = "base"

    @property
    def enabled(self) -> bool:
        return True

    @abstractmethod
    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        raise NotImplementedError

    async def safe_synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
        timeout_sec: float = 15.0,
    ) -> tuple[TTSChunk | None, str | None]:
        """Synthesize with timeout and graceful degradation. Never blocks text stream."""
        clean = (text or "").strip()
        if not clean or not self.enabled:
            return None, None
        try:
            chunk = await asyncio.wait_for(
                self.synthesize(clean, voice=voice, mood=mood),
                timeout=timeout_sec,
            )
            return chunk, None
        except asyncio.CancelledError:
            raise
        except asyncio.TimeoutError:
            msg = f"TTS ({self.name}) 合成超时，已降级为纯文本。"
            logger.warning(msg)
            return None, msg
        except Exception as exc:
            msg = f"TTS ({self.name}) 暂不可用，已降级为纯文本：{exc}"
            logger.warning(msg)
            return None, msg


class NoneTTSProvider(BaseTTSProvider):
    name = "none"

    @property
    def enabled(self) -> bool:
        return False

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        return None


class MockTTSProvider(BaseTTSProvider):
    """Pure Python stdlib soft sine-wave WAV provider for zero-config verification."""

    name = "mock"

    def __init__(self, *, delay_ms: float = 5.0) -> None:
        self._delay_sec = max(0.0, float(delay_ms) / 1000.0)

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        if self._delay_sec > 0:
            await asyncio.sleep(self._delay_sec)
        # Scale duration slightly by text length (120ms ~ 260ms) while keeping payload tiny
        duration_ms = min(260, max(120, 100 + len(text) * 6))
        # Vary pitch gently so consecutive sentences sound distinct
        freq_hz = 392.0 + (sum(ord(ch) for ch in text) % 5) * 28.0
        wav_bytes = _generate_soft_sine_wav_bytes(duration_ms=duration_ms, freq_hz=freq_hz)
        return TTSChunk(
            audio_base64=base64.b64encode(wav_bytes).decode("ascii"),
            mime_type="audio/wav",
            text=text,
            duration_ms=duration_ms,
        )


class EdgeTTSProvider(BaseTTSProvider):
    """Async Microsoft Edge neural TTS via optional `edge-tts` package."""

    name = "edge_tts"

    def __init__(self, *, default_voice: str = "zh-CN-YunxiNeural", rate: str = "+0%") -> None:
        self._default_voice = default_voice
        self._rate = rate

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        try:
            import edge_tts  # type: ignore
        except ImportError as exc:
            raise RuntimeError("未安装 edge-tts，请运行 pip install edge-tts") from exc

        resolved_voice = (voice or "").strip() or self._default_voice
        communicate = edge_tts.Communicate(text, voice=resolved_voice, rate=self._rate)
        audio_buf = bytearray()
        async for chunk in communicate.stream():
            if chunk.get("type") == "audio":
                data = chunk.get("data")
                if isinstance(data, (bytes, bytearray)):
                    audio_buf.extend(data)

        if not audio_buf:
            return None

        return TTSChunk(
            audio_base64=base64.b64encode(bytes(audio_buf)).decode("ascii"),
            mime_type="audio/mpeg",
            text=text,
            duration_ms=max(200, len(text) * 180),
        )


class KokoroHTTPTTSProvider(BaseTTSProvider):
    """OpenAI-compatible `/v1/audio/speech` adapter (e.g., Kokoro-FastAPI)."""

    name = "kokoro_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:8880/v1/audio/speech",
        model: str = "kokoro",
        default_voice: str = "zm_yunxi",
        response_format: str = "mp3",
        timeout_sec: float = 15.0,
    ) -> None:
        self._base_url = base_url
        self._model = model
        self._default_voice = default_voice
        self._response_format = response_format
        self._timeout_sec = timeout_sec

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        payload = {
            "model": self._model,
            "input": text,
            "voice": (voice or "").strip() or self._default_voice,
            "response_format": self._response_format,
        }
        audio_bytes, mime_type = await _http_post_bytes(
            self._base_url,
            json_body=payload,
            timeout_sec=self._timeout_sec,
        )
        if not audio_bytes:
            return None
        return TTSChunk(
            audio_base64=base64.b64encode(audio_bytes).decode("ascii"),
            mime_type=mime_type or "audio/mpeg",
            text=text,
            duration_ms=max(200, len(text) * 180),
        )


class CosyVoiceHTTPTTSProvider(BaseTTSProvider):
    """Local Fun-CosyVoice 3.0 / CosyVoice2-0.5B HTTP synthesis adapter with emotion `instruct`."""

    name = "cosyvoice_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:50000/inference_instruct2",
        default_speaker: str = "中文男",
        prompt_wav: str = "",
        timeout_sec: float = 20.0,
    ) -> None:
        self._base_url = base_url
        self._default_speaker = default_speaker
        self._prompt_wav = prompt_wav.strip()
        self._timeout_sec = timeout_sec

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        instruct = build_tts_instruct(mood)
        payload: dict[str, Any] = {
            "tts_text": text,
            "spk_id": (voice or "").strip() or self._default_speaker,
            "instruct": instruct,
        }
        if self._prompt_wav:
            payload["prompt_wav"] = self._prompt_wav

        audio_bytes, mime_type = await _http_post_bytes(
            self._base_url,
            json_body=payload,
            timeout_sec=self._timeout_sec,
        )
        if not audio_bytes:
            return None
        return TTSChunk(
            audio_base64=base64.b64encode(audio_bytes).decode("ascii"),
            mime_type=mime_type or "audio/wav",
            text=text,
            duration_ms=max(200, len(text) * 180),
        )


class Qwen3TTSHTTPTTSProvider(BaseTTSProvider):
    """Local Qwen3-TTS HTTP synthesis adapter with natural-language `instruct` emotion control."""

    name = "qwen3_tts_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:8890/v1/audio/speech",
        default_voice: str = "xiaotao",
        response_format: str = "wav",
        api_key: str = "",
        timeout_sec: float = 20.0,
    ) -> None:
        self._base_url = base_url
        self._default_voice = default_voice
        self._response_format = response_format
        self._api_key = api_key.strip()
        self._timeout_sec = timeout_sec

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        payload: dict[str, Any] = {
            "text": text,
            "voice": (voice or "").strip() or self._default_voice,
            "instruct": build_tts_instruct(mood),
            "response_format": self._response_format,
        }
        headers = {"Authorization": f"Bearer {self._api_key}"} if self._api_key else None
        audio_bytes, mime_type = await _http_post_bytes(
            self._base_url,
            json_body=payload,
            timeout_sec=self._timeout_sec,
            headers=headers,
        )
        if not audio_bytes:
            return None
        fallback_mime = "audio/mpeg" if self._response_format.lower() == "mp3" else "audio/wav"
        return TTSChunk(
            audio_base64=base64.b64encode(audio_bytes).decode("ascii"),
            mime_type=mime_type or fallback_mime,
            text=text,
            duration_ms=max(200, len(text) * 180),
        )


class GPTSoVITSHTTPTTSProvider(BaseTTSProvider):
    """Local GPT-SoVITS HTTP API adapter."""

    name = "gptsovits_http"

    def __init__(
        self,
        *,
        base_url: str = "http://127.0.0.1:9880/tts",
        text_lang: str = "zh",
        ref_audio_path: str = "",
        prompt_text: str = "",
        prompt_lang: str = "zh",
        timeout_sec: float = 20.0,
    ) -> None:
        self._base_url = base_url
        self._text_lang = text_lang
        self._ref_audio_path = ref_audio_path
        self._prompt_text = prompt_text
        self._prompt_lang = prompt_lang
        self._timeout_sec = timeout_sec

    async def synthesize(
        self,
        text: str,
        *,
        voice: str | None = None,
        mood: str | None = None,
    ) -> TTSChunk | None:
        payload: dict[str, Any] = {
            "text": text,
            "text_lang": self._text_lang,
            "media_type": "wav",
        }
        if self._ref_audio_path:
            payload["ref_audio_path"] = self._ref_audio_path
        if self._prompt_text:
            payload["prompt_text"] = self._prompt_text
            payload["prompt_lang"] = self._prompt_lang

        audio_bytes, mime_type = await _http_post_bytes(
            self._base_url,
            json_body=payload,
            timeout_sec=self._timeout_sec,
        )
        if not audio_bytes:
            return None
        return TTSChunk(
            audio_base64=base64.b64encode(audio_bytes).decode("ascii"),
            mime_type=mime_type or "audio/wav",
            text=text,
            duration_ms=max(200, len(text) * 180),
        )


def create_tts_provider_from_env() -> BaseTTSProvider:
    """Instantiate TTS provider according to `XIAOTAO_TTS_PROVIDER`."""
    load_env_file()
    provider_name = os.getenv("XIAOTAO_TTS_PROVIDER", "mock").strip().lower()

    if provider_name == "none":
        return NoneTTSProvider()
    if provider_name == "edge_tts":
        return EdgeTTSProvider(
            default_voice=os.getenv("XIAOTAO_EDGE_TTS_VOICE", "zh-CN-YunxiNeural"),
            rate=os.getenv("XIAOTAO_EDGE_TTS_RATE", "+0%"),
        )
    if provider_name == "kokoro_http":
        return KokoroHTTPTTSProvider(
            base_url=os.getenv("XIAOTAO_KOKORO_URL", "http://127.0.0.1:8880/v1/audio/speech"),
            model=os.getenv("XIAOTAO_KOKORO_MODEL", "kokoro"),
            default_voice=os.getenv("XIAOTAO_KOKORO_VOICE", "zm_yunxi"),
            response_format=os.getenv("XIAOTAO_KOKORO_FORMAT", "mp3"),
        )
    if provider_name == "cosyvoice_http":
        return CosyVoiceHTTPTTSProvider(
            base_url=os.getenv("XIAOTAO_COSYVOICE_URL", "http://127.0.0.1:50000/inference_instruct2"),
            default_speaker=os.getenv("XIAOTAO_COSYVOICE_SPEAKER", "中文男"),
            prompt_wav=os.getenv("XIAOTAO_COSYVOICE_PROMPT_WAV", ""),
        )
    if provider_name == "qwen3_tts_http":
        return Qwen3TTSHTTPTTSProvider(
            base_url=os.getenv("XIAOTAO_QWEN3_TTS_URL", "http://127.0.0.1:8890/v1/audio/speech"),
            default_voice=os.getenv("XIAOTAO_QWEN3_TTS_VOICE", "xiaotao"),
            response_format=os.getenv("XIAOTAO_QWEN3_TTS_FORMAT", "wav"),
            api_key=os.getenv("XIAOTAO_QWEN3_TTS_API_KEY", ""),
        )
    if provider_name == "gptsovits_http":
        return GPTSoVITSHTTPTTSProvider(
            base_url=os.getenv("XIAOTAO_GPTSOVITS_URL", "http://127.0.0.1:9880/tts"),
            text_lang=os.getenv("XIAOTAO_GPTSOVITS_LANG", "zh"),
            ref_audio_path=os.getenv("XIAOTAO_GPTSOVITS_REF_AUDIO", ""),
            prompt_text=os.getenv("XIAOTAO_GPTSOVITS_PROMPT_TEXT", ""),
            prompt_lang=os.getenv("XIAOTAO_GPTSOVITS_PROMPT_LANG", "zh"),
        )
    delay_ms = float(os.getenv("XIAOTAO_MOCK_TTS_DELAY_MS", "5"))
    return MockTTSProvider(delay_ms=delay_ms)
