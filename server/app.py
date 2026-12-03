"""FastAPI full-duplex voice & Agent gateway for Xiaotao V3.

Endpoints:
- GET  /health           : Service health & configured provider names (zero key leakage).
- GET  /api/capabilities : Server capability manifest (TTS/ASR/managed LLM status).
- WS   /ws/chat          : Full-duplex streaming WebSocket gateway with strict runId &
                           sceneRevision concurrency guards and millisecond barge-in abort.

Privacy invariant:
- Strictly stateless; never persists user chat transcripts or raw audio to disk.
- All credentials & endpoints are read exclusively from environment variables / `.env`.
"""

from __future__ import annotations

import asyncio
import json
import logging
import os
import time
from typing import Any

from fastapi import FastAPI, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware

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
    InterruptMessage,
    ProtocolValidationError,
    TurnStartMessage,
    make_event,
    map_mood_to_action,
    parse_client_message,
)
from .sentence_splitter import StreamingSentenceSplitter, infer_fallback_mood
from .tts_provider import BaseTTSProvider, create_tts_provider_from_env

logger = logging.getLogger("xiaotao.gateway")

GATEWAY_VERSION = "3.0.0"
DEFAULT_CORS_ORIGIN_REGEX = r"^(https://[a-zA-Z0-9-]+\.github\.io|https?://(localhost|127\.0\.0\.1)(:\d+)?)$"


def _parse_extra_cors_origins() -> list[str]:
    raw = os.getenv("XIAOTAO_CORS_ORIGINS", "").strip()
    if not raw:
        return []
    return [item.strip() for item in raw.split(",") if item.strip()]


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
) -> FastAPI:
    """Create and configure the Xiaotao V3 FastAPI gateway application."""
    load_env_file()

    llm = llm_provider or create_llm_provider_from_env()
    tts = tts_provider or create_tts_provider_from_env()
    asr = asr_provider or create_asr_provider_from_env()

    application = FastAPI(
        title="Xiaotao V3 Full-Duplex Voice & Agent Gateway",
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

    application.state.llm_provider = llm
    application.state.tts_provider = tts
    application.state.asr_provider = asr

    def build_capabilities_payload() -> dict[str, Any]:
        return {
            "protocolVersion": "3.0",
            "ttsEnabled": tts.enabled,
            "ttsProvider": tts.name,
            "asrEnabled": asr.enabled,
            "asrProvider": asr.name,
            "supportsEmotionAsr": bool(asr.supports_emotion_asr),
            "managedLlm": llm.is_configured,
            "llmProvider": llm.name,
            "defaultModel": llm.default_model,
            "bargeInSupported": True,
        }

    @application.get("/health")
    async def health() -> dict[str, Any]:
        return {
            "status": "ok",
            "service": "xiaotao-v3-gateway",
            "version": GATEWAY_VERSION,
            "asrProvider": asr.name,
            "ttsProvider": tts.name,
            "supportsEmotionAsr": bool(asr.supports_emotion_asr),
            "providers": {
                "llm": llm.name,
                "tts": tts.name,
                "asr": asr.name,
            },
        }

    @application.get("/api/capabilities")
    async def capabilities() -> dict[str, Any]:
        return build_capabilities_payload()

    async def run_turn_pipeline(
        state: _ConnectionState,
        msg: TurnStartMessage,
        scene_revision: int,
    ) -> None:
        started_at = time.monotonic()
        splitter = StreamingSentenceSplitter()
        action_emitted = False
        detected_mood: str | None = None
        detected_action_id: str | None = None
        tts_warnings: list[str] = []
        audio_seq = 0

        use_tts = bool(msg.enableTts and tts.enabled)
        tts_queue: asyncio.Queue[tuple[str, str | None] | None] = asyncio.Queue()

        async def emit_action(mood: str) -> None:
            nonlocal action_emitted, detected_mood, detected_action_id
            if not mood or action_emitted:
                return
            action_emitted = True
            detected_mood = mood
            detected_action_id = map_mood_to_action(mood)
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
                if res.mood:
                    await emit_action(res.mood)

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

                    if not action_emitted and len(splitter.full_text) >= 18:
                        inferred = infer_fallback_mood(splitter.full_text)
                        if inferred and inferred != "idle":
                            await emit_action(inferred)

                if use_tts and res.sentences:
                    active_mood = detected_mood or infer_fallback_mood(splitter.full_text)
                    for sentence in res.sentences:
                        tts_queue.put_nowait((sentence, active_mood))

            # Flush trailing buffers
            tail = splitter.flush()
            if tail.mood:
                await emit_action(tail.mood)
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

            if not action_emitted:
                inferred = infer_fallback_mood(splitter.full_text)
                if inferred:
                    await emit_action(inferred)

            if use_tts and tail.sentences:
                active_mood = detected_mood or infer_fallback_mood(splitter.full_text)
                for sentence in tail.sentences:
                    tts_queue.put_nowait((sentence, active_mood))

            if tts_task is not None:
                tts_queue.put_nowait(None)
                await tts_task

            latency_ms = int((time.monotonic() - started_at) * 1000)
            done_payload: dict[str, Any] = {
                "text": splitter.full_text,
                "mood": detected_mood,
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
                    "message": exc.message,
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
                    "message": f"网关处理异常：{exc}",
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
            await state.cancel_active_run(reason="disconnect", emit_aborted=False)

    return application


app = create_app()
