// Pure native Web Audio microphone energy-threshold + sustained-duration VAD detector.
// - Default OFF; NEVER requests microphone permission automatically.
// - Only calls getUserMedia when the user explicitly clicks "语音打断监听" -> start().
// - Requires sustained voice energy above threshold for >= minSpeechMs to prevent false triggers
//   from keyboard clicks, desk bumps, or brief noise spikes.
// - Pure-logic state machine exported for deterministic Node 22 headless testing.

import { computeRmsFromSamples } from '../stage/lipSync.js';

export function createVadStateMachine({
  energyThreshold = 0.045,
  minSpeechMs = 220,
  silenceHoldMs = 850,
  cooldownMs = 650,
  playbackThresholdMultiplier = 1.85,
  playbackMinSpeechMultiplier = 1.5,
  playbackMinSpeechMs = null,
  onSpeechStart = () => {},
  onSpeechEnd = () => {}
} = {}) {
  let threshold = Number(energyThreshold) > 0 ? Number(energyThreshold) : 0.045;
  const baseMinSpeechMs = Number(minSpeechMs) > 0 ? Number(minSpeechMs) : 220;
  const baseSilenceHoldMs = Number(silenceHoldMs) > 0 ? Number(silenceHoldMs) : 850;
  const baseCooldownMs = Number(cooldownMs) >= 0 ? Number(cooldownMs) : 650;
  const thresholdMult =
    Number(playbackThresholdMultiplier) >= 1 ? Number(playbackThresholdMultiplier) : 1.85;
  const minSpeechMult =
    Number(playbackMinSpeechMultiplier) >= 1 ? Number(playbackMinSpeechMultiplier) : 1.5;
  const explicitPlaybackMinSpeechMs =
    Number(playbackMinSpeechMs) > 0 ? Number(playbackMinSpeechMs) : null;

  let playbackActive = false;
  let aboveSinceMs = null;
  let belowSinceMs = null;
  let speechStartedAtMs = null;
  let speaking = false;
  let lastTriggerMs = -Infinity;

  function getEffectiveThreshold() {
    return playbackActive ? Math.min(0.95, threshold * thresholdMult) : threshold;
  }

  function getEffectiveMinSpeechMs() {
    if (!playbackActive) return baseMinSpeechMs;
    return explicitPlaybackMinSpeechMs !== null
      ? explicitPlaybackMinSpeechMs
      : Math.round(baseMinSpeechMs * minSpeechMult);
  }

  function processFrame(rms, nowMs = Date.now()) {
    const level = Number.isFinite(rms) && rms > 0 ? rms : 0;
    const effectiveThreshold = getEffectiveThreshold();
    const effectiveMinSpeechMs = getEffectiveMinSpeechMs();
    const activeThreshold = speaking ? threshold : effectiveThreshold;

    if (level >= activeThreshold) {
      belowSinceMs = null;
      if (aboveSinceMs === null) {
        aboveSinceMs = nowMs;
      }

      const sustainedMs = nowMs - aboveSinceMs;
      if (!speaking && sustainedMs >= effectiveMinSpeechMs && nowMs - lastTriggerMs >= baseCooldownMs) {
        speaking = true;
        speechStartedAtMs = aboveSinceMs;
        lastTriggerMs = nowMs;
        try {
          onSpeechStart({
            rms: level,
            durationMs: sustainedMs,
            ts: nowMs,
            playbackActive,
            effectiveThreshold,
            effectiveMinSpeechMs
          });
        } catch {}
        return {
          triggered: 'speech_start',
          speaking: true,
          rms: level,
          sustainedMs,
          playbackActive,
          effectiveThreshold,
          effectiveMinSpeechMs
        };
      }
      return {
        triggered: null,
        speaking,
        rms: level,
        sustainedMs,
        playbackActive,
        effectiveThreshold,
        effectiveMinSpeechMs
      };
    }

    // Below threshold
    aboveSinceMs = null;
    if (speaking) {
      if (belowSinceMs === null) {
        belowSinceMs = nowMs;
      }
      const silenceMs = nowMs - belowSinceMs;
      if (silenceMs >= baseSilenceHoldMs) {
        const speechDurationMs =
          speechStartedAtMs !== null ? Math.max(0, belowSinceMs - speechStartedAtMs) : 0;
        speaking = false;
        belowSinceMs = null;
        speechStartedAtMs = null;
        try {
          onSpeechEnd({
            ts: nowMs,
            durationMs: speechDurationMs,
            silenceMs,
            playbackActive
          });
        } catch {}
        return {
          triggered: 'speech_end',
          speaking: false,
          rms: level,
          sustainedMs: 0,
          durationMs: speechDurationMs,
          silenceMs,
          playbackActive,
          effectiveThreshold,
          effectiveMinSpeechMs
        };
      }
    }

    return {
      triggered: null,
      speaking,
      rms: level,
      sustainedMs: 0,
      playbackActive,
      effectiveThreshold,
      effectiveMinSpeechMs
    };
  }

  function reset() {
    aboveSinceMs = null;
    belowSinceMs = null;
    speechStartedAtMs = null;
    speaking = false;
  }

  function setThreshold(val) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0.005 && num < 0.9) {
      threshold = num;
    }
    return threshold;
  }

  function setPlaybackActive(isPlaying) {
    const next = Boolean(isPlaying);
    if (next !== playbackActive) {
      playbackActive = next;
      if (next && !speaking) {
        aboveSinceMs = null;
      }
    }
    return playbackActive;
  }

  function getSnapshot() {
    return {
      threshold,
      effectiveThreshold: getEffectiveThreshold(),
      speaking,
      playbackActive,
      minSpeechMs: baseMinSpeechMs,
      effectiveMinSpeechMs: getEffectiveMinSpeechMs(),
      silenceHoldMs: baseSilenceHoldMs,
      cooldownMs: baseCooldownMs,
      playbackThresholdMultiplier: thresholdMult
    };
  }

  return {
    processFrame,
    reset,
    setThreshold,
    setPlaybackActive,
    getSnapshot
  };
}

