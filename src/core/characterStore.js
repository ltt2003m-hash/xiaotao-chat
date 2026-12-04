// Universal Multi-Character Workshop Store + SillyTavern Card v2/v1 Import/Export + Asset Persistence.
// Pure native ES Module compatible with modern browsers (IndexedDB) and Node 22 (in-memory fallback).

import {
  SYSTEM_PROMPT,
  OPENING_MESSAGE,
  PERSONA_VERSION
} from '../config/persona.js';
import { createId } from './events.js';
import {
  SENSITIVE_KEY_PATTERN,
  SENSITIVE_VALUE_PATTERN
} from './sensitivePatterns.js';

export const DEFAULT_CHARACTER_ID = 'char_xiaotao';

export const CHARACTER_STORE_NAMES = Object.freeze({
  CHARACTERS: 'characters',
  CHARACTER_ASSETS: 'character_assets',
  META: 'meta'
});

const DB_VERSION = 1;
const ALL_STORES = Object.freeze([
  CHARACTER_STORE_NAMES.CHARACTERS,
  CHARACTER_STORE_NAMES.CHARACTER_ASSETS,
  CHARACTER_STORE_NAMES.META
]);

const DEFAULT_DAILY_SCHEDULE = Object.freeze({
  morning: '刚泡好一杯热饮，正整理桌面的小物件，等你来打个招呼',
  afternoon: '午后光线正好，手头忙着一点轻松的日常琐事，随时空出耳朵听你聊',
  evening: '屋里亮起暖灯，忙完一天正放松下来，等着听你讲讲今天发生的事',
  lateNight: '夜色静下来了，屋里只留一盏柔和的小灯，轻声陪着你慢慢放空'
});

const XIAOTAO_DAILY_SCHEDULE = Object.freeze({
  morning: '系着素色围裙在厨房熬白粥、煎蛋，顺手把你今天要穿的外套挂在门边',
  afternoon: '把屋子收拾得一尘不染，正在备晚餐的排骨莲藕汤，抽空留意手机有没有你的消息',
  evening: '灶上温着排骨汤和姜茶，听见门外动静就拎着干毛巾提前守在玄关迎你回家',
  lateNight: '客厅大灯已关，温好一杯热牛奶放在床头柜上，在暖黄小灯旁守着你安心入睡'
});

export const DEFAULT_FACE_RIG = Object.freeze({
  calibrated: false,
  leftEye: Object.freeze({ x: 0.43, y: 0.34 }),
  rightEye: Object.freeze({ x: 0.57, y: 0.34 }),
  mouth: Object.freeze({ x: 0.50, y: 0.46 }),
  neck: Object.freeze({ x: 0.50, y: 0.58 }),
  faceScale: 1.0
});

export const DEFAULT_VOICE_PROFILE = Object.freeze({
  style: 'warm',
  rate: 1.0,
  pitch: 1.0,
  voiceName: ''
});

const VALID_VOICE_STYLES = new Set(['warm', 'warm_firm', 'gentle', 'crisp', 'calm']);

const INLINE_SENSITIVE_REPLACE_PATTERNS = [
  /(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/gi,
  /(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{6,}/gi,
  /(?<![A-Za-z0-9])Basic\s+[A-Za-z0-9+/=]{8,}/gi,
  /(?<![A-Za-z0-9])ghp_[A-Za-z0-9]{10,}/gi,
  /(?<![A-Za-z0-9])AIza[A-Za-z0-9_-]{20,}/g
];

// ---------------------------------------------------------------------------
// Pure Helpers & Sanitization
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
  if (typeof globalThis.Blob !== 'undefined' && value instanceof globalThis.Blob) {
    return value;
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value);
  }
  if (value instanceof ArrayBuffer) {
    return value.slice(0);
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

function redactInlineSecrets(text) {
  if (typeof text !== 'string') return '';
  let out = text;
  for (const regex of INLINE_SENSITIVE_REPLACE_PATTERNS) {
    out = out.replace(regex, '');
  }
  return out.replace(/[ \t]{2,}/g, ' ').trim();
}

function stripSensitiveObject(value) {
  if (value === null || value === undefined) return value;
  if (typeof value === 'string') {
    return redactInlineSecrets(value);
  }
  if (typeof value !== 'object') return value;
  if (Array.isArray(value)) {
    const out = [];
    for (const item of value) {
      if (typeof item === 'string' && SENSITIVE_VALUE_PATTERN.test(item)) {
        const cleaned = redactInlineSecrets(item);
        if (cleaned) out.push(cleaned);
        continue;
      }
      out.push(stripSensitiveObject(item));
    }
    return out;
  }
  if (!isPlainObject(value)) {
    return deepClone(value);
  }
  const clean = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (typeof val === 'string' && SENSITIVE_VALUE_PATTERN.test(val)) {
      const cleaned = redactInlineSecrets(val);
      if (cleaned) {
        clean[key] = cleaned;
      }
      continue;
    }
    clean[key] = stripSensitiveObject(val);
  }
  return clean;
}

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const out = [];
  for (const item of tags) {
    if (typeof item !== 'string') continue;
    const cleaned = redactInlineSecrets(item);
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    out.push(cleaned);
  }
  return out;
}

