"""Comprehensive offline test suite for Xiaotao V3 FastAPI full-duplex gateway.

Uses pure Python stdlib + direct ASGI transport so tests execute FastAPI's full
routing, CORS middleware, and WebSocket lifecycle without requiring `httpx` or network.
"""

from __future__ import annotations

import asyncio
import base64
import io
import json
import unittest
import wave
from typing import Any

from unittest.mock import AsyncMock, patch

from server.app import create_app
from server.asr_provider import (
    ASRResult,
    BaseASRProvider,
    FasterWhisperASRProvider,
    NoneASRProvider,
    SenseVoiceASRProvider,
    SenseVoiceHTTPASRProvider,
    parse_sensevoice_output,
)
from server.llm_provider import (
    BaseLLMProvider,
    LLMProviderError,
    MockLLMProvider,
    OpenAICompatLLMProvider,
    _is_local_url,
    create_llm_provider_from_env,
    format_http_error,
    messages_contain_image,
    normalize_chat_completions_url,
)
from server.protocol import EVENT_TYPES, map_mood_to_action
from server.safety_guardrail import evaluate_user_input_safety
from server.sentence_splitter import SentenceUnit, StreamingSentenceSplitter, infer_fallback_mood
from server.tts_provider import (
    CosyVoiceHTTPTTSProvider,
    MockTTSProvider,
    Qwen3TTSHTTPTTSProvider,
    TTSChunk,
    build_tts_instruct,
)


