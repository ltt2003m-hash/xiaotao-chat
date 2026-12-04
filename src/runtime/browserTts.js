// Browser-Direct Lightweight TTS + Synthetic Mandarin 5-Vowel Lip-Sync Engine (P0 #3a).
// Pure ES Module — zero DOM globals evaluated on import; 100% Node 22 testable.

export const VOICE_OUTPUT_STORAGE_KEY = 'companion_v4_voice_output_v1';

export const ZERO_SYNTHETIC_VISEMES = Object.freeze({
  open: 0,
  aa: 0,
  ih: 0,
  ou: 0,
  ee: 0,
  oh: 0
});

const VOWEL_KEYS = Object.freeze(['aa', 'ee', 'ih', 'oh', 'ou']);

const VOWEL_NEIGHBOR = Object.freeze({
  aa: 'oh',
  oh: 'ou',
  ou: 'oh',
  ee: 'ih',
  ih: 'ee'
});

// High-frequency conversational Mandarin character -> primary vowel nucleus map
const CJK_VOWEL_BUCKETS = Object.freeze({
  aa: '啊吧把大他她妈家茶拉怕拿发哈啦哪咱下花画话化怕打那马吗嘛加架假价查差杀沙啥傻擦洒杂咋塌塔踏答达趴爬拔罢爸八巴发法罚乏反饭方放帮忙胖旁长常场唱汤糖躺堂当党挡刚钢港抗康看开海还害孩改该概才财菜彩在再载来蓝懒男难南谈弹探但蛋淡站战占产餐惨散三山善闪暗安按案班办半板满慢漫忙盲万晚完玩弯碗',
  oh: '我哦多坐过错做说活桌热哥歌喝乐摸波破佛坡婆脖播拨薄博伯泊磨魔末莫默墨膜脱托拖妥拓朵躲夺度渡落洛络罗萝螺锣逻诺若弱作左佐座错措搓撮所索锁缩火伙货祸或获惑和河合盒何荷核禾科可克刻客课渴咳咯乐勒特色社设射涉舍折这者着车彻撤扯热惹',
  ou: '不都住路哭苦书出主五午露雨去鱼女需许序叙须徐虚居局菊举句巨具剧聚拒距趣区曲驱屈取娶去语玉育欲遇预愈域宇羽与余于娱鱼渔愚雨屋无务物误悟雾午舞武五伍户护互呼忽乎胡湖糊虎苦库裤哭枯古股鼓顾故固雇估孤姑骨谷出初除厨楚处触储入如乳辱儒主住注柱助祝筑煮属术树束数竖书舒叔熟赎鼠突图途徒涂土吐兔度独读毒堵肚杜渡木目牧幕墓募母亩某布步部补捕扑铺普谱葡蒲母福服扶符浮府抚腐父付负妇附富复副腹覆复苏素速诉肃俗宿塑粗促醋族足租祖阻组猪珠诸朱逐竹烛煮注驻筑',
  ee: '的了这呢么得给没谁黑累睡水对会回美每妹梅煤媒枚眉微危威维围唯违为位未味胃卫魏慰喂飞非肥菲废费肺沸北背备辈倍贝被悲碑杯卑配赔佩沛培陪陪雷类泪累内馁给黑很恨狠跟根肯垦恳怎门们闷盆喷本奔笨分粉份奋愤纷芬森参伸身深神审慎什甚生声升省胜圣盛剩正政整证郑争征挣睁灯等登瞪冷棱能嫩仍扔成城诚程承乘称层曾增赠风封丰峰锋蜂疯缝逢奉凤更耕梗坑恒横衡哼',
  ih: '你一里起洗米喜气记息意七西鸡机听心新信星兴行形型幸性姓醒静净镜竞敬劲近进尽紧金今斤巾筋锦仅谨亲侵钦琴勤禽青清轻倾情晴请庆顶定订丁叮盯钉听厅停庭廷挺艇宁凝拧明名鸣铭命民敏品拼贫频平评凭瓶屏萍冰兵并病柄饼林临邻淋琳磷灵凌零铃领岭令另力立丽利例历厉励粒栗沥离梨黎礼李理里鲤理你泥拟腻逆匿击极级即急疾集辑籍挤己几计记纪技季剂既继寄寂祭际济寄系细戏喜洗袭习席息熄惜溪西希稀吸析膝悉锡熙衣依医伊仪宜移遗疑乙已以椅蚁义艺议异译易疫益亿忆意溢翼'
});