function normalizeDailySchedule(schedule, fallback = DEFAULT_DAILY_SCHEDULE) {
  const src = isPlainObject(schedule) ? schedule : {};
  return {
    morning:
      typeof src.morning === 'string' && src.morning.trim()
        ? redactInlineSecrets(src.morning)
        : fallback.morning,
    afternoon:
      typeof src.afternoon === 'string' && src.afternoon.trim()
        ? redactInlineSecrets(src.afternoon)
        : fallback.afternoon,
    evening:
      typeof src.evening === 'string' && src.evening.trim()
        ? redactInlineSecrets(src.evening)
        : fallback.evening,
    lateNight:
      typeof src.lateNight === 'string' && src.lateNight.trim()
        ? redactInlineSecrets(src.lateNight)
        : fallback.lateNight
  };
}

function parseStrictFiniteNumber(val) {
  if (typeof val !== 'number' && typeof val !== 'string') return NaN;
  if (typeof val === 'string' && !val.trim()) return NaN;
  const num = Number(val);
  return Number.isFinite(num) ? num : NaN;
}

function clampRigCoord(val, fallback) {
  const num = parseStrictFiniteNumber(val);
  if (!Number.isFinite(num)) return fallback;
  return Math.round(Math.min(0.9, Math.max(0.1, num)) * 10000) / 10000;
}

function normalizeRigPoint(pt, fallback) {
  return {
    x: clampRigCoord(pt?.x, fallback.x),
    y: clampRigCoord(pt?.y, fallback.y)
  };
}

export function normalizeFaceRig(raw) {
  if (!isPlainObject(raw)) {
    return {
      calibrated: false,
      leftEye: { x: DEFAULT_FACE_RIG.leftEye.x, y: DEFAULT_FACE_RIG.leftEye.y },
      rightEye: { x: DEFAULT_FACE_RIG.rightEye.x, y: DEFAULT_FACE_RIG.rightEye.y },
      mouth: { x: DEFAULT_FACE_RIG.mouth.x, y: DEFAULT_FACE_RIG.mouth.y },
      neck: { x: DEFAULT_FACE_RIG.neck.x, y: DEFAULT_FACE_RIG.neck.y },
      faceScale: DEFAULT_FACE_RIG.faceScale
    };
  }

  const leftEye = normalizeRigPoint(raw.leftEye, DEFAULT_FACE_RIG.leftEye);
  const rightEye = normalizeRigPoint(raw.rightEye, DEFAULT_FACE_RIG.rightEye);
  const mouth = normalizeRigPoint(raw.mouth, DEFAULT_FACE_RIG.mouth);
  const iod = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);

  const hasExplicitNeck =
    isPlainObject(raw.neck) &&
    Number.isFinite(parseStrictFiniteNumber(raw.neck.x)) &&
    Number.isFinite(parseStrictFiniteNumber(raw.neck.y));

  const neck = hasExplicitNeck
    ? normalizeRigPoint(raw.neck, DEFAULT_FACE_RIG.neck)
    : {
        x: clampRigCoord((leftEye.x + rightEye.x) * 0.5, DEFAULT_FACE_RIG.neck.x),
        y: clampRigCoord(mouth.y + Math.max(0.08, iod * 0.85), DEFAULT_FACE_RIG.neck.y)
      };

  const rawScale = parseStrictFiniteNumber(raw.faceScale);
  const derivedScale = iod > 0.01 ? iod / 0.14 : 1.0;
  const chosenScale = Number.isFinite(rawScale) ? rawScale : derivedScale;
  const faceScale = Math.round(Math.min(2.2, Math.max(0.45, chosenScale)) * 10000) / 10000;

  return {
    calibrated: Boolean(raw.calibrated),
    leftEye,
    rightEye,
    mouth,
    neck,
    faceScale
  };
}

export function normalizeVoiceProfile(raw, fallback = DEFAULT_VOICE_PROFILE) {
  const src = isPlainObject(raw) ? raw : {};
  const fb = isPlainObject(fallback) ? fallback : DEFAULT_VOICE_PROFILE;
  const style =
    typeof src.style === 'string' && VALID_VOICE_STYLES.has(src.style)
      ? src.style
      : VALID_VOICE_STYLES.has(fb.style)
        ? fb.style
        : 'warm';
  const rawRate = parseStrictFiniteNumber(src.rate);
  const fbRate = parseStrictFiniteNumber(fb.rate);
  const rate = Number.isFinite(rawRate)
    ? Math.round(Math.min(1.5, Math.max(0.6, rawRate)) * 100) / 100
    : Number.isFinite(fbRate)
      ? Math.round(Math.min(1.5, Math.max(0.6, fbRate)) * 100) / 100
      : 1.0;
  const rawPitch = parseStrictFiniteNumber(src.pitch);
  const fbPitch = parseStrictFiniteNumber(fb.pitch);
  const pitch = Number.isFinite(rawPitch)
    ? Math.round(Math.min(1.5, Math.max(0.6, rawPitch)) * 100) / 100
    : Number.isFinite(fbPitch)
      ? Math.round(Math.min(1.5, Math.max(0.6, fbPitch)) * 100) / 100
      : 1.0;
  const voiceName =
    typeof src.voiceName === 'string'
      ? redactInlineSecrets(src.voiceName).slice(0, 120)
      : typeof fb.voiceName === 'string'
        ? redactInlineSecrets(fb.voiceName).slice(0, 120)
        : '';
  return { style, rate, pitch, voiceName };
}

