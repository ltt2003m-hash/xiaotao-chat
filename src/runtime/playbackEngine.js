// Playback and action execution engine.
// Pure ES Module with zero DOM coupling; compatible with both browser and Node 22.
// Enforces runId + sceneRevision freshness before every text or action render,
// manages pending playback queues and action timers, and guarantees synchronous local stop.

import { ALLOWED_ACTIONS } from '../config/scenes.js';
import { EVENT_TYPES, createEvent, createId, isEventCurrent } from '../core/events.js';

function resolveActionName(evt, actionRecord) {
  return (
    actionRecord?.action ??
    actionRecord?.id ??
    evt?.payload?.action ??
    evt?.action ??
    null
  );
}

function resolveDurationMs(evt, actionRecord, options) {
  if (typeof options?.durationMs === 'number') {
    return options.durationMs;
  }
  if (typeof actionRecord?.durationMs === 'number') {
    return actionRecord.durationMs;
  }
  if (typeof evt?.payload?.durationMs === 'number') {
    return evt.payload.durationMs;
  }
  const actionName = resolveActionName(evt, actionRecord);
  if (actionName && Object.prototype.hasOwnProperty.call(ALLOWED_ACTIONS, actionName)) {
    return ALLOWED_ACTIONS[actionName].durationMs;
  }
  return 0;
}

function buildRecoveryRenderArgs(recoveryAction, { sessionId, turnId, sceneRevision, reason }) {
  if (!recoveryAction) return null;

  if (typeof recoveryAction === 'string') {
    const def = Object.prototype.hasOwnProperty.call(ALLOWED_ACTIONS, recoveryAction)
      ? ALLOWED_ACTIONS[recoveryAction]
      : ALLOWED_ACTIONS.listen;
    const record = {
      actionId: createId('act'),
      action: def.id,
      pose: def.pose,
      durationMs: def.durationMs,
      runId: null,
      sceneRevision,
      reason
    };
    const evt = createEvent({
      sessionId,
      turnId,
      runId: null,
      sceneRevision,
      type: EVENT_TYPES.ACTION_START,
      actionId: record.actionId,
      payload: {
        action: record.action,
        pose: record.pose,
        reason
      }
    });
    return { evt, record };
  }

  if (typeof recoveryAction === 'object') {
    if (typeof recoveryAction.type === 'string' && recoveryAction.eventId) {
      return {
        evt: recoveryAction,
        record: recoveryAction.payload ?? recoveryAction
      };
    }
    const actionName = recoveryAction.action ?? recoveryAction.id ?? 'listen';
    const def = Object.prototype.hasOwnProperty.call(ALLOWED_ACTIONS, actionName)
      ? ALLOWED_ACTIONS[actionName]
      : null;
    const actionId = recoveryAction.actionId ?? createId('act');
    const pose = recoveryAction.pose ?? def?.pose ?? 'soft';
    const evt = createEvent({
      sessionId,
      turnId,
      runId: recoveryAction.runId ?? null,
      sceneRevision: recoveryAction.sceneRevision ?? sceneRevision,
      type: EVENT_TYPES.ACTION_START,
      actionId,
      payload: {
        action: actionName,
        pose,
        reason
      }
    });
    return { evt, record: recoveryAction };
  }

  return null;
}

/**
 * Create a playback and action execution engine.
 *
 * Kernel contract:
 * - getSnapshot() -> { activeRunId, sceneRevision, currentAction, sessionId?, turnCounter? }
 * - validateAndApplyAction(evt) -> { accepted, actionRecord?, reason? }
 * - completeAction({ actionId, runId, sceneRevision }) -> { completed?, accepted?, stale?, nextAction?, recoveryAction?, reason? }
 * - cancelActiveRun(reason) -> { cancelledRunId?, newSceneRevision?, sceneRevision?, recoveryAction? }
 *
 * Diagnostics contract:
 * - record(event, meta?)
 */
