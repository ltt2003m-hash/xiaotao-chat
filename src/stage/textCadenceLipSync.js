/**
 * Pure ESM silent streaming text-cadence lip-sync engine.
 * Drives soft, natural mouth visemes when TTS audio is off.
 * Zero DOM dependencies, Node 22 testable, strict O(N) tag stripping.
 */

export const ZERO_TEXT_VISEME_FRAME = Object.freeze({
  energy: 0,
  open: 0,
  aa: 0,
  ih: 0,
  ou: 0,
  ee: 0,
  oh: 0,
  active: false
});

const VOWEL_KEYS = Object.freeze(['aa', 'ee', 'ih', 'oh', 'ou']);

const VOWEL_NEIGHBOR = Object.freeze({
  aa: 'oh',
  oh: 'ou',
  ou: 'oh',
  ee: 'ih',
  ih: 'ee'
});

// Compact high-frequency Mandarin character-to-vowel buckets
const CJK_VOWEL_MAP = (() => {
  const map = new Map();
  const buckets = {
    aa: '啊阿爸吧八把白百班半帮包宝保报杯北本比边变表别才菜参草察查产长常场唱超车陈成城程吃持答大打带单但当党道到得灯等发法反方房放飞分风感刚高告哥格歌哈海孩汉好号家加假间见江讲交叫拉来兰蓝浪老乐妈马吗买卖满慢忙拿那南难脑闹怕拍排盘旁跑萨杀沙山商上少他她它太谈汤唐瓦外完晚万网咱早造怎占站张章照',
    oh: '哦噢波伯博播勃泊错措多躲朵佛国果过火伙或货活阔落洛罗萝魔摩摸磨墨默末莫诺破颇婆坡迫若弱所索缩托拖脱妥我握沃卧作做坐座昨左',
    ou: '欧偶呕不步部布补捕初出除楚处触都豆斗读独度渡肚复副富负服福符付府附姑孤古谷股骨顾故固胡湖乎虎户护互苦库哭酷路陆录鹿露律绿母木目幕牧努怒普谱铺如入乳书舒叔熟属术树数苏素速诉肃突图徒涂土兔吐无五午武舞物务误悟雾主猪珠诸逐竹煮住注柱助著铸组祖足族卒',
    ee: '呃额车撤彻德得额格隔革各哥歌割合和何河核盒贺赫可科棵颗课克刻乐勒么呢热惹社舍设射涉摄色瑟特则泽责择这者折哲浙遮蔗',
    ih: '一以已意议义艺易亿益翼异译仪遗移宜疑衣依医椅乙己几计记既纪际继寄季技剂击极急集级及即吉疾挤基机积激鸡奇其期齐旗企启起气汽器弃泣七妻漆欺期西希息吸稀昔惜悉席习袭洗喜戏细系隙你尼泥拟逆腻密秘蜜迷米谜弥觅里理礼李丽历立力利例励粒历你比必闭毕笔币避碧壁低底抵地第弟帝递体替提题踢梯气起七'
  };
  for (const [vowel, chars] of Object.entries(buckets)) {
    for (const ch of chars) {
      if (!map.has(ch)) map.set(ch, vowel);
    }
  }
  return map;
})();

