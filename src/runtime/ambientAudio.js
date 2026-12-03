// Lightweight opt-in Web Audio engine for Xiaotao (H3).
// - Default muted; NEVER autoplays before explicit user click.
// - Synthesizes gentle window-rain ambience + subtle short UI sound cues (pose switch, paper rustle, memory chime).
// - Pure ES Module; gracefully no-ops in Node 22 or browsers without Web Audio API.

function getAudioContextCtor() {
  if (typeof globalThis === 'undefined') return null;
  return globalThis.AudioContext || globalThis.webkitAudioContext || null;
}

function createPinkNoiseBuffer(ctx, durationSec = 4) {
  const sampleRate = ctx.sampleRate || 44100;
  const length = Math.max(1, Math.floor(sampleRate * durationSec));
  const buffer = ctx.createBuffer(1, length, sampleRate);
  const data = buffer.getChannelData(0);

  // Paul Kellet's refined pink noise filter for warm, non-harsh rain texture
  let b0 = 0;
  let b1 = 0;
  let b2 = 0;
  let b3 = 0;
  let b4 = 0;
  let b5 = 0;
  let b6 = 0;

  for (let i = 0; i < length; i += 1) {
    const white = Math.random() * 2 - 1;
    b0 = 0.99886 * b0 + white * 0.0555179;
    b1 = 0.99332 * b1 + white * 0.0750759;
    b2 = 0.96900 * b2 + white * 0.1538520;
    b3 = 0.86650 * b3 + white * 0.3104856;
    b4 = 0.55000 * b4 + white * 0.5329522;
    b5 = -0.7616 * b5 - white * 0.0168980;
    const pink = (b0 + b1 + b2 + b3 + b4 + b5 + b6 + white * 0.5362) * 0.045;
    b6 = white * 0.115926;
    data[i] = Math.max(-1, Math.min(1, pink));
  }

  return buffer;
}

