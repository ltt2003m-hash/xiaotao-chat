// One-Click Offline Interactive Demo & Zero-Key Showcase Engine (P0 #3b).
// Pure ES Module — zero DOM globals; strictly preserves SafetyGuardrail pre-LLM precedence.

import { evaluateUserInputSafety } from './safetyGuardrail.js';
import { createMoodTagStreamParser } from '../adapters/modelAdapter.js';
import { mapMoodToAction } from '../config/scenes.js';
import { EVENT_TYPES, createEvent } from './events.js';

export const OFFLINE_DEMO_BEATS = Object.freeze({
  IDLE: 0,
  CHOREOGRAPHY: 1,   // Beat 1: multi-emotion inline stream + voice + synthetic lip-sync
  MEMORY_CAPTURE: 2, // Beat 2: 3 tappable reply chips -> real extractHeuristicCandidates -> 1-Tap Hermes card
  DREAMING: 3,       // Beat 3: 1-tap 「让 TA 睡一觉（Dreaming）」 -> real runDreamConsolidation + dream_note + undo
  FREE_CHAT: 4       // Beat 4: ongoing context-aware offline chat + header badge upgrade
});

const CANONICAL_MOOD_TAG_RE = /^\[mood:(?:idle|towel|soft)(?:,expr:(?:neutral|gentle|proud|blush|sleepy|care))?\]$/;

/**
 * Normalize shorthand demo tags like [mood:blush] -> [mood:towel,expr:blush]
 * and strip any unrecognized/malformed [mood:...] tags before feeding
 * createMoodTagStreamParser() so raw protocol tags NEVER leak into rendered text.
 */
export function normalizeDemoMoodShorthand(rawText) {
  if (typeof rawText !== 'string') return '';
  return rawText
    .replace(/\[mood:\s*blush\s*\]/gi, '[mood:towel,expr:blush]')
    .replace(/\[mood:\s*proud\s*\]/gi, '[mood:towel,expr:proud]')
    .replace(/\[mood:\s*gentle\s*\]/gi, '[mood:soft,expr:gentle]')
    .replace(
      /\[mood:\s*(idle|towel|soft)\s*(?:,\s*expr:\s*(neutral|gentle|proud|blush|sleepy|care)\s*)?\]/gi,
      (_m, mood, expr) => {
        const m = String(mood).toLowerCase();
        return expr ? `[mood:${m},expr:${String(expr).toLowerCase()}]` : `[mood:${m}]`;
      }
    )
    .replace(/\[mood:[^\]]*(?:\] ?|$)/gi, (match) => {
      const trimmed = match.trimEnd();
      if (CANONICAL_MOOD_TAG_RE.test(trimmed)) {
        return match;
      }
      return '';
    });
}

/**
 * 3 curated tappable reply chips verified to trigger real `extractHeuristicCandidates()` rules
 * in `src/core/hermesMemory.js` so Beat 2 pops an authentic 1-Tap Hermes Memory Card.
 */
export function getOfflineDemoReplyChips(character = null) {
  const name = character?.name || '小涛';
  return [
    {
      id: 'chip_diet',
      label: '我不吃香菜',
      text: `我不吃香菜，${name}帮我记一下好不好？`,
      hint: '触发 1-Tap 忌口记忆'
    },
    {
      id: 'chip_drink',
      label: '加班累了想喝姜茶',
      text: '今天加班好累，我最喜欢喝热乎乎的姜茶了',
      hint: '触发 1-Tap 偏好记忆'
    },
    {
      id: 'chip_plan',
      label: '明天要早起汇报',
      text: '明天要早起赶项目汇报，今晚想早点歇会儿',
      hint: '触发 1-Tap 近期日程'
    }
  ];
}

/**
 * Beat 1: Multi-emotion inline choreography transitioning through
 * [mood:towel,expr:proud] -> [mood:towel,expr:blush] -> [mood:soft,expr:gentle].
 */
export function buildBeat1ChoreographyScript(character = null) {
  const id = character?.id || 'char_xiaotao';
  const charName = character?.name || '小涛';
  const addr = character?.userAddress || '你';

  if (id === 'char_xiaotao') {
    return (
      '[mood:towel,expr:proud] 站住，先别急着换鞋——外面雨气这么重，披风似的把烘热的干毛巾往你肩上一搭，不准躲。' +
      '[mood:towel,expr:blush] 咳……我才不是特意在玄关干等了半个钟头，只是顺路来看看灶上的排骨汤开了没有。' +
      '[mood:soft,expr:gentle] 好了，坐下喘口气吧。今天累坏了吧？跟我说说你平时的小偏好，或者今晚想做什么，我都替你记着。'
    );
  }

  return (
    `[mood:towel,expr:proud] 欢迎回来，${addr}——我是${charName}，屋里的灯我已经提前给你调成最舒服的亮度了。` +
    '[mood:towel,expr:blush] 嗯……其实刚才一直悄悄留意着门口的动静，生怕你忙起来忘了休息。' +
    '[mood:soft,expr:gentle] 坐下来歇一会儿吧。告诉我一个你的小习惯或者明天的安排，我会认真记进我们的专属档案里。'
  );
}

