// Local memory & IndexedDB persistence layer for Xiaotao.
// Pure native ES Module compatible with browsers (IndexedDB + BroadcastChannel)
// and Node 22 (in-memory store fallback & synthetic testing).

import { PERSONA_VERSION } from '../config/persona.js';
import { cloneInitialSceneState } from '../config/scenes.js';
import { createId, EVENT_TYPES, createEvent } from './events.js';
import {
  ENCRYPTED_ARCHIVE_MAGIC,
  SENSITIVE_KEY_PATTERN,
  SENSITIVE_VALUE_PATTERN
} from './archiveCrypto.js';

export const ARCHIVE_SCHEMA_VERSION = 'xiaotao-archive-v1';
export const LEGACY_HISTORY_KEYS = Object.freeze([
  'xiaotao_chat_history_v2',
  'xiaotao_chat_history_v1'
]);

export const STORE_NAMES = Object.freeze({
  SESSIONS: 'sessions',
  CONFIRMED_MEMORIES: 'confirmed_memories',
  STORY_JOURNAL: 'story_journal',
  DERIVED_INDEX: 'derived_index',
  META: 'meta'
});

const ALL_STORES = Object.freeze([
  STORE_NAMES.SESSIONS,
  STORE_NAMES.CONFIRMED_MEMORIES,
  STORE_NAMES.STORY_JOURNAL,
  STORE_NAMES.DERIVED_INDEX,
  STORE_NAMES.META
]);

const DB_VERSION = 1;
const MAX_PROCESSED_EVENT_IDS = 500;

const CJK_STOP_CHARS = new Set([
  '的', '了', '在', '是', '我', '你', '他', '她', '它', '们',
  '这', '那', '就', '都', '也', '和', '与', '或', '很', '啊',
  '呢', '吧', '吗', '嘛', '呀', '哦', '嗯', '个', '把', '被',
  '让', '给', '到', '说', '会', '要', '有', '没', '不', '一'
]);

// ---------------------------------------------------------------------------
// Shared Pure Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof globalThis.structuredClone === 'function') {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fall back to JSON clone below
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function stripSensitiveFields(value, { stripSensitiveValues = false } = {}) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const cleanArr = [];
    for (const item of value) {
      if (stripSensitiveValues && typeof item === 'string' && SENSITIVE_VALUE_PATTERN.test(item)) {
        continue;
      }
      cleanArr.push(stripSensitiveFields(item, { stripSensitiveValues }));
    }
    return cleanArr;
  }
  if (!isPlainObject(value)) {
    return deepClone(value);
  }
  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (stripSensitiveValues && typeof val === 'string' && SENSITIVE_VALUE_PATTERN.test(val)) {
      continue;
    }
    clean[key] = stripSensitiveFields(val, { stripSensitiveValues });
  }
  return clean;
}

