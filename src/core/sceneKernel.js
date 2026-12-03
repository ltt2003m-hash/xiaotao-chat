// Scene Kernel: deterministic finite-state machine for scene entry, turn lifecycle,
// whitelisted action validation, staleness rejection, and instant local cancellation.
// Pure ES Module — zero DOM dependencies, compatible with modern browsers and Node 22.

import {
  SCENE_ID,
  SCENES,
  STAGE_POSES,
  ALLOWED_ACTIONS,
  INITIAL_SCENE_STATE,
  cloneInitialSceneState,
  getSceneConfig,
  isKnownSceneId,
  resolveSceneId,
  isAllowedAction,
  getAllowedActionList,
  parseSceneFromUrl
} from '../config/scenes.js';
import {
  createId,
  EVENT_TYPES,
  createEvent
} from './events.js';

const VALID_INTERACTION_STATES = new Set([
  'idle',
  'listening',
  'generating',
  'stopping',
  'offline_view'
]);

const KNOWN_PROP_KEYS = Array.from(
  new Set(
    Object.values(SCENES).flatMap((scene) => Object.keys(scene.props || {}))
  )
);

const ACTION_PROP_PATCHES = Object.freeze({
  hand_towel: Object.freeze({ towel: 'handed_to_user' }),
  finish_action: Object.freeze({ towel: 'set_aside' })
});

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function normalizePositiveInt(value, fallback = 1) {
  const num = Number(value);
  if (Number.isFinite(num) && Math.floor(num) >= 1) {
    return Math.floor(num);
  }
  return fallback;
}

function normalizeNonNegativeInt(value, fallback = 0) {
  const num = Number(value);
  if (Number.isFinite(num) && Math.floor(num) >= 0) {
    return Math.floor(num);
  }
  return fallback;
}

function cloneCurrentAction(action) {
  if (!isPlainObject(action)) return null;
  return {
    actionId: action.actionId,
    action: action.action,
    runId: action.runId ?? null,
    sceneRevision: action.sceneRevision,
    startedAt: action.startedAt
  };
}

function normalizeEntryInput(source, sceneId) {
  let resolvedSceneId = SCENE_ID;
  let resolvedSource = 'web_default';

  const rawScene = typeof sceneId === 'string' ? sceneId.trim() : '';
  const rawSource = typeof source === 'string' ? source.trim() : '';

  if (rawScene.startsWith('?') || rawScene.includes('scene=')) {
    const parsed = parseSceneFromUrl(rawScene.startsWith('?') ? rawScene : `?${rawScene}`);
    resolvedSceneId = parsed.sceneId;
    resolvedSource = parsed.source;
  } else if (rawScene) {
    resolvedSceneId = isKnownSceneId(rawScene) ? resolveSceneId(rawScene) : rawScene;
  }

  if (rawSource.startsWith('?') || rawSource.includes('scene=')) {
    const parsed = parseSceneFromUrl(rawSource.startsWith('?') ? rawSource : `?${rawSource}`);
    resolvedSceneId = parsed.sceneId;
    resolvedSource = parsed.source;
  } else if (rawSource) {
    resolvedSource = rawSource.toLowerCase();
  }

  return {
    sceneId: resolvedSceneId,
    source: resolvedSource
  };
}

function buildCatchupHint(latestConfirmedMemory) {
  if (!latestConfirmedMemory) return null;

  let text = '';
  if (typeof latestConfirmedMemory === 'string') {
    text = latestConfirmedMemory.trim();
  } else if (isPlainObject(latestConfirmedMemory)) {
    if (
      latestConfirmedMemory.deleted === true ||
      Boolean(latestConfirmedMemory.deletedAt) ||
      latestConfirmedMemory.confirmed === false
    ) {
      return null;
    }
    if (typeof latestConfirmedMemory.text === 'string') {
      text = latestConfirmedMemory.text.trim();
    }
  }

  if (!text) return null;
  const snippet = text.length > 36 ? `${text.slice(0, 36)}…` : text;
  return `先擦干头发歇口气。你先前托我记着的「${snippet}」，我一直留着心呢，今天好些了吗？`;
}