function extractConfirmedFacts(memoryDocs = {}) {
  const lines = [];
  const collect = (md) => {
    if (typeof md !== 'string') return;
    for (const raw of md.split(/\r?\n/)) {
      const cleaned = raw.replace(/^[-*•\s]+/, '').trim();
      if (cleaned && cleaned.length >= 2) {
        lines.push(cleaned);
      }
    }
  };
  collect(memoryDocs?.userMd);
  collect(memoryDocs?.memoryMd);
  return lines;
}

const GENERAL_FALLBACK_LINES = [
  (name, addr) =>
    `[mood:towel,expr:proud] 听你这么一说，${name}心里就有数了。` +
    `[mood:soft,expr:gentle] 别给自己太紧的弦，${addr}有什么想法随时跟我唠，离线体验里我也稳稳接得住。`,
  (name, addr) =>
    `[mood:towel,expr:blush] 嘿，${addr}特意跟我分享这个，我可得认真记在心上。` +
    `[mood:soft,expr:gentle] 屋里暖着呢，想继续聊聊日常、或者点右上角接入你自己的大模型都行。`,
  (name, addr) =>
    `[mood:soft,expr:gentle] 嗯，我在听呢，${addr}慢慢说就好。` +
    `[mood:towel,expr:proud] 有我在边上陪着，这会儿就先让自己松快一点。`
];

/**
 * Context-aware offline responder with STRICT pre-LLM SafetyGuardrail precedence.
 */
export function generateOfflineReply({
  text = '',
  character = null,
  memoryDocs = {},
  recentMessages = [],
  beat = OFFLINE_DEMO_BEATS.FREE_CHAT
} = {}) {
  const cleaned = String(text || '').trim();

  // 1. STRICT Pre-LLM SafetyGuardrail precedence — ALWAYS evaluated first
  const safety = evaluateUserInputSafety(cleaned);
  if (safety.triggered) {
    return {
      safetyTriggered: true,
      safety,
      scriptedText: '',
      nextBeat: beat
    };
  }

  const charName = character?.name || '小涛';
  const addr = character?.userAddress || '你';
  const facts = extractConfirmedFacts(memoryDocs);
  const nextBeat = beat <= OFFLINE_DEMO_BEATS.MEMORY_CAPTURE ? OFFLINE_DEMO_BEATS.DREAMING : beat;

  let scriptedText = '';

  // Memory recall query: prove live continuity by citing confirmed facts from Hermes docs
  if (/(记得|记住|还记得|知道我|我喜欢什么|我不吃什么|档案里)/.test(cleaned)) {
    if (facts.length > 0) {
      const cited = facts.slice(0, 3).map((f) => `「${f}」`).join('、');
      scriptedText =
        `[mood:towel,expr:proud] 那当然记得清清楚楚——你的专属档案里正写着呢：${cited}。` +
        `[mood:soft,expr:gentle] 这些都是${addr}亲口告诉我的，点开「记忆与梦境」还能随时编辑或让我睡一觉帮你整理。`;
    } else {
      scriptedText =
        `[mood:towel,expr:blush] 档案本子刚翻开崭新的一页呢，还没来得及写满。` +
        `[mood:soft,expr:gentle] ${addr}告诉我一句你的小忌口或喜欢喝的东西，下面立刻会弹出 1-Tap 记忆卡片让我记牢。`;
    }
  } else if (/(不吃|忌口|过敏|香菜|喜欢|爱喝|姜茶|咖啡|奶茶|偏爱)/.test(cleaned)) {
    scriptedText =
      `[mood:towel,expr:proud] 收到，这一条我先用红笔圈在心里了！下次做饭倒茶绝对按${addr}的口味来。` +
      `[mood:soft,expr:gentle] 下面刚弹出了 1-Tap 记忆卡片，轻点一下「记住」，这条偏好就会真正写进我的本机常驻档案里。`;
  } else if (/(累|加班|困|熬夜|睡|早起|汇报|开会|压力|辛苦)/.test(cleaned)) {
    scriptedText =
      `[mood:towel,expr:blush] 辛苦一整天了，先别硬撑着盯屏幕啦，过来靠一会儿。` +
      `[mood:soft,expr:gentle] 明天要紧的事我替${addr}记挂着，今晚就放缓呼吸早点歇息；顺手也可以让我睡一觉做次 Dreaming 记忆整理。`;
  } else if (/(你好|在吗|嗨|hello|hi|谢谢|喜欢你|辛苦了)/i.test(cleaned)) {
    scriptedText =
      `[mood:towel,expr:blush] 一直都在呢，听见你喊我我就立马把注意力转过来了。` +
      `[mood:soft,expr:gentle] ${addr}今天过得顺心吗？想聊什么都可以直接跟我说。`;
  } else {
    const idx = (Array.isArray(recentMessages) ? recentMessages.length : 0) % GENERAL_FALLBACK_LINES.length;
    const baseReply = GENERAL_FALLBACK_LINES[idx](charName, addr);
    if (facts.length > 0 && idx === 0) {
      scriptedText = `${baseReply}（顺带一提，我还记着「${facts[0]}」呢。）`;
    } else {
      scriptedText = baseReply;
    }
  }

  return {
    safetyTriggered: false,
    safety,
    scriptedText: normalizeDemoMoodShorthand(scriptedText),
    nextBeat
  };
}

