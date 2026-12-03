// Pure native Web Audio microphone energy-threshold + sustained-duration VAD detector.
// - Default OFF; NEVER requests microphone permission automatically.
// - Only calls getUserMedia when the user explicitly clicks "语音打断监听" -> start().
// - Requires sustained voice energy above threshold for >= minSpeechMs to prevent false triggers
//   from keyboard clicks, desk bumps, or brief noise spikes.
// - Pure-logic state machine exported for deterministic Node 22 headless testing.

import { computeRmsFromSamples } from '../stage/lipSync.js';

export function createVadStateMachine({
  energyThreshold = 0.045,
  minSpeechMs = 240,
  silenceHoldMs = 450,
  cooldownMs = 650,
  onSpeechStart = () => {},
  onSpeechEnd = () => {}
} = {}) {
  let threshold = Number(energyThreshold) > 0 ? Number(energyThreshold) : 0.045;
  let aboveSinceMs = null;
  let belowSinceMs = null;
  let speaking = false;
  let lastTriggerMs = -Infinity;

  function processFrame(rms, nowMs = Date.now()) {
    const level = Number.isFinite(rms) && rms > 0 ? rms : 0;

    if (level >= threshold) {
      belowSinceMs = null;
      if (aboveSinceMs === null) {
        aboveSinceMs = nowMs;
      }

      const sustainedMs = nowMs - aboveSinceMs;
      if (!speaking && sustainedMs >= minSpeechMs && nowMs - lastTriggerMs >= cooldownMs) {
        speaking = true;
        lastTriggerMs = nowMs;
        try {
          onSpeechStart({ rms: level, durationMs: sustainedMs, ts: nowMs });
        } catch {}
        return { triggered: 'speech_start', speaking: true, rms: level, sustainedMs };
      }
      return { triggered: null, speaking, rms: level, sustainedMs };
    }

    // Below threshold
    aboveSinceMs = null;
    if (speaking) {
      if (belowSinceMs === null) {
        belowSinceMs = nowMs;
      }
      if (nowMs - belowSinceMs >= silenceHoldMs) {
        speaking = false;
        belowSinceMs = null;
        try {
          onSpeechEnd({ ts: nowMs });
        } catch {}
        return { triggered: 'speech_end', speaking: false, rms: level, sustainedMs: 0 };
      }
    }

    return { triggered: null, speaking, rms: level, sustainedMs: 0 };
  }

  function reset() {
    aboveSinceMs = null;
    belowSinceMs = null;
    speaking = false;
  }

  function setThreshold(val) {
    const num = Number(val);
    if (Number.isFinite(num) && num > 0.005 && num < 0.9) {
      threshold = num;
    }
    return threshold;
  }

  function getSnapshot() {
    return {
      threshold,
      speaking,
      minSpeechMs,
      silenceHoldMs,
      cooldownMs
    };
  }

  return {
    processFrame,
    reset,
    setThreshold,
    getSnapshot
  };
}

export function createVadDetector({
  energyThreshold = 0.045,
  minSpeechMs = 240,
  silenceHoldMs = 450,
  cooldownMs = 650,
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
    getState,
    dispose
  };
}
