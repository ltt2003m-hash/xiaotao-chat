import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  AVATAR_FSM_STATES,
  AMBIENT_MICRO_ACTIONS,
  REACTION_KINDS,
  sampleBlinkWeight,
  createAvatarBehaviorFSM
} from '../src/stage/avatarBehaviorFSM.js';
import {
  ZERO_TEXT_VISEME_FRAME,
  createTextCadenceLipSync
} from '../src/stage/textCadenceLipSync.js';
import {
  detectFaceRigFromImageData,
  detectFaceRigFromImage
} from '../src/stage/faceRigDetector.js';
import {
  VIDEO_LOOP_SLOTS,
  resolveVideoLoopSlot,
  createVideoLoopPool
} from '../src/stage/videoLoopPool.js';
import {
  DEFAULT_FACE_RIG,
  createCharacterStore
} from '../src/core/characterStore.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const TESTS = [];
function test(name, fn) {
  TESTS.push({ name, fn });
}

const POSE_VECTOR_KEYS = [
  'state', 'subAction', 'reactionKind', 'emotion',
  'blinkL', 'blinkR', 'happySquint', 'sleepyDroop', 'eyeWide',
  'eyeGazeX', 'eyeGazeY', 'browLiftL', 'browLiftR',
  'headYaw', 'headPitch', 'headRoll', 'headNod', 'leanZoom',
  'breathChest', 'breathHead', 'swayX', 'swayY',
  'mouthHint', 'smile', 'cheekBlush', 'cheekSquishSide',
  'cheekSquishAmount', 'thinkingAura', 'blinkCount'
];

function assertFinitePoseVector(v) {
  assert.equal(Object.keys(v).length, 29, 'AvatarPoseVector must have exact 29 fields');
  for (const k of POSE_VECTOR_KEYS) {
    assert.ok(k in v, `Missing field ${k}`);
  }
  const numericFields = POSE_VECTOR_KEYS.filter(
    (k) => !['state', 'subAction', 'reactionKind', 'emotion'].includes(k)
  );
  for (const k of numericFields) {
    assert.equal(typeof v[k], 'number', `${k} must be number`);
    assert.ok(Number.isFinite(v[k]), `${k} must be finite (got ${v[k]})`);
  }
  assert.ok(v.blinkL >= 0 && v.blinkL <= 1);
  assert.ok(v.blinkR >= 0 && v.blinkR <= 1);
  assert.ok(v.happySquint >= 0 && v.happySquint <= 1);
  assert.ok(v.sleepyDroop >= 0 && v.sleepyDroop <= 0.75);
  assert.ok(v.eyeWide >= 0 && v.eyeWide <= 1);
  assert.ok(v.eyeGazeX >= -1 && v.eyeGazeX <= 1);
  assert.ok(v.eyeGazeY >= -1 && v.eyeGazeY <= 1);
  assert.ok(v.browLiftL >= -1 && v.browLiftL <= 1);
  assert.ok(v.browLiftR >= -1 && v.browLiftR <= 1);
  assert.ok(v.headYaw >= -1 && v.headYaw <= 1);
  assert.ok(v.headPitch >= -1 && v.headPitch <= 1);
  assert.ok(v.headRoll >= -0.22 && v.headRoll <= 0.22);
  assert.ok(v.headNod >= -1 && v.headNod <= 1);
  assert.ok(v.leanZoom >= -0.04 && v.leanZoom <= 0.10);
  assert.ok(v.breathChest >= -1 && v.breathChest <= 1);
  assert.ok(v.breathHead >= -1 && v.breathHead <= 1);
  assert.ok(v.swayX >= -1 && v.swayX <= 1);
  assert.ok(v.swayY >= -1 && v.swayY <= 1);
  assert.ok(v.mouthHint >= 0 && v.mouthHint <= 1);
  assert.ok(v.smile >= -0.2 && v.smile <= 1.0);
  assert.ok(v.cheekBlush >= 0 && v.cheekBlush <= 1);
  assert.ok(v.cheekSquishSide === -1 || v.cheekSquishSide === 0 || v.cheekSquishSide === 1);
  assert.ok(v.cheekSquishAmount >= 0 && v.cheekSquishAmount <= 1);
  assert.ok(v.thinkingAura >= 0 && v.thinkingAura <= 1);
  assert.ok(Number.isInteger(v.blinkCount) && v.blinkCount >= 0);
}

// =========================================================================
// Synthetic RGBA Portrait Generators for faceRigDetector tests
// =========================================================================
function createBlankRgba(w, h, bg = [40, 48, 62, 255]) {
  const buf = new Uint8ClampedArray(w * h * 4);
  for (let i = 0; i < w * h; i += 1) {
    const p = i * 4;
    buf[p] = bg[0];
    buf[p + 1] = bg[1];
    buf[p + 2] = bg[2];
    buf[p + 3] = bg[3];
  }
  return buf;
}

function drawEllipse(buf, w, h, cx, cy, rx, ry, rgba) {
  const x0 = Math.max(0, Math.floor(cx - rx - 1));
  const x1 = Math.min(w - 1, Math.ceil(cx + rx + 1));
  const y0 = Math.max(0, Math.floor(cy - ry - 1));
  const y1 = Math.min(h - 1, Math.ceil(cy + ry + 1));
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const dx = (x - cx) / Math.max(0.5, rx);
      const dy = (y - cy) / Math.max(0.5, ry);
      if (dx * dx + dy * dy <= 1) {
        const p = (y * w + x) * 4;
        buf[p] = rgba[0];
        buf[p + 1] = rgba[1];
        buf[p + 2] = rgba[2];
        buf[p + 3] = rgba[3];
      }
    }
  }
}

function drawRect(buf, w, h, x0, y0, x1, y1, rgba) {
  const ax = Math.max(0, Math.floor(x0));
  const bx = Math.min(w - 1, Math.ceil(x1));
  const ay = Math.max(0, Math.floor(y0));
  const by = Math.min(h - 1, Math.ceil(y1));
  for (let y = ay; y <= by; y += 1) {
    for (let x = ax; x <= bx; x += 1) {
      const p = (y * w + x) * 4;
      buf[p] = rgba[0];
      buf[p + 1] = rgba[1];
      buf[p + 2] = rgba[2];
      buf[p + 3] = rgba[3];
    }
  }
}

function makeSyntheticHumanFace({
  w = 128,
  h = 128,
  leftEye = { x: 0.39, y: 0.42 },
  rightEye = { x: 0.61, y: 0.42 },
  mouth = { x: 0.50, y: 0.62 }
} = {}) {
  const buf = createBlankRgba(w, h, [58, 74, 96, 255]);
  const midX = 0.5 * (leftEye.x + rightEye.x) * w;
  const midY = 0.5 * (leftEye.y + rightEye.y) * h;
  const iodPx = Math.hypot((rightEye.x - leftEye.x) * w, (rightEye.y - leftEye.y) * h);
  // Warm human skin oval
  drawEllipse(buf, w, h, midX, midY + 0.25 * iodPx, iodPx * 1.18, iodPx * 1.48, [224, 174, 142, 255]);
  // Realistic thin human eyes (sclera + dark iris + upper lid line)
  for (const eye of [leftEye, rightEye]) {
    const ex = eye.x * w;
    const ey = eye.y * h;
    drawEllipse(buf, w, h, ex, ey, iodPx * 0.22, iodPx * 0.11, [242, 238, 232, 255]);
    drawEllipse(buf, w, h, ex, ey, iodPx * 0.11, iodPx * 0.10, [42, 28, 22, 255]);
    drawRect(buf, w, h, ex - iodPx * 0.22, ey - iodPx * 0.11, ex + iodPx * 0.22, ey - iodPx * 0.08, [34, 24, 20, 255]);
  }
  // Rosy lips
  drawEllipse(buf, w, h, mouth.x * w, mouth.y * h, iodPx * 0.28, iodPx * 0.10, [196, 84, 92, 255]);
  drawRect(buf, w, h, mouth.x * w - iodPx * 0.22, mouth.y * h, mouth.x * w + iodPx * 0.22, mouth.y * h + 1, [110, 42, 48, 255]);
  return buf;
}

function makeSyntheticAnimeFace({
  w = 128,
  h = 128,
  leftEye = { x: 0.37, y: 0.44 },
  rightEye = { x: 0.63, y: 0.44 },
  mouth = { x: 0.50, y: 0.65 },
  withBangsBar = false
} = {}) {
  const buf = createBlankRgba(w, h, [232, 238, 248, 255]);
  const midX = 0.5 * (leftEye.x + rightEye.x) * w;
  const midY = 0.5 * (leftEye.y + rightEye.y) * h;
  const iodPx = Math.hypot((rightEye.x - leftEye.x) * w, (rightEye.y - leftEye.y) * h);
  // Anime peach/cream face oval
  drawEllipse(buf, w, h, midX, midY + 0.18 * iodPx, iodPx * 1.15, iodPx * 1.38, [252, 224, 206, 255]);
  // Optional solid dark straight bangs bar across forehead
  if (withBangsBar) {
    drawRect(
      buf,
      w,
      h,
      midX - iodPx * 1.05,
      midY - iodPx * 0.92,
      midX + iodPx * 1.05,
      midY - iodPx * 0.46,
      [34, 30, 44, 255]
    );
  }
  // Tall glossy anime eyes with colored iris, thick upper lash, and bright white catchlights
  for (const eye of [leftEye, rightEye]) {
    const ex = eye.x * w;
    const ey = eye.y * h;
    drawEllipse(buf, w, h, ex, ey, iodPx * 0.24, iodPx * 0.23, [38, 72, 138, 255]);
    drawEllipse(buf, w, h, ex, ey + 1, iodPx * 0.15, iodPx * 0.16, [24, 36, 78, 255]);
    drawRect(buf, w, h, ex - iodPx * 0.25, ey - iodPx * 0.24, ex + iodPx * 0.25, ey - iodPx * 0.17, [22, 18, 28, 255]);
    drawEllipse(buf, w, h, ex - iodPx * 0.08, ey - iodPx * 0.08, 2.2, 2.2, [255, 255, 255, 255]);
  }
  // Soft pink anime lips
  drawEllipse(buf, w, h, mouth.x * w, mouth.y * h, iodPx * 0.19, iodPx * 0.08, [226, 114, 128, 255]);
  return buf;
}

