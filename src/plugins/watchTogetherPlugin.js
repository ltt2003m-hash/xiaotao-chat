// Built-in Sprint 2 Plugin: 陪我看屏幕共感 (Watch-Together Screen Empathy).
// Features:
// - Pixel-diff throttled frame sampling (skips static screens to save tokens and bandwidth).
// - Strict opt-in privacy protection: volatile in-memory frame only, NEVER persisted to disk/Hermes,
//   and one-click Stop/Pause immediately wipes frame buffers and terminates all MediaStream tracks.
// Pure native ES Module compatible with browsers and Node 22.

import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../core/pluginRegistry.js';

export const WATCH_TOGETHER_PLUGIN_ID = 'builtin_watch_together';

export const PROACTIVE_COOLDOWN_PRESETS_MS = Object.freeze([30000, 60000, 120000]);
export const DEFAULT_PROACTIVE_COOLDOWN_MS = 60000;
export const DEFAULT_PROACTIVE_DIFF_THRESHOLD = 0.28;
export const DEFAULT_PROACTIVE_SETTLE_DIFF_THRESHOLD = 0.14;
export const DEFAULT_PROACTIVE_MAX_PER_10MIN = 4;
export const DEFAULT_PROACTIVE_MIN_USER_IDLE_MS = 12000;
export const DEFAULT_PROACTIVE_CANDIDATE_MAX_AGE_MS = 30000;

export const PROACTIVE_WHISPER_PROMPT_DIRECTIVE =
  '【陪我看·主动轻声搭话】你刚注意到用户屏幕画面发生了明显变化。如果画面里有值得轻声吐槽、共感或关心的小亮点，请用自然亲切的一句话轻声搭话（15～45字，绝不说“我看到你切换了屏幕”或“检测到画面变化”等系统腔）；如果只是普通翻页、代码滚动或没什么特别值得说的，请只输出 [SKIP]。';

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
 * Infer exact RGBA pixel grid dimensions matching `rgba.length`.
 * Prevents mismatch when display video dimensions (e.g. 1920x1080) differ from diff buffer (e.g. 64x36).
 */
export function inferRgbaDimensions(rgba, rgbaWidth = 0, rgbaHeight = 0, fallbackWidth = 0, fallbackHeight = 0) {
  if (!rgba || typeof rgba.length !== 'number' || rgba.length < 4) {
    return { width: 0, height: 0 };
  }
  const rw = Math.floor(Number(rgbaWidth) || 0);
  const rh = Math.floor(Number(rgbaHeight) || 0);
  if (rw > 0 && rh > 0 && rw * rh * 4 === rgba.length) {
    return { width: rw, height: rh };
  }
  const fw = Math.floor(Number(fallbackWidth) || 0);
  const fh = Math.floor(Number(fallbackHeight) || 0);
  if (fw > 0 && fh > 0 && fw * fh * 4 === rgba.length) {
    return { width: fw, height: fh };
  }
  const pixelCount = Math.floor(rgba.length / 4);
  if (pixelCount <= 0) return { width: 0, height: 0 };
  if (pixelCount === 64 * 36) {
    return { width: 64, height: 36 };
  }
  let h = Math.floor(Math.sqrt(pixelCount));
  while (h > 1 && pixelCount % h !== 0) {
    h -= 1;
  }
  return { width: Math.floor(pixelCount / h), height: h };
}

/**
 * Compute a 64-bit horizontal gradient difference hash (dHash) returned as [hi32, lo32] uint32 pair.
 * Downsamples RGBA buffer to 9x8 grayscale luma via box averaging, then compares adjacent columns.
 */
