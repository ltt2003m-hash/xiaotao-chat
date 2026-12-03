// Direct-entry URL deep-link router for Companion Engine V4 Sprint 2.
// Supports `?char=<idOrName>&action=focus|sleep|checkin` (+ optional `minutes`, `task`).
// Pure native ES Module compatible with modern browsers and Node 22.

import { resolveCharacterActivity } from './characterStore.js';

export const DEEP_LINK_ACTIONS = Object.freeze({
  FOCUS: 'focus',
  SLEEP: 'sleep',
  CHECKIN: 'checkin'
});

export const VALID_DEEP_LINK_ACTIONS = Object.freeze(Object.values(DEEP_LINK_ACTIONS));

const VALID_ACTION_SET = new Set(VALID_DEEP_LINK_ACTIONS);

/**
 * Parse search string (e.g. "?char=char_xiaotao&action=focus&minutes=50") or full URL.
 */
export function parseDeepLinkParams(searchOrUrl = '') {
  const raw = typeof searchOrUrl === 'string' ? searchOrUrl.trim() : '';
  if (!raw) {
    return {
      charQuery: '',
      action: null,
      minutes: null,
      task: '',
      mode: null,
      scene: '',
      hasDeepLink: false
    };
  }

  let queryString = raw;
  if (/^https?:\/\//i.test(raw)) {
    try {
      queryString = new URL(raw).search;
    } catch {
      queryString = '';
    }
  } else if (raw.includes('?') && !raw.startsWith('?')) {
    queryString = raw.slice(raw.indexOf('?'));
  }

  let params;
  try {
    params = new URLSearchParams(queryString);
  } catch {
    return {
      charQuery: '',
      action: null,
      minutes: null,
      task: '',
      mode: null,
      scene: '',
      hasDeepLink: false
    };
  }

  const charQuery = (params.get('char') || params.get('character') || '').trim();
  const rawAction = (params.get('action') || '').trim().toLowerCase();
  const action = VALID_ACTION_SET.has(rawAction) ? rawAction : null;

  const rawMin = params.get('minutes') || params.get('min') || '';
  const parsedMin = rawMin ? Number.parseInt(rawMin, 10) : NaN;
  const minutes = Number.isFinite(parsedMin) && parsedMin > 0 && parsedMin <= 180 ? parsedMin : null;

  const task = (params.get('task') || '').trim().slice(0, 60);
  const mode = (params.get('mode') || '').trim().toLowerCase() || null;
  const scene = (params.get('scene') || '').trim();

  return {
    charQuery,
    action,
    minutes,
    task,
    mode,
    scene,
    hasDeepLink: Boolean(charQuery || action)
  };
}

/**
 * Resolve a `?char=` query against the local character roster by exact id,
 * case-insensitive id, exact name, or case-insensitive name.
 */
export function resolveDeepLinkCharacter(characters = [], charQuery = '', fallbackId = null) {
  const list = Array.isArray(characters) ? characters.filter(Boolean) : [];
  if (list.length === 0) return null;

  const query = typeof charQuery === 'string' ? charQuery.trim() : '';
  if (query) {
    const exactId = list.find((c) => c.id === query);
    if (exactId) return exactId;

    const lower = query.toLowerCase();
    const ciId = list.find((c) => typeof c.id === 'string' && c.id.toLowerCase() === lower);
    if (ciId) return ciId;

    const exactName = list.find((c) => typeof c.name === 'string' && c.name.trim() === query);
    if (exactName) return exactName;

    const ciName = list.find((c) => typeof c.name === 'string' && c.name.trim().toLowerCase() === lower);
    if (ciName) return ciName;
  }

  if (fallbackId) {
    const fb = list.find((c) => c.id === fallbackId);
    if (fb) return fb;
  }
  return list[0];
}

/**
 * Build a warm, period-aware daily check-in payload for `?action=checkin`.
 */
export function buildCheckinGreeting(character, now = new Date()) {
  const charName = character?.name || '小涛';
  const activity = resolveCharacterActivity(character, now);
  const dateObj = now instanceof Date ? now : new Date(now);
  const hour = dateObj.getHours();

  let greetingLine = '';
  let quickReplies = [];

  if (hour >= 5 && hour < 11) {
    greetingLine = `早安，你来打卡啦。${activity.activity}，今天精神怎么样，吃早饭了吗？`;
    quickReplies = ['刚醒，准备开始今天', '已经忙起来了，打个招呼', '有点困，需要一点鼓励'];
  } else if (hour >= 11 && hour < 18) {
    greetingLine = `来了就好。${activity.activity}，手头的事忙得顺手吗，记得喝口水歇一歇。`;
    quickReplies = ['今天状态还不错', '有点累，想歇五分钟', '准备开一轮专注番茄钟'];
  } else if (hour >= 18 && hour < 23) {
    greetingLine = `晚上好，辛苦一天啦。${activity.activity}，今晚想聊点轻松的，还是安静待会儿？`;
    quickReplies = ['今天发生了一件趣事', '累了一天，求抱抱安慰', '一会儿想陪我早点睡'];
  } else {
    greetingLine = `这么晚还没睡呀。${activity.activity}，先别绷着了，和我说说话或者开启伴眠吧。`;
    quickReplies = ['睡不着，想聊两句', '刚收工，报个平安', '准备开启深夜伴眠了'];
  }

  return {
    characterId: character?.id || 'char_xiaotao',
    characterName: charName,
    periodLabel: activity.periodLabel,
    activityText: activity.activity,
    title: `${activity.periodLabel}打卡`,
    message: greetingLine,
    quickReplies,
    ts: dateObj.getTime()
  };
}

/**
 * Build a compact direct-entry URL for `?char=&action=`.
 */
export function buildDeepLinkUrl({
  baseHref = 'https://ltt2003m-hash.github.io/xiaotao-chat/',
  charId = '',
  action = '',
  minutes = null
} = {}) {
  const safeBase = typeof baseHref === 'string' && baseHref.trim()
    ? baseHref.trim()
    : 'https://ltt2003m-hash.github.io/xiaotao-chat/';
  const u = new URL(safeBase);
  u.search = '';
  u.hash = '';

  const cleanChar = typeof charId === 'string' ? charId.trim() : '';
  const cleanAction = typeof action === 'string' ? action.trim().toLowerCase() : '';

  if (cleanChar) {
    u.searchParams.set('char', cleanChar);
  }
  if (VALID_ACTION_SET.has(cleanAction)) {
    u.searchParams.set('action', cleanAction);
  }
  if (Number.isFinite(Number(minutes)) && Number(minutes) > 0) {
    u.searchParams.set('minutes', String(Math.round(Number(minutes))));
  }

  return u.toString();
}