function buildSynthesizedSystemPrompt({ name, description, personality, scenario, exampleDialogue, customSystemPrompt }) {
  if (typeof customSystemPrompt === 'string' && customSystemPrompt.trim()) {
    return redactInlineSecrets(customSystemPrompt);
  }
  const parts = [`请自然扮演角色“${name}”与用户对话，保持角色语气一致、有生活感，不跳出角色。`];
  if (description) parts.push(`【角色简介】\n${description}`);
  if (personality) parts.push(`【性格特质】\n${personality}`);
  if (scenario) parts.push(`【当前场景与关系】\n${scenario}`);
  if (exampleDialogue) parts.push(`【说话示例】\n${exampleDialogue}`);
  return parts.join('\n\n');
}

function normalizeCharacterProfile(raw, { preserveExactSystemPrompt = false } = {}) {
  const cleanRaw = stripSensitiveObject(raw || {});
  const now = Date.now();
  const id =
    typeof cleanRaw.id === 'string' && cleanRaw.id.trim()
      ? cleanRaw.id.trim()
      : createId('char');
  const name =
    typeof cleanRaw.name === 'string' && cleanRaw.name.trim()
      ? cleanRaw.name.trim()
      : '';

  if (!name) {
    throw new Error('角色保存失败：角色名称（name）不能为空');
  }

  const isXiaotao = id === DEFAULT_CHARACTER_ID;
  const fallbackSchedule = isXiaotao ? XIAOTAO_DAILY_SCHEDULE : DEFAULT_DAILY_SCHEDULE;

  const description = typeof cleanRaw.description === 'string' ? cleanRaw.description : '';
  const personality = typeof cleanRaw.personality === 'string' ? cleanRaw.personality : '';
  const scenario = typeof cleanRaw.scenario === 'string' ? cleanRaw.scenario : '';
  const exampleDialogue = typeof cleanRaw.exampleDialogue === 'string' ? cleanRaw.exampleDialogue : '';

  let systemPrompt;
  if (preserveExactSystemPrompt && typeof raw?.systemPrompt === 'string') {
    systemPrompt = raw.systemPrompt;
  } else if (typeof cleanRaw.systemPrompt === 'string' && cleanRaw.systemPrompt.trim()) {
    systemPrompt = cleanRaw.systemPrompt;
  } else {
    systemPrompt = buildSynthesizedSystemPrompt({
      name,
      description,
      personality,
      scenario,
      exampleDialogue
    });
  }

  const openingMessage =
    preserveExactSystemPrompt && typeof raw?.openingMessage === 'string'
      ? raw.openingMessage
      : typeof cleanRaw.openingMessage === 'string' && cleanRaw.openingMessage.trim()
        ? cleanRaw.openingMessage
        : `你好呀，我是${name}。今天过得怎么样？`;

  const avatarMode = ['photo_live', 'vrm', '2.5d', 'portrait'].includes(cleanRaw.avatarMode)
    ? cleanRaw.avatarMode
    : 'photo_live';

  const createdAt =
    typeof cleanRaw.createdAt === 'number' && Number.isFinite(cleanRaw.createdAt)
      ? cleanRaw.createdAt
      : now;

  return {
    id,
    name,
    subtitle: typeof cleanRaw.subtitle === 'string' ? cleanRaw.subtitle : '',
    description,
    personality,
    scenario,
    systemPrompt,
    openingMessage,
    exampleDialogue,
    creatorNotes: typeof cleanRaw.creatorNotes === 'string' ? cleanRaw.creatorNotes : '',
    userAddress: typeof cleanRaw.userAddress === 'string' && cleanRaw.userAddress.trim()
      ? cleanRaw.userAddress.trim()
      : '你',
    avatarMode,
    defaultAvatarUrl:
      typeof cleanRaw.defaultAvatarUrl === 'string' ? cleanRaw.defaultAvatarUrl : '',
    voiceProfile: normalizeVoiceProfile(
      cleanRaw.voiceProfile,
      isXiaotao ? { style: 'warm_firm', rate: 1.0, pitch: 1.0, voiceName: '' } : DEFAULT_VOICE_PROFILE
    ),
    faceRig: normalizeFaceRig(cleanRaw.faceRig),
    dailySchedule: normalizeDailySchedule(cleanRaw.dailySchedule, fallbackSchedule),
    tags: normalizeTags(cleanRaw.tags),
    personaVersion:
      typeof cleanRaw.personaVersion === 'string' && cleanRaw.personaVersion.trim()
        ? cleanRaw.personaVersion.trim()
        : 'v4-custom-1',
    sourceFormat:
      typeof cleanRaw.sourceFormat === 'string' && cleanRaw.sourceFormat.trim()
        ? cleanRaw.sourceFormat.trim()
        : 'native',
    isPreset: Boolean(cleanRaw.isPreset),
    builtIn: Boolean(cleanRaw.builtIn),
    createdAt,
    updatedAt: now
  };
}

