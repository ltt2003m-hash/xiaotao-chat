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
from server.llm_provider import MockLLMProvider, OpenAICompatLLMProvider
from server.protocol import EVENT_TYPES, map_mood_to_action
from server.sentence_splitter import StreamingSentenceSplitter, infer_fallback_mood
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


if __name__ == "__main__":
    unittest.main()
