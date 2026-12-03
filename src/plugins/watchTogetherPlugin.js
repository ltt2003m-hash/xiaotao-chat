// Built-in Sprint 2 Plugin: 陪我看屏幕共感 (Watch-Together Screen Empathy).
// Features:
// - Pixel-diff throttled frame sampling (skips static screens to save tokens and bandwidth).
// - Strict opt-in privacy protection: volatile in-memory frame only, NEVER persisted to disk/Hermes,
//   and one-click Stop/Pause immediately wipes frame buffers and terminates all MediaStream tracks.
// Pure native ES Module compatible with browsers and Node 22.

import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../core/pluginRegistry.js';

export const WATCH_TOGETHER_PLUGIN_ID = 'builtin_watch_together';

/**
 * Compute the ratio (0..1) of pixels whose RGB channels changed beyond `channelDeltaThreshold`.
 * Accepts Uint8ClampedArray / Uint8Array / Array of RGBA quads.
 * Returns 1 when no previous frame exists or dimensions changed.
 */
export function computePixelDiffRatio(
  prevRgba,
  nextRgba,
  { channelDeltaThreshold = 18 } = {}
) {
  if (!nextRgba || typeof nextRgba.length !== 'number' || nextRgba.length < 4) {
    return 0;
  }
  if (!prevRgba || typeof prevRgba.length !== 'number' || prevRgba.length !== nextRgba.length) {
    return 1;
  }

  const threshold = Math.max(1, Math.min(255, Number(channelDeltaThreshold) || 18));
  const pixelCount = Math.floor(nextRgba.length / 4);
  if (pixelCount <= 0) return 0;

  let changedPixels = 0;
  for (let i = 0; i < pixelCount * 4; i += 4) {
    const dr = Math.abs(nextRgba[i] - prevRgba[i]);
    const dg = Math.abs(nextRgba[i + 1] - prevRgba[i + 1]);
    const db = Math.abs(nextRgba[i + 2] - prevRgba[i + 2]);
    const maxDelta = dr > dg ? (dr > db ? dr : db) : (dg > db ? dg : db);
    if (maxDelta >= threshold) {
      changedPixels += 1;
    }
  }

  return changedPixels / pixelCount;
}

/**
 * Pure state machine & pixel-diff throttle controller for Watch-Together.
 * Fully deterministic and testable in Node 22 without DOM or getDisplayMedia.
 */