function splitPlainIntoPhrases(segment, maxPhraseChars = 13) {
  const chars = Array.from(segment);
  if (chars.length === 0) return [];
  const phrases = [];
  let buf = '';
  let bufLen = 0;

  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    buf += ch;
    bufLen += 1;
    const isBreakPunct = /[，。！？!?,;；：…—\n]/.test(ch);
    const nextIsSamePunct = i + 1 < chars.length && /[，。！？!?,;；：…—”’」』）】]/.test(chars[i + 1]);
    if ((isBreakPunct && !nextIsSamePunct && bufLen >= 6) || bufLen >= maxPhraseChars) {
      phrases.push(buf);
      buf = '';
      bufLen = 0;
    }
  }
  if (buf) {
    if (phrases.length > 0 && bufLen <= 3) {
      phrases[phrases.length - 1] += buf;
    } else {
      phrases.push(buf);
    }
  }
  return phrases;
}

function tokenizeForStream(rawScript) {
  const normalized = normalizeDemoMoodShorthand(rawScript);
  const tokens = [];
  let pendingTag = '';
  let i = 0;
  while (i < normalized.length) {
    if (normalized[i] === '[' && normalized.startsWith('[mood:', i)) {
      const closeIdx = normalized.indexOf(']', i);
      if (closeIdx > i && closeIdx - i <= 40) {
        const tag = normalized.slice(i, closeIdx + 1);
        if (CANONICAL_MOOD_TAG_RE.test(tag)) {
          pendingTag += tag;
          i = closeIdx + 1;
          continue;
        }
      }
    }
    const nextMood = normalized.indexOf('[mood:', i + (normalized[i] === '[' ? 1 : 0));
    const segmentEnd = Math.max(i + 1, nextMood === -1 ? normalized.length : nextMood);
    const phrases = splitPlainIntoPhrases(normalized.slice(i, segmentEnd), 13);
    for (let p = 0; p < phrases.length; p += 1) {
      if (p === 0 && pendingTag) {
        tokens.push(`${pendingTag}${phrases[p]}`);
        pendingTag = '';
      } else {
        tokens.push(phrases[p]);
      }
    }
    i = segmentEnd;
  }
  if (pendingTag) {
    tokens.push(pendingTag);
  }
  return tokens;
}

/**
 * Stateful offline demo controller with streaming mood-tag choreography and <5ms AbortSignal stop.
 */
