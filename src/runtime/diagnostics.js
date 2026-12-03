// Replay plan builder and metadata-only diagnostics recorder.
// Pure ES Module compatible with modern browsers and Node 22.

import {
  EVENT_TYPES,
  createEvent,
  sanitizeEventForDiagnostics
} from '../core/events.js';

export const DIAGNOSTICS_SCHEMA_VERSION = 'xiaotao-diag-v1';

const SAFE_EXTRA_META_KEYS = Object.freeze([
  'reason',
  'source',
  'sceneId',
  'action',
  'pose',
  'status',
  'code',
  'latencyMs',
  'droppedReason',
  'memoryCount',
  'turnCount',
  'stalePlayback',
  'corruptedWrite',
  'isError'
]);

const MAX_META_STRING_LENGTH = 120;
const ERROR_TYPE_PATTERN = /(?:^|[_.:-])error(?:$|[_.:-])/i;
const SENSITIVE_PATTERNS = [
  /\b(?:api[_-]?key|access[_-]?token|auth[_-]?token|secret[_-]?key|password)\s*[:=]\s*['"]?[^\s'",;}{]+['"]?/gi,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /\bsk-[A-Za-z0-9_-]{8,}\b/g
];

function scrubSensitiveString(value) {
  let text = String(value);
  for (const pattern of SENSITIVE_PATTERNS) {
    text = text.replace(pattern, '[REDACTED]');
  }
  if (text.length > MAX_META_STRING_LENGTH) {
    return `${text.slice(0, MAX_META_STRING_LENGTH)}...[TRUNCATED]`;
  }
  return text;
}

function sanitizeMetaValue(value) {
  if (typeof value === 'number') {
    return Number.isFinite(value) ? value : undefined;
  }
  if (typeof value === 'boolean') {
    return value;
  }
  if (typeof value === 'string') {
    return scrubSensitiveString(value);
  }
  return undefined;
}

function cloneSanitizedEvent(entry) {
  const copy = { ...entry };
  if (entry.meta) {
    copy.meta = { ...entry.meta };
  }
  return copy;
}

function isValidLatency(value) {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0;
}

function isErrorEvent(event, extraMeta) {
  if (event.type === EVENT_TYPES.MODEL_ERROR) return true;
  if (ERROR_TYPE_PATTERN.test(event.type)) return true;
  if (extraMeta?.isError === true) return true;
  if (event.payload?.status === 'error' || extraMeta?.status === 'error') return true;
  return false;
}

/**
 * Compute nearest-rank percentile on a numeric array.
 * Returns 0 when the array is empty.
 */
export function calculatePercentile(values, percentile = 95) {
  if (!Array.isArray(values) || values.length === 0) {
    return 0;
  }
  const finiteValues = values.filter((v) => typeof v === 'number' && Number.isFinite(v));
  if (finiteValues.length === 0) {
    return 0;
  }
  const sorted = finiteValues.slice().sort((a, b) => a - b);
  const clampedP = Math.min(100, Math.max(0, percentile));
  if (clampedP === 0) return sorted[0];
  const rank = Math.ceil((clampedP / 100) * sorted.length);
  const index = Math.min(sorted.length - 1, Math.max(0, rank - 1));
  return sorted[index];
}

/**
 * Normalize and sort a synthetic event sequence by ascending `ts`,
 * filling in missing relative `delayMs` (and `offsetMs` from start) for test replay runners.
 */
