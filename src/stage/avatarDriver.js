// Unified AvatarDriver abstraction and runtime manager (v2).
// Inspired by moeru-ai/airi's stage-ui decoupling: business logic (sceneKernel / playbackEngine / lipSync)
// only talks to AvatarDriverManager and never couples to 2.5D DOM, LivePhoto WebGL2, or Three.js VRM internals.
// Pure zero-import ES Module; safe to import in Node 22 headless environments.

export const AVATAR_MODES = Object.freeze({
  CHIBI_25D: 'chibi25d',
  VRM_3D: 'vrm',
  LIVE_PHOTO: 'livephoto'
});

const VALID_POSES = new Set(['idle', 'towel', 'soft']);
const VALID_EXPRESSIONS = new Set(['neutral', 'proud', 'blush', 'gentle', 'listen']);
const VIDEO_LOOP_SLOT_KEYS = Object.freeze(['idle', 'thinking', 'speaking', 'happy']);
const THINKING_STATES = new Set(['thinking', 'preparing', 'recognizing', 'responding']);
const SPEAKING_STATES = new Set(['speaking', 'replying']);
const LISTENING_STATES = new Set(['listening', 'recording']);
const SLEEPY_STATES = new Set(['sleepy', 'dreaming']);
const VALID_OPENNESS_HINTS = new Set(['open', 'closed', 'unknown']);

export function clamp(value, min = 0, max = 1) {
  const num = Number(value);
  if (!Number.isFinite(num)) return min;
  if (num < min) return min;
  if (num > max) return max;
  return num;
}

export function normalizePose(poseId) {
  return typeof poseId === 'string' && VALID_POSES.has(poseId) ? poseId : 'idle';
}

export function normalizeExpression(exprId) {
  return typeof exprId === 'string' && VALID_EXPRESSIONS.has(exprId) ? exprId : 'neutral';
}

export function mapPoseToExpression(poseId) {
  if (poseId === 'towel') return 'proud';
  if (poseId === 'soft') return 'gentle';
  return 'neutral';
}

export function mapActionToPose(actionId) {
  if (actionId === 'hand_towel') return 'towel';
  if (actionId === 'lower_voice' || actionId === 'listen') return 'soft';
  return 'idle';
}

function finiteOr(val, fallback = 0) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function isBlobLike(val) {
  if (!val || typeof val !== 'object') return false;
  if (typeof Blob !== 'undefined' && val instanceof Blob) return true;
  return typeof val.size === 'number' && typeof val.type === 'string' && typeof val.arrayBuffer === 'function';
}

function normalizeVideoLoops(slotMap) {
  if (!slotMap || typeof slotMap !== 'object') return null;
  const out = { idle: null, thinking: null, speaking: null, happy: null };
  let hasAny = false;
  for (const slot of VIDEO_LOOP_SLOT_KEYS) {
    const v = slotMap[slot];
    if (typeof v === 'string' && v.trim()) {
      out[slot] = v.trim();
      hasAny = true;
    } else if (isBlobLike(v)) {
      out[slot] = v;
      hasAny = true;
    }
  }
  return hasAny ? out : null;
}

function normalizeFaceRigMeta(meta) {
  if (!meta || typeof meta !== 'object') return null;
  const out = {};
  let hasField = false;
  if (typeof meta.confidence === 'number' && Number.isFinite(meta.confidence)) {
    out.confidence = clamp(meta.confidence, 0, 1);
    hasField = true;
  }
  if (typeof meta.eyeAspect === 'number' && Number.isFinite(meta.eyeAspect)) {
    out.eyeAspect = clamp(meta.eyeAspect, 0.45, 0.88);
    hasField = true;
  }
  if (typeof meta.eyeOpennessHint === 'string') {
    const hint = meta.eyeOpennessHint.trim().toLowerCase();
    if (VALID_OPENNESS_HINTS.has(hint)) {
      out.eyeOpennessHint = hint;
      hasField = true;
    }
  }
  if (typeof meta.source === 'string' && meta.source.trim()) {
    out.source = meta.source.trim();
    hasField = true;
  }
  return hasField ? out : null;
}

