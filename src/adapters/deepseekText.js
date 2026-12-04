// DeepSeek Chat Completions text adapter (SSE streaming + JSON fallback).
// Emits standardized event envelopes (MODEL_ACTION, MODEL_CHUNK, MODEL_DONE, MODEL_ERROR, MODEL_ABORTED).

import { EVENT_TYPES, createEvent } from '../core/events.js';
import { mapMoodToAction } from '../config/scenes.js';
import {
  DEFAULT_MODEL,
  createMoodTagStreamParser,
  isLocalEndpoint,
  normalizeChatCompletionsUrl
} from './modelAdapter.js';

export const DEFAULT_DEEPSEEK_API_URL = 'https://api.deepseek.com/chat/completions';

const REASONING_EFFORT_NONE_MODELS = new Set(['deepseek-flash', 'deepseek-v4-pro']);

const SECRET_BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const SECRET_SK_RE = /sk-[A-Za-z0-9_-]{6,}/gi;

function redactSecretText(text) {
  if (typeof text !== 'string' || !text) return '';
  return text.replace(SECRET_BEARER_RE, '[REDACTED]').replace(SECRET_SK_RE, '[REDACTED]');
}

export function formatDeepSeekHttpError(status, detail = '', { hasImage = false } = {}) {
  const cleanDetail = redactSecretText(typeof detail === 'string' ? detail.trim() : '');
  if (status === 401) {
    return 'API Key 无效或已过期，请前往「连接与模型设置」核对 Key 与接口地址后再试。';
  }
  if (status === 402) {
    return '当前模型账户余额不足，请先充值或切换其他 OpenAI 兼容服务商 / 本地 Ollama。';
  }
  if (status === 429) {
    return '请求太频繁或触发限流，请稍等几秒再试。';
  }
  if (
    status === 400 &&
    (hasImage || /(image_url|multimodal|vision|unknown variant|expected a string|invalid.*content)/i.test(cleanDetail))
  ) {
    return `当前模型或接口不支持图片输入 (400)：请前往「连接与模型设置」配置视觉模型（如 Qwen2.5-VL / Gemini Flash / GPT-4o-mini），或移除图片仅发文字。${cleanDetail ? `（${cleanDetail.slice(0, 120)}）` : ''}`;
  }
  if (status === 404 || status === 400) {
    return `接口返回错误 (${status})：${cleanDetail || '模型名称、Base URL 或参数不受支持，可在「连接与模型设置」核对后再试。'}`;
  }
  return `请求失败 (${status})：${cleanDetail || '请稍后重试。'}`;
}

export function formatDeepSeekNetworkError(err, { apiUrl = '' } = {}) {
  const rawMessage = redactSecretText(err && typeof err.message === 'string' ? err.message : '');
  const isFetchFailure =
    rawMessage === 'Failed to fetch' ||
    /failed to fetch/i.test(rawMessage) ||
    /networkerror/i.test(rawMessage) ||
    /load failed/i.test(rawMessage);

  if (isFetchFailure) {
    if (apiUrl && isLocalEndpoint(apiUrl)) {
      return '本地模型连接失败（Failed to fetch）：请确认本机 Ollama 或兼容服务已启动，且已允许浏览器跨域（例如启动 Ollama 时设置 OLLAMA_ORIGINS=*）。';
    }
    return '网络请求失败（Failed to fetch）：请检查网络与 Base URL，或确认该服务商支持浏览器 CORS 跨域直连（推荐使用 DeepSeek / OpenRouter / 硅基流动 / 百炼，或通过本地 Python 网关中转）。';
  }
  return rawMessage || '请求出错，请稍后重试。';
}

function isAbortError(err, signal) {
  if (signal && signal.aborted) return true;
  if (!err || typeof err !== 'object') return false;
  return err.name === 'AbortError' || err.code === 'ABORT_ERR';
}

