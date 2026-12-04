/**
 * Pure ESM autonomous avatar behavior state machine.
 * Zero DOM dependencies, Node 22 testable, deterministic when seeded.
 */

export const AVATAR_FSM_STATES = Object.freeze({
  IDLE: 'idle',
  LISTENING: 'listening',
  THINKING: 'thinking',
  SPEAKING: 'speaking',
  SLEEPY: 'sleepy',
  REACTING: 'reacting'
});

export const AMBIENT_MICRO_ACTIONS = Object.freeze([
  'curious_tilt',
  'look_around',
  'gentle_sigh',
  'warm_checkin',
  'double_blink_settle'
]);

export const REACTION_KINDS = Object.freeze([
  'pat',
  'poke',
  'hug',
  'heart',
  'flower',
  'lift',
  'night',
  'tap',
  'wink'
]);

const VALID_EMOTIONS = new Set([
  'neutral',
  'happy',
  'proud',
  'blush',
  'gentle',
  'listen',
  'shy',
  'surprised',
  'affectionate',
  'sleepy'
]);

const VALID_OPENNESS_HINTS = new Set(['open', 'closed', 'unknown']);

const DEFAULT_REACTION_DURATION_MS = Object.freeze({
  pat: 1600,
  poke: 1200,
  hug: 2000,
  heart: 1500,
  flower: 1700,
  lift: 1600,
  night: 2000,
  tap: 1100,
  wink: 1200
});

const SUBSTEP_MAX_SEC = 1 / 60;
const MAX_STEP_DT_SEC = 60;
const BASE_BLINK_MS = 195;
const SLEEPY_BLINK_MS = 320;
const CLOSED_EYE_BLINK_SCALE = 0.15;