export function createAvatarDriverManager({
  drivers = {},
  initialMode = AVATAR_MODES.CHIBI_25D,
  fallbackMode = AVATAR_MODES.CHIBI_25D,
  onModeChange = () => {},
  onStatusChange = () => {},
  onFallback = () => {}
} = {}) {
  const registry = new Map();
  for (const [key, driver] of Object.entries(drivers)) {
    if (driver && typeof driver === 'object') {
      registry.set(key, driver);
    }
  }

  function normalizeVisemes(visemes = {}) {
    const open = clamp(visemes?.open ?? visemes?.energy ?? 0, 0, 1);
    return {
      open,
      aa: clamp(visemes?.aa ?? 0, 0, 1),
      ih: clamp(visemes?.ih ?? 0, 0, 1),
      ou: clamp(visemes?.ou ?? 0, 0, 1),
      ee: clamp(visemes?.ee ?? 0, 0, 1),
      oh: clamp(visemes?.oh ?? 0, 0, 1)
    };
  }

  function normalizePhotoSource(src) {
    if (typeof src === 'string') {
      const trimmed = src.trim();
      return trimmed || null;
    }
    if (src && typeof src === 'object') {
      return src;
    }
    return null;
  }

  const state = {
    mode: registry.has(initialMode) ? initialMode : fallbackMode,
    pose: 'towel',
    expression: 'proud',
    mouthOpen: 0,
    visemes: { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
    gaze: { x: 0, y: 0 },
    isWatching: false,
    nightAmbience: false,
    photoSource: null,
    faceRig: null,
    faceRigMeta: null,
    isListening: false,
    isThinking: false,
    isUserTyping: false,
    caretProgress: 0.5,
    behaviorState: null,
    behaviorStateOpts: {},
    videoLoops: null,
    externalTapGestures: false,
    renderPaused: false,
    status: 'idle', // 'idle' | 'loading' | 'ready' | 'fallback' | 'disposed'
    statusMessage: ''
  };

  let containerEl = null;
  let activeDriver = null;
  let activeMode = null;
  let switchSeq = 0;
  let disposed = false;
  let hasPointerGaze = false;
  let hasExternalTapGestures = false;

  // Unified telemetry hub state
  const telemetryListeners = new Set();
  let activeDriverUnsub = null;
  let lastTelemetry = null;
  let lastPublishedWindowState = null;
  let fallbackFrameCount = 0;
  let apiRef = null;

  function emitStatus(status, statusMessage = '') {
    state.status = status;
    state.statusMessage = statusMessage;
    try {
      onStatusChange({ mode: state.mode, status, message: statusMessage });
    } catch {
      // Never let UI listener errors break driver lifecycle.
    }
  }

  function forwardPhotoSource(driver, src) {
    if (!driver || typeof driver.setPhotoSource !== 'function') return;
    try {
      const maybePromise = driver.setPhotoSource(src);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // Ignore non-fatal photo forwarding errors.
    }
  }

  function forwardVideoLoops(driver, loops) {
    if (!driver || typeof driver.setVideoLoops !== 'function') return;
    try {
      const payload = loops ? { ...loops } : null;
      const maybePromise = driver.setVideoLoops(payload);
      if (maybePromise && typeof maybePromise.catch === 'function') {
        maybePromise.catch(() => {});
      }
    } catch {
      // Ignore non-fatal video loop forwarding errors.
    }
  }

  function resolveFallbackFsmState() {
    if (state.isThinking) return 'thinking';
    if (state.behaviorState) {
      if (THINKING_STATES.has(state.behaviorState)) return 'thinking';
      if (SPEAKING_STATES.has(state.behaviorState)) return 'speaking';
      if (LISTENING_STATES.has(state.behaviorState)) return 'listening';
      if (SLEEPY_STATES.has(state.behaviorState)) return 'sleepy';
      if (state.behaviorState.startsWith('reacting:')) return state.behaviorState;
    }
    if (state.mouthOpen > 0.03) return 'speaking';
    if (state.isUserTyping || state.isListening) return 'listening';
    if (state.nightAmbience) return 'sleepy';
    return 'idle';
  }

  function buildFallbackTelemetry() {
    const mode = activeMode || state.mode;
    return {
      version: 2,
      mode,
      renderer: mode || 'headless',
      fsmState: resolveFallbackFsmState(),
      ambientMicro: null,
      emotion: state.expression || 'neutral',
      frameCount: fallbackFrameCount,
      blinkCount: 0,
      blinkL: 0,
      blinkR: 0,
      happySquint: 0,
      sleepyDroop: state.nightAmbience ? 0.15 : 0,
      eyeWide: 0,
      eyeGaze: {
        x: finiteOr(state.gaze.x, 0),
        y: finiteOr(state.gaze.y, 0)
      },
      headYaw: 0,
      headRoll: 0,
      headPitch: 0,
      headNod: 0,
      mouthOpen: finiteOr(state.mouthOpen, 0),
      cheekBlush: state.expression === 'blush' ? 0.45 : 0,
      cheekSquish: { side: 0, amount: 0 },
      thinkingAura: state.isThinking ? 0.6 : 0,
      faceRig: state.faceRig
        ? {
            ...state.faceRig,
            ...(state.faceRigMeta || {})
          }
        : null,
      videoPool: {
        activeSlot: null,
        boundSlots: []
      }
    };
  }

  function normalizeDriverTelemetry(raw) {
    if (!raw || typeof raw !== 'object') {
      return buildFallbackTelemetry();
    }
    const mode = activeMode || state.mode;
    return {
      ...raw,
      version: Math.max(2, finiteOr(raw.version, 2)),
      mode,
      renderer: typeof raw.renderer === 'string' && raw.renderer ? raw.renderer : mode || 'headless',
      fsmState: typeof raw.fsmState === 'string' && raw.fsmState ? raw.fsmState : resolveFallbackFsmState(),
      ambientMicro: raw.ambientMicro ?? null,
      emotion: typeof raw.emotion === 'string' && raw.emotion ? raw.emotion : state.expression || 'neutral',
      frameCount: finiteOr(raw.frameCount, fallbackFrameCount),
      blinkCount: finiteOr(raw.blinkCount, 0),
      blinkL: finiteOr(raw.blinkL, 0),
      blinkR: finiteOr(raw.blinkR, 0),
      happySquint: finiteOr(raw.happySquint, 0),
      sleepyDroop: finiteOr(raw.sleepyDroop, 0),
      eyeWide: finiteOr(raw.eyeWide, 0),
      eyeGaze: {
        x: finiteOr(raw.eyeGaze?.x, 0),
        y: finiteOr(raw.eyeGaze?.y, 0)
      },
      headYaw: finiteOr(raw.headYaw, 0),
      headRoll: finiteOr(raw.headRoll, 0),
      headPitch: finiteOr(raw.headPitch, 0),
      headNod: finiteOr(raw.headNod, 0),
      mouthOpen: finiteOr(raw.mouthOpen, 0),
      cheekBlush: finiteOr(raw.cheekBlush, 0),
      cheekSquish: {
        side: raw.cheekSquish?.side === -1 ? -1 : raw.cheekSquish?.side === 1 ? 1 : 0,
        amount: finiteOr(raw.cheekSquish?.amount, 0)
      },
      thinkingAura: finiteOr(raw.thinkingAura, 0),
      faceRig: raw.faceRig ? { ...raw.faceRig } : null,
      videoPool: {
        activeSlot: raw.videoPool?.activeSlot || null,
        boundSlots: Array.isArray(raw.videoPool?.boundSlots) ? [...raw.videoPool.boundSlots] : []
      }
    };
  }

  function publishTelemetrySnapshot(snapshot, { notify = true } = {}) {
    if (disposed) return snapshot;
    lastTelemetry = snapshot;
    if (containerEl && typeof window !== 'undefined') {
      lastPublishedWindowState = snapshot;
      try {
        window.__avatarState = snapshot;
      } catch {}
    }
    if (notify) {
      for (const listener of telemetryListeners) {
        try {
          listener(snapshot);
        } catch {}
      }
    }
    return snapshot;
  }

  function publishFallbackTelemetry({ incrementFrame = false, notify = true } = {}) {
    if (incrementFrame) {
      fallbackFrameCount = Math.max(1, fallbackFrameCount + 1);
    }
    return publishTelemetrySnapshot(buildFallbackTelemetry(), { notify });
  }

  function driverHasTelemetry(driver) {
    return Boolean(driver && typeof driver.subscribeTelemetry === 'function');
  }

  function detachActiveDriverTelemetry() {
    if (activeDriverUnsub) {
      try {
        activeDriverUnsub();
      } catch {}
      activeDriverUnsub = null;
    }
  }

  function attachActiveDriverTelemetry(driver) {
    detachActiveDriverTelemetry();
    if (disposed || !driver) return;

    if (driverHasTelemetry(driver)) {
      try {
        const unsub = driver.subscribeTelemetry((rawSnap) => {
          if (disposed || driver !== activeDriver) return;
          const normalized = normalizeDriverTelemetry(rawSnap);
          publishTelemetrySnapshot(normalized, { notify: true });
        });
        activeDriverUnsub = typeof unsub === 'function' ? unsub : null;
      } catch {
        activeDriverUnsub = null;
      }
      try {
        const initialSnap = driver.getTelemetry?.();
        if (initialSnap) {
          publishTelemetrySnapshot(normalizeDriverTelemetry(initialSnap), { notify: false });
        }
      } catch {}
    } else {
      publishFallbackTelemetry({ incrementFrame: true, notify: true });
    }
  }

  function applyThinkingToDriver(driver, active) {
    if (!driver) return;
    if (typeof driver.setThinking === 'function') {
      driver.setThinking(active);
    } else {
      // Graceful degradation on chibi25d/vrm without mutating cached state.expression
      driver.setExpression?.(active ? 'listen' : state.expression);
    }
  }

  function applyUserTypingToDriver(driver, active, caret) {
    if (!driver) return;
    if (typeof driver.setUserTyping === 'function') {
      driver.setUserTyping(active, caret);
    } else {
      driver.setListening?.(Boolean(active || state.isListening));
    }
  }

  function applyBehaviorStateToDriver(driver, nextState, opts = {}) {
    if (!driver) return;
    if (typeof driver.setBehaviorState === 'function') {
      driver.setBehaviorState(nextState, opts);
      return;
    }
    if (typeof driver.setActivity === 'function') {
      driver.setActivity(nextState);
      return;
    }
    // Graceful degradation on chibi25d / vrm without permanently mutating cached state.expression
    if (THINKING_STATES.has(nextState)) {
      driver.setExpression?.('listen');
    } else if (LISTENING_STATES.has(nextState)) {
      driver.setListening?.(true);
      driver.setExpression?.('listen');
    } else if (SLEEPY_STATES.has(nextState)) {
      driver.setExpression?.('gentle');
    } else if (nextState.startsWith('reacting:')) {
      driver.triggerTapReaction?.();
    } else {
      driver.setListening?.(state.isListening);
      driver.setExpression?.(state.expression);
    }
  }

  function applyStateToDriver(driver) {
    if (!driver) return;
    try {
      driver.setRenderPaused?.(state.renderPaused);
      if (hasExternalTapGestures) {
        driver.setExternalTapGestures?.(state.externalTapGestures);
      }
      if (state.photoSource !== null) {
        forwardPhotoSource(driver, state.photoSource);
      }
      if (state.faceRig) {
        driver.setFaceRig?.(state.faceRig);
      }
      if (state.faceRigMeta) {
        driver.setFaceRigMeta?.({ ...state.faceRigMeta });
      }
      if (state.videoLoops) {
        forwardVideoLoops(driver, state.videoLoops);
      }
      driver.setPose?.(state.pose);
      driver.setExpression?.(state.expression);
      if (typeof driver.setVisemes === 'function') {
        driver.setVisemes({ ...state.visemes });
      } else {
        driver.setMouthOpen?.(state.mouthOpen);
      }
      if (hasPointerGaze) {
        driver.setGaze?.(state.gaze);
      }
      driver.setWatching?.(state.isWatching);
      driver.setListening?.(state.isListening);
      driver.setNightAmbience?.(state.nightAmbience);
      if (state.behaviorState) {
        applyBehaviorStateToDriver(driver, state.behaviorState, state.behaviorStateOpts);
      }
      if (state.isUserTyping) {
        applyUserTypingToDriver(driver, true, state.caretProgress);
      }
      if (state.isThinking) {
        applyThinkingToDriver(driver, true);
      }
    } catch {
      // Ignore non-fatal sync errors on driver init.
    }
  }

  function safeDisposeDriver(driver) {
    if (!driver) return;
    try {
      driver.dispose?.();
    } catch {
      // Ignore teardown errors.
    }
  }

  async function activateMode(targetMode, { allowFallback = true } = {}) {
    if (disposed) {
      return { ok: false, mode: state.mode, reason: 'disposed' };
    }

    const seq = ++switchSeq;
    const requested = registry.has(targetMode) ? targetMode : fallbackMode;
    const nextDriver = registry.get(requested);

    if (!nextDriver) {
      return { ok: false, mode: state.mode, reason: 'driver_not_found' };
    }

    if (activeDriver === nextDriver && activeMode === requested && state.status === 'ready') {
      return { ok: true, mode: requested };
    }

    const prevDriver = activeDriver;
    if (prevDriver && prevDriver !== nextDriver) {
      detachActiveDriverTelemetry();
      safeDisposeDriver(prevDriver);
      activeDriver = null;
      activeMode = null;
    }

    state.mode = requested;
    const loadingMessage =
      requested === AVATAR_MODES.VRM_3D
        ? '正在载入 3D 具身模型...'
        : requested === AVATAR_MODES.LIVE_PHOTO
          ? '正在激活单图动态化身...'
          : '正在切换立绘舞台...';
    emitStatus('loading', loadingMessage);

    let mountResult = { ok: true };
    const shouldHeadlessMountLivePhoto =
      !containerEl && requested === AVATAR_MODES.LIVE_PHOTO && typeof nextDriver.mount === 'function';
    if ((containerEl || shouldHeadlessMountLivePhoto) && typeof nextDriver.mount === 'function') {
      try {
        const res = await nextDriver.mount(containerEl);
        mountResult = res && typeof res === 'object' ? res : { ok: Boolean(res !== false) };
      } catch (err) {
        mountResult = {
          ok: false,
          reason: err?.code || 'mount_exception',
          userMessage: err?.message || '具身舞台加载失败'
        };
      }
    }

    // If a newer mode switch started while awaiting mount, discard this stale result.
    if (disposed || seq !== switchSeq) {
      safeDisposeDriver(nextDriver);
      return { ok: false, mode: state.mode, reason: 'superseded' };
    }

    if (mountResult.ok) {
      activeDriver = nextDriver;
      activeMode = requested;
      applyStateToDriver(activeDriver);
      attachActiveDriverTelemetry(activeDriver);
      emitStatus('ready', mountResult.statusMessage || '');
      try {
        onModeChange({ mode: requested, driver: activeDriver });
      } catch {}
      return { ok: true, mode: requested, ...mountResult };
    }

    // Mount failed -> dispose failed driver and silently fall back to Tier 1 (chibi25d).
    safeDisposeDriver(nextDriver);
    const reason = mountResult.reason || 'mount_failed';
    const userMessage =
      mountResult.userMessage ||
      (requested === AVATAR_MODES.LIVE_PHOTO
        ? '单图动态化身加载失败，已自动切回 Q 版立绘'
        : '3D 占位模型加载失败，已自动切回 Q 版立绘，也可直接导入本地 .vrm');

    if (allowFallback && requested !== fallbackMode && registry.has(fallbackMode)) {
      const fbDriver = registry.get(fallbackMode);
      state.mode = fallbackMode;
      let fbRes = { ok: true };
      const shouldHeadlessMountFb =
        !containerEl && fallbackMode === AVATAR_MODES.LIVE_PHOTO && typeof fbDriver.mount === 'function';
      if ((containerEl || shouldHeadlessMountFb) && typeof fbDriver.mount === 'function') {
        try {
          const res = await fbDriver.mount(containerEl);
          fbRes = res && typeof res === 'object' ? res : { ok: true };
        } catch {
          fbRes = { ok: false };
        }
      }
      if (disposed || seq !== switchSeq) {
        safeDisposeDriver(fbDriver);
        return { ok: false, mode: state.mode, reason: 'superseded' };
      }
      activeDriver = fbRes.ok ? fbDriver : null;
      activeMode = fbRes.ok ? fallbackMode : null;
      applyStateToDriver(activeDriver);
      if (fbRes.ok) {
        attachActiveDriverTelemetry(activeDriver);
      } else {
        detachActiveDriverTelemetry();
      }
      emitStatus('fallback', userMessage);
      try {
        onModeChange({ mode: fallbackMode, driver: activeDriver, fallback: true });
      } catch {}
      try {
        onFallback({ from: requested, to: fallbackMode, reason, userMessage });
      } catch {}
      return {
        ok: false,
        fallback: true,
        mode: fallbackMode,
        reason,
        userMessage
      };
    }

    detachActiveDriverTelemetry();
    emitStatus('fallback', userMessage);
    return { ok: false, fallback: false, mode: state.mode, reason, userMessage };
  }

  function registerDriver(modeKey, driver) {
    if (!modeKey || !driver) return;
    registry.set(modeKey, driver);
  }

  async function mount(el, mode = state.mode) {
    containerEl = el || null;
    if (containerEl && typeof window !== 'undefined' && apiRef) {
      try {
        window.__avatarDriver = apiRef;
      } catch {}
    }
    return activateMode(mode);
  }

  async function setMode(mode) {
    return activateMode(mode);
  }

  function setRenderPaused(paused) {
    state.renderPaused = Boolean(paused);
    activeDriver?.setRenderPaused?.(state.renderPaused);
  }

  function setPose(poseId) {
    const normalized = normalizePose(poseId);
    state.pose = normalized;
    state.expression = state.isWatching ? 'listen' : mapPoseToExpression(normalized);
    try {
      activeDriver?.setPose?.(normalized);
      activeDriver?.setExpression?.(state.expression);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setExpression(exprId) {
    const normalized = normalizeExpression(exprId);
    state.expression = normalized;
    try {
      activeDriver?.setExpression?.(normalized);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setVisemes(visemes = {}) {
    const normalized = normalizeVisemes(visemes);
    state.visemes = normalized;
    state.mouthOpen = normalized.open;
    try {
      if (typeof activeDriver?.setVisemes === 'function') {
        activeDriver.setVisemes({ ...normalized });
      } else {
        activeDriver?.setMouthOpen?.(normalized.open);
      }
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setMouthOpen(value0to1) {
    if (value0to1 && typeof value0to1 === 'object') {
      setVisemes(value0to1);
      return;
    }
    const clamped = clamp(value0to1, 0, 1);
    state.mouthOpen = clamped;
    state.visemes = { open: clamped, aa: clamped, ih: 0, ou: 0, ee: 0, oh: 0 };
    try {
      activeDriver?.setMouthOpen?.(clamped);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setGaze(coords = {}) {
    const x = clamp(coords?.x ?? 0, -1, 1);
    const y = clamp(coords?.y ?? 0, -1, 1);
    hasPointerGaze = true;
    state.gaze = { x, y };
    try {
      activeDriver?.setGaze?.(state.gaze);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function playMotion(actionId) {
    if (typeof actionId !== 'string' || !actionId) return;
    const pose = mapActionToPose(actionId);
    state.pose = pose;
    if (actionId === 'listen') {
      state.expression = 'listen';
    } else {
      state.expression = mapPoseToExpression(pose);
    }
    try {
      activeDriver?.playMotion?.(actionId);
      activeDriver?.setExpression?.(state.expression);
    } catch {}
  }

  function setWatching(flag) {
    const next = Boolean(flag);
    state.isWatching = next;
    state.expression = next ? 'listen' : mapPoseToExpression(state.pose);
    try {
      activeDriver?.setWatching?.(next);
      activeDriver?.setExpression?.(state.expression);
    } catch {}
  }

  function setNightAmbience(enabled) {
    state.nightAmbience = Boolean(enabled);
    try {
      activeDriver?.setNightAmbience?.(state.nightAmbience);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setPhotoSource(src) {
    const normalized = normalizePhotoSource(src);
    state.photoSource = normalized;
    const seen = new Set();
    if (activeDriver) {
      forwardPhotoSource(activeDriver, normalized);
      seen.add(activeDriver);
    }
    for (const driver of registry.values()) {
      if (driver && !seen.has(driver) && typeof driver.setPhotoSource === 'function') {
        forwardPhotoSource(driver, normalized);
        seen.add(driver);
      }
    }
  }

  function setFaceRig(rig) {
    state.faceRig = rig && typeof rig === 'object' ? { ...rig } : null;
    const embeddedMeta = normalizeFaceRigMeta(rig);
    if (embeddedMeta) {
      state.faceRigMeta = { ...(state.faceRigMeta || {}), ...embeddedMeta };
    }
    try {
      activeDriver?.setFaceRig?.(state.faceRig);
      const livePhotoDriver = registry.get(AVATAR_MODES.LIVE_PHOTO);
      if (livePhotoDriver && livePhotoDriver !== activeDriver) {
        livePhotoDriver.setFaceRig?.(state.faceRig);
      }
    } catch {}
  }

  function setFaceRigMeta(meta) {
    const normalized = normalizeFaceRigMeta(meta);
    state.faceRigMeta = normalized;
    try {
      const payload = normalized ? { ...normalized } : null;
      activeDriver?.setFaceRigMeta?.(payload);
      const livePhotoDriver = registry.get(AVATAR_MODES.LIVE_PHOTO);
      if (livePhotoDriver && livePhotoDriver !== activeDriver) {
        livePhotoDriver.setFaceRigMeta?.(payload);
      }
    } catch {}
  }

  function setListening(flag) {
    state.isListening = Boolean(flag);
    try {
      activeDriver?.setListening?.(state.isListening);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setThinking(active) {
    const next = Boolean(active);
    state.isThinking = next;
    if (next) {
      state.behaviorState = 'thinking';
    } else if (state.behaviorState === 'thinking') {
      state.behaviorState = 'idle';
    }
    try {
      applyThinkingToDriver(activeDriver, next);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setUserTyping(active, caretProgress) {
    state.isUserTyping = Boolean(active);
    const hasCaret = typeof caretProgress === 'number' && Number.isFinite(caretProgress);
    if (hasCaret) {
      state.caretProgress = clamp(caretProgress, 0, 1);
    }
    try {
      applyUserTypingToDriver(activeDriver, state.isUserTyping, hasCaret ? state.caretProgress : undefined);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setBehaviorState(nextState, opts = {}) {
    const normalized = typeof nextState === 'string' && nextState.trim() ? nextState.trim().toLowerCase() : 'idle';
    const clonedOpts = opts && typeof opts === 'object' ? { ...opts } : {};
    state.behaviorState = normalized;
    state.behaviorStateOpts = clonedOpts;

    if (THINKING_STATES.has(normalized)) {
      state.isThinking = true;
    } else if (normalized === 'idle' || SPEAKING_STATES.has(normalized)) {
      state.isThinking = false;
    }

    try {
      applyBehaviorStateToDriver(activeDriver, normalized, clonedOpts);
    } catch {}
    if (!driverHasTelemetry(activeDriver)) {
      publishFallbackTelemetry({ incrementFrame: false, notify: true });
    }
  }

  function setActivity(activityId) {
    setBehaviorState(activityId);
  }

  function triggerTapReaction() {
    try {
      activeDriver?.triggerTapReaction?.();
    } catch {}
  }

  function triggerReaction(kind, opts = {}) {
    try {
      if (typeof activeDriver?.triggerReaction === 'function') {
        activeDriver.triggerReaction(kind, opts);
      } else {
        activeDriver?.triggerTapReaction?.();
      }
    } catch {}
  }

  function triggerBlink(opts = {}) {
    try {
      activeDriver?.triggerBlink?.(opts);
    } catch {}
  }

  function setVideoLoops(slotMap) {
    const normalized = normalizeVideoLoops(slotMap);
    state.videoLoops = normalized;
    if (activeDriver && typeof activeDriver.setVideoLoops === 'function') {
      forwardVideoLoops(activeDriver, normalized);
    }
  }

  function setExternalTapGestures(flag) {
    hasExternalTapGestures = true;
    state.externalTapGestures = Boolean(flag);
    try {
      activeDriver?.setExternalTapGestures?.(state.externalTapGestures);
    } catch {}
  }

  function subscribeTelemetry(listener) {
    if (typeof listener !== 'function' || disposed) {
      return () => {};
    }
    telemetryListeners.add(listener);
    return () => {
      telemetryListeners.delete(listener);
    };
  }

  function getTelemetry() {
    if (activeDriver && typeof activeDriver.getTelemetry === 'function') {
      try {
        const raw = activeDriver.getTelemetry();
        if (raw) {
          return normalizeDriverTelemetry(raw);
        }
      } catch {}
    }
    if (lastTelemetry) {
      return normalizeDriverTelemetry(lastTelemetry);
    }
    return buildFallbackTelemetry();
  }

  function stepFrameForTest(dtSec) {
    if (disposed) {
      return getTelemetry();
    }
    if (activeDriver && typeof activeDriver.stepFrameForTest === 'function') {
      try {
        const raw = activeDriver.stepFrameForTest(dtSec);
        const normalized = normalizeDriverTelemetry(raw);
        // Avoid double-notifying if subscribeTelemetry already fanned out during stepFrameForTest
        publishTelemetrySnapshot(normalized, { notify: !activeDriverUnsub });
        return normalized;
      } catch {}
    }
    return publishFallbackTelemetry({ incrementFrame: true, notify: true });
  }

  function captureSnapshot(options = {}) {
    if (disposed || !activeDriver || typeof activeDriver.captureSnapshot !== 'function') {
      return { ok: false, reason: 'snapshot_unavailable', dataUrl: '' };
    }
    try {
      return activeDriver.captureSnapshot(options);
    } catch (err) {
      return {
        ok: false,
        reason: 'snapshot_exception',
        message: err?.message || '',
        dataUrl: ''
      };
    }
  }

  async function loadCustomVrm(fileOrUrl) {
    const vrmDriver = registry.get(AVATAR_MODES.VRM_3D);
    if (!vrmDriver || typeof vrmDriver.loadCustomModel !== 'function') {
      return { ok: false, reason: 'vrm_driver_unavailable', userMessage: '3D 驱动未就绪' };
    }
    if (activeMode !== AVATAR_MODES.VRM_3D) {
      const switched = await activateMode(AVATAR_MODES.VRM_3D, { allowFallback: false });
      if (!switched.ok) {
        // Still allow custom local VRM load if the only failure was remote placeholder timeout.
        if (switched.reason !== 'vrm_load_failed' && switched.reason !== 'vrm_timeout') {
          await activateMode(fallbackMode, { allowFallback: false });
          return switched;
        }
      }
    }
    emitStatus('loading', '正在载入本地 .vrm 模型...');
    try {
      const res = await vrmDriver.loadCustomModel(fileOrUrl);
      if (res && res.ok) {
        activeDriver = vrmDriver;
        activeMode = AVATAR_MODES.VRM_3D;
        state.mode = AVATAR_MODES.VRM_3D;
        applyStateToDriver(activeDriver);
        attachActiveDriverTelemetry(activeDriver);
        emitStatus('ready', res.statusMessage || '已载入本地 VRM 模型');
        try {
          onModeChange({ mode: AVATAR_MODES.VRM_3D, driver: activeDriver });
        } catch {}
        return res;
      }
      const errMsg = res?.userMessage || '本地 .vrm 模型解析失败，请确认文件完整。';
      emitStatus('fallback', errMsg);
      return { ok: false, reason: res?.reason || 'custom_vrm_failed', userMessage: errMsg };
    } catch (err) {
      const errMsg = err?.message || '本地 .vrm 模型载入出错';
      emitStatus('fallback', errMsg);
      return { ok: false, reason: 'custom_vrm_exception', userMessage: errMsg };
    }
  }

  function resize() {
    try {
      activeDriver?.resize?.();
    } catch {}
  }

  function resetCamera() {
    try {
      activeDriver?.resetCamera?.();
    } catch {}
  }

  function setTransparentBackground(enabled) {
    try {
      activeDriver?.setTransparentBackground?.(Boolean(enabled));
    } catch {}
  }

  function getMode() {
    return state.mode;
  }

  function getState() {
    return {
      ...state,
      visemes: { ...state.visemes },
      gaze: { ...state.gaze },
      faceRig: state.faceRig ? { ...state.faceRig } : null,
      faceRigMeta: state.faceRigMeta ? { ...state.faceRigMeta } : null,
      behaviorStateOpts: { ...state.behaviorStateOpts },
      videoLoops: state.videoLoops ? { ...state.videoLoops } : null
    };
  }

  function dispose() {
    disposed = true;
    switchSeq += 1;
    detachActiveDriverTelemetry();
    telemetryListeners.clear();
    safeDisposeDriver(activeDriver);
    activeDriver = null;
    activeMode = null;
    containerEl = null;
    state.status = 'disposed';

    if (typeof window !== 'undefined') {
      try {
        if (lastPublishedWindowState && window.__avatarState === lastPublishedWindowState) {
          delete window.__avatarState;
        }
        if (apiRef && window.__avatarDriver === apiRef) {
          delete window.__avatarDriver;
        }
      } catch {}
    }
    lastPublishedWindowState = null;
    lastTelemetry = null;
  }

  const api = {
    registerDriver,
    mount,
    setMode,
    setRenderPaused,
    getMode,
    getState,
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setListening,
    setThinking,
    setUserTyping,
    setBehaviorState,
    setActivity,
    setNightAmbience,
    setPhotoSource,
    setFaceRig,
    setFaceRigMeta,
    setVideoLoops,
    setExternalTapGestures,
    triggerTapReaction,
    triggerReaction,
    triggerBlink,
    subscribeTelemetry,
    getTelemetry,
    stepFrameForTest,
    captureSnapshot,
    loadCustomVrm,
    resetCamera,
    setTransparentBackground,
    resize,
    dispose
  };
  apiRef = api;
  return api;
}