function makeClosedEyeAnimeFace({ w = 128, h = 128 } = {}) {
  const leftEye = { x: 0.38, y: 0.44 };
  const rightEye = { x: 0.62, y: 0.44 };
  const mouth = { x: 0.50, y: 0.63 };
  const buf = createBlankRgba(w, h, [235, 240, 246, 255]);
  const midX = 0.5 * w;
  const midY = 0.44 * h;
  const iodPx = 0.24 * w;
  // Bright peach chibi face
  drawEllipse(buf, w, h, midX, midY + 0.15 * iodPx, iodPx * 1.18, iodPx * 1.35, [252, 224, 206, 255]);
  // Thin ^ ^ smiling curved lashes (only 2px vertical thickness, zero catchlight)
  for (const eye of [leftEye, rightEye]) {
    const ex = Math.round(eye.x * w);
    const ey = Math.round(eye.y * h);
    const halfSpan = Math.round(iodPx * 0.24);
    for (let dx = -halfSpan; dx <= halfSpan; dx += 1) {
      const t = dx / Math.max(1, halfSpan);
      const arcY = Math.round(ey - (1 - t * t) * 2.5);
      for (let dy = 0; dy <= 1; dy += 1) {
        const px = ex + dx;
        const py = arcY + dy;
        if (px >= 0 && px < w && py >= 0 && py < h) {
          const p = (py * w + px) * 4;
          buf[p] = 32;
          buf[p + 1] = 24;
          buf[p + 2] = 28;
          buf[p + 3] = 255;
        }
      }
    }
  }
  drawEllipse(buf, w, h, mouth.x * w, mouth.y * h, iodPx * 0.20, iodPx * 0.08, [224, 108, 124, 255]);
  return buf;
}

function makeMascotFace({ w = 128, h = 128 } = {}) {
  // Non-skin cool cyan/mint mascot on dark navy backdrop (tests saliency fallback!)
  const buf = createBlankRgba(w, h, [26, 32, 52, 255]);
  const leftEye = { x: 0.39, y: 0.44 };
  const rightEye = { x: 0.61, y: 0.44 };
  const mouth = { x: 0.50, y: 0.62 };
  const iodPx = 0.22 * w;
  drawEllipse(buf, w, h, 0.5 * w, 0.48 * h, iodPx * 1.25, iodPx * 1.32, [132, 212, 228, 255]);
  for (const eye of [leftEye, rightEye]) {
    const ex = eye.x * w;
    const ey = eye.y * h;
    drawEllipse(buf, w, h, ex, ey, iodPx * 0.19, iodPx * 0.19, [18, 22, 34, 255]);
    drawEllipse(buf, w, h, ex - 2, ey - 2, 1.8, 1.8, [255, 255, 255, 255]);
  }
  drawEllipse(buf, w, h, mouth.x * w, mouth.y * h, iodPx * 0.22, iodPx * 0.09, [230, 98, 118, 255]);
  return buf;
}

// =========================================================================
// T01: FSM Exports, Deterministic Seed (0 & 42), 29-Field Schema & Blink Curve
// =========================================================================
test('T01: avatarBehaviorFSM exports, deterministic seed (0 & 42), 29-field schema & sampleBlinkWeight', () => {
  assert.ok(Object.isFrozen(AVATAR_FSM_STATES));
  assert.ok(Object.isFrozen(AMBIENT_MICRO_ACTIONS));
  assert.ok(Object.isFrozen(REACTION_KINDS));
  assert.equal(AMBIENT_MICRO_ACTIONS.length, 5);
  assert.equal(REACTION_KINDS.length, 9);

  // sampleBlinkWeight biological curve + strict finite input hardening
  assert.equal(sampleBlinkWeight(0), 0);
  assert.equal(sampleBlinkWeight(-10), 0);
  assert.equal(sampleBlinkWeight(195), 0);
  assert.equal(sampleBlinkWeight(250), 0);
  assert.equal(sampleBlinkWeight(65), 1);
  assert.equal(sampleBlinkWeight(75), 1);
  assert.equal(sampleBlinkWeight(85), 1);
  assert.ok(sampleBlinkWeight(35) > 0.5);
  assert.ok(sampleBlinkWeight(140) < 0.5);
  assert.equal(sampleBlinkWeight(120, 320), 1); // scaled 320ms sleepy blink dwell
  for (const bad of [NaN, Infinity, -Infinity, null, undefined, '', '  ', false, [], [75], {}]) {
    assert.equal(sampleBlinkWeight(bad), 0);
  }

  // Deterministic reproducibility for seed: 0 AND seed: 42
  const fsm0a = createAvatarBehaviorFSM({ seed: 0, initialClockMs: 1000 });
  const fsm0b = createAvatarBehaviorFSM({ seed: 0, initialClockMs: 1000 });
  const fsm42a = createAvatarBehaviorFSM({ seed: 42, initialClockMs: 1000 });
  const fsm42b = createAvatarBehaviorFSM({ seed: 42, initialClockMs: 1000 });

  // Exact 14-method API
  for (const method of [
    'setActivity', 'setThinking', 'setListening', 'setSpeaking',
    'setNightMode', 'setEmotion', 'setPointerGaze', 'setReducedMotion',
    'setEyeOpennessHint', 'triggerReaction', 'triggerBlink', 'step',
    'getSnapshot', 'reset'
  ]) {
    assert.equal(typeof fsm42a[method], 'function', `Missing method ${method}`);
  }

  let s0a;
  let s0b;
  let s42a;
  let s42b;
  let differsBetweenSeeds = false;
  for (let i = 0; i < 600; i += 1) {
    s0a = fsm0a.step(0.05);
    s0b = fsm0b.step(0.05);
    s42a = fsm42a.step(0.05);
    s42b = fsm42b.step(0.05);
    assert.deepEqual(s0a, s0b, 'seed: 0 must be 100% deterministic');
    assert.deepEqual(s42a, s42b, 'seed: 42 must be 100% deterministic');
    if (Math.abs(s0a.eyeGazeX - s42a.eyeGazeX) > 1e-4 || s0a.blinkCount !== s42a.blinkCount) {
      differsBetweenSeeds = true;
    }
  }
  assertFinitePoseVector(s0a);
  assertFinitePoseVector(s42a);
  assert.ok(differsBetweenSeeds, 'Different seeds (0 vs 42) must diverge');
});

// =========================================================================
// T02: Biological Blink Scheduler, Double-Blink, Closed-Eye Attenuation & Wink
// =========================================================================
test('T02: biological blink intervals, double-blink frequency, closed-eye attenuation & wink asymmetry', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 101 });
  let prevCount = 0;
  let doubleBlinks = 0;
  let lastBlinkTime = -10;
  let t = 0;

  for (let i = 0; i < 18000; i += 1) {
    t += 0.01;
    const snap = fsm.step(0.01);
    assert.ok(snap.blinkCount >= prevCount, 'blinkCount must be monotonic');
    if (snap.blinkCount > prevCount) {
      const gap = t - lastBlinkTime;
      if (lastBlinkTime > 0 && gap < 0.75) {
        doubleBlinks += 1;
      }
      lastBlinkTime = t;
      prevCount = snap.blinkCount;
    }
  }
  // Over 180s with 2.5–6.2s interval, expect ~30–80 blinks and at least 2 double-blinks
  assert.ok(prevCount >= 25 && prevCount <= 100, `Unexpected blink count in 180s: ${prevCount}`);
  assert.ok(doubleBlinks >= 2, `Expected double blinks over 180s, got ${doubleBlinks}`);

  // Closed-eye attenuation <= 0.2
  const closedFsm = createAvatarBehaviorFSM({ seed: 7, eyeOpennessHint: 'closed' });
  closedFsm.triggerBlink();
  let maxBlink = 0;
  for (let i = 0; i < 25; i += 1) {
    const s = closedFsm.step(0.01);
    maxBlink = Math.max(maxBlink, s.blinkL, s.blinkR);
  }
  assert.ok(maxBlink > 0.05 && maxBlink <= 0.2, `Closed-eye blink must be attenuated <=0.2 (got ${maxBlink})`);

  // Dynamic setEyeOpennessHint('closed') mid-blink must immediately clamp getSnapshot() & step(0)
  const dynClosedFsm = createAvatarBehaviorFSM({ seed: 5, eyeOpennessHint: 'open' });
  dynClosedFsm.triggerBlink();
  const openPeak = dynClosedFsm.step(0.075);
  assert.ok(openPeak.blinkL > 0.9, `Expected full open-eye blink peak before hint change (got ${openPeak.blinkL})`);
  dynClosedFsm.setEyeOpennessHint('closed');
  assert.ok(dynClosedFsm.getSnapshot().blinkL <= 0.15, `Immediate getSnapshot().blinkL must clamp <=0.15 (got ${dynClosedFsm.getSnapshot().blinkL})`);
  assert.ok(dynClosedFsm.step(0).blinkL <= 0.15, `step(0).blinkL must clamp <=0.15 (got ${dynClosedFsm.step(0).blinkL})`);

  // Single-eye wink via triggerBlink({ winkSide: -1 })
  const winkFsm = createAvatarBehaviorFSM({ seed: 9 });
  winkFsm.triggerBlink({ winkSide: -1 });
  const peak = winkFsm.step(0.075);
  assert.ok(peak.blinkL > 0.5, `Left eye should close on winkSide=-1 (got ${peak.blinkL})`);
  assert.ok(peak.blinkR < 0.05, `Right eye should stay open on winkSide=-1 (got ${peak.blinkR})`);
});

