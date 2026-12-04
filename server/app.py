"""FastAPI full-duplex voice & Agent gateway for Xiaotao V3/V4.

Endpoints:
- GET  /health               : Service health & configured provider names (zero key leakage).
- GET  /api/capabilities     : Server capability manifest (TTS/ASR/managed LLM/V4 protocol status).
- POST /v1/chat/completions  : OpenAI-compatible chat completions API (non-streaming & SSE streaming),
                               protected by independent psychological safety guardrail, zero key leakage.
- POST /api/webhooks/trigger : Webhook intake for NFC stickers, iOS Shortcuts, and scheduled scripts;
                               broadcasts `webhook_trigger` events to all active WebSocket clients.
- WS   /ws/chat              : Full-duplex streaming WebSocket gateway with inline multi-mood/expr
                               transitions, per-sentence TTS mood routing, independent safety
                               guardrail, and strict runId & sceneRevision concurrency guards.

Privacy invariant:
- Strictly stateless; never persists user chat transcripts or raw audio to disk.
- All credentials & endpoints are read exclusively from environment variables / `.env`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import re
import time
from pathlib import Path
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response, StreamingResponse
from fastapi.staticfiles import StaticFiles
from pydantic import BaseModel, ConfigDict, Field

from .asr_provider import BaseASRProvider, create_asr_provider_from_env
from .llm_provider import (
    BaseLLMProvider,
    LLMProviderError,
    create_llm_provider_from_env,
    load_env_file,
)
from .protocol import (
    EVENT_TYPES,
    AudioInputMessage,
    ChatMessage,
    InterruptMessage,
    ProtocolValidationError,
    TurnStartMessage,
    create_id,
    make_event,
    map_mood_to_action,
    now_ms,
    parse_client_message,
)
from .safety_guardrail import evaluate_user_input_safety
from .sentence_splitter import StreamingSentenceSplitter, infer_fallback_mood
from .tts_provider import BaseTTSProvider, create_tts_provider_from_env
from .video_provider import (
    VIDEO_SLOTS,
    BaseVideoProvider,
    VideoProviderError,
    create_video_provider_from_env,
)

logger = logging.getLogger("xiaotao.gateway")

GATEWAY_VERSION = "4.0.0"
DEFAULT_CORS_ORIGIN_REGEX = (
    r"^(https://[a-zA-Z0-9-]+\.(github\.io|trycloudflare\.com)|https?://(localhost|127\.0\.0\.1)(:\d+)?)$"
)
_SECRET_KEY_RE = re.compile(r"sk-[A-Za-z0-9_\-]{6,}")


def _sanitize_public_text(text: str) -> str:
    """Ensure API key patterns can never leak into outbound HTTP/WS error messages."""
    if not isinstance(text, str):
        return ""
    return _SECRET_KEY_RE.sub("[REDACTED]", text)


def _extract_plain_content(content: Any) -> str:
    if isinstance(content, str):
        return content
    if isinstance(content, list):
        parts: list[str] = []
        for item in content:
            if isinstance(item, dict) and item.get("type") == "text" and isinstance(item.get("text"), str):
                parts.append(item["text"])
        return "\n".join(parts)
    return ""


def _extract_last_user_text(messages: list[Any]) -> str:
    for msg in reversed(messages):
        role = msg.role if hasattr(msg, "role") else (msg.get("role") if isinstance(msg, dict) else None)
        if role == "user":
            content = msg.content if hasattr(msg, "content") else msg.get("content")
            return _extract_plain_content(content).strip()
    return ""


def _parse_extra_cors_origins() -> list[str]:
    raw = os.getenv("XIAOTAO_CORS_ORIGINS", "").strip()
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


class OpenAIChatCompletionRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    model: str | None = None
    messages: list[ChatMessage] = Field(min_length=1)
    stream: bool = False
    temperature: float | None = None
    max_tokens: int | None = None


class WebhookTriggerRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    event: str = Field(default="custom", min_length=1)
    source: str = Field(default="external_webhook", min_length=1)
    sceneId: str | None = None
    message: str | None = None
    payload: dict[str, Any] = Field(default_factory=dict)


class VideoGenerateRequest(BaseModel):
    model_config = ConfigDict(extra="ignore")

    slot: str = Field(default="idle", min_length=1)
    imageDataUrl: str = Field(min_length=1)
    characterName: str | None = None
    prompt: str | None = None
    duration: int | None = Field(default=None, ge=2, le=20)
    aspectRatio: str | None = None


class _ConnectionState:
    """Per-WebSocket connection state with serialized sends and stale-run fencing."""

    def __init__(self, websocket: WebSocket) -> None:
        self.ws = websocket
        self.send_lock = asyncio.Lock()
        self.active_task: asyncio.Task[None] | None = None
        self.active_run_id: str | None = None
        self.active_session_id: str = "default_session"
        self.active_turn_id: int = 0
        self.current_scene_revision: int = 1
        self.closed: bool = False

    async def send_event(self, event: dict[str, Any]) -> bool:
        async with self.send_lock:
            if self.closed:
                return False
            try:
                await self.ws.send_json(event)
                return True
            except Exception:
                self.closed = True
                return False

    async def send_if_current(
        self,
        event: dict[str, Any],
        *,
        run_id: str,
        scene_revision: int,
    ) -> bool:
        """Atomically verify runId + sceneRevision before emitting any frame."""
        async with self.send_lock:
            if self.closed:
                return False
            if self.active_run_id != run_id or self.current_scene_revision != scene_revision:
                return False
            try:
                await self.ws.send_json(event)
                return True
            except Exception:
                self.closed = True
                return False

    async def cancel_active_run(
        self,
        *,
        reason: str,
        requested_run_id: str | None = None,
        requested_revision: int | None = None,
        bump_revision: bool = False,
        emit_aborted: bool = True,
        session_id: str | None = None,
        turn_id: int | None = None,
    ) -> None:
        async with self.send_lock:
            prev_task = self.active_task
            prev_run_id = self.active_run_id
            prev_session_id = session_id or self.active_session_id
            prev_turn_id = turn_id if turn_id is not None else self.active_turn_id

            if bump_revision:
                next_rev = self.current_scene_revision + 1
                if requested_revision is not None:
                    next_rev = max(next_rev, int(requested_revision))
                self.current_scene_revision = next_rev
            elif requested_revision is not None:
                self.current_scene_revision = max(self.current_scene_revision, int(requested_revision))

            # Fence off any in-flight emissions from the previous run immediately.
            self.active_task = None
            self.active_run_id = None
            aborted_revision = self.current_scene_revision

        if prev_task is not None and not prev_task.done():
            prev_task.cancel()
            try:
                await prev_task
            except asyncio.CancelledError:
                pass
            except Exception:
                pass

        target_run_id = prev_run_id or requested_run_id
        if emit_aborted and target_run_id is not None:
            aborted_event = make_event(
                event_type=EVENT_TYPES.MODEL_ABORTED,
                session_id=prev_session_id,
                turn_id=prev_turn_id,
                run_id=target_run_id,
                scene_revision=aborted_revision,
                payload={
                    "reason": reason,
                    "abortedRunId": target_run_id,
                },
            )
            await self.send_event(aborted_event)


def create_app(
    *,
    llm_provider: BaseLLMProvider | None = None,
    tts_provider: BaseTTSProvider | None = None,
    asr_provider: BaseASRProvider | None = None,
    video_provider: BaseVideoProvider | None = None,
    static_dist_dir: Path | None = None,
) -> FastAPI:
    """Create and configure the Xiaotao V3/V4 FastAPI gateway application."""
    load_env_file()

    llm = llm_provider or create_llm_provider_from_env()
    tts = tts_provider or create_tts_provider_from_env()
    asr = asr_provider or create_asr_provider_from_env()
    video = video_provider or create_video_provider_from_env()

    serve_static_flag = (os.getenv("XIAOTAO_SERVE_STATIC", "1") or "1").strip().lower() not in {"0", "false", "no", "off"}
    resolved_dist_dir = static_dist_dir if static_dist_dir is not None else (Path(__file__).resolve().parent.parent / "dist")
    static_ui_mounted = bool(serve_static_flag and resolved_dist_dir.is_dir() and (resolved_dist_dir / "index.html").is_file())

    application = FastAPI(
        title="Xiaotao V4 Full-Duplex Voice & Agent Gateway",
        version=GATEWAY_VERSION,
        docs_url="/docs",
        redoc_url=None,
    )

    extra_origins = _parse_extra_cors_origins()
    application.add_middleware(
        CORSMiddleware,
        allow_origins=extra_origins,
        allow_origin_regex=DEFAULT_CORS_ORIGIN_REGEX,
        allow_credentials=False,
        allow_methods=["GET", "POST", "OPTIONS"],
        allow_headers=["*"],
    )

    active_connections: set[_ConnectionState] = set()

    application.state.llm_provider = llm
    application.state.tts_provider = tts
    application.state.asr_provider = asr
    application.state.video_provider = video
    application.state.active_connections = active_connections

    def build_capabilities_payload() -> dict[str, Any]:
        return {
            "protocolVersion": "4.0",
            "ttsEnabled": tts.enabled,
            "ttsProvider": tts.name,
            "asrEnabled": asr.enabled,
            "asrProvider": asr.name,
            "supportsEmotionAsr": bool(asr.supports_emotion_asr),
            "managedLlm": llm.is_configured,
            "llmProvider": llm.name,
            "defaultModel": llm.default_model,
            "videoEnabled": bool(video.enabled),
            "videoProvider": video.name,
            "videoModel": video.model,
            "videoSlots": list(VIDEO_SLOTS),
            "videoGenerateEndpoint": "/api/video/generate",
            "staticUiMounted": static_ui_mounted,
            "bargeInSupported": True,
            "inlineMultiMood": True,
            "safetyGuardrail": True,
            "openAiCompatEndpoint": "/v1/chat/completions",
            "webhookEndpoint": "/api/webhooks/trigger",
        }

    @application.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "xiaotao-v3-gateway",
            "version": GATEWAY_VERSION,
            "asrProvider": asr.name,
            "ttsProvider": tts.name,
            "videoProvider": video.name,
            "videoEnabled": bool(video.enabled),
            "staticUiMounted": static_ui_mounted,
            "supportsEmotionAsr": bool(asr.supports_emotion_asr),
            "onlineClients": sum(1 for c in active_connections if not c.closed),
            "providers": {
                "llm": llm.name,
                "tts": tts.name,
                "asr": asr.name,
                "video": video.name,
            },
        }

    @application.get("/api/capabilities")
    async def capabilities() -> dict[str, Any]:
        return build_capabilities_payload()

    @application.post("/v1/chat/completions")
    async def openai_chat_completions(req: OpenAIChatCompletionRequest) -> Any:
        """OpenAI-compatible Chat Completions endpoint (streaming + non-streaming).

        Protected by the independent psychological safety guardrail and guaranteed
        not to leak any configured API keys.
        """
        resolved_model = (req.model or "").strip() or llm.default_model
        completion_id = f"chatcmpl-{create_id('xt')}"
        created_ts = int(time.time())

        last_user_text = _extract_last_user_text(req.messages)
        safety = evaluate_user_input_safety(last_user_text)

        if safety.get("triggered"):
            safety_meta = {
                "triggered": True,
                "severity": safety["severity"],
                "category": safety["category"],
                "resources": safety["resources"],
            }
            reply_text = safety["replyText"]

            if req.stream:
                async def _safety_sse_gen():
                    role_chunk = {
                        "id": completion_id,
                        "object": "chat.completion.chunk",
                        "created": created_ts,
                        "model": resolved_model,
                        "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
                    }
                    yield f"data: {json.dumps(role_chunk, ensure_ascii=False)}\n\n"

                    content_chunk = {
                        "id": completion_id,
                        "object": "chat.completion.chunk",
                        "created": created_ts,
                        "model": resolved_model,
                        "choices": [{"index": 0, "delta": {"content": reply_text}, "finish_reason": None}],
                        "safety_intervention": safety_meta,
                    }
                    yield f"data: {json.dumps(content_chunk, ensure_ascii=False)}\n\n"

                    stop_chunk = {
                        "id": completion_id,
                        "object": "chat.completion.chunk",
                        "created": created_ts,
                        "model": resolved_model,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                        "safety_intervention": safety_meta,
                    }
                    yield f"data: {json.dumps(stop_chunk, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"

                return StreamingResponse(
                    _safety_sse_gen(),
                    media_type="text/event-stream",
                    headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
                )

            return JSONResponse(
                status_code=200,
                content={
                    "id": completion_id,
                    "object": "chat.completion",
                    "created": created_ts,
                    "model": resolved_model,
                    "choices": [
                        {
                            "index": 0,
                            "message": {
                                "role": "assistant",
                                "content": reply_text,
                            },
                            "finish_reason": "stop",
                        }
                    ],
                    "usage": {
                        "prompt_tokens": 0,
                        "completion_tokens": 0,
                        "total_tokens": 0,
                    },
                    "safety_intervention": safety_meta,
                },
            )

        if not llm.is_configured:
            return JSONResponse(
                status_code=401,
                content={
                    "error": {
                        "message": "服务端未配置 LLM API Key（请在 server/.env 中配置或切换本地 Ollama / mock 模式）。",
                        "type": "missing_api_key",
                        "code": "missing_api_key",
                    }
                },
            )

        chat_messages = [{"role": m.role, "content": m.content} for m in req.messages]

        if req.stream:
            async def _sse_gen():
                splitter = StreamingSentenceSplitter()
                role_chunk = {
                    "id": completion_id,
                    "object": "chat.completion.chunk",
                    "created": created_ts,
                    "model": resolved_model,
                    "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
                }
                yield f"data: {json.dumps(role_chunk, ensure_ascii=False)}\n\n"

                try:
                    async for raw_delta in llm.stream_chat(chat_messages, model=resolved_model):
                        res = splitter.push(raw_delta)
                        if res.text_delta:
                            chunk_obj = {
                                "id": completion_id,
                                "object": "chat.completion.chunk",
                                "created": created_ts,
                                "model": resolved_model,
                                "choices": [
                                    {
                                        "index": 0,
                                        "delta": {"content": res.text_delta},
                                        "finish_reason": None,
                                    }
                                ],
                            }
                            yield f"data: {json.dumps(chunk_obj, ensure_ascii=False)}\n\n"

                    tail = splitter.flush()
                    if tail.text_delta:
                        chunk_obj = {
                            "id": completion_id,
                            "object": "chat.completion.chunk",
                            "created": created_ts,
                            "model": resolved_model,
                            "choices": [
                                {
                                    "index": 0,
                                    "delta": {"content": tail.text_delta},
                                    "finish_reason": None,
                                }
                            ],
                        }
                        yield f"data: {json.dumps(chunk_obj, ensure_ascii=False)}\n\n"

                    stop_chunk = {
                        "id": completion_id,
                        "object": "chat.completion.chunk",
                        "created": created_ts,
                        "model": resolved_model,
                        "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                    }
                    yield f"data: {json.dumps(stop_chunk, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                except LLMProviderError as exc:
                    err_obj = {
                        "error": {
                            "message": _sanitize_public_text(exc.message),
                            "type": exc.reason,
                            "code": exc.code,
                        }
                    }
                    yield f"data: {json.dumps(err_obj, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"
                except Exception as exc:
                    err_obj = {
                        "error": {
                            "message": _sanitize_public_text(f"网关流式响应异常：{exc}"),
                            "type": "internal_error",
                            "code": "internal_error",
                        }
                    }
                    yield f"data: {json.dumps(err_obj, ensure_ascii=False)}\n\n"
                    yield "data: [DONE]\n\n"

            return StreamingResponse(
                _sse_gen(),
                media_type="text/event-stream",
                headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
            )

        # Non-streaming OpenAI chat completion
        splitter = StreamingSentenceSplitter()
        try:
            async for raw_delta in llm.stream_chat(chat_messages, model=resolved_model):
                splitter.push(raw_delta)
            splitter.flush()
        except LLMProviderError as exc:
            return JSONResponse(
                status_code=exc.status or 502,
                content={
                    "error": {
                        "message": _sanitize_public_text(exc.message),
                        "type": exc.reason,
                        "code": exc.code,
                    }
                },
            )
        except Exception as exc:
            return JSONResponse(
                status_code=500,
                content={
                    "error": {
                        "message": _sanitize_public_text(f"网关处理异常：{exc}"),
                        "type": "internal_error",
                        "code": "internal_error",
                    }
                },
            )

        clean_reply = splitter.full_text
        return JSONResponse(
            status_code=200,
            content={
                "id": completion_id,
                "object": "chat.completion",
                "created": created_ts,
                "model": resolved_model,
                "choices": [
                    {
                        "index": 0,
                        "message": {
                            "role": "assistant",
                            "content": clean_reply,
                        },
                        "finish_reason": "stop",
                    }
                ],
                "usage": {
                    "prompt_tokens": 0,
                    "completion_tokens": 0,
                    "total_tokens": 0,
                },
                "xiaotao_meta": {
                    "mood": splitter.detected_mood or infer_fallback_mood(clean_reply),
                    "expr": splitter.detected_expr,
                },
            },
        )

    @application.post("/api/webhooks/trigger")
    async def webhook_trigger(req: WebhookTriggerRequest) -> dict[str, Any]:
        """Broadcast external webhook triggers (NFC stickers, iOS Shortcuts, cron) to online WS clients."""
        event_id = create_id("evt")
        ts = now_ms()
        snapshot_conns = [c for c in list(active_connections) if not c.closed]
        online_clients = len(snapshot_conns)

        trigger_payload: dict[str, Any] = {
            "event": req.event,
            "source": req.source,
            "sceneId": req.sceneId,
            "message": req.message,
            "data": req.payload,
        }

        delivered = 0
        for conn in snapshot_conns:
            evt = make_event(
                event_type="webhook_trigger",
                session_id=conn.active_session_id,
                turn_id=conn.active_turn_id,
                run_id=None,
                scene_revision=conn.current_scene_revision,
                payload=trigger_payload,
                event_id=event_id,
                ts=ts,
            )
            if await conn.send_event(evt):
                delivered += 1

        return {
            "ok": True,
            "status": "accepted",
            "event": req.event,
            "source": req.source,
            "onlineClients": online_clients,
            "deliveredClients": delivered,
            "eventId": event_id,
            "ts": ts,
        }

    @application.post("/api/video/generate")
    async def video_generate(req: VideoGenerateRequest) -> Any:
        """Submit an async Image-to-Video task using server-side credentials only (zero browser key exposure)."""
        try:
            task = await video.submit_generation(
                slot=req.slot.strip().lower(),
                image_data_url=req.imageDataUrl,
                prompt=req.prompt or "",
                character_name=req.characterName or "",
                duration=req.duration,
                aspect_ratio=req.aspectRatio,
            )
            return {
                "ok": True,
                "taskId": task.task_id,
                "slot": task.slot,
                "provider": task.provider,
                "model": task.model,
                "status": task.status,
                "progress": task.progress,
                "downloadUrl": f"/api/video/tasks/{task.task_id}/download" if task.status == "completed" else None,
            }
        except VideoProviderError as exc:
            return JSONResponse(
                status_code=exc.status or 502,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(exc.message),
                        "code": exc.code,
                        "type": exc.reason,
                    },
                },
            )
        except Exception as exc:
            return JSONResponse(
                status_code=500,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(f"视频生成网关异常：{exc}"),
                        "code": "video_internal_error",
                        "type": "internal_error",
                    },
                },
            )

    @application.get("/api/video/tasks/{task_id}")
    async def video_task_status(task_id: str) -> Any:
        """Poll an async Image-to-Video task and return normalized status + same-origin download path."""
        try:
            task = await video.poll_task(task_id)
            return {
                "ok": True,
                "taskId": task.task_id,
                "slot": task.slot,
                "provider": task.provider,
                "model": task.model,
                "status": task.status,
                "progress": task.progress,
                "error": _sanitize_public_text(task.error) if task.error else None,
                "downloadUrl": f"/api/video/tasks/{task.task_id}/download" if task.status == "completed" else None,
            }
        except VideoProviderError as exc:
            return JSONResponse(
                status_code=exc.status or 502,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(exc.message),
                        "code": exc.code,
                        "type": exc.reason,
                    },
                },
            )
        except Exception as exc:
            return JSONResponse(
                status_code=500,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(f"查询视频任务异常：{exc}"),
                        "code": "video_internal_error",
                        "type": "internal_error",
                    },
                },
            )

    @application.get("/api/video/tasks/{task_id}/download")
    async def video_task_download(task_id: str) -> Any:
        """Proxy-download the finished MP4 from upstream CDN so the browser can save it permanently in IndexedDB."""
        try:
            content, content_type = await video.download_video(task_id)
            return Response(
                content=content,
                media_type=content_type or "video/mp4",
                headers={
                    "Cache-Control": "no-store",
                    "X-Content-Type-Options": "nosniff",
                },
            )
        except VideoProviderError as exc:
            return JSONResponse(
                status_code=exc.status or 502,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(exc.message),
                        "code": exc.code,
                        "type": exc.reason,
                    },
                },
            )
        except Exception as exc:
            return JSONResponse(
                status_code=500,
                content={
                    "ok": False,
                    "error": {
                        "message": _sanitize_public_text(f"下载视频文件异常：{exc}"),
                        "code": "video_internal_error",
                        "type": "internal_error",
                    },
                },
            )

    async def run_turn_pipeline(
        state: _ConnectionState,
        msg: TurnStartMessage,
        scene_revision: int,
    ) -> None:
        started_at = time.monotonic()
        splitter = StreamingSentenceSplitter()
        detected_mood: str | None = None
        detected_expr: str | None = None
        detected_action_id: str | None = None
        last_emitted_pair: tuple[str | None, str | None] = (None, None)
        has_explicit_tag = False
        action_emitted_count = 0
        enqueued_sentence_count = 0
        tts_warnings: list[str] = []
        audio_seq = 0

        # Independent psychological crisis guardrail (runs before LLM roleplay)
        last_user_text = _extract_last_user_text(msg.messages)
        safety = evaluate_user_input_safety(last_user_text)
        if safety.get("triggered"):
            safety_meta: dict[str, Any] = {
                "triggered": True,
                "severity": safety["severity"],
                "category": safety["category"],
                "resources": safety["resources"],
            }
            reply_text = safety["replyText"]

            action_evt = make_event(
                event_type=EVENT_TYPES.MODEL_ACTION,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                action_id="lower_voice",
                payload={
                    "mood": "soft",
                    "action": "lower_voice",
                    "expr": None,
                    "seq": 1,
                },
            )
            await state.send_if_current(action_evt, run_id=msg.runId, scene_revision=scene_revision)

            chunk_evt = make_event(
                event_type=EVENT_TYPES.MODEL_CHUNK,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                payload={
                    "delta": reply_text,
                    "text": reply_text,
                    "safety_intervention": safety_meta,
                },
            )
            await state.send_if_current(chunk_evt, run_id=msg.runId, scene_revision=scene_revision)

            latency_ms = int((time.monotonic() - started_at) * 1000)
            done_evt = make_event(
                event_type=EVENT_TYPES.MODEL_DONE,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                payload={
                    "text": reply_text,
                    "mood": "soft",
                    "expr": None,
                    "action": "lower_voice",
                    "audioChunks": 0,
                    "latencyMs": latency_ms,
                    "safety_intervention": safety_meta,
                },
            )
            await state.send_if_current(done_evt, run_id=msg.runId, scene_revision=scene_revision)
            async with state.send_lock:
                if state.active_run_id == msg.runId:
                    state.active_run_id = None
                    state.active_task = None
            return

        use_tts = bool(msg.enableTts and tts.enabled)
        tts_queue: asyncio.Queue[tuple[str, str | None] | None] = asyncio.Queue()

        async def emit_action(
            mood: str,
            expr: str | None = None,
            *,
            seq: int | None = None,
            explicit: bool = False,
        ) -> None:
            nonlocal detected_mood, detected_expr, detected_action_id
            nonlocal last_emitted_pair, has_explicit_tag, action_emitted_count
            if not mood:
                return
            norm_mood = mood.strip().lower()
            if not norm_mood:
                return
            norm_expr = expr.strip().lower() if isinstance(expr, str) and expr.strip() else None

            if (norm_mood, norm_expr) == last_emitted_pair:
                return

            last_emitted_pair = (norm_mood, norm_expr)
            detected_mood = norm_mood
            detected_expr = norm_expr
            detected_action_id = map_mood_to_action(norm_mood)
            action_emitted_count += 1
            if explicit:
                has_explicit_tag = True

            evt = make_event(
                event_type=EVENT_TYPES.MODEL_ACTION,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                action_id=detected_action_id,
                payload={
                    "mood": detected_mood,
                    "action": detected_action_id,
                    "expr": detected_expr,
                    "seq": seq if seq is not None else max(1, enqueued_sentence_count + 1),
                },
            )
            await state.send_if_current(evt, run_id=msg.runId, scene_revision=scene_revision)

        async def tts_worker() -> None:
            nonlocal audio_seq
            while True:
                item = await tts_queue.get()
                if item is None:
                    return
                sentence, sentence_mood = item
                active_mood = sentence_mood or detected_mood or "idle"
                chunk, warning = await tts.safe_synthesize(
                    sentence,
                    voice=msg.voice,
                    mood=active_mood,
                )
                if warning:
                    tts_warnings.append(warning)
                if chunk is None:
                    continue
                audio_seq += 1
                evt = make_event(
                    event_type=EVENT_TYPES.MODEL_AUDIO_CHUNK,
                    session_id=msg.sessionId,
                    turn_id=msg.turnId,
                    run_id=msg.runId,
                    scene_revision=scene_revision,
                    payload={
                        "runId": msg.runId,
                        "sceneRevision": scene_revision,
                        "seq": audio_seq,
                        "mimeType": chunk.mime_type,
                        "audioBase64": chunk.audio_base64,
                        "text": chunk.text,
                        "durationMs": chunk.duration_ms,
                        "mood": active_mood,
                    },
                )
                sent = await state.send_if_current(evt, run_id=msg.runId, scene_revision=scene_revision)
                if not sent:
                    return

        tts_task: asyncio.Task[None] | None = None
        if use_tts:
            tts_task = asyncio.create_task(tts_worker())

        try:
            chat_messages = [{"role": m.role, "content": m.content} for m in msg.messages]

            async for raw_delta in llm.stream_chat(chat_messages, model=msg.model):
                if state.active_run_id != msg.runId or state.current_scene_revision != scene_revision:
                    return

                res = splitter.push(raw_delta)
                if res.mood_events:
                    for ev in res.mood_events:
                        await emit_action(ev.mood, ev.expr, seq=ev.sentence_seq, explicit=True)
                elif res.mood:
                    await emit_action(res.mood, res.expr, seq=max(1, enqueued_sentence_count + 1), explicit=True)

                if res.text_delta:
                    chunk_evt = make_event(
                        event_type=EVENT_TYPES.MODEL_CHUNK,
                        session_id=msg.sessionId,
                        turn_id=msg.turnId,
                        run_id=msg.runId,
                        scene_revision=scene_revision,
                        payload={
                            "delta": res.text_delta,
                            "text": splitter.full_text,
                        },
                    )
                    sent = await state.send_if_current(
                        chunk_evt, run_id=msg.runId, scene_revision=scene_revision
                    )
                    if not sent:
                        return

                    if not has_explicit_tag and action_emitted_count == 0 and len(splitter.full_text) >= 18:
                        inferred = infer_fallback_mood(splitter.full_text)
                        if inferred and inferred != "idle":
                            await emit_action(inferred, None, seq=1, explicit=False)

                if res.sentences:
                    fallback_mood = detected_mood or infer_fallback_mood(splitter.full_text)
                    for sentence in res.sentences:
                        enqueued_sentence_count += 1
                        if use_tts:
                            per_sentence_mood = getattr(sentence, "mood", None) or fallback_mood
                            tts_queue.put_nowait((str(sentence), per_sentence_mood))

            # Flush trailing buffers
            tail = splitter.flush()
            if tail.mood_events:
                for ev in tail.mood_events:
                    await emit_action(ev.mood, ev.expr, seq=ev.sentence_seq, explicit=True)
            elif tail.mood:
                await emit_action(tail.mood, tail.expr, seq=max(1, enqueued_sentence_count + 1), explicit=True)

            if tail.text_delta:
                chunk_evt = make_event(
                    event_type=EVENT_TYPES.MODEL_CHUNK,
                    session_id=msg.sessionId,
                    turn_id=msg.turnId,
                    run_id=msg.runId,
                    scene_revision=scene_revision,
                    payload={
                        "delta": tail.text_delta,
                        "text": splitter.full_text,
                    },
                )
                sent = await state.send_if_current(
                    chunk_evt, run_id=msg.runId, scene_revision=scene_revision
                )
                if not sent:
                    return

            if not splitter.full_text.strip():
                raise LLMProviderError(
                    "没有收到有效回复，请重试。",
                    code="empty_reply",
                    reason="empty_reply",
                )

            if not has_explicit_tag and action_emitted_count == 0:
                inferred = infer_fallback_mood(splitter.full_text)
                if inferred:
                    await emit_action(inferred, None, seq=1, explicit=False)

            if tail.sentences:
                fallback_mood = detected_mood or infer_fallback_mood(splitter.full_text)
                for sentence in tail.sentences:
                    enqueued_sentence_count += 1
                    if use_tts:
                        per_sentence_mood = getattr(sentence, "mood", None) or fallback_mood
                        tts_queue.put_nowait((str(sentence), per_sentence_mood))

            if tts_task is not None:
                tts_queue.put_nowait(None)
                await tts_task

            latency_ms = int((time.monotonic() - started_at) * 1000)
            done_payload: dict[str, Any] = {
                "text": splitter.full_text,
                "mood": detected_mood,
                "expr": detected_expr,
                "action": detected_action_id,
                "audioChunks": audio_seq,
                "latencyMs": latency_ms,
            }
            if tts_warnings:
                done_payload["ttsWarnings"] = tts_warnings

            done_evt = make_event(
                event_type=EVENT_TYPES.MODEL_DONE,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                payload=done_payload,
            )
            await state.send_if_current(done_evt, run_id=msg.runId, scene_revision=scene_revision)

        except asyncio.CancelledError:
            raise
        except LLMProviderError as exc:
            latency_ms = int((time.monotonic() - started_at) * 1000)
            err_evt = make_event(
                event_type=EVENT_TYPES.MODEL_ERROR,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                payload={
                    "message": _sanitize_public_text(exc.message),
                    "status": exc.status,
                    "code": exc.code,
                    "reason": exc.reason,
                    "latencyMs": latency_ms,
                },
            )
            await state.send_if_current(err_evt, run_id=msg.runId, scene_revision=scene_revision)
        except Exception as exc:
            logger.exception("Unexpected error during turn pipeline")
            latency_ms = int((time.monotonic() - started_at) * 1000)
            err_evt = make_event(
                event_type=EVENT_TYPES.MODEL_ERROR,
                session_id=msg.sessionId,
                turn_id=msg.turnId,
                run_id=msg.runId,
                scene_revision=scene_revision,
                payload={
                    "message": _sanitize_public_text(f"网关处理异常：{exc}"),
                    "status": 500,
                    "code": "internal_error",
                    "reason": "internal_error",
                    "latencyMs": latency_ms,
                },
            )
            await state.send_if_current(err_evt, run_id=msg.runId, scene_revision=scene_revision)
        finally:
            if tts_task is not None and not tts_task.done():
                tts_task.cancel()
                try:
                    await tts_task
                except asyncio.CancelledError:
                    pass
                except Exception:
                    pass
            async with state.send_lock:
                if state.active_run_id == msg.runId:
                    state.active_run_id = None
                    state.active_task = None

    @application.websocket("/ws/chat")
    async def ws_chat(websocket: WebSocket) -> None:
        await websocket.accept()
        state = _ConnectionState(websocket)
        active_connections.add(state)

        # Advertise server capabilities immediately on connect
        cap_evt = make_event(
            event_type=EVENT_TYPES.CAPABILITIES,
            session_id=state.active_session_id,
            turn_id=0,
            run_id=None,
            scene_revision=state.current_scene_revision,
            payload=build_capabilities_payload(),
        )
        await state.send_event(cap_evt)

        try:
            while True:
                raw_text = await websocket.receive_text()
                try:
                    raw_obj = json.loads(raw_text)
                except json.JSONDecodeError:
                    err_evt = make_event(
                        event_type=EVENT_TYPES.MODEL_ERROR,
                        session_id=state.active_session_id,
                        turn_id=state.active_turn_id,
                        run_id=state.active_run_id,
                        scene_revision=state.current_scene_revision,
                        payload={
                            "message": "收到无法解析的 JSON 帧。",
                            "code": "invalid_json",
                            "reason": "invalid_json",
                        },
                    )
                    await state.send_event(err_evt)
                    continue

                try:
                    client_msg = parse_client_message(raw_obj)
                except ProtocolValidationError as exc:
                    err_evt = make_event(
                        event_type=EVENT_TYPES.MODEL_ERROR,
                        session_id=str(raw_obj.get("sessionId") or state.active_session_id)
                        if isinstance(raw_obj, dict)
                        else state.active_session_id,
                        turn_id=int(raw_obj.get("turnId") or state.active_turn_id)
                        if isinstance(raw_obj, dict) and str(raw_obj.get("turnId", "")).isdigit()
                        else state.active_turn_id,
                        run_id=raw_obj.get("runId") if isinstance(raw_obj, dict) else None,
                        scene_revision=state.current_scene_revision,
                        payload={
                            "message": str(exc),
                            "code": exc.code,
                            "reason": "validation_error",
                        },
                    )
                    await state.send_event(err_evt)
                    continue

                if isinstance(client_msg, InterruptMessage):
                    await state.cancel_active_run(
                        reason=client_msg.reason or "user_interrupt",
                        requested_run_id=client_msg.runId,
                        requested_revision=client_msg.sceneRevision,
                        bump_revision=True,
                        emit_aborted=True,
                        session_id=client_msg.sessionId,
                        turn_id=client_msg.turnId,
                    )
                    continue

                if isinstance(client_msg, AudioInputMessage):
                    asr_result = await asr.transcribe(
                        client_msg.audioBase64,
                        mime_type=client_msg.mimeType,
                        language=client_msg.language,
                    )
                    asr_evt = make_event(
                        event_type=EVENT_TYPES.ASR_RESULT,
                        session_id=client_msg.sessionId,
                        turn_id=client_msg.turnId,
                        run_id=client_msg.runId,
                        scene_revision=max(state.current_scene_revision, client_msg.sceneRevision),
                        payload=asr_result.to_payload(),
                    )
                    await state.send_event(asr_evt)
                    continue

                if isinstance(client_msg, TurnStartMessage):
                    # Preempt any in-flight run before starting the new turn
                    had_active = state.active_task is not None and not state.active_task.done()
                    if had_active or state.active_run_id is not None:
                        await state.cancel_active_run(
                            reason="preempted_by_new_turn",
                            requested_revision=None,
                            bump_revision=False,
                            emit_aborted=True,
                        )

                    async with state.send_lock:
                        next_rev = max(state.current_scene_revision, client_msg.sceneRevision)
                        state.current_scene_revision = next_rev
                        state.active_run_id = client_msg.runId
                        state.active_session_id = client_msg.sessionId
                        state.active_turn_id = client_msg.turnId
                        task = asyncio.create_task(run_turn_pipeline(state, client_msg, next_rev))
                        state.active_task = task

        except WebSocketDisconnect:
            pass
        finally:
            state.closed = True
            active_connections.discard(state)
            await state.cancel_active_run(reason="disconnect", emit_aborted=False)

    if static_ui_mounted:
        index_html_path = resolved_dist_dir / "index.html"

        @application.get("/", include_in_schema=False)
        async def serve_frontend_index() -> Response:
            return Response(
                content=index_html_path.read_bytes(),
                media_type="text/html; charset=utf-8",
                headers={"Cache-Control": "no-cache"},
            )

        application.mount(
            "/",
            StaticFiles(directory=str(resolved_dist_dir), html=True),
            name="xiaotao_frontend_dist",
        )

    return application


app = create_app()
