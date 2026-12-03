// Full-duplex WebSocket client for local Python FastAPI embodied voice backend (WS /ws/chat).
// - Stores ONLY the optional WS URL and enable toggle in localStorage (NEVER stores any API Key).
// - Carries runId + sceneRevision on every turn_start and interrupt message.
// - Normalizes incoming model_chunk / model_action / model_audio_chunk / model_done / model_aborted / model_error
//   into standard Xiaotao event envelopes so playbackEngine can strictly gate freshness.
// - Seamlessly falls back to browser-direct DeepSeek when unconfigured or disconnected.

import { EVENT_TYPES, createEvent } from '../core/events.js';
import { mapMoodToAction } from '../config/scenes.js';
import { createMoodTagStreamParser } from './modelAdapter.js';

export const WS_URL_STORAGE_KEY = 'xiaotao_ws_backend_url';
export const WS_ENABLED_STORAGE_KEY = 'xiaotao_ws_backend_enabled';
export const DEFAULT_WS_URL_PLACEHOLDER = 'ws://127.0.0.1:8000/ws/chat';

function safeLocalStorage() {
  try {
    if (typeof globalThis.localStorage !== 'undefined') {
      return globalThis.localStorage;
    }
  } catch {}
  return null;
}

export function normalizeWsUrl(rawUrl) {
  if (typeof rawUrl !== 'string') return '';
  let trimmed = rawUrl.trim();
  if (!trimmed) return '';

  if (/^https:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^https:\/\//i, 'wss://');
  } else if (/^http:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^http:\/\//i, 'ws://');
  } else if (!/^wss?:\/\//i.test(trimmed)) {
    trimmed = `ws://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return '';
    }
    if (!parsed.pathname || parsed.pathname === '/') {
      parsed.pathname = '/ws/chat';
    }
    return parsed.toString();
  } catch {
    return '';
  }
}

export function deriveHealthUrl(wsUrl) {
  const normalized = normalizeWsUrl(wsUrl);
  if (!normalized) return '';
  try {
    const parsed = new URL(normalized);
    parsed.protocol = parsed.protocol === 'wss:' ? 'https:' : 'http:';
    parsed.pathname = '/health';
    parsed.search = '';
    parsed.hash = '';
    return parsed.toString();
  } catch {
    return '';
  }
}

export function getSavedWsUrl() {
  const ls = safeLocalStorage();
  if (!ls) return '';
  try {
    return normalizeWsUrl(ls.getItem(WS_URL_STORAGE_KEY) || '');
  } catch {
    return '';
  }
}

export function setSavedWsUrl(rawUrl) {
  const ls = safeLocalStorage();
  const normalized = normalizeWsUrl(rawUrl);
  if (!ls) return normalized;
  try {
    if (normalized) {
      ls.setItem(WS_URL_STORAGE_KEY, normalized);
    } else {
      ls.removeItem(WS_URL_STORAGE_KEY);
    }
  } catch {}
  return normalized;
}

export function clearSavedWsUrl() {
  const ls = safeLocalStorage();
  if (!ls) return;
  try {
    ls.removeItem(WS_URL_STORAGE_KEY);
    ls.removeItem(WS_ENABLED_STORAGE_KEY);
  } catch {}
}

export function getWsBackendEnabled() {
  const ls = safeLocalStorage();
  if (!ls) return false;
  try {
    const url = getSavedWsUrl();
    if (!url) return false;
    return ls.getItem(WS_ENABLED_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setWsBackendEnabled(enabled) {
  const ls = safeLocalStorage();
  const next = Boolean(enabled);
  if (!ls) return next;
  try {
    if (next) {
      ls.setItem(WS_ENABLED_STORAGE_KEY, '1');
    } else {
      ls.removeItem(WS_ENABLED_STORAGE_KEY);
    }
  } catch {}
  return next;
}

function getWsOpenState(WebSocketImpl) {
  return typeof WebSocketImpl?.OPEN === 'number' ? WebSocketImpl.OPEN : 1;
}

export function createWsBackendAdapter({
  wsUrl = '',
  WebSocketImpl = globalThis.WebSocket,
  fetchImpl = globalThis.fetch,
  connectTimeoutMs = 5000,
  onConnectionChange = () => {}
} = {}) {
  let configuredUrl = normalizeWsUrl(wsUrl) || '';
  let socket = null;
  let state = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error'
  let connectPromise = null;
  let activeTurn = null;
  let pendingAsr = null;

  function setState(nextState, detail = '') {
    if (state === nextState && !detail) return;
    state = nextState;
    try {
      onConnectionChange({ state, url: configuredUrl, detail });
    } catch {}
  }

  function isOpen() {
    return Boolean(socket && socket.readyState === getWsOpenState(WebSocketImpl));
  }

  function setUrl(nextUrl) {
    const normalized = normalizeWsUrl(nextUrl);
    if (normalized !== configuredUrl) {
      disconnect('url_changed');
      configuredUrl = normalized;
    }
    return configuredUrl;
  }

  function getUrl() {
    return configuredUrl;
  }

  function getState() {
    return state;
  }

  async function checkHealth(targetUrl = configuredUrl, { timeoutMs = 4000 } = {}) {
    const normalized = normalizeWsUrl(targetUrl);
    if (!normalized) {
      return {
        ok: false,
        error: '请填写有效的 WebSocket 地址（如 ws://127.0.0.1:8000/ws/chat）'
      };
    }

    const healthUrl = deriveHealthUrl(normalized);
    const t0 = Date.now();

    if (typeof fetchImpl === 'function' && healthUrl) {
      const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = setTimeout(() => controller?.abort?.(), timeoutMs);
      try {
        const res = await fetchImpl(healthUrl, {
          method: 'GET',
          signal: controller?.signal
        });
        clearTimeout(timer);
        const latencyMs = Math.max(0, Date.now() - t0);
        if (res.ok) {
          let detail = null;
          try {
            detail = await res.json();
          } catch {
            detail = { status: 'ok' };
          }
          return { ok: true, status: res.status, latencyMs, detail, url: normalized };
        }
        return {
          ok: false,
          status: res.status,
          latencyMs,
          error: `后端健康检查返回 HTTP ${res.status}`
        };
      } catch (err) {
        clearTimeout(timer);
        // Fall through to direct WebSocket probe if HTTP /health is unreachable or blocked.
        if (typeof WebSocketImpl !== 'function') {
          return {
            ok: false,
            error: `无法连接本地后端（${err?.message || '网络不可达'}）`
          };
        }
      }
    }

    // Fallback: direct WebSocket handshake probe
    if (typeof WebSocketImpl !== 'function') {
      return { ok: false, error: '当前运行环境不支持 WebSocket' };
    }

    return new Promise((resolve) => {
      let settled = false;
      let probe = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        try {
          probe?.close?.();
        } catch {}
        resolve({ ok: false, error: '连接本地语音后端超时（请确认 Python 服务已启动）' });
      }, timeoutMs);

      try {
        probe = new WebSocketImpl(normalized);
        probe.onopen = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          const latencyMs = Math.max(0, Date.now() - t0);
          try {
            probe.close(1000, 'health_probe');
          } catch {}
          resolve({ ok: true, latencyMs, detail: { via: 'ws_handshake' }, url: normalized });
        };
        probe.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve({ ok: false, error: 'WebSocket 握手失败，请确认本地 Python 后端已启动且地址正确' });
        };
      } catch (err) {
        clearTimeout(timer);
        resolve({ ok: false, error: err?.message || '创建 WebSocket 探测连接失败' });
      }
    });
  }

  function sendJson(obj) {
    if (!isOpen()) return false;
    try {
      socket.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  function settlePendingAsr(result) {
    const req = pendingAsr;
    if (!req || req.settled) return;
    req.settled = true;
    pendingAsr = null;
    if (req.timer) {
      clearTimeout(req.timer);
      req.timer = null;
    }
    req.resolve(result);
  }

  function handleIncomingMessage(rawData) {
    let msg = null;
    try {
      msg = typeof rawData === 'string' ? JSON.parse(rawData) : rawData;
    } catch {
      return;
    }
    if (!msg || typeof msg !== 'object') return;

    const type = String(msg.type || '').trim();
    if (!type) return;

    // Ignore server control/heartbeat messages
    if (type === 'pong' || type === 'heartbeat' || type === 'ready' || type === 'status') {
      return;
    }

    const payload = msg.payload && typeof msg.payload === 'object' ? msg.payload : msg;

    // Handle SenseVoice / server ASR result independently of activeTurn
    if (type === 'asr_result') {
      if (!pendingAsr || pendingAsr.settled) return;
      if (msg.runId && pendingAsr.runId && msg.runId !== pendingAsr.runId) {
        return;
      }
      const text = typeof payload.text === 'string' ? payload.text.trim() : '';
      const ok = Boolean(payload.ok);
      const emotion = payload.emotion ?? null;
      const events = Array.isArray(payload.events) ? payload.events : [];
      const emotionHint =
        typeof payload.emotionHint === 'string'
          ? payload.emotionHint
          : typeof payload.emotion_hint === 'string'
            ? payload.emotion_hint
            : '';
      const fallbackToBrowserAsr = Boolean(
        payload.fallbackToBrowserAsr ??
          payload.fallback_to_browser_asr ??
          (payload.fallback === 'browser_web_speech')
      );
      const message = typeof payload.message === 'string' ? payload.message : '';
      settlePendingAsr({
        ok,
        text,
        emotion,
        events,
        emotionHint,
        fallbackToBrowserAsr,
        message
      });
      return;
    }

    if (!activeTurn || activeTurn.settled) return;

    const turn = activeTurn;
    const msgRunId = msg.runId !== undefined ? msg.runId : turn.runId;
    const msgSceneRev = typeof msg.sceneRevision === 'number' ? msg.sceneRevision : turn.sceneRevision;
    const msgSessionId = msg.sessionId || turn.sessionId;
    const msgTurnId = typeof msg.turnId === 'number' ? msg.turnId : turn.turnId;

    if (type === EVENT_TYPES.MODEL_ACTION || type === 'action') {
      const mood = payload.mood || null;
      const actionId = msg.actionId || payload.action || (mood ? mapMoodToAction(mood) : null);
      if (!actionId) return;
      turn.actionEmitted = true;
      turn.detectedMood = mood || turn.detectedMood;
      turn.detectedActionId = actionId;
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts: msg.ts || Date.now(),
        type: EVENT_TYPES.MODEL_ACTION,
        actionId,
        payload: {
          mood: mood || turn.detectedMood,
          action: actionId,
          pose: payload.pose
        }
      });
      turn.onAction?.(evt);
      return;
    }

    if (type === EVENT_TYPES.MODEL_CHUNK || type === 'text_chunk') {
      const rawDelta =
        typeof payload.delta === 'string'
          ? payload.delta
          : (typeof payload.text === 'string' && !turn.replyText ? payload.text : '');
      if (!rawDelta && typeof payload.text === 'string') {
        turn.replyText = payload.text;
        const evt = createEvent({
          eventId: msg.eventId,
          sessionId: msgSessionId,
          turnId: msgTurnId,
          runId: msgRunId,
          sceneRevision: msgSceneRev,
          ts: msg.ts || Date.now(),
          type: EVENT_TYPES.MODEL_CHUNK,
          payload: { delta: '', text: turn.replyText }
        });
        turn.onChunk?.(evt);
        return;
      }

      const parsed = turn.moodParser.push(rawDelta);
      if (parsed.mood && !turn.actionEmitted) {
        turn.actionEmitted = true;
        turn.detectedMood = parsed.mood;
        turn.detectedActionId = mapMoodToAction(parsed.mood);
        const actEvt = createEvent({
          sessionId: msgSessionId,
          turnId: msgTurnId,
          runId: msgRunId,
          sceneRevision: msgSceneRev,
          type: EVENT_TYPES.MODEL_ACTION,
          actionId: turn.detectedActionId,
          payload: { mood: parsed.mood, action: turn.detectedActionId }
        });
        turn.onAction?.(actEvt);
      }

      if (parsed.textDelta) {
        turn.replyText += parsed.textDelta;
        const evt = createEvent({
          eventId: msg.eventId,
          sessionId: msgSessionId,
          turnId: msgTurnId,
          runId: msgRunId,
          sceneRevision: msgSceneRev,
          ts: msg.ts || Date.now(),
          type: EVENT_TYPES.MODEL_CHUNK,
          payload: {
            delta: parsed.textDelta,
            text: turn.replyText
          }
        });
        turn.onChunk?.(evt);
      }
      return;
    }

    if (type === EVENT_TYPES.MODEL_AUDIO_CHUNK || type === 'audio_chunk') {
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts: msg.ts || Date.now(),
        type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
        payload: {
          seq: payload.seq ?? msg.seq ?? 0,
          audioBase64: payload.audioBase64 || payload.audio || '',
          pcm16Base64: payload.pcm16Base64 || '',
          audioUrl: payload.audioUrl || '',
          mimeType: payload.mimeType || payload.mime_type || 'audio/mpeg',
          format: payload.format || '',
          sampleRate: payload.sampleRate || payload.sample_rate || 24000,
          channels: payload.channels || 1,
          text: payload.text || '',
          emotion: payload.emotion || payload.mood || null
        }
      });
      turn.onAudioChunk?.(evt);
      return;
    }

    if (type === EVENT_TYPES.MODEL_DONE || type === 'done') {
      // Flush any buffered mood-tag fragment
      const flushed = turn.moodParser.flush();
      if (flushed.textDelta) {
        turn.replyText += flushed.textDelta;
        turn.onChunk?.(
          createEvent({
            sessionId: msgSessionId,
            turnId: msgTurnId,
            runId: msgRunId,
            sceneRevision: msgSceneRev,
            type: EVENT_TYPES.MODEL_CHUNK,
            payload: { delta: flushed.textDelta, text: turn.replyText }
          })
        );
      }
      const finalText = turn.replyText || (typeof payload.text === 'string' ? payload.text : '');
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts: msg.ts || Date.now(),
        type: EVENT_TYPES.MODEL_DONE,
        payload: {
          text: finalText,
          mood: payload.mood || turn.detectedMood,
          action: payload.action || turn.detectedActionId,
          latencyMs: Date.now() - turn.startedAt
        }
      });
      turn.onDone?.(evt);
      turn.finish({
        ok: true,
        aborted: false,
        text: finalText,
        mood: payload.mood || turn.detectedMood,
        actionId: payload.action || turn.detectedActionId,
        event: evt
      });
      return;
    }

    if (type === EVENT_TYPES.MODEL_ABORTED || type === 'aborted') {
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts: msg.ts || Date.now(),
        type: EVENT_TYPES.MODEL_ABORTED,
        payload: {
          reason: payload.reason || 'aborted',
          partialText: turn.replyText,
          latencyMs: Date.now() - turn.startedAt
        }
      });
      turn.onAborted?.(evt);
      turn.finish({
        ok: false,
        aborted: true,
        text: turn.replyText,
        mood: turn.detectedMood,
        actionId: turn.detectedActionId,
        event: evt
      });
      return;
    }

    if (type === EVENT_TYPES.MODEL_ERROR || type === 'error') {
      const errMsg = payload.message || payload.error || '本地语音后端返回错误';
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts: msg.ts || Date.now(),
        type: EVENT_TYPES.MODEL_ERROR,
        payload: {
          message: errMsg,
          code: payload.code || 'ws_backend_error',
          reason: payload.reason || 'backend_error',
          latencyMs: Date.now() - turn.startedAt
        }
      });
      turn.onError?.(evt);
      turn.finish({
        ok: false,
        aborted: false,
        text: turn.replyText,
        error: errMsg,
        event: evt
      });
    }
  }

  function handleSocketClosed(reason = 'socket_closed') {
    const prev = socket;
    socket = null;
    connectPromise = null;
    if (prev) {
      prev.onopen = null;
      prev.onmessage = null;
      prev.onerror = null;
      prev.onclose = null;
    }
    setState('disconnected', reason);

    if (pendingAsr && !pendingAsr.settled) {
      settlePendingAsr({
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: true,
        message: '本地语音后端连接已断开，已自动切换为浏览器语音识别。'
      });
    }

    if (activeTurn && !activeTurn.settled) {
      const errMsg = '本地语音后端连接已断开，可点击「API Key」检查后端或一键切回浏览器直连 DeepSeek。';
      const turn = activeTurn;
      const evt = createEvent({
        sessionId: turn.sessionId,
        turnId: turn.turnId,
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        type: EVENT_TYPES.MODEL_ERROR,
        payload: { message: errMsg, code: 'ws_disconnected', reason }
      });
      turn.onError?.(evt);
      turn.finish({
        ok: false,
        aborted: false,
        disconnected: true,
        text: turn.replyText,
        error: errMsg,
        event: evt
      });
    }
  }

  async function connect(targetUrl = configuredUrl) {
    const normalized = normalizeWsUrl(targetUrl || configuredUrl);
    if (!normalized) {
      setState('error', 'missing_ws_url');
      return { ok: false, error: '未配置有效的本地语音后端 WS 地址' };
    }
    configuredUrl = normalized;

    if (isOpen()) {
      return { ok: true, url: configuredUrl };
    }
    if (connectPromise) {
      return connectPromise;
    }
    if (typeof WebSocketImpl !== 'function') {
      setState('error', 'ws_unsupported');
      return { ok: false, error: '当前环境不支持 WebSocket' };
    }

    setState('connecting');

    connectPromise = new Promise((resolve) => {
      let settled = false;
      let ws = null;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        connectPromise = null;
        try {
          ws?.close?.();
        } catch {}
        socket = null;
        setState('error', 'connect_timeout');
        resolve({ ok: false, disconnected: true, error: '连接本地 Python 语音后端超时，请确认服务已启动。' });
      }, connectTimeoutMs);

      try {
        ws = new WebSocketImpl(configuredUrl);
      } catch (err) {
        clearTimeout(timer);
        connectPromise = null;
        setState('error', 'ws_construct_failed');
        resolve({ ok: false, disconnected: true, error: err?.message || '无法创建 WebSocket 连接' });
        return;
      }

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket = ws;
        connectPromise = null;
        setState('connected');
        resolve({ ok: true, url: configuredUrl });
      };

      ws.onmessage = (event) => {
        handleIncomingMessage(event?.data);
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          connectPromise = null;
          socket = null;
          setState('error', 'ws_error');
          resolve({
            ok: false,
            disconnected: true,
            error: '无法连接到本地语音后端，请检查服务是否启动或切回浏览器直连 DeepSeek。'
          });
        }
      };

      ws.onclose = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          connectPromise = null;
          socket = null;
          setState('disconnected', 'closed_before_open');
          resolve({
            ok: false,
            disconnected: true,
            error: '本地语音后端连接已关闭。'
          });
          return;
        }
        handleSocketClosed('remote_close');
      };
    });

    return connectPromise;
  }

  function disconnect(reason = 'client_disconnect') {
    const ws = socket;
    socket = null;
    connectPromise = null;
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      try {
        ws.close(1000, reason);
      } catch {}
    }
    setState('disconnected', reason);
  }

  function sendInterrupt({
    sessionId = 'default_session',
    turnId = 0,
    runId = null,
    sceneRevision = 1,
    reason = 'user_stop'
  } = {}) {
    return sendJson({
      type: 'interrupt',
      sessionId,
      turnId,
      runId,
      sceneRevision,
      ts: Date.now(),
      payload: { reason }
    });
  }

  async function streamTurn({
    messages = [],
    userText = '',
    sceneState = null,
    confirmedMemories = [],
    model = '',
    runId = null,
    sceneRevision = 1,
    sessionId = 'default_session',
    turnId = 0,
    signal,
    onChunk,
    onAction,
    onAudioChunk,
    onDone,
    onError,
    onAborted
  } = {}) {
    if (signal?.aborted) {
      return { ok: false, aborted: true, text: '' };
    }

    const conn = await connect(configuredUrl);
    if (!conn.ok) {
      return {
        ok: false,
        aborted: false,
        disconnected: true,
        text: '',
        error: conn.error || '本地语音后端未连接'
      };
    }

    if (signal?.aborted) {
      return { ok: false, aborted: true, text: '' };
    }

    return new Promise((resolve) => {
      const turn = {
        sessionId,
        turnId,
        runId,
        sceneRevision,
        startedAt: Date.now(),
        replyText: '',
        detectedMood: null,
        detectedActionId: null,
        actionEmitted: false,
        settled: false,
        moodParser: createMoodTagStreamParser(),
        onChunk,
        onAction,
        onAudioChunk,
        onDone,
        onError,
        onAborted,
        finish: null
      };

      const onAbortSignal = () => {
        if (turn.settled) return;
        sendInterrupt({
          sessionId,
          turnId,
          runId,
          sceneRevision,
          reason: typeof signal?.reason === 'string' ? signal.reason : 'user_stop'
        });
        const evt = createEvent({
          sessionId,
          turnId,
          runId,
          sceneRevision,
          type: EVENT_TYPES.MODEL_ABORTED,
          payload: {
            reason: 'aborted',
            partialText: turn.replyText,
            latencyMs: Date.now() - turn.startedAt
          }
        });
        turn.onAborted?.(evt);
        turn.finish({
          ok: false,
          aborted: true,
          text: turn.replyText,
          mood: turn.detectedMood,
          actionId: turn.detectedActionId,
          event: evt
        });
      };

      turn.finish = (result) => {
        if (turn.settled) return;
        turn.settled = true;
        if (activeTurn === turn) {
          activeTurn = null;
        }
        try {
          signal?.removeEventListener?.('abort', onAbortSignal);
        } catch {}
        resolve(result);
      };

      activeTurn = turn;
      signal?.addEventListener?.('abort', onAbortSignal, { once: true });

      const sent = sendJson({
        type: EVENT_TYPES.TURN_START,
        sessionId,
        turnId,
        runId,
        sceneRevision,
        ts: Date.now(),
        payload: {
          text: userText,
          model,
          messages,
          sceneState,
          confirmedMemories
        }
      });

      if (!sent) {
        turn.finish({
          ok: false,
          aborted: false,
          disconnected: true,
          text: '',
          error: '发送消息到本地语音后端失败，连接已断开。'
        });
      }
    });
  }

  async function sendAudioInput({
    audioBase64 = '',
    mimeType = 'audio/webm',
    language = 'zh',
    sessionId = 'default_session',
    turnId = 0,
    runId = null,
    sceneRevision = 1,
    timeoutMs = 15000
  } = {}) {
    const cleanAudio = typeof audioBase64 === 'string' ? audioBase64.trim() : '';
    if (!cleanAudio) {
      return {
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: true,
        message: '未采集到有效语音数据'
      };
    }

    const conn = await connect(configuredUrl);
    if (!conn.ok) {
      return {
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: true,
        message: conn.error || '本地语音后端未连接，已切换浏览器语音识别'
      };
    }

    if (pendingAsr && !pendingAsr.settled) {
      settlePendingAsr({
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: false,
        message: '已被新的语音输入取代'
      });
    }

    const reqRunId = runId || `asr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    const safeTimeoutMs = Math.max(1000, Number(timeoutMs) || 15000);

    return new Promise((resolve) => {
      const req = {
        runId: reqRunId,
        settled: false,
        timer: null,
        resolve
      };

      req.timer = setTimeout(() => {
        if (pendingAsr === req && !req.settled) {
          settlePendingAsr({
            ok: false,
            text: '',
            emotion: null,
            events: [],
            emotionHint: '',
            fallbackToBrowserAsr: true,
            message: '本地语音识别超时，已切换为浏览器语音识别。'
          });
        }
      }, safeTimeoutMs);

      pendingAsr = req;

      const sent = sendJson({
        type: 'audio_input',
        sessionId,
        turnId,
        runId: reqRunId,
        sceneRevision,
        ts: Date.now(),
        audioBase64: cleanAudio,
        mimeType: mimeType || 'audio/webm',
        language: language || 'zh',
        payload: {
          audioBase64: cleanAudio,
          mimeType: mimeType || 'audio/webm',
          language: language || 'zh'
        }
      });

      if (!sent) {
        settlePendingAsr({
          ok: false,
          text: '',
          emotion: null,
          events: [],
          emotionHint: '',
          fallbackToBrowserAsr: true,
          message: '语音数据发送失败，已切换为浏览器语音识别。'
        });
      }
    });
  }

  function dispose() {
    if (pendingAsr && !pendingAsr.settled) {
      settlePendingAsr({
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: true,
        message: '语音连接已关闭'
      });
    }
    disconnect('dispose');
  }

  return {
    name: 'ws-backend',
    setUrl,
    getUrl,
    getState,
    isOpen,
    checkHealth,
    connect,
    disconnect,
    sendInterrupt,
    sendAudioInput,
    streamTurn,
    dispose
  };
}
