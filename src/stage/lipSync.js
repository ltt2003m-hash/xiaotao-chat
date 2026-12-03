// Web Audio AnalyserNode real-time RMS LipSync + queued audio playback controller.
// Strictly cooperates with playbackEngine:
// - enqueueAudio(payload) plays validated audio chunks sequentially without clicks
// - stopAll() synchronously cuts all playing AudioBufferSourceNodes and zeros mouthOpen (<= 250ms redline)
// Pure ES Module with headless Node 22 math compatibility.

import { clamp } from './avatarDriver.js';

export function computeRmsFromSamples(samples) {
  if (!samples || typeof samples.length !== 'number' || samples.length === 0) {
    return 0;
  }
  let sumSq = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const v = samples[i];
    sumSq += v * v;
  }
  return Math.sqrt(sumSq / samples.length);
}

export function computeMouthOpenFromRms(
  rms,
  {
    noiseFloor = 0.015,
    gain = 3.4,
    prevValue = 0,
    attack = 0.5,
    release = 0.24
  } = {}
) {
  const safeRms = Number.isFinite(rms) && rms > 0 ? rms : 0;
  const effective = Math.max(0, safeRms - noiseFloor);
  const target = clamp(effective * gain, 0, 1);
  const prev = clamp(prevValue, 0, 1);
  const alpha = target >= prev ? attack : release;
  const smoothed = prev + (target - prev) * clamp(alpha, 0.05, 1);
  return smoothed < 0.01 ? 0 : clamp(smoothed, 0, 1);
}

export function decodeBase64ToArrayBuffer(base64) {
  if (typeof base64 !== 'string' || !base64.trim()) {
    return new ArrayBuffer(0);
  }
  // Strip optional data URI prefix (e.g. data:audio/mp3;base64,...)
  const commaIdx = base64.indexOf(',');
  const clean = (commaIdx !== -1 ? base64.slice(commaIdx + 1) : base64).replace(/\s+/g, '');

  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }

  if (typeof globalThis.Buffer === 'function') {
    const buf = globalThis.Buffer.from(clean, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }

  throw new Error('Base64 decoding is unavailable in this environment');
}

export function pcm16ToFloat32(arrayBuffer) {
  if (!arrayBuffer || arrayBuffer.byteLength < 2) {
    return new Float32Array(0);
  }
  const sampleCount = Math.floor(arrayBuffer.byteLength / 2);
  const view = new DataView(arrayBuffer);
  const out = new Float32Array(sampleCount);
  for (let i = 0; i < sampleCount; i += 1) {
    const s = view.getInt16(i * 2, true);
    out[i] = s < 0 ? s / 32768 : s / 32767;
  }
  return out;
}

function getDefaultAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

export const ZERO_VISEMES = Object.freeze({
  open: 0,
  aa: 0,
  ih: 0,
  ou: 0,
  ee: 0,
  oh: 0
});

function averageBandEnergy(freqBytes, binHz, minHz, maxHz) {
  if (!freqBytes || !freqBytes.length || !Number.isFinite(binHz) || binHz <= 0) {
    return 0;
  }
  const startBin = Math.max(0, Math.floor(minHz / binHz));
  const endBin = Math.min(freqBytes.length - 1, Math.ceil(maxHz / binHz));
  if (endBin < startBin) return 0;

  let sum = 0;
  let count = 0;
  for (let i = startBin; i <= endBin; i += 1) {
    const val = Number(freqBytes[i]);
    if (Number.isFinite(val) && val > 0) {
      sum += clamp(val / 255, 0, 1);
    }
    count += 1;
  }
  return count > 0 ? sum / count : 0;
}

/**
 * Pure formant-band energy estimator for 5 core Mandarin/VRM vowels (aa/ih/ou/ee/oh).
 * Safe to run in headless Node 22 with any Uint8Array / Array of 0..255 FFT magnitudes.
 */