export function createPlaybackEngine({
  kernel,
  diagnostics = null,
  onTextRender = () => {},
  onAudioRender = () => {},
  onActionRender = () => {},
  onAudioStop = () => {},
  onPlaybackStateChange = () => {}
} = {}) {
  if (!kernel || typeof kernel.getSnapshot !== 'function') {
    throw new Error('createPlaybackEngine requires a kernel with getSnapshot()');
  }

  const emitTextRender = typeof onTextRender === 'function' ? onTextRender : () => {};
  const emitAudioRender = typeof onAudioRender === 'function' ? onAudioRender : () => {};
  const emitActionRender = typeof onActionRender === 'function' ? onActionRender : () => {};
  const emitAudioStop = typeof onAudioStop === 'function' ? onAudioStop : () => {};
  const emitPlaybackStateChange =
    typeof onPlaybackStateChange === 'function' ? onPlaybackStateChange : () => {};

  const pendingTimers = new Map();
  const pendingQueue = [];
  let playbackState = 'idle';

  const stats = {
    acceptedChunks: 0,
    droppedStaleChunks: 0,
    acceptedAudio: 0,
    droppedStaleAudio: 0,
    acceptedActions: 0,
    droppedStaleActions: 0,
    lastStopLatencyMs: null
  };

  function recordDiagnostic(event, meta) {
    if (diagnostics && typeof diagnostics.record === 'function') {
      try {
        diagnostics.record(event, meta);
      } catch {
        // Diagnostics must never break runtime execution or stop latency.
      }
    }
  }

  function setPlaybackState(nextState, detail = {}) {
    if (playbackState === nextState) return;
    const prevState = playbackState;
    playbackState = nextState;
    try {
      emitPlaybackStateChange({
        state: nextState,
        prevState,
        ...detail
      });
    } catch {
      // Ignore state listener errors to protect execution invariants.
    }
  }

  function removeQueueEntry(timerId) {
    const idx = pendingQueue.findIndex((item) => item.timerId === timerId);
    if (idx !== -1) {
      pendingQueue.splice(idx, 1);
    }
  }

  function clearTimerByActionId(actionId, filter = null) {
    if (!actionId) return;
    for (const [timerId, entry] of pendingTimers.entries()) {
      if (entry.kind !== 'action_finish' || entry.actionId !== actionId) continue;
      if (filter) {
        if (
          filter.runId !== undefined &&
          filter.runId !== null &&
          entry.runId !== filter.runId
        ) {
          continue;
        }
        if (
          typeof filter.sceneRevision === 'number' &&
          entry.sceneRevision !== filter.sceneRevision
        ) {
          continue;
        }
      }
      clearTimeout(entry.handle);
      pendingTimers.delete(timerId);
      removeQueueEntry(timerId);
    }
  }

  function clearAllActionFinishTimers() {
    for (const [timerId, entry] of pendingTimers.entries()) {
      if (entry.kind === 'action_finish') {
        clearTimeout(entry.handle);
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
      }
    }
  }

  function clearPendingQueue() {
    pendingQueue.length = 0;
  }

  function clearPendingTimers() {
    for (const [timerId, entry] of pendingTimers.entries()) {
      clearTimeout(entry.handle);
      removeQueueEntry(timerId);
    }
    pendingTimers.clear();
  }

  function recordStaleDrop(evt, droppedReason, snap) {
    const base = evt && typeof evt === 'object' ? evt : {};
    const staleEvent = createEvent({
      ...base,
      eventId: createId('evt'),
      ts: Date.now(),
      type: EVENT_TYPES.STALE_DROPPED,
      payload: {
        droppedReason,
        ...(base.payload && typeof base.payload === 'object' && base.payload.action
          ? { action: base.payload.action }
          : {})
      }
    });
    recordDiagnostic(staleEvent, {
      activeRunId: snap?.activeRunId ?? null,
      sceneRevision: snap?.sceneRevision ?? null
    });
  }

  function pruneInvalidatedTimers(snap) {
    if (playbackState === 'stopping' || pendingTimers.size === 0 || !snap) return;
    for (const [timerId, entry] of [...pendingTimers.entries()]) {
      const revStale =
        typeof snap.sceneRevision === 'number' && entry.sceneRevision !== snap.sceneRevision;
      const runStale =
        entry.kind === 'action_finish'
          ? snap.currentAction?.actionId !== entry.actionId ||
            (entry.runId !== null &&
              entry.runId !== undefined &&
              snap.currentAction?.runId !== entry.runId)
          : !snap.activeRunId || snap.activeRunId !== entry.runId;

      if (revStale || runStale) {
        clearTimeout(entry.handle);
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
        if (entry.kind === 'text_chunk') {
          stats.droppedStaleChunks += 1;
          recordStaleDrop(entry.evt, 'stale_text_chunk', snap);
        } else if (entry.kind === 'audio_chunk') {
          stats.droppedStaleAudio += 1;
          recordStaleDrop(entry.evt, 'stale_audio_chunk', snap);
        } else if (entry.kind === 'action_queued') {
          stats.droppedStaleActions += 1;
          recordStaleDrop(entry.evt, 'stale_action', snap);
        }
      }
    }
  }

  if (typeof kernel.subscribe === 'function') {
    kernel.subscribe(pruneInvalidatedTimers);
  }

  function isEventFreshForActiveRun(evt, snap) {
    if (!snap || typeof snap.activeRunId !== 'string' || !snap.activeRunId) return false;
    if (!evt || typeof evt !== 'object') return false;
    if (evt.runId !== snap.activeRunId || evt.sceneRevision !== snap.sceneRevision) return false;
    return isEventCurrent(evt, snap.activeRunId, snap.sceneRevision);
  }

  function executeTextDelta(evt) {
    const snap = kernel.getSnapshot();
    if (!isEventFreshForActiveRun(evt, snap)) {
      stats.droppedStaleChunks += 1;
      recordStaleDrop(evt, 'stale_text_chunk', snap);
      return { accepted: false };
    }

    stats.acceptedChunks += 1;
    setPlaybackState('playing', {
      runId: snap.activeRunId,
      sceneRevision: snap.sceneRevision
    });
    emitTextRender(evt);
    return { accepted: true };
  }

  function enqueueTextDelta(evt, options = {}) {
    const delayMs = typeof options?.delayMs === 'number' ? options.delayMs : 0;
    if (delayMs > 0) {
      const snap = kernel.getSnapshot();
      if (!isEventFreshForActiveRun(evt, snap)) {
        stats.droppedStaleChunks += 1;
        recordStaleDrop(evt, 'stale_text_chunk', snap);
        return { accepted: false };
      }

      const timerId = createId('tmr');
      const entry = {
        timerId,
        kind: 'text_chunk',
        evt,
        runId: evt.runId,
        sceneRevision: evt.sceneRevision,
        handle: null
      };
      entry.handle = setTimeout(() => {
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
        executeTextDelta(evt);
      }, delayMs);
      pendingTimers.set(timerId, entry);
      pendingQueue.push(entry);
      return { accepted: true, queued: true };
    }

    return executeTextDelta(evt);
  }

  function executeAudioChunk(evt) {
    const snap = kernel.getSnapshot();
    if (!isEventFreshForActiveRun(evt, snap)) {
      stats.droppedStaleAudio += 1;
      recordStaleDrop(evt, 'stale_audio_chunk', snap);
      return { accepted: false };
    }

    stats.acceptedAudio += 1;
    setPlaybackState('playing', {
      runId: snap.activeRunId,
      sceneRevision: snap.sceneRevision
    });
    emitAudioRender(evt);
    return { accepted: true };
  }

  function enqueueAudioChunk(evt, options = {}) {
    const delayMs = typeof options?.delayMs === 'number' ? options.delayMs : 0;
    if (delayMs > 0) {
      const snap = kernel.getSnapshot();
      if (!isEventFreshForActiveRun(evt, snap)) {
        stats.droppedStaleAudio += 1;
        recordStaleDrop(evt, 'stale_audio_chunk', snap);
        return { accepted: false };
      }

      const timerId = createId('tmr');
      const entry = {
        timerId,
        kind: 'audio_chunk',
        evt,
        runId: evt.runId,
        sceneRevision: evt.sceneRevision,
        handle: null
      };
      entry.handle = setTimeout(() => {
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
        executeAudioChunk(evt);
      }, delayMs);
      pendingTimers.set(timerId, entry);
      pendingQueue.push(entry);
      return { accepted: true, queued: true };
    }

    return executeAudioChunk(evt);
  }

  function executeAction(evt, options = {}) {
    const snap = kernel.getSnapshot();
    if (!isEventFreshForActiveRun(evt, snap)) {
      stats.droppedStaleActions += 1;
      recordStaleDrop(evt, 'stale_action', snap);
      return { accepted: false };
    }

    const res = kernel.validateAndApplyAction(evt);
    const acceptedByKernel = Boolean(
      res && (res.accepted === true || (res.accepted === undefined && res.ok === true))
    );

    if (!acceptedByKernel) {
      stats.droppedStaleActions += 1;
      recordStaleDrop(evt, res?.reason || res?.droppedReason || 'action_rejected', snap);
      return { accepted: false };
    }

    stats.acceptedActions += 1;
    const actionRecord = res.actionRecord ?? null;
    setPlaybackState('playing', {
      runId: snap.activeRunId,
      sceneRevision: snap.sceneRevision
    });
    emitActionRender(evt, actionRecord);

    const actionId = actionRecord?.actionId ?? evt?.actionId ?? null;
    const runId = actionRecord?.runId ?? evt?.runId ?? snap.activeRunId;
    const sceneRevision = actionRecord?.sceneRevision ?? evt?.sceneRevision ?? snap.sceneRevision;
    const durationMs = resolveDurationMs(evt, actionRecord, options);

    clearAllActionFinishTimers();
    if (options?.autoComplete !== false && durationMs > 0 && actionId) {
      const timerId = createId('tmr');
      const entry = {
        timerId,
        kind: 'action_finish',
        actionId,
        runId,
        sceneRevision,
        handle: null
      };
      entry.handle = setTimeout(() => {
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
        notifyActionFinished({ actionId, runId, sceneRevision });
      }, durationMs);
      pendingTimers.set(timerId, entry);
      pendingQueue.push(entry);
    }

    return { accepted: true, actionRecord };
  }

  function enqueueAction(evt, options = {}) {
    const delayMs = typeof options?.delayMs === 'number' ? options.delayMs : 0;
    if (delayMs > 0) {
      const snap = kernel.getSnapshot();
      if (!isEventFreshForActiveRun(evt, snap)) {
        stats.droppedStaleActions += 1;
        recordStaleDrop(evt, 'stale_action', snap);
        return { accepted: false };
      }

      const timerId = createId('tmr');
      const entry = {
        timerId,
        kind: 'action_queued',
        evt,
        runId: evt.runId,
        sceneRevision: evt.sceneRevision,
        handle: null
      };
      entry.handle = setTimeout(() => {
        pendingTimers.delete(timerId);
        removeQueueEntry(timerId);
        executeAction(evt, { ...options, delayMs: 0 });
      }, delayMs);
      pendingTimers.set(timerId, entry);
      pendingQueue.push(entry);
      return { accepted: true, queued: true };
    }

    return executeAction(evt, options);
  }

  function notifyActionFinished({ actionId, runId = null, sceneRevision } = {}) {
    const snap = kernel.getSnapshot();
    const runMatches = runId === null || runId === undefined
      ? true
      : (Boolean(snap?.activeRunId) && snap.activeRunId === runId) ||
        (snap?.activeRunId === null && snap?.currentAction?.runId === runId);
    const revisionMatches =
      typeof snap?.sceneRevision === 'number' ? sceneRevision === snap.sceneRevision : true;
    const currentActionMatches =
      Boolean(snap?.currentAction?.actionId) &&
      typeof actionId === 'string' &&
      actionId.length > 0 &&
      snap.currentAction.actionId === actionId;

    if (!snap || !runMatches || !revisionMatches || !currentActionMatches) {
      recordStaleDrop(
        {
          sessionId: snap?.sessionId || 'default_session',
          turnId: snap?.turnCounter ?? snap?.turnId ?? 0,
          runId,
          sceneRevision,
          actionId
        },
        'stale_action_complete',
        snap
      );
      return { completed: false, stale: true };
    }

    clearTimerByActionId(actionId, { runId, sceneRevision });

    const res = kernel.completeAction({ actionId, runId, sceneRevision });
    const rejected =
      !res || res.ok === false || res.completed === false || res.accepted === false || res.stale === true;

    if (rejected) {
      if (res?.stale || res?.reason) {
        recordStaleDrop(
          {
            sessionId: snap.sessionId || 'default_session',
            turnId: snap.turnCounter ?? snap.turnId ?? 0,
            runId,
            sceneRevision,
            actionId
          },
          res?.reason || 'stale_action_complete',
          snap
        );
      }
      return { completed: false, stale: Boolean(res?.stale || res?.ok === false), ...(res || {}) };
    }

    const postSnap = kernel.getSnapshot();
    const stillCurrent =
      postSnap &&
      (typeof postSnap.sceneRevision !== 'number' || postSnap.sceneRevision === sceneRevision) &&
      (runId === null || runId === undefined || postSnap.activeRunId === runId || postSnap.activeRunId === null);

    const followUp = res.nextAction ?? res.followUpAction ?? res.recoveryAction ?? null;
    if (stillCurrent && followUp) {
      const renderArgs = buildRecoveryRenderArgs(followUp, {
        sessionId: postSnap.sessionId || snap.sessionId || 'default_session',
        turnId: postSnap.turnCounter ?? snap.turnCounter ?? 0,
        sceneRevision: postSnap.sceneRevision ?? sceneRevision,
        reason: 'action_complete'
      });
      if (renderArgs) {
        emitActionRender(renderArgs.evt, renderArgs.record);
      }
    }

    return { completed: true, ...res };
  }

  function stopLocal({ abortController = null, reason = 'user_stop' } = {}) {
    const t0 = Date.now();
    const preSnap = kernel.getSnapshot() || {};
    const sessionId = preSnap.sessionId || 'default_session';
    const turnId = preSnap.turnCounter ?? preSnap.turnId ?? 0;

    recordDiagnostic(
      createEvent({
        sessionId,
        turnId,
        runId: preSnap.activeRunId ?? null,
        sceneRevision: preSnap.sceneRevision ?? 1,
        ts: t0,
        type: EVENT_TYPES.STOP_CLICKED,
        payload: { reason }
      })
    );

    setPlaybackState('stopping', {
      reason,
      runId: preSnap.activeRunId ?? null,
      sceneRevision: preSnap.sceneRevision ?? 1
    });

    // Synchronously flush pending playback queue and cancel all pending action timers.
    clearPendingQueue();
    clearPendingTimers();

    // Immediately abort any active network/stream request.
    if (abortController && typeof abortController.abort === 'function') {
      try {
        abortController.abort(reason);
      } catch {
        // Ignore abort errors on already-settled or custom controllers.
      }
    }

    // Immediately cut local audio output.
    try {
      emitAudioStop({ reason, runId: preSnap.activeRunId ?? null });
    } catch {
      // Audio teardown errors must never delay stop completion.
    }

    // Cancel active run in kernel and synchronously switch to recovery pose if provided.
    const cancelRes = kernel.cancelActiveRun(reason) || {};
    const postSnap = kernel.getSnapshot() || {};

    const cancelledRunId =
      cancelRes.cancelledRunId ??
      cancelRes.previousRunId ??
      cancelRes.runId ??
      preSnap.activeRunId ??
      null;

    const newSceneRevision =
      cancelRes.newSceneRevision ??
      cancelRes.sceneRevision ??
      postSnap.sceneRevision ??
      preSnap.sceneRevision ??
      1;

    const recoveryAction = cancelRes.recoveryAction ?? null;
    if (recoveryAction) {
      const renderArgs = buildRecoveryRenderArgs(recoveryAction, {
        sessionId: postSnap.sessionId || sessionId,
        turnId: postSnap.turnCounter ?? turnId,
        sceneRevision: newSceneRevision,
        reason
      });
      if (renderArgs) {
        try {
          emitActionRender(renderArgs.evt, renderArgs.record);
        } catch {
          // Ensure PLAYBACK_STOPPED is always recorded even if render hook throws.
        }
      }
    }

    const t1 = Date.now();
    const latencyMs = Math.max(0, t1 - t0);
    stats.lastStopLatencyMs = latencyMs;

    setPlaybackState('stopped', {
      reason,
      cancelledRunId,
      newSceneRevision,
      latencyMs
    });

    recordDiagnostic(
      createEvent({
        sessionId: postSnap.sessionId || sessionId,
        turnId: postSnap.turnCounter ?? turnId,
        runId: cancelledRunId,
        sceneRevision: newSceneRevision,
        ts: t1,
        type: EVENT_TYPES.PLAYBACK_STOPPED,
        payload: {
          reason,
          latencyMs,
          status: 'stopped'
        }
      }),
      {
        cancelledRunId,
        newSceneRevision
      }
    );

    return {
      stopped: true,
      latencyMs,
      cancelledRunId,
      newSceneRevision
    };
  }

  function getStats() {
    return { ...stats };
  }

  function getPlaybackState() {
    return playbackState;
  }

  function getPendingCount() {
    return Math.max(pendingQueue.length, pendingTimers.size);
  }

  return {
    enqueueTextDelta,
    enqueueAudioChunk,
    enqueueAction,
    notifyActionFinished,
    stopLocal,
    clearPendingTimers,
    getStats,
    getPlaybackState,
    getPendingCount
  };
}