function sanitizeDanglingRunState(normalizedState) {
  const hasDanglingRun =
    normalizedState.activeRunId !== null ||
    normalizedState.interactionState === 'generating' ||
    normalizedState.interactionState === 'stopping' ||
    normalizedState.currentAction !== null;

  if (hasDanglingRun) {
    normalizedState.activeRunId = null;
    normalizedState.currentAction = null;
    if (normalizedState.interactionState !== 'offline_view') {
      normalizedState.interactionState = 'idle';
    }
  }
  return normalizedState;
}

function buildNormalizedState(snapshot, fallbackSessionId) {
  const base = cloneInitialSceneState();
  const src = isPlainObject(snapshot) ? snapshot : {};

  const props = { ...base.props };
  if (isPlainObject(src.props)) {
    for (const key of Object.keys(src.props)) {
      if (key === '__proto__' || key === 'constructor' || key === 'prototype') {
        continue;
      }
      if (typeof src.props[key] === 'string') {
        props[key] = src.props[key];
      }
    }
  }

  let currentAction = null;
  if (
    isPlainObject(src.currentAction) &&
    typeof src.currentAction.actionId === 'string' &&
    src.currentAction.actionId.length > 0 &&
    isAllowedAction(src.currentAction.action)
  ) {
    currentAction = {
      actionId: src.currentAction.actionId,
      action: src.currentAction.action,
      runId: typeof src.currentAction.runId === 'string' && src.currentAction.runId.length > 0
        ? src.currentAction.runId
        : null,
      sceneRevision: normalizePositiveInt(src.currentAction.sceneRevision, base.sceneRevision),
      startedAt: typeof src.currentAction.startedAt === 'number'
        ? src.currentAction.startedAt
        : Date.now()
    };
  }

  const pose =
    typeof src.pose === 'string' && Object.prototype.hasOwnProperty.call(STAGE_POSES, src.pose)
      ? src.pose
      : base.pose;

  const interactionState =
    typeof src.interactionState === 'string' && VALID_INTERACTION_STATES.has(src.interactionState)
      ? src.interactionState
      : base.interactionState;

  const sessionId =
    typeof src.sessionId === 'string' && src.sessionId.trim().length > 0
      ? src.sessionId.trim()
      : fallbackSessionId;

  return {
    sceneId:
      typeof src.sceneId === 'string' && src.sceneId.trim().length > 0
        ? src.sceneId.trim()
        : base.sceneId,
    sceneTitle:
      typeof src.sceneTitle === 'string' && src.sceneTitle.trim().length > 0
        ? src.sceneTitle.trim()
        : base.sceneTitle,
    props,
    pose,
    currentAction,
    interactionState,
    nightAmbience:
      typeof src.nightAmbience === 'boolean' ? src.nightAmbience : base.nightAmbience,
    rainAudioEnabled:
      typeof src.rainAudioEnabled === 'boolean' ? src.rainAudioEnabled : base.rainAudioEnabled,
    draftWatchEnabled:
      typeof src.draftWatchEnabled === 'boolean' ? src.draftWatchEnabled : base.draftWatchEnabled,
    sceneRevision: normalizePositiveInt(src.sceneRevision, base.sceneRevision),
    activeRunId:
      typeof src.activeRunId === 'string' && src.activeRunId.length > 0
        ? src.activeRunId
        : null,
    turnCounter: normalizeNonNegativeInt(src.turnCounter, base.turnCounter),
    lastVisitedAt: src.lastVisitedAt ?? base.lastVisitedAt,
    sessionId
  };
}