// ---------------------------------------------------------------------------
// Public Character Factories & SillyTavern Card v2/v1 Converters
// ---------------------------------------------------------------------------

export function createXiaotaoPresetCharacter() {
  const now = Date.now();
  return {
    id: DEFAULT_CHARACTER_ID,
    name: '小涛',
    subtitle: '披着古风威严外壳的热血忠犬贤夫',
    description:
      '披着古风威严外壳的热血忠犬贤夫。开口便是君临天下般的凛然气场，眉眼间却藏不住滚烫的赤诚；手握锅铲如执兵刃，唯独在老婆面前，所有的霸气都会化作最熨帖的偏爱。',
    personality: '热烈赤诚、死忠不渝、家务全能、极致的反差感',
    scenario: '第一集 · 雨夜归家：晚上十点半急雨降温，客厅暖灯亮着，厨房温着排骨汤和姜糖水，小涛拎着干毛巾迎你进门。',
    systemPrompt: SYSTEM_PROMPT,
    openingMessage: OPENING_MESSAGE,
    exampleDialogue:
      '小涛：“大胆！下这么大的雨也不知道提前发句信儿让我下去接，就这么硬往回冲？先别动，把头发擦干，不准忤逆。”',
    creatorNotes: '1 号内置示范角色，完整保留原始小涛人设与绝对底线。',
    userAddress: '老婆',
    avatarMode: 'photo_live',
    defaultAvatarUrl: './assets/xiaotao-idle.webp',
    voiceProfile: { style: 'warm_firm', rate: 1.0, pitch: 1.0, voiceName: '' },
    faceRig: normalizeFaceRig(DEFAULT_FACE_RIG),
    dailySchedule: { ...XIAOTAO_DAILY_SCHEDULE },
    tags: ['内置示范', '古风反差', '忠犬贤夫', '日常陪伴'],
    personaVersion: PERSONA_VERSION,
    sourceFormat: 'builtin_preset',
    isPreset: true,
    builtIn: true,
    createdAt: now,
    updatedAt: now
  };
}

export function createBlankCharacterDraft(overrides = {}) {
  const now = Date.now();
  const base = {
    id: createId('char'),
    name: '',
    subtitle: '',
    description: '',
    personality: '',
    scenario: '',
    systemPrompt: '',
    openingMessage: '',
    exampleDialogue: '',
    creatorNotes: '',
    userAddress: '你',
    avatarMode: 'photo_live',
    defaultAvatarUrl: '',
    voiceProfile: normalizeVoiceProfile(DEFAULT_VOICE_PROFILE),
    faceRig: normalizeFaceRig(DEFAULT_FACE_RIG),
    dailySchedule: { ...DEFAULT_DAILY_SCHEDULE },
    tags: [],
    personaVersion: 'v4-custom-1',
    sourceFormat: 'native',
    isPreset: false,
    builtIn: false,
    createdAt: now,
    updatedAt: now
  };

  if (!isPlainObject(overrides)) return base;
  const cleanOverrides = stripSensitiveObject(overrides);
  return {
    ...base,
    ...cleanOverrides,
    voiceProfile: normalizeVoiceProfile(cleanOverrides.voiceProfile, DEFAULT_VOICE_PROFILE),
    faceRig: normalizeFaceRig(cleanOverrides.faceRig),
    dailySchedule: normalizeDailySchedule(cleanOverrides.dailySchedule, DEFAULT_DAILY_SCHEDULE),
    tags: normalizeTags(cleanOverrides.tags ?? base.tags)
  };
}

/**
 * Parse a SillyTavern Character Card v2 (`spec: "chara_card_v2"` with nested `data`)
 * or legacy v1 flat JSON into a clean V4 universal character profile, stripping all
 * sensitive keys and credential values.
 */