export function createVadDetector({
  energyThreshold = 0.045,
  minSpeechMs = 220,
  silenceHoldMs = 850,
  cooldownMs = 650,
  playbackThresholdMultiplier = 1.85,
  playbackMinSpeechMultiplier = 1.5,
  playbackMinSpeechMs = null,
  onSpeechStart = () => {},
  onSpeechEnd = () => {},
  onStateChange = () => {},
  onLevel = () => {},
  mediaDevices = null,
  audioContextFactory = null
} = {}) {
  const fsm = createVadStateMachine({
    energyThreshold,
    minSpeechMs,
    silenceHoldMs,
    cooldownMs,
    playbackThresholdMultiplier,
    playbackMinSpeechMultiplier,
    playbackMinSpeechMs,
    onSpeechStart,
    onSpeechEnd
  });

  let listening = false;
  let stream = null;
  let audioCtx = null;
  let sourceNode = null;
  let analyser = null;
  let buf = null;
  let rafId = null;

  function emitState(nextListening, detail = '') {
    listening = Boolean(nextListening);
    try {
      onStateChange({ listening, detail });
    } catch {}
  }

  function sampleLoop() {
    if (!listening || !analyser || !buf) {
      rafId = null;
      return;
    }

    let rms = 0;
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      analyser.getFloatTimeDomainData(buf);
      rms = computeRmsFromSamples(buf);
    } else if (typeof analyser.getByteTimeDomainData === 'function') {
      const byteBuf = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(byteBuf);
      for (let i = 0; i < byteBuf.length; i += 1) {
        buf[i] = (byteBuf[i] - 128) / 128;
      }
      rms = computeRmsFromSamples(buf);
    }

    try {
      onLevel(rms);
    } catch {}

    fsm.processFrame(rms, Date.now());

    if (listening && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(sampleLoop);
    } else {
      rafId = null;
    }
  }

  async function start() {
    if (listening) {
      return { ok: true, listening: true };
    }

    const devices =
      mediaDevices ||
      (typeof navigator !== 'undefined' ? navigator.mediaDevices : null);

    if (!devices || typeof devices.getUserMedia !== 'function') {
      return {
        ok: false,
        listening: false,
        error: '当前浏览器不支持麦克风监听（需要 HTTPS 或 localhost 环境）。'
      };
    }

    const AudioCtxCtor =
      typeof globalThis !== 'undefined'
        ? (globalThis.AudioContext || globalThis.webkitAudioContext)
        : null;

    if (!audioContextFactory && !AudioCtxCtor) {
      return {
        ok: false,
        listening: false,
        error: '当前浏览器不支持 Web Audio 语音打断检测。'
      };
    }

    try {
      stream = await devices.getUserMedia({
        audio: {
          echoCancellation: true,
          noiseSuppression: true,
          autoGainControl: true
        },
        video: false
      });
    } catch (err) {
      const denied = err?.name === 'NotAllowedError' || err?.name === 'PermissionDeniedError';
      return {
        ok: false,
        listening: false,
        error: denied
          ? '未获得麦克风权限，已保持语音打断关闭。'
          : (err?.message || '无法打开麦克风设备。')
      };
    }

    try {
      audioCtx = typeof audioContextFactory === 'function' ? audioContextFactory() : new AudioCtxCtor();
      if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
        await audioCtx.resume();
      }
      sourceNode = audioCtx.createMediaStreamSource(stream);
      analyser = audioCtx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.25;
      sourceNode.connect(analyser);
      buf = new Float32Array(analyser.fftSize);
      fsm.reset();
      emitState(true, 'listening');

      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(sampleLoop);
      }
      return { ok: true, listening: true };
    } catch (err) {
      stop();
      return {
        ok: false,
        listening: false,
        error: err?.message || '初始化麦克风音频分析失败。'
      };
    }
  }

  function stop() {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;

    if (sourceNode) {
      try {
        sourceNode.disconnect();
      } catch {}
      sourceNode = null;
    }

    if (analyser) {
      try {
        analyser.disconnect();
      } catch {}
      analyser = null;
    }

    if (stream) {
      try {
        for (const track of stream.getTracks()) {
          track.stop();
        }
      } catch {}
      stream = null;
    }

    if (audioCtx && typeof audioCtx.close === 'function') {
      try {
        audioCtx.close();
      } catch {}
    }
    audioCtx = null;
    buf = null;
    fsm.reset();
    if (listening) {
      emitState(false, 'stopped');
    }
  }

  function isListening() {
    return listening;
  }

  function setThreshold(val) {
    return fsm.setThreshold(val);
  }

  function setPlaybackActive(isPlaying) {
    return fsm.setPlaybackActive(isPlaying);
  }

  function processFrame(rms, nowMs) {
    return fsm.processFrame(rms, nowMs);
  }

  function getState() {
    return {
      listening,
      ...fsm.getSnapshot()
    };
  }

  function dispose() {
    stop();
  }

  return {
    start,
    stop,
    isListening,
    setThreshold,
    setPlaybackActive,
    processFrame,
    getState,
    dispose
  };
}