export function createReplayPlan(syntheticEvents = []) {
  if (!Array.isArray(syntheticEvents) || syntheticEvents.length === 0) {
    return [];
  }

  let runningTs = 0;
  let hasRunningTs = false;
  const normalizedItems = [];

  for (let i = 0; i < syntheticEvents.length; i += 1) {
    const raw = syntheticEvents[i];
    if (!raw || typeof raw !== 'object' || typeof raw.type !== 'string' || !raw.type) {
      continue;
    }

    const explicitDelay = isValidLatency(raw.delayMs) ? raw.delayMs : null;
    let resolvedTs;
    if (typeof raw.ts === 'number' && Number.isFinite(raw.ts)) {
      resolvedTs = raw.ts;
    } else if (hasRunningTs) {
      resolvedTs = runningTs + (explicitDelay ?? 0);
    } else {
      resolvedTs = explicitDelay ?? 0;
    }

    runningTs = resolvedTs;
    hasRunningTs = true;

    const envelope = createEvent({
      eventId: raw.eventId,
      sessionId: raw.sessionId,
      turnId: raw.turnId,
      runId: raw.runId,
      sceneRevision: raw.sceneRevision,
      ts: resolvedTs,
      type: raw.type,
      actionId: raw.actionId,
      payload: raw.payload !== undefined ? raw.payload : null
    });

    normalizedItems.push({
      envelope,
      explicitDelay,
      originalIndex: i
    });
  }

  normalizedItems.sort((a, b) => {
    if (a.envelope.ts !== b.envelope.ts) {
      return a.envelope.ts - b.envelope.ts;
    }
    return a.originalIndex - b.originalIndex;
  });

  if (normalizedItems.length === 0) {
    return [];
  }

  const firstTs = normalizedItems[0].envelope.ts;
  return normalizedItems.map((item, idx) => {
    const prevTs = idx === 0 ? item.envelope.ts : normalizedItems[idx - 1].envelope.ts;
    const computedDelay = idx === 0 ? 0 : Math.max(0, item.envelope.ts - prevTs);
    const delayMs = item.explicitDelay !== null ? item.explicitDelay : computedDelay;
    const offsetMs = Math.max(0, item.envelope.ts - firstTs);

    return {
      ...item.envelope,
      delayMs,
      offsetMs
    };
  });
}

/**
 * Create a bounded diagnostics recorder with metadata-only sanitization and latency metrics.
 */