export function parseSillyTavernCardV2(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    throw new Error('角色卡解析失败：输入内容为空');
  }

  let parsed = rawInput;
  if (typeof rawInput === 'string') {
    if (!rawInput.trim()) {
      throw new Error('角色卡解析失败：JSON 字符串为空白');
    }
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new Error('角色卡解析失败：JSON 格式无效，请检查文件内容是否完整');
    }
  }

  if (!isPlainObject(parsed)) {
    throw new Error('角色卡解析失败：根节点必须是合法的 JSON 对象');
  }

  const sanitizedRoot = stripSensitiveObject(parsed);
  let cardData = null;
  let sourceFormat = 'sillytavern_v1';

  if (sanitizedRoot.spec === 'chara_card_v2') {
    if (!isPlainObject(sanitizedRoot.data)) {
      throw new Error('角色卡解析失败：SillyTavern v2 卡片缺少有效的 data 对象');
    }
    cardData = sanitizedRoot.data;
    sourceFormat = 'sillytavern_v2';
  } else if (isPlainObject(sanitizedRoot.data) && typeof sanitizedRoot.data.name === 'string') {
    cardData = sanitizedRoot.data;
    sourceFormat = 'sillytavern_v2';
  } else {
    cardData = sanitizedRoot;
    sourceFormat = 'sillytavern_v1';
  }

  const name = typeof cardData.name === 'string' ? redactInlineSecrets(cardData.name) : '';
  if (!name) {
    throw new Error('角色卡解析失败：缺少有效的角色名称（name）字段');
  }

  const description = typeof cardData.description === 'string' ? redactInlineSecrets(cardData.description) : '';
  const personality = typeof cardData.personality === 'string' ? redactInlineSecrets(cardData.personality) : '';
  const scenario = typeof cardData.scenario === 'string' ? redactInlineSecrets(cardData.scenario) : '';
  const openingMessage =
    typeof cardData.first_mes === 'string' && cardData.first_mes.trim()
      ? redactInlineSecrets(cardData.first_mes)
      : typeof cardData.openingMessage === 'string' && cardData.openingMessage.trim()
        ? redactInlineSecrets(cardData.openingMessage)
        : `你好，我是${name}，很高兴认识你。`;
  const exampleDialogue =
    typeof cardData.mes_example === 'string' ? redactInlineSecrets(cardData.mes_example) : '';
  const creatorNotes =
    typeof cardData.creator_notes === 'string' ? redactInlineSecrets(cardData.creator_notes) : '';
  const customSystemPrompt =
    typeof cardData.system_prompt === 'string' && cardData.system_prompt.trim()
      ? redactInlineSecrets(cardData.system_prompt)
      : '';
  const tags = normalizeTags(cardData.tags);

  const extRaw = cardData.extensions?.companion_v4 || cardData.extensions?.xiaotao_v4;
  const ext = isPlainObject(extRaw) ? stripSensitiveObject(extRaw) : {};

  const subtitle =
    typeof ext.subtitle === 'string' && ext.subtitle.trim()
      ? ext.subtitle.trim()
      : personality
        ? personality.slice(0, 36)
        : description.slice(0, 36);

  const systemPrompt = buildSynthesizedSystemPrompt({
    name,
    description,
    personality,
    scenario,
    exampleDialogue,
    customSystemPrompt
  });

  const now = Date.now();
  return normalizeCharacterProfile({
    id: typeof ext.id === 'string' && ext.id.trim() ? ext.id.trim() : createId('char'),
    name,
    subtitle,
    description,
    personality,
    scenario,
    systemPrompt,
    openingMessage,
    exampleDialogue,
    creatorNotes,
    userAddress: typeof ext.userAddress === 'string' && ext.userAddress.trim() ? ext.userAddress : '你',
    avatarMode: typeof ext.avatarMode === 'string' ? ext.avatarMode : 'photo_live',
    voiceProfile: normalizeVoiceProfile(ext.voiceProfile, DEFAULT_VOICE_PROFILE),
    faceRig: normalizeFaceRig(ext.faceRig),
    dailySchedule: normalizeDailySchedule(ext.dailySchedule, DEFAULT_DAILY_SCHEDULE),
    tags,
    sourceFormat,
    isPreset: false,
    builtIn: false,
    createdAt: now,
    updatedAt: now
  });
}

/**
 * Export a character profile as a standard SillyTavern Character Card v2 JSON object.
 * Guaranteed zero API keys, tokens, or sensitive credentials.
 */
export function exportCharacterCard(character) {
  if (!isPlainObject(character) || typeof character.name !== 'string' || !character.name.trim()) {
    throw new Error('角色卡导出失败：无效的角色对象');
  }
  const clean = stripSensitiveObject(character);
  return {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    data: {
      name: redactInlineSecrets(clean.name || ''),
      description: redactInlineSecrets(clean.description || ''),
      personality: redactInlineSecrets(clean.personality || ''),
      scenario: redactInlineSecrets(clean.scenario || ''),
      first_mes: redactInlineSecrets(clean.openingMessage || ''),
      mes_example: redactInlineSecrets(clean.exampleDialogue || ''),
      creator_notes: redactInlineSecrets(clean.creatorNotes || ''),
      system_prompt: redactInlineSecrets(clean.systemPrompt || ''),
      post_history_instructions: '',
      alternate_greetings: [],
      tags: normalizeTags(clean.tags),
      creator: 'Companion Engine V4',
      character_version: typeof clean.personaVersion === 'string' ? clean.personaVersion : 'v4-custom-1',
      extensions: {
        companion_v4: {
          id: clean.id || '',
          subtitle: redactInlineSecrets(clean.subtitle || ''),
          avatarMode: clean.avatarMode || 'photo_live',
          userAddress: clean.userAddress || '你',
          dailySchedule: normalizeDailySchedule(clean.dailySchedule, DEFAULT_DAILY_SCHEDULE),
          voiceProfile: normalizeVoiceProfile(clean.voiceProfile, DEFAULT_VOICE_PROFILE),
          faceRig: normalizeFaceRig(clean.faceRig)
        }
      }
    }
  };
}

/**
 * Resolve what a character is doing right now based on their dailySchedule and local clock.
 */
