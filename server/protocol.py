"""Unified event envelope protocol and client message validation for Xiaotao V3 gateway.

Strictly aligned with frontend `src/core/events.js` and `src/config/scenes.js`:
  { eventId, sessionId, turnId, runId, sceneRevision, ts, type, actionId?, payload? }
"""

from __future__ import annotations

import time
import uuid
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError, field_validator


class EVENT_TYPES:
    SCENE_ENTER = "scene_enter"
    TURN_START = "turn_start"
    MODEL_CHUNK = "model_chunk"
    MODEL_AUDIO_CHUNK = "model_audio_chunk"
    MODEL_ACTION = "model_action"
    MODEL_DONE = "model_done"
    MODEL_ERROR = "model_error"
    MODEL_ABORTED = "model_aborted"
    INTERRUPT = "interrupt"
    CAPABILITIES = "capabilities"
    AUDIO_INPUT = "audio_input"
    ASR_RESULT = "asr_result"


VALID_MOODS: tuple[str, ...] = ("idle", "towel", "soft")

MOOD_TO_ACTION: dict[str, str] = {
    "idle": "idle",
    "towel": "hand_towel",
    "soft": "lower_voice",
}

ALLOWED_ACTIONS: frozenset[str] = frozenset(
    {"idle", "hand_towel", "lower_voice", "finish_action", "listen"}
)


def map_mood_to_action(mood: str | None) -> str:
    """Map mood tag to frontend-whitelisted actionId."""
    if not isinstance(mood, str):
        return "idle"
    return MOOD_TO_ACTION.get(mood.strip().lower(), "idle")


def create_id(prefix: str = "evt") -> str:
    """Generate a compact unique ID compatible with frontend createId()."""
    return f"{prefix}_{uuid.uuid4().hex[:12]}"


def now_ms() -> int:
    """Current Unix timestamp in milliseconds."""
    return int(time.time() * 1000)


def make_event(
    *,
    event_type: str,
    session_id: str = "default_session",
    turn_id: int = 0,
    run_id: str | None = None,
    scene_revision: int = 1,
    action_id: str | None = None,
    payload: dict[str, Any] | None = None,
    event_id: str | None = None,
    ts: int | None = None,
) -> dict[str, Any]:
    """Create a standardized event envelope 100% aligned with `src/core/events.js`."""
    if not isinstance(event_type, str) or not event_type.strip():
        raise ValueError('make_event requires a non-empty string "event_type"')

    envelope: dict[str, Any] = {
        "eventId": event_id or create_id("evt"),
        "sessionId": session_id or "default_session",
        "turnId": int(turn_id),
        "runId": run_id,
        "sceneRevision": int(scene_revision),
        "ts": int(ts) if ts is not None else now_ms(),
        "type": event_type,
    }
    if action_id is not None:
        envelope["actionId"] = action_id
    if payload is not None:
        envelope["payload"] = payload
    return envelope


class ChatMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    role: Literal["system", "user", "assistant"]
    content: str | list[dict[str, Any]]

    @field_validator("content")
    @classmethod
    def validate_non_empty_content(
        cls, value: str | list[dict[str, Any]]
    ) -> str | list[dict[str, Any]]:
        if isinstance(value, str):
            if len(value) < 1:
                raise ValueError("content 字符串不能为空")
            return value
        if isinstance(value, list):
            if len(value) < 1:
                raise ValueError("content 多模态内容列表不能为空")
            for idx, part in enumerate(value):
                if not isinstance(part, dict) or not part:
                    raise ValueError(f"content[{idx}] 必须为非空对象")
                part_type = part.get("type")
                if part_type == "image_url":
                    img = part.get("image_url")
                    url = img.get("url") if isinstance(img, dict) else img
                    if not isinstance(url, str) or not url.strip():
                        raise ValueError(f"content[{idx}].image_url.url 不能为空")
            return value
        raise ValueError("content 必须为字符串或非空多模态对象列表")


class TurnStartMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["turn_start"] = "turn_start"
    sessionId: str = Field(default="default_session", min_length=1)
    turnId: int = Field(default=1, ge=0)
    runId: str = Field(default_factory=lambda: create_id("run"), min_length=1)
    sceneRevision: int = Field(default=1, ge=1)
    messages: list[ChatMessage] = Field(min_length=1)
    enableTts: bool = True
    model: str | None = None
    voice: str | None = None


class InterruptMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["interrupt"] = "interrupt"
    sessionId: str = Field(default="default_session")
    turnId: int = Field(default=0, ge=0)
    runId: str | None = None
    sceneRevision: int = Field(default=1, ge=1)
    reason: str = Field(default="user_interrupt")


class AudioInputMessage(BaseModel):
    model_config = ConfigDict(extra="ignore")

    type: Literal["audio_input"] = "audio_input"
    sessionId: str = Field(default="default_session")
    turnId: int = Field(default=0, ge=0)
    runId: str | None = None
    sceneRevision: int = Field(default=1, ge=1)
    audioBase64: str = Field(min_length=1)
    mimeType: str = Field(default="audio/webm")
    language: str = Field(default="zh")


ClientMessage = TurnStartMessage | InterruptMessage | AudioInputMessage


class ProtocolValidationError(ValueError):
    """Raised when an incoming WebSocket message fails schema validation."""

    def __init__(self, message: str, *, code: str = "invalid_message") -> None:
        super().__init__(message)
        self.code = code


def _flatten_envelope(raw: dict[str, Any]) -> dict[str, Any]:
    """Allow clients to pass fields either top-level or nested inside `payload`."""
    merged = dict(raw)
    payload = raw.get("payload")
    if isinstance(payload, dict):
        for key, value in payload.items():
            if key not in merged or merged[key] is None:
                merged[key] = value
    return merged


def parse_client_message(raw: Any) -> ClientMessage:
    """Validate and parse an incoming WebSocket JSON frame."""
    if not isinstance(raw, dict):
        raise ProtocolValidationError("消息格式必须为 JSON 对象", code="invalid_json_object")

    msg_type = raw.get("type")
    if not isinstance(msg_type, str) or not msg_type.strip():
        raise ProtocolValidationError("缺少有效的消息类型字段 type", code="missing_type")

    merged = _flatten_envelope(raw)

    try:
        if msg_type == EVENT_TYPES.TURN_START:
            return TurnStartMessage.model_validate(merged)
        if msg_type == EVENT_TYPES.INTERRUPT:
            return InterruptMessage.model_validate(merged)
        if msg_type == EVENT_TYPES.AUDIO_INPUT:
            return AudioInputMessage.model_validate(merged)
    except ValidationError as exc:
        first_err = exc.errors()[0] if exc.errors() else {}
        loc = ".".join(str(part) for part in first_err.get("loc", ()))
        msg = first_err.get("msg", "参数校验失败")
        detail = f"{loc}: {msg}" if loc else msg
        raise ProtocolValidationError(f"消息校验失败 ({msg_type}): {detail}", code="validation_error") from exc

    raise ProtocolValidationError(f"不支持的上行消息类型: {msg_type}", code="unsupported_type")