export function createSceneKernel({
  initialState = null,
  sessionId = createId('sess'),
  diagnostics = null
} = {}) {
  const defaultSessionId =
    typeof sessionId === 'string' && sessionId.trim().length > 0
      ? sessionId.trim()
      : createId('sess');

  let state = sanitizeDanglingRunState(buildNormalizedState(initialState, defaultSessionId));
  const listeners = new Set();

  function recordDiagnostic(event, meta) {
    if (!diagnostics) return;
    try {
      if (typeof diagnostics.record === 'function') {
        diagnostics.record(event, meta);
      } else if (typeof diagnostics === 'function') {
        diagnostics(event, meta);
      }
    } catch {
      // Never allow observability errors to break kernel state transitions.
    }
  }

  function getSnapshot() {
    return {
      sceneId: state.sceneId,
      sceneTitle: state.sceneTitle,
      props: { ...state.props },
      pose: state.pose,
      currentAction: cloneCurrentAction(state.currentAction),
      interactionState: state.interactionState,
      nightAmbience: state.nightAmbience,
      rainAudioEnabled: state.rainAudioEnabled,
      draftWatchEnabled: state.draftWatchEnabled,
      sceneRevision: state.sceneRevision,
      activeRunId: state.activeRunId,
      turnCounter: state.turnCounter,
      lastVisitedAt: state.lastVisitedAt,
      sessionId: state.sessionId
    };
  }

  function notify() {
    if (listeners.size === 0) return;
    for (const listener of [...listeners]) {
      try {
        listener(getSnapshot());
      } catch {
        // Isolate subscriber failures so remaining listeners still receive updates.
      }
    }
  }

  function recordStaleDrop({
    reason,
    runId = null,
    sceneRevision = state.sceneRevision,
    actionId = null,
    action = null
  }) {
    const payload = {
      reason,
      droppedReason: reason
    };
    if (action !== null && action !== undefined) {
      payload.action = action;
    }
    const event = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId: runId ?? null,
      sceneRevision: typeof sceneRevision === 'number' ? sceneRevision : state.sceneRevision,
      type: EVENT_TYPES.STALE_DROPPED,
      actionId: actionId ?? null,
      payload
    });
    recordDiagnostic(event);
    return event;
  }

  function hydrate(snapshot, { preserveActiveRun = false } = {}) {
    const normalized = buildNormalizedState(snapshot, state.sessionId || defaultSessionId);
    state = preserveActiveRun ? normalized : sanitizeDanglingRunState(normalized);
    notify();
    return getSnapshot();
  }

  function enterScene({
    source = 'web_default',
    sceneId = SCENE_ID,
    latestConfirmedMemory = null
  } = {}) {
    const normalized = normalizeEntryInput(source, sceneId);
    const previousVisitedAt = state.lastVisitedAt;
    const sceneConfig = isKnownSceneId(normalized.sceneId)
      ? getSceneConfig(normalized.sceneId)
      : null;

    state.sceneId = normalized.sceneId;
    if (sceneConfig) {
      state.sceneTitle = sceneConfig.title;
      state.props = { ...sceneConfig.props };
      state.pose = sceneConfig.defaultPose || 'towel';
      if (sceneConfig.id === 'late-night') {
        state.nightAmbience = true;
      }
    } else {
      state.props = { ...INITIAL_SCENE_STATE.props };
      state.pose = 'towel';
    }
    state.sceneRevision += 1;
    state.activeRunId = null;
    state.currentAction = null;
    state.interactionState = 'idle';
    state.lastVisitedAt = Date.now();

    const catchupHint = buildCatchupHint(latestConfirmedMemory);
    const gentleHint = sceneConfig?.gentleHint || null;

    const event = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId: null,
      sceneRevision: state.sceneRevision,
      type: EVENT_TYPES.SCENE_ENTER,
      payload: {
        source: normalized.source,
        sceneId: state.sceneId,
        pose: state.pose,
        hasCatchupMemory: Boolean(catchupHint),
        previousVisitedAt
      }
    });

    recordDiagnostic(event);
    notify();

    return {
      event,
      state: getSnapshot(),
      allowedActions: getAllowedActionList(),
      catchupHint,
      gentleHint
    };
  }

  function startTurn() {
    state.turnCounter += 1;
    const runId = createId('run');
    state.activeRunId = runId;
    if (state.currentAction && state.currentAction.runId !== null) {
      state.currentAction = null;
    }
    state.interactionState = 'generating';

    const event = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId,
      sceneRevision: state.sceneRevision,
      type: EVENT_TYPES.TURN_START
    });

    recordDiagnostic(event);
    notify();

    return {
      runId,
      turnId: state.turnCounter,
      sceneRevision: state.sceneRevision,
      event
    };
  }

  function finishTurn({ runId, sceneRevision } = {}) {
    const revisionMatches =
      typeof sceneRevision === 'number' && sceneRevision === state.sceneRevision;
    const runMatches =
      state.activeRunId !== null && typeof runId === 'string' && runId === state.activeRunId;

    if (!revisionMatches || !runMatches) {
      recordStaleDrop({
        reason: 'stale',
        runId: runId ?? null,
        sceneRevision
      });
      return { ok: false, reason: 'stale' };
    }

    state.interactionState = 'idle';
    state.activeRunId = null;
    notify();

    return { ok: true };
  }

  function validateAndApplyAction(actionEvent) {
    if (!isPlainObject(actionEvent)) {
      recordStaleDrop({ reason: 'invalid_event' });
      return { ok: false, reason: 'invalid_event' };
    }

    const incomingRunId =
      typeof actionEvent.runId === 'string' && actionEvent.runId.length > 0
        ? actionEvent.runId
        : null;
    const incomingRevision = actionEvent.sceneRevision;

    const rawAction =
      typeof actionEvent.action === 'string' && actionEvent.action.length > 0
        ? actionEvent.action
        : typeof actionEvent.payload?.action === 'string' && actionEvent.payload.action.length > 0
          ? actionEvent.payload.action
          : typeof actionEvent.actionId === 'string' && actionEvent.actionId.length > 0
            ? actionEvent.actionId
            : null;

    const rawActionId =
      typeof actionEvent.actionId === 'string' && actionEvent.actionId.length > 0
        ? actionEvent.actionId
        : null;

    if (typeof incomingRevision !== 'number' || incomingRevision !== state.sceneRevision) {
      recordStaleDrop({
        reason: 'stale_revision',
        runId: incomingRunId,
        sceneRevision: incomingRevision,
        actionId: rawActionId,
        action: rawAction
      });
      return { ok: false, reason: 'stale_revision' };
    }

    if (incomingRunId !== null && incomingRunId !== state.activeRunId) {
      recordStaleDrop({
        reason: 'stale_run',
        runId: incomingRunId,
        sceneRevision: incomingRevision,
        actionId: rawActionId,
        action: rawAction
      });
      return { ok: false, reason: 'stale_run' };
    }

    if (!isAllowedAction(rawAction)) {
      recordStaleDrop({
        reason: 'disallowed_action',
        runId: incomingRunId,
        sceneRevision: incomingRevision,
        actionId: rawActionId,
        action: rawAction
      });
      return { ok: false, reason: 'disallowed_action' };
    }

    const actionSpec = ALLOWED_ACTIONS[rawAction];
    const actionRecord = {
      actionId: rawActionId || createId('act'),
      action: rawAction,
      runId: incomingRunId,
      sceneRevision: state.sceneRevision,
      startedAt: Date.now()
    };

    state.currentAction = { ...actionRecord };
    state.pose = actionSpec.pose;

    const builtInPatch = Object.prototype.hasOwnProperty.call(ACTION_PROP_PATCHES, rawAction)
      ? ACTION_PROP_PATCHES[rawAction]
      : null;
    if (builtInPatch) {
      state.props = { ...state.props, ...builtInPatch };
    }

    const customProps = isPlainObject(actionEvent.props)
      ? actionEvent.props
      : isPlainObject(actionEvent.payload?.props)
        ? actionEvent.payload.props
        : null;
    if (customProps) {
      const nextProps = { ...state.props };
      for (const key of KNOWN_PROP_KEYS) {
        if (typeof customProps[key] === 'string' && customProps[key].length > 0) {
          nextProps[key] = customProps[key];
        }
      }
      state.props = nextProps;
    }

    if (rawAction === 'listen' && state.activeRunId === null) {
      state.interactionState = 'listening';
    }

    const startEvent = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId: actionRecord.runId,
      sceneRevision: state.sceneRevision,
      type: EVENT_TYPES.ACTION_START,
      actionId: actionRecord.actionId,
      payload: {
        action: actionRecord.action,
        pose: state.pose
      }
    });

    recordDiagnostic(startEvent);
    notify();

    return {
      ok: true,
      actionRecord: { ...actionRecord },
      state: getSnapshot()
    };
  }

  function completeAction({ actionId, runId = null, sceneRevision } = {}) {
    const incomingRunId =
      typeof runId === 'string' && runId.length > 0 ? runId : null;

    if (!state.currentAction) {
      recordStaleDrop({
        reason: 'no_active_action',
        runId: incomingRunId,
        sceneRevision,
        actionId: actionId ?? null
      });
      return { ok: false, reason: 'no_active_action' };
    }

    if (typeof actionId !== 'string' || actionId !== state.currentAction.actionId) {
      recordStaleDrop({
        reason: 'action_mismatch',
        runId: incomingRunId,
        sceneRevision,
        actionId: actionId ?? null,
        action: state.currentAction.action
      });
      return { ok: false, reason: 'action_mismatch' };
    }

    if (
      typeof sceneRevision !== 'number' ||
      sceneRevision !== state.sceneRevision ||
      sceneRevision !== state.currentAction.sceneRevision
    ) {
      recordStaleDrop({
        reason: 'stale_revision',
        runId: incomingRunId,
        sceneRevision,
        actionId,
        action: state.currentAction.action
      });
      return { ok: false, reason: 'stale_revision' };
    }

    const expectedRunId = state.currentAction.runId ?? null;
    if (
      incomingRunId !== expectedRunId ||
      (state.activeRunId !== null && expectedRunId !== null && state.activeRunId !== expectedRunId)
    ) {
      recordStaleDrop({
        reason: 'stale_run',
        runId: incomingRunId,
        sceneRevision,
        actionId,
        action: state.currentAction.action
      });
      return { ok: false, reason: 'stale_run' };
    }

    const completed = cloneCurrentAction(state.currentAction);
    const spec = ALLOWED_ACTIONS[completed.action] || null;
    state.currentAction = null;

    let nextAction = null;
    if (spec && spec.finishAction && spec.finishAction !== completed.action) {
      nextAction = spec.finishAction;
      if (state.activeRunId === null) {
        state.interactionState = nextAction === 'listen' ? 'listening' : 'idle';
      }
    } else if (state.activeRunId === null) {
      state.interactionState = completed.action === 'listen' ? 'listening' : 'idle';
    }

    const completeEvent = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId: completed.runId,
      sceneRevision: state.sceneRevision,
      type: EVENT_TYPES.ACTION_COMPLETE,
      actionId: completed.actionId,
      payload: {
        action: completed.action,
        pose: state.pose
      }
    });

    recordDiagnostic(completeEvent);
    notify();

    return {
      ok: true,
      completedAction: completed,
      nextAction,
      state: getSnapshot()
    };
  }

  function cancelActiveRun(reason = 'user_stop') {
    const cancelledRunId = state.activeRunId;
    const previousAction = cloneCurrentAction(state.currentAction);
    const prevSpec = previousAction ? ALLOWED_ACTIONS[previousAction.action] : null;

    let recoveryAction = 'idle';
    if (prevSpec && prevSpec.interruptible === false) {
      recoveryAction = prevSpec.finishAction || 'finish_action';
    } else if (previousAction) {
      recoveryAction = 'listen';
    }

    state.activeRunId = null;
    state.sceneRevision += 1;
    state.currentAction = null;
    state.interactionState = 'idle';
    state.pose = ALLOWED_ACTIONS[recoveryAction]?.pose || 'idle';

    const abortEvent = createEvent({
      sessionId: state.sessionId,
      turnId: state.turnCounter,
      runId: cancelledRunId,
      sceneRevision: state.sceneRevision,
      type: EVENT_TYPES.MODEL_ABORTED,
      actionId: previousAction?.actionId ?? null,
      payload: {
        reason: typeof reason === 'string' && reason.length > 0 ? reason : 'user_stop',
        action: recoveryAction,
        pose: state.pose
      }
    });

    recordDiagnostic(abortEvent);
    notify();

    return {
      cancelledRunId,
      newSceneRevision: state.sceneRevision,
      recoveryAction,
      state: getSnapshot()
    };
  }

  function setPreference({ nightAmbience, rainAudioEnabled, draftWatchEnabled } = {}) {
    let changed = false;

    if (typeof nightAmbience === 'boolean' && nightAmbience !== state.nightAmbience) {
      state.nightAmbience = nightAmbience;
      changed = true;
    }
    if (typeof rainAudioEnabled === 'boolean' && rainAudioEnabled !== state.rainAudioEnabled) {
      state.rainAudioEnabled = rainAudioEnabled;
      changed = true;
    }
    if (typeof draftWatchEnabled === 'boolean' && draftWatchEnabled !== state.draftWatchEnabled) {
      state.draftWatchEnabled = draftWatchEnabled;
      changed = true;
    }

    if (changed) {
      notify();
    }

    return getSnapshot();
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      return () => {};
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  return {
    getSnapshot,
    hydrate,
    enterScene,
    startTurn,
    finishTurn,
    validateAndApplyAction,
    completeAction,
    cancelActiveRun,
    setPreference,
    subscribe
  };
}
