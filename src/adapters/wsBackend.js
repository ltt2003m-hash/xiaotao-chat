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
  if (!trimmed || /\s/.test(trimmed)) return '';

  if (/^https:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^https:\/\//i, 'wss://');
  } else if (/^http:\/\//i.test(trimmed)) {
    trimmed = trimmed.replace(/^http:\/\//i, 'ws://');
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    if (!/^wss?:\/\//i.test(trimmed)) {
      return '';
    }
  } else if (/^(javascript|data|vbscript|mailto):/i.test(trimmed)) {
    return '';
  } else {
    trimmed = `ws://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'ws:' && parsed.protocol !== 'wss:') {
      return '';
    }
    if (!parsed.hostname) {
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

function stripIpv6Brackets(hostname) {
  return String(hostname || '')
    .trim()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .toLowerCase();
}

function parseIpv4Octets(host) {
  const parts = String(host || '').split('.');
  if (parts.length !== 4) return null;
  const octets = [];
  for (const seg of parts) {
    if (!/^\d{1,3}$/.test(seg)) return null;
    const n = Number(seg);
    if (!Number.isInteger(n) || n < 0 || n > 255) return null;
    octets.push(n);
  }
  return octets;
}

function isLoopbackHost(host) {
  const h = stripIpv6Brackets(host);
  if (!h) return false;
  if (h === 'localhost' || h.endsWith('.localhost')) return true;
  if (h === '::1' || h === '0:0:0:0:0:0:0:1' || h === '::ffff:127.0.0.1' || h === '::ffff:7f00:1') {
    return true;
  }
  const octets = parseIpv4Octets(h);
  return Boolean(octets && octets[0] === 127);
}

function isPrivateLanHost(host) {
  const h = stripIpv6Brackets(host);
  if (!h || isLoopbackHost(h)) return false;

  const octets = parseIpv4Octets(h);
  if (octets) {
    const [a, b] = octets;
    if (a === 10) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 169 && b === 254) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
    return false;
  }

  if (h.endsWith('.local') || h.endsWith('.lan') || h.endsWith('.home.arpa')) {
    return true;
  }
  if (!h.includes('.') && !h.includes(':') && h !== 'localhost') {
    return true;
  }
  if (/^f[cd][0-9a-f]{2}:/i.test(h)) return true;
  if (/^fe[89ab][0-9a-f]:/i.test(h)) return true;
  if (/^::ffff:(c0a8:|a[0-9a-f]{2}:|ac1[0-9a-f]:|a9fe:)/i.test(h)) return true;
  return false;
}

function buildWssPairingSuggestions(port = '8000') {
  const safePort = /^\d{1,5}$/.test(String(port || '')) ? String(port) : '8000';
  return [
    {
      id: 'cloudflare_tunnel',
      label: 'Cloudflare Quick Tunnel（零配置临时公网 wss://）',
      command: `cloudflared tunnel --url http://127.0.0.1:${safePort}`,
      hint: '在运行本地后端的电脑执行后，将输出的 https://xxx.trycloudflare.com 填入上方，自动转为 wss://xxx.trycloudflare.com/ws/chat。'
    },
    {
      id: 'tailscale_serve',
      label: 'Tailscale Serve（私有跨网加密 wss://）',
      command: `tailscale serve --bg ${safePort}`,
      hint: '适合手机与主力电脑同处 Tailscale 组网，获得专属加密域名，长期稳定且不暴露公网。'
    },
    {
      id: 'caddy_mkcert',
      label: 'Caddy / mkcert 局域网 HTTPS 反向代理',
      command: `caddy reverse-proxy --from :8443 --to 127.0.0.1:${safePort}`,
      hint: '在同一局域网内签发受信任证书并提供 wss:// 入口，适合离线局域网长期使用。'
    }
  ];
}