const MOOD_PREFIX = '[mood:';
const SUBSTEP_MAX_SEC = 0.02;
const MAX_STEP_DT_SEC = 10;
const RELEASE_DURATION_SEC = 0.095; // <= 120ms guaranteed decay to exact 0
const MAX_QUEUE_SEGMENTS = 24;

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function parseStrictFinite(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return NaN;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function isCjkCodePoint(cp) {
  return (
    (cp >= 0x4e00 && cp <= 0x9fff) ||
    (cp >= 0x3400 && cp <= 0x4dbf) ||
    (cp >= 0xf900 && cp <= 0xfaff)
  );
}

function isLatinLetter(ch) {
  const cp = ch.charCodeAt(0);
  return (cp >= 65 && cp <= 90) || (cp >= 97 && cp <= 122);
}

function isDigit(ch) {
  const cp = ch.charCodeAt(0);
  return cp >= 48 && cp <= 57;
}

function classifyLatinSyllableVowel(wordSlice) {
  const lower = wordSlice.toLowerCase();
  for (let i = 0; i < lower.length; i += 1) {
    const c = lower[i];
    if (c === 'a') return 'aa';
    if (c === 'o') return 'oh';
    if (c === 'u' || c === 'w') return 'ou';
    if (c === 'i' || c === 'y') return 'ih';
    if (c === 'e') return 'ee';
  }
  return lower.length % 2 === 0 ? 'aa' : 'ee';
}

function getPauseMsForChar(ch) {
  if (ch === '…' || ch === '—') return 240;
  if (ch === '。' || ch === '！' || ch === '？' || ch === '!' || ch === '?' || ch === '\n') return 200;
  if (ch === '，' || ch === ',' || ch === '、' || ch === '；' || ch === ';' || ch === '：' || ch === ':') return 120;
  return 0;
}

function cloneZeroFrame() {
  return {
    energy: 0,
    open: 0,
    aa: 0,
    ih: 0,
    ou: 0,
    ee: 0,
    oh: 0,
    active: false
  };
}

export function createTextCadenceLipSync(options = {}) {
  const cbPrimary = typeof options?.onViseme === 'function' ? options.onViseme : null;
  const cbPlural = typeof options?.onVisemes === 'function' ? options.onVisemes : null;
  const parsedScale = parseStrictFinite(options?.scale);
  const scale = clamp(Number.isFinite(parsedScale) ? parsedScale : 0.55, 0.1, 1.0);
  const parsedRate = parseStrictFinite(options?.rate);
  const rate = clamp(Number.isFinite(parsedRate) ? parsedRate : 1.0, 0.6, 1.8);

  // Streaming O(N) [mood:...] stripper state
  let inMoodTag = false;
  let pendingBracket = '';
  let latinBuf = '';

  // Phoneme queue & anti-monotony tracker
  const queue = [];
  let activeSeg = null;
  let prevVowel = '';
  let sameVowelStreak = 0;
  let syllableCounter = 0;

  // Release envelope state (for finish() and natural tail)
  let releasing = false;
  let releaseElapsedSec = 0;
  let releaseStart = cloneZeroFrame();

  // Current output frame
  let frame = cloneZeroFrame();

  function notify(nextFrame) {
    if (cbPrimary) {
      try { cbPrimary({ ...nextFrame }); } catch {}
    }
    if (cbPlural && cbPlural !== cbPrimary) {
      try { cbPlural({ ...nextFrame }); } catch {}
    }
  }

  function pickNonMonotonousVowel(rawVowel) {
    let v = rawVowel;
    if (v === prevVowel && sameVowelStreak >= 2) {
      v = VOWEL_NEIGHBOR[v] || 'aa';
      sameVowelStreak = 1;
    } else if (v === prevVowel) {
      sameVowelStreak += 1;
    } else {
      sameVowelStreak = 1;
    }
    prevVowel = v;
    return v;
  }

  function enqueueSegment(seg) {
    if (releasing) {
      releasing = false;
      releaseElapsedSec = 0;
    }
    queue.push(seg);
    if (queue.length > MAX_QUEUE_SEGMENTS * 2) {
      queue.splice(0, queue.length - MAX_QUEUE_SEGMENTS);
    }
  }

  function enqueueSyllable(rawVowel) {
    const vowel = pickNonMonotonousVowel(rawVowel);
    const variation = (syllableCounter % 3) * 0.08; // 0, 0.08, 0.16
    const rawPeak = 0.74 + variation; // 0.74..0.90
    const durMs = (135 + (syllableCounter % 4) * 10) / rate; // 135..165ms scaled by rate
    syllableCounter += 1;
    enqueueSegment({
      kind: 'syllable',
      vowel,
      peak: clamp(rawPeak * scale, 0.08, 1),
      durationSec: durMs / 1000,
      elapsedSec: 0
    });
  }

  function enqueuePause(ms) {
    if (ms <= 0) return;
    const last = queue[queue.length - 1];
    if (last && last.kind === 'pause') {
      last.durationSec = Math.min(0.45, last.durationSec + (ms / 1000) / rate);
      return;
    }
    enqueueSegment({
      kind: 'pause',
      durationSec: (ms / 1000) / rate,
      elapsedSec: 0
    });
  }

  function flushLatinWord() {
    if (!latinBuf) return;
    const word = latinBuf;
    latinBuf = '';
    const syllCount = clamp(Math.ceil(word.length / 3), 1, 4);
    const chunkLen = Math.max(1, Math.ceil(word.length / syllCount));
    for (let i = 0; i < syllCount; i += 1) {
      const slice = word.slice(i * chunkLen, (i + 1) * chunkLen) || word;
      enqueueSyllable(classifyLatinSyllableVowel(slice));
    }
  }

  function feedPlainChar(ch) {
    if (isLatinLetter(ch)) {
      latinBuf += ch;
      if (latinBuf.length >= 12) {
        flushLatinWord();
      }
      return;
    }

    if (latinBuf) {
      flushLatinWord();
    }

    const pauseMs = getPauseMsForChar(ch);
    if (pauseMs > 0) {
      enqueuePause(pauseMs);
      return;
    }

    const cp = ch.codePointAt(0);
    if (isCjkCodePoint(cp)) {
      const mapped = CJK_VOWEL_MAP.get(ch) || VOWEL_KEYS[cp % VOWEL_KEYS.length];
      enqueueSyllable(mapped);
      return;
    }

    if (isDigit(ch)) {
      enqueueSyllable(VOWEL_KEYS[cp % VOWEL_KEYS.length]);
    }
  }

  function feedFilteredText(text) {
    for (let i = 0; i < text.length; i += 1) {
      const ch = text[i];

      if (inMoodTag) {
        if (ch === ']' || ch === '\n') {
          inMoodTag = false;
        }
        continue;
      }

      if (pendingBracket.length > 0) {
        const candidate = pendingBracket + ch;
        const lowerCandidate = candidate.toLowerCase();
        if (lowerCandidate === MOOD_PREFIX) {
          inMoodTag = true;
          pendingBracket = '';
          continue;
        }
        if (MOOD_PREFIX.startsWith(lowerCandidate)) {
          pendingBracket = candidate;
          continue;
        }
        // Not a [mood: tag — flush buffered chars normally
        const toFlush = pendingBracket;
        pendingBracket = '';
        for (let j = 0; j < toFlush.length; j += 1) {
          feedPlainChar(toFlush[j]);
        }
        if (ch === '[') {
          pendingBracket = '[';
        } else {
          feedPlainChar(ch);
        }
        continue;
      }

      if (ch === '[') {
        if (latinBuf) flushLatinWord();
        pendingBracket = '[';
        continue;
      }

      feedPlainChar(ch);
    }

    if (latinBuf) {
      flushLatinWord();
    }
  }

  function sampleSyllableEnvelope(u, hasFollowingSyllable) {
    const trough = hasFollowingSyllable ? 0.16 : 0.04;
    if (u <= 0) return trough;
    if (u < 0.20) {
      const t = u / 0.20;
      const easeOut = 1 - (1 - t) * (1 - t);
      return trough + (1 - trough) * easeOut;
    }
    if (u < 0.72) {
      const t = (u - 0.20) / 0.52;
      return 0.94 + 0.06 * Math.sin(t * Math.PI);
    }
    const t = clamp((u - 0.72) / 0.28, 0, 1);
    const easeIn = t * t;
    return 1 - (1 - trough) * easeIn;
  }

  function applyOpenAndVowel(openVal, vowel) {
    const e = clamp(openVal, 0, 1);
    const next = {
      energy: e,
      open: e,
      aa: 0,
      ih: 0,
      ou: 0,
      ee: 0,
      oh: 0,
      active: e > 0.001
    };
    if (e > 0.001 && vowel) {
      next[vowel] = clamp(e * 0.92, 0, 1);
      const neighbor = VOWEL_NEIGHBOR[vowel];
      if (neighbor) {
        next[neighbor] = clamp(e * 0.22, 0, 1);
      }
    }
    frame = next;
  }

  function enterRelease() {
    queue.length = 0;
    activeSeg = null;
    latinBuf = '';
    if (frame.energy <= 0.001 && !frame.active) {
      releasing = false;
      releaseElapsedSec = 0;
      frame = cloneZeroFrame();
      return;
    }
    releasing = true;
    releaseElapsedSec = 0;
    releaseStart = { ...frame };
  }

  function stepSub(dt) {
    if (releasing) {
      releaseElapsedSec += dt;
      if (releaseElapsedSec >= RELEASE_DURATION_SEC) {
        releasing = false;
        releaseElapsedSec = 0;
        frame = cloneZeroFrame();
        return;
      }
      const k = 1 - releaseElapsedSec / RELEASE_DURATION_SEC;
      const smoothK = k * k;
      const e = clamp(releaseStart.energy * smoothK, 0, 1);
      frame = {
        energy: e,
        open: e,
        aa: clamp(releaseStart.aa * smoothK, 0, 1),
        ih: clamp(releaseStart.ih * smoothK, 0, 1),
        ou: clamp(releaseStart.ou * smoothK, 0, 1),
        ee: clamp(releaseStart.ee * smoothK, 0, 1),
        oh: clamp(releaseStart.oh * smoothK, 0, 1),
        active: e > 0.001
      };
      return;
    }

    // Mild adaptive speed-up when backlog builds up so streaming never drifts far behind
    const backlogBoost = queue.length > 10 ? 1.35 : 1.0;
    let remaining = dt * backlogBoost;

    while (remaining > 0) {
      if (!activeSeg) {
        if (queue.length === 0) {
          // Smoothly close mouth if queue naturally drains
          if (frame.energy > 0.001) {
            enterRelease();
            stepSub(remaining);
          } else {
            frame = cloneZeroFrame();
          }
          return;
        }
        activeSeg = queue.shift();
      }

      const leftInSeg = activeSeg.durationSec - activeSeg.elapsedSec;
      if (remaining >= leftInSeg) {
        remaining -= leftInSeg;
        activeSeg = null;
        if (queue.length === 0 && remaining <= 1e-6) {
          // Reached end of last segment
          enterRelease();
          return;
        }
      } else {
        activeSeg.elapsedSec += remaining;
        remaining = 0;
      }
    }

    if (!activeSeg) {
      frame = cloneZeroFrame();
      return;
    }

    if (activeSeg.kind === 'pause') {
      // Gently decay toward closed mouth during clause punctuation pauses
      const nextEnergy = frame.energy * Math.exp(-26 * dt);
      if (nextEnergy <= 0.005) {
        frame = {
          energy: 0,
          open: 0,
          aa: 0,
          ih: 0,
          ou: 0,
          ee: 0,
          oh: 0,
          active: queue.length > 0
        };
      } else {
        const ratio = frame.energy > 1e-6 ? nextEnergy / frame.energy : 0;
        frame = {
          energy: nextEnergy,
          open: nextEnergy,
          aa: clamp(frame.aa * ratio, 0, 1),
          ih: clamp(frame.ih * ratio, 0, 1),
          ou: clamp(frame.ou * ratio, 0, 1),
          ee: clamp(frame.ee * ratio, 0, 1),
          oh: clamp(frame.oh * ratio, 0, 1),
          active: true
        };
      }
      return;
    }

    const u = clamp(activeSeg.elapsedSec / Math.max(0.01, activeSeg.durationSec), 0, 1);
    const nextIsSyllable = queue.length > 0 && queue[0].kind === 'syllable';
    const env = sampleSyllableEnvelope(u, nextIsSyllable);
    applyOpenAndVowel(activeSeg.peak * env, activeSeg.vowel);
  }

  return {
    pushTextDelta(delta) {
      if (typeof delta !== 'string' || delta.length === 0) return;
      feedFilteredText(delta);
    },

    step(dtSec) {
      const parsed = parseStrictFinite(dtSec);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        const snapshot = { ...frame };
        return snapshot;
      }
      const totalDt = Math.min(parsed, MAX_STEP_DT_SEC);
      const substeps = Math.max(1, Math.ceil(totalDt / SUBSTEP_MAX_SEC));
      const h = totalDt / substeps;
      for (let i = 0; i < substeps; i += 1) {
        stepSub(h);
      }
      const out = { ...frame };
      notify(out);
      return out;
    },

    stop() {
      inMoodTag = false;
      pendingBracket = '';
      latinBuf = '';
      queue.length = 0;
      activeSeg = null;
      releasing = false;
      releaseElapsedSec = 0;
      releaseStart = cloneZeroFrame();
      frame = cloneZeroFrame();
      notify(frame);
    },

    finish() {
      if (latinBuf) {
        flushLatinWord();
      }
      inMoodTag = false;
      pendingBracket = '';
      enterRelease();
    }
  };
}