export function computeDHash64(rgba, width, height) {
  if (
    !rgba ||
    typeof rgba.length !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    rgba.length < width * height * 4
  ) {
    return [0, 0];
  }

  const cols = 9;
  const rows = 8;
  const grid = new Float64Array(cols * rows);

  for (let r = 0; r < rows; r += 1) {
    const y0 = Math.floor((r * height) / rows);
    const y1 = Math.max(y0 + 1, Math.floor(((r + 1) * height) / rows));
    for (let c = 0; c < cols; c += 1) {
      const x0 = Math.floor((c * width) / cols);
      const x1 = Math.max(x0 + 1, Math.floor(((c + 1) * width) / cols));
      let sum = 0;
      let count = 0;
      for (let y = y0; y < Math.min(y1, height); y += 1) {
        const rowOffset = y * width * 4;
        for (let x = x0; x < Math.min(x1, width); x += 1) {
          const idx = rowOffset + x * 4;
          sum += 0.299 * rgba[idx] + 0.587 * rgba[idx + 1] + 0.114 * rgba[idx + 2];
          count += 1;
        }
      }
      grid[r * cols + c] = count > 0 ? sum / count : 0;
    }
  }

  let hi = 0;
  let lo = 0;
  for (let r = 0; r < rows; r += 1) {
    for (let c = 0; c < 8; c += 1) {
      const bitIdx = r * 8 + c;
      if (grid[r * cols + c] > grid[r * cols + c + 1]) {
        if (bitIdx < 32) {
          hi |= 1 << (31 - bitIdx);
        } else {
          lo |= 1 << (63 - bitIdx);
        }
      }
    }
  }

  return [hi >>> 0, lo >>> 0];
}