const CJK_VOWEL_LOOKUP = (() => {
  const map = new Map();
  for (const [vowel, chars] of Object.entries(CJK_VOWEL_BUCKETS)) {
    for (const ch of chars) {
      if (!map.has(ch)) map.set(ch, vowel);
    }
  }
  return map;
})();

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;
const LATIN_WORD_RE = /^[A-Za-z0-9]+/;

function clampNum(val, min = 0, max = 1) {
  const n = Number(val);
  if (!Number.isFinite(n)) return min;
  if (n < min) return min;
  if (n > max) return max;
  return n;
}

function classifyCjkVowel(ch, prevVowel, sameStreak) {
  let vowel = CJK_VOWEL_LOOKUP.get(ch);
  if (!vowel) {
    const cp = ch.codePointAt(0) || 0;
    vowel = VOWEL_KEYS[cp % VOWEL_KEYS.length];
  }
  if (vowel === prevVowel && sameStreak >= 2) {
    vowel = VOWEL_NEIGHBOR[vowel] || 'aa';
  }
  return vowel;
}

function classifyLatinSyllableVowel(chunk) {
  const lower = String(chunk || '').toLowerCase();
  if (lower.includes('a')) return 'aa';
  if (lower.includes('o')) return 'oh';
  if (lower.includes('u') || lower.includes('w')) return 'ou';
  if (lower.includes('i') || lower.includes('y')) return 'ih';
  if (lower.includes('e')) return 'ee';
  return 'aa';
}

function getPauseDurationMs(ch, rate) {
  if (ch === '…' || ch === '—') return 420 / rate;
  if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '\n') {
    return 320 / rate;
  }
  if (ch === '；' || ch === ';') return 220 / rate;
  if (ch === '，' || ch === ',' || ch === '、' || ch === '：' || ch === ':') {
    return 160 / rate;
  }
  return 0;
}

function splitLongChunk(text, maxChunkChars) {
  const trimmed = String(text || '').trim();
  if (!trimmed) return [];
  const chars = Array.from(trimmed);
  if (chars.length <= maxChunkChars) return [trimmed];

  // Try sub-splitting on clause punctuation first
  const clauseParts = [];
  let buf = '';
  for (const ch of chars) {
    buf += ch;
    if (/[，,；;：:、]/.test(ch)) {
      if (buf.trim()) clauseParts.push(buf.trim());
      buf = '';
    }
  }
  if (buf.trim()) clauseParts.push(buf.trim());

  // Re-pack clause parts greedily up to maxChunkChars, hard-splitting any single huge clause safely
  const out = [];
  let acc = '';
  for (const part of clauseParts) {
    const partLen = Array.from(part).length;
    if (partLen > maxChunkChars) {
      if (acc) {
        out.push(acc);
        acc = '';
      }
      const pChars = Array.from(part);
      for (let i = 0; i < pChars.length; i += maxChunkChars) {
        const piece = pChars.slice(i, i + maxChunkChars).join('').trim();
        if (piece) out.push(piece);
      }
      continue;
    }
    const accLen = Array.from(acc).length;
    if (acc && accLen + partLen > maxChunkChars) {
      out.push(acc);
      acc = part;
    } else {
      acc = acc ? `${acc}${part}` : part;
    }
  }
  if (acc) out.push(acc);
  return out;
}

/**
 * Strip inline `[mood:...]` protocol tags in a single strictly O(N) pass (zero regex backtracking).
 */
function stripMoodTagsLinear(input) {
  if (typeof input !== 'string' || !input) return '';
  const lower = input.toLowerCase();
  let out = '';
  let i = 0;
  while (i < input.length) {
    const start = lower.indexOf('[mood:', i);
    if (start === -1) {
      out += input.slice(i);
      break;
    }
    if (start > i) {
      out += input.slice(i, start);
    }
    const close = input.indexOf(']', start + 6);
    if (close === -1) {
      // Unclosed trailing [mood:... tag: drop cleanly to end of string
      break;
    }
    i = close + 1;
  }
  return out;
}

