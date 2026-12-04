// Anthropic AutoDream / Dreaming Sleep Memory Consolidation Engine.
// Pure native ES Module compatible with modern browsers and Node 22.
// Principles:
//   1. Tell the model WHAT memory is for and its exact character budgets (USER.md <= 1375, MEMORY.md <= 2200).
//   2. Four-phase consolidation: Replay -> Prune & Resolve -> Consolidate -> Dream Reflection.
//   3. Strict post-validation: zero credential leakage, zero Tombstone resurrection, undoable diff log.

import {
  USER_MD_CHAR_LIMIT,
  MEMORY_MD_CHAR_LIMIT,
  MAX_RECENT_TURNS,
  sanitizeMemoryText,
  truncateWithinLimit,
  normalizeFactForComparison,
  filterTextAgainstTombstones,
  extractHeuristicCandidates
} from './hermesMemory.js';
import {
  isLocalEndpoint,
  normalizeChatCompletionsUrl
} from '../adapters/modelAdapter.js';

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const MAX_EPISODIC_SUMMARY_CHARS = 600;
const DREAM_SECRET_BEARER_RE = /Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi;
const DREAM_SECRET_SK_RE = /sk-[A-Za-z0-9_-]{6,}/gi;

function redactDreamErrorText(text) {
  if (typeof text !== 'string' || !text) return '';
  return sanitizeMemoryText(
    text.replace(DREAM_SECRET_BEARER_RE, '[REDACTED]').replace(DREAM_SECRET_SK_RE, '[REDACTED]')
  );
}

// ---------------------------------------------------------------------------
// Trigger Policy
// ---------------------------------------------------------------------------

/**
 * Determine whether cross-session idle Dreaming consolidation should trigger.
 */
export function shouldTriggerDream(
  timeline,
  { minIdleHours = 6, minPendingTurns = 6, now = Date.now() } = {}
) {
  if (!timeline || typeof timeline !== 'object') return false;
  const messages = Array.isArray(timeline.messages) ? timeline.messages : [];
  if (messages.length === 0) return false;

  const pendingTurns =
    typeof timeline.turnsSinceLastDream === 'number' && Number.isFinite(timeline.turnsSinceLastDream)
      ? timeline.turnsSinceLastDream
      : Math.floor(messages.length / 2);

  if (pendingTurns < minPendingTurns) return false;

  const lastMessageTs = messages[messages.length - 1]?.ts || 0;
  const lastActivityAt = Math.max(timeline.updatedAt || 0, lastMessageTs || 0);
  if (!lastActivityAt) return false;

  const idleMs = now - lastActivityAt;
  return idleMs >= minIdleHours * HOUR_MS;
}

// ---------------------------------------------------------------------------
// Prompt Builder (Anthropic 2026-11 Memory Principles)
// ---------------------------------------------------------------------------

function formatTurnsForReplay(recentTurns) {
  if (!Array.isArray(recentTurns) || recentTurns.length === 0) {
    return '（本轮睡眠周期内暂无新增对话）';
  }
  return recentTurns
    .map((msg, idx) => {
      const roleLabel = msg.role === 'user' ? '用户' : '角色';
      const tsStr = msg.ts ? new Date(msg.ts).toISOString().slice(0, 16).replace('T', ' ') : '';
      return `[${idx + 1}${tsStr ? ` | ${tsStr}` : ''}] ${roleLabel}：${sanitizeMemoryText(msg.content || '')}`;
    })
    .join('\n');
}

/**
 * Build a concise, goal-oriented Dreaming consolidation prompt without rigid boilerplate.
 */
