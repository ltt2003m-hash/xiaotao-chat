// Unified event envelope factory and staleness validation helpers.
// Every state change, model event, playback event, and action callback uses this contract.

let localCounter = 0;

export function createId(prefix = 'evt') {
  localCounter += 1;
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return `${prefix}_${globalThis.crypto.randomUUID().slice(0, 12)}`;
  }
  return `${prefix}_${Date.now().toString(36)}_${localCounter.toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

export const EVENT_TYPES = Object.freeze({
  SCENE_ENTER: 'scene_enter',
  TURN_START: 'turn_start',
  MODEL_CHUNK: 'model_chunk',
  MODEL_AUDIO_CHUNK: 'model_audio_chunk',
  MODEL_ACTION: 'model_action',
  MODEL_DONE: 'model_done',
  MODEL_ERROR: 'model_error',
  MODEL_ABORTED: 'model_aborted',
  ACTION_START: 'action_start',
  ACTION_COMPLETE: 'action_complete',
  STOP_CLICKED: 'stop_clicked',
  PLAYBACK_STOPPED: 'playback_stopped',
  STALE_DROPPED: 'stale_dropped',
  MEMORY_CONFIRMED: 'memory_confirmed',
  MEMORY_UPDATED: 'memory_updated',
  MEMORY_DELETED: 'memory_deleted',
  ARCHIVE_EXPORTED: 'archive_exported',
  ARCHIVE_IMPORTED: 'archive_imported',
  VOICE_FALLBACK: 'voice_fallback'
});

/**
 * Create a standardized event envelope.
 * Required core fields: eventId, sessionId, turnId, runId, sceneRevision, ts, type.
 * Action events additionally include actionId.
 */
export function createEvent({
  eventId = createId('evt'),
  sessionId = 'default_session',
  turnId = 0,
  runId = null,
  sceneRevision = 1,
  ts = Date.now(),
  type,
  actionId = null,
  payload = null
} = {}) {
  if (!type || typeof type !== 'string') {
    throw new Error('createEvent requires a non-empty string "type"');
  }
  const envelope = {
    eventId,
    sessionId,
    turnId,
    runId,
    sceneRevision,
    ts,
    type
  };
  if (actionId !== null && actionId !== undefined) {
    envelope.actionId = actionId;
  }
  if (payload !== null && payload !== undefined) {
    envelope.payload = payload;
  }
  return envelope;
}

/**
 * Validate whether an incoming event belongs to the currently active run and scene revision.
 */
export function isEventCurrent(event, activeRunId, currentRevision) {
  if (!event || typeof event !== 'object') return false;
  if (activeRunId && event.runId !== activeRunId) return false;
  if (typeof currentRevision === 'number' && event.sceneRevision !== currentRevision) return false;
  return true;
}

/**
 * Strip sensitive text fields from an event envelope for metadata-only diagnostics export.
 */
export function sanitizeEventForDiagnostics(event) {
  if (!event || typeof event !== 'object') return null;
  const clean = {
    eventId: event.eventId,
    sessionId: event.sessionId,
    turnId: event.turnId,
    runId: event.runId,
    sceneRevision: event.sceneRevision,
    ts: event.ts,
    type: event.type
  };
  if (event.actionId) clean.actionId = event.actionId;
  if (event.payload && typeof event.payload === 'object') {
    const safeMeta = {};
    for (const key of ['reason', 'source', 'sceneId', 'action', 'pose', 'status', 'code', 'latencyMs', 'droppedReason', 'memoryCount', 'turnCount']) {
      if (key in event.payload) {
        safeMeta[key] = event.payload[key];
      }
    }
    if (Object.keys(safeMeta).length > 0) {
      clean.meta = safeMeta;
    }
  }
  return clean;
}
