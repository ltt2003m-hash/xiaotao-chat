// Hermes 4-Tier Long-Term Memory Engine + Per-Character Continuous Timelines.
// Pure native ES Module compatible with modern browsers (IndexedDB 6 tables)
// and Node 22 (100% same-contract in-memory engine).
// Strict physical isolation by characterId: switching characters never overwrites
// or leaks memory/timeline across characters.

import { createId } from './events.js';
import {
  SENSITIVE_KEY_PATTERN,
  SENSITIVE_VALUE_PATTERN
} from './sensitivePatterns.js';

export const USER_MD_CHAR_LIMIT = 1375;
export const MEMORY_MD_CHAR_LIMIT = 2200;
export const MAX_RECENT_TURNS = 8;

export const HERMES_STORE_NAMES = Object.freeze({
  TIMELINES: 'timelines',
  PROFILES_MD: 'profiles_md',
  CANDIDATES: 'candidates',
  TOMBSTONES: 'tombstones',
  DREAM_LOGS: 'dream_logs',
  SESSION_INDEX: 'session_index'
});

const ALL_STORES = Object.freeze(Object.values(HERMES_STORE_NAMES));
const DB_VERSION = 1;

const CJK_STOP_CHARS = new Set([
  '的', '了', '在', '是', '我', '你', '他', '她', '它', '们',
  '这', '那', '就', '都', '也', '和', '与', '或', '很', '啊',
  '呢', '吧', '吗', '嘛', '呀', '哦', '嗯', '个', '把', '被',
  '让', '给', '到', '说', '会', '要', '有', '没', '不', '一'
]);

const CREDENTIAL_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/gi,
  /(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /(?<![A-Za-z0-9])Basic\s+[A-Za-z0-9+/=]{8,}/gi,
  /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{10,}/gi,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{20,}/g,
  /\b(?:api[_-]?key|access[_-]?token|refresh[_-]?token|auth[_-]?token|secret|password|passwd)\s*[:=]\s*[^\s,;，；]+/gi
];

// ---------------------------------------------------------------------------
// Pure Helpers: Cloning, Sanitization, Truncation, Tombstone Matching, Search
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
      // Fallback below
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function requireCharacterId(characterId) {
  const id = typeof characterId === 'string' ? characterId.trim() : '';
  if (!id) {
    throw new Error('HermesMemoryStore 需要有效的非空 characterId');
  }
  return id;
}

/**
 * Strip leaked credentials (sk-..., Bearer ..., Basic ..., api_key=...) from memory text.
 */
export function sanitizeMemoryText(text) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const regex of CREDENTIAL_PATTERNS) {
    out = out.replace(regex, '');
  }
  // Clean up lines that became empty bullet markers after credential stripping
  const lines = out.split(/\r?\n/);
  const cleanedLines = [];
  for (const line of lines) {
    const trimmed = line.replace(/[ \t]{2,}/g, ' ').trimEnd();
    if (/^\s*[-*•]\s*$/.test(trimmed)) continue;
    cleanedLines.push(trimmed);
  }
  return cleanedLines.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

function stripSensitiveBundle(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') return sanitizeMemoryText(value);
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    return value.map((item) => stripSensitiveBundle(item));
  }
  if (!isPlainObject(value)) return deepClone(value);
  const clean = {};
  for (const [k, v] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(k)) continue;
    if (typeof v === 'string' && SENSITIVE_VALUE_PATTERN.test(v)) {
      const sanitized = sanitizeMemoryText(v);
      if (sanitized) clean[k] = sanitized;
      continue;
    }
    clean[k] = stripSensitiveBundle(v);
  }
  return clean;
}

/**
 * Gracefully truncate Markdown text within a strict character budget.
 * Preserves top-level heading (if present) and retains the newest/latest lines/entries.
 */
export function truncateWithinLimit(text, limit) {
  const maxLen = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 0;
  if (typeof text !== 'string' || maxLen <= 0) return '';
  const normalized = text.trim();
  if (normalized.length <= maxLen) return normalized;

  const lines = normalized.split(/\r?\n/).map((l) => l.trimEnd());
  let header = '';
  let bodyLines = lines;

  if (lines.length > 1 && /^#\s+/.test(lines[0].trim())) {
    header = lines[0].trim();
    bodyLines = lines.slice(1);
  }

  const nonEmptyBody = bodyLines.filter((l) => l.trim().length > 0);
  if (nonEmptyBody.length === 0) {
    return normalized.slice(0, maxLen);
  }

  const headerOverhead = header ? header.length + 1 : 0;
  const availableForBody = maxLen - headerOverhead;

  if (availableForBody <= 16) {
    return normalized.slice(0, maxLen);
  }

  // Keep the newest entries from the end working backwards
  const kept = [];
  let used = 0;
  for (let i = nonEmptyBody.length - 1; i >= 0; i -= 1) {
    const line = nonEmptyBody[i];
    const extra = kept.length === 0 ? line.length : line.length + 1;
    if (used + extra <= availableForBody) {
      kept.push(line);
      used += extra;
    } else if (kept.length === 0) {
      // Single newest line alone exceeds budget: trim cleanly
      kept.push(line.slice(0, availableForBody));
      used = availableForBody;
      break;
    } else {
      break;
    }
  }

  kept.reverse();
  const combined = header ? `${header}\n${kept.join('\n')}` : kept.join('\n');
  return combined.length <= maxLen ? combined : combined.slice(0, maxLen);
}

/**
 * Normalize a fact string for stable tombstone and deduplication matching.
 */