export function resolveCharacterActivity(character, now = Date.now()) {
  const ts = typeof now === 'number' && Number.isFinite(now) ? now : Date.now();
  const hour = new Date(ts).getHours();

  let period = 'lateNight';
  let periodLabel = '深夜';
  if (hour >= 5 && hour < 12) {
    period = 'morning';
    periodLabel = '清晨 / 上午';
  } else if (hour >= 12 && hour < 18) {
    period = 'afternoon';
    periodLabel = '午后 / 下午';
  } else if (hour >= 18 && hour < 23) {
    period = 'evening';
    periodLabel = '傍晚 / 夜晚';
  }

  const schedule = normalizeDailySchedule(
    character?.dailySchedule,
    character?.id === DEFAULT_CHARACTER_ID ? XIAOTAO_DAILY_SCHEDULE : DEFAULT_DAILY_SCHEDULE
  );

  return {
    characterId: character?.id || null,
    characterName: character?.name || '',
    period,
    periodLabel,
    hour,
    activity: schedule[period]
  };
}

// ---------------------------------------------------------------------------
// Asset Helpers
// ---------------------------------------------------------------------------

function makeAssetKey(charId, kind) {
  return `${charId}::${kind}`;
}

function measureAssetSize(data) {
  if (typeof data === 'string') return data.length;
  if (typeof globalThis.Blob !== 'undefined' && data instanceof globalThis.Blob) {
    return data.size;
  }
  if (data instanceof Uint8Array || data instanceof ArrayBuffer) {
    return data.byteLength;
  }
  return 0;
}

function inferMimeType(data, kind, explicitMime) {
  if (typeof explicitMime === 'string' && explicitMime.trim()) return explicitMime.trim();
  if (typeof globalThis.Blob !== 'undefined' && data instanceof globalThis.Blob && data.type) {
    return data.type;
  }
  if (typeof data === 'string') {
    const match = /^data:([^;,]+)[;,]/i.exec(data);
    if (match) return match[1];
  }
  if (kind === 'vrm') return 'model/gltf-binary';
  if (kind === 'portrait' || kind === 'avatar') return 'image/png';
  return 'application/octet-stream';
}

// ---------------------------------------------------------------------------
// In-Memory Fallback Engine (Node 22 + environments without IndexedDB)
// ---------------------------------------------------------------------------

function createInMemoryCharacterEngine() {
  const characters = new Map();
  const assets = new Map();
  const meta = new Map();

  return {
    backend: 'memory',
    async open() {},
    async close() {},
    async getAllCharacters() {
      return Array.from(characters.values()).map((c) => deepClone(c));
    },
    async getCharacter(id) {
      return characters.has(id) ? deepClone(characters.get(id)) : null;
    },
    async putCharacter(record) {
      characters.set(record.id, deepClone(record));
      return deepClone(record);
    },
    async deleteCharacterAndAssets(id) {
      const existed = characters.delete(id);
      for (const [key, asset] of Array.from(assets.entries())) {
        if (asset.characterId === id) {
          assets.delete(key);
        }
      }
      return existed;
    },
    async putAsset(record) {
      assets.set(record.assetKey, {
        ...record,
        data: deepClone(record.data)
      });
      return true;
    },
    async getAsset(assetKey) {
      const rec = assets.get(assetKey);
      if (!rec) return null;
      return {
        ...rec,
        data: deepClone(rec.data)
      };
    },
    async deleteAsset(assetKey) {
      return assets.delete(assetKey);
    },
    async getMeta(key) {
      return meta.has(key) ? deepClone(meta.get(key)) : null;
    },
    async putMeta(key, value) {
      meta.set(key, deepClone(value));
      return true;
    },
    async clearAll() {
      characters.clear();
      assets.clear();
      meta.clear();
    }
  };
}

// ---------------------------------------------------------------------------
// IndexedDB Engine (Browser)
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
      } catch {
        // Ignore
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
        fail
      );
    } catch (err) {
      fail(err);
    }
  });
}