// =========================================================================
// T03: Saccadic Fixations, Pointer Decay (3.5s) & Listening Caret Tracking
// =========================================================================
test('T03: saccadic gaze fixations, pointer gaze 3.5s decay, and listening caretProgress', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 23, initialClockMs: 5000 });
  const gazeSamples = [];
  for (let i = 0; i < 200; i += 1) {
    gazeSamples.push(fsm.step(0.05).eyeGazeX);
  }
  const minG = Math.min(...gazeSamples);
  const maxG = Math.max(...gazeSamples);
  assert.ok(maxG - minG > 0.15, `Expected saccadic gaze variation in 10s (spread=${maxG - minG})`);

  // Pointer gaze tracking and exact decay after 3.5s
  const ptrFsm = createAvatarBehaviorFSM({ seed: 23, initialClockMs: 10000 });
  ptrFsm.setPointerGaze(1.0, -0.8);
  const tracked = ptrFsm.step(0.3);
  assert.ok(tracked.eyeGazeX > 0.35, `Expected strong rightward pointer pull (got ${tracked.eyeGazeX})`);
  assert.ok(tracked.eyeGazeY < -0.25, `Expected upward pointer pull (got ${tracked.eyeGazeY})`);

  // Advance past 3.5s inactivity -> pointer influence fully gone
  const refFsm = createAvatarBehaviorFSM({ seed: 23, initialClockMs: 10000 });
  refFsm.step(0.3);
  const afterDecay = ptrFsm.step(4.2);
  const refAfter = refFsm.step(4.2);
  assert.ok(
    Math.abs(afterDecay.eyeGazeX - refAfter.eyeGazeX) < 0.05,
    `Pointer gaze should decay to 0 after 3.5s (diff=${Math.abs(afterDecay.eyeGazeX - refAfter.eyeGazeX)})`
  );

  // Listening downward gaze + caretProgress horizontal tracking + forward lean
  const listenFsm = createAvatarBehaviorFSM({ seed: 11 });
  listenFsm.setListening(true, 0.05);
  const leftCaret = listenFsm.step(0.5);
  assert.equal(leftCaret.state, AVATAR_FSM_STATES.LISTENING);
  assert.ok(leftCaret.eyeGazeY > 0.22, `Listening should look down at composer (got ${leftCaret.eyeGazeY})`);
  assert.ok(leftCaret.leanZoom > 0.015, `Listening should lean forward (got ${leftCaret.leanZoom})`);

  listenFsm.setListening(true, 0.95);
  const rightCaret = listenFsm.step(0.5);
  assert.ok(
    rightCaret.eyeGazeX > leftCaret.eyeGazeX + 0.12,
    `Caret progress 0.05->0.95 should pan gaze right (${leftCaret.eyeGazeX} -> ${rightCaret.eyeGazeX})`
  );
});

// =========================================================================
// T04: Contemplative Thinking Choreography, Secondary Glance, Exit & setActivity
// =========================================================================
test('T04: thinking entry blink, gaze/roll/brow alternation, >3.2s secondary glance, <16ms exit & setActivity', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 31 });
  const beforeBlinks = fsm.getSnapshot().blinkCount;

  // Turn 1 thinking
  fsm.setThinking(true);
  assert.equal(fsm.getSnapshot().state, AVATAR_FSM_STATES.THINKING);
  assert.equal(fsm.getSnapshot().blinkCount, beforeBlinks + 1, 'Entry blink must fire on thinking');

  const blinkPeak = fsm.step(0.075);
  assert.ok(blinkPeak.blinkL > 0.8 && blinkPeak.blinkR > 0.8, 'Entry blink should peak cleanly');

  const hold1 = fsm.step(0.55);
  assert.ok(Math.abs(hold1.eyeGazeX) >= 0.45, `Thinking gazeX must be unmistakable (got ${hold1.eyeGazeX})`);
  assert.ok(hold1.eyeGazeY <= -0.35, `Thinking gazeY must look upward (got ${hold1.eyeGazeY})`);
  assert.ok(Math.abs(hold1.headRoll) >= 0.06, `Thinking headRoll must be unmistakable (got ${hold1.headRoll})`);
  assert.ok(hold1.browLiftL < -0.15 && hold1.browLiftR > 0.20, 'Thinking must show asymmetric brow');
  assert.ok(hold1.thinkingAura > 0.5, `thinkingAura must rise > 0.5 (got ${hold1.thinkingAura})`);
  const side1 = Math.sign(hold1.eyeGazeX);

  // Advance past 3.2s -> secondary glance shifts gaze toward opposite side
  const glance = fsm.step(2.9);
  assert.ok(
    Math.sign(glance.eyeGazeX) === -side1 || Math.abs(glance.eyeGazeX - hold1.eyeGazeX) > 0.5,
    `Expected >3.2s secondary glance shift (hold1=${hold1.eyeGazeX}, glance=${glance.eyeGazeX})`
  );

  // Instant <16ms exit
  const t0 = performance.now();
  fsm.setThinking(false);
  const afterExit = fsm.getSnapshot();
  const exitMs = performance.now() - t0;
  assert.notEqual(afterExit.state, AVATAR_FSM_STATES.THINKING);
  assert.ok(exitMs < 16, `Exit must be synchronous <16ms (got ${exitMs}ms)`);

  // Turn 2 thinking must alternate side!
  fsm.setThinking(true);
  const hold2 = fsm.step(0.65);
  assert.equal(Math.sign(hold2.eyeGazeX), -side1, 'Thinking side must alternate across turns');
  assert.equal(Math.sign(hold2.headRoll), -side1, 'Thinking headRoll side must alternate across turns');

  // Interruptible immediately by setSpeaking(true)
  fsm.setSpeaking(true, 0.7);
  assert.equal(fsm.getSnapshot().state, AVATAR_FSM_STATES.SPEAKING);

  // All 8 conversationActivity IDs map cleanly
  const activityExpectations = [
    ['preparing', AVATAR_FSM_STATES.THINKING],
    ['recognizing', AVATAR_FSM_STATES.THINKING],
    ['replying', AVATAR_FSM_STATES.SPEAKING],
    ['speaking', AVATAR_FSM_STATES.SPEAKING],
    ['listening', AVATAR_FSM_STATES.LISTENING],
    ['recording', AVATAR_FSM_STATES.LISTENING],
    ['dreaming', AVATAR_FSM_STATES.SLEEPY],
    ['idle', AVATAR_FSM_STATES.IDLE]
  ];
  for (const [actId, expectedState] of activityExpectations) {
    fsm.setActivity(actId);
    assert.equal(fsm.getSnapshot().state, expectedState, `setActivity('${actId}') -> ${expectedState}`);
  }
});

// =========================================================================
// T05: Autonomous ambient_micro (5 Non-Repeating Sub-Acts + Immediate Yield)
// =========================================================================
test('T05: ambient_micro triggers within 5.5-12.5s, visits all 5 non-repeating acts, yields immediately', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 55 });
  let firstTriggerSec = -1;
  const seen = new Set();
  const sequence = [];
  let prevActive = null;

  for (let i = 0; i < 4000; i += 1) {
    const snap = fsm.step(0.05); // up to 200s simulated
    if (snap.subAction !== null && snap.subAction !== prevActive) {
      if (firstTriggerSec < 0) firstTriggerSec = (i + 1) * 0.05;
      if (sequence.length > 0) {
        assert.notEqual(
          snap.subAction,
          sequence[sequence.length - 1],
          `ambient_micro must never repeat consecutively (${snap.subAction})`
        );
      }
      sequence.push(snap.subAction);
      seen.add(snap.subAction);
    }
    prevActive = snap.subAction;
  }

  assert.ok(firstTriggerSec >= 5.0 && firstTriggerSec <= 13.0, `First ambient_micro at ${firstTriggerSec}s`);
  assert.equal(seen.size, 5, `Expected all 5 ambient_micro acts, saw: ${[...seen].join(', ')}`);

  // Yield immediately when user starts typing or thinking
  const yieldFsm = createAvatarBehaviorFSM({ seed: 55 });
  let activeSnap = null;
  for (let i = 0; i < 300; i += 1) {
    const s = yieldFsm.step(0.05);
    if (s.subAction) {
      activeSnap = s;
      break;
    }
  }
  assert.ok(activeSnap && activeSnap.subAction !== null);
  yieldFsm.setListening(true, 0.5);
  assert.equal(yieldFsm.getSnapshot().subAction, null, 'ambient_micro must yield immediately on listening');
});