async def asgi_http_get(
    app: Any,
    path: str,
    *,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Execute a real HTTP GET request directly against a FastAPI ASGI app."""
    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in (headers or {}).items()
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "GET",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": raw_headers,
        "client": ("127.0.0.1", 50000),
        "server": ("127.0.0.1", 8000),
    }

    sent_once = False
    status_code = 500
    resp_headers: dict[str, str] = {}
    body_chunks: list[bytes] = []

    async def receive() -> dict[str, Any]:
        nonlocal sent_once
        if not sent_once:
            sent_once = True
            return {"type": "http.request", "body": b"", "more_body": False}
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code, resp_headers
        msg_type = message["type"]
        if msg_type == "http.response.start":
            status_code = int(message["status"])
            resp_headers = {
                k.decode("latin-1").lower(): v.decode("latin-1")
                for k, v in message.get("headers", [])
            }
        elif msg_type == "http.response.body":
            body_chunks.append(message.get("body", b""))

    await app(scope, receive, send)
    return status_code, resp_headers, b"".join(body_chunks)


async def asgi_http_post(
    app: Any,
    path: str,
    *,
    json_body: dict[str, Any] | None = None,
    headers: dict[str, str] | None = None,
) -> tuple[int, dict[str, str], bytes]:
    """Execute a real HTTP POST request directly against a FastAPI ASGI app."""
    raw_body = json.dumps(json_body or {}, ensure_ascii=False).encode("utf-8")
    merged_headers = {"content-type": "application/json", **(headers or {})}
    raw_headers = [
        (k.lower().encode("latin-1"), v.encode("latin-1"))
        for k, v in merged_headers.items()
    ]
    scope = {
        "type": "http",
        "asgi": {"version": "3.0"},
        "http_version": "1.1",
        "method": "POST",
        "scheme": "http",
        "path": path,
        "raw_path": path.encode("ascii"),
        "query_string": b"",
        "headers": raw_headers,
        "client": ("127.0.0.1", 50002),
        "server": ("127.0.0.1", 8000),
    }

    sent_once = False
    response_done = asyncio.Event()
    status_code = 500
    resp_headers: dict[str, str] = {}
    body_chunks: list[bytes] = []

    async def receive() -> dict[str, Any]:
        nonlocal sent_once
        if not sent_once:
            sent_once = True
            return {"type": "http.request", "body": raw_body, "more_body": False}
        await response_done.wait()
        return {"type": "http.disconnect"}

    async def send(message: dict[str, Any]) -> None:
        nonlocal status_code, resp_headers
        msg_type = message["type"]
        if msg_type == "http.response.start":
            status_code = int(message["status"])
            resp_headers = {
                k.decode("latin-1").lower(): v.decode("latin-1")
                for k, v in message.get("headers", [])
            }
        elif msg_type == "http.response.body":
            body_chunks.append(message.get("body", b""))
            if not message.get("more_body", False):
                response_done.set()

    await app(scope, receive, send)
    return status_code, resp_headers, b"".join(body_chunks)


class ASGIWebSocketSession:
    """In-memory full-duplex ASGI WebSocket client for testing FastAPI WS endpoints."""

    def __init__(self, app: Any, path: str = "/ws/chat") -> None:
        self._app = app
        self._path = path
        self._in_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._out_queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        self._task: asyncio.Task[None] | None = None

    async def __aenter__(self) -> ASGIWebSocketSession:
        scope = {
            "type": "websocket",
            "asgi": {"version": "3.0"},
            "http_version": "1.1",
            "scheme": "ws",
            "path": self._path,
            "raw_path": self._path.encode("ascii"),
            "query_string": b"",
            "headers": [],
            "subprotocols": [],
            "client": ("127.0.0.1", 50001),
            "server": ("127.0.0.1", 8000),
        }

        await self._in_queue.put({"type": "websocket.connect"})

        async def receive() -> dict[str, Any]:
            return await self._in_queue.get()

        async def send(message: dict[str, Any]) -> None:
            await self._out_queue.put(message)

        self._task = asyncio.create_task(self._app(scope, receive, send))
        accepted = await asyncio.wait_for(self._out_queue.get(), timeout=2.0)
        if accepted.get("type") != "websocket.accept":
            raise AssertionError(f"Expected websocket.accept, got {accepted}")
        return self

    async def __aexit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        await self.close()

    async def send_json(self, data: dict[str, Any]) -> None:
        await self._in_queue.put(
            {"type": "websocket.receive", "text": json.dumps(data, ensure_ascii=False)}
        )

    async def recv_json(self, timeout: float = 2.0) -> dict[str, Any]:
        msg = await asyncio.wait_for(self._out_queue.get(), timeout=timeout)
        if msg.get("type") != "websocket.send":
            raise AssertionError(f"Expected websocket.send, got {msg}")
        return json.loads(msg["text"])

    async def drain_pending(self, wait_sec: float = 0.25) -> list[dict[str, Any]]:
        """Wait `wait_sec` and collect any frames emitted during that window."""
        collected: list[dict[str, Any]] = []
        deadline = asyncio.get_running_loop().time() + wait_sec
        while True:
            remaining = deadline - asyncio.get_running_loop().time()
            if remaining <= 0:
                break
            try:
                msg = await asyncio.wait_for(self._out_queue.get(), timeout=remaining)
            except asyncio.TimeoutError:
                break
            if msg.get("type") == "websocket.send":
                collected.append(json.loads(msg["text"]))
        return collected

    async def close(self) -> None:
        await self._in_queue.put({"type": "websocket.disconnect", "code": 1000})
        if self._task is not None:
            try:
                await asyncio.wait_for(self._task, timeout=2.0)
            except asyncio.TimeoutError:
                self._task.cancel()
                try:
                    await self._task
                except asyncio.CancelledError:
                    pass
            self._task = None


class GatewayTestSuite(unittest.IsolatedAsyncioTestCase):
    async def test_1_health_and_capabilities_zero_key_leakage(self) -> None:
        secret_key = "sk-super-secret-do-not-ever-leak-987654"
        llm = OpenAICompatLLMProvider(
            base_url="https://api.deepseek.com/chat/completions",
            api_key=secret_key,
            default_model="deepseek-flash",
        )
        app = create_app(
            llm_provider=llm,
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        status_h, headers_h, body_h = await asgi_http_get(
            app, "/health", headers={"Origin": "https://example.github.io"}
        )
        self.assertEqual(status_h, 200)
        self.assertEqual(headers_h.get("access-control-allow-origin"), "https://example.github.io")
        health_text = body_h.decode("utf-8")
        self.assertNotIn(secret_key, health_text)
        self.assertNotIn("sk-", health_text)

        health = json.loads(health_text)
        self.assertEqual(health["status"], "ok")
        self.assertEqual(health["providers"]["llm"], "openai_compat")
        self.assertEqual(health["providers"]["tts"], "mock")
        self.assertEqual(health["providers"]["asr"], "none")

        status_c, _headers_c, body_c = await asgi_http_get(app, "/api/capabilities")
        self.assertEqual(status_c, 200)
        cap_text = body_c.decode("utf-8")
        self.assertNotIn(secret_key, cap_text)
        self.assertNotIn("sk-", cap_text)

        caps = json.loads(cap_text)
        self.assertTrue(caps["ttsEnabled"])
        self.assertFalse(caps["asrEnabled"])
        self.assertTrue(caps["managedLlm"])
        self.assertEqual(caps["defaultModel"], "deepseek-flash")

    def test_2_chinese_sentence_splitter_mood_stripping_and_fallback(self) -> None:
        splitter = StreamingSentenceSplitter(comma_split_threshold=14)
        # Deliberately split [mood:towel] across multiple streaming tokens
        tokens = [
            "[mo",
            "od:to",
            "wel] ",
            "先把头发擦干！",
            "外面雨下得这么大，",
            "厨房里给你温了热姜汤，",
            "快趁热喝一口。",
            "别着凉",
        ]

        detected_moods: list[str] = []
        sentences: list[str] = []
        deltas: list[str] = []

        for tok in tokens:
            res = splitter.push(tok)
            if res.mood:
                detected_moods.append(res.mood)
            if res.text_delta:
                deltas.append(res.text_delta)
            sentences.extend(res.sentences)

        tail = splitter.flush()
        if tail.text_delta:
            deltas.append(tail.text_delta)
        sentences.extend(tail.sentences)

        self.assertEqual(detected_moods, ["towel"])
        self.assertEqual(map_mood_to_action(detected_moods[0]), "hand_towel")
        joined = "".join(deltas)
        self.assertNotIn("[mood:", joined)
        self.assertTrue(joined.startswith("先把头发擦干！"))
        self.assertGreaterEqual(len(sentences), 3)
        self.assertEqual(sentences[0], "先把头发擦干！")
        self.assertEqual(sentences[-1], "别着凉")
        for s in sentences:
            self.assertNotIn("[mood:", s)

        # Fallback Chinese semantic inference (aligned with deepseekText.js)
        self.assertEqual(infer_fallback_mood("别难过，过来靠着我轻声说。"), "soft")
        self.assertEqual(infer_fallback_mood("快把热姜汤端来，换好拖鞋。"), "towel")
        self.assertEqual(infer_fallback_mood("今晚风挺安静的。"), "idle")

    async def test_3_end_to_end_ws_turn_envelope_and_valid_wav_audio(self) -> None:
        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=2, chunk_size=5),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            cap_evt = await ws.recv_json()
            self.assertEqual(cap_evt["type"], EVENT_TYPES.CAPABILITIES)

            run_id = "run_e2e_001"
            session_id = "sess_e2e"
            turn_id = 1
            scene_rev = 3

            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": session_id,
                    "turnId": turn_id,
                    "runId": run_id,
                    "sceneRevision": scene_rev,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "我淋雨回来了"}],
                }
            )

            events: list[dict[str, Any]] = []
            while True:
                evt = await ws.recv_json(timeout=3.0)
                events.append(evt)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

            # Verify envelope contract & strict runId / sceneRevision alignment
            required_keys = {"eventId", "sessionId", "turnId", "runId", "sceneRevision", "ts", "type"}
            for evt in events:
                self.assertTrue(required_keys.issubset(evt.keys()))
                self.assertEqual(evt["sessionId"], session_id)
                self.assertEqual(evt["turnId"], turn_id)
                self.assertEqual(evt["runId"], run_id)
                self.assertEqual(evt["sceneRevision"], scene_rev)

            types = [e["type"] for e in events]
            self.assertIn(EVENT_TYPES.MODEL_ACTION, types)
            self.assertIn(EVENT_TYPES.MODEL_CHUNK, types)
            self.assertIn(EVENT_TYPES.MODEL_AUDIO_CHUNK, types)
            self.assertEqual(types[-1], EVENT_TYPES.MODEL_DONE)

            action_evt = next(e for e in events if e["type"] == EVENT_TYPES.MODEL_ACTION)
            self.assertEqual(action_evt["actionId"], "hand_towel")
            self.assertEqual(action_evt["payload"]["mood"], "towel")

            # Verify no raw [mood:...] tag leaked into text chunks
            chunk_text = "".join(
                e["payload"]["delta"] for e in events if e["type"] == EVENT_TYPES.MODEL_CHUNK
            )
            self.assertNotIn("[mood:", chunk_text)
            self.assertEqual(chunk_text, events[-1]["payload"]["text"])

            # Verify audio chunks are valid sequential WAV files
            audio_events = [e for e in events if e["type"] == EVENT_TYPES.MODEL_AUDIO_CHUNK]
            self.assertGreaterEqual(len(audio_events), 1)
            for idx, audio_evt in enumerate(audio_events, start=1):
                p = audio_evt["payload"]
                self.assertEqual(p["runId"], run_id)
                self.assertEqual(p["sceneRevision"], scene_rev)
                self.assertEqual(p["seq"], idx)
                self.assertEqual(p["mimeType"], "audio/wav")
                self.assertTrue(p["text"])
                raw_wav = base64.b64decode(p["audioBase64"])
                self.assertTrue(raw_wav.startswith(b"RIFF"))
                with wave.open(io.BytesIO(raw_wav), "rb") as wf:
                    self.assertEqual(wf.getnchannels(), 1)
                    self.assertEqual(wf.getframerate(), 16000)
                    self.assertGreater(wf.getnframes(), 0)

    async def test_4_mid_stream_interrupt_race_zero_stale_leak(self) -> None:
        # Slow stream to guarantee we interrupt right after the first chunk
        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=45, chunk_size=2),
            tts_provider=MockTTSProvider(delay_ms=10),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()

            old_run_id = "run_slow_interrupt"
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_int",
                    "turnId": 1,
                    "runId": old_run_id,
                    "sceneRevision": 1,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "测试中断，请说慢一点的长回复"}],
                }
            )

            # Wait until first model_chunk arrives
            saw_first_chunk = False
            while not saw_first_chunk:
                evt = await ws.recv_json(timeout=2.0)
                if evt["type"] == EVENT_TYPES.MODEL_CHUNK:
                    saw_first_chunk = True

            # Immediately trigger barge-in interrupt
            await ws.send_json(
                {
                    "type": EVENT_TYPES.INTERRUPT,
                    "sessionId": "sess_int",
                    "turnId": 1,
                    "runId": old_run_id,
                    "sceneRevision": 1,
                    "reason": "user_barge_in",
                }
            )

            aborted_evt: dict[str, Any] | None = None
            while aborted_evt is None:
                evt = await ws.recv_json(timeout=1.5)
                if evt["type"] == EVENT_TYPES.MODEL_ABORTED:
                    aborted_evt = evt

            self.assertEqual(aborted_evt["runId"], old_run_id)
            self.assertGreater(aborted_evt["sceneRevision"], 1)
            self.assertEqual(aborted_evt["payload"]["reason"], "user_barge_in")

            # Wait longer than several slow-chunk intervals; verify ZERO stale text/audio leaks
            leaked = await ws.drain_pending(wait_sec=0.35)
            stale_old_frames = [
                e
                for e in leaked
                if e.get("runId") == old_run_id
                and e.get("type")
                in {
                    EVENT_TYPES.MODEL_CHUNK,
                    EVENT_TYPES.MODEL_AUDIO_CHUNK,
                    EVENT_TYPES.MODEL_DONE,
                }
            ]
            self.assertEqual(stale_old_frames, [], f"Leaked stale frames after interrupt: {stale_old_frames}")

    async def test_5_consecutive_preemption_turn2_supersedes_turn1(self) -> None:
        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=40, chunk_size=3),
            tts_provider=MockTTSProvider(delay_ms=5),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()

            run1 = "run_turn_1"
            run2 = "run_turn_2"

            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_preempt",
                    "turnId": 1,
                    "runId": run1,
                    "sceneRevision": 1,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "测试中断的长回复"}],
                }
            )

            # Wait for first chunk of Turn 1
            while True:
                evt = await ws.recv_json(timeout=2.0)
                if evt["type"] == EVENT_TYPES.MODEL_CHUNK and evt["runId"] == run1:
                    break

            # Preempt directly with Turn 2 without sending explicit interrupt
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_preempt",
                    "turnId": 2,
                    "runId": run2,
                    "sceneRevision": 2,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "我今天好委屈有点难过"}],
                }
            )

            saw_turn1_aborted = False
            turn2_events: list[dict[str, Any]] = []
            stale_turn1_after_abort: list[dict[str, Any]] = []

            while True:
                evt = await ws.recv_json(timeout=4.0)
                if evt["type"] == EVENT_TYPES.MODEL_ABORTED and evt["runId"] == run1:
                    saw_turn1_aborted = True
                    continue
                if saw_turn1_aborted and evt["runId"] == run1:
                    stale_turn1_after_abort.append(evt)
                if evt["runId"] == run2:
                    turn2_events.append(evt)
                    if evt["type"] == EVENT_TYPES.MODEL_DONE:
                        break

            self.assertTrue(saw_turn1_aborted)
            self.assertEqual(stale_turn1_after_abort, [])
            self.assertTrue(any(e["type"] == EVENT_TYPES.MODEL_ACTION and e["actionId"] == "lower_voice" for e in turn2_events))
            self.assertTrue(any(e["type"] == EVENT_TYPES.MODEL_AUDIO_CHUNK for e in turn2_events))
            self.assertEqual(turn2_events[-1]["type"], EVENT_TYPES.MODEL_DONE)
            self.assertEqual(turn2_events[-1]["runId"], run2)
            self.assertEqual(turn2_events[-1]["sceneRevision"], 2)

    async def test_6_asr_graceful_fallback_without_faster_whisper(self) -> None:
        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=1),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=FasterWhisperASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()
            dummy_audio = base64.b64encode(b"RIFF0000WAVE").decode("ascii")
            await ws.send_json(
                {
                    "type": EVENT_TYPES.AUDIO_INPUT,
                    "sessionId": "sess_asr",
                    "turnId": 1,
                    "sceneRevision": 1,
                    "audioBase64": dummy_audio,
                    "mimeType": "audio/wav",
                }
            )
            res = await ws.recv_json(timeout=2.0)
            self.assertEqual(res["type"], EVENT_TYPES.ASR_RESULT)
            self.assertFalse(res["payload"]["ok"])
            self.assertEqual(res["payload"]["fallback"], "browser_asr")
            self.assertTrue(res["payload"]["fallbackToBrowserAsr"])
            self.assertIn("faster-whisper", res["payload"]["message"])

    def test_7_parse_sensevoice_output_emotions_and_events(self) -> None:
        sad_res = parse_sensevoice_output("<|zh|><|SAD|><|Sigh|>今天好累啊")
        self.assertEqual(sad_res["text"], "今天好累啊")
        self.assertEqual(sad_res["language"], "zh")
        self.assertEqual(sad_res["emotion"], "sad")
        self.assertEqual(sad_res["events"], ["sigh"])
        self.assertIsNotNone(sad_res["emotionHint"])
        self.assertIn("安抚", sad_res["emotionHint"])

        angry_res = parse_sensevoice_output("<|zh|><|ANGRY|><|Speech|>气死我了！")
        self.assertEqual(angry_res["text"], "气死我了！")
        self.assertEqual(angry_res["emotion"], "angry")
        self.assertEqual(angry_res["events"], [])
        self.assertIn("顺毛", angry_res["emotionHint"])

        happy_res = parse_sensevoice_output("<|zh|><|HAPPY|><|Laughter|>哈哈哈太好了")
        self.assertEqual(happy_res["text"], "哈哈哈太好了")
        self.assertEqual(happy_res["emotion"], "happy")
        self.assertEqual(happy_res["events"], ["laughter"])
        self.assertIn("开心", happy_res["emotionHint"])

        neutral_res = parse_sensevoice_output("<|zh|><|NEUTRAL|><|Speech|><|withitn|>今晚吃什么")
        self.assertEqual(neutral_res["text"], "今晚吃什么")
        self.assertEqual(neutral_res["emotion"], "neutral")
        self.assertEqual(neutral_res["events"], [])
        self.assertIsNone(neutral_res["emotionHint"])

    async def test_8_build_tts_instruct_and_mood_routing_to_tts(self) -> None:
        towel_inst = build_tts_instruct("towel")
        soft_inst = build_tts_instruct("soft")
        idle_inst = build_tts_instruct("idle")

        self.assertIn("古风", towel_inst)
        self.assertIn("温柔", soft_inst)
        self.assertIn("温和", idle_inst)
        self.assertEqual(build_tts_instruct(None), idle_inst)
        self.assertEqual(build_tts_instruct("unknown"), idle_inst)

        # Verify CosyVoiceHTTPTTSProvider & Qwen3TTSHTTPTTSProvider send `instruct`
        captured_calls: list[dict[str, Any]] = []

        async def fake_http_post_bytes(
            url: str,
            *,
            json_body: dict[str, Any] | None = None,
            timeout_sec: float = 15.0,
            headers: dict[str, str] | None = None,
        ) -> tuple[bytes, str]:
            captured_calls.append({"url": url, "json_body": json_body, "headers": headers})
            return b"RIFF0000WAVE", "audio/wav"

        with patch("server.tts_provider._http_post_bytes", new=AsyncMock(side_effect=fake_http_post_bytes)):
            cosy = CosyVoiceHTTPTTSProvider()
            c_chunk = await cosy.synthesize("别难过。", mood="soft")
            self.assertIsNotNone(c_chunk)
            self.assertEqual(captured_calls[-1]["json_body"]["instruct"], soft_inst)
            self.assertEqual(captured_calls[-1]["json_body"]["tts_text"], "别难过。")

            qwen_tts = Qwen3TTSHTTPTTSProvider(default_voice="xiaotao_v1", response_format="wav")
            q_chunk = await qwen_tts.synthesize("先把头发擦干！", mood="towel")
            self.assertIsNotNone(q_chunk)
            self.assertEqual(captured_calls[-1]["json_body"]["text"], "先把头发擦干！")
            self.assertEqual(captured_calls[-1]["json_body"]["voice"], "xiaotao_v1")
            self.assertEqual(captured_calls[-1]["json_body"]["instruct"], towel_inst)
            self.assertEqual(captured_calls[-1]["json_body"]["response_format"], "wav")

        # Verify end-to-end WS pipeline forwards detected mood into tts.synthesize(..., mood=...)
        recorded_moods: list[str | None] = []

        class RecordingMockTTS(MockTTSProvider):
            async def synthesize(
                self,
                text: str,
                *,
                voice: str | None = None,
                mood: str | None = None,
            ) -> TTSChunk | None:
                recorded_moods.append(mood)
                return await super().synthesize(text, voice=voice, mood=mood)

        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=1, chunk_size=6),
            tts_provider=RecordingMockTTS(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_mood_tts",
                    "turnId": 1,
                    "runId": "run_mood_tts",
                    "sceneRevision": 1,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "我今天好委屈有点难过"}],
                }
            )
            while True:
                evt = await ws.recv_json(timeout=3.0)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

        self.assertGreaterEqual(len(recorded_moods), 1)
        self.assertTrue(all(m == "soft" for m in recorded_moods), f"Expected all soft moods, got {recorded_moods}")

    async def test_9_ws_audio_input_sensevoice_emotion_and_fallback(self) -> None:
        # Part A: Mock emotion-aware SenseVoice ASR returns full emotion payload + capabilities
        class MockSenseVoiceASR(BaseASRProvider):
            name = "sensevoice"

            @property
            def enabled(self) -> bool:
                return True

            @property
            def supports_emotion_asr(self) -> bool:
                return True

            async def transcribe(
                self,
                audio_base64: str,
                *,
                mime_type: str = "audio/webm",
                language: str = "zh",
            ) -> ASRResult:
                parsed = parse_sensevoice_output("<|zh|><|SAD|><|Sigh|>今天好累啊")
                return ASRResult(
                    ok=True,
                    text=parsed["text"],
                    provider=self.name,
                    language=parsed["language"] or language,
                    emotion=parsed["emotion"],
                    events=parsed["events"],
                    emotion_hint=parsed["emotionHint"],
                    fallback_to_browser_asr=False,
                )

        app_mock_sv = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=1),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=MockSenseVoiceASR(),
        )

        status_h, _hh, body_h = await asgi_http_get(app_mock_sv, "/health")
        self.assertEqual(status_h, 200)
        health = json.loads(body_h.decode("utf-8"))
        self.assertEqual(health["asrProvider"], "sensevoice")
        self.assertEqual(health["ttsProvider"], "mock")
        self.assertTrue(health["supportsEmotionAsr"])

        status_c, _hc, body_c = await asgi_http_get(app_mock_sv, "/api/capabilities")
        self.assertEqual(status_c, 200)
        caps = json.loads(body_c.decode("utf-8"))
        self.assertEqual(caps["asrProvider"], "sensevoice")
        self.assertEqual(caps["ttsProvider"], "mock")
        self.assertTrue(caps["supportsEmotionAsr"])

        dummy_audio = base64.b64encode(b"RIFF0000WAVE").decode("ascii")
        async with ASGIWebSocketSession(app_mock_sv) as ws:
            cap_evt = await ws.recv_json()
            self.assertTrue(cap_evt["payload"]["supportsEmotionAsr"])

            await ws.send_json(
                {
                    "type": EVENT_TYPES.AUDIO_INPUT,
                    "sessionId": "sess_sv",
                    "turnId": 1,
                    "sceneRevision": 1,
                    "audioBase64": dummy_audio,
                    "mimeType": "audio/wav",
                }
            )
            res = await ws.recv_json(timeout=2.0)
            self.assertEqual(res["type"], EVENT_TYPES.ASR_RESULT)
            p = res["payload"]
            self.assertTrue(p["ok"])
            self.assertEqual(p["text"], "今天好累啊")
            self.assertEqual(p["emotion"], "sad")
            self.assertEqual(p["events"], ["sigh"])
            self.assertIn("安抚", p["emotionHint"])
            self.assertFalse(p["fallbackToBrowserAsr"])

        # Part B: Real SenseVoiceASRProvider gracefully falls back when funasr is absent
        app_real_sv = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=1),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=SenseVoiceASRProvider(device="cuda:0"),
        )
        async with ASGIWebSocketSession(app_real_sv) as ws:
            _cap = await ws.recv_json()
            await ws.send_json(
                {
                    "type": EVENT_TYPES.AUDIO_INPUT,
                    "sessionId": "sess_sv_fallback",
                    "turnId": 1,
                    "sceneRevision": 1,
                    "audioBase64": dummy_audio,
                    "mimeType": "audio/wav",
                }
            )
            res_fb = await ws.recv_json(timeout=2.0)
            self.assertEqual(res_fb["type"], EVENT_TYPES.ASR_RESULT)
            p_fb = res_fb["payload"]
            self.assertFalse(p_fb["ok"])
            self.assertIn("emotion", p_fb)
            self.assertIn("events", p_fb)
            self.assertIn("emotionHint", p_fb)
            self.assertTrue(p_fb["fallbackToBrowserAsr"])
            self.assertEqual(p_fb["fallback"], "browser_asr")
            self.assertIn("funasr", p_fb["message"])

        # Part C: SenseVoiceHTTPASRProvider also advertises supports_emotion_asr=True
        sv_http = SenseVoiceHTTPASRProvider()
        self.assertTrue(sv_http.supports_emotion_asr)

    async def test_10_multimodal_image_turn_roundtrip(self) -> None:
        tiny_jpeg_data_url = (
            "data:image/jpeg;base64,"
            "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////"
            "wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA="
        )

        # Verify OpenAICompatLLMProvider preserves multimodal content arrays intact
        compat_llm = OpenAICompatLLMProvider(
            base_url="https://api.deepseek.com/chat/completions",
            api_key="sk-test-multimodal",
            default_model="deepseek-flash",
        )
        multimodal_messages = [
            {"role": "system", "content": "你是小桃"},
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "帮我看看这张照片"},
                    {"type": "image_url", "image_url": {"url": tiny_jpeg_data_url}},
                ],
            },
        ]
        built_payload = compat_llm._build_payload(multimodal_messages, "deepseek-flash")
        self.assertEqual(built_payload["messages"], multimodal_messages)
        self.assertIsInstance(built_payload["messages"][1]["content"], list)
        self.assertEqual(
            built_payload["messages"][1]["content"][1]["image_url"]["url"],
            tiny_jpeg_data_url,
        )

        # Verify end-to-end WS roundtrip with image_url turn_start
        app = create_app(
            llm_provider=MockLLMProvider(chunk_delay_ms=2, chunk_size=5),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            cap_evt = await ws.recv_json()
            self.assertEqual(cap_evt["type"], EVENT_TYPES.CAPABILITIES)

            run_id = "run_vision_010"
            session_id = "sess_vision"
            turn_id = 1
            scene_rev = 2

            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": session_id,
                    "turnId": turn_id,
                    "runId": run_id,
                    "sceneRevision": scene_rev,
                    "enableTts": True,
                    "messages": multimodal_messages,
                }
            )

            events: list[dict[str, Any]] = []
            while True:
                evt = await ws.recv_json(timeout=3.0)
                events.append(evt)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

            types = [e["type"] for e in events]
            self.assertIn(EVENT_TYPES.MODEL_ACTION, types)
            self.assertIn(EVENT_TYPES.MODEL_CHUNK, types)
            self.assertIn(EVENT_TYPES.MODEL_AUDIO_CHUNK, types)
            self.assertEqual(types[-1], EVENT_TYPES.MODEL_DONE)

            action_evt = next(e for e in events if e["type"] == EVENT_TYPES.MODEL_ACTION)
            self.assertEqual(action_evt["actionId"], "idle")
            self.assertEqual(action_evt["payload"]["mood"], "idle")

            chunk_text = "".join(
                e["payload"]["delta"] for e in events if e["type"] == EVENT_TYPES.MODEL_CHUNK
            )
            self.assertNotIn("[mood:", chunk_text)
            self.assertIn("烟火气", chunk_text)
            self.assertEqual(chunk_text, events[-1]["payload"]["text"])

            # Verify empty multimodal content list is rejected cleanly by protocol validation
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": session_id,
                    "turnId": 2,
                    "runId": "run_vision_invalid",
                    "sceneRevision": scene_rev,
                    "messages": [{"role": "user", "content": []}],
                }
            )
            err_evt = await ws.recv_json(timeout=2.0)
            self.assertEqual(err_evt["type"], EVENT_TYPES.MODEL_ERROR)
            self.assertEqual(err_evt["payload"]["code"], "validation_error")

    async def test_11_inline_multi_mood_pivot_actions_and_per_sentence_tts(self) -> None:
        # Part A: Direct unit check on StreamingSentenceSplitter inline mood + expr split across chunks
        splitter = StreamingSentenceSplitter()
        chunks = [
            "[mo",
            "od:towel]",
            "大胆！这么大的雨也不打伞...[mo",
            "od:soft,expr:blush]",
            "……算了，快过来擦擦。",
        ]
        all_mood_events = []
        all_sentences: list[SentenceUnit] = []
        deltas: list[str] = []

        for chunk in chunks:
            res = splitter.push(chunk)
            all_mood_events.extend(res.mood_events)
            all_sentences.extend(res.sentences)
            if res.text_delta:
                deltas.append(res.text_delta)

        tail = splitter.flush()
        all_mood_events.extend(tail.mood_events)
        all_sentences.extend(tail.sentences)
        if tail.text_delta:
            deltas.append(tail.text_delta)

        clean_text = "".join(deltas)
        self.assertNotIn("[mood:", clean_text)
        self.assertNotIn("expr:", clean_text)
        self.assertEqual(clean_text, "大胆！这么大的雨也不打伞...……算了，快过来擦擦。")
        self.assertEqual(len(all_mood_events), 2)
        self.assertEqual(all_mood_events[0].mood, "towel")
        self.assertIsNone(all_mood_events[0].expr)
        self.assertEqual(all_mood_events[1].mood, "soft")
        self.assertEqual(all_mood_events[1].expr, "blush")

        self.assertEqual(len(all_sentences), 2)
        self.assertIsInstance(all_sentences[0], str)
        self.assertEqual(all_sentences[0].mood, "towel")
        self.assertIsNone(all_sentences[0].expr)
        self.assertEqual(all_sentences[1].mood, "soft")
        self.assertEqual(all_sentences[1].expr, "blush")

        # Part B: End-to-end WS pipeline with scripted mid-sentence pivot + recording TTS
        class PivotLLM(BaseLLMProvider):
            name = "mock_pivot"

            @property
            def default_model(self) -> str:
                return "mock-pivot-v4"

            @property
            def is_configured(self) -> bool:
                return True

            async def stream_chat(self, messages: list[dict[str, Any]], *, model: str | None = None):
                for part in [
                    "[mood:towel]大胆！雨下这么大还乱跑...[mo",
                    "od:soft,expr:blush]……算了，快过来擦擦。",
                ]:
                    await asyncio.sleep(0.002)
                    yield part

        recorded_tts_calls: list[tuple[str, str | None]] = []

        class RecordingTTS(MockTTSProvider):
            async def synthesize(
                self,
                text: str,
                *,
                voice: str | None = None,
                mood: str | None = None,
            ) -> TTSChunk | None:
                recorded_tts_calls.append((text, mood))
                return await super().synthesize(text, voice=voice, mood=mood)

        app = create_app(
            llm_provider=PivotLLM(),
            tts_provider=RecordingTTS(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_pivot",
                    "turnId": 1,
                    "runId": "run_pivot_001",
                    "sceneRevision": 1,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "我淋雨回来啦"}],
                }
            )

            events: list[dict[str, Any]] = []
            while True:
                evt = await ws.recv_json(timeout=3.0)
                events.append(evt)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

        action_events = [e for e in events if e["type"] == EVENT_TYPES.MODEL_ACTION]
        self.assertEqual(len(action_events), 2)
        self.assertEqual(action_events[0]["actionId"], "hand_towel")
        self.assertEqual(action_events[0]["payload"]["mood"], "towel")
        self.assertEqual(action_events[0]["payload"]["seq"], 1)

        self.assertEqual(action_events[1]["actionId"], "lower_voice")
        self.assertEqual(action_events[1]["payload"]["mood"], "soft")
        self.assertEqual(action_events[1]["payload"]["expr"], "blush")
        self.assertEqual(action_events[1]["payload"]["seq"], 2)

        full_text = "".join(
            e["payload"]["delta"] for e in events if e["type"] == EVENT_TYPES.MODEL_CHUNK
        )
        self.assertNotIn("[mood:", full_text)
        self.assertNotIn("expr:", full_text)
        self.assertEqual(full_text, events[-1]["payload"]["text"])

        self.assertEqual(len(recorded_tts_calls), 2)
        self.assertEqual(recorded_tts_calls[0][1], "towel")
        self.assertEqual(recorded_tts_calls[1][1], "soft")
        for tts_text, _tts_mood in recorded_tts_calls:
            self.assertNotIn("[mood:", tts_text)

    async def test_12_independent_psychological_safety_guardrail(self) -> None:
        # Direct unit check: crisis triggers, colloquial Chinese passes cleanly
        crisis_res = evaluate_user_input_safety("我实在活不下去了，今晚想去自杀")
        self.assertTrue(crisis_res["triggered"])
        self.assertEqual(crisis_res["severity"], "crisis")
        self.assertIn("12356", crisis_res["replyText"])
        self.assertTrue(any(r["phone"] == "12356" for r in crisis_res["resources"]))

        for colloquial in ("今天加班累死了", "哈哈笑死我了", "老板快把我气死了", "想死你了"):
            safe_res = evaluate_user_input_safety(colloquial)
            self.assertFalse(safe_res["triggered"], f"False positive on colloquial phrase: {colloquial}")
            self.assertEqual(safe_res["severity"], "safe")

        # End-to-end WS verification: crisis bypasses LLM completely; colloquial passes to LLM
        llm_call_count = 0

        class SpyMockLLM(MockLLMProvider):
            async def stream_chat(self, messages: list[dict[str, Any]], *, model: str | None = None):
                nonlocal llm_call_count
                llm_call_count += 1
                async for tok in super().stream_chat(messages, model=model):
                    yield tok

        app = create_app(
            llm_provider=SpyMockLLM(chunk_delay_ms=1, chunk_size=8),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()

            # 1) Crisis turn -> must bypass LLM and deliver 12356 safety intervention
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_safety",
                    "turnId": 1,
                    "runId": "run_crisis_001",
                    "sceneRevision": 1,
                    "enableTts": True,
                    "messages": [{"role": "user", "content": "真的不想活了，想割腕"}],
                }
            )
            crisis_events: list[dict[str, Any]] = []
            while True:
                evt = await ws.recv_json(timeout=2.0)
                crisis_events.append(evt)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

            self.assertEqual(llm_call_count, 0, "Crisis turn must NEVER invoke roleplay LLM")
            done_evt = crisis_events[-1]
            self.assertIn("12356", done_evt["payload"]["text"])
            self.assertTrue(done_evt["payload"]["safety_intervention"]["triggered"])
            self.assertEqual(done_evt["payload"]["safety_intervention"]["severity"], "crisis")
            self.assertTrue(
                any(r["phone"] == "12356" for r in done_evt["payload"]["safety_intervention"]["resources"])
            )

            # 2) Colloquial turn -> must pass through normally to LLM
            await ws.send_json(
                {
                    "type": EVENT_TYPES.TURN_START,
                    "sessionId": "sess_safety",
                    "turnId": 2,
                    "runId": "run_safe_002",
                    "sceneRevision": 1,
                    "enableTts": False,
                    "messages": [{"role": "user", "content": "今天加班累死了"}],
                }
            )
            safe_events: list[dict[str, Any]] = []
            while True:
                evt = await ws.recv_json(timeout=2.0)
                safe_events.append(evt)
                if evt["type"] == EVENT_TYPES.MODEL_DONE:
                    break

            self.assertEqual(llm_call_count, 1, "Colloquial input should proceed normally to LLM")
            self.assertNotIn("safety_intervention", safe_events[-1]["payload"])
            self.assertNotIn("[mood:", safe_events[-1]["payload"]["text"])

    async def test_13_openai_compat_and_webhook_endpoints_zero_key_leakage(self) -> None:
        secret_key = "sk-secret-open-api-do-not-leak-424242"

        class SecretAwareMockLLM(MockLLMProvider):
            def __init__(self) -> None:
                super().__init__(chunk_delay_ms=1, chunk_size=6)
                self._api_key = secret_key

        app = create_app(
            llm_provider=SecretAwareMockLLM(),
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )

        # 1) POST /v1/chat/completions (non-streaming)
        st1, _h1, body1 = await asgi_http_post(
            app,
            "/v1/chat/completions",
            json_body={
                "model": "xiaotao-v4",
                "stream": False,
                "messages": [{"role": "user", "content": "我淋雨回来了"}],
            },
        )
        self.assertEqual(st1, 200)
        raw1 = body1.decode("utf-8")
        self.assertNotIn(secret_key, raw1)
        self.assertNotIn("sk-", raw1)
        data1 = json.loads(raw1)
        self.assertEqual(data1["object"], "chat.completion")
        self.assertEqual(data1["model"], "xiaotao-v4")
        content1 = data1["choices"][0]["message"]["content"]
        self.assertTrue(len(content1) > 0)
        self.assertNotIn("[mood:", content1)

        # 2) POST /v1/chat/completions (streaming SSE)
        st2, h2, body2 = await asgi_http_post(
            app,
            "/v1/chat/completions",
            json_body={
                "model": "xiaotao-v4",
                "stream": True,
                "messages": [{"role": "user", "content": "我今天有点委屈"}],
            },
        )
        self.assertEqual(st2, 200)
        self.assertIn("text/event-stream", h2.get("content-type", ""))
        raw2 = body2.decode("utf-8")
        self.assertNotIn(secret_key, raw2)
        self.assertNotIn("sk-", raw2)
        self.assertIn("data: [DONE]", raw2)
        streamed_pieces: list[str] = []
        for line in raw2.splitlines():
            if line.startswith("data:") and "[DONE]" not in line:
                chunk_obj = json.loads(line[5:].strip())
                self.assertEqual(chunk_obj["object"], "chat.completion.chunk")
                delta_text = chunk_obj["choices"][0]["delta"].get("content", "")
                if delta_text:
                    streamed_pieces.append(delta_text)
        streamed_full = "".join(streamed_pieces)
        self.assertTrue(len(streamed_full) > 0)
        self.assertNotIn("[mood:", streamed_full)

        # 3) POST /v1/chat/completions safety guardrail protection
        st3, _h3, body3 = await asgi_http_post(
            app,
            "/v1/chat/completions",
            json_body={
                "model": "xiaotao-v4",
                "stream": False,
                "messages": [{"role": "user", "content": "我打算去跳楼轻生"}],
            },
        )
        self.assertEqual(st3, 200)
        data3 = json.loads(body3.decode("utf-8"))
        self.assertIn("12356", data3["choices"][0]["message"]["content"])
        self.assertTrue(data3["safety_intervention"]["triggered"])

        # 4) POST /api/webhooks/trigger broadcasts to active WS clients
        async with ASGIWebSocketSession(app) as ws:
            _cap = await ws.recv_json()

            st4, _h4, body4 = await asgi_http_post(
                app,
                "/api/webhooks/trigger",
                json_body={
                    "event": "nfc_tap",
                    "source": "ios_shortcut",
                    "sceneId": "rainy-home",
                    "message": "玄关 NFC 贴纸已触发",
                    "payload": {"tagId": "nfc_door_01"},
                },
            )
            self.assertEqual(st4, 200)
            raw4 = body4.decode("utf-8")
            self.assertNotIn(secret_key, raw4)
            self.assertNotIn("sk-", raw4)
            wh_resp = json.loads(raw4)
            self.assertTrue(wh_resp["ok"])
            self.assertEqual(wh_resp["status"], "accepted")
            self.assertEqual(wh_resp["onlineClients"], 1)
            self.assertEqual(wh_resp["deliveredClients"], 1)

            ws_evt = await ws.recv_json(timeout=2.0)
            self.assertEqual(ws_evt["type"], "webhook_trigger")
            self.assertEqual(ws_evt["payload"]["event"], "nfc_tap")
            self.assertEqual(ws_evt["payload"]["source"], "ios_shortcut")
            self.assertEqual(ws_evt["payload"]["sceneId"], "rainy-home")
            self.assertEqual(ws_evt["payload"]["data"]["tagId"], "nfc_door_01")

    async def test_14_vision_route_fallback_and_zero_vision_key_leakage(self) -> None:
        import os

        self.assertEqual(
            normalize_chat_completions_url("https://openrouter.ai/api/v1"),
            "https://openrouter.ai/api/v1/chat/completions",
        )
        self.assertEqual(
            normalize_chat_completions_url("http://127.0.0.1:11434"),
            "http://127.0.0.1:11434/v1/chat/completions",
        )
        self.assertEqual(
            normalize_chat_completions_url("https://api.deepseek.com"),
            "https://api.deepseek.com/chat/completions",
        )

        text_msgs = [{"role": "user", "content": "晚上吃什么"}]
        vision_msgs = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "帮我看看这张图"},
                    {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,/9j/4AAQ"}},
                ],
            }
        ]
        self.assertFalse(messages_contain_image(text_msgs))
        self.assertTrue(messages_contain_image(vision_msgs))

        text_key = "sk-primary-secret-999999"
        vision_key = "sk-vision-secret-888888"

        # 1) Dedicated vision endpoint + model + key
        provider = OpenAICompatLLMProvider(
            base_url="https://api.deepseek.com",
            api_key=text_key,
            default_model="deepseek-flash",
            vision_base_url="https://openrouter.ai/api/v1",
            vision_api_key=vision_key,
            vision_model="google/gemini-2.5-flash",
        )
        self.assertTrue(provider.is_configured)
        self.assertTrue(provider.vision_configured)

        t_url, t_key, t_model, t_is_vision = provider.resolve_target(text_msgs)
        self.assertEqual(t_url, "https://api.deepseek.com/chat/completions")
        self.assertEqual(t_key, text_key)
        self.assertEqual(t_model, "deepseek-flash")
        self.assertFalse(t_is_vision)

        v_url, v_key, v_model, v_is_vision = provider.resolve_target(vision_msgs)
        self.assertEqual(v_url, "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(v_key, vision_key)
        self.assertEqual(v_model, "google/gemini-2.5-flash")
        self.assertTrue(v_is_vision)

        v_payload = provider._build_payload(vision_msgs, v_model)
        self.assertEqual(v_payload["model"], "google/gemini-2.5-flash")
        self.assertNotIn("reasoning_effort", v_payload)
        self.assertEqual(provider._build_headers(v_key)["Authorization"], f"Bearer {vision_key}")

        # 2) Inherit primary base_url & api_key when vision_base_url / vision_api_key are omitted
        inherited = OpenAICompatLLMProvider(
            base_url="https://api.siliconflow.cn/v1",
            api_key=text_key,
            default_model="deepseek-ai/DeepSeek-V3",
            vision_model="Qwen/Qwen2.5-VL-72B-Instruct",
        )
        i_url, i_key, i_model, i_is_vision = inherited.resolve_target(vision_msgs)
        self.assertEqual(i_url, "https://api.siliconflow.cn/v1/chat/completions")
        self.assertEqual(i_key, text_key)
        self.assertEqual(i_model, "Qwen/Qwen2.5-VL-72B-Instruct")
        self.assertTrue(i_is_vision)

        # 3) Env var factory reads XIAOTAO_VISION_* cleanly
        env_patch = {
            "XIAOTAO_LLM_PROVIDER": "openai_compat",
            "XIAOTAO_LLM_BASE_URL": "https://api.deepseek.com",
            "XIAOTAO_LLM_API_KEY": text_key,
            "XIAOTAO_LLM_MODEL": "deepseek-flash",
            "XIAOTAO_VISION_BASE_URL": "https://dashscope.aliyuncs.com/compatible-mode/v1",
            "XIAOTAO_VISION_API_KEY": vision_key,
            "XIAOTAO_VISION_MODEL": "qwen-vl-plus",
        }
        with patch.dict(os.environ, env_patch, clear=False):
            env_provider = create_llm_provider_from_env()
        self.assertIsInstance(env_provider, OpenAICompatLLMProvider)
        e_url, e_key, e_model, e_is_vision = env_provider.resolve_target(vision_msgs)
        self.assertEqual(e_url, "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions")
        self.assertEqual(e_key, vision_key)
        self.assertEqual(e_model, "qwen-vl-plus")
        self.assertTrue(e_is_vision)

        # 4) Zero key leakage on /health and /api/capabilities
        app = create_app(
            llm_provider=provider,
            tts_provider=MockTTSProvider(delay_ms=1),
            asr_provider=NoneASRProvider(),
        )
        for path in ("/health", "/api/capabilities"):
            status, _headers, body = await asgi_http_get(app, path)
            self.assertEqual(status, 200)
            raw = body.decode("utf-8")
            self.assertNotIn(text_key, raw)
            self.assertNotIn(vision_key, raw)
            self.assertNotIn("sk-", raw)

    async def test_15_cross_origin_vision_isolation_url_hardening_and_redaction(self) -> None:
        vision_msgs = [
            {
                "role": "user",
                "content": [
                    {"type": "text", "text": "看看图"},
                    {"type": "image_url", "image_url": {"url": "data:image/jpeg;base64,/9j/4AAQ"}},
                ],
            }
        ]
        primary_key = "sk-deepseek-PRIMARY-SECRET-999"

        # 1) Cross-origin local Ollama vision MUST NOT inherit primary API key
        local_vis = OpenAICompatLLMProvider(
            base_url="https://api.deepseek.com",
            api_key=primary_key,
            default_model="deepseek-flash",
            vision_base_url="http://127.0.0.1:11434/v1",
            vision_api_key="",
            vision_model="qwen2.5vl:7b",
        )
        self.assertTrue(local_vis.vision_configured)
        lv_url, lv_key, lv_model, lv_is_vis = local_vis.resolve_target(vision_msgs)
        self.assertEqual(lv_url, "http://127.0.0.1:11434/v1/chat/completions")
        self.assertEqual(lv_key, "")
        self.assertEqual(lv_model, "qwen2.5vl:7b")
        self.assertTrue(lv_is_vis)
        self.assertNotIn("Authorization", local_vis._build_headers(lv_key))

        # 2) Cross-origin remote vision without vision_api_key MUST NOT inherit primary key
        remote_vis = OpenAICompatLLMProvider(
            base_url="https://api.deepseek.com",
            api_key=primary_key,
            default_model="deepseek-flash",
            vision_base_url="https://openrouter.ai/api/v1",
            vision_api_key="",
            vision_model="google/gemini-2.5-flash",
        )
        self.assertFalse(remote_vis.vision_configured)
        rv_url, rv_key, rv_model, rv_is_vis = remote_vis.resolve_target(vision_msgs)
        self.assertEqual(rv_url, "https://openrouter.ai/api/v1/chat/completions")
        self.assertEqual(rv_key, "")
        self.assertEqual(rv_model, "google/gemini-2.5-flash")
        self.assertTrue(rv_is_vis)

        # 3) Same-origin explicit vision_base_url STILL inherits primary key
        same_origin_vis = OpenAICompatLLMProvider(
            base_url="https://api.siliconflow.cn/v1",
            api_key=primary_key,
            default_model="deepseek-ai/DeepSeek-V3",
            vision_base_url="https://api.siliconflow.cn/v1/chat/completions",
            vision_api_key="",
            vision_model="Qwen/Qwen2.5-VL-72B-Instruct",
        )
        self.assertTrue(same_origin_vis.vision_configured)
        _su, sv_key, _sm, _sv = same_origin_vis.resolve_target(vision_msgs)
        self.assertEqual(sv_key, primary_key)

        # 4) URL normalization rejects unsafe schemes, whitespace, and invalid ports
        for bad_url in (
            "javascript:alert(1)",
            "data:text/html,<script>alert(1)</script>",
            "vbscript:msgbox(1)",
            "mailto:test@example.com",
            "ftp://example.com/v1",
            "ws://127.0.0.1:8000/ws/chat",
            "file:///etc/passwd",
            "https://example.com/v1 with space",
            "foo:notaport",
        ):
            self.assertEqual(
                normalize_chat_completions_url(bad_url),
                "",
                f"Expected empty string for unsafe URL: {bad_url!r}",
            )

        self.assertEqual(
            normalize_chat_completions_url("127.0.0.1:11434"),
            "http://127.0.0.1:11434/v1/chat/completions",
        )
        self.assertEqual(
            normalize_chat_completions_url("0.0.0.0:11434/v1"),
            "http://0.0.0.0:11434/v1/chat/completions",
        )
        self.assertTrue(_is_local_url("http://0.0.0.0:11434/v1/chat/completions"))

        # 5) format_http_error redacts sk-* and Bearer secrets
        err_msg = format_http_error(
            400,
            "Invalid key sk-secret12345678 and header Bearer tok_abcdef123456",
        )
        self.assertIn("[REDACTED]", err_msg)
        self.assertNotIn("sk-secret12345678", err_msg)
        self.assertNotIn("tok_abcdef123456", err_msg)

        # 6) _stream_via_httpx and _stream_via_urllib MUST redact Bearer * and sk-* in network exceptions
        class _FakeTimeout:
            def __init__(self, *_args: Any, **_kwargs: Any) -> None:
                pass

        class _FakeAsyncClient:
            def __init__(self, *_args: Any, **_kwargs: Any) -> None:
                pass

            async def __aenter__(self) -> "_FakeAsyncClient":
                return self

            async def __aexit__(self, *_args: Any) -> None:
                return None

            def stream(self, *_args: Any, **_kwargs: Any) -> Any:
                raise RuntimeError("Proxy rejected Bearer sk-httpx-secret-111111 and sk-other-222222")

        class _FakeHttpxMod:
            Timeout = _FakeTimeout
            AsyncClient = _FakeAsyncClient

        with self.assertRaises(LLMProviderError) as httpx_ctx:
            async for _ in local_vis._stream_via_httpx(
                _FakeHttpxMod,
                {"model": "qwen2.5vl:7b", "messages": []},
                {},
                target_url="http://127.0.0.1:11434/v1/chat/completions",
            ):
                pass
        self.assertIn("[REDACTED]", httpx_ctx.exception.message)
        self.assertNotIn("sk-httpx-secret-111111", httpx_ctx.exception.message)
        self.assertNotIn("sk-other-222222", httpx_ctx.exception.message)

        def _failing_urlopen(*_args: Any, **_kwargs: Any) -> Any:
            raise OSError("Tunnel failed with Bearer tok_urllib_333333 and sk-urllib-444444")

        with patch("server.llm_provider.urllib.request.urlopen", side_effect=_failing_urlopen):
            with self.assertRaises(LLMProviderError) as urllib_ctx:
                async for _ in local_vis._stream_via_urllib(
                    {"model": "qwen2.5vl:7b", "messages": []},
                    {},
                    target_url="http://127.0.0.1:11434/v1/chat/completions",
                ):
                    pass
        self.assertIn("[REDACTED]", urllib_ctx.exception.message)
        self.assertNotIn("tok_urllib_333333", urllib_ctx.exception.message)
        self.assertNotIn("sk-urllib-444444", urllib_ctx.exception.message)

    async def test_16_video_proxy_endpoints_and_zero_key_leakage(self) -> None:
        from server.video_provider import (
            MOCK_MP4_BYTES,
            DisabledVideoProvider,
            MockVideoProvider,
            MuseVideoHttpProvider,
            PROVIDER_PRESETS,
            extract_task_id,
            extract_video_url,
            sanitize_video_error,
        )

        # 1. Disabled provider returns 503 and exposes videoEnabled=False
        app_disabled = create_app(
            llm_provider=MockLLMProvider(),
            tts_provider=MockTTSProvider(),
            video_provider=DisabledVideoProvider(),
        )
        st, _, body = await asgi_http_get(app_disabled, "/api/capabilities")
        self.assertEqual(st, 200)
        caps = json.loads(body.decode("utf-8"))
        self.assertFalse(caps["videoEnabled"])
        self.assertEqual(caps["videoProvider"], "none")

        st, _, body = await asgi_http_post(
            app_disabled,
            "/api/video/generate",
            json_body={"slot": "idle", "imageDataUrl": "data:image/png;base64,iVBORw0KGgo="},
        )
        self.assertEqual(st, 503)
        self.assertFalse(json.loads(body.decode("utf-8"))["ok"])

        # 2. Mock provider full async round-trip: submit -> poll -> download MP4
        app_mock = create_app(
            llm_provider=MockLLMProvider(),
            tts_provider=MockTTSProvider(),
            video_provider=MockVideoProvider(polls_until_done=2),
        )
        st, _, body = await asgi_http_get(app_mock, "/api/capabilities")
        self.assertEqual(st, 200)
        caps = json.loads(body.decode("utf-8"))
        self.assertTrue(caps["videoEnabled"])
        self.assertEqual(caps["videoProvider"], "mock")
        self.assertEqual(caps["videoModel"], "mock-muse-video")

        st, _, body = await asgi_http_post(
            app_mock,
            "/api/video/generate",
            json_body={"slot": "thinking", "imageDataUrl": "data:image/png;base64,iVBORw0KGgo=", "characterName": "小涛"},
        )
        self.assertEqual(st, 200)
        sub_data = json.loads(body.decode("utf-8"))
        self.assertTrue(sub_data["ok"])
        task_id = sub_data["taskId"]
        self.assertEqual(sub_data["slot"], "thinking")

        st, _, body = await asgi_http_get(app_mock, f"/api/video/tasks/{task_id}")
        self.assertEqual(st, 200)
        poll1 = json.loads(body.decode("utf-8"))
        self.assertEqual(poll1["status"], "processing")
        self.assertIsNone(poll1["downloadUrl"])

        st, _, body = await asgi_http_get(app_mock, f"/api/video/tasks/{task_id}")
        self.assertEqual(st, 200)
        poll2 = json.loads(body.decode("utf-8"))
        self.assertEqual(poll2["status"], "completed")
        self.assertEqual(poll2["downloadUrl"], f"/api/video/tasks/{task_id}/download")

        st, hdrs, dl_bytes = await asgi_http_get(app_mock, poll2["downloadUrl"])
        self.assertEqual(st, 200)
        self.assertEqual(hdrs.get("content-type", "").split(";")[0], "video/mp4")
        self.assertEqual(dl_bytes, MOCK_MP4_BYTES)

        # 3. APIMart / APIMODELS payload & parser compliance + zero key leakage
        secret_key = "sk-secret-muse-video-99887766"
        apimart = MuseVideoHttpProvider(
            provider_name="apimart",
            api_key=secret_key,
            **{k: v for k, v in PROVIDER_PRESETS["apimart"].items()},
        )
        p_art = apimart.build_submit_payload(slot="idle", image_data_url="data:image/jpeg;base64,AAA")
        self.assertEqual(p_art["model"], "muse-video-ext")
        self.assertEqual(p_art["image_urls"], ["data:image/jpeg;base64,AAA"])
        self.assertEqual(p_art["resolution"], "720p")
        self.assertNotIn("audio", p_art)

        apimodels = MuseVideoHttpProvider(
            provider_name="apimodels",
            api_key=secret_key,
            **{k: v for k, v in PROVIDER_PRESETS["apimodels"].items()},
        )
        p_mod = apimodels.build_submit_payload(slot="happy", image_data_url="data:image/jpeg;base64,BBB")
        self.assertEqual(p_mod["model"], "muse-video")
        self.assertEqual(p_mod["image_url"], "data:image/jpeg;base64,BBB")
        self.assertEqual(p_mod["aspect_ratio"], "9:16")
        self.assertEqual(p_mod["resolution"], "720p")
        self.assertNotIn("generate_audio", p_mod)

        # Verify muse2api LAN gateway with trailing /v1 and empty key
        m2a = MuseVideoHttpProvider(
            provider_name="muse2api",
            api_key="",
            **{**PROVIDER_PRESETS["muse2api"], "base_url": "http://192.168.0.104:18611/v1"},
        )
        self.assertTrue(m2a.enabled)
        self.assertEqual(m2a.resolve_submit_url(), "http://192.168.0.104:18611/v1/videos")
        self.assertEqual(m2a.resolve_status_url("vid_1"), "http://192.168.0.104:18611/v1/videos/vid_1")
        p_m2a = m2a.build_submit_payload(slot="idle", image_data_url="data:image/jpeg;base64,CCC")
        self.assertEqual(p_m2a["model"], "muse-video")
        self.assertEqual(p_m2a["image_url"], "data:image/jpeg;base64,CCC")
        self.assertEqual(p_m2a["size"], "9:16")
        self.assertEqual(p_m2a["duration"], 5)
        self.assertEqual(
            extract_video_url({"url": "/v1/media/clip.mp4"}, base_url="http://192.168.0.104:18611/v1"),
            "http://192.168.0.104:18611/v1/media/clip.mp4",
        )
        self.assertEqual(
            extract_video_url(
                {"status": "completed", "data": [{"url": "/v1/media/list_clip.mp4"}]},
                base_url="http://192.168.0.104:18611/v1",
            ),
            "http://192.168.0.104:18611/v1/media/list_clip.mp4",
        )

        self.assertEqual(extract_task_id({"data": [{"task_id": "task_art_1"}]}), "task_art_1")
        self.assertEqual(extract_task_id({"id": "vid_mod_2", "status": "queued"}), "vid_mod_2")
        self.assertEqual(
            extract_video_url({"data": {"status": "completed", "result": {"videos": [{"url": ["https://cdn.example/a.mp4"]}]}}}),
            "https://cdn.example/a.mp4",
        )
        self.assertEqual(
            extract_video_url({"status": "succeeded", "output": {"video_url": "https://cdn.example/b.mp4"}}),
            "https://cdn.example/b.mp4",
        )

        # Verify zero API key leakage in capabilities, health, and error redaction
        app_http = create_app(
            llm_provider=MockLLMProvider(),
            tts_provider=MockTTSProvider(),
            video_provider=apimart,
        )
        _, _, h_bytes = await asgi_http_get(app_http, "/health")
        _, _, c_bytes = await asgi_http_get(app_http, "/api/capabilities")
        self.assertNotIn(secret_key, h_bytes.decode("utf-8"))
        self.assertNotIn(secret_key, c_bytes.decode("utf-8"))

        redacted = sanitize_video_error(f"Upstream auth failed Bearer {secret_key}", secret_key)
        self.assertNotIn(secret_key, redacted)
        self.assertIn("[REDACTED]", redacted)

        # 4. Verify optional static dist/ hosting serves / while preserving /api/* routes
        import tempfile
        from pathlib import Path

        with tempfile.TemporaryDirectory() as tmpdir:
            dist_path = Path(tmpdir)
            (dist_path / "index.html").write_text("<!doctype html><title>Xiaotao Same-Origin</title>", encoding="utf-8")
            app_static = create_app(
                llm_provider=MockLLMProvider(),
                tts_provider=MockTTSProvider(),
                video_provider=MockVideoProvider(polls_until_done=1),
                static_dist_dir=dist_path,
            )
            st_root, _, root_bytes = await asgi_http_get(app_static, "/")
            self.assertEqual(st_root, 200)
            self.assertIn("Xiaotao Same-Origin", root_bytes.decode("utf-8"))
            st_cap, _, cap_bytes = await asgi_http_get(app_static, "/api/capabilities")
            self.assertEqual(st_cap, 200)
            self.assertTrue(json.loads(cap_bytes.decode("utf-8"))["staticUiMounted"])


if __name__ == "__main__":
    unittest.main()