function findSensitiveKeyPath(value, prefix = '') {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    if (SENSITIVE_VALUE_PATTERN.test(value)) {
      return prefix || '<root>';
    }
    return null;
  }
  if (typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = findSensitiveKeyPath(value[i], `${prefix}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, val] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      return path;
    }
    const nested = findSensitiveKeyPath(val, path);
    if (nested) return nested;
  }
  return null;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function sanitizeMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const valid = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== 'object') continue;
    if (msg.role !== 'user' && msg.role !== 'assistant') continue;
    if (typeof msg.content !== 'string') continue;
    const entry = {
      role: msg.role,
      content: msg.content
    };
    if (typeof msg.id === 'string' && msg.id.trim()) {
      entry.id = msg.id.trim();
    }
    if (typeof msg.ts === 'number' && Number.isFinite(msg.ts)) {
      entry.ts = msg.ts;
    }
    valid.push(entry);
  }
  return valid;
}

function clonePublicSession(record) {
  if (!record) return null;
  return {
    sessionId: record.sessionId,
    messages: deepClone(record.messages || []),
    sceneSnapshot: record.sceneSnapshot ? deepClone(record.sceneSnapshot) : null,
    revision: record.revision,
    createdAt: record.createdAt,
    updatedAt: record.updatedAt
  };
}

function normalizeText(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function extractTokens(text, tags = []) {
  const normalizedText = normalizeText(text);
  const wordTokens = new Set();
  const bigramTokens = new Set();
  const trigramTokens = new Set();
  const charTokens = new Set();
  const tagTokens = new Set();

  const processSegment = (source) => {
    const norm = normalizeText(source);
    if (!norm) return;

    const latinMatches = norm.match(/[a-z0-9_]+/g);
    if (latinMatches) {
      for (const word of latinMatches) {
        if (word.length >= 1) wordTokens.add(word);
      }
    }

    const cjkSegments = norm.match(/[\u4e00-\u9fff]+/g);
    if (cjkSegments) {
      for (const seg of cjkSegments) {
        for (let i = 0; i < seg.length; i += 1) {
          const ch = seg[i];
          if (!CJK_STOP_CHARS.has(ch)) {
            charTokens.add(ch);
          }
          if (i + 2 <= seg.length) {
            bigramTokens.add(seg.slice(i, i + 2));
          }
          if (i + 3 <= seg.length) {
            trigramTokens.add(seg.slice(i, i + 3));
          }
        }
      }
    }
  };

  processSegment(normalizedText);

  const normalizedTags = [];
  for (const rawTag of normalizeTags(tags)) {
    const normTag = normalizeText(rawTag);
    if (!normTag) continue;
    normalizedTags.push(normTag);
    tagTokens.add(normTag);
    processSegment(normTag);
  }

  const combinedTokens = new Set([
    ...wordTokens,
    ...bigramTokens,
    ...trigramTokens,
    ...tagTokens
  ]);

  return {
    normalizedText,
    normalizedTags,
    tokens: Array.from(combinedTokens),
    wordTokens: Array.from(wordTokens),
    bigramTokens: Array.from(bigramTokens),
    trigramTokens: Array.from(trigramTokens),
    charTokens: Array.from(charTokens)
  };
}

function buildDerivedIndexRecord(memory) {
  const extracted = extractTokens(memory.text, memory.tags);
  return {
    memoryId: memory.id,
    normalizedText: extracted.normalizedText,
    tags: extracted.normalizedTags,
    tokens: extracted.tokens,
    charTokens: extracted.charTokens,
    updatedAt: memory.updatedAt
  };
}

function scoreDerivedEntry(entry, queryInfo, newestUpdatedAt, oldestUpdatedAt) {
  const entryTokenSet = new Set(entry.tokens || []);
  const entryCharSet = new Set(entry.charTokens || []);
  const entryTags = entry.tags || [];
  let matchScore = 0;

  if (queryInfo.normalizedText.length >= 2 && entry.normalizedText.includes(queryInfo.normalizedText)) {
    matchScore += 12;
  }

  for (const tag of entryTags) {
    if (!tag) continue;
    if (tag === queryInfo.normalizedText) {
      matchScore += 10;
    } else if (
      queryInfo.normalizedText.length >= 2 &&
      (tag.includes(queryInfo.normalizedText) || queryInfo.normalizedText.includes(tag))
    ) {
      matchScore += 6;
    }
  }

  for (const tri of queryInfo.trigramTokens) {
    if (entryTokenSet.has(tri)) matchScore += 5;
  }

  for (const bi of queryInfo.bigramTokens) {
    if (entryTokenSet.has(bi)) matchScore += 3;
  }

  for (const word of queryInfo.wordTokens) {
    if (entryTokenSet.has(word)) {
      matchScore += 4;
    } else if (word.length >= 3 && entry.normalizedText.includes(word)) {
      matchScore += 2;
    }
  }

  // Handle single-character CJK queries and fallback multi-char overlap
  const hasMultiCharQueryUnits =
    queryInfo.bigramTokens.length > 0 || queryInfo.wordTokens.length > 0;

  let charHits = 0;
  for (const ch of queryInfo.charTokens) {
    if (entryCharSet.has(ch)) charHits += 1;
  }

  if (!hasMultiCharQueryUnits && charHits > 0) {
    matchScore += charHits * 2;
  } else if (hasMultiCharQueryUnits && queryInfo.charTokens.length >= 2 && charHits >= 2) {
    matchScore += charHits * 0.5;
  }

  if (matchScore <= 0) return 0;

  // Small monotonic recency boost in [0, 0.5] so relevance stays primary while
  // fresher memories win ties and close scores.
  const span = Math.max(1, newestUpdatedAt - oldestUpdatedAt);
  const recencyRatio = Math.max(0, Math.min(1, (entry.updatedAt - oldestUpdatedAt) / span));
  return matchScore + recencyRatio * 0.5;
}

function reportDiagnostic(diagnostics, {
  type,
  level = 'info',
  sessionId = 'default',
  sceneRevision = 1,
  payload = null,
  error = null
}) {
  if (!diagnostics) return;
  try {
    const event = createEvent({
      sessionId,
      sceneRevision: typeof sceneRevision === 'number' ? sceneRevision : 1,
      type,
      payload: payload || (error ? { reason: error.message || String(error) } : null)
    });
    if (typeof diagnostics === 'function') {
      diagnostics(event);
      return;
    }
    if (level === 'error' && typeof diagnostics.recordError === 'function') {
      diagnostics.recordError(type, error || payload || event);
      return;
    }
    if (typeof diagnostics.recordEvent === 'function') {
      diagnostics.recordEvent(event);
    } else if (typeof diagnostics.record === 'function') {
      diagnostics.record(event);
    } else if (typeof diagnostics.log === 'function') {
      diagnostics.log(event);
    } else if (typeof diagnostics.push === 'function') {
      diagnostics.push(event);
    }
  } catch {
    // Never let diagnostics hooks interfere with storage operations.
  }
}

function parseAndValidateArchive(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    throw new Error('档案内容为空，请选择有效的 .xiaotao.json 档案文件');
  }

  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    if (!rawInput.trim()) {
      throw new Error('档案文件为空白内容，无法解析恢复');
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new Error('档案 JSON 格式损坏或文件已被截断，无法解析');
    }
  }

  if (!isPlainObject(parsed)) {
    throw new Error('档案内容格式无效：根节点必须是 JSON 对象');
  }

  if (parsed.magic === ENCRYPTED_ARCHIVE_MAGIC) {
    throw new Error('该档案已加密，请输入口令解密后再恢复');
  }

  if (parsed.magic !== undefined) {
    throw new Error(`不支持的档案标识（magic="${String(parsed.magic)}"）`);
  }

  if (parsed.schemaVersion !== ARCHIVE_SCHEMA_VERSION) {
    throw new Error(
      `不支持的档案版本（期望 "${ARCHIVE_SCHEMA_VERSION}"，实际为 "${String(parsed.schemaVersion ?? '')}"）`
    );
  }

  if (!Array.isArray(parsed.confirmedMemories)) {
    throw new Error('档案结构损坏：confirmedMemories 必须是数组');
  }

  if (!Array.isArray(parsed.storyJournal)) {
    throw new Error('档案结构损坏：storyJournal 必须是数组');
  }

  if (parsed.history !== undefined && !Array.isArray(parsed.history)) {
    throw new Error('档案结构损坏：history 必须是数组');
  }

  if (
    parsed.sceneSnapshot !== undefined &&
    parsed.sceneSnapshot !== null &&
    !isPlainObject(parsed.sceneSnapshot)
  ) {
    throw new Error('档案结构损坏：sceneSnapshot 必须是对象或 null');
  }

  const now = Date.now();
  const seenMemoryIds = new Set();
  const validatedMemories = [];
  for (let i = 0; i < parsed.confirmedMemories.length; i += 1) {
    const item = parsed.confirmedMemories[i];
    if (!isPlainObject(item) || typeof item.text !== 'string' || !item.text.trim()) {
      throw new Error(`档案结构损坏：confirmedMemories[${i}] 必须包含非空文本`);
    }
    if (item.tags !== undefined && !Array.isArray(item.tags)) {
      throw new Error(`档案结构损坏：confirmedMemories[${i}].tags 必须是数组`);
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId('mem');
    if (seenMemoryIds.has(id)) {
      id = createId('mem');
    }
    seenMemoryIds.add(id);

    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now;
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : createdAt;
    const deleted = Boolean(item.deleted);

    validatedMemories.push({
      id,
      text: item.text.trim(),
      tags: normalizeTags(item.tags || []),
      sourceTurnId: item.sourceTurnId ?? null,
      deleted,
      deletedAt: deleted
        ? (typeof item.deletedAt === 'number' && Number.isFinite(item.deletedAt) ? item.deletedAt : updatedAt)
        : null,
      createdAt,
      updatedAt
    });
  }

  const seenJournalIds = new Set();
  const validatedJournal = [];
  for (let i = 0; i < parsed.storyJournal.length; i += 1) {
    const item = parsed.storyJournal[i];
    if (!isPlainObject(item) || typeof item.text !== 'string' || !item.text.trim()) {
      throw new Error(`档案结构损坏：storyJournal[${i}] 必须包含非空文本`);
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId('jrn');
    if (seenJournalIds.has(id)) {
      id = createId('jrn');
    }
    seenJournalIds.add(id);

    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now;
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : createdAt;

    validatedJournal.push({
      id,
      text: item.text.trim(),
      turnId: item.turnId ?? null,
      createdAt,
      updatedAt
    });
  }

  const validatedHistory = [];
  if (Array.isArray(parsed.history)) {
    for (let i = 0; i < parsed.history.length; i += 1) {
      const msg = parsed.history[i];
      if (
        !isPlainObject(msg) ||
        (msg.role !== 'user' && msg.role !== 'assistant') ||
        typeof msg.content !== 'string'
      ) {
        throw new Error(`档案结构损坏：history[${i}] 必须包含合法 role 与字符串 content`);
      }
      const cleanMsg = {
        role: msg.role,
        content: msg.content
      };
      if (typeof msg.id === 'string' && msg.id.trim()) {
        cleanMsg.id = msg.id.trim();
      }
      if (typeof msg.ts === 'number' && Number.isFinite(msg.ts)) {
        cleanMsg.ts = msg.ts;
      }
      validatedHistory.push(cleanMsg);
    }
  }

  const validatedSceneSnapshot =
    parsed.sceneSnapshot === undefined || parsed.sceneSnapshot === null
      ? null
      : stripSensitiveFields(parsed.sceneSnapshot, { stripSensitiveValues: true });

  return {
    schemaVersion: parsed.schemaVersion,
    personaVersion: typeof parsed.personaVersion === 'string' ? parsed.personaVersion : PERSONA_VERSION,
    confirmedMemories: validatedMemories,
    storyJournal: validatedJournal,
    history: validatedHistory,
    sceneSnapshot: validatedSceneSnapshot
  };
}

function readLegacyMessages(storageLike) {
  if (!storageLike || typeof storageLike.getItem !== 'function') {
    return { foundKey: null, messages: [] };
  }
  for (const key of LEGACY_HISTORY_KEYS) {
    let raw = null;
    try {
      raw = storageLike.getItem(key);
    } catch {
      continue;
    }
    if (!raw || typeof raw !== 'string') continue;
    try {
      const parsed = JSON.parse(raw);
      if (!Array.isArray(parsed)) continue;
      const valid = sanitizeMessages(parsed);
      if (valid.length > 0) {
        return { foundKey: key, messages: valid };
      }
    } catch {
      continue;
    }
  }
  return { foundKey: null, messages: [] };
}

function buildNextSessionRecord(existing, { sessionId, messages, sceneSnapshot, eventId, now }) {
  const currentRevision = existing ? existing.revision : 0;
  const nextRevision = currentRevision + 1;
  const processedEventIds = Array.isArray(existing?.processedEventIds)
    ? existing.processedEventIds.slice()
    : [];

  if (typeof eventId === 'string' && eventId.trim()) {
    processedEventIds.push(eventId.trim());
    if (processedEventIds.length > MAX_PROCESSED_EVENT_IDS) {
      processedEventIds.splice(0, processedEventIds.length - MAX_PROCESSED_EVENT_IDS);
    }
  }

  const nextMessages =
    messages !== undefined
      ? sanitizeMessages(messages)
      : deepClone(existing?.messages || []);

  let nextSceneSnapshot = existing?.sceneSnapshot
    ? stripSensitiveFields(existing.sceneSnapshot, { stripSensitiveValues: true })
    : null;
  if (sceneSnapshot !== undefined) {
    nextSceneSnapshot =
      sceneSnapshot === null
        ? null
        : stripSensitiveFields(sceneSnapshot, { stripSensitiveValues: true });
  }

  return {
    sessionId,
    messages: nextMessages,
    sceneSnapshot: nextSceneSnapshot,
    revision: nextRevision,
    processedEventIds,
    createdAt: existing?.createdAt ?? now,
    updatedAt: now
  };
}

// ---------------------------------------------------------------------------
// BroadcastChannel Sync Helper
// ---------------------------------------------------------------------------

function createSyncHub(channelName) {
  const clientId = createId('tab');
  const listeners = new Set();
  let channel = null;

  function open() {
    if (channel) return;
    if (!channelName || typeof globalThis.BroadcastChannel !== 'function') return;
    try {
      channel = new globalThis.BroadcastChannel(channelName);
      if (typeof channel.unref === 'function') {
        channel.unref();
      }
      channel.onmessage = (event) => {
        const msg = event?.data;
        if (!msg || typeof msg !== 'object') return;
        if (msg.sourceClientId === clientId) return;
        for (const listener of Array.from(listeners)) {
          try {
            listener(deepClone(msg));
          } catch {
            // Isolate listener errors
          }
        }
      };
    } catch {
      channel = null;
    }
  }

  function broadcast(message) {
    if (!channel) return;
    try {
      channel.postMessage({
        ...message,
        sourceClientId: clientId
      });
    } catch {
      // Channel may already be closed
    }
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('onRemoteSync expects a function listener');
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  function close() {
    listeners.clear();
    if (channel) {
      try {
        channel.onmessage = null;
        channel.close();
      } catch {
        // Ignore close errors
      }
      channel = null;
    }
  }

  return { open, broadcast, subscribe, close };
}

// ---------------------------------------------------------------------------
// Store Facade Builder (shared 100% by In-Memory and IndexedDB engines)
// ---------------------------------------------------------------------------

function buildStoreFacade(engine, { channelName = 'xiaotao_sync_v1', diagnostics = null } = {}) {
  const syncHub = createSyncHub(channelName);
  let initialized = false;
  let initPromise = null;

  async function init() {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        await engine.open();
        syncHub.open();
        initialized = true;
      })().finally(() => {
        initPromise = null;
      });
    }
    await initPromise;
  }

  async function ensureInit() {
    if (!initialized) {
      await init();
    }
  }

  function onRemoteSync(listener) {
    return syncHub.subscribe(listener);
  }

  async function migrateFromLegacyLocalStorage(storageLike = globalThis.localStorage) {
    await ensureInit();
    if (!storageLike || typeof storageLike.getItem !== 'function') {
      return { migrated: false, count: 0 };
    }

    const legacy = readLegacyMessages(storageLike);
    const result = await engine.migrateLegacy(legacy);

    if (result.migrated) {
      syncHub.broadcast({
        type: 'session_updated',
        sessionId: 'default',
        revision: result.revision,
        updatedAt: Date.now()
      });
    }

    return { migrated: result.migrated, count: result.count };
  }

  async function getSession(sessionId = 'default') {
    await ensureInit();
    const record = await engine.getSession(sessionId);
    return clonePublicSession(record);
  }

  async function saveSession({
    sessionId = 'default',
    messages,
    sceneSnapshot,
    expectedRevision = null,
    eventId = null
  } = {}) {
    await ensureInit();
    const normalizedEventId =
      typeof eventId === 'string' && eventId.trim() ? eventId.trim() : null;

    const outcome = await engine.saveSession({
      sessionId,
      messages,
      sceneSnapshot,
      expectedRevision,
      eventId: normalizedEventId
    });

    if (outcome.deduped) {
      return {
        ok: true,
        deduped: true,
        revision: outcome.revision,
        session: clonePublicSession(outcome.session)
      };
    }

    if (!outcome.ok) {
      reportDiagnostic(diagnostics, {
        type: 'revision_conflict',
        level: 'error',
        sessionId,
        sceneRevision: outcome.currentRevision,
        payload: {
          reason: outcome.reason,
          expectedRevision,
          currentRevision: outcome.currentRevision
        }
      });
      return {
        ok: false,
        reason: outcome.reason,
        currentRevision: outcome.currentRevision
      };
    }

    syncHub.broadcast({
      type: 'session_updated',
      sessionId,
      revision: outcome.revision,
      eventId: normalizedEventId,
      updatedAt: outcome.session.updatedAt
    });

    return {
      ok: true,
      deduped: false,
      revision: outcome.revision,
      session: clonePublicSession(outcome.session)
    };
  }

  async function addConfirmedMemory({ text, sourceTurnId = null, tags = [] } = {}) {
    await ensureInit();
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('addConfirmedMemory requires a non-empty string "text"');
    }
    const now = Date.now();
    const record = {
      id: createId('mem'),
      text: text.trim(),
      tags: normalizeTags(tags),
      sourceTurnId: sourceTurnId ?? null,
      deleted: false,
      deletedAt: null,
      createdAt: now,
      updatedAt: now
    };
    const indexRecord = buildDerivedIndexRecord(record);
    await engine.putConfirmedMemoryWithIndex(record, indexRecord);

    reportDiagnostic(diagnostics, {
      type: EVENT_TYPES.MEMORY_CONFIRMED,
      payload: { memoryId: record.id }
    });
    syncHub.broadcast({
      type: 'memory_updated',
      action: 'add',
      id: record.id,
      updatedAt: now
    });

    return deepClone(record);
  }

  async function updateConfirmedMemory(id, { text, tags } = {}) {
    await ensureInit();
    if (typeof id !== 'string' || !id.trim()) {
      throw new Error('updateConfirmedMemory requires a valid memory "id"');
    }
    if (text !== undefined && (typeof text !== 'string' || !text.trim())) {
      throw new Error('updateConfirmedMemory requires a non-empty string "text" when provided');
    }

    const updated = await engine.updateConfirmedMemoryWithIndex(id, {
      text: text !== undefined ? text.trim() : undefined,
      tags: tags !== undefined ? normalizeTags(tags) : undefined
    });

    reportDiagnostic(diagnostics, {
      type: EVENT_TYPES.MEMORY_UPDATED,
      payload: { memoryId: updated.id }
    });
    syncHub.broadcast({
      type: 'memory_updated',
      action: 'update',
      id: updated.id,
      updatedAt: updated.updatedAt
    });

    return deepClone(updated);
  }

  async function deleteConfirmedMemory(id) {
    await ensureInit();
    if (typeof id !== 'string' || !id.trim()) {
      return { ok: false, deleted: false, id };
    }
    const result = await engine.softDeleteConfirmedMemoryAndDropIndex(id);
    if (result.deleted) {
      reportDiagnostic(diagnostics, {
        type: EVENT_TYPES.MEMORY_DELETED,
        payload: { memoryId: id }
      });
      syncHub.broadcast({
        type: 'memory_updated',
        action: 'delete',
        id,
        updatedAt: result.updatedAt
      });
    }
    return { ok: result.ok, deleted: result.deleted, id };
  }

  async function listConfirmedMemories({ includeDeleted = false } = {}) {
    await ensureInit();
    const all = await engine.getAllConfirmedMemories();
    const filtered = includeDeleted ? all : all.filter((m) => !m.deleted);
    filtered.sort((a, b) => (b.updatedAt - a.updatedAt) || (b.createdAt - a.createdAt));
    return deepClone(filtered);
  }

  async function queryRelevantMemories(queryText, { limit = 10 } = {}) {
    await ensureInit();
    const maxResults = typeof limit === 'number' && Number.isFinite(limit) ? Math.floor(limit) : 10;
    if (maxResults <= 0) return [];

    // Query strictly reads derived_index + confirmed_memories (never story_journal).
    const { indexEntries, memoryMap } = await engine.readIndexAndMemories();

    const activeEntries = [];
    for (const entry of indexEntries) {
      const mem = memoryMap.get(entry.memoryId);
      if (!mem || mem.deleted) continue;
      activeEntries.push({ entry, mem });
    }

    if (activeEntries.length === 0) return [];

    const normalizedQuery = normalizeText(typeof queryText === 'string' ? queryText : '');
    if (!normalizedQuery) {
      activeEntries.sort(
        (a, b) => (b.mem.updatedAt - a.mem.updatedAt) || (b.mem.createdAt - a.mem.createdAt)
      );
      return activeEntries.slice(0, maxResults).map((x) => deepClone(x.mem));
    }

    const queryInfo = extractTokens(normalizedQuery);
    let newestUpdatedAt = -Infinity;
    let oldestUpdatedAt = Infinity;
    for (const { entry } of activeEntries) {
      if (entry.updatedAt > newestUpdatedAt) newestUpdatedAt = entry.updatedAt;
      if (entry.updatedAt < oldestUpdatedAt) oldestUpdatedAt = entry.updatedAt;
    }

    const scored = [];
    for (const { entry, mem } of activeEntries) {
      const score = scoreDerivedEntry(entry, queryInfo, newestUpdatedAt, oldestUpdatedAt);
      if (score > 0) {
        scored.push({ score, mem });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return b.mem.updatedAt - a.mem.updatedAt;
    });

    return scored.slice(0, maxResults).map((item) => deepClone(item.mem));
  }

  async function addJournalEntry({ text, turnId = null } = {}) {
    await ensureInit();
    if (typeof text !== 'string' || !text.trim()) {
      throw new Error('addJournalEntry requires a non-empty string "text"');
    }
    const now = Date.now();
    const record = {
      id: createId('jrn'),
      text: text.trim(),
      turnId: turnId ?? null,
      createdAt: now,
      updatedAt: now
    };
    await engine.putJournalEntry(record);

    syncHub.broadcast({
      type: 'journal_updated',
      action: 'add',
      id: record.id,
      updatedAt: now
    });

    return deepClone(record);
  }

  async function listJournalEntries() {
    await ensureInit();
    const all = await engine.getAllJournalEntries();
    all.sort((a, b) => a.createdAt - b.createdAt);
    return deepClone(all);
  }

  async function exportArchive({
    sessionId = 'default',
    includeHistory = true,
    encryptor = null
  } = {}) {
    await ensureInit();
    if (encryptor !== null && encryptor !== undefined && typeof encryptor !== 'function') {
      throw new TypeError('exportArchive "encryptor" must be a function when provided');
    }

    const snapshot = await engine.readArchiveSnapshot(sessionId);
    const activeMemories = snapshot.confirmedMemories
      .filter((m) => !m.deleted)
      .sort((a, b) => b.updatedAt - a.updatedAt);
    const journal = snapshot.storyJournal.slice().sort((a, b) => a.createdAt - b.createdAt);

    const rawPlain = {
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      personaVersion: PERSONA_VERSION,
      exportedAt: new Date().toISOString(),
      confirmedMemories: stripSensitiveFields(activeMemories),
      storyJournal: stripSensitiveFields(journal),
      history: includeHistory ? stripSensitiveFields(sanitizeMessages(snapshot.session?.messages || [])) : [],
      sceneSnapshot: snapshot.session?.sceneSnapshot
        ? stripSensitiveFields(snapshot.session.sceneSnapshot, { stripSensitiveValues: true })
        : null
    };

    // Mandatory security assertion: exported archive must never contain apiKey or token values.
    const sensitivePath = findSensitiveKeyPath(rawPlain);
    if (sensitivePath) {
      reportDiagnostic(diagnostics, {
        type: 'archive_export_blocked',
        level: 'error',
        sessionId,
        payload: { reason: 'sensitive_field_detected', field: sensitivePath }
      });
      throw new Error(`档案导出已阻断：检测到敏感凭据残留（${sensitivePath}）`);
    }

    const exportedOutput = typeof encryptor === 'function' ? await encryptor(rawPlain) : rawPlain;
    const outputLeakPath = findSensitiveKeyPath(exportedOutput);
    if (outputLeakPath) {
      reportDiagnostic(diagnostics, {
        type: 'archive_export_blocked',
        level: 'error',
        sessionId,
        payload: { reason: 'sensitive_field_detected', field: outputLeakPath }
      });
      throw new Error(`档案导出已阻断：检测到敏感凭据残留（${outputLeakPath}）`);
    }

    reportDiagnostic(diagnostics, {
      type: EVENT_TYPES.ARCHIVE_EXPORTED,
      sessionId,
      payload: {
        encrypted: typeof encryptor === 'function',
        memoryCount: rawPlain.confirmedMemories.length,
        turnCount: rawPlain.history.length
      }
    });

    return exportedOutput;
  }

  async function importArchive(rawInput, { sessionId = 'default', decryptor = null } = {}) {
    await ensureInit();
    if (decryptor !== null && decryptor !== undefined && typeof decryptor !== 'function') {
      throw new TypeError('importArchive "decryptor" must be a function when provided');
    }

    let decoded = rawInput;
    if (typeof decryptor === 'function') {
      decoded = await decryptor(rawInput);
    }

    // Validate completely before touching any persisted store (atomic rejection on error).
    const validated = parseAndValidateArchive(decoded);
    const sensitivePath = findSensitiveKeyPath(validated);
    if (sensitivePath) {
      throw new Error(`档案导入已阻断：检测到异常敏感凭据残留（${sensitivePath}）`);
    }

    const indexRecords = validated.confirmedMemories
      .filter((m) => !m.deleted)
      .map((m) => buildDerivedIndexRecord(m));

    const result = await engine.applyArchiveImport({
      sessionId,
      confirmedMemories: validated.confirmedMemories,
      storyJournal: validated.storyJournal,
      history: validated.history,
      sceneSnapshot: validated.sceneSnapshot,
      indexRecords
    });

    reportDiagnostic(diagnostics, {
      type: EVENT_TYPES.ARCHIVE_IMPORTED,
      sessionId,
      sceneRevision: result.revision,
      payload: {
        memoryCount: validated.confirmedMemories.filter((m) => !m.deleted).length,
        turnCount: validated.history.length
      }
    });

    syncHub.broadcast({
      type: 'archive_imported',
      sessionId,
      revision: result.revision,
      updatedAt: Date.now()
    });

    return {
      ok: true,
      schemaVersion: ARCHIVE_SCHEMA_VERSION,
      revision: result.revision,
      counts: {
        confirmedMemories: validated.confirmedMemories.filter((m) => !m.deleted).length,
        storyJournal: validated.storyJournal.length,
        history: validated.history.length
      }
    };
  }

  async function clearAllData() {
    await ensureInit();
    await engine.clearAll();
    syncHub.broadcast({
      type: 'data_cleared',
      updatedAt: Date.now()
    });
    return { ok: true };
  }

  async function close() {
    syncHub.close();
    await engine.close();
    initialized = false;
  }

  return {
    backend: engine.backend,
    init,
    onRemoteSync,
    migrateFromLegacyLocalStorage,
    getSession,
    saveSession,
    addConfirmedMemory,
    updateConfirmedMemory,
    deleteConfirmedMemory,
    listConfirmedMemories,
    queryRelevantMemories,
    addJournalEntry,
    listJournalEntries,
    exportArchive,
    importArchive,
    clearAllData,
    close
  };
}

// ---------------------------------------------------------------------------
// In-Memory Storage Engine (Node 22 tests & fallback when IndexedDB absent)
// ---------------------------------------------------------------------------

function createMemoryEngine() {
  let sessions = new Map();
  let confirmedMemories = new Map();
  let storyJournal = new Map();
  let derivedIndex = new Map();
  let meta = new Map();

  return {
    backend: 'memory',

    async open() {
      // No-op for in-memory maps
    },

    async close() {
      // Keep data intact unless clearAllData() is explicitly invoked;
      // closing only releases connection/channel resources.
    },

    async migrateLegacy(legacy) {
      const flag = meta.get('migratedFromLocalStorage');
      if (flag && flag.value === true) {
        return { migrated: false, count: 0, revision: sessions.get('default')?.revision ?? 0 };
      }

      const now = Date.now();
      const existingDefault = sessions.get('default');
      const hasExistingMessages =
        existingDefault && Array.isArray(existingDefault.messages) && existingDefault.messages.length > 0;

      let migrated = false;
      let count = 0;
      let revision = existingDefault?.revision ?? 0;

      if (!hasExistingMessages && legacy.messages.length > 0) {
        const nextSession = {
          sessionId: 'default',
          messages: deepClone(legacy.messages),
          sceneSnapshot: existingDefault?.sceneSnapshot
            ? deepClone(existingDefault.sceneSnapshot)
            : cloneInitialSceneState(),
          revision: (existingDefault?.revision ?? 0) + 1,
          processedEventIds: existingDefault?.processedEventIds
            ? existingDefault.processedEventIds.slice()
            : [],
          createdAt: existingDefault?.createdAt ?? now,
          updatedAt: now
        };
        sessions.set('default', nextSession);
        migrated = true;
        count = legacy.messages.length;
        revision = nextSession.revision;
      }

      meta.set('migratedFromLocalStorage', {
        key: 'migratedFromLocalStorage',
        value: true,
        sourceKey: legacy.foundKey,
        migratedCount: count,
        updatedAt: now
      });

      return { migrated, count, revision };
    },

    async getSession(sessionId) {
      const record = sessions.get(sessionId);
      return record ? deepClone(record) : null;
    },

    async saveSession({ sessionId, messages, sceneSnapshot, expectedRevision, eventId }) {
      const existing = sessions.get(sessionId) || null;
      const currentRevision = existing ? existing.revision : 0;

      if (eventId && existing?.processedEventIds?.includes(eventId)) {
        return {
          ok: true,
          deduped: true,
          revision: currentRevision,
          session: deepClone(existing)
        };
      }

      if (
        expectedRevision !== null &&
        expectedRevision !== undefined &&
        expectedRevision !== currentRevision
      ) {
        return {
          ok: false,
          reason: 'revision_conflict',
          currentRevision
        };
      }

      const now = Date.now();
      const nextRecord = buildNextSessionRecord(existing, {
        sessionId,
        messages,
        sceneSnapshot,
        eventId,
        now
      });
      sessions.set(sessionId, nextRecord);

      return {
        ok: true,
        deduped: false,
        revision: nextRecord.revision,
        session: deepClone(nextRecord)
      };
    },

    async putConfirmedMemoryWithIndex(memoryRecord, indexRecord) {
      confirmedMemories.set(memoryRecord.id, deepClone(memoryRecord));
      derivedIndex.set(indexRecord.memoryId, deepClone(indexRecord));
    },

    async updateConfirmedMemoryWithIndex(id, { text, tags }) {
      const existing = confirmedMemories.get(id);
      if (!existing || existing.deleted) {
        throw new Error(`Confirmed memory "${id}" not found or already deleted`);
      }
      const now = Date.now();
      const updated = {
        ...deepClone(existing),
        text: text !== undefined ? text : existing.text,
        tags: tags !== undefined ? tags : existing.tags,
        updatedAt: Math.max(now, existing.updatedAt + 1)
      };
      const nextIndex = buildDerivedIndexRecord(updated);
      confirmedMemories.set(id, updated);
      derivedIndex.set(id, nextIndex);
      return deepClone(updated);
    },

    async softDeleteConfirmedMemoryAndDropIndex(id) {
      const existing = confirmedMemories.get(id);
      if (!existing) {
        return { ok: false, deleted: false, updatedAt: Date.now() };
      }
      const now = Date.now();
      if (!existing.deleted) {
        const updated = {
          ...deepClone(existing),
          deleted: true,
          deletedAt: now,
          updatedAt: Math.max(now, existing.updatedAt + 1)
        };
        confirmedMemories.set(id, updated);
      }
      // Always remove from derived_index to guarantee invalidation
      derivedIndex.delete(id);
      return { ok: true, deleted: true, updatedAt: now };
    },

    async getAllConfirmedMemories() {
      return Array.from(confirmedMemories.values(), (m) => deepClone(m));
    },

    async readIndexAndMemories() {
      const indexEntries = Array.from(derivedIndex.values(), (entry) => deepClone(entry));
      const memoryMap = new Map();
      for (const [id, mem] of confirmedMemories.entries()) {
        memoryMap.set(id, deepClone(mem));
      }
      return { indexEntries, memoryMap };
    },

    async putJournalEntry(record) {
      storyJournal.set(record.id, deepClone(record));
    },

    async getAllJournalEntries() {
      return Array.from(storyJournal.values(), (entry) => deepClone(entry));
    },

    async readArchiveSnapshot(sessionId) {
      return {
        session: sessions.get(sessionId) ? deepClone(sessions.get(sessionId)) : null,
        confirmedMemories: Array.from(confirmedMemories.values(), (m) => deepClone(m)),
        storyJournal: Array.from(storyJournal.values(), (j) => deepClone(j))
      };
    },

    async applyArchiveImport({
      sessionId,
      confirmedMemories: importedMemories,
      storyJournal: importedJournal,
      history,
      sceneSnapshot,
      indexRecords
    }) {
      // Build new maps completely before swapping to guarantee atomicity.
      const nextMemories = new Map();
      for (const mem of importedMemories) {
        nextMemories.set(mem.id, deepClone(mem));
      }

      const nextIndex = new Map();
      for (const idx of indexRecords) {
        nextIndex.set(idx.memoryId, deepClone(idx));
      }

      const nextJournal = new Map();
      for (const entry of importedJournal) {
        nextJournal.set(entry.id, deepClone(entry));
      }

      const now = Date.now();
      const existingSession = sessions.get(sessionId) || null;
      const nextRevision = (existingSession?.revision ?? 0) + 1;
      const nextSession = {
        sessionId,
        messages: deepClone(history),
        sceneSnapshot: sceneSnapshot ? deepClone(sceneSnapshot) : null,
        revision: nextRevision,
        processedEventIds: [],
        createdAt: existingSession?.createdAt ?? now,
        updatedAt: now
      };

      const nextSessions = new Map(sessions);
      nextSessions.set(sessionId, nextSession);

      const nextMeta = new Map(meta);
      nextMeta.set('migratedFromLocalStorage', {
        key: 'migratedFromLocalStorage',
        value: true,
        updatedAt: now
      });
      nextMeta.set('lastImportedAt', {
        key: 'lastImportedAt',
        value: now,
        updatedAt: now
      });

      // Atomic swap
      confirmedMemories = nextMemories;
      derivedIndex = nextIndex;
      storyJournal = nextJournal;
      sessions = nextSessions;
      meta = nextMeta;

      return { revision: nextRevision };
    },

    async clearAll() {
      sessions.clear();
      confirmedMemories.clear();
      storyJournal.clear();
      derivedIndex.clear();
      meta.clear();
    }
  };
}

// ---------------------------------------------------------------------------
// Native IndexedDB Storage Engine (Browser)
// ---------------------------------------------------------------------------

function runIdbTransaction(db, storeNames, mode, executor) {
  return new Promise((resolve, reject) => {
    let tx;
    try {
      tx = db.transaction(storeNames, mode);
    } catch (err) {
      reject(err);
      return;
    }

    let resultValue;
    let settled = false;

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        tx.abort();
      } catch {
        // Ignore if already aborting/finished
      }
      reject(err instanceof Error ? err : new Error(String(err)));
    };

    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve(resultValue);
    };

    tx.onerror = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('IndexedDB transaction error'));
    };

    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('IndexedDB transaction aborted'));
    };

    const stores = {};
    for (const name of storeNames) {
      stores[name] = tx.objectStore(name);
    }

    try {
      executor(
        stores,
        (val) => {
          resultValue = val;
        },
        fail,
        tx
      );
    } catch (err) {
      fail(err);
    }
  });
}

function createIndexedDbEngine(dbName) {
  let db = null;

  function requireDb() {
    if (!db) {
      throw new Error('IndexedDB is not open; call init() first');
    }
    return db;
  }

  return {
    backend: 'indexeddb',

    open() {
      if (db) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const request = globalThis.indexedDB.open(dbName, DB_VERSION);

        request.onupgradeneeded = () => {
          const database = request.result;

          if (!database.objectStoreNames.contains(STORE_NAMES.SESSIONS)) {
            database.createObjectStore(STORE_NAMES.SESSIONS, { keyPath: 'sessionId' });
          }

          if (!database.objectStoreNames.contains(STORE_NAMES.CONFIRMED_MEMORIES)) {
            const memStore = database.createObjectStore(STORE_NAMES.CONFIRMED_MEMORIES, {
              keyPath: 'id'
            });
            memStore.createIndex('updatedAt', 'updatedAt', { unique: false });
            memStore.createIndex('deleted', 'deleted', { unique: false });
          }

          if (!database.objectStoreNames.contains(STORE_NAMES.STORY_JOURNAL)) {
            const journalStore = database.createObjectStore(STORE_NAMES.STORY_JOURNAL, {
              keyPath: 'id'
            });
            journalStore.createIndex('createdAt', 'createdAt', { unique: false });
          }

          if (!database.objectStoreNames.contains(STORE_NAMES.DERIVED_INDEX)) {
            const indexStore = database.createObjectStore(STORE_NAMES.DERIVED_INDEX, {
              keyPath: 'memoryId'
            });
            indexStore.createIndex('updatedAt', 'updatedAt', { unique: false });
          }

          if (!database.objectStoreNames.contains(STORE_NAMES.META)) {
            database.createObjectStore(STORE_NAMES.META, { keyPath: 'key' });
          }
        };

        request.onsuccess = () => {
          db = request.result;
          db.onversionchange = () => {
            try {
              db?.close();
            } catch {}
            db = null;
          };
          resolve();
        };

        request.onerror = () => {
          reject(request.error || new Error('Failed to open IndexedDB'));
        };
      });
    },

    async close() {
      if (db) {
        try {
          db.close();
        } catch {
          // Ignore close errors
        }
        db = null;
      }
    },

    migrateLegacy(legacy) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.META, STORE_NAMES.SESSIONS],
        'readwrite',
        (stores, setResult, fail) => {
          const metaReq = stores[STORE_NAMES.META].get('migratedFromLocalStorage');
          metaReq.onerror = () => fail(metaReq.error);
          metaReq.onsuccess = () => {
            const flag = metaReq.result;
            if (flag && flag.value === true) {
              setResult({ migrated: false, count: 0, revision: 0 });
              return;
            }

            const sessionReq = stores[STORE_NAMES.SESSIONS].get('default');
            sessionReq.onerror = () => fail(sessionReq.error);
            sessionReq.onsuccess = () => {
              const existingDefault = sessionReq.result || null;
              const now = Date.now();
              const hasExistingMessages =
                existingDefault &&
                Array.isArray(existingDefault.messages) &&
                existingDefault.messages.length > 0;

              let migrated = false;
              let count = 0;
              let revision = existingDefault?.revision ?? 0;

              if (!hasExistingMessages && legacy.messages.length > 0) {
                const nextSession = {
                  sessionId: 'default',
                  messages: deepClone(legacy.messages),
                  sceneSnapshot: existingDefault?.sceneSnapshot
                    ? deepClone(existingDefault.sceneSnapshot)
                    : cloneInitialSceneState(),
                  revision: (existingDefault?.revision ?? 0) + 1,
                  processedEventIds: existingDefault?.processedEventIds
                    ? existingDefault.processedEventIds.slice()
                    : [],
                  createdAt: existingDefault?.createdAt ?? now,
                  updatedAt: now
                };
                stores[STORE_NAMES.SESSIONS].put(nextSession);
                migrated = true;
                count = legacy.messages.length;
                revision = nextSession.revision;
              }

              stores[STORE_NAMES.META].put({
                key: 'migratedFromLocalStorage',
                value: true,
                sourceKey: legacy.foundKey,
                migratedCount: count,
                updatedAt: now
              });

              setResult({ migrated, count, revision });
            };
          };
        }
      );
    },

    getSession(sessionId) {
      const database = requireDb();
      return runIdbTransaction(database, [STORE_NAMES.SESSIONS], 'readonly', (stores, setResult, fail) => {
        const req = stores[STORE_NAMES.SESSIONS].get(sessionId);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    saveSession({ sessionId, messages, sceneSnapshot, expectedRevision, eventId }) {
      const database = requireDb();
      return runIdbTransaction(database, [STORE_NAMES.SESSIONS], 'readwrite', (stores, setResult, fail) => {
        const getReq = stores[STORE_NAMES.SESSIONS].get(sessionId);
        getReq.onerror = () => fail(getReq.error);
        getReq.onsuccess = () => {
          const existing = getReq.result || null;
          const currentRevision = existing ? existing.revision : 0;

          // Single-transaction eventId deduplication check
          if (eventId && existing?.processedEventIds?.includes(eventId)) {
            setResult({
              ok: true,
              deduped: true,
              revision: currentRevision,
              session: deepClone(existing)
            });
            return;
          }

          // Single-transaction optimistic concurrency (expectedRevision) check
          if (
            expectedRevision !== null &&
            expectedRevision !== undefined &&
            expectedRevision !== currentRevision
          ) {
            setResult({
              ok: false,
              reason: 'revision_conflict',
              currentRevision
            });
            return;
          }

          const now = Date.now();
          const nextRecord = buildNextSessionRecord(existing, {
            sessionId,
            messages,
            sceneSnapshot,
            eventId,
            now
          });
          const putReq = stores[STORE_NAMES.SESSIONS].put(nextRecord);
          putReq.onerror = () => fail(putReq.error);
          putReq.onsuccess = () => {
            setResult({
              ok: true,
              deduped: false,
              revision: nextRecord.revision,
              session: deepClone(nextRecord)
            });
          };
        };
      });
    },

    putConfirmedMemoryWithIndex(memoryRecord, indexRecord) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.CONFIRMED_MEMORIES, STORE_NAMES.DERIVED_INDEX],
        'readwrite',
        (stores, setResult) => {
          stores[STORE_NAMES.CONFIRMED_MEMORIES].put(deepClone(memoryRecord));
          stores[STORE_NAMES.DERIVED_INDEX].put(deepClone(indexRecord));
          setResult(true);
        }
      );
    },

    updateConfirmedMemoryWithIndex(id, { text, tags }) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.CONFIRMED_MEMORIES, STORE_NAMES.DERIVED_INDEX],
        'readwrite',
        (stores, setResult, fail) => {
          const getReq = stores[STORE_NAMES.CONFIRMED_MEMORIES].get(id);
          getReq.onerror = () => fail(getReq.error);
          getReq.onsuccess = () => {
            const existing = getReq.result;
            if (!existing || existing.deleted) {
              fail(new Error(`Confirmed memory "${id}" not found or already deleted`));
              return;
            }
            const now = Date.now();
            const updated = {
              ...existing,
              text: text !== undefined ? text : existing.text,
              tags: tags !== undefined ? tags : existing.tags,
              updatedAt: Math.max(now, existing.updatedAt + 1)
            };
            const nextIndex = buildDerivedIndexRecord(updated);
            stores[STORE_NAMES.CONFIRMED_MEMORIES].put(updated);
            stores[STORE_NAMES.DERIVED_INDEX].put(nextIndex);
            setResult(deepClone(updated));
          };
        }
      );
    },

    softDeleteConfirmedMemoryAndDropIndex(id) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.CONFIRMED_MEMORIES, STORE_NAMES.DERIVED_INDEX],
        'readwrite',
        (stores, setResult, fail) => {
          const getReq = stores[STORE_NAMES.CONFIRMED_MEMORIES].get(id);
          getReq.onerror = () => fail(getReq.error);
          getReq.onsuccess = () => {
            const existing = getReq.result;
            const now = Date.now();
            if (!existing) {
              setResult({ ok: false, deleted: false, updatedAt: now });
              return;
            }
            if (!existing.deleted) {
              const updated = {
                ...existing,
                deleted: true,
                deletedAt: now,
                updatedAt: Math.max(now, existing.updatedAt + 1)
              };
              stores[STORE_NAMES.CONFIRMED_MEMORIES].put(updated);
            }
            stores[STORE_NAMES.DERIVED_INDEX].delete(id);
            setResult({ ok: true, deleted: true, updatedAt: now });
          };
        }
      );
    },

    getAllConfirmedMemories() {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.CONFIRMED_MEMORIES],
        'readonly',
        (stores, setResult, fail) => {
          const req = stores[STORE_NAMES.CONFIRMED_MEMORIES].getAll();
          req.onerror = () => fail(req.error);
          req.onsuccess = () => setResult(req.result || []);
        }
      );
    },

    readIndexAndMemories() {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.DERIVED_INDEX, STORE_NAMES.CONFIRMED_MEMORIES],
        'readonly',
        (stores, setResult, fail) => {
          const idxReq = stores[STORE_NAMES.DERIVED_INDEX].getAll();
          idxReq.onerror = () => fail(idxReq.error);
          idxReq.onsuccess = () => {
            const memReq = stores[STORE_NAMES.CONFIRMED_MEMORIES].getAll();
            memReq.onerror = () => fail(memReq.error);
            memReq.onsuccess = () => {
              const memoryMap = new Map();
              for (const mem of memReq.result || []) {
                memoryMap.set(mem.id, mem);
              }
              setResult({
                indexEntries: idxReq.result || [],
                memoryMap
              });
            };
          };
        }
      );
    },

    putJournalEntry(record) {
      const database = requireDb();
      return runIdbTransaction(database, [STORE_NAMES.STORY_JOURNAL], 'readwrite', (stores, setResult) => {
        stores[STORE_NAMES.STORY_JOURNAL].put(deepClone(record));
        setResult(true);
      });
    },

    getAllJournalEntries() {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.STORY_JOURNAL],
        'readonly',
        (stores, setResult, fail) => {
          const req = stores[STORE_NAMES.STORY_JOURNAL].getAll();
          req.onerror = () => fail(req.error);
          req.onsuccess = () => setResult(req.result || []);
        }
      );
    },

    readArchiveSnapshot(sessionId) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [STORE_NAMES.SESSIONS, STORE_NAMES.CONFIRMED_MEMORIES, STORE_NAMES.STORY_JOURNAL],
        'readonly',
        (stores, setResult, fail) => {
          const sessionReq = stores[STORE_NAMES.SESSIONS].get(sessionId);
          sessionReq.onerror = () => fail(sessionReq.error);
          sessionReq.onsuccess = () => {
            const memReq = stores[STORE_NAMES.CONFIRMED_MEMORIES].getAll();
            memReq.onerror = () => fail(memReq.error);
            memReq.onsuccess = () => {
              const journalReq = stores[STORE_NAMES.STORY_JOURNAL].getAll();
              journalReq.onerror = () => fail(journalReq.error);
              journalReq.onsuccess = () => {
                setResult({
                  session: sessionReq.result || null,
                  confirmedMemories: memReq.result || [],
                  storyJournal: journalReq.result || []
                });
              };
            };
          };
        }
      );
    },

    applyArchiveImport({
      sessionId,
      confirmedMemories: importedMemories,
      storyJournal: importedJournal,
      history,
      sceneSnapshot,
      indexRecords
    }) {
      const database = requireDb();
      return runIdbTransaction(database, ALL_STORES, 'readwrite', (stores, setResult, fail) => {
        const sessionReq = stores[STORE_NAMES.SESSIONS].get(sessionId);
        sessionReq.onerror = () => fail(sessionReq.error);
        sessionReq.onsuccess = () => {
          const existingSession = sessionReq.result || null;
          const now = Date.now();
          const nextRevision = (existingSession?.revision ?? 0) + 1;

          stores[STORE_NAMES.CONFIRMED_MEMORIES].clear();
          stores[STORE_NAMES.DERIVED_INDEX].clear();
          stores[STORE_NAMES.STORY_JOURNAL].clear();

          for (const mem of importedMemories) {
            stores[STORE_NAMES.CONFIRMED_MEMORIES].put(deepClone(mem));
          }
          for (const idx of indexRecords) {
            stores[STORE_NAMES.DERIVED_INDEX].put(deepClone(idx));
          }
          for (const entry of importedJournal) {
            stores[STORE_NAMES.STORY_JOURNAL].put(deepClone(entry));
          }

          stores[STORE_NAMES.SESSIONS].put({
            sessionId,
            messages: deepClone(history),
            sceneSnapshot: sceneSnapshot ? deepClone(sceneSnapshot) : null,
            revision: nextRevision,
            processedEventIds: [],
            createdAt: existingSession?.createdAt ?? now,
            updatedAt: now
          });

          stores[STORE_NAMES.META].put({
            key: 'migratedFromLocalStorage',
            value: true,
            updatedAt: now
          });
          stores[STORE_NAMES.META].put({
            key: 'lastImportedAt',
            value: now,
            updatedAt: now
          });

          setResult({ revision: nextRevision });
        };
      });
    },

    clearAll() {
      const database = requireDb();
      return runIdbTransaction(database, ALL_STORES, 'readwrite', (stores, setResult) => {
        for (const name of ALL_STORES) {
          stores[name].clear();
        }
        setResult(true);
      });
    }
  };
}

// ---------------------------------------------------------------------------
// Public Factory Exports
// ---------------------------------------------------------------------------

export function createInMemoryStore({ diagnostics = null, channelName = 'xiaotao_sync_v1' } = {}) {
  const engine = createMemoryEngine();
  return buildStoreFacade(engine, { channelName, diagnostics });
}

export function createMemoryStore({
  dbName = 'xiaotao_agent_db',
  channelName = 'xiaotao_sync_v1',
  diagnostics = null
} = {}) {
  if (typeof globalThis.indexedDB === 'undefined' || !globalThis.indexedDB) {
    return createInMemoryStore({ diagnostics, channelName });
  }
  const engine = createIndexedDbEngine(dbName);
  return buildStoreFacade(engine, { channelName, diagnostics });
}