// =========================================================================
// T06: All 7+2 Reactions & Priority Hierarchy
// =========================================================================
test('T06: all 7+2 reactions choreography (poke squish, heart wink, night sleepy tail) & priority hierarchy', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 77 });

  // pat
  fsm.triggerReaction('pat');
  const patSnap = fsm.step(0.45);
  assert.equal(patSnap.state, AVATAR_FSM_STATES.REACTING);
  assert.equal(patSnap.reactionKind, 'pat');
  assert.ok(patSnap.happySquint > 0.65 && patSnap.cheekBlush > 0.5 && patSnap.smile > 0.5);

  // poke (non-zero cheekSquishSide & cheekSquishAmount + eyeWide recoil)
  fsm.triggerReaction('poke', { side: -1 });
  const pokeSnap = fsm.step(0.14);
  assert.equal(pokeSnap.reactionKind, 'poke');
  assert.equal(pokeSnap.cheekSquishSide, -1);
  assert.ok(pokeSnap.cheekSquishAmount > 0.5, `poke squish expected >0.5 (got ${pokeSnap.cheekSquishAmount})`);
  assert.ok(pokeSnap.eyeWide > 0.5, `poke eyeWide expected >0.5 (got ${pokeSnap.eyeWide})`);

  // hug
  fsm.triggerReaction('hug');
  const hugSnap = fsm.step(0.5);
  assert.ok(hugSnap.leanZoom > 0.045 && hugSnap.happySquint > 0.6 && hugSnap.cheekBlush > 0.6);

  // heart (single-eye wink: blinkL !== blinkR)
  fsm.triggerReaction('heart');
  const heartSnap = fsm.step(0.45);
  assert.notEqual(heartSnap.blinkL, heartSnap.blinkR, 'heart reaction must produce single-eye wink');
  assert.ok(heartSnap.blinkL > 0.7 && heartSnap.blinkR < 0.05);

  // flower & lift & tap & wink
  fsm.triggerReaction('flower');
  assert.ok(fsm.step(0.35).eyeGazeY > 0.15);
  fsm.triggerReaction('lift');
  const liftSnap = fsm.step(0.45);
  assert.ok(liftSnap.eyeWide > 0.5 && liftSnap.browLiftL > 0.3 && liftSnap.mouthHint > 0.3);
  fsm.triggerReaction('tap');
  assert.ok(fsm.step(0.25).smile > 0.4);
  fsm.triggerReaction('wink', { side: 1 });
  const winkSnap = fsm.step(0.35);
  assert.ok(winkSnap.blinkR > 0.7 && winkSnap.blinkL < 0.05);

  // night -> 8s sleepy tail
  fsm.triggerReaction('night', { durationMs: 2000 });
  const nightMid = fsm.step(0.6);
  assert.equal(nightMid.state, AVATAR_FSM_STATES.REACTING);
  assert.ok(nightMid.sleepyDroop > 0.45);
  const afterNight = fsm.step(1.6); // past 2.0s reaction duration
  assert.equal(afterNight.state, AVATAR_FSM_STATES.SLEEPY, 'night reaction must enter 8s sleepy tail');
  const stillSleepy = fsm.step(5.0);
  assert.equal(stillSleepy.state, AVATAR_FSM_STATES.SLEEPY);
  const backToIdle = fsm.step(4.0);
  assert.equal(backToIdle.state, AVATAR_FSM_STATES.IDLE);

  // Priority hierarchy: reacting > speaking > thinking > listening > sleepy > idle
  const prio = createAvatarBehaviorFSM({ seed: 12 });
  prio.setNightMode(true);
  prio.step(20);
  assert.equal(prio.getSnapshot().state, AVATAR_FSM_STATES.SLEEPY);
  prio.setListening(true);
  assert.equal(prio.getSnapshot().state, AVATAR_FSM_STATES.LISTENING);
  prio.setThinking(true);
  assert.equal(prio.getSnapshot().state, AVATAR_FSM_STATES.THINKING);
  prio.setSpeaking(true, 0.6);
  assert.equal(prio.getSnapshot().state, AVATAR_FSM_STATES.SPEAKING);
  prio.triggerReaction('pat');
  assert.equal(prio.getSnapshot().state, AVATAR_FSM_STATES.REACTING);

  // Barge-in symmetry: speaking -> setThinking(true) and speaking + reaction storm -> setThinking(true)
  const barge = createAvatarBehaviorFSM({ seed: 42 });
  barge.setSpeaking(true, 0.8);
  barge.step(0.01);
  assert.equal(barge.getSnapshot().state, AVATAR_FSM_STATES.SPEAKING);
  barge.setThinking(true);
  assert.equal(barge.step(0.001).state, AVATAR_FSM_STATES.THINKING, 'setThinking(true) must clear speakingFlag');
  barge.setSpeaking(true, 0.7);
  barge.triggerReaction('pat');
  barge.triggerReaction('poke', { side: -1 });
  barge.triggerReaction('heart', { side: 1 });
  barge.triggerReaction('night');
  barge.setThinking(true);
  const afterStorm = barge.step(0.001);
  assert.equal(afterStorm.state, AVATAR_FSM_STATES.THINKING, 'setThinking(true) after reaction storm must enter thinking');
  assert.equal(afterStorm.reactionKind, null);
});

// =========================================================================
// T07: reducedMotion Clamp, NaN/Infinity Hardening & reset()
// =========================================================================
test('T07: reducedMotion strict neutral clamp, NaN/Infinity hardening & reset()', () => {
  const fsm = createAvatarBehaviorFSM({ seed: 99, reducedMotion: true });
  fsm.setThinking(true);
  fsm.triggerBlink();
  fsm.triggerReaction('poke');
  const s = fsm.step(1.5);
  assertFinitePoseVector(s);
  assert.equal(s.blinkL, 0);
  assert.equal(s.blinkR, 0);
  assert.equal(s.eyeGazeX, 0);
  assert.equal(s.headRoll, 0);
  assert.equal(s.breathChest, 0);
  assert.equal(s.swayX, 0);
  assert.equal(s.cheekSquishSide, 0);
  assert.equal(s.cheekSquishAmount, 0);
  assert.equal(s.thinkingAura, 0);
  assert.equal(s.blinkCount, 0);
  assert.equal(s.subAction, null);

  // Degenerate inputs must never produce NaN
  const hard = createAvatarBehaviorFSM({ seed: 5 });
  hard.setPointerGaze(NaN, Infinity, 'bad');
  hard.setListening(true, NaN);
  hard.setSpeaking(true, Infinity);
  hard.setEmotion(null);
  hard.triggerReaction('nonexistent');
  for (const dt of [NaN, Infinity, -Infinity, -5, 0, null, undefined, '', {}, []]) {
    assertFinitePoseVector(hard.step(dt));
  }
  assertFinitePoseVector(hard.step(999));

  // reset() restores clean baseline
  hard.reset();
  const r = hard.getSnapshot();
  assertFinitePoseVector(r);
  assert.equal(r.state, AVATAR_FSM_STATES.IDLE);
  assert.equal(r.blinkCount, 0);
  assert.equal(r.emotion, 'neutral');
});

// =========================================================================
// T08: textCadenceLipSync Mandarin/English, [mood:...] Strip, Dual Callbacks, stop & finish
// =========================================================================
test('T08: textCadenceLipSync Mandarin+English, cross-chunk [mood:...] strip, onViseme/onVisemes, stop & <=120ms finish', () => {
  assert.ok(Object.isFrozen(ZERO_TEXT_VISEME_FRAME));
  const receivedSingular = [];
  const receivedPlural = [];
  const lip = createTextCadenceLipSync({
    onViseme: (v) => receivedSingular.push(v),
    onVisemes: (v) => receivedPlural.push(v)
  });

  // Cross-chunk [mood:...] must NOT generate phantom lip motion
  lip.pushTextDelta('[mo');
  lip.pushTextDelta('od:blush,expr:proud]');
  const tagFrame = lip.step(0.05);
  assert.equal(tagFrame.energy, 0);
  assert.equal(tagFrame.open, 0);
  assert.equal(tagFrame.active, false);

  // Adversarial 50KB unclosed [mood:... tag must process in linear time (<20ms)
  const tLinearStart = performance.now();
  lip.pushTextDelta('[mood:' + 'a'.repeat(50000));
  const linearMs = performance.now() - tLinearStart;
  assert.ok(linearMs < 50, `Linear tag stripper too slow (${linearMs}ms)`);
  lip.stop();

  // Mandarin + English streaming with punctuation pause
  lip.pushTextDelta('你好呀，Hello world！');
  let maxEnergy = 0;
  let sawVowel = false;
  let sawPunctuationDip = false;
  let peakBeforeDip = false;
  for (let i = 0; i < 45; i += 1) {
    const f = lip.step(0.03);
    assert.equal(f.open, f.energy, 'open must strictly equal energy');
    assert.ok(f.energy >= 0 && f.energy <= 1);
    maxEnergy = Math.max(maxEnergy, f.energy);
    if (f.aa > 0.1 || f.ih > 0.1 || f.ou > 0.1 || f.ee > 0.1 || f.oh > 0.1) sawVowel = true;
    if (f.energy > 0.25) peakBeforeDip = true;
    if (peakBeforeDip && f.energy < 0.08) sawPunctuationDip = true;
  }
  assert.ok(maxEnergy > 0.30 && maxEnergy <= 0.65, `Soft scale energy expected 0.30..0.65 (got ${maxEnergy})`);
  assert.ok(sawVowel, 'Must produce 5-vowel viseme channels');
  assert.ok(sawPunctuationDip, 'Must dip mouth openness on clause punctuation');
  assert.ok(receivedSingular.length > 0 && receivedPlural.length === receivedSingular.length);

  // Immediate synchronous stop() (<5ms)
  lip.pushTextDelta('继续说话不停顿');
  const activeFrame = lip.step(0.06);
  assert.ok(activeFrame.energy > 0.1 && activeFrame.active);
  const tStop = performance.now();
  lip.stop();
  const stopMs = performance.now() - tStop;
  const afterStop = lip.step(0);
  assert.ok(stopMs < 5, `stop() must be synchronous <5ms (got ${stopMs}ms)`);
  assert.equal(afterStop.energy, 0);
  assert.equal(afterStop.active, false);

  // Smooth finish() decays to exact 0 within <=120ms regardless of queued text
  lip.pushTextDelta('这是一段很长很长还没有播完的文本用来验证收口速度');
  const mid = lip.step(0.06);
  assert.ok(mid.energy > 0.15);
  lip.finish();
  const midDecay = lip.step(0.04);
  assert.ok(midDecay.energy < mid.energy, 'finish() should smoothly decay');
  const finalFrame = lip.step(0.08); // total 120ms after finish()
  assert.equal(finalFrame.energy, 0);
  assert.equal(finalFrame.open, 0);
  assert.equal(finalFrame.active, false);

  // Per-callback clone isolation: mutating frame in onViseme must NOT corrupt onVisemes
  let seenByPlural = null;
  const isoLip = createTextCadenceLipSync({
    onViseme: (v) => {
      v.energy = 999;
      v.open = -1;
      v.aa = -5;
    },
    onVisemes: (v) => {
      seenByPlural = { ...v };
    }
  });
  isoLip.pushTextDelta('你好');
  const isoRet = isoLip.step(0.05);
  assert.ok(seenByPlural !== null, 'onVisemes must be called');
  assert.equal(seenByPlural.energy, isoRet.energy, 'onVisemes must not see mutation from onViseme');
  assert.equal(seenByPlural.open, isoRet.open, 'onVisemes open must stay equal to energy');
  assert.equal(seenByPlural.aa, isoRet.aa);
});