export function estimateVisemesFromSpectrum(
  freqBytes,
  sampleRate = 48000,
  rmsLevel = 0,
  prevVisemes = null
) {
  const open = clamp(rmsLevel, 0, 1);
  const smoothChannel = (target, prev) => {
    const p = clamp(prev ?? 0, 0, 1);
    const alpha = target >= p ? 0.55 : 0.28;
    const next = p + (target - p) * alpha;
    return next < 0.008 ? 0 : clamp(next, 0, 1);
  };

  if (
    open <= 0.005 ||
    !freqBytes ||
    typeof freqBytes.length !== 'number' ||
    freqBytes.length === 0
  ) {
    if (!prevVisemes) {
      return { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    }
    const nextOpen = smoothChannel(0, prevVisemes.open);
    return {
      open: nextOpen,
      aa: smoothChannel(0, prevVisemes.aa),
      ih: smoothChannel(0, prevVisemes.ih),
      ou: smoothChannel(0, prevVisemes.ou),
      ee: smoothChannel(0, prevVisemes.ee),
      oh: smoothChannel(0, prevVisemes.oh)
    };
  }

  const safeRate = Number.isFinite(sampleRate) && sampleRate >= 8000 ? sampleRate : 48000;
  const nyquist = safeRate * 0.5;
  const binHz = nyquist / freqBytes.length;

  // 5 formant-aligned bands for Mandarin vowels:
  // bLow (150-420Hz): low F1 (/u/ ou, /i/ ih)
  // bMidLow (420-720Hz): mid-low F1 (/o/ oh, /e/ ee)
  // bMid (720-1250Hz): high F1 / low-mid F2 (/a/ aa, /o/ oh)
  // bMidHigh (1250-2100Hz): mid-high F2 (/e/ ee)
  // bHigh (2100-3600Hz): high F2/F3 (/i/ ih)
  const bLow = averageBandEnergy(freqBytes, binHz, 150, 420);
  const bMidLow = averageBandEnergy(freqBytes, binHz, 420, 720);
  const bMid = averageBandEnergy(freqBytes, binHz, 720, 1250);
  const bMidHigh = averageBandEnergy(freqBytes, binHz, 1250, 2100);
  const bHigh = averageBandEnergy(freqBytes, binHz, 2100, 3600);

  const rawOu = Math.max(0, bLow * 1.15 + bMidLow * 0.18 - bHigh * 0.25);
  const rawOh = Math.max(0, bMidLow * 1.12 + bLow * 0.2 + bMid * 0.12 - bHigh * 0.22);
  const rawAa = Math.max(0, bMid * 1.18 + bMidLow * 0.15 + bMidHigh * 0.12);
  const rawEe = Math.max(0, bMidHigh * 1.18 + bMidLow * 0.2);
  const rawIh = Math.max(0, bHigh * 1.22 + bLow * 0.12);

  // Sharpen vowel contrast slightly so dominant formant stands out cleanly
  const pAa = Math.pow(rawAa, 1.35);
  const pIh = Math.pow(rawIh, 1.35);
  const pOu = Math.pow(rawOu, 1.35);
  const pEe = Math.pow(rawEe, 1.35);
  const pOh = Math.pow(rawOh, 1.35);

  const total = pAa + pIh + pOu + pEe + pOh;

  let tAa = 0;
  let tIh = 0;
  let tOu = 0;
  let tEe = 0;
  let tOh = 0;

  if (total > 1e-6) {
    // Normalize relative weights and scale by overall mouth openness
    const boost = Math.min(1.18, 0.92 + open * 0.26);
    tAa = clamp((pAa / total) * open * boost, 0, 1);
    tIh = clamp((pIh / total) * open * boost, 0, 1);
    tOu = clamp((pOu / total) * open * boost, 0, 1);
    tEe = clamp((pEe / total) * open * boost, 0, 1);
    tOh = clamp((pOh / total) * open * boost, 0, 1);
  } else {
    // Fallback when spectrum is flat/silent while RMS is non-zero
    tAa = clamp(open * 0.85, 0, 1);
  }

  if (!prevVisemes) {
    return {
      open,
      aa: tAa,
      ih: tIh,
      ou: tOu,
      ee: tEe,
      oh: tOh
    };
  }

  return {
    open: smoothChannel(open, prevVisemes.open),
    aa: smoothChannel(tAa, prevVisemes.aa),
    ih: smoothChannel(tIh, prevVisemes.ih),
    ou: smoothChannel(tOu, prevVisemes.ou),
    ee: smoothChannel(tEe, prevVisemes.ee),
    oh: smoothChannel(tOh, prevVisemes.oh)
  };
}

export function createLipSyncController({
  onMouthOpen = () => {},
  onLevel = null,
  onViseme = null,
  onSpeakingChange = () => {},
  audioContextFactory = null,
  noiseFloor = 0.015,
  gain = 3.4,
  attack = 0.5,
  release = 0.24
} = {}) {
  let ctx = null;
  let analyser = null;
  let gainNode = null;
  let timeDomainBuf = null;
  let freqDomainBuf = null;
  let rafId = null;

  let playbackGeneration = 0;
  let nextStartTime = 0;
  let currentMouthOpen = 0;
  let currentVisemes = { ...ZERO_VISEMES };
  let speaking = false;
  let disposed = false;

  const activeSources = new Set();
  const pendingDecodeChain = { promise: Promise.resolve() };

  function emitMouth(val) {
    const clamped = clamp(val, 0, 1);
    currentMouthOpen = clamped;
    try {
      onMouthOpen(clamped);
    } catch {
      // Never break audio loop on render listener error.
    }
    if (typeof onLevel === 'function') {
      try {
        onLevel(clamped);
      } catch {
        // Never break audio loop on render listener error.
      }
    }
  }

  function emitVisemes(visemes) {
    const next = visemes && typeof visemes === 'object'
      ? {
          open: clamp(visemes.open ?? 0, 0, 1),
          aa: clamp(visemes.aa ?? 0, 0, 1),
          ih: clamp(visemes.ih ?? 0, 0, 1),
          ou: clamp(visemes.ou ?? 0, 0, 1),
          ee: clamp(visemes.ee ?? 0, 0, 1),
          oh: clamp(visemes.oh ?? 0, 0, 1)
        }
      : { ...ZERO_VISEMES };
    currentVisemes = next;
    if (typeof onViseme === 'function') {
      try {
        onViseme({ ...next });
      } catch {
        // Never break audio loop on render listener error.
      }
    }
  }

  function setSpeaking(next) {
    const flag = Boolean(next);
    if (speaking === flag) return;
    speaking = flag;
    try {
      onSpeakingChange(flag);
    } catch {}
  }

  function ensureAudioGraph() {
    if (disposed) return null;
    if (ctx && analyser && gainNode) return ctx;

    try {
      if (typeof audioContextFactory === 'function') {
        ctx = audioContextFactory();
      } else {
        const Ctor = getDefaultAudioContextCtor();
        if (!Ctor) return null;
        ctx = new Ctor();
      }
      analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      analyser.smoothingTimeConstant = 0.55;
      gainNode = ctx.createGain();
      gainNode.gain.value = 1;
      analyser.connect(gainNode);
      gainNode.connect(ctx.destination);
      timeDomainBuf = new Float32Array(analyser.fftSize);
      const binCount = Number(analyser.frequencyBinCount) || Math.floor(analyser.fftSize / 2);
      freqDomainBuf = new Uint8Array(binCount);
      return ctx;
    } catch {
      ctx = null;
      analyser = null;
      gainNode = null;
      timeDomainBuf = null;
      freqDomainBuf = null;
      return null;
    }
  }

  function stopRafLoop() {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
  }

  function sampleAnalyserRms() {
    if (!analyser || !timeDomainBuf) return 0;
    if (typeof analyser.getFloatTimeDomainData === 'function') {
      analyser.getFloatTimeDomainData(timeDomainBuf);
      return computeRmsFromSamples(timeDomainBuf);
    }
    if (typeof analyser.getByteTimeDomainData === 'function') {
      const byteBuf = new Uint8Array(analyser.fftSize);
      analyser.getByteTimeDomainData(byteBuf);
      for (let i = 0; i < byteBuf.length; i += 1) {
        timeDomainBuf[i] = (byteBuf[i] - 128) / 128;
      }
      return computeRmsFromSamples(timeDomainBuf);
    }
    return 0;
  }

  function sampleAnalyserFrequency() {
    if (!analyser || !freqDomainBuf) return null;
    if (typeof analyser.getByteFrequencyData === 'function') {
      analyser.getByteFrequencyData(freqDomainBuf);
      return freqDomainBuf;
    }
    return null;
  }

  function tickLoop() {
    if (disposed) {
      stopRafLoop();
      return;
    }

    const hasActiveAudio = activeSources.size > 0;
    const rms = hasActiveAudio ? sampleAnalyserRms() : 0;
    const nextMouth = computeMouthOpenFromRms(rms, {
      noiseFloor,
      gain,
      prevValue: currentMouthOpen,
      attack,
      release
    });
    const freqBytes = hasActiveAudio ? sampleAnalyserFrequency() : null;
    const nextVisemes =
      !hasActiveAudio && nextMouth <= 0.01
        ? { ...ZERO_VISEMES }
        : estimateVisemesFromSpectrum(
            freqBytes,
            ctx?.sampleRate || 48000,
            nextMouth,
            currentVisemes
          );

    emitMouth(nextMouth);
    emitVisemes(nextVisemes);

    const hasResidualViseme =
      nextVisemes.open > 0.01 ||
      nextVisemes.aa > 0.01 ||
      nextVisemes.ih > 0.01 ||
      nextVisemes.ou > 0.01 ||
      nextVisemes.ee > 0.01 ||
      nextVisemes.oh > 0.01;

    if (hasActiveAudio || nextMouth > 0.01 || hasResidualViseme) {
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tickLoop);
      } else {
        rafId = null;
      }
    } else {
      rafId = null;
      setSpeaking(false);
    }
  }

  function ensureRafLoop() {
    if (rafId !== null || disposed) return;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tickLoop);
    }
  }

  async function decodePayloadToAudioBuffer(audioCtx, payload) {
    if (!payload || typeof payload !== 'object') return null;

    if (payload.audioBuffer && typeof payload.audioBuffer.duration === 'number') {
      return payload.audioBuffer;
    }

    // Raw PCM16 path
    if (payload.pcm16Base64 || payload.format === 'pcm16' || payload.mimeType === 'audio/pcm') {
      const rawBuf = payload.arrayBuffer || decodeBase64ToArrayBuffer(payload.pcm16Base64 || payload.audioBase64 || payload.audio || '');
      const floats = pcm16ToFloat32(rawBuf);
      if (floats.length === 0) return null;
      const sampleRate = Number(payload.sampleRate) || 24000;
      const channels = Math.max(1, Number(payload.channels) || 1);
      const frameLength = Math.floor(floats.length / channels);
      const buffer = audioCtx.createBuffer(channels, frameLength, sampleRate);
      if (channels === 1) {
        buffer.copyToChannel(floats, 0);
      } else {
        for (let ch = 0; ch < channels; ch += 1) {
          const chData = buffer.getChannelData(ch);
          for (let i = 0; i < frameLength; i += 1) {
            chData[i] = floats[i * channels + ch];
          }
        }
      }
      return buffer;
    }

    // Encoded audio (mp3 / wav / ogg / webm)
    let arrayBuffer = null;
    if (payload.arrayBuffer instanceof ArrayBuffer) {
      arrayBuffer = payload.arrayBuffer.slice(0);
    } else if (typeof payload.audioBase64 === 'string' && payload.audioBase64.trim()) {
      arrayBuffer = decodeBase64ToArrayBuffer(payload.audioBase64);
    } else if (typeof payload.audio === 'string' && payload.audio.trim()) {
      arrayBuffer = decodeBase64ToArrayBuffer(payload.audio);
    } else if (typeof payload.audioUrl === 'string' && payload.audioUrl.trim() && typeof fetch === 'function') {
      const res = await fetch(payload.audioUrl);
      if (!res.ok) return null;
      arrayBuffer = await res.arrayBuffer();
    }

    if (!arrayBuffer || arrayBuffer.byteLength === 0) return null;
    return audioCtx.decodeAudioData(arrayBuffer);
  }

  function scheduleDecodedBuffer(audioCtx, audioBuffer, gen) {
    if (disposed || gen !== playbackGeneration || !audioBuffer || !analyser) {
      return false;
    }

    const source = audioCtx.createBufferSource();
    source.buffer = audioBuffer;
    source.connect(analyser);

    const now = audioCtx.currentTime;
    const startAt = Math.max(now + 0.005, nextStartTime);
    nextStartTime = startAt + audioBuffer.duration;

    activeSources.add(source);
    setSpeaking(true);
    ensureRafLoop();

    source.onended = () => {
      activeSources.delete(source);
      try {
        source.disconnect();
      } catch {}
      if (activeSources.size === 0 && gen === playbackGeneration) {
        nextStartTime = 0;
        if (typeof requestAnimationFrame !== 'function') {
          emitMouth(0);
          emitVisemes(ZERO_VISEMES);
          setSpeaking(false);
        }
      }
    };

    try {
      source.start(startAt);
      return true;
    } catch {
      activeSources.delete(source);
      return false;
    }
  }

  function enqueueAudio(payload) {
    if (disposed || !payload) {
      return Promise.resolve({ played: false, reason: 'empty_or_disposed' });
    }

    const audioCtx = ensureAudioGraph();
    if (!audioCtx) {
      return Promise.resolve({ played: false, reason: 'audio_context_unavailable' });
    }

    const gen = playbackGeneration;

    // Serialize decode & scheduling so chunks stay in strict arrival order.
    const task = pendingDecodeChain.promise
      .catch(() => {})
      .then(async () => {
        if (disposed || gen !== playbackGeneration) {
          return { played: false, reason: 'stopped_before_decode' };
        }
        if (audioCtx.state === 'suspended' && typeof audioCtx.resume === 'function') {
          try {
            await audioCtx.resume();
          } catch {
            // Autoplay blocked; still try decoding gracefully.
          }
        }
        if (disposed || gen !== playbackGeneration) {
          return { played: false, reason: 'stopped_during_resume' };
        }
        const buffer = await decodePayloadToAudioBuffer(audioCtx, payload);
        if (disposed || gen !== playbackGeneration) {
          return { played: false, reason: 'stopped_during_decode' };
        }
        if (!buffer) {
          return { played: false, reason: 'decode_empty' };
        }
        const ok = scheduleDecodedBuffer(audioCtx, buffer, gen);
        return { played: ok, durationSec: buffer.duration };
      })
      .catch(() => ({ played: false, reason: 'decode_error' }));

    pendingDecodeChain.promise = task;
    return task;
  }

  /**
   * Synchronously stop all active and pending audio playback and zero mouth openness / visemes.
   * Guaranteed O(N) synchronous execution (< 2ms) to satisfy <= 250ms stop redline.
   */
  function stopAll() {
    playbackGeneration += 1;
    nextStartTime = 0;
    stopRafLoop();

    for (const source of [...activeSources]) {
      activeSources.delete(source);
      try {
        source.onended = null;
        source.stop(0);
      } catch {}
      try {
        source.disconnect();
      } catch {}
    }

    emitMouth(0);
    emitVisemes(ZERO_VISEMES);
    setSpeaking(false);
    return { stopped: true, generation: playbackGeneration };
  }

  function isSpeaking() {
    return speaking || activeSources.size > 0;
  }

  function getMouthOpen() {
    return currentMouthOpen;
  }

  function getVisemes() {
    return { ...currentVisemes };
  }

  function getActiveCount() {
    return activeSources.size;
  }

  function dispose() {
    stopAll();
    disposed = true;
    if (ctx && typeof ctx.close === 'function') {
      try {
        ctx.close();
      } catch {}
    }
    ctx = null;
    analyser = null;
    gainNode = null;
    timeDomainBuf = null;
    freqDomainBuf = null;
  }

  return {
    enqueueAudio,
    stopAll,
    isSpeaking,
    getMouthOpen,
    getVisemes,
    getActiveCount,
    dispose
  };
}
