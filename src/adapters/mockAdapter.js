// Deterministic mock text adapter implementing the exact same streamTurn contract as deepseekText.js.
// Supports configurable chunk delays, [mood:xxx] emission, stale runId event injection,
// and simulated network/HTTP failures for T8 smoke tests and race-condition verification.

import { EVENT_TYPES, createEvent } from '../core/events.js';
import { mapMoodToAction } from '../config/scenes.js';
import { createMoodTagStreamParser } from './modelAdapter.js';
import { formatDeepSeekHttpError, formatDeepSeekNetworkError } from './deepseekText.js';

const DEFAULT_MOCK_CHUNKS = Object.freeze([
  '“大胆！淋这么湿还不赶紧擦干，',
  '鞋里进水没？',
  '姜汤在灶上温着呢，先坐下喝一口。”'
]);

function delayWithAbort(ms, signal) {
  const waitMs = Number.isFinite(ms) ? Math.max(0, ms) : 0;
  if (signal?.aborted) {
    return Promise.reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
  }
  if (waitMs === 0) {
    return Promise.resolve();
  }
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(Object.assign(new Error('Aborted'), { name: 'AbortError' }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, waitMs);
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

function normalizeFailure(failWith) {
  if (!failWith) return null;
  if (typeof failWith === 'string') {
    return {
      afterChunks: 0,
      status: null,
      code: 'mock_network_error',
      reason: 'network_error',
      message: formatDeepSeekNetworkError(new Error(failWith))
    };
  }
  if (failWith instanceof Error) {
    return {
      afterChunks: 0,
      status: null,
      code: 'mock_network_error',
      reason: 'network_error',
      message: formatDeepSeekNetworkError(failWith)
    };
  }
  if (typeof failWith === 'object') {
    const afterChunks = Number.isFinite(failWith.afterChunks) ? Math.max(0, Math.floor(failWith.afterChunks)) : 0;
    if (typeof failWith.status === 'number') {
      return {
        afterChunks,
        status: failWith.status,
        code: failWith.code || `http_${failWith.status}`,
        reason: failWith.reason || 'http_error',
        message: failWith.userMessage || formatDeepSeekHttpError(failWith.status, failWith.detail || '')
      };
    }
    const rawMsg = failWith.message || 'Failed to fetch';
    return {
      afterChunks,
      status: null,
      code: failWith.code || 'mock_network_error',
      reason: failWith.reason || 'network_error',
      message: failWith.userMessage || formatDeepSeekNetworkError(new Error(rawMsg))
    };
  }
  return null;
}

export function createMockAdapter({
  chunks = [],
  audioChunks = [],
  chunkDelayMs = 20,
  mood = 'towel',
  staleEvents = [],
  failWith = null
} = {}) {
  async function streamTurn({
    runId = null,
    sceneRevision = 1,
    sessionId = 'default_session',
    turnId = 0,
    signal,
    onChunk,
    onAudio,
    onAction,
    onDone,
    onError,
    onAborted,
    // Optional per-call overrides for flexible test scenarios
    chunks: overrideChunks,
    audioChunks: overrideAudioChunks,
    chunkDelayMs: overrideDelayMs,
    mood: overrideMood,
    staleEvents: overrideStaleEvents,
    failWith: overrideFailWith
  } = {}) {
    const startedAt = Date.now();
    const effectiveDelay = overrideDelayMs !== undefined ? overrideDelayMs : chunkDelayMs;
    const effectiveMood = overrideMood !== undefined ? overrideMood : mood;
    const effectiveStale = overrideStaleEvents !== undefined ? overrideStaleEvents : staleEvents;
    const effectiveFail = normalizeFailure(overrideFailWith !== undefined ? overrideFailWith : failWith);

    const rawChunks = overrideChunks !== undefined ? overrideChunks : chunks;
    const baseChunks = Array.isArray(rawChunks) && rawChunks.length > 0
      ? rawChunks.map((c) => String(c))
      : [...DEFAULT_MOCK_CHUNKS];

    const rawAudioChunks = overrideAudioChunks !== undefined ? overrideAudioChunks : audioChunks;
    const normalizedAudioChunks = Array.isArray(rawAudioChunks) ? [...rawAudioChunks] : [];

    // Prepend [mood:xxx] if configured and not already present in the first chunk
    const firstChunkText = baseChunks[0] || '';
    const streamPieces = (effectiveMood && !/^\s*\[mood:/i.test(firstChunkText))
      ? [`[mood:${effectiveMood}]`, ...baseChunks]
      : [...baseChunks];

    let replyText = '';
    let detectedMood = null;
    let detectedActionId = null;
    let actionEmitted = false;
    let finished = false;
    let emittedAudioCount = 0;

    const moodParser = createMoodTagStreamParser();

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

    function emitAction(parsedMood) {
      if (!parsedMood || actionEmitted) return;
      actionEmitted = true;
      detectedMood = parsedMood;
      detectedActionId = mapMoodToAction(parsedMood);
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: detectedActionId,
        payload: {
          mood: detectedMood,
          action: detectedActionId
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

    function emitAudioChunk(audioItem, index) {
      const payload = typeof audioItem === 'object' && audioItem !== null
        ? {
            seq: audioItem.seq ?? index,
            audioData: audioItem.audioData ?? audioItem.chunk ?? `pcm_frame_${index}`,
            durationMs: audioItem.durationMs ?? 120,
            ...audioItem
          }
        : {
            seq: index,
            audioData: String(audioItem ?? `pcm_frame_${index}`),
            durationMs: 120
          };
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
        payload
      });
      emittedAudioCount += 1;
      onAudio?.(event);
    }

    function handleParsedResult(parsed) {
      if (!parsed) return;
      if (parsed.mood) {
        emitAction(parsed.mood);
      }
      if (parsed.textDelta) {
        emitChunk(parsed.textDelta);
        if (!actionEmitted && replyText.length >= 18) {
          const inferred = inferFallbackMood(replyText);
          if (inferred && inferred !== 'idle') {
            emitAction(inferred);
          }
        }
      }
    }

    function dispatchStaleEvent(spec) {
      if (!spec || typeof spec !== 'object') return;
      if (spec.ignoreAbort === false && signal?.aborted) return;

      const staleType = spec.type || EVENT_TYPES.MODEL_CHUNK;
      const staleRunId = spec.runId !== undefined ? spec.runId : 'run_stale_previous';
      const staleRev = spec.sceneRevision !== undefined ? spec.sceneRevision : sceneRevision;
      const staleSessionId = spec.sessionId || sessionId;
      const staleTurnId = spec.turnId !== undefined ? spec.turnId : turnId;

      if (staleType === EVENT_TYPES.MODEL_ACTION) {
        const staleMood = spec.mood || 'soft';
        const staleActionId = spec.actionId || mapMoodToAction(staleMood);
        const event = createEvent({
          sessionId: staleSessionId,
          turnId: staleTurnId,
          runId: staleRunId,
          sceneRevision: staleRev,
          type: EVENT_TYPES.MODEL_ACTION,
          actionId: staleActionId,
          payload: {
            mood: staleMood,
            action: staleActionId,
            ...(spec.payload || {})
          }
        });
        onAction?.(event);
        return;
      }

      if (staleType === EVENT_TYPES.MODEL_AUDIO_CHUNK) {
        const audioData = typeof spec.audioData === 'string'
          ? spec.audioData
          : (typeof spec.chunk === 'string' ? spec.chunk : 'pcm_stale_audio_frame');
        const event = createEvent({
          sessionId: staleSessionId,
          turnId: staleTurnId,
          runId: staleRunId,
          sceneRevision: staleRev,
          type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
          payload: {
            seq: spec.seq ?? 0,
            audioData,
            durationMs: spec.durationMs ?? 120,
            ...(spec.payload || {})
          }
        });
        onAudio?.(event);
        return;
      }

      if (staleType === EVENT_TYPES.MODEL_DONE) {
        const event = createEvent({
          sessionId: staleSessionId,
          turnId: staleTurnId,
          runId: staleRunId,
          sceneRevision: staleRev,
          type: EVENT_TYPES.MODEL_DONE,
          payload: {
            text: spec.text || '',
            ...(spec.payload || {})
          }
        });
        onDone?.(event);
        return;
      }

      if (staleType === EVENT_TYPES.MODEL_ERROR) {
        const event = createEvent({
          sessionId: staleSessionId,
          turnId: staleTurnId,
          runId: staleRunId,
          sceneRevision: staleRev,
          type: EVENT_TYPES.MODEL_ERROR,
          payload: {
            message: spec.message || 'stale stream error',
            code: spec.code || 'stale_error',
            ...(spec.payload || {})
          }
        });
        onError?.(event);
        return;
      }

      const delta = typeof spec.delta === 'string'
        ? spec.delta
        : (typeof spec.text === 'string' ? spec.text : '（旧流延迟残片）');
      const event = createEvent({
        sessionId: staleSessionId,
        turnId: staleTurnId,
        runId: staleRunId,
        sceneRevision: staleRev,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: {
          delta,
          text: delta,
          ...(spec.payload || {})
        }
      });
      onChunk?.(event);
    }

    // Schedule any configured delayed stale events (simulating in-flight packets from an older run)
    const awaitedStalePromises = [];
    if (Array.isArray(effectiveStale) && effectiveStale.length > 0) {
      for (const spec of effectiveStale) {
        if (!spec || typeof spec !== 'object') continue;
        const staleDelay = Number.isFinite(spec.delayMs) ? Math.max(0, spec.delayMs) : 0;
        const p = new Promise((resolve) => {
          const timer = setTimeout(() => {
            dispatchStaleEvent(spec);
            resolve();
          }, staleDelay);
          if (spec.fireAndForget === true || spec.afterDone === true) {
            timer.unref?.();
          }
        });
        if (spec.fireAndForget !== true && spec.afterDone !== true) {
          awaitedStalePromises.push(p);
        }
      }
    }

    function finishAborted() {
      if (finished) return { ok: false, aborted: true, text: replyText, mood: detectedMood, actionId: detectedActionId };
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
        actionId: detectedActionId,
        event
      };
    }

    function finishError(failure) {
      if (finished) return { ok: false, aborted: false, text: replyText, error: failure.message, status: failure.status };
      finished = true;
      const event = createEvent({
        sessionId,
        turnId,
        runId,
        sceneRevision,
        type: EVENT_TYPES.MODEL_ERROR,
        payload: {
          message: failure.message,
          status: failure.status,
          code: failure.code,
          reason: failure.reason,
          latencyMs: Date.now() - startedAt
        }
      });
      onError?.(event);
      return {
        ok: false,
        aborted: false,
        text: replyText,
        mood: detectedMood,
        actionId: detectedActionId,
        error: failure.message,
        status: failure.status,
        event
      };
    }

    function finishDone() {
      if (finished) return { ok: true, aborted: false, text: replyText, mood: detectedMood, actionId: detectedActionId };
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
        actionId: detectedActionId,
        event
      };
    }

    try {
      if (signal?.aborted) {
        return finishAborted();
      }

      if (effectiveFail && effectiveFail.afterChunks === 0) {
        if (effectiveDelay > 0) {
          await delayWithAbort(effectiveDelay, signal);
        }
        return finishError(effectiveFail);
      }

      let emittedChunkSteps = 0;
      for (const piece of streamPieces) {
        if (effectiveDelay > 0) {
          await delayWithAbort(effectiveDelay, signal);
        }
        if (signal?.aborted) {
          return finishAborted();
        }

        const prevLength = replyText.length;
        handleParsedResult(moodParser.push(piece));
        if (replyText.length > prevLength) {
          if (!signal?.aborted && emittedAudioCount < normalizedAudioChunks.length) {
            emitAudioChunk(normalizedAudioChunks[emittedAudioCount], emittedAudioCount);
          }
          emittedChunkSteps += 1;
          if (effectiveFail && emittedChunkSteps >= effectiveFail.afterChunks) {
            return finishError(effectiveFail);
          }
        }
      }

      handleParsedResult(moodParser.flush());

      while (emittedAudioCount < normalizedAudioChunks.length) {
        if (effectiveDelay > 0) {
          await delayWithAbort(effectiveDelay, signal);
        }
        if (signal?.aborted) {
          return finishAborted();
        }
        emitAudioChunk(normalizedAudioChunks[emittedAudioCount], emittedAudioCount);
      }

      if (!actionEmitted && replyText.trim()) {
        const inferred = inferFallbackMood(replyText);
        if (inferred) {
          emitAction(inferred);
        }
      }

      if (awaitedStalePromises.length > 0) {
        await Promise.all(awaitedStalePromises);
      }

      if (signal?.aborted) {
        return finishAborted();
      }

      return finishDone();
    } catch (err) {
      if (signal?.aborted || err?.name === 'AbortError') {
        return finishAborted();
      }
      return finishError({
        status: null,
        code: 'mock_unexpected_error',
        reason: 'unexpected_error',
        message: formatDeepSeekNetworkError(err)
      });
    }
  }

  return {
    name: 'mock-text',
    streamTurn
  };
}