// =========================================================================
// T09: faceRigDetector Synthetic Realistic Human Portrait + Tilted Portrait
// =========================================================================
test('T09: faceRigDetector synthetic realistic human portrait & tilted portrait localization', () => {
  const targetL = { x: 0.39, y: 0.42 };
  const targetR = { x: 0.61, y: 0.42 };
  const targetM = { x: 0.50, y: 0.62 };
  const rgba = makeSyntheticHumanFace({ leftEye: targetL, rightEye: targetR, mouth: targetM });
  const res = detectFaceRigFromImageData(rgba, 128, 128);

  assert.equal(res.source, 'canvas_heuristic');
  assert.ok(res.confidence >= 0.55, `Expected confidence >= 0.55 (got ${res.confidence})`);
  assert.ok(res.eyeAspect >= 0.45 && res.eyeAspect <= 0.68, `Human eyeAspect expected 0.45..0.68 (got ${res.eyeAspect})`);
  assert.equal(res.eyeOpennessHint, 'open');

  const errL = Math.hypot(res.rig.leftEye.x - targetL.x, res.rig.leftEye.y - targetL.y);
  const errR = Math.hypot(res.rig.rightEye.x - targetR.x, res.rig.rightEye.y - targetR.y);
  const errM = Math.hypot(res.rig.mouth.x - targetM.x, res.rig.mouth.y - targetM.y);
  assert.ok(errL <= 0.06, `Left eye error ${errL} > 0.06 (got ${JSON.stringify(res.rig.leftEye)})`);
  assert.ok(errR <= 0.06, `Right eye error ${errR} > 0.06 (got ${JSON.stringify(res.rig.rightEye)})`);
  assert.ok(errM <= 0.08, `Mouth error ${errM} > 0.08 (got ${JSON.stringify(res.rig.mouth)})`);

  // Slightly tilted portrait
  const tiltedRgba = makeSyntheticHumanFace({
    leftEye: { x: 0.39, y: 0.41 },
    rightEye: { x: 0.61, y: 0.44 },
    mouth: { x: 0.49, y: 0.62 }
  });
  const tiltedRes = detectFaceRigFromImageData(tiltedRgba, 128, 128);
  assert.equal(tiltedRes.source, 'canvas_heuristic');
  assert.ok(tiltedRes.rig.leftEye.x < tiltedRes.rig.rightEye.x);
  assert.ok(Math.abs(tiltedRes.rig.leftEye.y - tiltedRes.rig.rightEye.y) <= 0.08);

  // 12-degree tilted portrait with framing dark hair temples
  function drawRotEllipse(buf, w, h, cx, cy, rx, ry, ang, color) {
    const cs = Math.cos(ang);
    const sn = Math.sin(ang);
    const rad = Math.max(rx, ry) + 2;
    for (let y = Math.max(0, Math.floor(cy - rad)); y <= Math.min(h - 1, Math.ceil(cy + rad)); y += 1) {
      for (let x = Math.max(0, Math.floor(cx - rad)); x <= Math.min(w - 1, Math.ceil(cx + rad)); x += 1) {
        const dx = x - cx;
        const dy = y - cy;
        const u = dx * cs + dy * sn;
        const v = -dx * sn + dy * cs;
        if ((u / rx) ** 2 + (v / ry) ** 2 <= 1) {
          const p = (y * w + x) * 4;
          buf[p] = color[0];
          buf[p + 1] = color[1];
          buf[p + 2] = color[2];
          buf[p + 3] = color[3];
        }
      }
    }
  }
  const tw = 128;
  const th = 128;
  const tiltHairBuf = createBlankRgba(tw, th, [210, 220, 235, 255]);
  const ang12 = (12 * Math.PI) / 180;
  const tcx = 64;
  const tcy = 58;
  const tIod = 25.6;
  drawRotEllipse(tiltHairBuf, tw, th, tcx, tcy - 6, tIod * 1.45, tIod * 1.65, ang12, [30, 24, 36, 255]);
  drawRotEllipse(tiltHairBuf, tw, th, tcx, tcy + 2, tIod * 1.12, tIod * 1.38, ang12, [226, 176, 144, 255]);
  drawRotEllipse(tiltHairBuf, tw, th, tcx - tIod * 0.95, tcy - tIod * 0.85, tIod * 0.55, tIod * 0.75, ang12, [30, 24, 36, 255]);
  drawRotEllipse(tiltHairBuf, tw, th, tcx + tIod * 0.95, tcy - tIod * 0.85, tIod * 0.55, tIod * 0.75, ang12, [30, 24, 36, 255]);
  drawRotEllipse(tiltHairBuf, tw, th, tcx, tcy - tIod * 1.25, tIod * 1.2, tIod * 0.5, ang12, [30, 24, 36, 255]);
  const cs12 = Math.cos(ang12);
  const sn12 = Math.sin(ang12);
  const tlx = tcx - (tIod / 2) * cs12 + 6 * sn12;
  const tly = tcy - (tIod / 2) * sn12 - 6 * cs12;
  const trx = tcx + (tIod / 2) * cs12 + 6 * sn12;
  const tryY = tcy + (tIod / 2) * sn12 - 6 * cs12;
  const tmx = tcx - 16 * sn12;
  const tmy = tcy + 16 * cs12;
  for (const [ex, ey] of [[tlx, tly], [trx, tryY]]) {
    drawRotEllipse(tiltHairBuf, tw, th, ex, ey, tIod * 0.22, tIod * 0.12, ang12, [242, 238, 232, 255]);
    drawRotEllipse(tiltHairBuf, tw, th, ex, ey, tIod * 0.12, tIod * 0.11, ang12, [38, 26, 20, 255]);
  }
  drawRotEllipse(tiltHairBuf, tw, th, tmx, tmy, tIod * 0.26, tIod * 0.10, ang12, [196, 84, 92, 255]);
  const tiltHairRes = detectFaceRigFromImageData(tiltHairBuf, tw, th);
  const tiltErrL = Math.hypot(tiltHairRes.rig.leftEye.x - tlx / tw, tiltHairRes.rig.leftEye.y - tly / th);
  const tiltErrR = Math.hypot(tiltHairRes.rig.rightEye.x - trx / tw, tiltHairRes.rig.rightEye.y - tryY / th);
  const tiltErrM = Math.hypot(tiltHairRes.rig.mouth.x - tmx / tw, tiltHairRes.rig.mouth.y - tmy / th);
  const detDeltaY = tiltHairRes.rig.rightEye.y - tiltHairRes.rig.leftEye.y;
  assert.ok(detDeltaY > 0.015, `12-deg tilted portrait must report real non-zero detDeltaY (got ${detDeltaY})`);
  assert.ok(tiltErrL <= 0.05, `12-deg tilted left eye err ${tiltErrL} > 0.05`);
  assert.ok(tiltErrR <= 0.05, `12-deg tilted right eye err ${tiltErrR} > 0.05`);
  assert.ok(tiltErrM <= 0.05, `12-deg tilted mouth err ${tiltErrM} > 0.05`);

  // Non-square tall portrait (100x260) aspect-ratio-aware mouth localization
  const tallW = 100;
  const tallH = 260;
  const tallBuf = createBlankRgba(tallW, tallH, [58, 74, 96, 255]);
  const tallIod = 26.5;
  const tallEyeY = 95;
  const tallMouthY = tallEyeY + 0.85 * tallIod;
  drawEllipse(tallBuf, tallW, tallH, 50, tallEyeY + 6, tallIod * 1.18, tallIod * 1.48, [224, 174, 142, 255]);
  for (const ex of [50 - tallIod / 2, 50 + tallIod / 2]) {
    drawEllipse(tallBuf, tallW, tallH, ex, tallEyeY, tallIod * 0.22, tallIod * 0.11, [242, 238, 232, 255]);
    drawEllipse(tallBuf, tallW, tallH, ex, tallEyeY, tallIod * 0.11, tallIod * 0.10, [40, 28, 22, 255]);
  }
  drawEllipse(tallBuf, tallW, tallH, 50, tallMouthY, tallIod * 0.28, tallIod * 0.10, [196, 84, 92, 255]);
  const tallRes = detectFaceRigFromImageData(tallBuf, tallW, tallH);
  const tallErrM = Math.hypot(tallRes.rig.mouth.x - 0.5, tallRes.rig.mouth.y - tallMouthY / tallH);
  assert.ok(tallErrM < 0.05, `Tall 100x260 mouth error ${tallErrM} >= 0.05 (got ${JSON.stringify(tallRes.rig.mouth)})`);
});