export function createWatchTogetherController({
  minIntervalMs = 8000,
  diffThreshold = 0.08,
  channelDeltaThreshold = 18,
  maxFramesPerMinute = 6,
  now = () => Date.now(),
  onFrameAccepted = null,
  onStateChange = null
} = {}) {
  let state = {
    active: false,
    paused: false,
    startedAt: null,
    lastSampledAt: null,
    lastAcceptedAt: null,
    lastDiffRatio: 0,
    framesAccepted: 0,
    framesSkippedStatic: 0,
    framesSkippedThrottled: 0,
    minIntervalMs: Math.max(2000, Math.min(60000, Number(minIntervalMs) || 8000)),
    diffThreshold: Math.max(0.01, Math.min(0.6, Number(diffThreshold) || 0.08)),
    maxFramesPerMinute: Math.max(1, Math.min(30, Number(maxFramesPerMinute) || 6)),
    latestFrame: null, // Volatile in-memory only; wiped immediately on stop/pause
    hasUnconsolidatedSession: false,
    sessionDurationSec: 0
  };

  let prevRgba = null;
  let acceptedTimestamps = [];
  let activeTracksStopper = null;
  const listeners = new Set();

  function getSnapshot() {
    return {
      ...state,
      latestFrame: state.latestFrame ? { ...state.latestFrame } : null
    };
  }

  function emit() {
    const snap = getSnapshot();
    try {
      onStateChange?.(snap);
    } catch {
      // Isolate listener errors
    }
    for (const fn of Array.from(listeners)) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
    return snap;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('watchTogetherController.subscribe expects a function');
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function configure({ minIntervalMs: nextInterval, diffThreshold: nextDiff, maxFramesPerMinute: nextCap } = {}) {
    if (Number.isFinite(Number(nextInterval))) {
      state.minIntervalMs = Math.max(2000, Math.min(60000, Math.round(Number(nextInterval))));
    }
    if (Number.isFinite(Number(nextDiff))) {
      state.diffThreshold = Math.max(0.01, Math.min(0.6, Number(nextDiff)));
    }
    if (Number.isFinite(Number(nextCap))) {
      state.maxFramesPerMinute = Math.max(1, Math.min(30, Math.round(Number(nextCap))));
    }
    return emit();
  }

  function start({ stopTracks = null } = {}) {
    if (typeof activeTracksStopper === 'function') {
      try {
        activeTracksStopper();
      } catch {}
    }
    activeTracksStopper = typeof stopTracks === 'function' ? stopTracks : null;
    prevRgba = null;
    acceptedTimestamps = [];
    const ts = now();
    state = {
      ...state,
      active: true,
      paused: false,
      startedAt: ts,
      lastSampledAt: null,
      lastAcceptedAt: null,
      lastDiffRatio: 0,
      framesAccepted: 0,
      framesSkippedStatic: 0,
      framesSkippedThrottled: 0,
      latestFrame: null,
      sessionDurationSec: 0
    };
    return emit();
  }

  function pause() {
    if (!state.active || state.paused) return getSnapshot();
    // Privacy-first: immediately wipe volatile frame buffer when paused
    prevRgba = null;
    state = {
      ...state,
      paused: true,
      latestFrame: null
    };
    return emit();
  }

  function resume() {
    if (!state.active || !state.paused) return getSnapshot();
    state = {
      ...state,
      paused: false
    };
    return emit();
  }

  function stop() {
    const stopper = activeTracksStopper;
    activeTracksStopper = null;
    if (typeof stopper === 'function') {
      try {
        stopper();
      } catch {
        // Always complete privacy wipe even if track stop throws
      }
    }

    const durationSec = state.active && state.startedAt
      ? Math.max(0, Math.round((now() - state.startedAt) / 1000))
      : state.sessionDurationSec;
    const watchedMeaningfully = state.framesAccepted > 0 || durationSec >= 30;

    // Immediate volatile memory wipe
    prevRgba = null;
    acceptedTimestamps = [];
    state = {
      ...state,
      active: false,
      paused: false,
      latestFrame: null,
      sessionDurationSec: durationSec,
      hasUnconsolidatedSession: state.hasUnconsolidatedSession || watchedMeaningfully
    };
    return emit();
  }

  /**
   * Evaluate a sampled downsampled RGBA frame against throttle interval, rate limit, and pixel-diff threshold.
   */
  function evaluateCandidateFrame({
    rgba,
    dataUrl = null,
    encodeFrame = null,
    width = 0,
    height = 0,
    ts = now()
  } = {}) {
    if (!state.active || state.paused) {
      return { accepted: false, reason: state.paused ? 'paused' : 'inactive', diffRatio: 0 };
    }

    state.lastSampledAt = ts;

    // 1. Minimum interval throttle (except very first accepted frame)
    if (state.lastAcceptedAt !== null && ts - state.lastAcceptedAt < state.minIntervalMs) {
      state.framesSkippedThrottled += 1;
      emit();
      return { accepted: false, reason: 'throttled_interval', diffRatio: 0 };
    }

    // 2. Per-minute sliding window cap
    const oneMinuteAgo = ts - 60000;
    acceptedTimestamps = acceptedTimestamps.filter((t) => t > oneMinuteAgo);
    if (acceptedTimestamps.length >= state.maxFramesPerMinute) {
      state.framesSkippedThrottled += 1;
      emit();
      return { accepted: false, reason: 'rate_limited', diffRatio: 0 };
    }

    // 3. Pixel-diff check
    const diffRatio = computePixelDiffRatio(prevRgba, rgba, { channelDeltaThreshold });
    state.lastDiffRatio = diffRatio;

    const isFirstFrame = prevRgba === null;
    if (!isFirstFrame && diffRatio < state.diffThreshold) {
      state.framesSkippedStatic += 1;
      emit();
      return { accepted: false, reason: 'static_frame', diffRatio };
    }

    // 4. Lazy JPEG encode only when frame passes pixel-diff gate
    let resolvedDataUrl = typeof dataUrl === 'string' && dataUrl.startsWith('data:image/') ? dataUrl : null;
    let resolvedWidth = width;
    let resolvedHeight = height;

    if (!resolvedDataUrl && typeof encodeFrame === 'function') {
      const encoded = encodeFrame();
      if (encoded && typeof encoded.dataUrl === 'string' && encoded.dataUrl.startsWith('data:image/')) {
        resolvedDataUrl = encoded.dataUrl;
        resolvedWidth = encoded.width || width;
        resolvedHeight = encoded.height || height;
      }
    }

    if (!resolvedDataUrl) {
      return { accepted: false, reason: 'encode_failed', diffRatio };
    }

    prevRgba = rgba ? new Uint8Array(rgba) : null;
    acceptedTimestamps.push(ts);

    const frameObj = {
      dataUrl: resolvedDataUrl,
      width: resolvedWidth,
      height: resolvedHeight,
      diffRatio,
      ts
    };

    state = {
      ...state,
      lastAcceptedAt: ts,
      framesAccepted: state.framesAccepted + 1,
      latestFrame: frameObj,
      hasUnconsolidatedSession: true
    };

    emit();
    try {
      onFrameAccepted?.(frameObj);
    } catch {
      // Isolate callback errors
    }

    return { accepted: true, reason: isFirstFrame ? 'initial_frame' : 'pixel_diff_exceeded', diffRatio, frame: frameObj };
  }

  function consumeSleepHint() {
    if (!state.hasUnconsolidatedSession) return null;
    state.hasUnconsolidatedSession = false;
    return '今天一起开了“陪我看”共享屏幕，像坐在同一张沙发上聊了会儿看到的画面。';
  }

  return {
    getState: getSnapshot,
    subscribe,
    configure,
    start,
    pause,
    resume,
    stop,
    evaluateCandidateFrame,
    consumeSleepHint
  };
}

/**
 * Browser screen-share runner for Watch-Together.
 * Uses getDisplayMedia ONLY on explicit user click, samples a 64x36 diff canvas on interval,
 * and lazily encodes a compressed JPEG only when pixel diff passes threshold.
 */
export function createBrowserScreenSampler({
  controller,
  diffWidth = 64,
  diffHeight = 36,
  pollMs = 2000,
  maxEdge = 960,
  quality = 0.72,
  onError = null
} = {}) {
  let stream = null;
  let videoEl = null;
  let diffCanvas = null;
  let diffCtx = null;
  let encodeCanvas = null;
  let encodeCtx = null;
  let pollTimer = null;

  function cleanupMedia() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    if (stream && typeof stream.getTracks === 'function') {
      for (const track of stream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {}
      }
    }
    stream = null;
    if (videoEl) {
      try {
        videoEl.pause?.();
        videoEl.srcObject = null;
      } catch {}
    }
    videoEl = null;
    diffCanvas = null;
    diffCtx = null;
    encodeCanvas = null;
    encodeCtx = null;
  }

  function sampleOnce() {
    const snap = controller.getState();
    if (!snap.active || snap.paused || !videoEl || !diffCtx) return;
    const vw = videoEl.videoWidth;
    const vh = videoEl.videoHeight;
    if (!vw || !vh) return;

    try {
      diffCtx.drawImage(videoEl, 0, 0, diffWidth, diffHeight);
      const imageData = diffCtx.getImageData(0, 0, diffWidth, diffHeight);

      controller.evaluateCandidateFrame({
        rgba: imageData.data,
        width: vw,
        height: vh,
        encodeFrame: () => {
          const longest = Math.max(vw, vh);
          const scale = longest > maxEdge ? maxEdge / longest : 1;
          const tw = Math.max(1, Math.round(vw * scale));
          const th = Math.max(1, Math.round(vh * scale));
          if (!encodeCanvas) {
            encodeCanvas = document.createElement('canvas');
          }
          encodeCanvas.width = tw;
          encodeCanvas.height = th;
          encodeCtx = encodeCanvas.getContext('2d', { alpha: false });
          if (!encodeCtx) return null;
          encodeCtx.fillStyle = '#ffffff';
          encodeCtx.fillRect(0, 0, tw, th);
          encodeCtx.drawImage(videoEl, 0, 0, tw, th);
          const dataUrl = encodeCanvas.toDataURL('image/jpeg', quality);
          return { dataUrl, width: tw, height: th };
        }
      });
    } catch {
      // Ignore transient frame read errors
    }
  }

  async function startSharing() {
    const mediaDevices = globalThis.navigator?.mediaDevices;
    if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== 'function') {
      const msg = '当前浏览器不支持屏幕共享（请在桌面端 HTTPS 或 localhost 浏览器中开启陪我看）。';
      onError?.(new Error(msg));
      return { ok: false, message: msg };
    }

    cleanupMedia();

    try {
      const nextStream = await mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 5 } },
        audio: false
      });

      stream = nextStream;
      videoEl = document.createElement('video');
      videoEl.muted = true;
      videoEl.playsInline = true;
      videoEl.autoplay = true;
      videoEl.srcObject = nextStream;

      diffCanvas = document.createElement('canvas');
      diffCanvas.width = diffWidth;
      diffCanvas.height = diffHeight;
      diffCtx = diffCanvas.getContext('2d', { willReadFrequently: true });

      for (const track of nextStream.getTracks()) {
        track.onended = () => {
          controller.stop();
        };
      }

      try {
        await videoEl.play();
      } catch {
        // Some browsers allow drawing once metadata arrives
      }

      controller.start({ stopTracks: cleanupMedia });

      // Grab first frame after brief settle, then poll for pixel-diff changes
      setTimeout(() => sampleOnce(), 250);
      pollTimer = setInterval(() => sampleOnce(), Math.max(1000, pollMs));

      return { ok: true };
    } catch (err) {
      cleanupMedia();
      const name = err?.name || '';
      const msg =
        name === 'NotAllowedError' || name === 'AbortError'
          ? '已取消屏幕共享授权。'
          : err?.message || '无法开启屏幕共享。';
      onError?.(new Error(msg));
      return { ok: false, message: msg };
    }
  }

  function stopSharing() {
    controller.stop();
  }

  return {
    startSharing,
    stopSharing,
    sampleOnce,
    dispose: stopSharing
  };
}