export function createOfflineDemoEngine({ character = null } = {}) {
  let active = false;
  let beat = OFFLINE_DEMO_BEATS.IDLE;
  let currentChar = character;

  function start(characterOverride = null) {
    if (characterOverride) currentChar = characterOverride;
    active = true;
    beat = OFFLINE_DEMO_BEATS.CHOREOGRAPHY;
    return {
      beat,
      rawScript: buildBeat1ChoreographyScript(currentChar),
      chips: getOfflineDemoReplyChips(currentChar)
    };
  }

  function advanceToMemoryCapture() {
    if (!active) return beat;
    beat = OFFLINE_DEMO_BEATS.MEMORY_CAPTURE;
    return beat;
  }

  function advanceToDreaming() {
    if (!active) return beat;
    beat = OFFLINE_DEMO_BEATS.DREAMING;
    return beat;
  }

  function markDreamCompleted() {
    if (!active) return beat;
    beat = OFFLINE_DEMO_BEATS.FREE_CHAT;
    return beat;
  }

  function stop() {
    active = false;
    beat = OFFLINE_DEMO_BEATS.IDLE;
  }

  function getState() {
    return {
      active,
      beat,
      chips: getOfflineDemoReplyChips(currentChar)
    };
  }

  function streamScript({
    rawScript,
    runId = 'demo_run',
    sessionId = 'offline_demo',
    signal = null,
    chunkDelayMs = 24,
    onAction = () => {},
    onChunk = () => {},
    onDone = () => {},
    onAborted = () => {}
  } = {}) {
    return new Promise((resolve) => {
      if (signal?.aborted) {
        try {
          onAborted(
            createEvent({
              type: EVENT_TYPES.MODEL_ABORTED,
              sessionId,
              runId,
              payload: { reason: 'aborted' }
            })
          );
        } catch {}
        resolve({ ok: false, aborted: true, text: '' });
        return;
      }

      const parser = createMoodTagStreamParser();
      const tokens = tokenizeForStream(rawScript || '');
      let fullText = '';
      let lastMood = 'idle';
      let lastExpr = null;
      let timerId = null;
      let settled = false;

      const cleanupAbort = () => {
        if (signal && typeof signal.removeEventListener === 'function') {
          try {
            signal.removeEventListener('abort', handleAbort);
          } catch {}
        }
      };

      const handleAbort = () => {
        if (settled) return;
        settled = true;
        if (timerId !== null) {
          clearTimeout(timerId);
          timerId = null;
        }
        cleanupAbort();
        try {
          onAborted(
            createEvent({
              type: EVENT_TYPES.MODEL_ABORTED,
              sessionId,
              runId,
              payload: { reason: 'user_abort' }
            })
          );
        } catch {}
        resolve({ ok: false, aborted: true, text: fullText });
      };

      if (signal && typeof signal.addEventListener === 'function') {
        signal.addEventListener('abort', handleAbort, { once: true });
      }

      const emitParsed = ({ moodEvents, textDelta }) => {
        if (settled) return;
        for (const m of moodEvents) {
          lastMood = m.mood || lastMood;
          if (m.expr) lastExpr = m.expr;
          const actionId = mapMoodToAction(lastMood);
          try {
            onAction(
              createEvent({
                type: EVENT_TYPES.MODEL_ACTION,
                sessionId,
                runId,
                actionId,
                payload: {
                  mood: lastMood,
                  action: actionId,
                  expr: m.expr || null
                }
              })
            );
          } catch {}
        }
        if (textDelta) {
          fullText += textDelta;
          try {
            onChunk(
              createEvent({
                type: EVENT_TYPES.MODEL_CHUNK,
                sessionId,
                runId,
                payload: { delta: textDelta }
              })
            );
          } catch {}
        }
      };

      const finish = () => {
        if (settled) return;
        const tail = parser.flush();
        emitParsed(tail);
        if (settled) return;
        settled = true;
        cleanupAbort();
        try {
          onDone(
            createEvent({
              type: EVENT_TYPES.MODEL_DONE,
              sessionId,
              runId,
              payload: {
                text: fullText,
                mood: lastMood,
                expr: lastExpr
              }
            })
          );
        } catch {}
        resolve({ ok: true, aborted: false, text: fullText, mood: lastMood, expr: lastExpr });
      };

      const delay = Math.max(0, Number(chunkDelayMs) || 0);
      if (delay === 0) {
        for (const tok of tokens) {
          if (settled || signal?.aborted) {
            handleAbort();
            return;
          }
          emitParsed(parser.push(tok));
        }
        finish();
        return;
      }

      let idx = 0;
      const startMs = Date.now();
      const step = () => {
        timerId = null;
        if (settled || signal?.aborted) {
          handleAbort();
          return;
        }
        const elapsed = Math.max(0, Date.now() - startMs);
        // Wall-clock catch-up: flush ALL tokens due up to elapsed / delay so slow frames
        // (e.g. software WebGL2 / SwiftShader) never stretch a 150ms stream into multi-second stalls.
        const targetIdx = Math.min(tokens.length, Math.max(idx + 1, Math.floor(elapsed / delay) + 1));
        while (idx < targetIdx) {
          if (settled || signal?.aborted) {
            handleAbort();
            return;
          }
          const tok = tokens[idx++];
          emitParsed(parser.push(tok));
          if (settled) return;
        }
        if (idx >= tokens.length) {
          finish();
          return;
        }
        const nextDueMs = idx * delay;
        const waitMs = Math.max(1, nextDueMs - Math.max(0, Date.now() - startMs));
        timerId = setTimeout(step, waitMs);
      };

      step();
    });
  }

  return {
    start,
    advanceToMemoryCapture,
    advanceToDreaming,
    markDreamCompleted,
    stop,
    getState,
    streamScript
  };
}
