// Unified AvatarDriver abstraction and runtime manager.
// Inspired by moeru-ai/airi's stage-ui decoupling: business logic (sceneKernel / playbackEngine / lipSync)
// only talks to AvatarDriverManager and never couples to 2.5D DOM or Three.js VRM internals.
// Pure ES Module; safe to import in Node 22 headless environments.

export const AVATAR_MODES = Object.freeze({
  CHIBI_25D: 'chibi25d',
  VRM_3D: 'vrm',
  LIVE_PHOTO: 'livephoto'
});

const VALID_POSES = new Set(['idle', 'towel', 'soft']);
const VALID_EXPRESSIONS = new Set(['neutral', 'proud', 'blush', 'gentle', 'listen']);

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
    const open = clamp(visemes?.open ?? 0, 0, 1);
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
    isListening: false,
    renderPaused: false,
    status: 'idle', // 'idle' | 'loading' | 'ready' | 'fallback' | 'disposed'
    statusMessage: ''
  };

  let containerEl = null;
  let activeDriver = null;
  let activeMode = null;
  let switchSeq = 0;
  let disposed = false;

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

  function applyStateToDriver(driver) {
    if (!driver) return;
    try {
      driver.setRenderPaused?.(state.renderPaused);
      if (state.photoSource !== null) {
        forwardPhotoSource(driver, state.photoSource);
      }
      if (state.faceRig) {
        driver.setFaceRig?.(state.faceRig);
      }
      driver.setPose?.(state.pose);
      driver.setExpression?.(state.expression);
      if (typeof driver.setVisemes === 'function') {
        driver.setVisemes({ ...state.visemes });
      } else {
        driver.setMouthOpen?.(state.mouthOpen);
      }
      driver.setGaze?.(state.gaze);
      driver.setWatching?.(state.isWatching);
      driver.setListening?.(state.isListening);
      driver.setNightAmbience?.(state.nightAmbience);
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
    if (containerEl && typeof nextDriver.mount === 'function') {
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
      if (containerEl && typeof fbDriver.mount === 'function') {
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

    emitStatus('fallback', userMessage);
    return { ok: false, fallback: false, mode: state.mode, reason, userMessage };
  }

  function registerDriver(modeKey, driver) {
    if (!modeKey || !driver) return;
    registry.set(modeKey, driver);
  }

  async function mount(el, mode = state.mode) {
    containerEl = el || null;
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
  }

  function setExpression(exprId) {
    const normalized = normalizeExpression(exprId);
    state.expression = normalized;
    try {
      activeDriver?.setExpression?.(normalized);
    } catch {}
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
  }

  function setGaze(coords = {}) {
    const x = clamp(coords?.x ?? 0, -1, 1);
    const y = clamp(coords?.y ?? 0, -1, 1);
    state.gaze = { x, y };
    try {
      activeDriver?.setGaze?.(state.gaze);
    } catch {}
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
    try {
      activeDriver?.setFaceRig?.(state.faceRig);
      const livePhotoDriver = registry.get(AVATAR_MODES.LIVE_PHOTO);
      if (livePhotoDriver && livePhotoDriver !== activeDriver) {
        livePhotoDriver.setFaceRig?.(state.faceRig);
      }
    } catch {}
  }

  function setListening(flag) {
    state.isListening = Boolean(flag);
    try {
      activeDriver?.setListening?.(state.isListening);
    } catch {}
  }

  function triggerTapReaction() {
    try {
      activeDriver?.triggerTapReaction?.();
    } catch {}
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
      faceRig: state.faceRig ? { ...state.faceRig } : null
    };
  }

  function dispose() {
    disposed = true;
    switchSeq += 1;
    safeDisposeDriver(activeDriver);
    activeDriver = null;
    activeMode = null;
    containerEl = null;
    state.status = 'disposed';
  }

  return {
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
    setNightAmbience,
    setPhotoSource,
    setFaceRig,
    triggerTapReaction,
    captureSnapshot,
    loadCustomVrm,
    resetCamera,
    setTransparentBackground,
    resize,
    dispose
  };
}