/**
 * Create the pluginRegistry definition for 陪我看屏幕共感.
 */
export function createWatchTogetherPlugin(controller, { enabled = true } = {}) {
  return {
    id: WATCH_TOGETHER_PLUGIN_ID,
    name: '陪我看屏幕共感',
    shortDesc: '像素差分节流抽帧共享画面，只在画面明显变化时附带单轮视角，支持一键暂停与立即停享。',
    category: PLUGIN_CATEGORIES.GAMEPLAY,
    slots: [PLUGIN_SLOTS.STAGE_TOOLBAR, PLUGIN_SLOTS.STAGE_OVERLAY, PLUGIN_SLOTS.DRAWER_TAB],
    version: '1.0.0',
    status: 'ready',
    enabled,
    priority: 10,
    phase: 'Sprint 2',
    permissions: ['screen_frame_opt_in', 'context_hint'],
    hooks: {
      onContextBuild() {
        const st = controller.getState();
        if (!st.active || st.paused) return null;
        const pct = Math.round((st.lastDiffRatio || 0) * 100);
        return {
          promptSegment: `【陪我看屏幕共感已开启】你正像坐在同一张沙发上一样陪用户看屏幕（最近画面变化约 ${pct}%，已同步 ${st.framesAccepted} 帧）。请用自然轻松的搭子口吻围绕画面共感聊聊，绝不输出冰冷的“检测到图像”等系统腔。`,
          stateFragment: {
            active: true,
            framesAccepted: st.framesAccepted,
            lastDiffRatio: st.lastDiffRatio
          }
        };
      },
      onBeforeSend(payload) {
        const st = controller.getState();
        if (!st.active || st.paused || !st.latestFrame?.dataUrl) return null;
        // Never overwrite an explicit user-attached photo/camera snapshot
        const hasExplicitImage = Boolean(payload?.hasExplicitVision);
        return {
          meta: {
            watchTogetherActive: true,
            diffRatio: st.latestFrame.diffRatio,
            frameTs: st.latestFrame.ts
          },
          contextHints: ['当前正开启陪我看屏幕共感，附带画面仅本轮可见，不会保存。'],
          patch: hasExplicitImage
            ? {}
            : {
                watchFrameDataUrl: st.latestFrame.dataUrl,
                watchFrameLabel: '陪我看实时画面'
              }
        };
      },
      onSleepConsolidate() {
        const hint = controller.consumeSleepHint();
        if (!hint) return null;
        return { dreamHint: hint };
      }
    }
  };
}