function clamp(value, min, max) {
  if (!Number.isFinite(value)) return min;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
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

function createMulberry32(seed) {
  let state = ((Math.floor(seed) >>> 0) ^ 0x9e3779b9) >>> 0;
  return function nextRand() {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function stepSpring(pos, vel, target, stiffness, damping, dt) {
  const accel = (target - pos) * stiffness - vel * damping;
  const nextVel = vel + accel * dt;
  const nextPos = pos + nextVel * dt;
  return [
    Number.isFinite(nextPos) ? nextPos : target,
    Number.isFinite(nextVel) ? nextVel : 0
  ];
}

function expApproach(current, target, rate, dt) {
  const alpha = 1 - Math.exp(-rate * dt);
  const next = current + (target - current) * alpha;
  return Number.isFinite(next) ? next : target;
}

function smoothWindow(u, fadeIn = 0.14, fadeOut = 0.22) {
  if (u <= 0 || u >= 1) return 0;
  if (u < fadeIn) {
    const t = u / fadeIn;
    return t * t * (3 - 2 * t);
  }
  if (u > 1 - fadeOut) {
    const t = (1 - u) / fadeOut;
    return t * t * (3 - 2 * t);
  }
  return 1;
}

/**
 * Biological eyelid blink curve matching livePhotoDriver's 65/20/110ms profile.
 * Supports duration scaling (e.g. 320ms sleepy blink).
 */
export function sampleBlinkWeight(elapsedMs, durationMs = BASE_BLINK_MS) {
  const rawElapsed = parseStrictFinite(elapsedMs);
  const rawDuration = parseStrictFinite(durationMs);
  const dur = Number.isFinite(rawDuration) && rawDuration > 0 ? rawDuration : BASE_BLINK_MS;
  if (!Number.isFinite(rawElapsed) || rawElapsed <= 0 || rawElapsed >= dur) {
    return 0;
  }
  const ms = (rawElapsed * BASE_BLINK_MS) / dur;
  if (ms < 65) {
    const t = ms / 65;
    return clamp(t * t * (3 - 2 * t), 0, 1);
  }
  if (ms <= 85) {
    return 1;
  }
  const t = (ms - 85) / 110;
  return clamp(Math.pow(1 - t, 1.8), 0, 1);
}

function normalizeEmotion(emotion) {
  if (typeof emotion !== 'string') return 'neutral';
  const key = emotion.trim().toLowerCase();
  return VALID_EMOTIONS.has(key) ? key : 'neutral';
}

function normalizeOpennessHint(hint) {
  if (typeof hint !== 'string') return 'unknown';
  const key = hint.trim().toLowerCase();
  return VALID_OPENNESS_HINTS.has(key) ? key : 'unknown';
}

export function createAvatarBehaviorFSM(options = {}) {
  const hasSeed = typeof options?.seed === 'number' && Number.isFinite(options.seed);
  const originalSeed = hasSeed ? options.seed : null;
  const parsedInitialClock = parseStrictFinite(options?.initialClockMs);
  const initialClockMs = Number.isFinite(parsedInitialClock) && parsedInitialClock >= 0
    ? parsedInitialClock
    : 0;

  let rand = hasSeed ? createMulberry32(originalSeed) : () => Math.random();

  let clockMs = initialClockMs;
  let elapsedSec = 0;
  let reducedMotion = Boolean(options?.reducedMotion);
  let eyeOpennessHint = normalizeOpennessHint(options?.eyeOpennessHint);

  // Logical state flags
  let thinkingFlag = false;
  let listeningFlag = false;
  let speakingFlag = false;
  let dreamingFlag = false;
  let nightMode = false;
  let emotion = 'neutral';
  let caretProgress = 0.5;
  let speakingEnergy = 0;

  // Counters and timers
  let idleElapsedSec = 0;
  let sleepyTailRemainingSec = 0;
  let blinkCount = 0;

  // Blink state
  let blinkActive = false;
  let blinkElapsedMs = 0;
  let blinkDurationMs = BASE_BLINK_MS;
  let blinkWinkSide = 0; // -1 left only, 1 right only, 0 both
  let nextBlinkInSec = 3.2;
  let pendingSecondBlink = false;
  let secondBlinkDelaySec = 0;

  // Fixation & pointer gaze state
  let fixationX = 0;
  let fixationY = 0;
  let nextFixationInSec = 2.0;
  let pointerX = 0;
  let pointerY = 0;
  let pointerAtMs = -1e9;
  let hasPointer = false;

  // Thinking state
  let thinkSide = -1; // flips to +1 on first entry, -1 on second, etc.
  let thinkElapsedSec = 0;
  let thinkSecondaryGlanceRemaining = 0;
  let nextThinkSecondaryGlanceAt = 3.2;
  let exitWelcomeRemainingSec = 0;

  // Ambient micro-action state
  let activeMicro = null; // { kind, elapsedSec, durationSec, side, phaseBlinkFired }
  let nextMicroInSec = 7.0;
  let lastMicroIndex = -1;

  // Active reaction state
  let activeReaction = null; // { kind, elapsedSec, durationSec, side, pokeBlinkFired }

  // Breath & sway phase
  let breathPhase = 0;
  let swayClockSec = 0;

  // Spring-damper channels (position + velocity)
  const sp = {
    eyeGazeX: 0, vEyeGazeX: 0,
    eyeGazeY: 0, vEyeGazeY: 0,
    headYaw: 0, vHeadYaw: 0,
    headPitch: 0, vHeadPitch: 0,
    headRoll: 0, vHeadRoll: 0,
    headNod: 0, vHeadNod: 0,
    leanZoom: 0, vLeanZoom: 0,
    browLiftL: 0, vBrowLiftL: 0,
    browLiftR: 0, vBrowLiftR: 0
  };

  // Smooth scalar channels
  const sc = {
    blinkL: 0,
    blinkR: 0,
    happySquint: 0,
    sleepyDroop: 0,
    eyeWide: 0,
    breathChest: 0,
    breathHead: 0,
    swayX: 0,
    swayY: 0,
    mouthHint: 0,
    smile: 0,
    cheekBlush: 0,
    cheekSquishSide: 0,
    cheekSquishAmount: 0,
    thinkingAura: 0
  };

  function scheduleNextBlink(state) {
    if (state === AVATAR_FSM_STATES.THINKING) {
      nextBlinkInSec = 3.2 + rand() * 3.6;
    } else if (state === AVATAR_FSM_STATES.SPEAKING) {
      nextBlinkInSec = 3.0 + rand() * 2.5;
    } else if (state === AVATAR_FSM_STATES.SLEEPY) {
      nextBlinkInSec = 5.5 + rand() * 3.5;
    } else {
      nextBlinkInSec = 2.5 + rand() * 3.7;
    }
  }

  function scheduleNextFixation() {
    nextFixationInSec = 1.4 + rand() * 2.4;
  }

  function pickNextFixation() {
    const r = rand();
    if (r < 0.65) {
      fixationX = (rand() * 2 - 1) * 0.15;
      fixationY = (rand() * 2 - 1) * 0.10;
    } else if (r < 0.90) {
      const sign = rand() < 0.5 ? -1 : 1;
      fixationX = sign * (0.25 + rand() * 0.30);
      fixationY = -0.26 + rand() * 0.34;
    } else {
      fixationX = (rand() * 2 - 1) * 0.18;
      fixationY = 0.18 + rand() * 0.16;
    }
    scheduleNextFixation();
  }

  function scheduleNextMicro() {
    nextMicroInSec = 5.5 + rand() * 7.0;
  }

  function startBlink({ durationMs = BASE_BLINK_MS, double = false, winkSide = 0 } = {}) {
    if (reducedMotion) return;
    blinkActive = true;
    blinkElapsedMs = 0;
    blinkDurationMs = Number.isFinite(durationMs) && durationMs > 0 ? durationMs : BASE_BLINK_MS;
    blinkWinkSide = winkSide === -1 ? -1 : winkSide === 1 ? 1 : 0;
    blinkCount += 1;
    if (double) {
      pendingSecondBlink = true;
      secondBlinkDelaySec = 0.16 + rand() * 0.08;
    }
  }

  function resolveState() {
    if (activeReaction !== null) return AVATAR_FSM_STATES.REACTING;
    if (speakingFlag) return AVATAR_FSM_STATES.SPEAKING;
    if (thinkingFlag) return AVATAR_FSM_STATES.THINKING;
    if (listeningFlag) return AVATAR_FSM_STATES.LISTENING;
    if (dreamingFlag || sleepyTailRemainingSec > 0 || (nightMode && idleElapsedSec > 18)) {
      return AVATAR_FSM_STATES.SLEEPY;
    }
    return AVATAR_FSM_STATES.IDLE;
  }

  function zeroAllKinematics() {
    sp.eyeGazeX = 0; sp.vEyeGazeX = 0;
    sp.eyeGazeY = 0; sp.vEyeGazeY = 0;
    sp.headYaw = 0; sp.vHeadYaw = 0;
    sp.headPitch = 0; sp.vHeadPitch = 0;
    sp.headRoll = 0; sp.vHeadRoll = 0;
    sp.headNod = 0; sp.vHeadNod = 0;
    sp.leanZoom = 0; sp.vLeanZoom = 0;
    sp.browLiftL = 0; sp.vBrowLiftL = 0;
    sp.browLiftR = 0; sp.vBrowLiftR = 0;

    sc.blinkL = 0;
    sc.blinkR = 0;
    sc.happySquint = 0;
    sc.sleepyDroop = 0;
    sc.eyeWide = 0;
    sc.breathChest = 0;
    sc.breathHead = 0;
    sc.swayX = 0;
    sc.swayY = 0;
    sc.mouthHint = 0;
    sc.smile = 0;
    sc.cheekBlush = 0;
    sc.cheekSquishSide = 0;
    sc.cheekSquishAmount = 0;
    sc.thinkingAura = 0;
  }

  function enterThinking() {
    speakingFlag = false;
    activeReaction = null;
    activeMicro = null;
    sleepyTailRemainingSec = 0;
    idleElapsedSec = 0;
    exitWelcomeRemainingSec = 0;

    if (!thinkingFlag) {
      thinkingFlag = true;
      thinkSide = thinkSide === 1 ? -1 : 1;
      thinkElapsedSec = 0;
      thinkSecondaryGlanceRemaining = 0;
      nextThinkSecondaryGlanceAt = 3.2;
      pendingSecondBlink = false;
      startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
      scheduleNextBlink(AVATAR_FSM_STATES.THINKING);
    }
  }

  function exitThinking() {
    if (!thinkingFlag) return;
    thinkingFlag = false;
    thinkSecondaryGlanceRemaining = 0;
    exitWelcomeRemainingSec = 0.45;
    startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
    scheduleNextBlink(resolveState());
  }

  function startAmbientMicro() {
    const count = AMBIENT_MICRO_ACTIONS.length;
    let idx;
    if (lastMicroIndex < 0) {
      idx = Math.floor(rand() * count) % count;
    } else {
      const offset = 1 + (Math.floor(rand() * (count - 1)) % (count - 1));
      idx = (lastMicroIndex + offset) % count;
    }
    lastMicroIndex = idx;
    const kind = AMBIENT_MICRO_ACTIONS[idx];
    const durationSec = 1.4 + rand() * 1.2;
    const side = rand() < 0.5 ? -1 : 1;
    activeMicro = {
      kind,
      elapsedSec: 0,
      durationSec,
      side,
      phaseBlinkFired: false
    };

    if (kind === 'curious_tilt') {
      startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
    } else if (kind === 'double_blink_settle') {
      startBlink({ durationMs: BASE_BLINK_MS, double: true, winkSide: 0 });
    }
  }

  function computeEmotionOverlay(state) {
    const out = {
      smile: 0,
      brow: 0,
      cheekBlush: 0,
      happySquint: 0,
      sleepyDroop: 0,
      eyeWide: 0,
      headRoll: 0,
      leanZoom: 0
    };
    if (state === AVATAR_FSM_STATES.REACTING || state === AVATAR_FSM_STATES.THINKING) {
      return out;
    }
    switch (emotion) {
      case 'happy':
      case 'proud':
        out.smile = 0.25;
        out.brow = 0.08;
        break;
      case 'blush':
      case 'shy':
        out.cheekBlush = 0.42;
        out.smile = 0.18;
        out.headRoll = 0.028;
        break;
      case 'affectionate':
        out.cheekBlush = 0.32;
        out.smile = 0.32;
        out.happySquint = 0.15;
        break;
      case 'gentle':
        out.smile = 0.22;
        out.sleepyDroop = 0.06;
        break;
      case 'surprised':
        out.eyeWide = 0.35;
        out.brow = 0.30;
        break;
      case 'sleepy':
        out.sleepyDroop = 0.32;
        break;
      case 'listen':
        out.leanZoom = 0.014;
        out.brow = 0.08;
        break;
      default:
        break;
    }
    return out;
  }

  function stepSub(dt) {
    clockMs += dt * 1000;
    elapsedSec += dt;

    // Advance reaction lifetime even under reducedMotion so logical state stays accurate
    if (activeReaction !== null) {
      activeReaction.elapsedSec += dt;
      if (
        !reducedMotion &&
        activeReaction.kind === 'poke' &&
        !activeReaction.pokeBlinkFired &&
        activeReaction.elapsedSec >= 0.28
      ) {
        activeReaction.pokeBlinkFired = true;
        startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
      }
      if (activeReaction.elapsedSec >= activeReaction.durationSec) {
        const endedKind = activeReaction.kind;
        activeReaction = null;
        if (endedKind === 'night') {
          sleepyTailRemainingSec = 8.0;
        }
      }
    }

    if (sleepyTailRemainingSec > 0) {
      sleepyTailRemainingSec = Math.max(0, sleepyTailRemainingSec - dt);
    }

    if (exitWelcomeRemainingSec > 0) {
      exitWelcomeRemainingSec = Math.max(0, exitWelcomeRemainingSec - dt);
    }

    const state = resolveState();

    if (state === AVATAR_FSM_STATES.IDLE || state === AVATAR_FSM_STATES.SLEEPY) {
      idleElapsedSec += dt;
    } else {
      idleElapsedSec = 0;
    }

    if (reducedMotion) {
      activeMicro = null;
      blinkActive = false;
      pendingSecondBlink = false;
      zeroAllKinematics();
      return;
    }

    // State-specific timers
    if (state === AVATAR_FSM_STATES.THINKING) {
      thinkElapsedSec += dt;
      if (thinkSecondaryGlanceRemaining > 0) {
        thinkSecondaryGlanceRemaining = Math.max(0, thinkSecondaryGlanceRemaining - dt);
      } else if (thinkElapsedSec >= nextThinkSecondaryGlanceAt) {
        thinkSecondaryGlanceRemaining = 0.85;
        nextThinkSecondaryGlanceAt = thinkElapsedSec + 3.6;
        startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
      }
    }

    // Ambient micro-action lifecycle (idle only)
    if (state === AVATAR_FSM_STATES.IDLE) {
      if (activeMicro !== null) {
        activeMicro.elapsedSec += dt;
        if (
          activeMicro.kind === 'look_around' &&
          !activeMicro.phaseBlinkFired &&
          activeMicro.elapsedSec >= activeMicro.durationSec * 0.55
        ) {
          activeMicro.phaseBlinkFired = true;
          startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
        }
        if (activeMicro.elapsedSec >= activeMicro.durationSec) {
          activeMicro = null;
          scheduleNextMicro();
        }
      } else {
        nextMicroInSec -= dt;
        if (nextMicroInSec <= 0) {
          startAmbientMicro();
        }
      }
    } else {
      activeMicro = null;
    }

    // Saccadic fixation timer (idle)
    if (state === AVATAR_FSM_STATES.IDLE && activeMicro?.kind !== 'look_around') {
      nextFixationInSec -= dt;
      if (nextFixationInSec <= 0) {
        pickNextFixation();
      }
    }

    // Blink scheduler & progression
    if (blinkActive) {
      blinkElapsedMs += dt * 1000;
      if (blinkElapsedMs >= blinkDurationMs) {
        blinkActive = false;
        blinkElapsedMs = 0;
      }
    } else if (pendingSecondBlink) {
      secondBlinkDelaySec -= dt;
      if (secondBlinkDelaySec <= 0) {
        pendingSecondBlink = false;
        const dur = state === AVATAR_FSM_STATES.SLEEPY ? SLEEPY_BLINK_MS : BASE_BLINK_MS;
        startBlink({ durationMs: dur, double: false, winkSide: 0 });
      }
    } else if (state !== AVATAR_FSM_STATES.REACTING) {
      nextBlinkInSec -= dt;
      if (nextBlinkInSec <= 0) {
        const isSleepy = state === AVATAR_FSM_STATES.SLEEPY;
        const allowDouble = state === AVATAR_FSM_STATES.IDLE || state === AVATAR_FSM_STATES.LISTENING;
        const doDouble = allowDouble && rand() < 0.20;
        startBlink({
          durationMs: isSleepy ? SLEEPY_BLINK_MS : BASE_BLINK_MS,
          double: doDouble,
          winkSide: 0
        });
        scheduleNextBlink(state);
      }
    }

    // Compute targets for current state
    let tGazeX = 0;
    let tGazeY = 0;
    let tHeadYaw = 0;
    let tHeadPitch = 0;
    let tHeadRoll = 0;
    let tHeadNod = 0;
    let tLeanZoom = 0;
    let tBrowL = 0;
    let tBrowR = 0;
    let tHappySquint = 0;
    let tSleepyDroop = 0;
    let tEyeWide = 0;
    let tMouthHint = 0;
    let tSmile = 0;
    let tCheekBlush = 0;
    let tCheekSquishSide = 0;
    let tCheekSquishAmount = 0;
    let tThinkingAura = 0;

    let breathFreq = 1.48;
    let breathAmp = 1.0;
    let breathChestBoost = 0;
    let swayBoost = 1.0;

    let reactionWinkL = 0;
    let reactionWinkR = 0;
    let reactionHasWink = false;

    if (state === AVATAR_FSM_STATES.REACTING && activeReaction !== null) {
      const r = activeReaction;
      const u = clamp(r.elapsedSec / Math.max(0.05, r.durationSec), 0, 1);
      const env = smoothWindow(u, 0.10, 0.22);

      switch (r.kind) {
        case 'pat':
          tHappySquint = 0.95 * env;
          tHeadNod = -0.35 * env;
          tHeadRoll = (0.087 + Math.sin(r.elapsedSec * 5.2) * 0.025) * env;
          tLeanZoom = 0.03 * env;
          tSmile = 0.85 * env;
          tCheekBlush = 0.78 * env;
          break;
        case 'poke': {
          const s = r.side === -1 ? -1 : 1;
          tCheekSquishSide = s;
          if (r.elapsedSec < 0.28) {
            const pEnv = smoothWindow(r.elapsedSec / 0.28, 0.12, 0.12);
            tEyeWide = 0.75 * Math.max(0.65, pEnv);
            tHeadRoll = -s * 0.131;
            tCheekSquishAmount = 0.85;
            tMouthHint = 0.35;
            tGazeX = s * 0.45;
            tLeanZoom = -0.02;
          } else {
            const decay = clamp(1 - (r.elapsedSec - 0.28) / 0.35, 0, 1);
            const settleEnv = smoothWindow(clamp((r.elapsedSec - 0.28) / Math.max(0.1, r.durationSec - 0.28), 0, 1), 0.12, 0.25);
            tCheekSquishAmount = 0.85 * decay;
            tHeadRoll = -s * 0.045 * settleEnv;
            tGazeX = s * 0.18 * settleEnv;
            tSmile = 0.55 * settleEnv;
            tCheekBlush = 0.55 * settleEnv;
          }
          break;
        }
        case 'hug':
          tHappySquint = 0.88 * env;
          tLeanZoom = 0.075 * env;
          tHeadRoll = 0.070 * Math.sin(r.elapsedSec * 3.1) * env;
          tSmile = 0.80 * env;
          tCheekBlush = 0.85 * env;
          break;
        case 'heart': {
          const winkEnv = smoothWindow(u, 0.10, 0.22);
          reactionHasWink = true;
          if (r.side === 1) {
            reactionWinkR = winkEnv;
            reactionWinkL = 0;
          } else {
            reactionWinkL = winkEnv;
            reactionWinkR = 0;
          }
          tHappySquint = 0.65 * env;
          tHeadRoll = 0.131 * env;
          tHeadNod = 0.28 * Math.sin(u * Math.PI * 2) * env;
          tSmile = 0.90 * env;
          tCheekBlush = 0.75 * env;
          break;
        }
        case 'flower':
          tGazeY = u < 0.45 ? 0.35 * smoothWindow(u / 0.45, 0.15, 0.15) : 0;
          tHappySquint = (u >= 0.40 ? 0.55 : 0.22) * env;
          tHeadRoll = 0.079 * Math.sin(r.elapsedSec * 3.4) * env;
          tHeadNod = -0.22 * env;
          tSmile = 0.82 * env;
          tCheekBlush = 0.65 * env;
          break;
        case 'lift':
          tEyeWide = 0.85 * env;
          tBrowL = 0.55 * env;
          tBrowR = 0.55 * env;
          tHeadNod = 0.42 * env;
          tLeanZoom = 0.055 * env;
          tHeadRoll = 0.087 * Math.sin(r.elapsedSec * 4.0) * env;
          tMouthHint = 0.55 * env;
          tSmile = 0.85 * env;
          tCheekBlush = 0.50 * env;
          break;
        case 'night':
          tSleepyDroop = 0.72 * Math.max(0.55, env);
          tHeadNod = -0.45 * env;
          tSmile = 0.45 * env;
          breathFreq = 0.88;
          breathAmp = 1.12;
          swayBoost = 0.45;
          break;
        case 'tap':
          tSmile = 0.68 * env;
          tCheekBlush = 0.45 * env;
          tHeadRoll = 0.06 * env;
          tHeadNod = -0.22 * env;
          tLeanZoom = 0.02 * env;
          break;
        case 'wink': {
          const winkEnv = smoothWindow(u, 0.10, 0.22);
          reactionHasWink = true;
          if (r.side === 1) {
            reactionWinkR = winkEnv;
            reactionWinkL = 0;
          } else {
            reactionWinkL = winkEnv;
            reactionWinkR = 0;
          }
          tHappySquint = 0.45 * env;
          tHeadRoll = (r.side === 1 ? -1 : 1) * 0.085 * env;
          tSmile = 0.72 * env;
          tCheekBlush = 0.35 * env;
          break;
        }
        default:
          break;
      }
    } else if (state === AVATAR_FSM_STATES.SPEAKING) {
      const e = clamp(speakingEnergy, 0, 1);
      tGazeX = Math.sin(elapsedSec * 0.9) * 0.08;
      tGazeY = -0.04;
      tHeadNod = Math.sin(elapsedSec * 5.2) * (0.10 + 0.18 * e);
      tHeadRoll = Math.sin(elapsedSec * 1.4) * 0.045;
      tHeadPitch = -0.05 - 0.08 * e;
      tLeanZoom = 0.018 + 0.012 * e;
      tBrowL = 0.12 + 0.14 * e;
      tBrowR = 0.12 + 0.14 * e;
      tMouthHint = e;
      tSmile = 0.26 + 0.16 * e;
      breathFreq = 1.62;
    } else if (state === AVATAR_FSM_STATES.THINKING) {
      const inSecondaryGlance = thinkSecondaryGlanceRemaining > 0;
      if (inSecondaryGlance) {
        tGazeX = -thinkSide * 0.36;
        tGazeY = -0.30;
        tHeadNod = -0.18;
      } else {
        tGazeX = thinkSide * 0.62;
        tGazeY = -0.52;
        tHeadNod = 0;
      }
      tHeadYaw = thinkSide * 0.24;
      tHeadRoll = thinkSide * 0.11 + Math.sin(thinkElapsedSec * 0.55 * Math.PI * 2) * 0.02;
      tHeadPitch = -0.22;
      tBrowL = -0.25;
      tBrowR = 0.30;
      tSmile = -0.10;
      tThinkingAura = 1.0;
      breathFreq = 1.02;
      breathAmp = 1.08;
      swayBoost = 0.55;
    } else if (state === AVATAR_FSM_STATES.LISTENING) {
      tGazeY = 0.32;
      tGazeX = (caretProgress - 0.5) * 0.24;
      tLeanZoom = 0.028;
      tHeadRoll = 0.061 + (caretProgress - 0.5) * 0.025;
      tHeadNod = -0.12;
      tBrowL = 0.15;
      tBrowR = 0.15;
      tSmile = 0.25;
      breathFreq = 1.42;
    } else if (state === AVATAR_FSM_STATES.SLEEPY) {
      tSleepyDroop = 0.48;
      tGazeX = Math.sin(elapsedSec * 0.35) * 0.06;
      tGazeY = 0.14;
      tHeadNod = -0.18;
      tHeadRoll = Math.sin(elapsedSec * 0.45) * 0.04;
      tSmile = 0.16;
      breathFreq = 0.94;
      breathAmp = 1.15;
      swayBoost = 0.45;
    } else {
      // IDLE (with optional activeMicro)
      tGazeX = fixationX;
      tGazeY = fixationY;
      tSmile = 0.12;

      if (activeMicro !== null) {
        const u = clamp(activeMicro.elapsedSec / Math.max(0.1, activeMicro.durationSec), 0, 1);
        const env = smoothWindow(u, 0.18, 0.24);
        switch (activeMicro.kind) {
          case 'curious_tilt':
            tHeadRoll = activeMicro.side * 0.096 * env;
            tBrowL = 0.35 * env;
            tBrowR = 0.35 * env;
            tGazeX = 0;
            tGazeY = -0.04 * env;
            break;
          case 'look_around':
            if (u < 0.55) {
              const p = smoothWindow(u / 0.55, 0.18, 0.18);
              tGazeX = -0.52 * p;
              tGazeY = -0.06 * p;
              tHeadYaw = -0.18 * p;
            } else {
              const p = smoothWindow((u - 0.55) / 0.45, 0.18, 0.25);
              tGazeX = 0;
              tGazeY = 0;
              tHeadYaw = 0;
              tSmile += 0.32 * p;
            }
            break;
          case 'gentle_sigh':
            if (u < 0.45) {
              breathChestBoost = 0.45 * smoothWindow(u / 0.45, 0.2, 0.2);
            } else {
              const ex = smoothWindow((u - 0.45) / 0.55, 0.18, 0.28);
              tSleepyDroop = 0.25 * ex;
              tHeadNod = -0.16 * ex;
            }
            break;
          case 'warm_checkin':
            tLeanZoom = 0.022 * env;
            tSmile += 0.45 * env;
            tHappySquint = 0.22 * env;
            tCheekBlush = 0.15 * env;
            break;
          case 'double_blink_settle':
            tHeadNod = -0.14 * env;
            tHeadRoll = 0;
            break;
          default:
            break;
        }
      }
    }

    // Welcoming micro-settle immediately after exiting thinking
    if (exitWelcomeRemainingSec > 0 && state !== AVATAR_FSM_STATES.THINKING && state !== AVATAR_FSM_STATES.REACTING) {
      const wEnv = clamp(exitWelcomeRemainingSec / 0.45, 0, 1);
      tSmile = Math.max(tSmile, 0.35 * wEnv);
      tHeadNod += -0.10 * wEnv;
    }

    // Emotion overlay
    const emo = computeEmotionOverlay(state);
    tSmile += emo.smile;
    tBrowL += emo.brow;
    tBrowR += emo.brow;
    tCheekBlush += emo.cheekBlush;
    tHappySquint = Math.max(tHappySquint, emo.happySquint);
    tSleepyDroop = Math.max(tSleepyDroop, emo.sleepyDroop);
    tEyeWide = Math.max(tEyeWide, emo.eyeWide);
    tHeadRoll += emo.headRoll;
    tLeanZoom += emo.leanZoom;

    // Pointer gaze blending (suppressed in thinking & reacting; decays smoothly 2.7s..3.5s)
    if (hasPointer && state !== AVATAR_FSM_STATES.THINKING && state !== AVATAR_FSM_STATES.REACTING) {
      const ageSec = (clockMs - pointerAtMs) / 1000;
      if (ageSec >= 0 && ageSec < 3.5) {
        const decay = ageSec <= 2.7 ? 1 : (3.5 - ageSec) / 0.8;
        const baseWeight = state === AVATAR_FSM_STATES.IDLE
          ? 0.55
          : (state === AVATAR_FSM_STATES.SPEAKING || state === AVATAR_FSM_STATES.LISTENING ? 0.25 : 0);
        const w = baseWeight * decay;
        if (w > 0) {
          tGazeX = lerp(tGazeX, pointerX, w);
          tGazeY = lerp(tGazeY, pointerY, w);
        }
      }
    }

    // Integrate spring-damper channels
    [sp.eyeGazeX, sp.vEyeGazeX] = stepSpring(sp.eyeGazeX, sp.vEyeGazeX, clamp(tGazeX, -1, 1), 190, 27.5, dt);
    [sp.eyeGazeY, sp.vEyeGazeY] = stepSpring(sp.eyeGazeY, sp.vEyeGazeY, clamp(tGazeY, -1, 1), 190, 27.5, dt);
    [sp.headYaw, sp.vHeadYaw] = stepSpring(sp.headYaw, sp.vHeadYaw, clamp(tHeadYaw, -1, 1), 28, 10.5, dt);
    [sp.headPitch, sp.vHeadPitch] = stepSpring(sp.headPitch, sp.vHeadPitch, clamp(tHeadPitch, -1, 1), 28, 10.5, dt);
    [sp.headRoll, sp.vHeadRoll] = stepSpring(sp.headRoll, sp.vHeadRoll, clamp(tHeadRoll, -0.22, 0.22), 26, 9.8, dt);
    [sp.headNod, sp.vHeadNod] = stepSpring(sp.headNod, sp.vHeadNod, clamp(tHeadNod, -1, 1), 32, 11.0, dt);
    [sp.leanZoom, sp.vLeanZoom] = stepSpring(sp.leanZoom, sp.vLeanZoom, clamp(tLeanZoom, -0.04, 0.10), 36, 12.0, dt);
    [sp.browLiftL, sp.vBrowLiftL] = stepSpring(sp.browLiftL, sp.vBrowLiftL, clamp(tBrowL, -1, 1), 34, 11.6, dt);
    [sp.browLiftR, sp.vBrowLiftR] = stepSpring(sp.browLiftR, sp.vBrowLiftR, clamp(tBrowR, -1, 1), 34, 11.6, dt);

    // Smooth scalar channels
    sc.happySquint = expApproach(sc.happySquint, clamp(tHappySquint, 0, 1), 14, dt);
    sc.sleepyDroop = expApproach(sc.sleepyDroop, clamp(tSleepyDroop, 0, 0.75), 10, dt);
    sc.eyeWide = expApproach(sc.eyeWide, clamp(tEyeWide, 0, 1), 18, dt);
    sc.mouthHint = expApproach(sc.mouthHint, clamp(tMouthHint, 0, 1), 16, dt);
    sc.smile = expApproach(sc.smile, clamp(tSmile, -0.2, 1.0), 12, dt);
    sc.cheekBlush = expApproach(sc.cheekBlush, clamp(tCheekBlush, 0, 1), 10, dt);
    sc.cheekSquishAmount = expApproach(sc.cheekSquishAmount, clamp(tCheekSquishAmount, 0, 1), 20, dt);
    sc.cheekSquishSide = sc.cheekSquishAmount > 0.01 ? (tCheekSquishSide || sc.cheekSquishSide) : 0;
    sc.thinkingAura = expApproach(sc.thinkingAura, clamp(tThinkingAura, 0, 1), 12, dt);

    // Blink computation (with closed-eye attenuation and wink asymmetry)
    const rawBlink = blinkActive ? sampleBlinkWeight(blinkElapsedMs, blinkDurationMs) : 0;
    let bL = blinkWinkSide === 1 ? 0 : rawBlink;
    let bR = blinkWinkSide === -1 ? 0 : rawBlink;
    if (reactionHasWink) {
      bL = reactionWinkL;
      bR = reactionWinkR;
    }
    const openScale = eyeOpennessHint === 'closed' ? CLOSED_EYE_BLINK_SCALE : 1.0;
    sc.blinkL = clamp(bL * openScale, 0, 1);
    sc.blinkR = clamp(bR * openScale, 0, 1);

    // Organic respiration (0.38 rad head lag) and upper-body sway
    breathPhase += dt * breathFreq;
    swayClockSec += dt;
    const rawChest = (Math.sin(breathPhase) + 0.16 * Math.sin(2 * breathPhase - 0.7)) * 0.86 * breathAmp + breathChestBoost;
    const headPhase = breathPhase - 0.38;
    const rawHead = (Math.sin(headPhase) + 0.14 * Math.sin(2 * headPhase - 0.7)) * 0.82 * breathAmp;
    sc.breathChest = clamp(rawChest, -1, 1);
    sc.breathHead = clamp(rawHead, -1, 1);

    const rawSwayX = (Math.sin(swayClockSec * 0.63) * 0.65 + Math.sin(swayClockSec * 1.17 + 1.2) * 0.35) * swayBoost;
    const rawSwayY = Math.cos(swayClockSec * 0.49 + 0.4) * 0.55 * swayBoost;
    sc.swayX = clamp(rawSwayX, -1, 1);
    sc.swayY = clamp(rawSwayY, -1, 1);
  }

  function buildSnapshot() {
    const state = resolveState();
    const subAction = (!reducedMotion && state === AVATAR_FSM_STATES.IDLE && activeMicro)
      ? activeMicro.kind
      : null;
    const reactionKind = state === AVATAR_FSM_STATES.REACTING && activeReaction
      ? activeReaction.kind
      : null;

    if (reducedMotion) {
      return {
        state,
        subAction: null,
        reactionKind,
        emotion,
        blinkL: 0,
        blinkR: 0,
        happySquint: 0,
        sleepyDroop: 0,
        eyeWide: 0,
        eyeGazeX: 0,
        eyeGazeY: 0,
        browLiftL: 0,
        browLiftR: 0,
        headYaw: 0,
        headPitch: 0,
        headRoll: 0,
        headNod: 0,
        leanZoom: 0,
        breathChest: 0,
        breathHead: 0,
        swayX: 0,
        swayY: 0,
        mouthHint: 0,
        smile: 0,
        cheekBlush: 0,
        cheekSquishSide: 0,
        cheekSquishAmount: 0,
        thinkingAura: 0,
        blinkCount
      };
    }

    const maxBlink = eyeOpennessHint === 'closed' ? CLOSED_EYE_BLINK_SCALE : 1;
    return {
      state,
      subAction,
      reactionKind,
      emotion,
      blinkL: clamp(sc.blinkL, 0, maxBlink),
      blinkR: clamp(sc.blinkR, 0, maxBlink),
      happySquint: clamp(sc.happySquint, 0, 1),
      sleepyDroop: clamp(sc.sleepyDroop, 0, 0.75),
      eyeWide: clamp(sc.eyeWide, 0, 1),
      eyeGazeX: clamp(sp.eyeGazeX, -1, 1),
      eyeGazeY: clamp(sp.eyeGazeY, -1, 1),
      browLiftL: clamp(sp.browLiftL, -1, 1),
      browLiftR: clamp(sp.browLiftR, -1, 1),
      headYaw: clamp(sp.headYaw, -1, 1),
      headPitch: clamp(sp.headPitch, -1, 1),
      headRoll: clamp(sp.headRoll, -0.22, 0.22),
      headNod: clamp(sp.headNod, -1, 1),
      leanZoom: clamp(sp.leanZoom, -0.04, 0.10),
      breathChest: clamp(sc.breathChest, -1, 1),
      breathHead: clamp(sc.breathHead, -1, 1),
      swayX: clamp(sc.swayX, -1, 1),
      swayY: clamp(sc.swayY, -1, 1),
      mouthHint: clamp(sc.mouthHint, 0, 1),
      smile: clamp(sc.smile, -0.2, 1.0),
      cheekBlush: clamp(sc.cheekBlush, 0, 1),
      cheekSquishSide: sc.cheekSquishSide === -1 ? -1 : sc.cheekSquishSide === 1 ? 1 : 0,
      cheekSquishAmount: clamp(sc.cheekSquishAmount, 0, 1),
      thinkingAura: clamp(sc.thinkingAura, 0, 1),
      blinkCount
    };
  }

  function reset() {
    rand = hasSeed ? createMulberry32(originalSeed) : () => Math.random();
    clockMs = initialClockMs;
    elapsedSec = 0;
    thinkingFlag = false;
    listeningFlag = false;
    speakingFlag = false;
    dreamingFlag = false;
    nightMode = false;
    emotion = 'neutral';
    caretProgress = 0.5;
    speakingEnergy = 0;
    idleElapsedSec = 0;
    sleepyTailRemainingSec = 0;
    blinkCount = 0;
    blinkActive = false;
    blinkElapsedMs = 0;
    blinkDurationMs = BASE_BLINK_MS;
    blinkWinkSide = 0;
    pendingSecondBlink = false;
    secondBlinkDelaySec = 0;
    fixationX = 0;
    fixationY = 0;
    pointerX = 0;
    pointerY = 0;
    pointerAtMs = -1e9;
    hasPointer = false;
    thinkSide = -1;
    thinkElapsedSec = 0;
    thinkSecondaryGlanceRemaining = 0;
    nextThinkSecondaryGlanceAt = 3.2;
    exitWelcomeRemainingSec = 0;
    activeMicro = null;
    lastMicroIndex = -1;
    activeReaction = null;
    breathPhase = 0;
    swayClockSec = 0;
    zeroAllKinematics();
    scheduleNextBlink(AVATAR_FSM_STATES.IDLE);
    scheduleNextFixation();
    scheduleNextMicro();
  }

  // Initialize schedules deterministically
  scheduleNextBlink(AVATAR_FSM_STATES.IDLE);
  scheduleNextFixation();
  scheduleNextMicro();

  return {
    setActivity(activityId) {
      const id = typeof activityId === 'string' ? activityId.trim().toLowerCase() : 'idle';
      if (id === 'preparing' || id === 'recognizing' || id === 'responding') {
        speakingFlag = false;
        listeningFlag = false;
        dreamingFlag = false;
        enterThinking();
      } else if (id === 'replying' || id === 'speaking') {
        if (thinkingFlag) exitThinking();
        listeningFlag = false;
        dreamingFlag = false;
        activeReaction = null;
        activeMicro = null;
        sleepyTailRemainingSec = 0;
        speakingFlag = true;
      } else if (id === 'listening' || id === 'recording') {
        if (thinkingFlag) exitThinking();
        speakingFlag = false;
        dreamingFlag = false;
        activeMicro = null;
        sleepyTailRemainingSec = 0;
        listeningFlag = true;
      } else if (id === 'dreaming') {
        if (thinkingFlag) exitThinking();
        speakingFlag = false;
        listeningFlag = false;
        activeMicro = null;
        dreamingFlag = true;
      } else {
        if (thinkingFlag) exitThinking();
        speakingFlag = false;
        listeningFlag = false;
        dreamingFlag = false;
      }
    },

    setThinking(active) {
      if (active) {
        enterThinking();
      } else {
        exitThinking();
      }
    },

    setListening(active, nextCaretProgress) {
      const parsed = parseStrictFinite(nextCaretProgress);
      if (Number.isFinite(parsed)) {
        caretProgress = clamp(parsed, 0, 1);
      }
      if (active) {
        listeningFlag = true;
        activeMicro = null;
        sleepyTailRemainingSec = 0;
        idleElapsedSec = 0;
      } else {
        listeningFlag = false;
      }
    },

    setSpeaking(active, energy) {
      const parsed = parseStrictFinite(energy);
      if (Number.isFinite(parsed)) {
        speakingEnergy = clamp(parsed, 0, 1);
      }
      if (active) {
        activeReaction = null;
        activeMicro = null;
        sleepyTailRemainingSec = 0;
        if (thinkingFlag) {
          exitThinking();
        }
        speakingFlag = true;
      } else {
        speakingFlag = false;
        if (!Number.isFinite(parsed)) {
          speakingEnergy = 0;
        }
      }
    },

    setNightMode(active) {
      nightMode = Boolean(active);
    },

    setEmotion(nextEmotion) {
      emotion = normalizeEmotion(nextEmotion);
    },

    setPointerGaze(x, y, nowMs) {
      const px = parseStrictFinite(x);
      const py = parseStrictFinite(y);
      if (!Number.isFinite(px) || !Number.isFinite(py)) return;
      pointerX = clamp(px, -1, 1);
      pointerY = clamp(py, -1, 1);
      const parsedNow = parseStrictFinite(nowMs);
      pointerAtMs = Number.isFinite(parsedNow) ? parsedNow : clockMs;
      hasPointer = true;
    },

    setReducedMotion(reduced) {
      reducedMotion = Boolean(reduced);
      if (reducedMotion) {
        activeMicro = null;
        blinkActive = false;
        pendingSecondBlink = false;
        zeroAllKinematics();
      }
    },

    setEyeOpennessHint(hint) {
      eyeOpennessHint = normalizeOpennessHint(hint);
      if (eyeOpennessHint === 'closed') {
        sc.blinkL = Math.min(sc.blinkL, CLOSED_EYE_BLINK_SCALE);
        sc.blinkR = Math.min(sc.blinkR, CLOSED_EYE_BLINK_SCALE);
      }
    },

    triggerReaction(kind, opts = {}) {
      if (typeof kind !== 'string') return;
      const key = kind.trim().toLowerCase();
      if (!REACTION_KINDS.includes(key)) return;

      activeMicro = null;
      const parsedDur = parseStrictFinite(opts?.durationMs);
      const durationMs = Number.isFinite(parsedDur)
        ? clamp(parsedDur, 300, 6000)
        : DEFAULT_REACTION_DURATION_MS[key];

      const rawSide = parseStrictFinite(opts?.side);
      let side = 0;
      if (key === 'poke') {
        side = rawSide === -1 ? -1 : 1;
      } else if (key === 'heart' || key === 'wink') {
        side = rawSide === 1 ? 1 : -1;
      } else if (rawSide === -1 || rawSide === 1) {
        side = rawSide;
      }

      activeReaction = {
        kind: key,
        elapsedSec: 0,
        durationSec: durationMs / 1000,
        side,
        pokeBlinkFired: false
      };

      if (!reducedMotion) {
        if (key === 'tap') {
          startBlink({ durationMs: BASE_BLINK_MS, double: false, winkSide: 0 });
        } else if (key === 'night') {
          startBlink({ durationMs: SLEEPY_BLINK_MS, double: false, winkSide: 0 });
        }
      }
    },

    triggerBlink(opts = {}) {
      const rawSide = parseStrictFinite(opts?.winkSide);
      const winkSide = rawSide === -1 ? -1 : rawSide === 1 ? 1 : 0;
      const dur = resolveState() === AVATAR_FSM_STATES.SLEEPY ? SLEEPY_BLINK_MS : BASE_BLINK_MS;
      startBlink({
        durationMs: dur,
        double: Boolean(opts?.double),
        winkSide
      });
    },

    step(dtSec) {
      const parsed = parseStrictFinite(dtSec);
      if (!Number.isFinite(parsed) || parsed <= 0) {
        return buildSnapshot();
      }
      const totalDt = Math.min(parsed, MAX_STEP_DT_SEC);
      const substeps = Math.max(1, Math.ceil(totalDt / SUBSTEP_MAX_SEC));
      const h = totalDt / substeps;
      for (let i = 0; i < substeps; i += 1) {
        stepSub(h);
      }
      return buildSnapshot();
    },

    getSnapshot() {
      return buildSnapshot();
    },

    reset
  };
}
