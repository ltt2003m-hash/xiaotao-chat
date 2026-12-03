// Model adapter shared utilities:
// - Session-first API key storage (localStorage opt-in only)
// - Bounded prompt/context builder (no full history upload, no draft upload, confirmed memories only)
// - Leading [mood:idle|towel|soft] parser for both complete text and streaming chunks

import { SYSTEM_PROMPT, STAGE_ACTION_HINT } from '../config/persona.js';
import { SCENE_ID } from '../config/scenes.js';

export const KEY_STORAGE_NAMES = Object.freeze({
  apiKey: 'xiaotao_deepseek_api_key_v1',
  model: 'xiaotao_deepseek_model_v1',
  remember: 'xiaotao_remember_key_v1'
});

export const DEFAULT_MODEL = 'deepseek-flash';
export const VALID_MOODS = Object.freeze(['idle', 'towel', 'soft']);

const LEADING_MOOD_TAG_RE = /^\s*\[mood:\s*(idle|towel|soft)\s*\][ \t\r\n]*/i;
const MAX_MOOD_PREFIX_BUFFER = 24;

// Process-local fallback for environments without Web Storage (e.g., Node tests or restricted iframes)
const memoryFallback = {
  session: Object.create(null),
  local: Object.create(null)
};

function getSafeStorage(kind) {
  try {
    const storage = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function readFromStorage(kind, key) {
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      const value = storage.getItem(key);
      return typeof value === 'string' ? value : null;
    } catch {
      // Fall through to memory fallback
    }
  }
  const bucket = memoryFallback[kind];
  return Object.prototype.hasOwnProperty.call(bucket, key) ? bucket[key] : null;
}

function writeToStorage(kind, key, value) {
  memoryFallback[kind][key] = String(value);
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.setItem(key, String(value));
    } catch {
      // Ignore storage quota or private mode errors
    }
  }
}

function removeFromStorage(kind, key) {
  delete memoryFallback[kind][key];
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }
}

export function getRememberKeyFlag() {
  const raw = readFromStorage('local', KEY_STORAGE_NAMES.remember);
  return raw === '1' || raw === 'true';
}

export function getApiKey() {
  const sessionKey = (readFromStorage('session', KEY_STORAGE_NAMES.apiKey) || '').trim();
  if (sessionKey) return sessionKey;
  const localKey = (readFromStorage('local', KEY_STORAGE_NAMES.apiKey) || '').trim();
  return localKey;
}

export function setApiKey(key, { rememberOnDevice = false } = {}) {
  const normalized = typeof key === 'string' ? key.trim() : '';
  if (!normalized) {
    clearApiKey();
    return '';
  }

  // Always keep in sessionStorage for current tab lifecycle
  writeToStorage('session', KEY_STORAGE_NAMES.apiKey, normalized);

  if (rememberOnDevice === true) {
    writeToStorage('local', KEY_STORAGE_NAMES.apiKey, normalized);
    writeToStorage('local', KEY_STORAGE_NAMES.remember, '1');
  } else {
    // Explicitly remove any previous persisted key on device
    removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
    removeFromStorage('local', KEY_STORAGE_NAMES.remember);
  }

  return normalized;
}

export function clearApiKey() {
  removeFromStorage('session', KEY_STORAGE_NAMES.apiKey);
  removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
  removeFromStorage('local', KEY_STORAGE_NAMES.remember);
}

export function getModel() {
  const sessionModel = (readFromStorage('session', KEY_STORAGE_NAMES.model) || '').trim();
  if (sessionModel) return sessionModel;
  const localModel = (readFromStorage('local', KEY_STORAGE_NAMES.model) || '').trim();
  return localModel || DEFAULT_MODEL;
}

export function setModel(model) {
  const normalized = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  writeToStorage('session', KEY_STORAGE_NAMES.model, normalized);
  writeToStorage('local', KEY_STORAGE_NAMES.model, normalized);
  return normalized;
}

function isActiveConfirmedMemory(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.deleted === true || Boolean(item.deletedAt)) return false;
  if (item.confirmed === false) return false;
  if (typeof item.status === 'string') {
    const status = item.status.trim().toLowerCase();
    if (status === 'deleted' || status === 'draft' || status === 'pending' || status === 'candidate' || status === 'rejected') {
      return false;
    }
  }
  const text = extractMemoryText(item);
  return text.length > 0;
}