export function createDeepSeekTextAdapter({
  apiUrl = DEFAULT_DEEPSEEK_API_URL,
  fetchImpl = globalThis.fetch
} = {}) {
  async function streamTurn({
    apiUrl: callApiUrl = null,
    baseUrl: callBaseUrl = null,
    apiKey,
    model = DEFAULT_MODEL,
    messages = [],
    runId = null,
    sceneRevision = 1,
    sessionId = 'default_session',
    turnId = 0,
    signal,
    onChunk,
    onAction,
    onDone,
    onError,
    onAborted
  } = {}) {
    const startedAt = Date.now();
    const resolvedModel = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
    const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
    const rawEndpoint =
      (typeof callApiUrl === 'string' && callApiUrl.trim()) ||
      (typeof callBaseUrl === 'string' && callBaseUrl.trim()) ||
      (typeof apiUrl === 'string' && apiUrl.trim()) ||
      '';
    const resolvedUrl = rawEndpoint
      ? normalizeChatCompletionsUrl(rawEndpoint, { fallback: '' })
      : DEFAULT_DEEPSEEK_API_URL;
    const localEndpoint = resolvedUrl ? isLocalEndpoint(resolvedUrl) : false;

    let replyText = '';
    let detectedMood = null;
    let detectedExpr = null;
    let detectedActionId = null;
    let lastEmittedMood = null;
    let lastEmittedExpr = null;
    let hasExplicitTag = false;
    let actionEmittedCount = 0;
    let finished = false;

    const moodParser = createMoodTagStreamParser();

    function emitAction(mood, expr = null, { explicit = false } = {}) {
      if (!mood) return;
      const normalizedMood = String(mood).trim().toLowerCase();
      if (!normalizedMood) return;
      const normalizedExpr = typeof expr === 'string' && expr.trim() ? expr.trim().toLowerCase() : null;

      if (normalizedMood === lastEmittedMood && normalizedExpr === lastEmittedExpr) {
        return;
      }

      lastEmittedMood = normalizedMood;
      lastEmittedExpr = normalizedExpr;
      detectedMood = normalizedMood;
      detectedExpr = normalizedExpr;
      detectedActionId = mapMoodToAction(normalizedMood);
      actionEmittedCount += 1;
      if (explicit) {
        hasExplicitTag = true;
      }

      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: detectedActionId,
        payload: {
          mood: detectedMood,
          action: detectedActionId,
          expr: detectedExpr
        }
      });
      onAction?.(event);
    }

    function emitChunk(textDelta) {
      if (!textDelta) return;
      replyText += textDelta;
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: {
          delta: textDelta,
          text: replyText
        }
      });
      onChunk?.(event);
    }

    function inferFallbackMood(text) {
      if (typeof text !== 'string' || !text.trim()) return null;
      if (/(别难过|委屈|受气|过来靠|想哭|放低|轻声|我在|慢点说|抱抱|心疼|累坏|红了眼|别怕)/.test(text)) {
        return 'soft';
      }
      if (/(毛巾|姜汤|排骨|热汤|拖鞋|擦干|端来|牛奶|被角|围裙|洗碗|厨房|吹风机|外套|热水|换鞋)/.test(text)) {
        return 'towel';
      }
      return 'idle';
    }

    function handleParsedResult(parsed) {
      if (!parsed) return;
      if (Array.isArray(parsed.moodEvents) && parsed.moodEvents.length > 0) {
        for (const ev of parsed.moodEvents) {
          if (ev && ev.mood) {
            emitAction(ev.mood, ev.expr ?? null, { explicit: true });
          }
        }
      } else if (parsed.mood) {
        emitAction(parsed.mood, parsed.expr ?? null, { explicit: true });
      }

      if (parsed.textDelta) {
        emitChunk(parsed.textDelta);
        if (!hasExplicitTag && actionEmittedCount === 0 && replyText.length >= 18) {
          const inferred = inferFallbackMood(replyText);
          if (inferred && inferred !== 'idle') {
            emitAction(inferred, null, { explicit: false });
          }
        }
      }
    }

    function finishAborted() {
      if (finished) {
        return {
          ok: false,
          aborted: true,
          text: replyText,
          mood: detectedMood,
          expr: detectedExpr,
          actionId: detectedActionId
        };
      }
      finished = true;
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_ABORTED,
        payload: {
          reason: 'aborted',
          partialText: replyText,
          hasPartialText: Boolean(replyText.trim()),
          latencyMs: Date.now() - startedAt
        }
      });
      onAborted?.(event);
      return {
        ok: false,
        aborted: true,
        text: replyText,
        mood: detectedMood,
        expr: detectedExpr,
        actionId: detectedActionId,
        event
      };
    }

    function finishError(message, { status = null, code = 'model_error', reason = 'request_failed' } = {}) {
      if (finished) return { ok: false, aborted: false, text: replyText, error: message, status };
      finished = true;
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_ERROR,
        payload: {
          message,
          status,
          code,
          reason,
          latencyMs: Date.now() - startedAt
        }
      });
      onError?.(event);
      return {
        ok: false,
        aborted: false,
        text: replyText,
        mood: detectedMood,
        expr: detectedExpr,
        actionId: detectedActionId,
        error: message,
        status,
        event
      };
    }

    function finishDone() {
      if (finished) {
        return {
          ok: true,
          aborted: false,
          text: replyText,
          mood: detectedMood,
          expr: detectedExpr,
          actionId: detectedActionId
        };
      }
      finished = true;
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_DONE,
        payload: {
          text: replyText,
          mood: detectedMood,
          expr: detectedExpr,
          action: detectedActionId,
          latencyMs: Date.now() - startedAt
        }
      });
      onDone?.(event);
      return {
        ok: true,
        aborted: false,
        text: replyText,
        mood: detectedMood,
        expr: detectedExpr,
        actionId: detectedActionId,
        event
      };
    }

    if (signal?.aborted) {
      return finishAborted();
    }

    if (!resolvedUrl) {
      return finishError('接口地址格式无效，请检查 Base URL 是否为合法的 http:// 或 https:// 地址。', {
        code: 'invalid_api_url',
        reason: 'invalid_api_url'
      });
    }

    if (!normalizedKey && !localEndpoint) {
      return finishError('请先在「连接与模型设置」填写 API Key（本地 Ollama 可留空）。', {
        status: 401,
        code: 'missing_api_key',
        reason: 'missing_api_key'
      });
    }

    if (typeof fetchImpl !== 'function') {
      return finishError('当前环境不支持网络请求（fetch 不可用）。', {
        code: 'fetch_unavailable',
        reason: 'fetch_unavailable'
      });
    }

    const normalizedMessages = Array.isArray(messages)
      ? messages
        .filter((msg) => msg && typeof msg === 'object' && typeof msg.role === 'string')
        .map((msg) => {
          if (typeof msg.content === 'string') {
            return { role: msg.role, content: msg.content };
          }
          if (Array.isArray(msg.content)) {
            const parts = msg.content.filter((part) => {
              if (!part || typeof part !== 'object') return false;
              if (part.type === 'text') return typeof part.text === 'string';
              if (part.type === 'image_url') {
                const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
                return typeof url === 'string' && url.trim().length > 0;
              }
              return true;
            });
            return { role: msg.role, content: parts };
          }
          return null;
        })
        .filter((msg) => msg && (typeof msg.content === 'string' ? msg.content.length > 0 : msg.content.length > 0))
      : [];

    const hasImage = normalizedMessages.some(
      (msg) => Array.isArray(msg.content) && msg.content.some((part) => part?.type === 'image_url')
    );

    const payload = {
      model: resolvedModel,
      messages: normalizedMessages,
      stream: true
    };
    if (REASONING_EFFORT_NONE_MODELS.has(resolvedModel)) {
      payload.reasoning_effort = 'none';
    }

    const parseSseLine = (rawLine) => {
      const line = rawLine.trim();
      if (!line || !line.startsWith('data:')) return;
      const dataStr = line.slice(5).trim();
      if (!dataStr || dataStr === '[DONE]') return;
      try {
        const parsed = JSON.parse(dataStr);
        const delta = parsed?.choices?.[0]?.delta?.content;
        if (typeof delta === 'string' && delta.length > 0) {
          handleParsedResult(moodParser.push(delta));
        }
      } catch {
        // Ignore malformed SSE JSON fragments
      }
    };

    try {
      const headers = {
        'Content-Type': 'application/json'
      };
      if (normalizedKey) {
        headers.Authorization = `Bearer ${normalizedKey}`;
      }

      const res = await fetchImpl(resolvedUrl, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal
      });

      if (!res.ok) {
        let detail = '';
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || errJson?.message || '';
        } catch {
          detail = await res.text().catch(() => '');
        }
        const errMsg = formatDeepSeekHttpError(res.status, detail, { hasImage });
        return finishError(errMsg, {
          status: res.status,
          code: `http_${res.status}`,
          reason: 'http_error'
        });
      }

      const contentType = (res.headers?.get?.('content-type') || '').toLowerCase();

      if (contentType.includes('application/json') || !res.body || typeof res.body.getReader !== 'function') {
        const data = await res.json();
        const rawContent = data?.choices?.[0]?.message?.content || '';
        if (typeof rawContent === 'string' && rawContent.length > 0) {
          handleParsedResult(moodParser.push(rawContent));
        }
        handleParsedResult(moodParser.flush());
      } else {
        const reader = res.body.getReader();
        const decoder = new TextDecoder('utf-8');
        let buffer = '';

        try {
          while (true) {
            if (signal?.aborted) {
              try {
                await reader.cancel();
              } catch {}
              return finishAborted();
            }
            const { value, done } = await reader.read();
            if (done) break;
            buffer += decoder.decode(value, { stream: true });

            const lines = buffer.split('\n');
            buffer = lines.pop() || '';
            for (const rawLine of lines) {
              parseSseLine(rawLine);
            }
          }
          buffer += decoder.decode();
          if (buffer.trim()) {
            parseSseLine(buffer);
          }
          handleParsedResult(moodParser.flush());
        } finally {
          try {
            reader.releaseLock?.();
          } catch {}
        }
      }

      if (signal?.aborted) {
        return finishAborted();
      }

      if (!replyText.trim()) {
        return finishError('没有收到有效回复，请重试。', {
          code: 'empty_reply',
          reason: 'empty_reply'
        });
      }

      if (!hasExplicitTag && actionEmittedCount === 0 && replyText.trim()) {
        const inferred = inferFallbackMood(replyText);
        if (inferred) {
          emitAction(inferred, null, { explicit: false });
        }
      }

      return finishDone();
    } catch (err) {
      if (isAbortError(err, signal)) {
        return finishAborted();
      }
      const message = formatDeepSeekNetworkError(err, { apiUrl: resolvedUrl });
      return finishError(message, {
        code: 'network_error',
        reason: 'network_error'
      });
    }
  }

  return {
    name: 'deepseek-text',
    streamTurn
  };
}