export function createAmbientAudio() {
  const BASE_RAIN_GAIN = 0.16;
  let ctx = null;
  let enabled = false;
  let volumeScale = 1;
  let rainSource = null;
  let rainGain = null;
  let rainFilterLow = null;
  let rainFilterHigh = null;
  let dropletTimer = null;
  let pausedByVisibility = false;

  function clampVolume(level) {
    const num = Number(level);
    if (!Number.isFinite(num)) return 1;
    return Math.max(0, Math.min(1, num));
  }

  function ensureContext() {
    if (ctx) return ctx;
    const Ctor = getAudioContextCtor();
    if (!Ctor) return null;
    try {
      ctx = new Ctor();
      return ctx;
    } catch {
      return null;
    }
  }

  function scheduleRainDroplet() {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    const nextDelay = 650 + Math.floor(Math.random() * 1900);
    dropletTimer = setTimeout(() => {
      dropletTimer = null;
      if (!enabled || !ctx || ctx.state !== 'running') return;
      if (volumeScale <= 0.02) {
        scheduleRainDroplet();
        return;
      }
      try {
        const now = ctx.currentTime;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const baseFreq = 900 + Math.random() * 680;
        osc.type = 'sine';
        osc.frequency.setValueAtTime(baseFreq, now);
        osc.frequency.exponentialRampToValueAtTime(baseFreq * 0.62, now + 0.055);

        const peak = Math.max(0.0002, (0.012 + Math.random() * 0.01) * volumeScale);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(peak, now + 0.008);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.065);

        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.075);
      } catch {
        // Ignore transient Web Audio scheduling errors
      }
      scheduleRainDroplet();
    }, nextDelay);
  }

  function stopRainNodes({ immediate = false } = {}) {
    if (dropletTimer) {
      clearTimeout(dropletTimer);
      dropletTimer = null;
    }

    const src = rainSource;
    const gain = rainGain;
    rainSource = null;
    rainGain = null;
    rainFilterLow = null;
    rainFilterHigh = null;

    if (!src || !gain || !ctx) return;

    try {
      const now = ctx.currentTime;
      if (immediate) {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(0.0001, now);
        src.stop(now + 0.01);
      } else {
        gain.gain.cancelScheduledValues(now);
        gain.gain.setValueAtTime(Math.max(0.0001, gain.gain.value || BASE_RAIN_GAIN * volumeScale), now);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.35);
        src.stop(now + 0.38);
      }
    } catch {
      try {
        src.stop();
      } catch {}
    }
  }

  function startRainNodes() {
    if (!ctx) return false;
    stopRainNodes({ immediate: true });

    try {
      const buffer = createPinkNoiseBuffer(ctx, 4.5);
      const src = ctx.createBufferSource();
      src.buffer = buffer;
      src.loop = true;

      // Soft indoor-window rain EQ: remove sub-rumble & sharp hiss
      const highPass = ctx.createBiquadFilter();
      highPass.type = 'highpass';
      highPass.frequency.value = 180;

      const lowPass = ctx.createBiquadFilter();
      lowPass.type = 'lowpass';
      lowPass.frequency.value = 1150;
      lowPass.Q.value = 0.7;

      const gain = ctx.createGain();
      const now = ctx.currentTime;
      const targetGain = Math.max(0.0001, BASE_RAIN_GAIN * volumeScale);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(targetGain, now + 0.5);

      src.connect(highPass);
      highPass.connect(lowPass);
      lowPass.connect(gain);
      gain.connect(ctx.destination);

      src.start(now);
      rainSource = src;
      rainFilterHigh = highPass;
      rainFilterLow = lowPass;
      rainGain = gain;

      scheduleRainDroplet();
      return true;
    } catch {
      stopRainNodes({ immediate: true });
      return false;
    }
  }

  function setVolume(level, { rampSec = 0.25 } = {}) {
    volumeScale = clampVolume(level);
    if (rainGain && ctx && ctx.state === 'running') {
      try {
        const now = ctx.currentTime;
        const safeRamp = Math.max(0.02, Math.min(10, Number(rampSec) || 0.25));
        const targetGain = Math.max(0.0001, BASE_RAIN_GAIN * volumeScale);
        rainGain.gain.cancelScheduledValues(now);
        rainGain.gain.setValueAtTime(Math.max(0.0001, rainGain.gain.value || targetGain), now);
        rainGain.gain.linearRampToValueAtTime(targetGain, now + safeRamp);
      } catch {
        // Ignore transient audio param errors
      }
    }
    return volumeScale;
  }

  async function setEnabled(nextEnabled) {
    const target = Boolean(nextEnabled);
    if (!target) {
      enabled = false;
      pausedByVisibility = false;
      stopRainNodes({ immediate: false });
      return { enabled: false, supported: Boolean(getAudioContextCtor()) };
    }

    const audioCtx = ensureContext();
    if (!audioCtx) {
      enabled = false;
      return { enabled: false, supported: false };
    }

    try {
      if (audioCtx.state === 'suspended') {
        await audioCtx.resume();
      }
    } catch {
      enabled = false;
      return { enabled: false, supported: true };
    }

    enabled = true;
    pausedByVisibility = false;
    startRainNodes();
    return { enabled: true, supported: true };
  }

  function playCue(kind = 'pose') {
    if (!enabled || !ctx || ctx.state !== 'running') return;
    try {
      const now = ctx.currentTime;
      if (kind === 'paper') {
        // Gentle short paper rustle (~110ms filtered noise burst)
        const buffer = createPinkNoiseBuffer(ctx, 0.14);
        const src = ctx.createBufferSource();
        src.buffer = buffer;
        const bp = ctx.createBiquadFilter();
        bp.type = 'bandpass';
        bp.frequency.value = 1400;
        bp.Q.value = 1.2;
        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.linearRampToValueAtTime(0.06, now + 0.025);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.12);
        src.connect(bp);
        bp.connect(gain);
        gain.connect(ctx.destination);
        src.start(now);
        src.stop(now + 0.13);
        return;
      }

      if (kind === 'memory') {
        // Warm soft two-note wooden chime (~160ms)
        const freqs = [523.25, 659.25];
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          const t = now + idx * 0.055;
          osc.type = 'triangle';
          osc.frequency.setValueAtTime(f, t);
          gain.gain.setValueAtTime(0.0001, t);
          gain.gain.linearRampToValueAtTime(0.032, t + 0.015);
          gain.gain.exponentialRampToValueAtTime(0.0001, t + 0.13);
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(t);
          osc.stop(t + 0.14);
        });
        return;
      }

      // Default 'pose': subtle soft warm tap (~85ms)
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(340, now);
      osc.frequency.exponentialRampToValueAtTime(420, now + 0.07);
      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.linearRampToValueAtTime(0.024, now + 0.012);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + 0.085);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now);
      osc.stop(now + 0.095);
    } catch {
      // Never allow UI audio cues to throw
    }
  }

  function handleVisibilityChange() {
    if (typeof document === 'undefined' || !ctx) return;
    if (document.hidden && enabled) {
      pausedByVisibility = true;
      ctx.suspend().catch(() => {});
    } else if (!document.hidden && enabled && pausedByVisibility) {
      pausedByVisibility = false;
      ctx.resume().catch(() => {});
    }
  }

  if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  function dispose() {
    enabled = false;
    pausedByVisibility = false;
    stopRainNodes({ immediate: true });
    if (typeof document !== 'undefined' && typeof document.removeEventListener === 'function') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    if (ctx) {
      ctx.close().catch(() => {});
      ctx = null;
    }
  }

  return {
    isEnabled: () => enabled,
    isSupported: () => Boolean(getAudioContextCtor()),
    getVolume: () => volumeScale,
    setVolume,
    setEnabled,
    playCue,
    dispose
  };
}