export function buildDreamConsolidationPrompt({
  character,
  prevUserMd = '',
  prevMemoryMd = '',
  recentTurns = [],
  tombstones = [],
  pluginHints = []
} = {}) {
  const charName = character?.name || '伴侣角色';
  const forbiddenLines = Array.isArray(tombstones)
    ? tombstones
        .map((t) => (typeof t === 'string' ? t : t?.rawText || t?.normalizedText || ''))
        .filter(Boolean)
    : [];

  const system = [
    `你正在为具身伴侣角色「${charName}」执行睡眠期长期记忆巩固（Dreaming）。`,
    '',
    '【记忆的用途与硬性预算】',
    `1. USER.md（严格 <= ${USER_MD_CHAR_LIMIT} 字）：常驻用户稳定画像。只保留长期有价值的偏好、忌口、作息、称呼、关系边界与生活背景；当新事实与旧事实冲突时，用最新事实直接替换旧条目。`,
    `2. MEMORY.md（严格 <= ${MEMORY_MD_CHAR_LIMIT} 字）：常驻关系与近期牵挂。记录共同经历、重要约定、近期仍在有效期的计划与情感节点；果断删除已经过期或无意义的闲聊废话。`,
    '3. episodicSummary（<= 400 字）：用 2～4 句自然语言滚动概括近期共同经历的主线，便于跨天续聊。',
    `4. dreamNote：以「${charName}」的口吻写 1 句自然温柔的睡醒/早安短句（30～80 字），不提及“记忆库”“整理”“系统”等戏外词。`,
    '',
    '【绝对红线】',
    '- 以下墓碑清单中的内容已被用户亲手删除，严禁以任何改写形式重新写入 USER.md 或 MEMORY.md。',
    '- 严禁保留任何 API Key（如 sk-...）、Token、密码或私密凭据。',
    '',
    '【输出格式】',
    '只输出一个合法 JSON 对象，字段如下：',
    '{"userMd":"...","memoryMd":"...","episodicSummary":"...","dreamNote":"...","added":["..."],"updated":["..."],"pruned":["..."]}'
  ].join('\n');

  const userParts = [
    '=== 当前 USER.md ===',
    sanitizeMemoryText(prevUserMd) || '（空）',
    '',
    '=== 当前 MEMORY.md ===',
    sanitizeMemoryText(prevMemoryMd) || '（空）',
    '',
    '=== 用户已删除的永久墓碑（绝对禁止复活） ===',
    forbiddenLines.length > 0 ? forbiddenLines.map((l) => `- ${l}`).join('\n') : '（无）',
    '',
    '=== 上次巩固以来的新增对话（Replay） ===',
    formatTurnsForReplay(recentTurns)
  ];

  if (Array.isArray(pluginHints) && pluginHints.length > 0) {
    userParts.push(
      '',
      '=== 插件补充线索 ===',
      pluginHints.map((h) => `- ${typeof h === 'string' ? h : h.text || ''}`).filter((s) => s !== '- ').join('\n')
    );
  }

  const user = userParts.join('\n');

  return {
    system,
    user,
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user }
    ]
  };
}

// ---------------------------------------------------------------------------
// Deterministic Offline Heuristic Consolidator (Zero-API Fallback)
// ---------------------------------------------------------------------------