// =========================================================================
// T10: faceRigDetector Synthetic Glossy Anime Portrait & High-Res Downsample
// =========================================================================
test('T10: faceRigDetector synthetic glossy anime portrait (larger eyeAspect) & 256x256 downsample', () => {
  const targetL = { x: 0.37, y: 0.44 };
  const targetR = { x: 0.63, y: 0.44 };
  const targetM = { x: 0.50, y: 0.65 };
  const rgba = makeSyntheticAnimeFace({ w: 256, h: 256, leftEye: targetL, rightEye: targetR, mouth: targetM });

  const t0 = performance.now();
  const res = detectFaceRigFromImageData(rgba, 256, 256);
  const elapsed = performance.now() - t0;

  assert.equal(res.source, 'canvas_heuristic');
  assert.ok(elapsed < 400, `Downsampled 256x256 detection should be fast (${elapsed}ms)`);
  assert.ok(res.confidence >= 0.55, `Anime confidence expected >= 0.55 (got ${res.confidence})`);
  assert.ok(res.eyeAspect >= 0.62 && res.eyeAspect <= 0.88, `Anime eyeAspect expected >= 0.62 (got ${res.eyeAspect})`);
  assert.equal(res.eyeOpennessHint, 'open');

  const errL = Math.hypot(res.rig.leftEye.x - targetL.x, res.rig.leftEye.y - targetL.y);
  const errR = Math.hypot(res.rig.rightEye.x - targetR.x, res.rig.rightEye.y - targetR.y);
  assert.ok(errL <= 0.07, `Anime left eye err=${errL}`);
  assert.ok(errR <= 0.07, `Anime right eye err=${errR}`);
});

// =========================================================================
// T11: Closed Smiling Eyes (^ ^), Non-Skin Mascot Saliency & Bangs Suppression
// =========================================================================
test('T11: faceRigDetector closed ^ ^ eyes, non-skin mascot saliency & horizontal bangs suppression', () => {
  // Closed smiling eyes (^ ^)
  const closedRgba = makeClosedEyeAnimeFace();
  const closedRes = detectFaceRigFromImageData(closedRgba, 128, 128);
  assert.equal(closedRes.source, 'canvas_heuristic');
  assert.equal(
    closedRes.eyeOpennessHint,
    'closed',
    `Expected eyeOpennessHint === 'closed' for ^ ^ chibi eyes (got ${closedRes.eyeOpennessHint}, aspect=${closedRes.eyeAspect})`
  );

  // Non-skin mascot saliency fallback
  const mascotRgba = makeMascotFace();
  const mascotRes = detectFaceRigFromImageData(mascotRgba, 128, 128);
  assert.equal(mascotRes.source, 'canvas_heuristic');
  assert.ok(Math.hypot(mascotRes.rig.leftEye.x - 0.39, mascotRes.rig.leftEye.y - 0.44) <= 0.08);
  assert.ok(Math.hypot(mascotRes.rig.rightEye.x - 0.61, mascotRes.rig.rightEye.y - 0.44) <= 0.08);

  // Solid dark horizontal bangs bar across forehead must be suppressed by nose-bridge contrast
  const bangsRgba = makeSyntheticAnimeFace({
    leftEye: { x: 0.37, y: 0.46 },
    rightEye: { x: 0.63, y: 0.46 },
    mouth: { x: 0.50, y: 0.67 },
    withBangsBar: true
  });
  const bangsRes = detectFaceRigFromImageData(bangsRgba, 128, 128);
  assert.equal(bangsRes.source, 'canvas_heuristic');
  assert.ok(
    Math.abs(bangsRes.rig.leftEye.y - 0.46) <= 0.07 && Math.abs(bangsRes.rig.rightEye.y - 0.46) <= 0.07,
    `Bangs bar should be suppressed (got eyeY=${bangsRes.rig.leftEye.y}, ${bangsRes.rig.rightEye.y})`
  );
});

// =========================================================================
// T12: faceRigDetector Degenerate Buffers, Immutability & Mock FaceDetector
// =========================================================================
test('T12: faceRigDetector degenerate buffers, frozen DEFAULT_FACE_RIG & mock FaceDetector fast path', async () => {
  const defaultSnapshot = JSON.stringify(DEFAULT_FACE_RIG);

  // Degenerate / corrupt inputs never throw
  const badCases = [
    [null, 128, 128],
    [undefined, 64, 64],
    [new Uint8ClampedArray(10), 128, 128],
    [new Uint8ClampedArray(16 * 16 * 4), 0, 16],
    [new Uint8ClampedArray(16 * 16 * 4), 8, 8],
    [new Uint8ClampedArray(16 * 16 * 4), NaN, 16],
    [new Uint8ClampedArray(16 * 16 * 4), Infinity, 16],
    [createBlankRgba(64, 64, [120, 120, 120, 255]), 64, 64], // flat uniform color
    [createBlankRgba(64, 64, [0, 0, 0, 0]), 64, 64] // all transparent
  ];
  for (const [buf, w, h] of badCases) {
    const res = detectFaceRigFromImageData(buf, w, h);
    assert.equal(res.source, 'fallback_prior');
    assert.equal(res.confidence, 0);
    assert.deepEqual(Object.keys(res.rig).sort(), ['calibrated', 'faceScale', 'leftEye', 'mouth', 'neck', 'rightEye']);
  }

  // Uniform RGB static noise must not calibrate as a high-confidence face
  let noiseSeed = 1337 >>> 0;
  const nextByte = () => {
    noiseSeed = (1664525 * noiseSeed + 1013904223) >>> 0;
    return (noiseSeed >>> 24) & 255;
  };
  const noiseBuf = new Uint8ClampedArray(96 * 96 * 4);
  for (let i = 0; i < 96 * 96; i += 1) {
    noiseBuf[i * 4] = nextByte();
    noiseBuf[i * 4 + 1] = nextByte();
    noiseBuf[i * 4 + 2] = nextByte();
    noiseBuf[i * 4 + 3] = 255;
  }
  const noiseRes = detectFaceRigFromImageData(noiseBuf, 96, 96);
  assert.equal(noiseRes.rig.calibrated, false, `Uniform RGB noise must not calibrate (conf=${noiseRes.confidence})`);
  assert.ok(noiseRes.confidence < 0.55, `Uniform RGB noise confidence must stay <0.55 (got ${noiseRes.confidence})`);

  // Node 22 URL string call falls back cleanly without throwing
  const urlRes = await detectFaceRigFromImage('https://example.com/avatar.png');
  assert.equal(urlRes.source, 'fallback_prior');

  // Mock globalThis.FaceDetector fast path (including reversed eye order)
  const prevFD = globalThis.FaceDetector;
  try {
    globalThis.FaceDetector = class MockFaceDetector {
      async detect() {
        return [{
          landmarks: [
            { type: 'eye', locations: [{ x: 120, y: 80 }] }, // right eye listed first
            { type: 'eye', locations: [{ x: 80, y: 80 }] },  // left eye listed second
            { type: 'mouth', locations: [{ x: 100, y: 120 }] }
          ]
        }];
      }
    };
    const nativeRes = await detectFaceRigFromImage({ naturalWidth: 200, naturalHeight: 200 });
    assert.equal(nativeRes.source, 'native_face_detector');
    assert.equal(nativeRes.rig.calibrated, true);
    assert.ok(nativeRes.rig.leftEye.x < nativeRes.rig.rightEye.x, 'Native eyes must be sorted left < right');
    assert.equal(nativeRes.rig.leftEye.x, 0.4);
    assert.equal(nativeRes.rig.rightEye.x, 0.6);
    assert.equal(nativeRes.rig.mouth.y, 0.6);

    // Throwing FaceDetector falls through cleanly without throwing
    globalThis.FaceDetector = class FailingFaceDetector {
      async detect() {
        throw new Error('NotSupportedError');
      }
    };
    const fallbackRes = await detectFaceRigFromImage({ naturalWidth: 200, naturalHeight: 200 });
    assert.equal(fallbackRes.source, 'fallback_prior');
  } finally {
    if (prevFD === undefined) {
      delete globalThis.FaceDetector;
    } else {
      globalThis.FaceDetector = prevFD;
    }
  }

  assert.equal(JSON.stringify(DEFAULT_FACE_RIG), defaultSnapshot, 'DEFAULT_FACE_RIG must remain untouched');
});

// =========================================================================
// T13: videoLoopPool VIDEO_LOOP_SLOTS & Exhaustive resolveVideoLoopSlot Matrix
// =========================================================================
test('T13: videoLoopPool VIDEO_LOOP_SLOTS frozen & exhaustive resolveVideoLoopSlot matrix', () => {
  assert.ok(Object.isFrozen(VIDEO_LOOP_SLOTS));
  assert.deepEqual(VIDEO_LOOP_SLOTS, ['idle', 'thinking', 'speaking', 'happy']);

  const all = { idle: true, thinking: true, speaking: true, happy: true };
  const idleOnly = { idle: true };
  const none = {};

  assert.equal(resolveVideoLoopSlot('thinking', all), 'thinking');
  assert.equal(resolveVideoLoopSlot('thinking', idleOnly), 'idle');
  assert.equal(resolveVideoLoopSlot('thinking', none), null);

  assert.equal(resolveVideoLoopSlot('speaking', all), 'speaking');
  assert.equal(resolveVideoLoopSlot('speaking', idleOnly), 'idle');
  assert.equal(resolveVideoLoopSlot('speaking', none), null);

  // CRITICAL: reacting:* and happy MUST NOT fall back to idle!
  for (const reactState of ['reacting', 'reacting:pat', 'reacting:poke', 'reacting:heart', 'reacting:hug', 'happy']) {
    assert.equal(resolveVideoLoopSlot(reactState, all), 'happy');
    assert.equal(resolveVideoLoopSlot(reactState, idleOnly), null, `${reactState} must NOT fall back to idle`);
    assert.equal(resolveVideoLoopSlot(reactState, none), null);
  }

  for (const restState of ['idle', 'ambient_micro', 'listening', 'sleepy', '', null, undefined]) {
    assert.equal(resolveVideoLoopSlot(restState, all), 'idle');
    assert.equal(resolveVideoLoopSlot(restState, idleOnly), 'idle');
    assert.equal(resolveVideoLoopSlot(restState, none), null);
  }
});