export function createDiagnostics({ maxEvents = 1000 } = {}) {
  const bufferLimit =
    typeof maxEvents === 'number' && Number.isFinite(maxEvents) && maxEvents >= 0
      ? Math.floor(maxEvents)
      : 1000;
  const maxLatencySamples = Math.max(bufferLimit, 1000);

  let buffer = new Array(bufferLimit);
  let writeIndex = 0;
  let size = 0;

  let totalEvents = 0;
  let droppedStaleCount = 0;
  let stalePlaybackCount = 0;
  let corruptedWriteCount = 0;
  let errorCount = 0;
  let stopLatenciesMs = [];
  let lastStopClickedTs = null;

  function pushToRingBuffer(sanitizedEvent) {
    if (bufferLimit === 0) return;
    buffer[writeIndex] = sanitizedEvent;
    writeIndex = (writeIndex + 1) % bufferLimit;
    if (size < bufferLimit) {
      size += 1;
    }
  }

  function record(event, extraMeta = null) {
    if (!event || typeof event !== 'object' || typeof event.type !== 'string' || !event.type) {
      return null;
    }

    const normalizedEvent = createEvent({
      eventId: event.eventId,
      sessionId: event.sessionId,
      turnId: event.turnId,
      runId: event.runId,
      sceneRevision: event.sceneRevision,
      ts: event.ts,
      type: event.type,
      actionId: event.actionId,
      payload: event.payload !== undefined ? event.payload : null
    });

    const clean = sanitizeEventForDiagnostics(normalizedEvent);
    if (!clean) {
      return null;
    }

    // Scrub top-level string identifiers in case a secret was accidentally placed in them.
    for (const idField of ['eventId', 'sessionId', 'runId', 'actionId', 'type']) {
      if (typeof clean[idField] === 'string') {
        clean[idField] = scrubSensitiveString(clean[idField]);
      }
    }

    // Rebuild clean.meta through primitive-only & secret-scrubbing sanitization.
    const sanitizedMeta = {};
    if (clean.meta && typeof clean.meta === 'object') {
      for (const [key, value] of Object.entries(clean.meta)) {
        const safeVal = sanitizeMetaValue(value);
        if (safeVal !== undefined) {
          sanitizedMeta[key] = safeVal;
        }
      }
    }

    const safeExtra = extraMeta && typeof extraMeta === 'object' ? extraMeta : null;
    if (safeExtra) {
      for (const key of SAFE_EXTRA_META_KEYS) {
        if (key in safeExtra) {
          const safeVal = sanitizeMetaValue(safeExtra[key]);
          if (safeVal !== undefined) {
            sanitizedMeta[key] = safeVal;
          }
        }
      }
    }

    // Update metrics.
    totalEvents += 1;

    if (normalizedEvent.type === EVENT_TYPES.STALE_DROPPED) {
      droppedStaleCount += 1;
    }
    if (safeExtra?.stalePlayback === true) {
      stalePlaybackCount += 1;
    }
    if (safeExtra?.corruptedWrite === true) {
      corruptedWriteCount += 1;
    }
    if (isErrorEvent(normalizedEvent, safeExtra)) {
      errorCount += 1;
    }

    if (normalizedEvent.type === EVENT_TYPES.STOP_CLICKED) {
      if (typeof normalizedEvent.ts === 'number' && Number.isFinite(normalizedEvent.ts)) {
        lastStopClickedTs = normalizedEvent.ts;
      }
    } else if (normalizedEvent.type === EVENT_TYPES.PLAYBACK_STOPPED) {
      let latencyMs = null;
      if (isValidLatency(normalizedEvent.payload?.latencyMs)) {
        latencyMs = normalizedEvent.payload.latencyMs;
      } else if (isValidLatency(safeExtra?.latencyMs)) {
        latencyMs = safeExtra.latencyMs;
      } else if (
        lastStopClickedTs !== null &&
        typeof normalizedEvent.ts === 'number' &&
        Number.isFinite(normalizedEvent.ts) &&
        normalizedEvent.ts >= lastStopClickedTs
      ) {
        latencyMs = normalizedEvent.ts - lastStopClickedTs;
      }

      if (latencyMs !== null) {
        sanitizedMeta.latencyMs = latencyMs;
        stopLatenciesMs.push(latencyMs);
        if (stopLatenciesMs.length > maxLatencySamples) {
          stopLatenciesMs.shift();
        }
      }
      lastStopClickedTs = null;
    }

    if (Object.keys(sanitizedMeta).length > 0) {
      clean.meta = sanitizedMeta;
    } else {
      delete clean.meta;
    }

    pushToRingBuffer(clean);
    return cloneSanitizedEvent(clean);
  }

  function getEvents() {
    if (size === 0 || bufferLimit === 0) {
      return [];
    }
    const result = new Array(size);
    const start = size < bufferLimit ? 0 : writeIndex;
    for (let i = 0; i < size; i += 1) {
      result[i] = cloneSanitizedEvent(buffer[(start + i) % bufferLimit]);
    }
    return result;
  }

  function getMetrics() {
    const stopLatencyCount = stopLatenciesMs.length;
    let stopLatencyMaxMs = 0;
    for (let i = 0; i < stopLatencyCount; i += 1) {
      if (stopLatenciesMs[i] > stopLatencyMaxMs) {
        stopLatencyMaxMs = stopLatenciesMs[i];
      }
    }
    const stopLatencyP95Ms = calculatePercentile(stopLatenciesMs, 95);

    return {
      totalEvents,
      droppedStaleCount,
      stalePlaybackCount,
      corruptedWriteCount,
      errorCount,
      stopLatencyCount,
      stopLatencyP95Ms,
      stopLatencyMaxMs
    };
  }

  function exportMetadata() {
    return {
      schemaVersion: DIAGNOSTICS_SCHEMA_VERSION,
      exportedAt: new Date().toISOString(),
      metrics: getMetrics(),
      events: getEvents()
    };
  }

  function clear() {
    buffer = new Array(bufferLimit);
    writeIndex = 0;
    size = 0;
    totalEvents = 0;
    droppedStaleCount = 0;
    stalePlaybackCount = 0;
    corruptedWriteCount = 0;
    errorCount = 0;
    stopLatenciesMs = [];
    lastStopClickedTs = null;
  }

  return {
    record,
    getMetrics,
    getEvents,
    exportMetadata,
    createReplayPlan,
    clear
  };
}