function extractMemoryText(item) {
  if (!item || typeof item !== 'object') return '';
  const raw = item.content ?? item.text ?? item.value ?? item.summary ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function formatMemoryLine(item, index) {
  const text = extractMemoryText(item);
  const label = typeof item.category === 'string' && item.category.trim()
    ? `[${item.category.trim()}] `
    : (typeof item.tag === 'string' && item.tag.trim() ? `[${item.tag.trim()}] ` : '');
  return `${index + 1}. ${label}${text}`;
}

function normalizeSceneState(sceneState) {
  const sceneId = (sceneState && typeof sceneState.sceneId === 'string' && sceneState.sceneId.trim())
    ? sceneState.sceneId.trim()
    : SCENE_ID;
  const pose = (sceneState && typeof sceneState.pose === 'string' && sceneState.pose.trim())
    ? sceneState.pose.trim()
    : 'idle';
  const nightAmbience = Boolean(sceneState && sceneState.nightAmbience);
  return { sceneId, pose, nightAmbience };
}

const IMAGE_DATA_URL_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/;

function isValidImageDataUrl(value) {
  return typeof value === 'string' && IMAGE_DATA_URL_RE.test(value.trim());
}

function isValidMultimodalPart(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.type === 'text') {
    return typeof part.text === 'string' && part.text.trim().length > 0;
  }
  if (part.type === 'image_url') {
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
    return typeof url === 'string' && url.trim().length > 0;
  }
  return false;
}

function isSendableChatMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.deleted === true || msg.isDraft === true || msg.draft === true) return false;
  if (msg.role !== 'user' && msg.role !== 'assistant') return false;
  if (typeof msg.content === 'string') {
    return msg.content.trim().length > 0;
  }
  if (Array.isArray(msg.content)) {
    return msg.content.some(isValidMultimodalPart);
  }
  return false;
}

/**
 * Build a strictly bounded request context for the model.
 * - Filters out deleted/unconfirmed memories and caps at maxMemories.
 * - Injects compact scene state (sceneId, pose, nightAmbience).
 * - Trims recentMessages to at most maxTurns * 2 messages (maxTurns turns).
 * - Optionally attaches a single-turn pendingImage to the latest user message in standard
 *   OpenAI/DeepSeek multimodal array format (never persisted to archive).
 * - Never includes drafts or full unbounded history.
 */