function splitMarkdownLines(md) {
  if (typeof md !== 'string' || !md.trim()) return [];
  return md
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

function stripBulletPrefix(line) {
  return String(line || '').replace(/^\s*[-*•]\s*/, '').trim();
}

const CONFLICT_DOMAINS = [
  {
    name: 'residence',
    match: /(?:住在|现居|搬到|搬家到|搬去了|居住在|定居)/
  },
  {
    name: 'sleep_schedule',
    match: /(?:点睡|睡觉|熬夜|早睡|起床|作息)/
  },
  {
    name: 'coffee_drink',
    match: /(?:美式|拿铁|燕麦|咖啡|奶茶|绿茶|红茶|乌龙茶|喝茶|喝咖啡)/
  },
  {
    name: 'address_pref',
    match: /(?:称呼偏好|叫我)/
  }
];

function detectConflictDomain(text) {
  const clean = stripBulletPrefix(text);
  for (const domain of CONFLICT_DOMAINS) {
    if (domain.match.test(clean)) return domain.name;
  }
  return null;
}

const UPDATE_CONFLICT_PATTERNS = [
  {
    category: 'residence_update',
    target: 'user',
    regex: /(?:我)?(?:最近|现在|已经)?(?:搬家到|搬到|搬去了|定居在)([^，。！？；\n]{2,18})/g,
    format: (m) => `现居${m[1].trim()}`
  },
  {
    category: 'drink_update',
    target: 'user',
    regex: /(?:我)?(?:最近|现在)?(?:改喝|换成喝|只喝)([^，。！？；\n]{2,18})/g,
    format: (m) => `现在喜欢喝${m[1].trim()}`
  },
  {
    category: 'food_update',
    target: 'user',
    regex: /(?:我)?(?:最近|现在)?(?:改吃|换成吃|不再吃)([^，。！？；\n]{2,18})/g,
    format: (m) => `饮食变化：${m[0].replace(/^我/, '').trim()}`
  },
  {
    category: 'negation_update',
    target: 'user',
    regex: /(?:我)?(?:现在|最近)?(?:不喝|不再喝|不爱喝|不喜欢喝)([^，。！？；\n]{1,12})了/g,
    format: (m) => `不再喝${m[1].trim()}`
  }
];

function extractDreamFactsFromTurns(recentTurns, now) {
  const extracted = [];
  const seen = new Set();

  for (const msg of recentTurns) {
    if (msg.role !== 'user' || typeof msg.content !== 'string') continue;
    const msgTs = typeof msg.ts === 'number' && Number.isFinite(msg.ts) ? msg.ts : now;

    // 1. Standard heuristic candidates
    const baseCandidates = extractHeuristicCandidates(msg.content, [], msgTs);
    for (const c of baseCandidates) {
      // Skip already-expired forward-looking commitments from old turns
      if (c.validUntil && c.validUntil < now) continue;
      const norm = normalizeFactForComparison(c.text);
      if (!norm || seen.has(norm)) continue;
      seen.add(norm);
      extracted.push({ ...c, ts: msgTs });
    }

    // 2. Explicit update / change-of-mind facts
    const sanitized = sanitizeMemoryText(msg.content);
    for (const rule of UPDATE_CONFLICT_PATTERNS) {
      rule.regex.lastIndex = 0;
      let m;
      while ((m = rule.regex.exec(sanitized)) !== null) {
        const text = sanitizeMemoryText(rule.format(m)).replace(/[呀啊呢吧啦咯哦嘛]+$/g, '').trim();
        const norm = normalizeFactForComparison(text);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        extracted.push({
          target: rule.target,
          text,
          category: rule.category,
          validUntil: null,
          ts: msgTs
        });
      }
    }
  }

  return extracted;
}

function isLineExpired(line, now) {
  const clean = stripBulletPrefix(line);
  if (/\[已过期\]|\[expired\]/i.test(clean)) return true;
  const dateMatch = /\[(?:截止|validUntil)[:：]\s*(\d{4}-\d{2}-\d{2})\]/i.exec(clean);
  if (dateMatch) {
    const parsed = Date.parse(`${dateMatch[1]}T23:59:59Z`);
    if (Number.isFinite(parsed) && parsed < now) return true;
  }
  return false;
}

function mergeSectionLines(prevMd, newFacts, { now, tombstones }) {
  const existingLines = splitMarkdownLines(prevMd);
  const keptLines = [];
  const added = [];
  const updated = [];
  const pruned = [];

  let headerLine = null;
  for (const line of existingLines) {
    if (!headerLine && /^#\s+/.test(line)) {
      headerLine = line;
      continue;
    }
    if (isLineExpired(line, now)) {
      pruned.push(stripBulletPrefix(line));
      continue;
    }
    const filtered = filterTextAgainstTombstones(line, tombstones);
    if (!filtered) {
      pruned.push(stripBulletPrefix(line));
      continue;
    }
    keptLines.push(line);
  }

  // Apply new facts with conflict resolution
  for (const fact of newFacts) {
    const candidateLine = `- ${fact.text}`;
    if (!filterTextAgainstTombstones(candidateLine, tombstones)) {
      continue;
    }
    const normNew = normalizeFactForComparison(fact.text);
    const domain = detectConflictDomain(fact.text);

    // Check exact duplicate
    const exactIdx = keptLines.findIndex((l) => normalizeFactForComparison(l) === normNew);
    if (exactIdx !== -1) continue;

    // Check negation conflict (e.g., "不再喝美式" supersedes "喜欢美式" or "喜欢喝美式")
    const negationMatch = /^不再喝(.+)$/.exec(fact.text);
    if (negationMatch) {
      const targetItem = negationMatch[1].trim();
      for (let i = keptLines.length - 1; i >= 0; i -= 1) {
        const plain = stripBulletPrefix(keptLines[i]);
        if (plain.includes(targetItem) && /喜欢|爱喝|偏爱/.test(plain)) {
          pruned.push(plain);
          keptLines.splice(i, 1);
        }
      }
      keptLines.push(candidateLine);
      updated.push(fact.text);
      continue;
    }

    // Check domain conflict (e.g., city/residence or drink preference updated)
    if (domain) {
      const conflictIdx = keptLines.findIndex((l) => detectConflictDomain(l) === domain);
      if (conflictIdx !== -1) {
        const oldPlain = stripBulletPrefix(keptLines[conflictIdx]);
        pruned.push(oldPlain);
        keptLines[conflictIdx] = candidateLine;
        updated.push(`${oldPlain} -> ${fact.text}`);
        continue;
      }
    }

    keptLines.push(candidateLine);
    added.push(fact.text);
  }

  const finalLines = headerLine ? [headerLine, ...keptLines] : keptLines;
  return {
    markdown: finalLines.join('\n').trim(),
    added,
    updated,
    pruned
  };
}

function buildHeuristicEpisodicSummary(prevSummary, recentTurns, added, updated) {
  const userUtterances = recentTurns
    .filter((m) => m.role === 'user' && typeof m.content === 'string' && m.content.trim())
    .map((m) => sanitizeMemoryText(m.content).slice(0, 42));

  const highlights = [...updated, ...added].slice(0, 3);
  const parts = [];
  if (prevSummary && prevSummary.trim()) {
    parts.push(prevSummary.trim().slice(0, 260));
  }
  if (highlights.length > 0) {
    parts.push(`近期新记住：${highlights.join('；')}。`);
  } else if (userUtterances.length > 0) {
    const sample = userUtterances.slice(-2).join(' / ');
    parts.push(`最近聊到：${sample}。`);
  }

  const combined = parts.join(' ').trim();
  return truncateWithinLimit(combined, MAX_EPISODIC_SUMMARY_CHARS);
}

function buildHeuristicDreamNote(character, recentTurns, added, updated) {
  const name = character?.name || '我';
  const focus = updated[0] || added[0] || '';
  if (focus) {
    const cleanFocus = focus.includes('->') ? focus.split('->').pop().trim() : focus;
    return `刚醒过来，脑子里还记着你提过的「${cleanFocus.slice(0, 24)}」。新的一天慢慢来，${name}一直在这儿。`;
  }
  if (recentTurns.length > 0) {
    return `睡了一小觉，把昨天和你聊的那些琐碎小事都安稳收进心里了。今天醒来状态还好吗？`;
  }
  return `屋里光线刚亮起来，${name}已经精神满满地等你来打招呼啦。`;
}

function runDeterministicHeuristicDream({
  character,
  prevUserMd,
  prevMemoryMd,
  prevEpisodicSummary,
  recentTurns,
  tombstones,
  pluginHints = [],
  now
}) {
  const facts = extractDreamFactsFromTurns(recentTurns, now);
  const userFacts = facts.filter((f) => f.target === 'user');
  const memoryFacts = facts.filter((f) => f.target === 'memory');

  if (Array.isArray(pluginHints) && pluginHints.length > 0) {
    const seenNorms = new Set(memoryFacts.map((f) => normalizeFactForComparison(f.text)));
    for (const item of pluginHints) {
      const rawText = typeof item === 'string' ? item : item?.text || '';
      const clean = sanitizeMemoryText(rawText).trim();
      if (!clean) continue;
      const norm = normalizeFactForComparison(clean);
      if (!norm || seenNorms.has(norm)) continue;
      seenNorms.add(norm);
      memoryFacts.push({
        target: 'memory',
        text: clean,
        category: 'plugin_ritual',
        validUntil: null,
        ts: now
      });
    }
  }

  const userMerge = mergeSectionLines(prevUserMd, userFacts, { now, tombstones });
  const memoryMerge = mergeSectionLines(prevMemoryMd, memoryFacts, { now, tombstones });

  const added = [...userMerge.added, ...memoryMerge.added];
  const updated = [...userMerge.updated, ...memoryMerge.updated];
  const pruned = [...userMerge.pruned, ...memoryMerge.pruned];
  const episodicSummary = buildHeuristicEpisodicSummary(prevEpisodicSummary, recentTurns, added, updated);
  const dreamNote = buildHeuristicDreamNote(character, recentTurns, added, updated);

  return {
    userMd: userMerge.markdown,
    memoryMd: memoryMerge.markdown,
    episodicSummary,
    dreamNote,
    added,
    updated,
    pruned
  };
}

// ---------------------------------------------------------------------------
// LLM Response Parser & Diff Calculator
// ---------------------------------------------------------------------------

function parseLlmDreamOutput(rawResult) {
  if (!rawResult) return null;
  let obj = rawResult;
  if (typeof rawResult === 'string') {
    const trimmed = rawResult.trim();
    const fenceMatch = /```(?:json)?\s*([\s\S]*?)```/i.exec(trimmed);
    const jsonCandidate = fenceMatch ? fenceMatch[1].trim() : trimmed;
    try {
      obj = JSON.parse(jsonCandidate);
    } catch {
      const start = jsonCandidate.indexOf('{');
      const end = jsonCandidate.lastIndexOf('}');
      if (start !== -1 && end > start) {
        try {
          obj = JSON.parse(jsonCandidate.slice(start, end + 1));
        } catch {
          return null;
        }
      } else {
        return null;
      }
    }
  }
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  if (typeof obj.userMd !== 'string' && typeof obj.memoryMd !== 'string') return null;

  return {
    userMd: typeof obj.userMd === 'string' ? obj.userMd : '',
    memoryMd: typeof obj.memoryMd === 'string' ? obj.memoryMd : '',
    episodicSummary: typeof obj.episodicSummary === 'string' ? obj.episodicSummary : '',
    dreamNote: typeof obj.dreamNote === 'string' ? obj.dreamNote : '',
    added: Array.isArray(obj.added) ? obj.added.map(String) : null,
    updated: Array.isArray(obj.updated) ? obj.updated.map(String) : null,
    pruned: Array.isArray(obj.pruned) ? obj.pruned.map(String) : null
  };
}

function computeLineDiff(prevText, nextText) {
  const prevLines = splitMarkdownLines(prevText).filter((l) => !/^#\s+/.test(l));
  const nextLines = splitMarkdownLines(nextText).filter((l) => !/^#\s+/.test(l));

  const prevNorms = new Set(prevLines.map((l) => normalizeFactForComparison(l)));
  const nextNorms = new Set(nextLines.map((l) => normalizeFactForComparison(l)));

  const added = [];
  const pruned = [];

  for (const line of nextLines) {
    const norm = normalizeFactForComparison(line);
    if (norm && !prevNorms.has(norm)) {
      added.push(stripBulletPrefix(line));
    }
  }
  for (const line of prevLines) {
    const norm = normalizeFactForComparison(line);
    if (norm && !nextNorms.has(norm)) {
      pruned.push(stripBulletPrefix(line));
    }
  }
  return { added, pruned };
}

function selectRecentTurnsForReplay(timeline) {
  const messages = Array.isArray(timeline?.messages) ? timeline.messages : [];
  if (messages.length === 0) return [];
  const lastDreamAt = timeline.lastDreamAt;

  if (typeof lastDreamAt === 'number' && Number.isFinite(lastDreamAt) && lastDreamAt > 0) {
    const newer = messages.filter((m) => (m.ts || 0) > lastDreamAt);
    if (newer.length > 0) return newer;
  }

  const turnsSince = timeline.turnsSinceLastDream || 0;
  if (turnsSince > 0) {
    return messages.slice(-Math.min(messages.length, Math.max(turnsSince * 2, MAX_RECENT_TURNS * 2)));
  }

  return messages.slice(-Math.min(messages.length, MAX_RECENT_TURNS * 2));
}

// ---------------------------------------------------------------------------
// Main Dreaming Consolidation Pipeline
// ---------------------------------------------------------------------------

/**
 * Execute the 4-step Anthropic Dreaming memory consolidation for a character.
 * Supports online LLM consolidation via `llmCaller`, with automatic deterministic
 * offline heuristic fallback and strict post-write Tombstone & budget enforcement.
 */
export async function runDreamConsolidation({
  character,
  memoryStore,
  llmCaller = null,
  pluginRegistry = null,
  now = Date.now()
} = {}) {
  const characterId = typeof character?.id === 'string' ? character.id.trim() : '';
  if (!characterId) {
    throw new Error('runDreamConsolidation 需要包含有效 id 的 character 对象');
  }
  if (!memoryStore || typeof memoryStore.getMemoryDocs !== 'function') {
    throw new Error('runDreamConsolidation 需要有效的 memoryStore 实例');
  }

  // Step 1: Replay
  const [timeline, docs, tombstones] = await Promise.all([
    memoryStore.getTimeline(characterId),
    memoryStore.getMemoryDocs(characterId),
    memoryStore.listTombstones(characterId)
  ]);

  const prevUserMd = docs.userMd || '';
  const prevMemoryMd = docs.memoryMd || '';
  const prevEpisodicSummary = timeline.episodicSummary || '';
  const recentTurns = selectRecentTurnsForReplay(timeline);

  // Trigger optional plugin sleep hooks (strictly isolated)
  let pluginHints = [];
  if (pluginRegistry && typeof pluginRegistry.runSleepHooks === 'function') {
    try {
      const hookOutcome = await pluginRegistry.runSleepHooks({
        characterId,
        characterName: character.name || '',
        recentTurns,
        prevUserMd,
        prevMemoryMd,
        now
      });
      if (Array.isArray(hookOutcome?.hints)) {
        pluginHints = hookOutcome.hints;
      }
    } catch {
      // Never block dreaming if plugin hook orchestration fails
    }
  }

  // Step 2 & 3: Prune, Resolve & Consolidate (LLM path -> deterministic offline fallback)
  let rawDraft = null;
  let usedLlm = false;
  let fallbackReason = null;

  if (typeof llmCaller === 'function') {
    const prompt = buildDreamConsolidationPrompt({
      character,
      prevUserMd,
      prevMemoryMd,
      recentTurns,
      tombstones,
      pluginHints
    });
    try {
      const llmResponse = await llmCaller({
        prompt,
        character,
        prevUserMd,
        prevMemoryMd,
        recentTurns,
        tombstones,
        pluginHints
      });
      const parsed = parseLlmDreamOutput(llmResponse);
      if (parsed) {
        rawDraft = parsed;
        usedLlm = true;
      } else {
        fallbackReason = 'invalid_llm_json';
      }
    } catch (err) {
      // Gracefully fall back to deterministic local consolidator below
      usedLlm = false;
      fallbackReason =
        redactDreamErrorText(err instanceof Error ? err.message : String(err || 'llm_error')) ||
        'llm_error';
    }
  }

  if (!rawDraft) {
    rawDraft = runDeterministicHeuristicDream({
      character,
      prevUserMd,
      prevMemoryMd,
      prevEpisodicSummary,
      recentTurns,
      tombstones,
      pluginHints,
      now
    });
  }

  // Step 3.5: Secondary strict validation before persistence
  // 1) Zero credential leakage
  // 2) Zero Tombstone resurrection (even if LLM tried to resurrect a deleted fact!)
  // 3) Strict Hermes character limits (USER.md <= 1375, MEMORY.md <= 2200)
  const sanitizedUserMd = sanitizeMemoryText(rawDraft.userMd || '');
  const sanitizedMemoryMd = sanitizeMemoryText(rawDraft.memoryMd || '');

  const tombstoneSafeUserMd = filterTextAgainstTombstones(sanitizedUserMd, tombstones);
  const tombstoneSafeMemoryMd = filterTextAgainstTombstones(sanitizedMemoryMd, tombstones);

  const nextUserMd = truncateWithinLimit(tombstoneSafeUserMd, USER_MD_CHAR_LIMIT);
  const nextMemoryMd = truncateWithinLimit(tombstoneSafeMemoryMd, MEMORY_MD_CHAR_LIMIT);

  const nextEpisodicSummary = truncateWithinLimit(
    filterTextAgainstTombstones(
      sanitizeMemoryText(rawDraft.episodicSummary || prevEpisodicSummary),
      tombstones
    ),
    MAX_EPISODIC_SUMMARY_CHARS
  );

  const dreamNote =
    sanitizeMemoryText(rawDraft.dreamNote || '') ||
    buildHeuristicDreamNote(character, recentTurns, rawDraft.added || [], rawDraft.updated || []);

  // Reconcile diff arrays so tombstoned items are never reported as added
  const filterArrayAgainstTombstones = (arr) =>
    (Array.isArray(arr) ? arr : [])
      .map((item) => sanitizeMemoryText(String(item)))
      .filter((item) => item && filterTextAgainstTombstones(item, tombstones));

  const userDiff = computeLineDiff(prevUserMd, nextUserMd);
  const memoryDiff = computeLineDiff(prevMemoryMd, nextMemoryMd);

  const added =
    rawDraft.added !== null && rawDraft.added !== undefined
      ? filterArrayAgainstTombstones(rawDraft.added)
      : [...userDiff.added, ...memoryDiff.added];

  const updated =
    rawDraft.updated !== null && rawDraft.updated !== undefined
      ? filterArrayAgainstTombstones(rawDraft.updated)
      : [];

  const pruned =
    rawDraft.pruned !== null && rawDraft.pruned !== undefined
      ? (Array.isArray(rawDraft.pruned) ? rawDraft.pruned.map((x) => sanitizeMemoryText(String(x))).filter(Boolean) : [])
      : [...userDiff.pruned, ...memoryDiff.pruned];

  // Step 4: Persist docs, rolling timeline summary, and undoable Dream Log
  const savedDocs = await memoryStore.saveMemoryDocs(characterId, {
    userMd: nextUserMd,
    memoryMd: nextMemoryMd
  });

  if (typeof memoryStore.updateTimelineSummary === 'function') {
    await memoryStore.updateTimelineSummary(characterId, {
      episodicSummary: nextEpisodicSummary,
      lastDreamAt: now,
      turnsSinceLastDream: 0
    });
  }

  const savedLog = await memoryStore.recordDreamLog(characterId, {
    createdAt: now,
    dreamNote,
    prevUserMd,
    prevMemoryMd,
    nextUserMd: savedDocs.userMd,
    nextMemoryMd: savedDocs.memoryMd,
    prevEpisodicSummary,
    nextEpisodicSummary,
    added,
    updated,
    pruned,
    usedLlm,
    fallbackReason,
    undone: false
  });

  return {
    ok: true,
    dreamId: savedLog.id,
    dreamNote: savedLog.dreamNote,
    added: savedLog.added,
    updated: savedLog.updated,
    pruned: savedLog.pruned,
    userMd: savedDocs.userMd,
    memoryMd: savedDocs.memoryMd,
    episodicSummary: nextEpisodicSummary,
    usedLlm,
    fallbackReason
  };
}

// ---------------------------------------------------------------------------
// Optional Online LLM Consolidation Caller (DeepSeek / OpenAI-Compat Backend)
// ---------------------------------------------------------------------------

const DEFAULT_DREAM_API_URL = 'https://api.deepseek.com/chat/completions';
const DREAM_NO_REASONING_MODELS = new Set(['deepseek-flash', 'deepseek-v4-pro']);

export function deriveOpenAiCompatUrlFromWs(wsUrl) {
  const raw = typeof wsUrl === 'string' ? wsUrl.trim() : '';
  if (!raw) return '';
  try {
    const httpLike = raw.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:');
    const u = new URL(httpLike);
    if (u.protocol !== 'http:' && u.protocol !== 'https:') return '';
    u.pathname = '/v1/chat/completions';
    u.search = '';
    u.hash = '';
    return u.toString();
  } catch {
    return '';
  }
}

/**
 * Create an online LLM caller compatible with `runDreamConsolidation({ llmCaller })`.
 * Returns `null` if neither an API key nor a local OpenAI-compat backend URL is configured,
 * allowing callers to cleanly skip online requests.
 * On HTTP/network/timeout errors, throws so `runDreamConsolidation` automatically falls back
 * to the deterministic offline heuristic consolidator.
 */
export function createDreamLlmCaller({
  apiKey = '',
  model = 'deepseek-flash',
  apiUrl = '',
  baseUrl = '',
  wsEnabled = false,
  wsUrl = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 25000
} = {}) {
  const normalizedKey = typeof apiKey === 'string' ? apiKey.trim() : '';
  const compatUrl = wsEnabled ? deriveOpenAiCompatUrlFromWs(wsUrl) : '';
  const useCompatBackend = Boolean(wsEnabled && compatUrl);
  const explicitDirectUrl =
    (typeof apiUrl === 'string' && apiUrl.trim()) ||
    (typeof baseUrl === 'string' && baseUrl.trim()) ||
    '';
  const normalizedDirectUrl = explicitDirectUrl
    ? normalizeChatCompletionsUrl(explicitDirectUrl, { fallback: '' })
    : DEFAULT_DREAM_API_URL;
  if (!useCompatBackend && !normalizedDirectUrl) {
    return null;
  }
  const endpoint = useCompatBackend ? compatUrl : normalizedDirectUrl;
  const isLocalDirect = !useCompatBackend && isLocalEndpoint(endpoint);

  if (!useCompatBackend && !isLocalDirect && !normalizedKey) {
    return null;
  }
  if (typeof fetchImpl !== 'function') {
    return null;
  }

  const resolvedModel = typeof model === 'string' && model.trim() ? model.trim() : 'deepseek-flash';
  const safeTimeoutMs = Math.max(1000, Math.min(120000, Number(timeoutMs) || 25000));

  async function postCompletion(messages, { useJsonFormat = true } = {}) {
    const payload = {
      model: resolvedModel,
      messages,
      stream: false,
      temperature: 0.3
    };
    if (DREAM_NO_REASONING_MODELS.has(resolvedModel)) {
      payload.reasoning_effort = 'none';
    }
    if (useJsonFormat) {
      payload.response_format = { type: 'json_object' };
    }

    const headers = {
      'Content-Type': 'application/json'
    };
    if (normalizedKey) {
      headers.Authorization = `Bearer ${normalizedKey}`;
    }

    const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = controller ? setTimeout(() => controller.abort(), safeTimeoutMs) : null;

    try {
      const res = await fetchImpl(endpoint, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
        signal: controller?.signal
      });
      if (!res.ok) {
        let detail = '';
        try {
          const errJson = await res.json();
          detail = errJson?.error?.message || errJson?.message || '';
        } catch {
          detail = await res.text().catch(() => '');
        }
        const safeDetail = redactDreamErrorText(detail);
        const err = new Error(`Dream LLM HTTP ${res.status}${safeDetail ? `: ${safeDetail.slice(0, 120)}` : ''}`);
        err.status = res.status;
        throw err;
      }
      const data = await res.json();
      const content = data?.choices?.[0]?.message?.content;
      if (typeof content !== 'string' || !content.trim()) {
        throw new Error('Dream LLM returned empty content');
      }
      return content;
    } catch (err) {
      if (err?.name === 'AbortError') {
        throw err;
      }
      const safeMsg = redactDreamErrorText(err?.message || String(err));
      const wrapped = new Error(safeMsg || 'Dream LLM request failed');
      if (typeof err?.status === 'number') {
        wrapped.status = err.status;
      }
      throw wrapped;
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  return async function callDreamLlm({ prompt } = {}) {
    const messages = Array.isArray(prompt?.messages) ? prompt.messages : [];
    if (messages.length === 0) {
      throw new Error('Dream LLM prompt messages empty');
    }
    try {
      return await postCompletion(messages, { useJsonFormat: true });
    } catch (err) {
      // Retry once without response_format if the provider rejects json_object with HTTP 400
      if (err && err.status === 400) {
        return postCompletion(messages, { useJsonFormat: false });
      }
      throw err;
    }
  };
}