export function diagnoseWsUrl(rawUrl, pageLocation = globalThis.location) {
  const trimmed = typeof rawUrl === 'string' ? rawUrl.trim() : '';
  const isSecurePage = String(pageLocation?.protocol || '').toLowerCase() === 'https:';

  if (!trimmed) {
    return {
      normalizedUrl: '',
      isSecurePage,
      protocol: '',
      hostname: '',
      isLoopback: false,
      isPrivateLan: false,
      severity: 'ok',
      code: 'ok',
      title: '',
      detail: '',
      suggestions: []
    };
  }

  const normalizedUrl = normalizeWsUrl(trimmed);
  if (!normalizedUrl) {
    return {
      normalizedUrl: '',
      isSecurePage,
      protocol: '',
      hostname: '',
      isLoopback: false,
      isPrivateLan: false,
      severity: 'blocked',
      code: 'invalid_url',
      title: 'WebSocket 地址格式无效',
      detail: '请填写合法的 ws:// 或 wss:// 地址（例如 ws://127.0.0.1:8000/ws/chat 或 wss://your-tunnel.trycloudflare.com/ws/chat）。',
      suggestions: []
    };
  }

  const parsed = new URL(normalizedUrl);
  const protocol = parsed.protocol === 'wss:' ? 'wss:' : 'ws:';
  const hostname = stripIpv6Brackets(parsed.hostname);
  const port = parsed.port || (protocol === 'wss:' ? '443' : '8000');
  const isLoopback = isLoopbackHost(hostname);
  const isPrivateLan = isPrivateLanHost(hostname);

  if (protocol === 'wss:' || !isSecurePage) {
    return {
      normalizedUrl,
      isSecurePage,
      protocol,
      hostname,
      isLoopback,
      isPrivateLan,
      severity: 'ok',
      code: 'ok',
      title: '',
      detail: '',
      suggestions: []
    };
  }

  const suggestions = buildWssPairingSuggestions(port);

  if (isLoopback) {
    return {
      normalizedUrl,
      isSecurePage,
      protocol,
      hostname,
      isLoopback,
      isPrivateLan,
      severity: 'warning',
      code: 'loopback_on_https_mobile_hint',
      title: '当前为 HTTPS 页面：本机 ws:// 仅在本机桌面浏览器可用',
      detail: '如果从手机访问当前 HTTPS 页面，127.0.0.1 / localhost 会指向手机自身而非电脑后端；跨设备连回电脑请使用下方 wss:// 配对方式。',
      suggestions
    };
  }

  if (isPrivateLan) {
    return {
      normalizedUrl,
      isSecurePage,
      protocol,
      hostname,
      isLoopback,
      isPrivateLan,
      severity: 'blocked',
      code: 'mixed_content_lan',
      title: 'HTTPS 页面无法直连局域网明文 ws://',
      detail: '浏览器的混合内容安全策略会直接拦截 HTTPS 页面向局域网 IP（如 192.168.x.x）发起明文 ws:// 连接。请为本地后端套一层 wss:// 加密入口，或改用浏览器直连模式。',
      suggestions
    };
  }

  return {
    normalizedUrl,
    isSecurePage,
    protocol,
    hostname,
    isLoopback,
    isPrivateLan,
    severity: 'blocked',
    code: 'mixed_content_remote',
    title: 'HTTPS 页面无法直连明文 ws:// 远程地址',
    detail: '当前页面通过 HTTPS 加载，浏览器会拦截明文 ws:// 连接。请将该后端升级为 wss://（HTTPS 加密隧道或反向代理）后再连接。',
    suggestions
  };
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
  onConnectionChange = () => {},
  onWebhookTrigger = () => {}
} = {}) {
  let configuredUrl = normalizeWsUrl(wsUrl) || '';
  let socket = null;
  let state = 'disconnected'; // 'disconnected' | 'connecting' | 'connected' | 'error'
  let connectPromise = null;
  let cancelPendingConnect = null;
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

  async function checkHealth(targetUrl = configuredUrl, { timeoutMs = 4000, pageLocation = globalThis.location } = {}) {
    const normalized = normalizeWsUrl(targetUrl);
    if (!normalized) {
      return {
        ok: false,
        error: '请填写有效的 WebSocket 地址（如 ws://127.0.0.1:8000/ws/chat）'
      };
    }

    const diagnosis = diagnoseWsUrl(normalized, pageLocation);
    if (diagnosis.severity === 'blocked') {
      return {
        ok: false,
        blocked: true,
        code: diagnosis.code,
        error: `${diagnosis.title}：${diagnosis.detail}`,
        diagnosis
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
      if (
        msg.runId !== undefined &&
        msg.runId !== null &&
        pendingAsr.runId !== undefined &&
        pendingAsr.runId !== null &&
        msg.runId !== pendingAsr.runId
      ) {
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

    // Handle out-of-band external webhook trigger independently of activeTurn
    if (type === 'webhook_trigger') {
      const evt = createEvent({
        eventId: msg.eventId,
        sessionId: msg.sessionId || 'default_session',
        turnId: typeof msg.turnId === 'number' ? msg.turnId : 0,
        runId: msg.runId ?? null,
        sceneRevision: typeof msg.sceneRevision === 'number' ? msg.sceneRevision : 1,
        ts: msg.ts || Date.now(),
        type: 'webhook_trigger',
        payload: {
          event: payload.event || '',
          source: payload.source || '',
          sceneId: payload.sceneId || '',
          message: payload.message || '',
          data: payload.data ?? null
        }
      });
      try {
        onWebhookTrigger(evt);
      } catch {}
      return;
    }

    if (!activeTurn || activeTurn.settled) return;

    const turn = activeTurn;
    if (
      msg.runId !== undefined &&
      msg.runId !== null &&
      turn.runId !== undefined &&
      turn.runId !== null &&
      msg.runId !== turn.runId
    ) {
      return;
    }
    const msgRunId = msg.runId !== undefined ? msg.runId : turn.runId;
    const msgSceneRev = typeof msg.sceneRevision === 'number' ? msg.sceneRevision : turn.sceneRevision;
    const msgSessionId = msg.sessionId || turn.sessionId;
    const msgTurnId = typeof msg.turnId === 'number' ? msg.turnId : turn.turnId;

    function emitTurnAction({
      mood = null,
      expr = null,
      actionId = null,
      pose = undefined,
      eventId = undefined,
      ts = Date.now()
    }) {
      const normalizedMood = typeof mood === 'string' && mood.trim() ? mood.trim().toLowerCase() : null;
      const normalizedExpr = typeof expr === 'string' && expr.trim() ? expr.trim().toLowerCase() : null;
      const resolvedActionId = actionId || (normalizedMood ? mapMoodToAction(normalizedMood) : null);
      if (!resolvedActionId) return;

      if (
        normalizedMood === turn.lastEmittedMood &&
        normalizedExpr === turn.lastEmittedExpr &&
        resolvedActionId === turn.detectedActionId
      ) {
        return;
      }

      turn.actionEmitted = true;
      turn.lastEmittedMood = normalizedMood;
      turn.lastEmittedExpr = normalizedExpr;
      turn.detectedMood = normalizedMood || turn.detectedMood;
      turn.detectedExpr = normalizedExpr;
      turn.detectedActionId = resolvedActionId;

      const evt = createEvent({
        eventId,
        sessionId: msgSessionId,
        turnId: msgTurnId,
        runId: msgRunId,
        sceneRevision: msgSceneRev,
        ts,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: resolvedActionId,
        payload: {
          mood: normalizedMood || turn.detectedMood,
          action: resolvedActionId,
          expr: normalizedExpr,
          pose
        }
      });
      turn.onAction?.(evt);
    }

    if (type === EVENT_TYPES.MODEL_ACTION || type === 'action') {
      emitTurnAction({
        mood: payload.mood || null,
        expr: payload.expr ?? null,
        actionId: msg.actionId || payload.action || null,
        pose: payload.pose,
        eventId: msg.eventId,
        ts: msg.ts || Date.now()
      });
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
      if (Array.isArray(parsed.moodEvents) && parsed.moodEvents.length > 0) {
        for (const ev of parsed.moodEvents) {
          if (ev && ev.mood) {
            emitTurnAction({
              mood: ev.mood,
              expr: ev.expr ?? null,
              ts: msg.ts || Date.now()
            });
          }
        }
      } else if (parsed.mood) {
        emitTurnAction({
          mood: parsed.mood,
          expr: parsed.expr ?? null,
          ts: msg.ts || Date.now()
        });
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
      if (Array.isArray(flushed.moodEvents) && flushed.moodEvents.length > 0) {
        for (const ev of flushed.moodEvents) {
          if (ev && ev.mood) {
            emitTurnAction({
              mood: ev.mood,
              expr: ev.expr ?? null,
              ts: msg.ts || Date.now()
            });
          }
        }
      } else if (flushed.mood) {
        emitTurnAction({
          mood: flushed.mood,
          expr: flushed.expr ?? null,
          ts: msg.ts || Date.now()
        });
      }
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
      const finalExpr = payload.expr ?? turn.detectedExpr;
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
          expr: finalExpr,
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
        expr: finalExpr,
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
        expr: turn.detectedExpr,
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

  function settleInFlightOnDisconnect(reason = 'socket_closed', { isClientDisconnect = false } = {}) {
    if (pendingAsr && !pendingAsr.settled) {
      settlePendingAsr({
        ok: false,
        text: '',
        emotion: null,
        events: [],
        emotionHint: '',
        fallbackToBrowserAsr: true,
        error: isClientDisconnect ? '语音连接已关闭' : '本地语音后端连接已断开',
        message: isClientDisconnect
          ? '语音连接已关闭，已切换为浏览器语音识别。'
          : '本地语音后端连接已断开，已自动切换为浏览器语音识别。'
      });
    }

    if (activeTurn && !activeTurn.settled) {
      const errMsg = isClientDisconnect
        ? '本地语音后端连接已断开。'
        : '本地语音后端连接已断开，可点击「API Key」检查后端或一键切回浏览器直连 DeepSeek。';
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
    settleInFlightOnDisconnect(reason, { isClientDisconnect: false });
  }

  async function connect(targetUrl = configuredUrl) {
    const normalized = normalizeWsUrl(targetUrl || configuredUrl);
    if (!normalized) {
      setState('error', 'missing_ws_url');
      return { ok: false, error: '未配置有效的本地语音后端 WS 地址' };
    }
    if (normalized !== configuredUrl) {
      disconnect('url_changed');
      configuredUrl = normalized;
    }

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

    let settled = false;
    let pendingPromise = null;
    const connectUrl = configuredUrl;

    pendingPromise = new Promise((resolve) => {
      let ws = null;

      const detachWsHandlers = (target) => {
        if (!target) return;
        target.onopen = null;
        target.onmessage = null;
        target.onerror = null;
        target.onclose = null;
      };

      const clearConnectRefs = () => {
        if (cancelPendingConnect === cancelThisConnect) {
          cancelPendingConnect = null;
        }
        if (connectPromise === pendingPromise) {
          connectPromise = null;
        }
      };

      const cancelThisConnect = (cancelReason = 'disconnected') => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearConnectRefs();
        const pendingWs = ws;
        ws = null;
        detachWsHandlers(pendingWs);
        try {
          pendingWs?.close?.(1000, cancelReason);
        } catch {}
        resolve({
          ok: false,
          disconnected: true,
          error: '本地语音后端连接已取消。',
          reason: cancelReason
        });
      };

      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        clearConnectRefs();
        const pendingWs = ws;
        ws = null;
        detachWsHandlers(pendingWs);
        try {
          pendingWs?.close?.();
        } catch {}
        socket = null;
        setState('error', 'connect_timeout');
        resolve({ ok: false, disconnected: true, error: '连接本地 Python 语音后端超时，请确认服务已启动。' });
      }, connectTimeoutMs);

      cancelPendingConnect = cancelThisConnect;

      try {
        ws = new WebSocketImpl(connectUrl);
      } catch (err) {
        settled = true;
        clearTimeout(timer);
        clearConnectRefs();
        setState('error', 'ws_construct_failed');
        resolve({ ok: false, disconnected: true, error: err?.message || '无法创建 WebSocket 连接' });
        return;
      }

      ws.onmessage = (event) => {
        handleIncomingMessage(event?.data);
      };

      ws.onerror = () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          clearConnectRefs();
          const failedWs = ws;
          ws = null;
          detachWsHandlers(failedWs);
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
          clearConnectRefs();
          const closedWs = ws;
          ws = null;
          detachWsHandlers(closedWs);
          socket = null;
          setState('disconnected', 'closed_before_open');
          resolve({
            ok: false,
            disconnected: true,
            error: '本地语音后端连接已关闭。'
          });
          return;
        }
        if (socket && socket === ws) {
          handleSocketClosed('remote_close');
        }
      };

      ws.onopen = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearConnectRefs();
        socket = ws;
        setState('connected');
        resolve({ ok: true, url: connectUrl });
      };
    });

    if (!settled) {
      connectPromise = pendingPromise;
    }

    return pendingPromise;
  }

  function disconnect(reason = 'client_disconnect') {
    const cancelPending = cancelPendingConnect;
    cancelPendingConnect = null;
    const ws = socket;
    socket = null;
    connectPromise = null;
    if (typeof cancelPending === 'function') {
      try {
        cancelPending(reason);
      } catch {}
    }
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
    settleInFlightOnDisconnect(reason, { isClientDisconnect: true });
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
        detectedExpr: null,
        detectedActionId: null,
        lastEmittedMood: null,
        lastEmittedExpr: null,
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
          expr: turn.detectedExpr,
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

      if (activeTurn && !activeTurn.settled) {
        const prevTurn = activeTurn;
        activeTurn = null;
        sendInterrupt({
          sessionId: prevTurn.sessionId,
          turnId: prevTurn.turnId,
          runId: prevTurn.runId,
          sceneRevision: prevTurn.sceneRevision,
          reason: 'superseded'
        });
        const supersededEvt = createEvent({
          sessionId: prevTurn.sessionId,
          turnId: prevTurn.turnId,
          runId: prevTurn.runId,
          sceneRevision: prevTurn.sceneRevision,
          type: EVENT_TYPES.MODEL_ABORTED,
          payload: {
            reason: 'superseded',
            partialText: prevTurn.replyText,
            latencyMs: Date.now() - prevTurn.startedAt
          }
        });
        try {
          prevTurn.onAborted?.(supersededEvt);
        } catch {}
        prevTurn.finish({
          ok: false,
          aborted: true,
          text: prevTurn.replyText,
          mood: prevTurn.detectedMood,
          expr: prevTurn.detectedExpr,
          actionId: prevTurn.detectedActionId,
          event: supersededEvt
        });
      }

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

    const reqRunId =
      runId !== undefined && runId !== null && runId !== ''
        ? runId
        : `asr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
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