export function buildBoundedContext({
  personaPrompt = SYSTEM_PROMPT,
  includeStageHint = true,
  sceneState = null,
  confirmedMemories = [],
  recentMessages = [],
  maxMemories = 12,
  maxTurns = 8,
  pendingImage = null
} = {}) {
  const safeMaxMemories = Number.isFinite(maxMemories) ? Math.max(0, Math.floor(maxMemories)) : 12;
  const safeMaxTurns = Number.isFinite(maxTurns) ? Math.max(0, Math.floor(maxTurns)) : 8;

  const activeMemories = Array.isArray(confirmedMemories)
    ? confirmedMemories.filter(isActiveConfirmedMemory).slice(0, safeMaxMemories)
    : [];

  const compactScene = normalizeSceneState(sceneState);

  const systemSections = [String(personaPrompt || SYSTEM_PROMPT).trim()];

  if (includeStageHint) {
    systemSections.push(STAGE_ACTION_HINT.trim());
  }

  if (activeMemories.length > 0) {
    const memoryLines = activeMemories.map((item, idx) => formatMemoryLine(item, idx));
    systemSections.push(
      `【已确认记忆】\n以下仅为你与老婆已核实确认的长期偏好或事实，未列出的不要编造：\n${memoryLines.join('\n')}`
    );
  }

  systemSections.push(
    `【当前场景状态】\nsceneId: ${compactScene.sceneId}\npose: ${compactScene.pose}\nnightAmbience: ${compactScene.nightAmbience ? 'on' : 'off'}`
  );

  const validRecent = Array.isArray(recentMessages)
    ? recentMessages.filter(isSendableChatMessage)
    : [];

  const maxMessageCount = safeMaxTurns * 2;
  const boundedRecent = maxMessageCount > 0
    ? validRecent.slice(-maxMessageCount).map((m) => ({
      role: m.role,
      content: Array.isArray(m.content) ? m.content.map((part) => ({ ...part })) : m.content
    }))
    : [];

  const pendingImageUrl = (pendingImage && typeof pendingImage === 'object' && isValidImageDataUrl(pendingImage.dataUrl))
    ? pendingImage.dataUrl.trim()
    : null;
  const hasImage = Boolean(pendingImageUrl);

  if (hasImage) {
    const imagePart = {
      type: 'image_url',
      image_url: { url: pendingImageUrl }
    };
    let lastUserIdx = -1;
    for (let i = boundedRecent.length - 1; i >= 0; i -= 1) {
      if (boundedRecent[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    if (lastUserIdx !== -1) {
      const targetMsg = boundedRecent[lastUserIdx];
      if (Array.isArray(targetMsg.content)) {
        targetMsg.content = [...targetMsg.content, imagePart];
      } else {
        targetMsg.content = [
          { type: 'text', text: String(targetMsg.content) },
          imagePart
        ];
      }
    } else {
      boundedRecent.push({
        role: 'user',
        content: [
          { type: 'text', text: '看看这张画面' },
          imagePart
        ]
      });
    }
  }

  const memoryCount = activeMemories.length;
  const messageCount = boundedRecent.length;
  const turnCount = messageCount > 0 ? Math.min(safeMaxTurns, Math.ceil(messageCount / 2)) : 0;

  const baseSummaryText = `本轮发送：角色设定 + ${memoryCount}条已确认记忆 + 最近${turnCount}轮对话（草稿不上传）`;
  const summaryText = hasImage
    ? `${baseSummaryText} + 1张本轮画面（不存档案）`
    : baseSummaryText;

  const messages = [
    { role: 'system', content: systemSections.join('\n\n') },
    ...boundedRecent
  ];

  const outboundSummary = {
    memoryCount,
    messageCount,
    turnCount,
    sceneId: compactScene.sceneId,
    hasImage,
    summaryText
  };

  if (hasImage && typeof pendingImage.source === 'string' && pendingImage.source.trim()) {
    outboundSummary.imageSource = pendingImage.source.trim();
  }

  return {
    messages,
    outboundSummary
  };
}

/**
 * Parse an optional leading [mood:idle] / [mood:towel] / [mood:soft] tag.
 * Returns { mood, cleanText }.
 */
export function parseLeadingMoodTag(rawText) {
  if (typeof rawText !== 'string') {
    return { mood: null, cleanText: '' };
  }
  const match = rawText.match(LEADING_MOOD_TAG_RE);
  if (!match) {
    return { mood: null, cleanText: rawText };
  }
  return {
    mood: match[1].toLowerCase(),
    cleanText: rawText.slice(match[0].length)
  };
}

function couldBeMoodTagPrefix(trimmedStart) {
  if (!trimmedStart) return true;
  if (!trimmedStart.startsWith('[')) return false;

  const lower = trimmedStart.toLowerCase();
  const basePrefix = '[mood:';
  if (lower.length <= basePrefix.length) {
    return basePrefix.startsWith(lower);
  }
  if (!lower.startsWith(basePrefix)) {
    return false;
  }

  const afterColon = lower.slice(basePrefix.length).replace(/^\s+/, '');
  if (!afterColon) return true;

  for (const validMood of VALID_MOODS) {
    if (validMood.startsWith(afterColon)) {
      return true;
    }
    // Allow trailing whitespace right before closing bracket, e.g. "[mood:towel "
    if (afterColon.startsWith(validMood) && /^\s*$/.test(afterColon.slice(validMood.length))) {
      return true;
    }
  }
  return false;
}

/**
 * Streaming parser for leading [mood:idle|towel|soft] tags.
 * Buffers only the first few characters when input starts with '[' (or leading whitespace),
 * immediately strips valid tags so users never see raw protocol markers, and emits
 * non-tag text without unnecessary delay.
 */
export function createMoodTagStreamParser() {
  let settled = false;
  let buffer = '';
  let detectedMood = null;
  let trimNextLeadingWhitespace = false;

  function applyPostTagTrim(text) {
    if (!trimNextLeadingWhitespace || !text) return text;
    const stripped = text.replace(/^[ \t\r\n]+/, '');
    if (stripped.length > 0) {
      trimNextLeadingWhitespace = false;
    }
    return stripped;
  }

  function push(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) {
      return { textDelta: '', mood: null };
    }

    if (settled) {
      return { textDelta: applyPostTagTrim(chunk), mood: null };
    }

    buffer += chunk;
    const trimmedStart = buffer.replace(/^\s+/, '');

    if (trimmedStart.length === 0) {
      if (buffer.length >= MAX_MOOD_PREFIX_BUFFER) {
        settled = true;
        const out = buffer;
        buffer = '';
        return { textDelta: out, mood: null };
      }
      return { textDelta: '', mood: null };
    }

    if (trimmedStart[0] !== '[') {
      settled = true;
      const out = buffer;
      buffer = '';
      return { textDelta: out, mood: null };
    }

    const closingIndex = buffer.indexOf(']');
    if (closingIndex !== -1) {
      settled = true;
      const parsed = parseLeadingMoodTag(buffer);
      buffer = '';
      if (parsed.mood) {
        detectedMood = parsed.mood;
        // If tag closed right at the end of current chunk, trim immediate space/newline in next chunk
        if (parsed.cleanText.length === 0) {
          trimNextLeadingWhitespace = true;
        }
        return { textDelta: parsed.cleanText, mood: parsed.mood };
      }
      return { textDelta: parsed.cleanText, mood: null };
    }

    if (!couldBeMoodTagPrefix(trimmedStart) || buffer.length >= MAX_MOOD_PREFIX_BUFFER) {
      settled = true;
      const out = buffer;
      buffer = '';
      return { textDelta: out, mood: null };
    }

    return { textDelta: '', mood: null };
  }

  function flush() {
    if (settled) {
      trimNextLeadingWhitespace = false;
      return { textDelta: '', mood: null };
    }
    settled = true;
    trimNextLeadingWhitespace = false;
    if (!buffer) {
      return { textDelta: '', mood: null };
    }
    const parsed = parseLeadingMoodTag(buffer);
    buffer = '';
    if (parsed.mood) {
      detectedMood = parsed.mood;
      return { textDelta: parsed.cleanText, mood: parsed.mood };
    }
    return { textDelta: parsed.cleanText, mood: null };
  }

  function getMood() {
    return detectedMood;
  }

  return {
    push,
    flush,
    getMood
  };
}