/**
 * Split text into speech-friendly sentences to prevent Chrome ~15s speechSynthesis stalls
 * and enable low-latency first-sentence TTS output.
 */
export function splitIntoSpeechSentences(text, { maxChunkChars = 48 } = {}) {
  if (typeof text !== 'string') return [];
  const limit = Math.max(12, Math.min(240, Math.floor(Number(maxChunkChars) || 48)));
  const cleaned = stripMoodTagsLinear(text)
    .replace(/\r\n/g, '\n')
    .replace(/[ \t]+/g, ' ')
    .trim();

  if (!cleaned) return [];

  const rawSentences = [];
  let current = '';
  const chars = Array.from(cleaned);
  for (let i = 0; i < chars.length; i += 1) {
    const ch = chars[i];
    current += ch;
    if (/[。！？!?…\n]/.test(ch)) {
      // Absorb trailing repeated terminators or closing quotes (e.g. ？！ / 。」 / ！”)
      while (i + 1 < chars.length && /[。！？!?…”’」』》）】\n]/.test(chars[i + 1])) {
        i += 1;
        current += chars[i];
      }
      const piece = current.trim();
      if (piece) rawSentences.push(piece);
      current = '';
    }
  }
  if (current.trim()) {
    rawSentences.push(current.trim());
  }

  const result = [];
  for (const sentence of rawSentences) {
    const subChunks = splitLongChunk(sentence, limit);
    for (const chunk of subChunks) {
      // Skip chunks that contain zero speakable CJK, Latin letter, or digit characters (e.g. punctuation/emoji-only)
      if (!/[\u4e00-\u9fff\u3400-\u4dbfA-Za-z0-9]/.test(chunk)) continue;
      result.push(chunk);
    }
  }
  return result;
}

/**
 * Build a deterministic Mandarin-cadence synthetic speech timeline for 5-vowel viseme lip-sync.
 */
export function buildSyntheticSpeechTimeline(text, { rate = 1.0 } = {}) {
  const safeRate = clampNum(rate, 0.6, 1.8);
  const raw = typeof text === 'string'
    ? stripMoodTagsLinear(text).trim()
    : '';

  const segments = [];
  if (!raw) {
    return { text: '', rate: safeRate, totalDurationMs: 0, segments };
  }

  let cursorMs = 0;
  let prevVowel = null;
  let sameStreak = 0;

  let i = 0;
  while (i < raw.length) {
    const ch = raw[i];
    const pauseMs = getPauseDurationMs(ch, safeRate);
    if (pauseMs > 0) {
      // Collapse consecutive identical ellipsis / dash characters
      let endIdx = i + 1;
      if (ch === '…' || ch === '—') {
        while (endIdx < raw.length && raw[endIdx] === ch) endIdx += 1;
      }
      const startMs = cursorMs;
      const endMs = cursorMs + pauseMs;
      segments.push({
        type: 'pause',
        char: raw.slice(i, endIdx),
        charIndex: i,
        startMs,
        endMs,
        durationMs: pauseMs,
        vowel: null,
        peakOpen: 0
      });
      cursorMs = endMs;
      prevVowel = null;
      sameStreak = 0;
      i = endIdx;
      continue;
    }

    if (CJK_CHAR_RE.test(ch)) {
      const cp = ch.codePointAt(0) || 0;
      const vowel = classifyCjkVowel(ch, prevVowel, sameStreak);
      sameStreak = vowel === prevVowel ? sameStreak + 1 : 1;
      prevVowel = vowel;

      // Deterministic ±12% organic prosodic variation by code point
      const jitter = 0.88 + ((cp % 25) / 24) * 0.24;
      const durationMs = (190 * jitter) / safeRate;
      const peakOpen = clampNum(0.72 + ((cp % 11) / 10) * 0.2, 0.72, 0.92);
      const startMs = cursorMs;
      const endMs = cursorMs + durationMs;
      segments.push({
        type: 'syllable',
        char: ch,
        charIndex: i,
        startMs,
        endMs,
        durationMs,
        vowel,
        peakOpen
      });
      cursorMs = endMs;
      i += 1;
      continue;
    }

    const latinMatch = LATIN_WORD_RE.exec(raw.slice(i));
    if (latinMatch) {
      const word = latinMatch[0];
      const sylCount = Math.max(1, Math.min(4, Math.ceil(word.length / 3)));
      const sliceLen = Math.max(1, Math.ceil(word.length / sylCount));
      for (let s = 0; s < sylCount; s += 1) {
        const sub = word.slice(s * sliceLen, (s + 1) * sliceLen) || word;
        let vowel = classifyLatinSyllableVowel(sub);
        if (vowel === prevVowel && sameStreak >= 2) {
          vowel = VOWEL_NEIGHBOR[vowel] || 'ee';
        }
        sameStreak = vowel === prevVowel ? sameStreak + 1 : 1;
        prevVowel = vowel;

        const durationMs = 165 / safeRate;
        const peakOpen = clampNum(0.7 + ((sub.charCodeAt(0) || 65) % 9) * 0.024, 0.7, 0.9);
        const startMs = cursorMs;
        const endMs = cursorMs + durationMs;
        segments.push({
          type: 'syllable',
          char: sub,
          charIndex: i + s * sliceLen,
          startMs,
          endMs,
          durationMs,
          vowel,
          peakOpen
        });
        cursorMs = endMs;
      }
      i += word.length;
      continue;
    }

    // Spaces or ignorable symbols
    i += 1;
  }

  return {
    text: raw,
    rate: safeRate,
    totalDurationMs: cursorMs,
    segments
  };
}

