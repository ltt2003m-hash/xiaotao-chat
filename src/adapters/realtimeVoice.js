// Realtime voice adapter skeleton with safe fallback to text.
// Security rule: NEVER hardcode long-lived voice API keys in frontend code.
// Voice sessions require a server-issued ephemeral token endpoint.

import { EVENT_TYPES, createEvent } from '../core/events.js';

function emitDiagnosticEvent(diagnostics, event) {
  if (!diagnostics || !event) return;
  try {
    if (typeof diagnostics === 'function') {
      diagnostics(event);
    } else if (typeof diagnostics.record === 'function') {
      diagnostics.record(event);
    } else if (typeof diagnostics.log === 'function') {
      diagnostics.log(event);
    } else if (typeof diagnostics.addEvent === 'function') {
      diagnostics.addEvent(event);
    } else if (typeof diagnostics.push === 'function') {
      diagnostics.push(event);
    }
  } catch {
    // Diagnostic sinks must never break voice fallback flow
  }
}

function detectBrowserAudioSupport() {
  const hasNavigator = typeof globalThis.navigator !== 'undefined';
  const hasGetUserMedia = Boolean(
    hasNavigator &&
    globalThis.navigator.mediaDevices &&
    typeof globalThis.navigator.mediaDevices.getUserMedia === 'function'
  );
  const hasAudioApi = Boolean(
    typeof globalThis.AudioContext === 'function' ||
    typeof globalThis.webkitAudioContext === 'function' ||
    typeof globalThis.MediaRecorder === 'function'
  );
  return hasGetUserMedia && hasAudioApi;
}

export function createRealtimeVoiceAdapter({ tokenEndpoint = null, diagnostics = null } = {}) {
  const normalizedEndpoint = typeof tokenEndpoint === 'string' && tokenEndpoint.trim()
    ? tokenEndpoint.trim()
    : null;

  let state = 'idle'; // 'idle' | 'connecting' | 'connected' | 'fallback' | 'disconnected'
  let mediaStream = null;
  let lastFallbackReason = null;
  let lastUserMessage = null;
  let activeSessionMeta = {
    sessionId: 'default_session',
    turnId: 0,
    runId: null,
    sceneRevision: 1
  };

  function buildFallback(reason, userMessage, meta = {}) {
    state = 'fallback';
    lastFallbackReason = reason;
    lastUserMessage = userMessage;

    const event = createEvent({
      sessionId: meta.sessionId || activeSessionMeta.sessionId,
      turnId: meta.turnId ?? activeSessionMeta.turnId,
      runId: meta.runId ?? activeSessionMeta.runId,
      sceneRevision: meta.sceneRevision ?? activeSessionMeta.sceneRevision,
      type: EVENT_TYPES.VOICE_FALLBACK,
      payload: {
        reason,
        source: 'realtime_voice'
      }
    });

    emitDiagnosticEvent(diagnostics, event);

    return {
      ok: false,
      fallbackToText: true,
      reason,
      userMessage,
      event
    };
  }

  async function connect({
    sessionId = 'default_session',
    turnId = 0,
    runId = null,
    sceneRevision = 1,
    fetchImpl = globalThis.fetch
  } = {}) {
    activeSessionMeta = { sessionId, turnId, runId, sceneRevision };
    state = 'connecting';

    // 1. Refuse to run without a backend ephemeral token endpoint
    if (!normalizedEndpoint) {
      return buildFallback(
        'missing_token_endpoint',
        '当前未配置语音临时凭据服务，已自动切换为文字对话。',
        activeSessionMeta
      );
    }

    // 2. Check browser audio capture APIs
    if (!detectBrowserAudioSupport()) {
      return buildFallback(
        'audio_api_unsupported',
        '当前浏览器环境不支持实时语音采集，已自动切换为文字对话。',
        activeSessionMeta
      );
    }

    // 3. Request microphone permission
    try {
      mediaStream = await globalThis.navigator.mediaDevices.getUserMedia({ audio: true });
    } catch (err) {
      const errName = err && typeof err.name === 'string' ? err.name : '';
      const isDenied = errName === 'NotAllowedError' || errName === 'PermissionDeniedError' || errName === 'SecurityError';
      return buildFallback(
        isDenied ? 'mic_permission_denied' : 'mic_unavailable',
        isDenied
          ? '麦克风权限未开启，已自动切换为文字对话。'
          : '无法访问麦克风设备，已自动切换为文字对话。',
        activeSessionMeta
      );
    }

    // 4. Request short-lived ephemeral token from backend endpoint (never embed permanent keys)
    if (typeof fetchImpl !== 'function') {
      disconnect('fetch_unavailable');
      return buildFallback(
        'ephemeral_token_failed',
        '当前环境不支持请求语音临时凭据，已自动切换为文字对话。',
        activeSessionMeta
      );
    }

    try {
      const res = await fetchImpl(normalizedEndpoint, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ sessionId, sceneRevision })
      });
      if (!res || !res.ok) {
        disconnect('token_http_error');
        return buildFallback(
          'ephemeral_token_failed',
          '获取语音临时凭据失败，已自动切换为文字对话。',
          activeSessionMeta
        );
      }
      const data = await res.json().catch(() => null);
      if (!data || !data.ephemeralToken) {
        disconnect('token_invalid_payload');
        return buildFallback(
          'ephemeral_token_failed',
          '语音服务未返回有效的临时凭据，已自动切换为文字对话。',
          activeSessionMeta
        );
      }

      // Skeleton stops here until a real WebRTC/WS realtime transport is wired
      disconnect('transport_not_implemented');
      return buildFallback(
        'voice_transport_unimplemented',
        '实时语音通道尚未启用，已自动切换为文字对话。',
        activeSessionMeta
      );
    } catch {
      disconnect('token_network_error');
      return buildFallback(
        'ephemeral_token_failed',
        '连接语音临时凭据服务失败，已自动切换为文字对话。',
        activeSessionMeta
      );
    }
  }

  function disconnect(reason = 'user_disconnect') {
    if (mediaStream && typeof mediaStream.getTracks === 'function') {
      try {
        for (const track of mediaStream.getTracks()) {
          if (track && typeof track.stop === 'function') {
            track.stop();
          }
        }
      } catch {
        // Ignore cleanup errors
      }
    }
    mediaStream = null;
    state = 'disconnected';
    return {
      ok: true,
      status: state,
      reason
    };
  }

  function sendAudio(audioChunk) {
    if (state !== 'connected') {
      return {
        ok: false,
        fallbackToText: true,
        reason: 'not_connected',
        userMessage: '实时语音未连接，请直接使用文字对话。'
      };
    }
    if (!audioChunk) {
      return {
        ok: false,
        fallbackToText: false,
        reason: 'empty_audio_chunk',
        userMessage: '音频片段为空。'
      };
    }
    return { ok: true };
  }

  function interrupt(reason = 'user_interrupt') {
    if (state !== 'connected') {
      return {
        ok: false,
        reason: 'not_connected'
      };
    }
    return {
      ok: true,
      interrupted: true,
      reason
    };
  }

  function getStatus() {
    return {
      name: 'realtime-voice',
      state,
      connected: state === 'connected',
      tokenEndpointConfigured: Boolean(normalizedEndpoint),
      audioSupported: detectBrowserAudioSupport(),
      fallbackToText: state === 'fallback' || !normalizedEndpoint,
      lastFallbackReason,
      lastUserMessage
    };
  }

  return {
    name: 'realtime-voice',
    connect,
    disconnect,
    sendAudio,
    interrupt,
    getStatus
  };
}