function createIndexedDbCharacterEngine(dbName) {
  let db = null;

  function requireDb() {
    if (!db) throw new Error('CharacterStore IndexedDB is not open; call init() first');
    return db;
  }

  return {
    backend: 'indexeddb',

    open() {
      if (db) return Promise.resolve();
      return new Promise((resolve, reject) => {
        const req = globalThis.indexedDB.open(dbName, DB_VERSION);
        req.onupgradeneeded = () => {
          const database = req.result;
          if (!database.objectStoreNames.contains(CHARACTER_STORE_NAMES.CHARACTERS)) {
            const charStore = database.createObjectStore(CHARACTER_STORE_NAMES.CHARACTERS, {
              keyPath: 'id'
            });
            charStore.createIndex('createdAt', 'createdAt', { unique: false });
          }
          if (!database.objectStoreNames.contains(CHARACTER_STORE_NAMES.CHARACTER_ASSETS)) {
            const assetStore = database.createObjectStore(CHARACTER_STORE_NAMES.CHARACTER_ASSETS, {
              keyPath: 'assetKey'
            });
            assetStore.createIndex('characterId', 'characterId', { unique: false });
          }
          if (!database.objectStoreNames.contains(CHARACTER_STORE_NAMES.META)) {
            database.createObjectStore(CHARACTER_STORE_NAMES.META, { keyPath: 'key' });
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
        req.onerror = () => reject(req.error || new Error('Failed to open CharacterStore IndexedDB'));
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

    getAllCharacters() {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTERS], 'readonly', (stores, setResult, fail) => {
        const req = stores[CHARACTER_STORE_NAMES.CHARACTERS].getAll();
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || []);
      });
    },

    getCharacter(id) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTERS], 'readonly', (stores, setResult, fail) => {
        const req = stores[CHARACTER_STORE_NAMES.CHARACTERS].get(id);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    putCharacter(record) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTERS], 'readwrite', (stores, setResult) => {
        stores[CHARACTER_STORE_NAMES.CHARACTERS].put(deepClone(record));
        setResult(deepClone(record));
      });
    },

    deleteCharacterAndAssets(id) {
      const database = requireDb();
      return runIdbTransaction(
        database,
        [CHARACTER_STORE_NAMES.CHARACTERS, CHARACTER_STORE_NAMES.CHARACTER_ASSETS],
        'readwrite',
        (stores, setResult, fail) => {
          const getReq = stores[CHARACTER_STORE_NAMES.CHARACTERS].get(id);
          getReq.onerror = () => fail(getReq.error);
          getReq.onsuccess = () => {
            const existed = Boolean(getReq.result);
            stores[CHARACTER_STORE_NAMES.CHARACTERS].delete(id);
            const idx = stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].index('characterId');
            const assetReq = idx.getAllKeys(id);
            assetReq.onerror = () => fail(assetReq.error);
            assetReq.onsuccess = () => {
              for (const key of assetReq.result || []) {
                stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].delete(key);
              }
              setResult(existed);
            };
          };
        }
      );
    },

    putAsset(record) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTER_ASSETS], 'readwrite', (stores, setResult) => {
        stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].put(record);
        setResult(true);
      });
    },

    getAsset(assetKey) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTER_ASSETS], 'readonly', (stores, setResult, fail) => {
        const req = stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].get(assetKey);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result || null);
      });
    },

    deleteAsset(assetKey) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.CHARACTER_ASSETS], 'readwrite', (stores, setResult, fail) => {
        const getReq = stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].get(assetKey);
        getReq.onerror = () => fail(getReq.error);
        getReq.onsuccess = () => {
          const existed = Boolean(getReq.result);
          stores[CHARACTER_STORE_NAMES.CHARACTER_ASSETS].delete(assetKey);
          setResult(existed);
        };
      });
    },

    getMeta(key) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.META], 'readonly', (stores, setResult, fail) => {
        const req = stores[CHARACTER_STORE_NAMES.META].get(key);
        req.onerror = () => fail(req.error);
        req.onsuccess = () => setResult(req.result ? req.result.value : null);
      });
    },

    putMeta(key, value) {
      const database = requireDb();
      return runIdbTransaction(database, [CHARACTER_STORE_NAMES.META], 'readwrite', (stores, setResult) => {
        stores[CHARACTER_STORE_NAMES.META].put({ key, value, updatedAt: Date.now() });
        setResult(true);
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
// Public Store Facade
// ---------------------------------------------------------------------------

export function createCharacterStore({ dbName = 'xiaotao_v4_characters_db' } = {}) {
  const engine =
    typeof globalThis.indexedDB !== 'undefined' && globalThis.indexedDB
      ? createIndexedDbCharacterEngine(dbName)
      : createInMemoryCharacterEngine();

  let initialized = false;
  let initPromise = null;

  async function init() {
    if (initialized) return;
    if (!initPromise) {
      initPromise = (async () => {
        await engine.open();
        const existing = await engine.getAllCharacters();
        if (existing.length === 0) {
          const xiaotao = createXiaotaoPresetCharacter();
          await engine.putCharacter(xiaotao);
          await engine.putMeta('activeCharacterId', xiaotao.id);
        } else {
          const activeId = await engine.getMeta('activeCharacterId');
          const hasActive = existing.some((c) => c.id === activeId);
          if (!hasActive) {
            const preferred = existing.find((c) => c.id === DEFAULT_CHARACTER_ID) || existing[0];
            await engine.putMeta('activeCharacterId', preferred.id);
          }
        }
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

  async function listCharacters() {
    await ensureInit();
    const list = await engine.getAllCharacters();
    return list.sort((a, b) => {
      if (a.id === DEFAULT_CHARACTER_ID && b.id !== DEFAULT_CHARACTER_ID) return -1;
      if (b.id === DEFAULT_CHARACTER_ID && a.id !== DEFAULT_CHARACTER_ID) return 1;
      return (a.createdAt || 0) - (b.createdAt || 0);
    });
  }

  async function getCharacter(id) {
    await ensureInit();
    if (typeof id !== 'string' || !id.trim()) return null;
    return engine.getCharacter(id.trim());
  }

  async function getActiveCharacterId() {
    await ensureInit();
    const stored = await engine.getMeta('activeCharacterId');
    if (typeof stored === 'string' && stored.trim()) {
      const exists = await engine.getCharacter(stored.trim());
      if (exists) return exists.id;
    }
    const list = await listCharacters();
    if (list.length > 0) {
      await engine.putMeta('activeCharacterId', list[0].id);
      return list[0].id;
    }
    return null;
  }

  async function setActiveCharacterId(id) {
    await ensureInit();
    const targetId = typeof id === 'string' ? id.trim() : '';
    if (!targetId) {
      throw new Error('切换角色失败：角色 ID 不能为空');
    }
    const exists = await engine.getCharacter(targetId);
    if (!exists) {
      throw new Error(`切换角色失败：找不到角色 "${targetId}"`);
    }
    await engine.putMeta('activeCharacterId', targetId);
    return targetId;
  }

  async function saveCharacter(profile) {
    await ensureInit();
    if (!isPlainObject(profile)) {
      throw new Error('保存角色失败：profile 必须是对象');
    }
    const existing =
      typeof profile.id === 'string' && profile.id.trim()
        ? await engine.getCharacter(profile.id.trim())
        : null;

    const merged = existing
      ? {
          ...existing,
          ...profile,
          id: existing.id,
          createdAt: existing.createdAt
        }
      : profile;

    const preserveExactSystemPrompt =
      merged.id === DEFAULT_CHARACTER_ID && merged.systemPrompt === SYSTEM_PROMPT;

    const normalized = normalizeCharacterProfile(merged, { preserveExactSystemPrompt });
    const saved = await engine.putCharacter(normalized);

    const activeId = await engine.getMeta('activeCharacterId');
    if (!activeId) {
      await engine.putMeta('activeCharacterId', saved.id);
    }
    return saved;
  }

  async function deleteCharacter(id) {
    await ensureInit();
    const targetId = typeof id === 'string' ? id.trim() : '';
    if (!targetId) {
      throw new Error('删除角色失败：角色 ID 不能为空');
    }
    const all = await listCharacters();
    const target = all.find((c) => c.id === targetId);
    if (!target) {
      throw new Error(`删除角色失败：找不到角色 "${targetId}"`);
    }
    if (all.length <= 1) {
      throw new Error('无法删除最后一个角色：系统至少需要保留 1 个可用角色');
    }

    await engine.deleteCharacterAndAssets(targetId);
    const remaining = all.filter((c) => c.id !== targetId);
    let activeId = await engine.getMeta('activeCharacterId');
    if (activeId === targetId) {
      activeId = remaining[0].id;
      await engine.putMeta('activeCharacterId', activeId);
    }

    return {
      ok: true,
      deletedId: targetId,
      activeCharacterId: activeId,
      remainingCount: remaining.length
    };
  }

  async function importCharacterCard(rawJson) {
    await ensureInit();
    const parsed = parseSillyTavernCardV2(rawJson);
    // Avoid overwriting existing character ID on fresh import unless explicitly matched
    const collision = await engine.getCharacter(parsed.id);
    if (collision) {
      parsed.id = createId('char');
    }
    return saveCharacter(parsed);
  }

  async function saveCharacterAsset(charId, kind, dataUrlOrBlob, meta = {}) {
    await ensureInit();
    const cid = typeof charId === 'string' ? charId.trim() : '';
    const k = typeof kind === 'string' ? kind.trim() : '';
    if (!cid || !k) {
      throw new Error('保存角色资产失败：charId 与 kind 不能为空');
    }
    if (dataUrlOrBlob === null || dataUrlOrBlob === undefined) {
      throw new Error('保存角色资产失败：资产内容不能为空');
    }

    const now = Date.now();
    const record = {
      assetKey: makeAssetKey(cid, k),
      characterId: cid,
      kind: k,
      data: dataUrlOrBlob,
      mimeType: inferMimeType(dataUrlOrBlob, k, meta?.mimeType),
      fileName: typeof meta?.fileName === 'string' ? meta.fileName : '',
      size: measureAssetSize(dataUrlOrBlob),
      updatedAt: now
    };
    await engine.putAsset(record);
    return {
      characterId: record.characterId,
      kind: record.kind,
      mimeType: record.mimeType,
      fileName: record.fileName,
      size: record.size,
      updatedAt: record.updatedAt
    };
  }

  async function getCharacterAsset(charId, kind) {
    await ensureInit();
    const cid = typeof charId === 'string' ? charId.trim() : '';
    const k = typeof kind === 'string' ? kind.trim() : '';
    if (!cid || !k) return null;
    const rec = await engine.getAsset(makeAssetKey(cid, k));
    if (!rec) return null;
    return {
      characterId: rec.characterId,
      kind: rec.kind,
      data: rec.data,
      mimeType: rec.mimeType,
      fileName: rec.fileName,
      size: rec.size,
      updatedAt: rec.updatedAt
    };
  }

  async function deleteCharacterAsset(charId, kind) {
    await ensureInit();
    const cid = typeof charId === 'string' ? charId.trim() : '';
    const k = typeof kind === 'string' ? kind.trim() : '';
    if (!cid || !k) return { ok: false, deleted: false };
    const deleted = await engine.deleteAsset(makeAssetKey(cid, k));
    return { ok: true, deleted: Boolean(deleted) };
  }

  async function clearAll() {
    await ensureInit();
    await engine.clearAll();
    initialized = false;
  }

  async function close() {
    await engine.close();
    initialized = false;
  }

  return {
    backend: engine.backend,
    init,
    close,
    listCharacters,
    getCharacter,
    getActiveCharacterId,
    setActiveCharacterId,
    saveCharacter,
    deleteCharacter,
    importCharacterCard,
    saveCharacterAsset,
    getCharacterAsset,
    deleteCharacterAsset,
    clearAll
  };
}