function popcount32(n) {
  let x = n >>> 0;
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

/**
 * Compute Hamming distance (0..64) between two 64-bit dHash [hi32, lo32] pairs.
 */
export function computeHammingDistance(hashA, hashB) {
  if (!Array.isArray(hashA) || !Array.isArray(hashB) || hashA.length < 2 || hashB.length < 2) {
    return 0;
  }
  return popcount32((hashA[0] ^ hashB[0]) >>> 0) + popcount32((hashA[1] ^ hashB[1]) >>> 0);
}

/**
 * Compute average absolute normalized luma change across 4 screen quadrants (0..1).
 */
export function computeQuadrantLumaDelta(prevRgba, nextRgba, width, height) {
  if (
    !nextRgba ||
    typeof nextRgba.length !== 'number' ||
    !Number.isFinite(width) ||
    !Number.isFinite(height) ||
    width < 1 ||
    height < 1 ||
    nextRgba.length < width * height * 4
  ) {
    return 0;
  }
  if (!prevRgba || typeof prevRgba.length !== 'number' || prevRgba.length !== nextRgba.length) {
    return 1;
  }

  const midX = Math.max(1, Math.floor(width / 2));
  const midY = Math.max(1, Math.floor(height / 2));
  const prevSums = [0, 0, 0, 0];
  const nextSums = [0, 0, 0, 0];
  const counts = [0, 0, 0, 0];

  for (let y = 0; y < height; y += 1) {
    const qy = y < midY ? 0 : 2;
    const rowOffset = y * width * 4;
    for (let x = 0; x < width; x += 1) {
      const q = qy + (x < midX ? 0 : 1);
      const idx = rowOffset + x * 4;
      prevSums[q] += (0.299 * prevRgba[idx] + 0.587 * prevRgba[idx + 1] + 0.114 * prevRgba[idx + 2]) / 255;
      nextSums[q] += (0.299 * nextRgba[idx] + 0.587 * nextRgba[idx + 1] + 0.114 * nextRgba[idx + 2]) / 255;
      counts[q] += 1;
    }
  }

  let totalDelta = 0;
  let activeQuads = 0;
  for (let q = 0; q < 4; q += 1) {
    if (counts[q] > 0) {
      totalDelta += Math.abs(nextSums[q] / counts[q] - prevSums[q] / counts[q]);
      activeQuads += 1;
    }
  }
  if (activeQuads === 0) return 0;
  return Math.min(1, totalDelta / activeQuads);
}

/**
 * Combine pixel diff ratio, perceptual dHash Hamming distance, and 4-quadrant luma shift into [0..1].
 */
export function computeMajorChangeScore({
  pixelDiffRatio = 0,
  dHashHamming = 0,
  quadrantLumaDelta = 0
} = {}) {
  const p = Number.isFinite(Number(pixelDiffRatio)) ? Number(pixelDiffRatio) : 0;
  const h = Number.isFinite(Number(dHashHamming)) ? Number(dHashHamming) : 0;
  const q = Number.isFinite(Number(quadrantLumaDelta)) ? Number(quadrantLumaDelta) : 0;
  const raw = Math.max(p, (h / 64) * 0.85, q * 1.4);
  return Math.max(0, Math.min(1, raw));
}

/**
 * Parse a proactive whisper model reply, respecting the Inner Thoughts [SKIP] silent filter.
 */
export function parseProactiveWhisperResult(rawText) {
  if (typeof rawText !== 'string') {
    return { skip: true, text: '' };
  }
  const cleaned = rawText
    .replace(/\[(?:mood|expr):[^\]]*\]/gi, '')
    .trim();
  if (!cleaned) {
    return { skip: true, text: '' };
  }
  if (/^\[?\s*SKIP\s*\]?$/i.test(cleaned)) {
    return { skip: true, text: '' };
  }
  if (cleaned.length <= 24 && /\[SKIP\]/i.test(cleaned)) {
    return { skip: true, text: '' };
  }
  return { skip: false, text: cleaned };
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
  proactiveEnabled = false,
  proactiveMuted = false,
  proactiveCooldownMs = DEFAULT_PROACTIVE_COOLDOWN_MS,
  proactiveDiffThreshold = DEFAULT_PROACTIVE_DIFF_THRESHOLD,
  proactiveSettleDiffThreshold = DEFAULT_PROACTIVE_SETTLE_DIFF_THRESHOLD,
  proactiveMaxPer10Min = DEFAULT_PROACTIVE_MAX_PER_10MIN,
  proactiveMinUserIdleMs = DEFAULT_PROACTIVE_MIN_USER_IDLE_MS,
  proactiveCandidateMaxAgeMs = DEFAULT_PROACTIVE_CANDIDATE_MAX_AGE_MS,
  now = () => Date.now(),
  onFrameAccepted = null,
  onStateChange = null,
  onProactiveCandidateReady = null
} = {}) {
  const safeCandidateMaxAgeMs = Math.max(5000, Math.min(120000, Number(proactiveCandidateMaxAgeMs) || DEFAULT_PROACTIVE_CANDIDATE_MAX_AGE_MS));
  const parsedMinUserIdle =
    typeof proactiveMinUserIdleMs === 'number'
      ? proactiveMinUserIdleMs
      : typeof proactiveMinUserIdleMs === 'string' && proactiveMinUserIdleMs.trim() !== ''
        ? Number(proactiveMinUserIdleMs)
        : Number.NaN;
  const safeMinUserIdleMs = Number.isFinite(parsedMinUserIdle)
    ? Math.max(0, Math.min(60000, Math.round(parsedMinUserIdle)))
    : DEFAULT_PROACTIVE_MIN_USER_IDLE_MS;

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
    sessionDurationSec: 0,
    proactiveEnabled: Boolean(proactiveEnabled),
    proactiveMuted: Boolean(proactiveMuted),
    proactiveCooldownMs: Math.max(15000, Math.min(300000, Math.round(Number(proactiveCooldownMs) || DEFAULT_PROACTIVE_COOLDOWN_MS))),
    proactiveDiffThreshold: Math.max(0.12, Math.min(0.8, Number(proactiveDiffThreshold) || DEFAULT_PROACTIVE_DIFF_THRESHOLD)),
    proactiveSettleDiffThreshold: Math.max(0.04, Math.min(0.3, Number(proactiveSettleDiffThreshold) || DEFAULT_PROACTIVE_SETTLE_DIFF_THRESHOLD)),
    proactiveMaxPer10Min: Math.max(1, Math.min(12, Math.round(Number(proactiveMaxPer10Min) || DEFAULT_PROACTIVE_MAX_PER_10MIN))),
    proactiveMinUserIdleMs: safeMinUserIdleMs,
    lastMajorChangeScore: 0,
    lastProactiveAt: null,
    proactiveCount10Min: 0,
    proactiveTriggeredCount: 0,
    hasPendingProactiveCandidate: false,
    hasSettledProactiveCandidate: false
  };

  let prevRgba = null;
  let prevDHash = null;
  let pendingProactiveCandidate = null;
  let acceptedTimestamps = [];
  let proactiveTimestamps = [];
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

  function configure({
    minIntervalMs: nextInterval,
    diffThreshold: nextDiff,
    maxFramesPerMinute: nextCap,
    proactiveEnabled: nextProactiveEnabled,
    proactiveMuted: nextProactiveMuted,
    proactiveCooldownMs: nextProactiveCooldownMs,
    proactiveDiffThreshold: nextProactiveDiff,
    proactiveMaxPer10Min: nextProactiveMax10
  } = {}) {
    if (Number.isFinite(Number(nextInterval))) {
      state.minIntervalMs = Math.max(2000, Math.min(60000, Math.round(Number(nextInterval))));
    }
    if (Number.isFinite(Number(nextDiff))) {
      state.diffThreshold = Math.max(0.01, Math.min(0.6, Number(nextDiff)));
    }
    if (Number.isFinite(Number(nextCap))) {
      state.maxFramesPerMinute = Math.max(1, Math.min(30, Math.round(Number(nextCap))));
    }
    if (typeof nextProactiveEnabled === 'boolean') {
      state.proactiveEnabled = nextProactiveEnabled;
      if (!nextProactiveEnabled) {
        pendingProactiveCandidate = null;
        state.hasPendingProactiveCandidate = false;
        state.hasSettledProactiveCandidate = false;
      }
    }
    if (typeof nextProactiveMuted === 'boolean') {
      state.proactiveMuted = nextProactiveMuted;
    }
    if (Number.isFinite(Number(nextProactiveCooldownMs))) {
      state.proactiveCooldownMs = Math.max(15000, Math.min(300000, Math.round(Number(nextProactiveCooldownMs))));
    }
    if (Number.isFinite(Number(nextProactiveDiff))) {
      state.proactiveDiffThreshold = Math.max(0.12, Math.min(0.8, Number(nextProactiveDiff)));
    }
    if (Number.isFinite(Number(nextProactiveMax10))) {
      state.proactiveMaxPer10Min = Math.max(1, Math.min(12, Math.round(Number(nextProactiveMax10))));
    }
    return emit();
  }

  function setProactiveEnabled(enabled) {
    state.proactiveEnabled = Boolean(enabled);
    if (!state.proactiveEnabled) {
      pendingProactiveCandidate = null;
      state.hasPendingProactiveCandidate = false;
      state.hasSettledProactiveCandidate = false;
    }
    return emit();
  }

  function setProactiveMuted(muted) {
    state.proactiveMuted = Boolean(muted);
    return emit();
  }

  function setProactiveCooldownMs(ms) {
    if (Number.isFinite(Number(ms))) {
      state.proactiveCooldownMs = Math.max(15000, Math.min(300000, Math.round(Number(ms))));
    }
    return emit();
  }

  function clearProactiveCandidate() {
    pendingProactiveCandidate = null;
    state.hasPendingProactiveCandidate = false;
    state.hasSettledProactiveCandidate = false;
    return emit();
  }

  function getProactiveCooldownRemainingMs(ts = now()) {
    if (state.lastProactiveAt === null) return 0;
    return Math.max(0, state.proactiveCooldownMs - (ts - state.lastProactiveAt));
  }

  function recordProactiveTriggered(ts = now()) {
    const tenMinAgo = ts - 600000;
    proactiveTimestamps = proactiveTimestamps.filter((t) => t > tenMinAgo);
    proactiveTimestamps.push(ts);
    pendingProactiveCandidate = null;
    state = {
      ...state,
      lastProactiveAt: ts,
      proactiveCount10Min: proactiveTimestamps.length,
      proactiveTriggeredCount: state.proactiveTriggeredCount + 1,
      hasPendingProactiveCandidate: false,
      hasSettledProactiveCandidate: false
    };
    return emit();
  }

  function evaluateProactiveTrigger({
    now: evalNow = now(),
    visionReady = false,
    isStreaming = false,
    isUserTyping = false,
    isSpeaking = false,
    isTabHidden = false,
    lastUserActivityAt = 0
  } = {}) {
    if (!state.active) {
      return { shouldTrigger: false, reason: 'inactive' };
    }
    if (state.paused) {
      return { shouldTrigger: false, reason: 'paused' };
    }
    if (!state.proactiveEnabled) {
      return { shouldTrigger: false, reason: 'proactive_disabled' };
    }
    if (state.proactiveMuted) {
      return { shouldTrigger: false, reason: 'proactive_muted' };
    }
    if (!visionReady) {
      return { shouldTrigger: false, reason: 'vision_not_ready' };
    }
    if (isTabHidden) {
      return { shouldTrigger: false, reason: 'tab_hidden' };
    }
    if (isStreaming) {
      return { shouldTrigger: false, reason: 'model_streaming' };
    }
    if (isUserTyping) {
      return { shouldTrigger: false, reason: 'user_typing' };
    }
    if (isSpeaking) {
      return { shouldTrigger: false, reason: 'avatar_speaking' };
    }
    if (lastUserActivityAt > 0 && evalNow - lastUserActivityAt < state.proactiveMinUserIdleMs) {
      return { shouldTrigger: false, reason: 'recent_user_activity' };
    }

    const cooldownRemainingMs = getProactiveCooldownRemainingMs(evalNow);
    if (cooldownRemainingMs > 0) {
      return { shouldTrigger: false, reason: 'cooldown_active', cooldownRemainingMs };
    }

    const tenMinAgo = evalNow - 600000;
    proactiveTimestamps = proactiveTimestamps.filter((t) => t > tenMinAgo);
    state.proactiveCount10Min = proactiveTimestamps.length;
    if (proactiveTimestamps.length >= state.proactiveMaxPer10Min) {
      return { shouldTrigger: false, reason: 'rate_cap_10min' };
    }

    if (!pendingProactiveCandidate) {
      return { shouldTrigger: false, reason: 'no_major_change' };
    }
    const candidateRefTs = pendingProactiveCandidate.settled
      ? pendingProactiveCandidate.settledAt
      : pendingProactiveCandidate.detectedAt;
    if (evalNow - candidateRefTs > safeCandidateMaxAgeMs) {
      pendingProactiveCandidate = null;
      state.hasPendingProactiveCandidate = false;
      state.hasSettledProactiveCandidate = false;
      emit();
      return { shouldTrigger: false, reason: 'candidate_expired' };
    }
    if (!pendingProactiveCandidate.settled) {
      return { shouldTrigger: false, reason: 'awaiting_settle' };
    }
    if (!pendingProactiveCandidate.frame?.dataUrl) {
      pendingProactiveCandidate = null;
      state.hasPendingProactiveCandidate = false;
      state.hasSettledProactiveCandidate = false;
      emit();
      return { shouldTrigger: false, reason: 'no_frame' };
    }

    return {
      shouldTrigger: true,
      frame: { ...pendingProactiveCandidate.frame },
      score: pendingProactiveCandidate.score,
      reason: 'major_scene_change'
    };
  }

  function start({ stopTracks = null } = {}) {
    if (typeof activeTracksStopper === 'function') {
      try {
        activeTracksStopper();
      } catch {}
    }
    activeTracksStopper = typeof stopTracks === 'function' ? stopTracks : null;
    prevRgba = null;
    prevDHash = null;
    pendingProactiveCandidate = null;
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
      lastMajorChangeScore: 0,
      framesAccepted: 0,
      framesSkippedStatic: 0,
      framesSkippedThrottled: 0,
      latestFrame: null,
      sessionDurationSec: 0,
      hasPendingProactiveCandidate: false,
      hasSettledProactiveCandidate: false
    };
    return emit();
  }

  function pause() {
    if (!state.active || state.paused) return getSnapshot();
    // Privacy-first: immediately wipe volatile frame buffer & proactive candidate when paused
    prevRgba = null;
    prevDHash = null;
    pendingProactiveCandidate = null;
    state = {
      ...state,
      paused: true,
      latestFrame: null,
      lastMajorChangeScore: 0,
      hasPendingProactiveCandidate: false,
      hasSettledProactiveCandidate: false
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
    prevDHash = null;
    pendingProactiveCandidate = null;
    acceptedTimestamps = [];
    state = {
      ...state,
      active: false,
      paused: false,
      latestFrame: null,
      lastMajorChangeScore: 0,
      hasPendingProactiveCandidate: false,
      hasSettledProactiveCandidate: false,
      sessionDurationSec: durationSec,
      hasUnconsolidatedSession: state.hasUnconsolidatedSession || watchedMeaningfully
    };
    return emit();
  }

  /**
   * Evaluate a sampled downsampled RGBA frame against throttle interval, rate limit, and pixel-diff threshold.
   * Also performs 1-tick settle verification for pending proactive major-change candidates without mutating passive counters.
   */
  function evaluateCandidateFrame({
    rgba,
    dataUrl = null,
    encodeFrame = null,
    width = 0,
    height = 0,
    rgbaWidth = 0,
    rgbaHeight = 0,
    ts = now()
  } = {}) {
    if (!state.active || state.paused) {
      return { accepted: false, reason: state.paused ? 'paused' : 'inactive', diffRatio: 0 };
    }

    state.lastSampledAt = ts;

    // 0. 1-tick settle window check for a pending proactive major-change candidate.
    // Runs BEFORE passive interval/rate-limit early returns so 2s sampler polls can confirm stability
    // inside an 8s passive throttle window without changing passive frame stats.
    let settledCallbackPayload = null;
    if (pendingProactiveCandidate && !pendingProactiveCandidate.settled) {
      if (ts - pendingProactiveCandidate.detectedAt > safeCandidateMaxAgeMs) {
        pendingProactiveCandidate = null;
        state.hasPendingProactiveCandidate = false;
        state.hasSettledProactiveCandidate = false;
      } else if (rgba && ts > pendingProactiveCandidate.detectedAt) {
        const settleDiff = computePixelDiffRatio(pendingProactiveCandidate.rgba, rgba, { channelDeltaThreshold });
        if (settleDiff < state.proactiveSettleDiffThreshold) {
          pendingProactiveCandidate.settled = true;
          pendingProactiveCandidate.settledAt = ts;
          pendingProactiveCandidate.settleDiff = settleDiff;
          state.hasSettledProactiveCandidate = true;
          settledCallbackPayload = {
            frame: { ...pendingProactiveCandidate.frame },
            score: pendingProactiveCandidate.score,
            settledAt: ts
          };
        } else {
          // Screen is still scrolling/dragging; discard unstable candidate
          pendingProactiveCandidate = null;
          state.hasPendingProactiveCandidate = false;
          state.hasSettledProactiveCandidate = false;
        }
      }
    }

    const notifySettledCandidate = () => {
      if (!settledCallbackPayload) return;
      try {
        onProactiveCandidateReady?.(settledCallbackPayload);
      } catch {
        // Isolate callback errors
      }
    };

    // 1. Minimum interval throttle (except very first accepted frame)
    if (state.lastAcceptedAt !== null && ts - state.lastAcceptedAt < state.minIntervalMs) {
      state.framesSkippedThrottled += 1;
      emit();
      notifySettledCandidate();
      return { accepted: false, reason: 'throttled_interval', diffRatio: 0 };
    }

    // 2. Per-minute sliding window cap
    const oneMinuteAgo = ts - 60000;
    acceptedTimestamps = acceptedTimestamps.filter((t) => t > oneMinuteAgo);
    if (acceptedTimestamps.length >= state.maxFramesPerMinute) {
      state.framesSkippedThrottled += 1;
      emit();
      notifySettledCandidate();
      return { accepted: false, reason: 'rate_limited', diffRatio: 0 };
    }

    // 3. Pixel-diff check
    const diffRatio = computePixelDiffRatio(prevRgba, rgba, { channelDeltaThreshold });
    state.lastDiffRatio = diffRatio;

    const isFirstFrame = prevRgba === null;
    if (!isFirstFrame && diffRatio < state.diffThreshold) {
      state.framesSkippedStatic += 1;
      emit();
      notifySettledCandidate();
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
      notifySettledCandidate();
      return { accepted: false, reason: 'encode_failed', diffRatio };
    }

    // 5. Compute perceptual dHash + 4-quadrant luma major-change score for proactive 2-stage gate
    const { width: rw, height: rh } = inferRgbaDimensions(rgba, rgbaWidth, rgbaHeight, width, height);
    const nextDHash = rgba && rw > 0 && rh > 0 ? computeDHash64(rgba, rw, rh) : null;
    let majorChangeScore = 0;

    if (!isFirstFrame && prevRgba && rgba) {
      const dHashHamming = prevDHash && nextDHash ? computeHammingDistance(prevDHash, nextDHash) : 0;
      const quadDelta = rw > 0 && rh > 0 ? computeQuadrantLumaDelta(prevRgba, rgba, rw, rh) : 0;
      majorChangeScore = computeMajorChangeScore({
        pixelDiffRatio: diffRatio,
        dHashHamming,
        quadrantLumaDelta: quadDelta
      });
      state.lastMajorChangeScore = majorChangeScore;
    }

    const frameObj = {
      dataUrl: resolvedDataUrl,
      width: resolvedWidth,
      height: resolvedHeight,
      diffRatio,
      majorChangeScore,
      ts
    };

    if (!isFirstFrame && rgba && majorChangeScore >= state.proactiveDiffThreshold) {
      pendingProactiveCandidate = {
        frame: frameObj,
        score: majorChangeScore,
        detectedAt: ts,
        rgba: new Uint8Array(rgba),
        settled: false,
        settledAt: null,
        settleDiff: null
      };
      state.hasPendingProactiveCandidate = true;
      state.hasSettledProactiveCandidate = false;
    }

    prevRgba = rgba ? new Uint8Array(rgba) : null;
    prevDHash = nextDHash;
    acceptedTimestamps.push(ts);

    state = {
      ...state,
      lastAcceptedAt: ts,
      framesAccepted: state.framesAccepted + 1,
      latestFrame: frameObj,
      hasUnconsolidatedSession: true
    };

    emit();
    notifySettledCandidate();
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
    consumeSleepHint,
    setProactiveEnabled,
    setProactiveMuted,
    setProactiveCooldownMs,
    clearProactiveCandidate,
    getProactiveCooldownRemainingMs,
    recordProactiveTriggered,
    evaluateProactiveTrigger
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
  let initialSampleTimer = null;
  let pollTimer = null;
  let shareSeq = 0;

  function stopStreamTracks(targetStream) {
    if (targetStream && typeof targetStream.getTracks === 'function') {
      for (const track of targetStream.getTracks()) {
        try {
          track.onended = null;
          track.stop();
        } catch {}
      }
    }
  }

  function cleanupMedia() {
    shareSeq += 1;
    if (initialSampleTimer) {
      clearTimeout(initialSampleTimer);
      initialSampleTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    stopStreamTracks(stream);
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
        rgbaWidth: diffWidth,
        rgbaHeight: diffHeight,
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

    if (controller.getState().active) {
      controller.stop();
    }
    cleanupMedia();
    shareSeq += 1;
    const mySeq = shareSeq;

    try {
      const nextStream = await mediaDevices.getDisplayMedia({
        video: { frameRate: { ideal: 2, max: 5 } },
        audio: false
      });

      if (mySeq !== shareSeq) {
        stopStreamTracks(nextStream);
        return { ok: false, cancelled: true, message: '已取消屏幕共享。' };
      }

      stream = nextStream;
      const nextVideoEl = document.createElement('video');
      nextVideoEl.muted = true;
      nextVideoEl.playsInline = true;
      nextVideoEl.autoplay = true;
      nextVideoEl.srcObject = nextStream;
      videoEl = nextVideoEl;

      diffCanvas = document.createElement('canvas');
      diffCanvas.width = diffWidth;
      diffCanvas.height = diffHeight;
      diffCtx = diffCanvas.getContext('2d', { willReadFrequently: true });

      for (const track of nextStream.getTracks()) {
        track.onended = () => {
          if (mySeq === shareSeq) {
            stopSharing();
          }
        };
      }

      try {
        await nextVideoEl.play();
      } catch {
        // Some browsers allow drawing once metadata arrives
      }

      if (mySeq !== shareSeq) {
        stopStreamTracks(nextStream);
        return { ok: false, cancelled: true, message: '已取消屏幕共享。' };
      }

      const sessionStopper = () => {
        if (mySeq === shareSeq) {
          cleanupMedia();
        }
      };
      controller.start({ stopTracks: sessionStopper });

      // Grab first frame after brief settle, then poll for pixel-diff changes
      initialSampleTimer = setTimeout(() => {
        initialSampleTimer = null;
        sampleOnce();
      }, 250);
      pollTimer = setInterval(() => sampleOnce(), Math.max(1000, pollMs));

      return { ok: true };
    } catch (err) {
      if (mySeq !== shareSeq) {
        return { ok: false, cancelled: true, message: '已取消屏幕共享。' };
      }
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
    shareSeq += 1;
    cleanupMedia();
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