// =========================================================================
// T14: videoLoopPool Mock Dual-<video> Lifecycle, Race Guard, Fallbacks & URL Hygiene
// =========================================================================
test('T14: videoLoopPool headless safety, dual-video crossfade, race guard, fallbacks, reducedMotion & URL hygiene', async () => {
  // Headless safety
  const headless = createVideoLoopPool(null);
  headless.setClips({ idle: 'https://example.com/idle.mp4' });
  assert.equal(await headless.setState('idle'), false);
  assert.deepEqual(headless.getState(), { activeSlot: null, boundSlots: ['idle'] });
  headless.dispose();

  // Mock dual-video environment with URL.createObjectURL / revokeObjectURL tracking
  const createdUrls = [];
  const revokedUrls = [];
  const origCreate = URL.createObjectURL;
  const origRevoke = URL.revokeObjectURL;
  let urlSeq = 0;
  URL.createObjectURL = () => {
    urlSeq += 1;
    const u = `blob:mock-video-${urlSeq}`;
    createdUrls.push(u);
    return u;
  };
  URL.revokeObjectURL = (u) => {
    revokedUrls.push(u);
  };

  function makeMockVideo({ failPlay = false, stallFrame = false, rvfcDelayMs = 15 } = {}) {
    const listeners = new Map();
    const timers = new Set();
    let rvfcSeq = 0;
    const rvfcMap = new Map();
    const video = {
      src: '',
      paused: true,
      readyState: 0,
      style: {},
      dataset: {},
      attributes: {},
      playCalls: 0,
      pauseCalls: 0,
      failPlay,
      stallFrame,
      rvfcDelayMs,
      setAttribute(k, v) { this.attributes[k] = v; },
      removeAttribute(k) { delete this.attributes[k]; },
      addEventListener(ev, fn) {
        if (!listeners.has(ev)) listeners.set(ev, new Set());
        listeners.get(ev).add(fn);
      },
      removeEventListener(ev, fn) {
        listeners.get(ev)?.delete(fn);
      },
      load() { this.readyState = 0; },
      async play() {
        this.playCalls += 1;
        if (this.failPlay) {
          throw new Error('NotAllowedError');
        }
        this.paused = false;
      },
      pause() {
        this.pauseCalls += 1;
        this.paused = true;
      },
      requestVideoFrameCallback(cb) {
        rvfcSeq += 1;
        const id = rvfcSeq;
        if (!this.stallFrame) {
          const t = setTimeout(() => {
            timers.delete(t);
            rvfcMap.delete(id);
            // Match browser video decoding semantics: paused videos never deliver new decoded frames
            if (this.paused) return;
            this.readyState = 4;
            cb();
          }, this.rvfcDelayMs);
          timers.add(t);
          rvfcMap.set(id, t);
        }
        return id;
      },
      cancelVideoFrameCallback(id) {
        const t = rvfcMap.get(id);
        if (t) {
          clearTimeout(t);
          timers.delete(t);
          rvfcMap.delete(id);
        }
      }
    };
    return video;
  }

  try {
    const mockVideos = [makeMockVideo({ rvfcDelayMs: 25 }), makeMockVideo({ rvfcDelayMs: 12 })];
    const container = { children: [], appendChild(el) { this.children.push(el); } };
    const pool = createVideoLoopPool(container, {
      createVideo: (idx) => mockVideos[idx],
      frameTimeoutMs: 60,
      crossfadeMs: 240,
      pauseDelayMs: 35
    });

    // Craft gate check on <video> styles
    for (const v of mockVideos) {
      assert.equal(v.style.transitionProperty, 'opacity');
      assert.equal(v.style.transitionDuration, '240ms');
      assert.equal(v.style.borderRadius, '0px');
      assert.equal(v.muted, true);
      assert.equal(v.playsInline, true);
      assert.equal(v.loop, true);
    }

    const blobIdle = new Blob(['idle-bytes'], { type: 'video/mp4' });
    const blobThink = new Blob(['think-bytes'], { type: 'video/mp4' });
    pool.setClips({
      idle: blobIdle,
      thinking: blobThink,
      speaking: 'https://caller-owned.example/speak.mp4'
    });
    assert.equal(createdUrls.length, 2);

    // 1. Activate idle
    const okIdle = await pool.setState('idle');
    assert.equal(okIdle, true);
    assert.equal(pool.getState().activeSlot, 'idle');
    assert.equal(mockVideos[0].style.opacity, '1');
    assert.equal(mockVideos[1].style.opacity, '0');

    // 2. Rapid flip race guard: thinking -> speaking before thinking finishes frame wait
    mockVideos[1].rvfcDelayMs = 45;
    mockVideos[0].rvfcDelayMs = 10;
    const pThink = pool.setState('thinking');
    const pSpeak = pool.setState('speaking');
    const [resThink, resSpeak] = await Promise.all([pThink, pSpeak]);
    assert.equal(resThink, false, 'Superseded thinking transition must return false');
    assert.equal(resSpeak, true, 'Latest speaking transition must win');
    assert.equal(pool.getState().activeSlot, 'speaking');
    assert.equal(mockVideos[1].paused, false, 'Winning speaking video must remain playing (not paused by stale thinking)');
    assert.equal(mockVideos[1].style.opacity, '1', 'Winning speaking video must remain visible');

    // Wait past pauseDelayMs -> inactive slot paused
    await new Promise((r) => setTimeout(r, 55));
    assert.equal(mockVideos[0].paused, true, 'Old slot should pause after crossfade delay');
    assert.equal(mockVideos[1].paused, false, 'Winning speaking slot must stay unpaused after pauseDelayMs');

    // 2B. Rapid abort-back: idle -> thinking (in-flight) -> idle fast-path must cancel thinking
    mockVideos[0].rvfcDelayMs = 10;
    mockVideos[1].rvfcDelayMs = 35;
    assert.equal(await pool.setState('idle'), true);
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(pool.getState().activeSlot, 'idle');
    assert.equal(mockVideos[0].paused, false);
    const pAbortThink = pool.setState('thinking');
    const resBackIdle = await pool.setState('idle');
    const resAbortThink = await pAbortThink;
    assert.equal(resAbortThink, false, 'Superseded thinking must return false on idle abort-back');
    assert.equal(resBackIdle, true, 'Fast-path idle must return true');
    assert.equal(pool.getState().activeSlot, 'idle', 'Active slot must remain idle after abort-back');
    assert.equal(mockVideos[0].paused, false, 'Active idle video must remain playing');
    assert.equal(mockVideos[0].style.opacity, '1');
    assert.equal(mockVideos[1].paused, true, 'Canceled thinking video must be paused');
    assert.equal(mockVideos[1].style.opacity, '0', 'Canceled thinking video must be hidden');

    // 3. reacting:pat without happy clip -> P0 fallback (false)
    const okReact = await pool.setState('reacting:pat');
    assert.equal(okReact, false);
    assert.equal(pool.getState().activeSlot, null);

    // 4. Autoplay rejection -> silent P0 fallback (false)
    mockVideos[0].failPlay = true;
    const okAutoplayFail = await pool.setState('idle');
    assert.equal(okAutoplayFail, false);
    assert.equal(mockVideos[0].style.opacity, '0');
    mockVideos[0].failPlay = false;

    // 5. Timeout (frameTimeoutMs) with readyState < 2 -> silent P0 fallback (false)
    mockVideos[0].stallFrame = true;
    mockVideos[0].readyState = 0;
    const okTimeout = await pool.setState('idle');
    assert.equal(okTimeout, false);
    assert.equal(pool.getState().activeSlot, null);
    mockVideos[0].stallFrame = false;

    // 6. reducedMotion pauses videos, sets 0ms transition, blocks activation
    assert.equal(await pool.setState('idle'), true);
    pool.setReducedMotion(true);
    assert.equal(mockVideos[0].style.transitionDuration, '0ms');
    assert.equal(mockVideos[0].paused, true);
    assert.equal(await pool.setState('thinking'), false);

    // 7. Blob replacement revokes old blob URL; dispose revokes remaining blob URLs only
    const blobIdle2 = new Blob(['idle-bytes-2'], { type: 'video/mp4' });
    pool.setClips({ idle: blobIdle2, speaking: 'https://caller-owned.example/speak.mp4' });
    assert.ok(revokedUrls.includes('blob:mock-video-1'), 'Replaced idle blob URL must be revoked');
    assert.ok(revokedUrls.includes('blob:mock-video-2'), 'Removed thinking blob URL must be revoked');

    pool.dispose();
    assert.ok(revokedUrls.includes('blob:mock-video-3'), 'dispose() must revoke remaining owned blob URLs');
    assert.equal(revokedUrls.includes('https://caller-owned.example/speak.mp4'), false, 'Never revoke caller string URLs');

    // 8. 10-way concurrent setState storm with out-of-order play() resolution
    function makeDeferredMockVideo() {
      const playResolvers = [];
      const rvfcQueue = [];
      let rvfcId = 0;
      return {
        src: '',
        paused: true,
        readyState: 0,
        style: {},
        dataset: {},
        attributes: {},
        setAttribute(k, v) { this.attributes[k] = v; },
        removeAttribute(k) { delete this.attributes[k]; },
        addEventListener() {},
        removeEventListener() {},
        load() { this.readyState = 0; },
        play() {
          this.paused = false;
          return new Promise((resolve) => {
            playResolvers.push(() => resolve());
          });
        },
        pause() { this.paused = true; },
        requestVideoFrameCallback(cb) {
          rvfcId += 1;
          rvfcQueue.push({ id: rvfcId, cb });
          return rvfcId;
        },
        cancelVideoFrameCallback(id) {
          const i = rvfcQueue.findIndex((item) => item.id === id);
          if (i >= 0) rvfcQueue.splice(i, 1);
        },
        resolvePlaysReverse() {
          while (playResolvers.length > 0) {
            const fn = playResolvers.pop();
            fn();
          }
        },
        flushFrames() {
          while (rvfcQueue.length > 0) {
            const item = rvfcQueue.shift();
            if (!this.paused) {
              this.readyState = 4;
              item.cb();
            }
          }
        }
      };
    }

    const stormVideos = [makeDeferredMockVideo(), makeDeferredMockVideo()];
    const stormPool = createVideoLoopPool(
      { appendChild() {} },
      { createVideo: (i) => stormVideos[i], frameTimeoutMs: 250, pauseDelayMs: 30 }
    );
    stormPool.setClips({
      idle: 'https://cdn.example/idle.mp4',
      thinking: 'https://cdn.example/thinking.mp4',
      speaking: 'https://cdn.example/speaking.mp4'
    });
    const stormStates = [
      'idle', 'thinking', 'speaking', 'reacting:pat', 'thinking',
      'speaking', 'idle', 'reacting:poke', 'thinking', 'speaking'
    ];
    const stormPromises = stormStates.map((st) => stormPool.setState(st));
    // Resolve pending play() calls in reverse (out-of-order) so stale calls resume after winner
    stormVideos[0].resolvePlaysReverse();
    stormVideos[1].resolvePlaysReverse();
    await Promise.resolve();
    await Promise.resolve();
    stormVideos[0].flushFrames();
    stormVideos[1].flushFrames();
    const stormResults = await Promise.all(stormPromises);
    assert.deepEqual(
      stormResults,
      [false, false, false, false, false, false, false, false, false, true],
      'Only the final transition in a 10-way storm may win'
    );
    assert.equal(stormPool.getState().activeSlot, 'speaking');
    const visibleStorm = stormVideos.filter((v) => v.style.opacity === '1');
    assert.equal(visibleStorm.length, 1, 'Exactly one video must be visible after 10-way storm');
    assert.equal(visibleStorm[0].paused, false, 'Winning video in 10-way storm must not be paused');
    assert.equal(visibleStorm[0].src, 'https://cdn.example/speaking.mp4');
    stormPool.dispose();

    // 9. setClips replacing Blob mid-flight cancels pending setState and never commits empty/revoked src
    const swapVideos = [makeDeferredMockVideo(), makeDeferredMockVideo()];
    const swapPool = createVideoLoopPool(
      { appendChild() {} },
      { createVideo: (i) => swapVideos[i], frameTimeoutMs: 250 }
    );
    swapPool.setClips({ idle: new Blob(['v1'], { type: 'video/mp4' }) });
    const pSwap = swapPool.setState('idle');
    swapVideos[0].resolvePlaysReverse();
    await Promise.resolve();
    await Promise.resolve();
    // Replace clip mid-flight while awaiting first frame
    swapPool.setClips({ idle: new Blob(['v2'], { type: 'video/mp4' }) });
    swapVideos[0].flushFrames();
    const resSwap = await pSwap;
    assert.equal(resSwap, false, 'In-flight setState must cancel when setClips replaces its Blob');
    assert.equal(swapPool.getState().activeSlot, null);
    assert.equal(swapVideos[0].style.opacity, '0', 'Detached/revoked video must never become visible');
    assert.equal(swapVideos[0].src, '', 'Revoked blob src must stay cleared');
    swapPool.dispose();

    // 10. setClips() during pending pauseDelayMs window must not leak unpaused hidden <video>
    const pauseRaceVideos = [makeMockVideo({ rvfcDelayMs: 5 }), makeMockVideo({ rvfcDelayMs: 5 })];
    const pauseRacePool = createVideoLoopPool(
      { appendChild() {} },
      { createVideo: (i) => pauseRaceVideos[i], frameTimeoutMs: 120, pauseDelayMs: 40 }
    );
    pauseRacePool.setClips({
      idle: 'https://cdn.example/idle.mp4',
      thinking: 'https://cdn.example/thinking.mp4'
    });
    // (a) Crossfade idle -> thinking, then immediately add unrelated slot 'speaking' before pauseDelayMs elapses
    assert.equal(await pauseRacePool.setState('idle'), true);
    assert.equal(await pauseRacePool.setState('thinking'), true);
    pauseRacePool.setClips({
      idle: 'https://cdn.example/idle.mp4',
      thinking: 'https://cdn.example/thinking.mp4',
      speaking: 'https://cdn.example/speaking.mp4'
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(pauseRaceVideos[0].paused, true, 'Fading-out v0 must be paused when setClips bumps transitionSeq during pauseDelayMs');
    assert.equal(pauseRaceVideos[0].style.opacity, '0', 'Fading-out v0 must stay hidden');
    assert.equal(pauseRaceVideos[1].paused, false, 'Unchanged active v1 must stay playing');
    assert.equal(pauseRaceVideos[1].style.opacity, '1', 'Unchanged active v1 must stay visible');
    assert.equal(pauseRacePool.getState().activeSlot, 'thinking');

    // (b) !targetSlot P0 fallback thinking -> reacting:pat, then immediately add 'happy' before pauseDelayMs elapses
    assert.equal(await pauseRacePool.setState('reacting:pat'), false);
    pauseRacePool.setClips({
      idle: 'https://cdn.example/idle.mp4',
      thinking: 'https://cdn.example/thinking.mp4',
      speaking: 'https://cdn.example/speaking.mp4',
      happy: 'https://cdn.example/happy.mp4'
    });
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(pauseRaceVideos[0].paused, true, 'v0 must be paused after P0 fallback + setClips');
    assert.equal(pauseRaceVideos[0].style.opacity, '0', 'v0 must be hidden after P0 fallback + setClips');
    assert.equal(pauseRaceVideos[1].paused, true, 'Fading-out v1 must be paused after P0 fallback + setClips');
    assert.equal(pauseRaceVideos[1].style.opacity, '0', 'Fading-out v1 must be hidden after P0 fallback + setClips');
    assert.equal(pauseRacePool.getState().activeSlot, null, 'activeSlot must remain null after P0 fallback + setClips');

    // (c) !targetSlot P0 fallback while v1 is active -> immediate setState('idle') onto v0 before pauseDelayMs elapses
    pauseRacePool.setClips({
      idle: 'https://cdn.example/idle.mp4',
      thinking: 'https://cdn.example/thinking.mp4'
    });
    assert.equal(await pauseRacePool.setState('idle'), true);
    assert.equal(await pauseRacePool.setState('thinking'), true);
    assert.equal(await pauseRacePool.setState('reacting:pat'), false);
    assert.equal(await pauseRacePool.setState('idle'), true);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(pauseRaceVideos[0].paused, false, 'Reactivated v0 must stay playing');
    assert.equal(pauseRaceVideos[0].style.opacity, '1', 'Reactivated v0 must stay visible');
    assert.equal(pauseRaceVideos[1].paused, true, 'Previously fading-out v1 must be paused when v0 activates after P0 fallback');
    assert.equal(pauseRaceVideos[1].style.opacity, '0', 'Previously fading-out v1 must stay hidden');
    pauseRacePool.dispose();
  } finally {
    URL.createObjectURL = origCreate;
    URL.revokeObjectURL = origRevoke;
  }
});

// =========================================================================
// T15: characterStore Video Blob Round-Trip, Cascade Delete & Static Craft Scan
// =========================================================================
test('T15: characterStore video_* asset round-trip + cascade delete & M1 static craft scan', async () => {
  const store = createCharacterStore();
  await store.init();
  const created = await store.saveCharacter({
    name: '测试视频伙伴',
    nickname: '小视'
  });

  const videoKinds = ['video_idle', 'video_thinking', 'video_speaking', 'video_happy'];
  for (const kind of videoKinds) {
    const blob = new Blob([`mock-${kind}-payload`], { type: 'video/mp4' });
    const meta = await store.saveCharacterAsset(created.id, kind, blob, { fileName: `${kind}.mp4` });
    assert.equal(meta.kind, kind);
    assert.equal(meta.mimeType, 'video/mp4');
    const fetched = await store.getCharacterAsset(created.id, kind);
    assert.ok(fetched && fetched.data instanceof Blob, `${kind} must round-trip as Blob`);
  }

  // Delete character -> all video_* blobs cascade-deleted
  await store.deleteCharacter(created.id);
  for (const kind of videoKinds) {
    const afterDel = await store.getCharacterAsset(created.id, kind);
    assert.equal(afterDel, null, `${kind} must be cascade-deleted with character`);
  }
  await store.close();

  // Static craft scan across all 4 new M1 files in src/stage/
  const bannedTransitionRe = new RegExp('transition' + '-all|transition:\\s*all|transition-property:\\s*all', 'i');
  const offTierRadiusRe = /rounded-\[(8|9|12|14|18|20|28)px\]|border-radius:\s*(8|9|12|14|18|20|28)px/;
  const m1Files = [
    'src/stage/avatarBehaviorFSM.js',
    'src/stage/faceRigDetector.js',
    'src/stage/textCadenceLipSync.js',
    'src/stage/videoLoopPool.js'
  ];
  for (const rel of m1Files) {
    const src = fs.readFileSync(path.join(REPO_ROOT, rel), 'utf8');
    assert.equal(bannedTransitionRe.test(src), false, `${rel} must not contain banned transition pattern`);
    assert.equal(offTierRadiusRe.test(src), false, `${rel} must not contain off-tier border-radius`);
  }
});

let passed = 0;
for (const t of TESTS) {
  try {
    await t.fn();
    passed += 1;
    console.log(`PASS | ${t.name}`);
  } catch (err) {
    console.error(`FAIL | ${t.name}`);
    console.error(err?.stack || err);
    process.exit(1);
  }
}

console.log(`V5 Muse Avatar FSM & Engine Suite: ${passed}/${TESTS.length} PASSED`);