export function normalizeFactForComparison(text) {
  if (typeof text !== 'string') return '';
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/^\s*[-*•\d.)]+\s*/, '')
    .replace(/\[[^\]]*\]/g, '')
    .replace(/[，。！？、；："'“”‘’（）()【】《》,.!?;:\s]+/g, '')
    .trim();
}

function isLineBlockedByTombstone(line, tombstoneList) {
  if (!Array.isArray(tombstoneList) || tombstoneList.length === 0) return false;
  const normLine = normalizeFactForComparison(line);
  if (!normLine) return false;
  // Never strip pure markdown headings
  if (/^\s*#{1,6}\s+/.test(line)) return false;

  for (const tomb of tombstoneList) {
    const normTomb =
      typeof tomb === 'string'
        ? normalizeFactForComparison(tomb)
        : tomb?.normalizedText || normalizeFactForComparison(tomb?.rawText || '');
    if (!normTomb || normTomb.length < 2) continue;

    if (normLine === normTomb) return true;
    if (normTomb.length >= 3 && (normLine.includes(normTomb) || normTomb.includes(normLine))) {
      // Guard against short generic line accidentally matching a long tombstone
      const shorter = Math.min(normLine.length, normTomb.length);
      const longer = Math.max(normLine.length, normTomb.length);
      if (shorter >= 3 && (normLine.includes(normTomb) || shorter / longer >= 0.6)) {
        return true;
      }
    }
  }
  return false;
}

/**
 * Pure helper to remove any lines matching tombstoned facts from Markdown text.
 */
export function filterTextAgainstTombstones(text, tombstones = []) {
  if (typeof text !== 'string' || !text.trim()) return '';
  if (!Array.isArray(tombstones) || tombstones.length === 0) return text.trim();
  const lines = text.split(/\r?\n/);
  const kept = lines.filter((line) => !isLineBlockedByTombstone(line, tombstones));
  return kept.join('\n').replace(/\n{3,}/g, '\n\n').trim();
}

// ---------------------------------------------------------------------------
// Zero-API Heuristic Candidate Fact Extractor
// ---------------------------------------------------------------------------

function computeValidUntil(clause, now) {
  const dayMs = 24 * 60 * 60 * 1000;
  if (/今晚|今天晚上/.test(clause)) return now + dayMs;
  if (/明天/.test(clause)) return now + 2 * dayMs;
  if (/后天/.test(clause)) return now + 3 * dayMs;
  if (/这周末|本周末|周末/.test(clause)) return now + 7 * dayMs;
  if (/下周/.test(clause)) return now + 10 * dayMs;
  if (/下个月/.test(clause)) return now + 35 * dayMs;
  return null;
}

const HEURISTIC_RULES = [
  {
    category: 'allergy',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?对([^，。！？；\n]{1,18}?)过敏/g,
    format: (m) => `对${m[1].trim()}过敏`
  },
  {
    category: 'diet_avoid',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?(?:平时|一般|从来|基本|向来)?(?:不吃|不能吃|忌口|讨厌吃)([^，。！？；\n]{1,18})/g,
    format: (m) => `不吃${m[1].trim()}`
  },
  {
    category: 'preference',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?(?:平时|一般|最近)?(?:最喜欢|很喜欢|超喜欢|喜欢|爱吃|爱喝|偏爱)([^，。！？；\n]{1,22})/g,
    format: (m) => `喜欢${m[1].trim()}`
  },
  {
    category: 'routine',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?(?:平时|一般|通常|每天)(?:都)?([^，。！？；\n]{2,22}?(?:睡|睡觉|起床|下班|上班|跑步|健身|喝咖啡|喝茶))/g,
    format: (m) => `平时${m[1].trim()}`
  },
  {
    category: 'habit',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?习惯([^，。！？；\n]{2,22})/g,
    format: (m) => `习惯${m[1].trim()}`
  },
  {
    category: 'residence',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我)?(?:现在)?(?:住在|搬到|搬家到|搬去了)([^，。！？；\n]{2,18})/g,
    format: (m) => `现居${m[1].trim()}`
  },
  {
    category: 'identity',
    target: 'user',
    regex: /(?:^|[，。！？；\n])(?:我叫|你可以叫我|叫我)([^，。！？；\n]{1,12})(?:就好|就行|吧)?/g,
    format: (m) => `称呼偏好：${m[1].trim()}`
  },
  {
    category: 'upcoming_plan',
    target: 'memory',
    regex: /((?:今晚|今天晚上|明天|后天|这周末|本周末|周末|下周|下个月)(?:要|有|得|要去|打算|准备)[^，。！？；\n]{2,28})/g,
    format: (m) => m[1].trim()
  }
];

/**
 * Zero-API local heuristic extractor for high-frequency Chinese personal facts
 * and forward-looking commitments (1-Tap memory candidates).
 */
export function extractHeuristicCandidates(userText, existingFacts = [], now = Date.now()) {
  const sanitized = sanitizeMemoryText(userText);
  if (!sanitized) return [];

  const existingNorms = new Set();
  if (Array.isArray(existingFacts)) {
    for (const fact of existingFacts) {
      const raw = typeof fact === 'string' ? fact : fact?.text || '';
      const norm = normalizeFactForComparison(raw);
      if (norm) existingNorms.add(norm);
    }
  } else if (typeof existingFacts === 'string') {
    for (const line of existingFacts.split(/\r?\n/)) {
      const norm = normalizeFactForComparison(line);
      if (norm) existingNorms.add(norm);
    }
  }

  const seenInTurn = new Set();
  const candidates = [];

  for (const rule of HEURISTIC_RULES) {
    rule.regex.lastIndex = 0;
    let match;
    while ((match = rule.regex.exec(sanitized)) !== null) {
      const formatted = sanitizeMemoryText(rule.format(match))
        .replace(/[呀啊呢吧啦咯哦嘛]+$/g, '')
        .trim();
      if (!formatted || formatted.length < 3) continue;

      const norm = normalizeFactForComparison(formatted);
      if (!norm || seenInTurn.has(norm)) continue;

      let duplicated = false;
      for (const existingNorm of existingNorms) {
        if (
          existingNorm === norm ||
          (norm.length >= 4 && existingNorm.includes(norm)) ||
          (existingNorm.length >= 4 && norm.includes(existingNorm))
        ) {
          duplicated = true;
          break;
        }
      }
      if (duplicated) continue;

      seenInTurn.add(norm);
      candidates.push({
        target: rule.target,
        text: formatted,
        category: rule.category,
        validUntil: rule.target === 'memory' ? computeValidUntil(formatted, now) : null
      });
    }
  }

  return candidates;
}

// ---------------------------------------------------------------------------
// CJK 2-gram / 3-gram + Latin Tokenizer & Session Search Scoring
// ---------------------------------------------------------------------------

function normalizeSearchText(text) {
  if (typeof text !== 'string') return '';
  return text.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function tokenizeForSearch(text) {
  const normalizedText = normalizeSearchText(text);
  const wordTokens = new Set();
  const bigramTokens = new Set();
  const trigramTokens = new Set();
  const charTokens = new Set();

  if (normalizedText) {
    const latin = normalizedText.match(/[a-z0-9_]+/g);
    if (latin) {
      for (const w of latin) {
        wordTokens.add(w);
      }
    }

    const cjk = normalizedText.match(/[\u4e00-\u9fff]+/g);
    if (cjk) {
      for (const seg of cjk) {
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
  }

  return {
    normalizedText,
    tokens: Array.from(new Set([...wordTokens, ...bigramTokens, ...trigramTokens])),
    wordTokens: Array.from(wordTokens),
    bigramTokens: Array.from(bigramTokens),
    trigramTokens: Array.from(trigramTokens),
    charTokens: Array.from(charTokens)
  };
}

function scoreSessionEntry(entry, queryInfo, newestTs, oldestTs) {
  if (!queryInfo.normalizedText) return 0;
  const tokenSet = new Set(entry.tokens || []);
  const charSet = new Set(entry.charTokens || []);
  let score = 0;

  if (queryInfo.normalizedText.length >= 2 && entry.normalizedText.includes(queryInfo.normalizedText)) {
    score += 14;
  }

  for (const tri of queryInfo.trigramTokens) {
    if (tokenSet.has(tri)) score += 5;
  }
  for (const bi of queryInfo.bigramTokens) {
    if (tokenSet.has(bi)) score += 3;
  }
  for (const word of queryInfo.wordTokens) {
    if (tokenSet.has(word)) {
      score += 4;
    } else if (word.length >= 3 && entry.normalizedText.includes(word)) {
      score += 2;
    }
  }

  const hasMultiChar = queryInfo.bigramTokens.length > 0 || queryInfo.wordTokens.length > 0;
  let charHits = 0;
  for (const ch of queryInfo.charTokens) {
    if (charSet.has(ch)) charHits += 1;
  }
  if (!hasMultiChar && charHits > 0) {
    score += charHits * 2;
  } else if (hasMultiChar && queryInfo.charTokens.length >= 2 && charHits >= 2) {
    score += charHits * 0.5;
  }

  if (score <= 0) return 0;
  const span = Math.max(1, newestTs - oldestTs);
  const recency = Math.max(0, Math.min(1, ((entry.ts || 0) - oldestTs) / span));
  return score + recency * 0.5;
}

function buildSessionIndexRecord({ characterId, turnIndex, role, content, ts, messageId }) {
  const sanitized = sanitizeMemoryText(content);
  const tok = tokenizeForSearch(sanitized);
  return {
    id: `${characterId}::${messageId || createId('sidx')}`,
    characterId,
    turnIndex,
    role,
    text: sanitized,
    normalizedText: tok.normalizedText,
    tokens: tok.tokens,
    charTokens: tok.charTokens,
    ts
  };
}

function preserveForgottenFacts(bundle, existingTombstones) {
  const tombstonesByFact = new Map(
    bundle.tombstones.map((item) => [item.normalizedText, item])
  );
  for (const item of existingTombstones) tombstonesByFact.set(item.normalizedText, item);
  const tombstones = Array.from(tombstonesByFact.values());
  return {
    ...bundle,
    tombstones,
    timeline: {
      ...bundle.timeline,
      episodicSummary: filterTextAgainstTombstones(bundle.timeline.episodicSummary, tombstones)
    },
    docs: {
      ...bundle.docs,
      userMd: truncateWithinLimit(filterTextAgainstTombstones(bundle.docs.userMd, tombstones), USER_MD_CHAR_LIMIT),
      memoryMd: truncateWithinLimit(filterTextAgainstTombstones(bundle.docs.memoryMd, tombstones), MEMORY_MD_CHAR_LIMIT)
    },
    candidates: bundle.candidates.filter((candidate) => !isLineBlockedByTombstone(candidate.text, tombstones))
  };
}

function createEmptyTimeline(characterId) {
  return {
    characterId,
    messages: [],
    episodicSummary: '',
    lastDreamAt: null,
    turnsSinceLastDream: 0,
    updatedAt: 0
  };
}

function createEmptyDocs(characterId) {
  return {
    characterId,
    userMd: '',
    memoryMd: '',
    updatedAt: 0,
    version: 0
  };
}

function normalizeMessageInput(msg, role, fallbackTs) {
  if (typeof msg === 'string') {
    const content = sanitizeMemoryText(msg);
    if (!content) return null;
    return {
      id: createId('msg'),
      role,
      content,
      ts: fallbackTs
    };
  }
  if (isPlainObject(msg) && typeof msg.content === 'string') {
    const content = sanitizeMemoryText(msg.content);
    if (!content) return null;
    return {
      id: typeof msg.id === 'string' && msg.id.trim() ? msg.id.trim() : createId('msg'),
      role: msg.role === 'user' || msg.role === 'assistant' ? msg.role : role,
      content,
      ts: typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : fallbackTs
    };
  }
  return null;
}

// ---------------------------------------------------------------------------
// In-Memory Fallback Engine (Node 22)
// ---------------------------------------------------------------------------

function createInMemoryHermesEngine() {
  const timelines = new Map();
  const profilesMd = new Map();
  const candidates = new Map();
  const tombstones = new Map();
  const dreamLogs = new Map();
  const sessionIndex = new Map();

  function listByCharacter(map, characterId) {
    const out = [];
    for (const rec of map.values()) {
      if (rec.characterId === characterId) {
        out.push(deepClone(rec));
      }
    }
    return out;
  }

  function deleteByCharacter(map, characterId) {
    for (const [key, rec] of Array.from(map.entries())) {
      if (rec.characterId === characterId) {
        map.delete(key);
      }
    }
  }

  return {
    backend: 'memory',
    async open() {},
    async close() {},

    async getTimeline(characterId) {
      return timelines.has(characterId) ? deepClone(timelines.get(characterId)) : null;
    },
    async putTimeline(record) {
      timelines.set(record.characterId, deepClone(record));
      return deepClone(record);
    },
    async deleteTimelineAndIndex(characterId) {
      timelines.delete(characterId);
      deleteByCharacter(sessionIndex, characterId);
    },

    async getMemoryDocs(characterId) {
      return profilesMd.has(characterId) ? deepClone(profilesMd.get(characterId)) : null;
    },
    async putMemoryDocs(record) {
      profilesMd.set(record.characterId, deepClone(record));
      return deepClone(record);
    },

    async putCandidate(record) {
      candidates.set(record.id, deepClone(record));
      return deepClone(record);
    },
    async getCandidate(id) {
      return candidates.has(id) ? deepClone(candidates.get(id)) : null;
    },
    async listCandidates(characterId) {
      return listByCharacter(candidates, characterId);
    },

    async putTombstone(record) {
      tombstones.set(record.id, deepClone(record));
      return deepClone(record);
    },
    async listTombstones(characterId) {
      return listByCharacter(tombstones, characterId);
    },

    async putDreamLog(record) {
      dreamLogs.set(record.id, deepClone(record));
      return deepClone(record);
    },
    async getDreamLog(id) {
      return dreamLogs.has(id) ? deepClone(dreamLogs.get(id)) : null;
    },
    async listDreamLogs(characterId) {
      return listByCharacter(dreamLogs, characterId);
    },

    async putSessionIndexRecords(records) {
      for (const rec of records) {
        sessionIndex.set(rec.id, deepClone(rec));
      }
    },
    async listSessionIndex(characterId) {
      return listByCharacter(sessionIndex, characterId);
    },

    async replaceCharacterBundle(characterId, imported) {
      const bundle = preserveForgottenFacts(imported, listByCharacter(tombstones, characterId));
      timelines.delete(characterId);
      profilesMd.delete(characterId);
      deleteByCharacter(candidates, characterId);
      deleteByCharacter(tombstones, characterId);
      deleteByCharacter(dreamLogs, characterId);
      deleteByCharacter(sessionIndex, characterId);

      if (bundle.timeline) timelines.set(characterId, deepClone(bundle.timeline));
      if (bundle.docs) profilesMd.set(characterId, deepClone(bundle.docs));
      for (const c of bundle.candidates || []) candidates.set(c.id, deepClone(c));
      for (const t of bundle.tombstones || []) tombstones.set(t.id, deepClone(t));
      for (const d of bundle.dreamLogs || []) dreamLogs.set(d.id, deepClone(d));
      for (const s of bundle.sessionIndex || []) sessionIndex.set(s.id, deepClone(s));
      return bundle.tombstones.length;
    },

    async clearAll() {
      timelines.clear();
      profilesMd.clear();
      candidates.clear();
      tombstones.clear();
      dreamLogs.clear();
      sessionIndex.clear();
    }
  };
}

// ---------------------------------------------------------------------------
// IndexedDB 6-Table Engine (Browser)
// ---------------------------------------------------------------------------

function runIdbTransaction(db, storeNames, mode, executor) {
  return new Promise((resolve, reject) => {
    let settled = false;
    let resultValue;
    const tx = db.transaction(storeNames, mode);

    const fail = (err) => {
      if (settled) return;
      settled = true;
      try {
        tx.abort();
      } catch {}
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
      reject(tx.error || new Error('Hermes IndexedDB transaction error'));
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      reject(tx.error || new Error('Hermes IndexedDB transaction aborted'));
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
        fail
      );
    } catch (err) {
      fail(err);
    }
  });
}

function createIndexedDbHermesEngine(dbName) {
  let db = null;

  function requireDb() {
    if (!db) throw new Error('HermesMemoryStore IndexedDB is not open; call init() first');
    return db;
  }

  function getAllByCharacterIndex(store, characterId, cb, fail) {
    const req = store.index('characterId').getAll(characterId);
    req.onerror = () => fail(req.error);
    req.onsuccess = () => cb(req.result || []);
  }

  function deleteAllByCharacterIndex(store, characterId, done, fail) {
    const req = store.index('characterId').getAllKeys(characterId);
    req.onerror = () => fail(req.error);
    req.onsuccess = () => {
      for (const key of req.result || []) {
        store.delete(key);
      }
      done();
    };
  }

  return {
    backend: 'indexeddb',

    open() {
      if (db) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const req = globalThis.indexedDB.open(dbName, DB_VERSION);
        req.onupgradeneeded = () => {
          const database = req.result;
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.TIMELINES)) {
            database.createObjectStore(HERMES_STORE_NAMES.TIMELINES, { keyPath: 'characterId' });
          }
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.PROFILES_MD)) {
            database.createObjectStore(HERMES_STORE_NAMES.PROFILES_MD, { keyPath: 'characterId' });
          }
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.CANDIDATES)) {
            const s = database.createObjectStore(HERMES_STORE_NAMES.CANDIDATES, { keyPath: 'id' });
            s.createIndex('characterId', 'characterId', { unique: false });
          }
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.TOMBSTONES)) {
            const s = database.createObjectStore(HERMES_STORE_NAMES.TOMBSTONES, { keyPath: 'id' });
            s.createIndex('characterId', 'characterId', { unique: false });
          }
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.DREAM_LOGS)) {
            const s = database.createObjectStore(HERMES_STORE_NAMES.DREAM_LOGS, { keyPath: 'id' });
            s.createIndex('characterId', 'characterId', { unique: false });
          }
          if (!database.objectStoreNames.contains(HERMES_STORE_NAMES.SESSION_INDEX)) {
            const s = database.createObjectStore(HERMES_STORE_NAMES.SESSION_INDEX, { keyPath: 'id' });
            s.createIndex('characterId', 'characterId', { unique: false });
          }
        };
        req.onsuccess = () => {
          db = req.result;
          db.onversionchange = () => {
            try {
              db?.close();
            } catch {}
            db = null;
          };
          resolve();
        };
        req.onerror = () => reject(req.error || new Error('Failed to open Hermes IndexedDB'));
      });
    },

    async close() {
      if (db) {
        try {
          db.close();
        } catch {}
        db = null;
      }
    },

    getTimeline(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.TIMELINES], 'readonly', (stores, setResult, fail) => {
        const req = stores[HERMES_STORE_NAMES.TIMELINES].get(characterId);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    putTimeline(record) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.TIMELINES], 'readwrite', (stores, setResult) => {
        stores[HERMES_STORE_NAMES.TIMELINES].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    deleteTimelineAndIndex(characterId) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [HERMES_STORE_NAMES.TIMELINES, HERMES_STORE_NAMES.SESSION_INDEX],
        'readwrite',
        (stores, setResult, fail) => {
          stores[HERMES_STORE_NAMES.TIMELINES].delete(characterId);
          deleteAllByCharacterIndex(
            stores[HERMES_STORE_NAMES.SESSION_INDEX],
            characterId,
            () => setResult(true),
            fail
          );
        }
      );
    },

    getMemoryDocs(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.PROFILES_MD], 'readonly', (stores, setResult, fail) => {
        const req = stores[HERMES_STORE_NAMES.PROFILES_MD].get(characterId);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    putMemoryDocs(record) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.PROFILES_MD], 'readwrite', (stores, setResult) => {
        stores[HERMES_STORE_NAMES.PROFILES_MD].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    putCandidate(record) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.CANDIDATES], 'readwrite', (stores, setResult) => {
        stores[HERMES_STORE_NAMES.CANDIDATES].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    getCandidate(id) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.CANDIDATES], 'readonly', (stores, setResult, fail) => {
        const req = stores[HERMES_STORE_NAMES.CANDIDATES].get(id);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    listCandidates(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.CANDIDATES], 'readonly', (stores, setResult, fail) => {
        getAllByCharacterIndex(stores[HERMES_STORE_NAMES.CANDIDATES], characterId, setResult, fail);
      });
    },

    putTombstone(record) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.TOMBSTONES], 'readwrite', (stores, setResult) => {
        stores[HERMES_STORE_NAMES.TOMBSTONES].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    listTombstones(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.TOMBSTONES], 'readonly', (stores, setResult, fail) => {
        getAllByCharacterIndex(stores[HERMES_STORE_NAMES.TOMBSTONES], characterId, setResult, fail);
      });
    },

    putDreamLog(record) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.DREAM_LOGS], 'readwrite', (stores, setResult) => {
        stores[HERMES_STORE_NAMES.DREAM_LOGS].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    getDreamLog(id) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.DREAM_LOGS], 'readonly', (stores, setResult, fail) => {
        const req = stores[HERMES_STORE_NAMES.DREAM_LOGS].get(id);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    listDreamLogs(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.DREAM_LOGS], 'readonly', (stores, setResult, fail) => {
        getAllByCharacterIndex(stores[HERMES_STORE_NAMES.DREAM_LOGS], characterId, setResult, fail);
      });
    },

    putSessionIndexRecords(records) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.SESSION_INDEX], 'readwrite', (stores, setResult) => {
        for (const rec of records) {
          stores[HERMES_STORE_NAMES.SESSION_INDEX].put(deepClone(rec));
        }
        setResult(true);
      });
    },

    listSessionIndex(characterId) {
      const database = requireDb();
      return runIdbTransaction(database, [HERMES_STORE_NAMES.SESSION_INDEX], 'readonly', (stores, setResult, fail) => {
        getAllByCharacterIndex(stores[HERMES_STORE_NAMES.SESSION_INDEX], characterId, setResult, fail);
      });
    },

    replaceCharacterBundle(characterId, imported) {
      const database = requireDb();
      return runIdbTransaction(database, ALL_STORES, 'readwrite', (stores, setResult, fail) => {
        const tombstoneStore = stores[HERMES_STORE_NAMES.TOMBSTONES];
        getAllByCharacterIndex(tombstoneStore, characterId, (existing) => {
          const bundle = preserveForgottenFacts(imported, existing);
          stores[HERMES_STORE_NAMES.TIMELINES].delete(characterId);
          stores[HERMES_STORE_NAMES.PROFILES_MD].delete(characterId);

          const indexedStores = [
            HERMES_STORE_NAMES.CANDIDATES,
            HERMES_STORE_NAMES.TOMBSTONES,
            HERMES_STORE_NAMES.DREAM_LOGS,
            HERMES_STORE_NAMES.SESSION_INDEX
          ];

          let remaining = indexedStores.length;
          const onCleared = () => {
            remaining -= 1;
            if (remaining > 0) return;
            stores[HERMES_STORE_NAMES.TIMELINES].put(deepClone(bundle.timeline));
            stores[HERMES_STORE_NAMES.PROFILES_MD].put(deepClone(bundle.docs));
            for (const c of bundle.candidates) stores[HERMES_STORE_NAMES.CANDIDATES].put(deepClone(c));
            for (const t of bundle.tombstones) tombstoneStore.put(deepClone(t));
            for (const d of bundle.dreamLogs) stores[HERMES_STORE_NAMES.DREAM_LOGS].put(deepClone(d));
            for (const s of bundle.sessionIndex) stores[HERMES_STORE_NAMES.SESSION_INDEX].put(deepClone(s));
            setResult(bundle.tombstones.length);
          };

          for (const storeName of indexedStores) {
            deleteAllByCharacterIndex(stores[storeName], characterId, onCleared, fail);
          }
        }, fail);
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
// Public Hermes Memory Store Facade
// ---------------------------------------------------------------------------

export function createHermesMemoryStore({ dbName = 'xiaotao_v4_hermes_memory_db' } = {}) {
  const engine =
    typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB
      ? createIndexedDbHermesEngine(dbName)
      : createInMemoryHermesEngine();

  let initialized = false;
  let initPromise = null;

  async function init() {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        await engine.open();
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

  // ---- Tier 1 & 2: Continuous Per-Character Timeline + Rolling Summary ----

  async function getTimeline(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const existing = await engine.getTimeline(cid);
    return existing || createEmptyTimeline(cid);
  }

  async function appendTurn(characterId, payload = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const current = (await engine.getTimeline(cid)) || createEmptyTimeline(cid);
    const isSingleMsg =
      payload &&
      typeof payload === 'object' &&
      (payload.role === 'user' || payload.role === 'assistant') &&
      payload.userMsg === undefined &&
      payload.assistantMsg === undefined;
    const userMsg = isSingleMsg ? (payload.role === 'user' ? payload : null) : (payload?.userMsg ?? null);
    const assistantMsg = isSingleMsg ? (payload.role === 'assistant' ? payload : null) : (payload?.assistantMsg ?? null);
    const baseTs = typeof payload?.ts === 'number' && Number.isFinite(payload.ts) ? payload.ts : Date.now();
    const turnIndex = Math.floor(current.messages.length / 2) + 1;

    const uMsg = normalizeMessageInput(userMsg, 'user', baseTs);
    const aMsg = normalizeMessageInput(assistantMsg, 'assistant', baseTs + 1);
    const newIndexRecords = [];

    if (uMsg) {
      current.messages.push(uMsg);
      newIndexRecords.push(
        buildSessionIndexRecord({
          characterId: cid,
          turnIndex,
          role: 'user',
          content: uMsg.content,
          ts: uMsg.ts,
          messageId: uMsg.id
        })
      );
    }

    if (aMsg) {
      current.messages.push(aMsg);
      newIndexRecords.push(
        buildSessionIndexRecord({
          characterId: cid,
          turnIndex,
          role: 'assistant',
          content: aMsg.content,
          ts: aMsg.ts,
          messageId: aMsg.id
        })
      );
    }

    if (uMsg || aMsg) {
      current.turnsSinceLastDream = (current.turnsSinceLastDream || 0) + 1;
      current.updatedAt = Math.max(baseTs, uMsg?.ts || 0, aMsg?.ts || 0);
      await engine.putTimeline(current);
      if (newIndexRecords.length > 0) {
        await engine.putSessionIndexRecords(newIndexRecords);
      }
    }

    return deepClone(current);
  }

  async function updateTimelineSummary(characterId, { episodicSummary, lastDreamAt, turnsSinceLastDream } = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const current = (await engine.getTimeline(cid)) || createEmptyTimeline(cid);
    if (typeof episodicSummary === 'string') {
      current.episodicSummary = sanitizeMemoryText(episodicSummary);
    }
    if (lastDreamAt !== undefined) {
      current.lastDreamAt = lastDreamAt;
    }
    if (typeof turnsSinceLastDream === 'number' && Number.isFinite(turnsSinceLastDream)) {
      current.turnsSinceLastDream = Math.max(0, Math.floor(turnsSinceLastDream));
    }
    current.updatedAt = Math.max(current.updatedAt || 0, Date.now());
    return engine.putTimeline(current);
  }

  async function clearTimeline(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    await engine.deleteTimelineAndIndex(cid);
    return createEmptyTimeline(cid);
  }

  // ---- Tier 3: Compact Resident Markdown (USER.md <= 1375, MEMORY.md <= 2200) ----

  async function getMemoryDocs(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const existing = await engine.getMemoryDocs(cid);
    return existing || createEmptyDocs(cid);
  }

  async function saveMemoryDocs(characterId, { userMd, memoryMd, skipTombstoneFilter = false } = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const existing = (await engine.getMemoryDocs(cid)) || createEmptyDocs(cid);
    const tombstones = skipTombstoneFilter ? [] : await engine.listTombstones(cid);

    let nextUserMd = userMd !== undefined ? sanitizeMemoryText(String(userMd ?? '')) : existing.userMd;
    let nextMemoryMd = memoryMd !== undefined ? sanitizeMemoryText(String(memoryMd ?? '')) : existing.memoryMd;

    if (!skipTombstoneFilter && tombstones.length > 0) {
      nextUserMd = filterTextAgainstTombstones(nextUserMd, tombstones);
      nextMemoryMd = filterTextAgainstTombstones(nextMemoryMd, tombstones);
    }

    nextUserMd = truncateWithinLimit(nextUserMd, USER_MD_CHAR_LIMIT);
    nextMemoryMd = truncateWithinLimit(nextMemoryMd, MEMORY_MD_CHAR_LIMIT);

    const record = {
      characterId: cid,
      userMd: nextUserMd,
      memoryMd: nextMemoryMd,
      updatedAt: Date.now(),
      version: (existing.version || 0) + 1
    };
    return engine.putMemoryDocs(record);
  }

  // ---- 1-Tap Memory Candidates ----

  async function addCandidate(characterId, candidate = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const text = sanitizeMemoryText(candidate?.text || '');
    if (!text) {
      throw new Error('候选记忆内容不能为空');
    }

    const tombstones = await engine.listTombstones(cid);
    if (isLineBlockedByTombstone(text, tombstones)) {
      return { ok: false, blockedByTombstone: true, candidate: null };
    }

    const norm = normalizeFactForComparison(text);
    const existingList = await engine.listCandidates(cid);
    const dup = existingList.find(
      (c) => c.status === 'pending' && normalizeFactForComparison(c.text) === norm
    );
    if (dup) {
      return { ok: true, deduped: true, candidate: dup };
    }

    const now = Date.now();
    const record = {
      id: typeof candidate.id === 'string' && candidate.id.trim() ? candidate.id.trim() : createId('cand'),
      characterId: cid,
      target: candidate.target === 'memory' ? 'memory' : 'user',
      text,
      category: typeof candidate.category === 'string' && candidate.category.trim() ? candidate.category.trim() : 'general',
      validUntil:
        typeof candidate.validUntil === 'number' && Number.isFinite(candidate.validUntil)
          ? candidate.validUntil
          : null,
      status: 'pending',
      createdAt: now,
      updatedAt: now
    };

    const saved = await engine.putCandidate(record);
    return { ok: true, deduped: false, candidate: saved };
  }

  async function listPendingCandidates(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const all = await engine.listCandidates(cid);
    return all
      .filter((c) => c.status === 'pending')
      .sort((a, b) => (a.createdAt || 0) - (b.createdAt || 0));
  }

  async function confirmCandidate(characterId, candidateId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const target = await engine.getCandidate(candidateId);
    if (!target || target.characterId !== cid) {
      throw new Error(`找不到属于角色 "${cid}" 的候选记忆 "${candidateId}"`);
    }

    const tombstones = await engine.listTombstones(cid);
    if (isLineBlockedByTombstone(target.text, tombstones)) {
      target.status = 'ignored';
      target.updatedAt = Date.now();
      await engine.putCandidate(target);
      return { ok: false, blockedByTombstone: true, candidate: target, docs: await getMemoryDocs(cid) };
    }

    target.status = 'confirmed';
    target.updatedAt = Date.now();
    await engine.putCandidate(target);

    const docs = await getMemoryDocs(cid);
    const bulletLine = `- ${target.text}`;
    const normNew = normalizeFactForComparison(target.text);

    if (target.target === 'memory') {
      const existingLines = docs.memoryMd ? docs.memoryMd.split(/\r?\n/).filter(Boolean) : [];
      const alreadyPresent = existingLines.some((l) => normalizeFactForComparison(l) === normNew);
      const nextMemoryMd = alreadyPresent
        ? docs.memoryMd
        : existingLines.concat(bulletLine).join('\n');
      const savedDocs = await saveMemoryDocs(cid, {
        userMd: docs.userMd,
        memoryMd: nextMemoryMd
      });
      return { ok: true, candidate: target, docs: savedDocs };
    }

    const existingLines = docs.userMd ? docs.userMd.split(/\r?\n/).filter(Boolean) : [];
    const alreadyPresent = existingLines.some((l) => normalizeFactForComparison(l) === normNew);
    const nextUserMd = alreadyPresent
      ? docs.userMd
      : existingLines.concat(bulletLine).join('\n');
    const savedDocs = await saveMemoryDocs(cid, {
      userMd: nextUserMd,
      memoryMd: docs.memoryMd
    });
    return { ok: true, candidate: target, docs: savedDocs };
  }

  async function ignoreCandidate(characterId, candidateId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const target = await engine.getCandidate(candidateId);
    if (!target || target.characterId !== cid) {
      throw new Error(`找不到属于角色 "${cid}" 的候选记忆 "${candidateId}"`);
    }
    target.status = 'ignored';
    target.updatedAt = Date.now();
    const saved = await engine.putCandidate(target);
    return { ok: true, candidate: saved };
  }

  // ---- Permanent Tombstones (Anti-Resurrection Red Line) ----

  async function addTombstone(characterId, factText) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const rawText = sanitizeMemoryText(factText);
    const normalizedText = normalizeFactForComparison(rawText);
    if (!normalizedText) {
      throw new Error('写入记忆墓碑失败：factText 不能为空');
    }

    const existingList = await engine.listTombstones(cid);
    let tombstone = existingList.find((t) => t.normalizedText === normalizedText) || null;
    if (!tombstone) {
      tombstone = {
        id: createId('tomb'),
        characterId: cid,
        normalizedText,
        rawText,
        deletedAt: Date.now()
      };
      await engine.putTombstone(tombstone);
    }

    // Immediately scrub matching lines from USER.md and MEMORY.md
    const docs = await getMemoryDocs(cid);
    const updatedDocs = await saveMemoryDocs(cid, {
      userMd: docs.userMd,
      memoryMd: docs.memoryMd
    });

    // Also suppress any matching pending candidates so they cannot resurrect the fact
    const pending = await listPendingCandidates(cid);
    for (const cand of pending) {
      if (isLineBlockedByTombstone(cand.text, [tombstone])) {
        cand.status = 'ignored';
        cand.updatedAt = Date.now();
        await engine.putCandidate(cand);
      }
    }

    return { tombstone, docs: updatedDocs };
  }

  async function listTombstones(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const list = await engine.listTombstones(cid);
    return list.sort((a, b) => (b.deletedAt || 0) - (a.deletedAt || 0));
  }

  async function filterTombstonedLines(characterId, text) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const tombstones = await engine.listTombstones(cid);
    return filterTextAgainstTombstones(text, tombstones);
  }

  // ---- Tier 4: Hermes session_search Across Long History ----

  async function searchSessions(characterId, query, { limit = 5 } = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const q = typeof query === 'string' ? query.trim() : '';
    const maxResults = Math.max(1, Math.min(50, Math.floor(limit || 5)));
    if (!q) return [];

    const entries = await engine.listSessionIndex(cid);
    if (entries.length === 0) return [];

    const queryInfo = tokenizeForSearch(q);
    let newestTs = 0;
    let oldestTs = Infinity;
    for (const entry of entries) {
      const ts = entry.ts || 0;
      if (ts > newestTs) newestTs = ts;
      if (ts < oldestTs) oldestTs = ts;
    }
    if (!Number.isFinite(oldestTs)) oldestTs = 0;

    const scored = [];
    for (const entry of entries) {
      const score = scoreSessionEntry(entry, queryInfo, newestTs, oldestTs);
      if (score > 0) {
        scored.push({
          id: entry.id,
          characterId: entry.characterId,
          turnIndex: entry.turnIndex,
          role: entry.role,
          text: entry.text,
          ts: entry.ts,
          score
        });
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return (b.ts || 0) - (a.ts || 0);
    });

    return scored.slice(0, maxResults);
  }

  // ---- Dreaming Logs & Atomic One-Click Undo ----

  async function recordDreamLog(characterId, log = {}) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const record = {
      id: typeof log.id === 'string' && log.id.trim() ? log.id.trim() : createId('dream'),
      characterId: cid,
      createdAt: typeof log.createdAt === 'number' && Number.isFinite(log.createdAt) ? log.createdAt : Date.now(),
      dreamNote: sanitizeMemoryText(log.dreamNote || ''),
      prevUserMd: sanitizeMemoryText(log.prevUserMd || ''),
      prevMemoryMd: sanitizeMemoryText(log.prevMemoryMd || ''),
      nextUserMd: sanitizeMemoryText(log.nextUserMd || ''),
      nextMemoryMd: sanitizeMemoryText(log.nextMemoryMd || ''),
      prevEpisodicSummary: sanitizeMemoryText(log.prevEpisodicSummary || ''),
      nextEpisodicSummary: sanitizeMemoryText(log.nextEpisodicSummary || ''),
      added: Array.isArray(log.added) ? log.added.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
      updated: Array.isArray(log.updated) ? log.updated.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
      pruned: Array.isArray(log.pruned) ? log.pruned.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
      usedLlm: Boolean(log.usedLlm),
      fallbackReason: typeof log.fallbackReason === 'string' && log.fallbackReason.trim() ? sanitizeMemoryText(log.fallbackReason.trim()) : null,
      undone: Boolean(log.undone),
      undoneAt: log.undoneAt ?? null
    };
    return engine.putDreamLog(record);
  }

  async function listDreamLogs(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const list = await engine.listDreamLogs(cid);
    return list.sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async function undoDreamLog(characterId, dreamId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const log = await engine.getDreamLog(dreamId);
    if (!log || log.characterId !== cid) {
      throw new Error(`找不到属于角色 "${cid}" 的梦境记录 "${dreamId}"`);
    }
    if (log.undone) {
      return {
        ok: true,
        alreadyUndone: true,
        dreamLog: log,
        docs: await getMemoryDocs(cid)
      };
    }

    // Restore USER.md & MEMORY.md to exact pre-dream snapshots (still enforcing limits & zero-key)
    const restoredDocs = await saveMemoryDocs(cid, {
      userMd: log.prevUserMd,
      memoryMd: log.prevMemoryMd
    });

    if (typeof log.prevEpisodicSummary === 'string') {
      await updateTimelineSummary(cid, {
        episodicSummary: await filterTombstonedLines(cid, log.prevEpisodicSummary)
      });
    }

    log.undone = true;
    log.undoneAt = Date.now();
    const savedLog = await engine.putDreamLog(log);

    return {
      ok: true,
      alreadyUndone: false,
      dreamLog: savedLog,
      docs: restoredDocs
    };
  }

  // ---- Per-Character Migration Bundle Export / Import (Zero Key Leak) ----

  async function exportCharacterBundle(characterId) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const [timeline, docs, candidates, tombstones, dreamLogs] = await Promise.all([
      getTimeline(cid),
      getMemoryDocs(cid),
      engine.listCandidates(cid),
      engine.listTombstones(cid),
      engine.listDreamLogs(cid)
    ]);

    return stripSensitiveBundle({
      schemaVersion: 'hermes-bundle-v1',
      characterId: cid,
      exportedAt: Date.now(),
      timeline,
      docs,
      candidates,
      tombstones,
      dreamLogs
    });
  }

  async function importCharacterBundle(characterId, rawBundle) {
    await ensureInit();
    const cid = requireCharacterId(characterId);
    const parsed = typeof rawBundle === 'string' ? JSON.parse(rawBundle) : rawBundle;
    if (!isPlainObject(parsed)) {
      throw new Error('导入记忆包失败：bundle 必须是合法对象或 JSON 字符串');
    }

    const clean = stripSensitiveBundle(parsed);
    const now = Date.now();

    const importedMessages = Array.isArray(clean.timeline?.messages)
      ? clean.timeline.messages
          .filter((m) => isPlainObject(m) && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
          .map((m, idx) => ({
            id: typeof m.id === 'string' && m.id.trim() ? m.id.trim() : createId('msg'),
            role: m.role,
            content: sanitizeMemoryText(m.content),
            ts: typeof m.ts === 'number' && Number.isFinite(m.ts) ? m.ts : now + idx
          }))
      : [];

    const timeline = {
      characterId: cid,
      messages: importedMessages,
      episodicSummary: sanitizeMemoryText(clean.timeline?.episodicSummary || ''),
      lastDreamAt: clean.timeline?.lastDreamAt ?? null,
      turnsSinceLastDream:
        typeof clean.timeline?.turnsSinceLastDream === 'number' ? clean.timeline.turnsSinceLastDream : 0,
      updatedAt: typeof clean.timeline?.updatedAt === 'number' ? clean.timeline.updatedAt : now
    };

    const tombstones = Array.isArray(clean.tombstones)
      ? clean.tombstones
          .filter((t) => isPlainObject(t) && (t.rawText || t.normalizedText))
          .map((t) => ({
            id: createId('tomb'),
            characterId: cid,
            rawText: sanitizeMemoryText(t.rawText || t.normalizedText || ''),
            normalizedText: normalizeFactForComparison(t.rawText || t.normalizedText || ''),
            deletedAt: typeof t.deletedAt === 'number' ? t.deletedAt : now
          }))
          .filter((t) => t.normalizedText)
      : [];

    const docs = {
      characterId: cid,
      userMd: sanitizeMemoryText(clean.docs?.userMd || ''),
      memoryMd: sanitizeMemoryText(clean.docs?.memoryMd || ''),
      updatedAt: now,
      version: typeof clean.docs?.version === 'number' ? clean.docs.version : 1
    };

    const candidates = Array.isArray(clean.candidates)
      ? clean.candidates
          .filter((c) => isPlainObject(c) && typeof c.text === 'string' && c.text.trim())
          .map((c) => ({
            id: createId('cand'),
            characterId: cid,
            target: c.target === 'memory' ? 'memory' : 'user',
            text: sanitizeMemoryText(c.text),
            category: typeof c.category === 'string' ? c.category : 'general',
            validUntil: typeof c.validUntil === 'number' ? c.validUntil : null,
            status: ['pending', 'confirmed', 'ignored'].includes(c.status) ? c.status : 'pending',
            createdAt: typeof c.createdAt === 'number' ? c.createdAt : now,
            updatedAt: typeof c.updatedAt === 'number' ? c.updatedAt : now
          }))
      : [];

    const dreamLogs = Array.isArray(clean.dreamLogs)
      ? clean.dreamLogs
          .filter((d) => isPlainObject(d))
          .map((d) => ({
            id: createId('dream'),
            characterId: cid,
            createdAt: typeof d.createdAt === 'number' ? d.createdAt : now,
            dreamNote: sanitizeMemoryText(d.dreamNote || ''),
            prevUserMd: sanitizeMemoryText(d.prevUserMd || ''),
            prevMemoryMd: sanitizeMemoryText(d.prevMemoryMd || ''),
            nextUserMd: sanitizeMemoryText(d.nextUserMd || ''),
            nextMemoryMd: sanitizeMemoryText(d.nextMemoryMd || ''),
            prevEpisodicSummary: sanitizeMemoryText(d.prevEpisodicSummary || ''),
            nextEpisodicSummary: sanitizeMemoryText(d.nextEpisodicSummary || ''),
            added: Array.isArray(d.added) ? d.added.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
            updated: Array.isArray(d.updated) ? d.updated.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
            pruned: Array.isArray(d.pruned) ? d.pruned.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [],
            undone: Boolean(d.undone),
            undoneAt: d.undoneAt ?? null
          }))
      : [];

    const sessionIndex = importedMessages.map((msg, idx) =>
      buildSessionIndexRecord({
        characterId: cid,
        turnIndex: Math.floor(idx / 2) + 1,
        role: msg.role,
        content: msg.content,
        ts: msg.ts,
        messageId: msg.id
      })
    );

    const tombstoneCount = await engine.replaceCharacterBundle(cid, {
      timeline,
      docs,
      candidates,
      tombstones,
      dreamLogs,
      sessionIndex
    });

    return {
      ok: true,
      characterId: cid,
      messageCount: importedMessages.length,
      tombstoneCount,
      dreamLogCount: dreamLogs.length
    };
  }

  async function clearAll() {
    await ensureInit();
    await engine.clearAll();
  }

  async function close() {
    await engine.close();
    initialized = false;
  }

  return {
    backend: engine.backend,
    init,
    close,
    getTimeline,
    appendTurn,
    updateTimelineSummary,
    clearTimeline,
    getMemoryDocs,
    saveMemoryDocs,
    addCandidate,
    listPendingCandidates,
    confirmCandidate,
    ignoreCandidate,
    addTombstone,
    listTombstones,
    filterTombstonedLines,
    searchSessions,
    recordDreamLog,
    listDreamLogs,
    undoDreamLog,
    exportCharacterBundle,
    importCharacterBundle,
    clearAll
  };
}