/**
 * Sample 5-vowel synthetic visemes at `elapsedMs` along a timeline.
 * Returns { open, aa, ih, ou, ee, oh } with all channels strictly in [0, 1].
 */
export function sampleSyntheticVisemesAt(timeline, elapsedMs) {
  if (
    !timeline ||
    !Array.isArray(timeline.segments) ||
    timeline.segments.length === 0 ||
    !Number.isFinite(elapsedMs) ||
    elapsedMs < 0 ||
    elapsedMs >= timeline.totalDurationMs
  ) {
    return { ...ZERO_SYNTHETIC_VISEMES };
  }

  const segs = timeline.segments;
  // Binary search for active segment
  let lo = 0;
  let hi = segs.length - 1;
  let idx = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    const s = segs[mid];
    if (elapsedMs < s.startMs) {
      hi = mid - 1;
    } else if (elapsedMs >= s.endMs) {
      lo = mid + 1;
    } else {
      idx = mid;
      break;
    }
  }

  if (idx < 0) return { ...ZERO_SYNTHETIC_VISEMES };
  const seg = segs[idx];

  if (seg.type === 'pause') {
    const localMs = elapsedMs - seg.startMs;
    if (localMs < 45 && idx > 0 && segs[idx - 1].type === 'syllable') {
      const prev = segs[idx - 1];
      const decay = 1 - localMs / 45;
      const open = clampNum(0.14 * decay * decay, 0, 1);
      const out = { open, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
      if (prev.vowel && prev.vowel in out) {
        out[prev.vowel] = clampNum(open * 0.8, 0, 1);
      }
      return out;
    }
    return { ...ZERO_SYNTHETIC_VISEMES };
  }

  const dur = Math.max(1, seg.durationMs || 1);
  const u = clampNum((elapsedMs - seg.startMs) / dur, 0, 1);
  const nextSeg = segs[idx + 1] || null;
  const endTrough = !nextSeg || nextSeg.type === 'pause' ? 0.04 : 0.18;
  const startTrough = idx === 0 || segs[idx - 1]?.type === 'pause' ? 0.06 : 0.18;
  const peak = clampNum(seg.peakOpen || 0.8, 0.5, 0.96);

  let open = 0;
  if (u < 0.2) {
    // Fast asymmetric attack (~35ms)
    const t = u / 0.2;
    const easeOut = 1 - Math.pow(1 - t, 2.2);
    open = startTrough + (peak - startTrough) * easeOut;
  } else if (u < 0.72) {
    // Articulated plateau with subtle crest modulation
    const t = (u - 0.2) / 0.52;
    open = peak * (0.94 + 0.06 * Math.sin(t * Math.PI));
  } else {
    // Consonant-dip release down to inter-syllable trough
    const t = (u - 0.72) / 0.28;
    const easeIn = t * t;
    open = peak * 0.94 + (endTrough - peak * 0.94) * easeIn;
  }

  open = clampNum(open, 0, 1);
  const out = { open, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  const primary = seg.vowel && seg.vowel in out ? seg.vowel : 'aa';
  const secondary = VOWEL_NEIGHBOR[primary] || 'oh';
  out[primary] = clampNum(open * 0.92, 0, 1);
  out[secondary] = clampNum(open * 0.22, 0, 1);
  return out;
}

/**
 * Rank browser SpeechSynthesis voices prioritizing natural Chinese voices.
 */
export function rankChineseVoices(voices = [], preferredVoiceName = '') {
  if (!Array.isArray(voices) || voices.length === 0) return null;
  const pref = typeof preferredVoiceName === 'string' ? preferredVoiceName.trim().toLowerCase() : '';

  let bestVoice = null;
  let bestScore = -Infinity;

  for (const voice of voices) {
    if (!voice || typeof voice !== 'object') continue;
    const name = String(voice.name || '');
    const lowerName = name.toLowerCase();
    const lang = String(voice.lang || '').toLowerCase().replace('_', '-');

    let score = 0;
    if (pref && lowerName === pref) {
      score += 1200;
    } else if (pref && lowerName.includes(pref)) {
      score += 1000;
    }

    if (/microsoft\s+(xiaoxiao|yunxi|yunjian|xiaoyi)/i.test(name)) {
      score += 500;
    } else if (/ting-?ting/i.test(name)) {
      score += 460;
    } else if (/meijia/i.test(name)) {
      score += 440;
    } else if (/google\s*普通话|google\s*mandarin/i.test(name)) {
      score += 420;
    } else if (/xiaoxiao|yunxi|yunjian|xiaoyi|lili|sin-?ji|yaoyao|huihui/i.test(name)) {
      score += 400;
    }

    if (lang === 'zh-cn' || lang.startsWith('zh-hans')) {
      score += 200;
      if (/online|natural|neural/i.test(lowerName)) {
        score += 40;
      } else if (voice.localService) {
        score += 20;
      }
    } else if (lang.startsWith('zh')) {
      score += 100;
    }

    if (voice.default) {
      score += 10;
    }

    if (score > bestScore) {
      bestScore = score;
      bestVoice = voice;
    }
  }

  return bestVoice;
}

/**
 * Compute emotion-modulated prosody parameters from character voiceProfile & expression/pose.
 */
export function computeEmotionProsody(voiceProfile = {}, emotion = 'neutral') {
  const baseRate = clampNum(voiceProfile?.rate ?? 1.0, 0.7, 1.4);
  const basePitch = clampNum(voiceProfile?.pitch ?? 1.0, 0.75, 1.35);
  const voiceName = typeof voiceProfile?.voiceName === 'string' ? voiceProfile.voiceName.trim() : '';
  const style = typeof voiceProfile?.style === 'string' ? voiceProfile.style : 'warm';

  let styleRateMul = 1.0;
  let stylePitchMul = 1.0;
  if (style === 'gentle' || style === 'calm') {
    styleRateMul = 0.96;
    stylePitchMul = 0.98;
  } else if (style === 'crisp') {
    styleRateMul = 1.04;
    stylePitchMul = 1.02;
  }

  const emo = String(emotion || 'neutral').toLowerCase();
  let emoRateMul = 1.0;
  let emoPitchMul = 1.0;
  if (emo === 'gentle' || emo === 'soft') {
    emoRateMul = 0.92;
    emoPitchMul = 0.96;
  } else if (emo === 'proud' || emo === 'towel') {
    emoRateMul = 1.04;
    emoPitchMul = 1.03;
  } else if (emo === 'blush') {
    emoRateMul = 0.97;
    emoPitchMul = 1.05;
  }

  return {
    rate: Math.round(clampNum(baseRate * styleRateMul * emoRateMul, 0.65, 1.6) * 1000) / 1000,
    pitch: Math.round(clampNum(basePitch * stylePitchMul * emoPitchMul, 0.7, 1.5) * 1000) / 1000,
    voiceName
  };
}

export function getVoiceOutputEnabled({ fallback = false } = {}) {
  try {
    if (typeof localStorage === 'undefined') return Boolean(fallback);
    const saved = localStorage.getItem(VOICE_OUTPUT_STORAGE_KEY);
    if (saved === null) return Boolean(fallback);
    return saved === '1' || saved === 'true';
  } catch {
    return Boolean(fallback);
  }
}

export function setVoiceOutputEnabled(enabled) {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(VOICE_OUTPUT_STORAGE_KEY, enabled ? '1' : '0');
    }
  } catch {}
  return Boolean(enabled);
}

