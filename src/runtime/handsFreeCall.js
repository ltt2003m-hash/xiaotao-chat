// Pure native ES Module full-duplex hands-free voice call coordinator ("phone-call mode").
// - Zero top-level DOM coupling; fully unit-testable in Node 22 headless environments.
// - Orchestrates VAD speech endpoints, echo protection during TTS playback,
//   automatic segment recording, SenseVoice backend ASR, and barge-in interruption.
// - States: 'idle' | 'listening' | 'recording' | 'recognizing' | 'responding'.

import { createVadDetector } from './vadDetector.js';

export const CALL_STATES = Object.freeze({
  IDLE: 'idle',
  LISTENING: 'listening',
  RECORDING: 'recording',
  RECOGNIZING: 'recognizing',
  RESPONDING: 'responding'
});

const DEFAULT_MIN_SEGMENT_MS = 350;
const DEFAULT_MAX_SEGMENT_MS = 25000;
const DEFAULT_RECOGNIZE_TIMEOUT_MS = 15000;
const DEFAULT_MAX_FALLBACK_RETRIES = 1;

export function createHandsFreeCallController({
  onStateChange = () => {},
  onInterruptPlayback = () => {},
  onStartSegmentRecord = async () => ({ ok: true }),
  onStopSegmentRecord = async () => ({
    ok: false,
    audioBase64: '',
    mimeType: '',
    durationMs: 0
  }),
  onCancelSegmentRecord = null,
  onRecognizeAudio = async () => ({ ok: false, text: '', emotionHint: '' }),
  onTranscriptReady = async () => {},
  onError = () => {},
  fallbackBrowserRecognition = null,
  vadDetector = null,
  vadOptions = {},
  createVad = createVadDetector,
  minSegmentDurationMs = DEFAULT_MIN_SEGMENT_MS,
  maxSegmentDurationMs = DEFAULT_MAX_SEGMENT_MS,
  recognizeTimeoutMs = DEFAULT_RECOGNIZE_TIMEOUT_MS,
  maxFallbackRetries = DEFAULT_MAX_FALLBACK_RETRIES
} = {}) {
  const minSegMs =
    Number.isFinite(Number(minSegmentDurationMs)) && Number(minSegmentDurationMs) >= 0
      ? Number(minSegmentDurationMs)
      : DEFAULT_MIN_SEGMENT_MS;
  const maxSegMs =
    Number.isFinite(Number(maxSegmentDurationMs)) && Number(maxSegmentDurationMs) >= 1000
      ? Number(maxSegmentDurationMs)
      : DEFAULT_MAX_SEGMENT_MS;
  const asrTimeoutMs =
    Number.isFinite(Number(recognizeTimeoutMs)) && Number(recognizeTimeoutMs) >= 500
      ? Number(recognizeTimeoutMs)
      : DEFAULT_RECOGNIZE_TIMEOUT_MS;
  const fallbackLimit =
    Number.isFinite(Number(maxFallbackRetries)) && Number(maxFallbackRetries) >= 0
      ? Number(maxFallbackRetries)
      : DEFAULT_MAX_FALLBACK_RETRIES;

  let state = CALL_STATES.IDLE;
  let vad = vadDetector || null;
  let ownsVad = !vadDetector;
  let playbackActive = false;
  let sessionToken = 0;
  let segmentToken = 0;
  let segmentStartedAtMs = 0;
  let maxSegmentTimer = null;
  let recognizeTimer = null;
  let fallbackAttempts = 0;

  function emitError(payload) {
    try {
      onError(payload);
    } catch {}
  }

  function setState(nextState, reason = '', extra = {}) {
    if (state === nextState) return;
    const prevState = state;
    state = nextState;
    try {
      onStateChange({
        state,
        prevState,
        reason,
        playbackActive,
        ...extra
      });
    } catch {}
  }

  function clearMaxSegmentTimer() {
    if (maxSegmentTimer !== null) {
      clearTimeout(maxSegmentTimer);
      maxSegmentTimer = null;
    }
  }

  function clearRecognizeTimer() {
    if (recognizeTimer !== null) {
      clearTimeout(recognizeTimer);
      recognizeTimer = null;
    }
  }

  function clearAllTimers() {
    clearMaxSegmentTimer();
    clearRecognizeTimer();
  }

  function ensureVadInstance() {
    if (vad) return vad;
    ownsVad = true;
    vad = createVad({
      minSpeechMs: 220,
      silenceHoldMs: 850,
      ...vadOptions,
      onSpeechStart: (info) => handleSpeechStart(info),
      onSpeechEnd: (info) => handleSpeechEnd(info)
    });
    return vad;
  }

  function syncVadPlayback(active) {
    playbackActive = Boolean(active);
    if (vad && typeof vad.setPlaybackActive === 'function') {
      try {
        vad.setPlaybackActive(playbackActive);
      } catch {}
    }
  }

  function runWithTimeout(promiseFactory, timeoutMs) {
    clearRecognizeTimer();
    return new Promise((resolve, reject) => {
      let settled = false;
      recognizeTimer = setTimeout(() => {
        if (settled) return;
        settled = true;
        recognizeTimer = null;
        reject(new Error('asr_timeout'));
      }, timeoutMs);

      Promise.resolve()
        .then(() => promiseFactory())
        .then(
          (val) => {
            if (settled) return;
            settled = true;
            clearRecognizeTimer();
            resolve(val);
          },
          (err) => {
            if (settled) return;
            settled = true;
            clearRecognizeTimer();
            reject(err);
          }
        );
    });
  }

  async function deliverTranscript(text, emotionHint, mySessionToken, mySegmentToken) {
    const cleaned = typeof text === 'string' ? text.trim() : '';
    if (!cleaned) {
      if (mySessionToken === sessionToken && mySegmentToken === segmentToken && state !== CALL_STATES.IDLE) {
        setState(CALL_STATES.LISTENING, 'empty_transcript');
      }
      return;
    }

    fallbackAttempts = 0;
    setState(CALL_STATES.RESPONDING, 'transcript_ready');

    try {
      const res = await Promise.resolve(
        onTranscriptReady({
          text: cleaned,
          emotionHint: typeof emotionHint === 'string' ? emotionHint : ''
        })
      );
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      if (res && res.ok === false && state === CALL_STATES.RESPONDING && !playbackActive) {
        setState(CALL_STATES.LISTENING, 'transcript_dispatch_failed');
      }
    } catch (err) {
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      emitError({
        code: 'transcript_dispatch_error',
        message: err?.message || '自动发送语音转写失败'
      });
      if (state === CALL_STATES.RESPONDING && !playbackActive) {
        setState(CALL_STATES.LISTENING, 'transcript_dispatch_error');
      }
    }
  }

  async function handleFallbackToBrowserAsr(asrResult, mySessionToken, mySegmentToken) {
    const message =
      asrResult?.message || '本地 SenseVoice 识别暂不可用，已切换浏览器语音识别兜底。';

    if (typeof fallbackBrowserRecognition !== 'function' || fallbackAttempts >= fallbackLimit) {
      emitError({
        code: fallbackAttempts >= fallbackLimit ? 'asr_fallback_exhausted' : 'asr_fallback_unavailable',
        fallbackToBrowserAsr: true,
        message:
          fallbackAttempts >= fallbackLimit
            ? '语音识别连续回退失败，已暂停自动重试，请检查语音服务或改为打字输入。'
            : message
      });
      if (mySessionToken === sessionToken && mySegmentToken === segmentToken && state !== CALL_STATES.IDLE) {
        setState(CALL_STATES.LISTENING, 'asr_fallback_done');
      }
      return;
    }

    fallbackAttempts += 1;
    try {
      const fbRes = await Promise.resolve(
        fallbackBrowserRecognition({
          reason: 'backend_asr_fallback',
          message
        })
      );
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      const fbText = typeof fbRes?.text === 'string' ? fbRes.text.trim() : '';
      if (fbText) {
        await deliverTranscript(fbText, fbRes?.emotionHint || '', mySessionToken, mySegmentToken);
        return;
      }
      emitError({
        code: 'asr_fallback_browser',
        fallbackToBrowserAsr: true,
        message: fbRes?.message || message
      });
      if (state !== CALL_STATES.IDLE) {
        setState(CALL_STATES.LISTENING, 'asr_fallback_browser');
      }
    } catch (err) {
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      emitError({
        code: 'asr_fallback_error',
        fallbackToBrowserAsr: true,
        message: err?.message || message
      });
      if (state !== CALL_STATES.IDLE) {
        setState(CALL_STATES.LISTENING, 'asr_fallback_error');
      }
    }
  }

  function handleSpeechStart(info = {}) {
    if (state === CALL_STATES.IDLE || state === CALL_STATES.RECORDING) {
      return;
    }

    const wasResponding = state === CALL_STATES.RESPONDING;
    if (wasResponding) {
      try {
        onInterruptPlayback('handsfree_vad_interrupt');
      } catch {}
      syncVadPlayback(false);
    }

    clearAllTimers();
    segmentToken += 1;
    const mySessionToken = sessionToken;
    const mySegmentToken = segmentToken;
    segmentStartedAtMs = Number.isFinite(info?.ts) ? info.ts : Date.now();

    setState(
      CALL_STATES.RECORDING,
      wasResponding ? 'handsfree_vad_interrupt' : 'speech_start',
      { rms: info?.rms ?? 0 }
    );

    maxSegmentTimer = setTimeout(() => {
      maxSegmentTimer = null;
      if (
        mySessionToken === sessionToken &&
        mySegmentToken === segmentToken &&
        state === CALL_STATES.RECORDING
      ) {
        handleSpeechEnd({
          ts: Date.now(),
          reason: 'max_segment_duration'
        });
      }
    }, maxSegMs);

    try {
      const startRes = onStartSegmentRecord({
        ts: segmentStartedAtMs,
        rms: info?.rms ?? 0,
        interruptedPlayback: wasResponding
      });

      if (startRes && typeof startRes.then === 'function') {
        startRes
          .then((resolved) => {
            if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
              return;
            }
            if (resolved && resolved.ok === false) {
              clearMaxSegmentTimer();
              emitError({
                code: resolved.reason || 'segment_record_start_failed',
                message: resolved.message || '分段录音启动失败'
              });
              setState(CALL_STATES.LISTENING, 'segment_record_start_failed');
            }
          })
          .catch((err) => {
            if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
              return;
            }
            clearMaxSegmentTimer();
            emitError({
              code: 'segment_record_start_failed',
              message: err?.message || '分段录音启动异常'
            });
            setState(CALL_STATES.LISTENING, 'segment_record_start_failed');
          });
      } else if (startRes && startRes.ok === false) {
        clearMaxSegmentTimer();
        emitError({
          code: startRes.reason || 'segment_record_start_failed',
          message: startRes.message || '分段录音启动失败'
        });
        setState(CALL_STATES.LISTENING, 'segment_record_start_failed');
      }
    } catch (err) {
      clearMaxSegmentTimer();
      emitError({
        code: 'segment_record_start_failed',
        message: err?.message || '分段录音启动异常'
      });
      if (mySessionToken === sessionToken && state !== CALL_STATES.IDLE) {
        setState(CALL_STATES.LISTENING, 'segment_record_start_failed');
      }
    }
  }

  async function handleSpeechEnd(info = {}) {
    if (state !== CALL_STATES.RECORDING) {
      return;
    }

    clearMaxSegmentTimer();
    const mySessionToken = sessionToken;
    const mySegmentToken = segmentToken;

    let recResult = null;
    try {
      recResult = await Promise.resolve(
        onStopSegmentRecord({
          ts: Number.isFinite(info?.ts) ? info.ts : Date.now(),
          reason: info?.reason || 'speech_end'
        })
      );
    } catch (err) {
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      emitError({
        code: 'segment_record_stop_failed',
        message: err?.message || '结束分段录音失败'
      });
      setState(CALL_STATES.LISTENING, 'segment_record_stop_failed');
      return;
    }

    if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
      return;
    }

    if (recResult?.cancelled) {
      setState(CALL_STATES.LISTENING, 'segment_cancelled');
      return;
    }

    const durationMs =
      Number.isFinite(Number(recResult?.durationMs)) && Number(recResult.durationMs) >= 0
        ? Number(recResult.durationMs)
        : Number.isFinite(Number(info?.durationMs)) && Number(info.durationMs) >= 0
          ? Number(info.durationMs)
          : Math.max(0, (Number.isFinite(info?.ts) ? info.ts : Date.now()) - segmentStartedAtMs);

    if (durationMs < minSegMs) {
      // Silently discard ultra-short accidental noise spikes (< 350ms by default).
      setState(CALL_STATES.LISTENING, 'short_noise_discarded', { durationMs });
      return;
    }

    if (!recResult || recResult.ok === false || !recResult.audioBase64) {
      if (recResult?.fallbackToBrowserAsr) {
        await handleFallbackToBrowserAsr(recResult, mySessionToken, mySegmentToken);
        return;
      }
      if (recResult?.message) {
        emitError({
          code: recResult.reason || 'empty_segment_audio',
          message: recResult.message
        });
      }
      setState(CALL_STATES.LISTENING, 'empty_segment_audio');
      return;
    }

    setState(CALL_STATES.RECOGNIZING, 'speech_end', { durationMs });

    let asrResult = null;
    try {
      asrResult = await runWithTimeout(
        () =>
          onRecognizeAudio({
            audioBase64: recResult.audioBase64,
            mimeType: recResult.mimeType || 'audio/webm',
            durationMs
          }),
        asrTimeoutMs
      );
    } catch (err) {
      if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
        return;
      }
      emitError({
        code: err?.message === 'asr_timeout' ? 'asr_timeout' : 'asr_request_failed',
        message:
          err?.message === 'asr_timeout'
            ? '语音识别超时，已回到倾听状态'
            : err?.message || '语音识别请求失败'
      });
      setState(CALL_STATES.LISTENING, 'asr_error');
      return;
    }

    if (mySessionToken !== sessionToken || mySegmentToken !== segmentToken || state === CALL_STATES.IDLE) {
      return;
    }

    if (asrResult?.fallbackToBrowserAsr) {
      await handleFallbackToBrowserAsr(asrResult, mySessionToken, mySegmentToken);
      return;
    }

    if (asrResult && asrResult.ok === false) {
      emitError({
        code: asrResult.reason || 'asr_failed',
        message: asrResult.message || '语音识别失败'
      });
      setState(CALL_STATES.LISTENING, 'asr_failed');
      return;
    }

    const text = typeof asrResult?.text === 'string' ? asrResult.text.trim() : '';
    const emotionHint = typeof asrResult?.emotionHint === 'string' ? asrResult.emotionHint : '';
    await deliverTranscript(text, emotionHint, mySessionToken, mySegmentToken);
  }

  async function start() {
    if (state !== CALL_STATES.IDLE) {
      return { ok: true, state };
    }

    sessionToken += 1;
    const mySessionToken = sessionToken;
    segmentToken += 1;
    fallbackAttempts = 0;
    clearAllTimers();

    const activeVad = ensureVadInstance();
    syncVadPlayback(false);

    if (activeVad && typeof activeVad.start === 'function') {
      let vadRes = null;
      try {
        vadRes = await Promise.resolve(activeVad.start());
      } catch (err) {
        if (mySessionToken !== sessionToken) {
          return { ok: false, state: CALL_STATES.IDLE, reason: 'stopped' };
        }
        const message = err?.message || '无法启动免提通话麦克风监听';
        emitError({ code: 'vad_start_failed', message });
        return { ok: false, state: CALL_STATES.IDLE, error: message };
      }

      if (mySessionToken !== sessionToken) {
        try {
          activeVad.stop?.();
        } catch {}
        return { ok: false, state: CALL_STATES.IDLE, reason: 'stopped' };
      }

      if (vadRes && vadRes.ok === false) {
        const message = vadRes.error || vadRes.message || '无法启动免提通话麦克风监听';
        emitError({ code: 'vad_start_failed', message });
        return { ok: false, state: CALL_STATES.IDLE, error: message };
      }
    }

    setState(CALL_STATES.LISTENING, 'call_started');
    return { ok: true, state };
  }

  function stop() {
    const wasRecording = state === CALL_STATES.RECORDING;
    sessionToken += 1;
    segmentToken += 1;
    fallbackAttempts = 0;
    clearAllTimers();
    syncVadPlayback(false);

    if (vad && typeof vad.stop === 'function') {
      try {
        vad.stop();
      } catch {}
    }

    if (wasRecording) {
      if (typeof onCancelSegmentRecord === 'function') {
        try {
          onCancelSegmentRecord();
        } catch {}
      } else if (typeof onStopSegmentRecord === 'function') {
        try {
          const maybePromise = onStopSegmentRecord({ cancelled: true, reason: 'call_stopped' });
          if (maybePromise && typeof maybePromise.catch === 'function') {
            maybePromise.catch(() => {});
          }
        } catch {}
      }
    }

    setState(CALL_STATES.IDLE, 'call_stopped');
    return { ok: true, state };
  }

  function notifyPlaybackStart() {
    syncVadPlayback(true);
    if (state !== CALL_STATES.IDLE && state !== CALL_STATES.RECORDING) {
      setState(CALL_STATES.RESPONDING, 'playback_start');
    }
  }

  function notifyPlaybackEnd() {
    syncVadPlayback(false);
    if (state === CALL_STATES.RESPONDING) {
      setState(CALL_STATES.LISTENING, 'playback_end');
    }
  }

  function processAudioFrame(rms, nowMs = Date.now()) {
    if (state === CALL_STATES.IDLE || !vad || typeof vad.processFrame !== 'function') {
      return null;
    }
    return vad.processFrame(rms, nowMs);
  }

  function getState() {
    return state;
  }

  function isActive() {
    return state !== CALL_STATES.IDLE;
  }

  function getSnapshot() {
    return {
      state,
      active: state !== CALL_STATES.IDLE,
      playbackActive,
      fallbackAttempts,
      minSegmentDurationMs: minSegMs,
      vad: vad && typeof vad.getState === 'function' ? vad.getState() : null
    };
  }

  function dispose() {
    stop();
    if (ownsVad && vad && typeof vad.dispose === 'function') {
      try {
        vad.dispose();
      } catch {}
    }
  }

  return {
    start,
    stop,
    notifyPlaybackStart,
    notifyPlaybackEnd,
    handleSpeechStart,
    handleSpeechEnd,
    processAudioFrame,
    getState,
    isActive,
    getSnapshot,
    dispose
  };
}