/**
 * Browser Web Speech API TTS + Mandarin synthetic 5-vowel viseme controller.
 * - Hybrid onstart/onboundary + performance.now() clock fallback (works in headless/0-voice Chrome).
 * - Synchronous <5ms stop() canceling speechSynthesis, bumping generation token, and zeroing visemes.
 */
export function createBrowserTtsController({
  onViseme = () => {},
  onSpeakingChange = () => {},
  speechSynthesisImpl = null,
  UtteranceCtor = null,
  now = () => (typeof performance !== 'undefined' && typeof performance.now === 'function' ? performance.now() : Date.now())
} = {}) {
  const getSynth = () =>
    speechSynthesisImpl ||
    (typeof globalThis !== 'undefined' && globalThis.speechSynthesis ? globalThis.speechSynthesis : null);

  const getUtteranceCtor = () =>
    UtteranceCtor ||
    (typeof globalThis !== 'undefined' && typeof globalThis.SpeechSynthesisUtterance === 'function'
      ? globalThis.SpeechSynthesisUtterance
      : null);

  let cachedVoices = [];
  let speaking = false;
  let generation = 0;
  let queue = [];
  let activeUtterance = null;
  let rafId = null;
  let fallbackTimerId = null;
  let watchdogTimerId = null;
  let completionWatchdogId = null;
  let disposed = false;

  function refreshVoices() {
    const synth = getSynth();
    if (!synth || typeof synth.getVoices !== 'function') {
      cachedVoices = [];
      return cachedVoices;
    }
    try {
      const list = synth.getVoices();
      cachedVoices = Array.isArray(list) ? list : [];
    } catch {
      cachedVoices = [];
    }
    return cachedVoices;
  }

  refreshVoices();

  const synthInit = getSynth();
  const voicesChangedHandler = () => {
    refreshVoices();
  };
  if (synthInit && typeof synthInit.addEventListener === 'function') {
    try {
      synthInit.addEventListener('voiceschanged', voicesChangedHandler);
    } catch {}
  }

  function setSpeaking(next) {
    const flag = Boolean(next);
    if (speaking === flag) return;
    speaking = flag;
    try {
      onSpeakingChange(flag);
    } catch {}
  }

  function clearTimers() {
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      try {
        cancelAnimationFrame(rafId);
      } catch {}
    }
    rafId = null;
    if (fallbackTimerId !== null) {
      clearTimeout(fallbackTimerId);
      fallbackTimerId = null;
    }
    if (watchdogTimerId !== null) {
      clearTimeout(watchdogTimerId);
      watchdogTimerId = null;
    }
    if (completionWatchdogId !== null) {
      clearTimeout(completionWatchdogId);
      completionWatchdogId = null;
    }
  }

  function detachActiveUtterance() {
    if (!activeUtterance) return;
    try {
      activeUtterance.onstart = null;
      activeUtterance.onboundary = null;
      activeUtterance.onend = null;
      activeUtterance.onerror = null;
    } catch {}
    activeUtterance = null;
  }

  function finishQueueIfIdle(gen) {
    if (gen !== generation || disposed) return;
    clearTimers();
    detachActiveUtterance();
    try {
      onViseme({ ...ZERO_SYNTHETIC_VISEMES });
    } catch {}
    setSpeaking(false);
  }

  function runSyntheticClock(timeline, gen, onComplete, getAnchor) {
    clearTimers();
    const step = () => {
      if (gen !== generation || disposed) return;
      const { anchorWallMs, anchorTimelineMs } = getAnchor();
      const elapsed = anchorTimelineMs + Math.max(0, now() - anchorWallMs);
      if (elapsed >= timeline.totalDurationMs) {
        try {
          onViseme({ ...ZERO_SYNTHETIC_VISEMES });
        } catch {}
        onComplete?.();
        return;
      }
      const visemes = sampleSyntheticVisemesAt(timeline, elapsed);
      try {
        onViseme(visemes);
      } catch {}
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(step);
      } else {
        fallbackTimerId = setTimeout(step, 16);
      }
    };

    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(step);
    } else {
      fallbackTimerId = setTimeout(step, 16);
    }
  }

  function playNext(gen) {
    if (gen !== generation || disposed) return;
    if (queue.length === 0) {
      finishQueueIfIdle(gen);
      return;
    }

    const item = queue.shift();
    const { sentence, prosody } = item;
    const timeline = buildSyntheticSpeechTimeline(sentence, { rate: prosody.rate });
    if (timeline.totalDurationMs <= 0) {
      playNext(gen);
      return;
    }

    const synth = getSynth();
    const Utter = getUtteranceCtor();
    const voices = cachedVoices.length > 0 ? cachedVoices : refreshVoices();
    const selectedVoice = rankChineseVoices(voices, prosody.voiceName);

    let anchorWallMs = now();
    let anchorTimelineMs = 0;
    let settled = false;

    const advance = () => {
      if (settled || gen !== generation || disposed) return;
      settled = true;
      clearTimers();
      detachActiveUtterance();
      playNext(gen);
    };

    // Path B: Pure synthetic clock fallback when speechSynthesis is unavailable or has 0 voices
    const startPureClockFallback = () => {
      if (settled || gen !== generation || disposed) return;
      detachActiveUtterance();
      anchorWallMs = now();
      anchorTimelineMs = 0;
      setSpeaking(true);
      runSyntheticClock(
        timeline,
        gen,
        () => advance(),
        () => ({ anchorWallMs, anchorTimelineMs })
      );
    };

    if (!synth || !Utter || typeof synth.speak !== 'function' || (voices.length === 0 && !speechSynthesisImpl)) {
      startPureClockFallback();
      return;
    }

    try {
      const utterance = new Utter(sentence);
      utterance.lang = selectedVoice?.lang || 'zh-CN';
      if (selectedVoice) utterance.voice = selectedVoice;
      utterance.rate = prosody.rate;
      utterance.pitch = prosody.pitch;
      activeUtterance = utterance;

      const armCompletionWatchdog = (remainingTimelineMs) => {
        if (completionWatchdogId !== null) {
          clearTimeout(completionWatchdogId);
          completionWatchdogId = null;
        }
        const safeRemaining = Math.max(0, Number(remainingTimelineMs) || 0);
        const safetyMarginMs = Math.max(900, Math.min(2500, Math.round(safeRemaining * 0.6 + 700)));
        const budgetMs = Math.ceil(safeRemaining + safetyMarginMs);
        completionWatchdogId = setTimeout(() => {
          completionWatchdogId = null;
          if (!settled && gen === generation && !disposed) {
            try {
              synth.cancel?.();
            } catch {}
            advance();
          }
        }, budgetMs);
      };

      let started = false;
      utterance.onstart = () => {
        if (gen !== generation || disposed || settled) return;
        started = true;
        if (watchdogTimerId !== null) {
          clearTimeout(watchdogTimerId);
          watchdogTimerId = null;
        }
        anchorWallMs = now();
        anchorTimelineMs = 0;
        setSpeaking(true);
        runSyntheticClock(
          timeline,
          gen,
          () => {
            // Keep lips closed once synthetic timeline ends while waiting for utterance.onend
          },
          () => ({ anchorWallMs, anchorTimelineMs })
        );
        // Post-onstart Chrome dropped-onend recovery watchdog (armed AFTER runSyntheticClock's clearTimers)
        armCompletionWatchdog(timeline.totalDurationMs);
      };

      utterance.onboundary = (evt) => {
        if (gen !== generation || disposed || settled) return;
        const ci = evt?.charIndex;
        if (typeof ci === 'number' && Number.isFinite(ci)) {
          const match = timeline.segments.find((s) => s.charIndex >= ci);
          if (match) {
            anchorTimelineMs = match.startMs;
            anchorWallMs = now();
            armCompletionWatchdog(Math.max(0, timeline.totalDurationMs - anchorTimelineMs));
          }
        }
      };

      utterance.onend = () => {
        if (gen !== generation || disposed) return;
        advance();
      };

      utterance.onerror = () => {
        if (gen !== generation || disposed) return;
        if (!started) {
          startPureClockFallback();
        } else {
          advance();
        }
      };

      // Headless / Linux Chrome watchdog: if onstart never fires within 350ms, fall back cleanly to synthetic clock
      watchdogTimerId = setTimeout(() => {
        watchdogTimerId = null;
        if (!started && !settled && gen === generation && !disposed) {
          try {
            synth.cancel?.();
          } catch {}
          startPureClockFallback();
        }
      }, 350);

      setSpeaking(true);
      synth.speak(utterance);
    } catch {
      startPureClockFallback();
    }
  }

  function stop() {
    const startMs = now();
    generation += 1;
    queue = [];
    clearTimers();
    detachActiveUtterance();
    const synth = getSynth();
    if (synth && typeof synth.cancel === 'function') {
      try {
        synth.cancel();
      } catch {}
    }
    try {
      onViseme({ ...ZERO_SYNTHETIC_VISEMES });
    } catch {}
    setSpeaking(false);
    const latencyMs = Math.max(0, now() - startMs);
    return { stopped: true, generation, latencyMs };
  }

  function enqueueSentence(sentence, { voiceProfile = {}, emotion = 'neutral' } = {}) {
    if (disposed || typeof sentence !== 'string') return false;
    const chunks = splitIntoSpeechSentences(sentence);
    if (chunks.length === 0) return false;
    const prosody = computeEmotionProsody(voiceProfile, emotion);
    const wasIdle = !speaking && queue.length === 0 && !activeUtterance;
    for (const chunk of chunks) {
      queue.push({ sentence: chunk, prosody });
    }
    if (wasIdle) {
      playNext(generation);
    }
    return true;
  }

  function speak(text, { voiceProfile = {}, emotion = 'neutral', interrupt = true } = {}) {
    if (disposed) return { queued: false, sentences: 0, hasNativeVoice: false };
    const sentences = splitIntoSpeechSentences(text);
    if (sentences.length === 0) {
      return { queued: false, sentences: 0, hasNativeVoice: cachedVoices.length > 0 };
    }
    if (interrupt) {
      stop();
    }
    const gen = generation;
    const prosody = computeEmotionProsody(voiceProfile, emotion);
    const wasIdle = !speaking && queue.length === 0 && !activeUtterance;
    for (const sentence of sentences) {
      queue.push({ sentence, prosody });
    }
    if (wasIdle) {
      playNext(gen);
    }
    const voices = cachedVoices.length > 0 ? cachedVoices : refreshVoices();
    return {
      queued: true,
      sentences: sentences.length,
      hasNativeVoice: Boolean(rankChineseVoices(voices, prosody.voiceName))
    };
  }

  function isSpeaking() {
    return speaking;
  }

  function isSupported() {
    return Boolean(getSynth() && getUtteranceCtor());
  }

  function listChineseVoices() {
    const voices = cachedVoices.length > 0 ? cachedVoices : refreshVoices();
    return voices
      .filter((v) => v && typeof v.lang === 'string' && v.lang.toLowerCase().startsWith('zh'))
      .map((v) => ({
        name: String(v.name || ''),
        lang: String(v.lang || ''),
        localService: Boolean(v.localService)
      }));
  }

  function dispose() {
    disposed = true;
    stop();
    const synth = getSynth();
    if (synth && typeof synth.removeEventListener === 'function') {
      try {
        synth.removeEventListener('voiceschanged', voicesChangedHandler);
      } catch {}
    }
  }

  return {
    speak,
    enqueueSentence,
    stop,
    isSpeaking,
    isSupported,
    listChineseVoices,
    dispose
  };
}
