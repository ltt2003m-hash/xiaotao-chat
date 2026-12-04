// Tier A AvatarDriver: Muse-grade Photo-to-Live WebGL2 Fragment-Exact Deformation Engine (v2).
// Brings any single character portrait / illustration / photo to life locally with zero GPU backend:
// - Subdivided 36x36 WebGL2 elastic vertex mesh for macro 2.5D respiration, parallax, yaw/pitch/roll & nod.
// - Per-pixel GLSL ES 3.00 fragment deformation: rotated eye-line eyelid skin remapping, lid drop shadow,
//   tapered lash arc, happy crescent squint, independent wink asymmetry, inner-socket iris gaze shift,
//   brow lift/furrow, lip/jaw pull + feathered oral cavity, bilateral cheek blush & poke cheek squish.
// - Visual-parity Canvas2D software fallback with CORS-safe eyelid skin palette sampling.
// - Autonomous 7-state AvatarBehaviorFSM integration + lazy P1 Video Loop Pool + v2 telemetry stream.
// - Respects prefers-reduced-motion: reduce; zero memory leaks; 100% Node 22 headless-safe.

import { STAGE_POSES } from '../config/scenes.js';
import { DEFAULT_FACE_RIG, normalizeFaceRig } from '../core/characterStore.js';
import { clamp, mapActionToPose, normalizeExpression, normalizePose } from './avatarDriver.js';
import { createAvatarBehaviorFSM, sampleBlinkWeight as fsmSampleBlinkWeight } from './avatarBehaviorFSM.js';

export const LIVE_PHOTO_GRID_SEGMENTS = 36;

const MESH_OVERSCAN = 1.06;
const VIDEO_SLOTS = ['idle', 'thinking', 'speaking', 'happy'];
const SUBSTEP_MAX_SEC = 1 / 60;
const CLICK_REACTION_DEDUPE_MS = 150;

const DEFAULT_SAMPLED_PALETTE = Object.freeze({
  leftLidRgb: Object.freeze([238, 210, 192]),
  rightLidRgb: Object.freeze([238, 210, 192]),
  lashRgb: Object.freeze([42, 30, 32]),
  cheekRgb: Object.freeze([252, 134, 148])
});

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 aGridUv;

uniform vec2 uImageScale;
uniform vec2 uImageOffset;
uniform float uOverscan;
uniform float uCanvasAspect;
uniform float uBreathChest;
uniform float uBreathHead;
uniform vec2 uSway;
uniform vec2 uGaze;
uniform float uHeadYaw;
uniform float uHeadPitch;
uniform float uHeadTilt;
uniform float uLeanZoom;
uniform float uHeadNod;
uniform float uMouthOpen;
uniform vec3 uMotionPulse; // x: forward lean, y: vertical nod, z: roll tilt
uniform vec2 uLeftEye;
uniform vec2 uRightEye;
uniform vec2 uNeckPivot;
uniform float uFaceRadius;

out vec2 vTexUv;
out vec2 vScreenUv;
out vec2 vGridUv;

void main() {
  float u = aGridUv.x;
  float v = aGridUv.y; // 0.0 = top (head), 1.0 = bottom (base)
  vGridUv = aGridUv;

  // Aspect-preserving portrait-framed texture coordinates (strictly within [0, 1])
  vec2 texUv = (aGridUv - 0.5) * uImageScale + 0.5 + uImageOffset;
  vTexUv = clamp(texUv, vec2(0.002), vec2(0.998));

  // Base clip-space coordinate with slight overscan bleed so edges never detach
  vec2 pos = vec2((u * 2.0 - 1.0) * uOverscan, (1.0 - v * 2.0) * uOverscan);

  // Calibrated rig-anchored anatomical weights (C1 continuous, zero creases)
  vec2 faceCenter = (uLeftEye + uRightEye) * 0.5;
  float fRad = max(0.08, uFaceRadius);
  float lowerAnchor = 1.0 - smoothstep(min(0.96, uNeckPivot.y + fRad * 1.15), 1.0, v);
  float ubStart = min(0.94, uNeckPivot.y - fRad * 0.25);
  float ubEnd = max(ubStart + 0.05, min(0.99, uNeckPivot.y + fRad * 2.2));
  float upperBody = 1.0 - smoothstep(ubStart, ubEnd, v);
  float hmStart = faceCenter.y - fRad * 0.3;
  float hmEnd = max(hmStart + 0.08, uNeckPivot.y + fRad * 0.25);
  float headMask = 1.0 - smoothstep(hmStart, hmEnd, v);
  float chestV = min(0.88, uNeckPivot.y + fRad * 0.45);
  float chestMask = exp(-pow((v - chestV) / max(0.14, fRad * 1.15), 2.0)) * lowerAnchor;

  // Pseudo-depth mask centered on calibrated face for 2.5D yaw/pitch parallax
  vec2 dFace = (aGridUv - faceCenter) / max(0.08, fRad * 1.65);
  float faceDepth = exp(-dot(dFace, dFace) * 1.85) * lowerAnchor;

  // 1. Non-uniform organic chest & shoulder breathing + phase-lagged head float
  pos.x += (u - faceCenter.x) * uBreathChest * chestMask * 0.022;
  pos.y += (uBreathChest * chestMask * 0.015 + uBreathHead * headMask * 0.012);

  // Gentle slow ambient micro-sway on upper body
  pos.x += uSway.x * upperBody * 0.014;
  pos.y += uSway.y * headMask * 0.009;

  // 2. 2.5D Head yaw/pitch + gaze parallax + subtle perspective foreshortening
  float yawBlend = uGaze.x * 0.024 + uHeadYaw * 0.032;
  float pitchBlend = uGaze.y * 0.018 + uHeadPitch * 0.026;
  pos.x += yawBlend * faceDepth + uGaze.x * upperBody * 0.008;
  pos.y -= pitchBlend * faceDepth + uGaze.y * headMask * 0.006;
  pos.x *= 1.0 + (u - faceCenter.x) * (uGaze.x * 0.6 + uHeadYaw * 0.7) * upperBody * 0.026;

  // Aspect-safe calibrated neck-pivot head roll (negated in +Y=UP clip space so +headRoll rotates CW)
  float totalTilt = -(uHeadTilt + uGaze.x * 0.024 + uMotionPulse.z) * headMask;
  if (abs(totalTilt) > 0.0001) {
    float asp = max(0.2, uCanvasAspect);
    vec2 neckPivotClip = vec2((uNeckPivot.x * 2.0 - 1.0) * uOverscan, (1.0 - uNeckPivot.y * 2.0) * uOverscan);
    vec2 rel = pos - neckPivotClip;
    vec2 relIso = vec2(rel.x * asp, rel.y);
    float c = cos(totalTilt);
    float s = sin(totalTilt);
    vec2 rotIso = vec2(relIso.x * c - relIso.y * s, relIso.x * s + relIso.y * c);
    pos = neckPivotClip + vec2(rotIso.x / asp, rotIso.y);
  }

  // 3. Forward lean zoom, gentle head nod & subtle macro speech cadence lift
  float leanScale = 1.0 + (uLeanZoom + uMotionPulse.x) * (0.35 + 0.65 * upperBody);
  vec2 leanOrigin = vec2((uNeckPivot.x * 2.0 - 1.0) * 0.4, -0.35);
  pos = leanOrigin + (pos - leanOrigin) * leanScale;
  pos.y += (uHeadNod + uMotionPulse.y) * (headMask * 0.024 + chestMask * 0.008);
  pos.y += headMask * uMouthOpen * 0.007;

  vScreenUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 vTexUv;
in vec2 vScreenUv;
in vec2 vGridUv;

uniform sampler2D uPhotoTex;
uniform vec2 uImageScale;
uniform vec2 uImageOffset;
uniform float uCanvasAspect;
uniform vec2 uLeftEye;
uniform vec2 uRightEye;
uniform vec2 uMouthCenter;
uniform float uFaceRadius;
uniform float uEyeRadius;
uniform float uEyeAspect;
uniform float uBlink;
uniform float uBlinkL;
uniform float uBlinkR;
uniform float uHappySquint;
uniform float uSleepyDroop;
uniform float uEyeWide;
uniform vec2 uEyeGaze;
uniform vec2 uBrowLift;
uniform float uMouthOpen;
uniform vec4 uVisemes; // aa, ih, ou, ee
uniform float uVisemeOh;
uniform float uSmile;
uniform float uCheekBlush;
uniform vec2 uCheekSquish; // x: side (-1 L, +1 R), y: amount (0..1)
uniform float uThinkingAura;
uniform float uTime;
uniform float uVoiceEnergy;
uniform float uWarmBlush;
uniform float uCrispBoost;
uniform float uWatching;
uniform float uNightAmbience;
uniform float uFade;
uniform float uTransparent;

out vec4 fragColor;

vec2 toIso(vec2 dGrid) {
  return vec2(dGrid.x, dGrid.y / max(0.2, uCanvasAspect));
}

vec2 fromIso(vec2 dIso) {
  return vec2(dIso.x, dIso.y * max(0.2, uCanvasAspect));
}

vec2 rotToLocal(vec2 dIso, float ca, float sa) {
  return vec2(dIso.x * ca + dIso.y * sa, -dIso.x * sa + dIso.y * ca);
}

vec2 rotFromLocal(vec2 dLoc, float ca, float sa) {
  return vec2(dLoc.x * ca - dLoc.y * sa, dLoc.x * sa + dLoc.y * ca);
}

vec2 localDeltaToTex(vec2 dLoc, float ca, float sa) {
  return fromIso(rotFromLocal(dLoc, ca, sa)) * uImageScale;
}

struct EyeDeformResult {
  vec2 uvDelta;
  float upperCover;
  vec2 upperUv;
  float lowerCover;
  vec2 lowerUv;
  float shadowStrength;
  float lashMask;
};

EyeDeformResult evaluateEye(
  vec2 eyeCenter,
  float blinkThis,
  float blinkOther,
  float browLift,
  float innerSign,
  float erx,
  float ery,
  float ca,
  float sa
) {
  EyeDeformResult res;
  res.uvDelta = vec2(0.0);
  res.upperCover = 0.0;
  res.upperUv = vTexUv;
  res.lowerCover = 0.0;
  res.lowerUv = vTexUv;
  res.shadowStrength = 0.0;
  res.lashMask = 0.0;

  vec2 loc = rotToLocal(toIso(vGridUv - eyeCenter), ca, sa);

  // Per-pixel brow lift / furrow above socket (top-down: -Y is forehead)
  if (abs(browLift) > 0.005) {
    vec2 bRel = (loc - vec2(0.0, -ery * 1.75)) / vec2(erx * 1.15, ery * 0.75);
    float bDistSq = dot(bRel, bRel);
    if (bDistSq < 6.0) {
      float bW = exp(-bDistSq * 1.8) * (1.0 + 0.25 * clamp(innerSign * bRel.x, -0.5, 1.0));
      res.uvDelta += localDeltaToTex(vec2(0.0, browLift * ery * 0.34), ca, sa) * bW;
    }
  }

  vec2 p = loc / vec2(erx, ery);
  float eDist = length(p);
  if (eDist >= 1.22) {
    return res;
  }

  // Wink asymmetry guard: keep open eye sparkling when single-eye winking
  float winkAsym = abs(uBlinkL - uBlinkR);
  float squintWeight = (winkAsym > 0.15 && blinkThis < blinkOther) ? 0.18 : 1.0;
  float effSquint = uHappySquint * squintWeight;
  float c = clamp(max(blinkThis, uSleepyDroop * 0.65) + effSquint * 0.92 - uEyeWide * 0.25, 0.0, 1.0);

  // Top-down eye-local arch curves (p.y < 0 is UP, p.y > 0 is DOWN)
  float px = clamp(p.x, -1.15, 1.15);
  float archNeutral = 0.20 * (1.0 - px * px) + 0.04;
  float archHappy = -0.48 * (1.0 - px * px) + 0.14;
  float meetY = mix(archNeutral, archHappy, effSquint);
  float yUpper = mix(-1.08, meetY, c);
  float lowerFactor = c * (0.22 + 0.35 * effSquint);
  float yLower = mix(1.08, meetY, lowerFactor);

  float eyeEllipseMask = 1.0 - smoothstep(0.84, 1.12, eDist);
  vec2 eyeTexCenter = (eyeCenter - 0.5) * uImageScale + 0.5 + uImageOffset;

  // Independent fragment-space inner-socket iris gaze shift inside open aperture
  if (length(uEyeGaze) > 0.005 && c < 0.96) {
    float irisMask =
      (1.0 - smoothstep(0.15, 0.95, eDist)) *
      smoothstep(-0.04, 0.12, p.y - yUpper) *
      smoothstep(-0.04, 0.12, yLower - p.y);
    res.uvDelta -= localDeltaToTex(vec2(uEyeGaze.x * erx * 0.42, uEyeGaze.y * ery * 0.38), ca, sa) * irisMask;
  }

  if (c > 0.015) {
    // Upper eyelid skin UV remap from real skin/fur directly above socket
    float upperCover = (1.0 - smoothstep(-0.08, 0.08, p.y - yUpper)) * eyeEllipseMask * smoothstep(0.02, 0.14, c);
    float lidLocY = -ery * (1.18 + 0.28 * clamp((yUpper - p.y) * 0.5, 0.0, 1.0));
    res.upperCover = upperCover;
    res.upperUv = eyeTexCenter + localDeltaToTex(vec2(p.x * erx, lidLocY), ca, sa);

    // Lower eyelid rise (active on happy squint and deep closure)
    float lowerCover =
      smoothstep(-0.08, 0.08, p.y - yLower) *
      eyeEllipseMask *
      smoothstep(0.04, 0.20, lowerFactor);
    float lowLocY = ery * (1.14 + 0.24 * clamp((p.y - yLower) * 0.5, 0.0, 1.0));
    res.lowerCover = lowerCover * (1.0 - upperCover);
    res.lowerUv = eyeTexCenter + localDeltaToTex(vec2(p.x * erx, lowLocY), ca, sa);

    // Soft upper-lid drop shadow cast onto eyeball just below yUpper
    float dBelow = max(0.0, p.y - yUpper);
    float shadow = exp(-pow(dBelow / 0.24, 2.0)) * smoothstep(0.0, 0.04, dBelow);
    res.shadowStrength = 0.20 * c * shadow * eyeEllipseMask * (1.0 - res.lowerCover);

    // Crisp tapered lash / crease arc along descending lid boundary
    float dCrease = abs(p.y - yUpper);
    float taper = 1.0 - smoothstep(0.55, 1.05, abs(p.x));
    float w = max(0.01, mix(0.08, 0.14, c) * (0.55 + 0.45 * taper));
    res.lashMask = (1.0 - smoothstep(0.0, w, dCrease)) * taper * smoothstep(0.05, 0.32, c) * eyeEllipseMask;
  }

  return res;
}

void main() {
  // Isotropic rotated eye-line frame
  vec2 eyeVecIso = toIso(uRightEye - uLeftEye);
  float eyeAngle = (length(eyeVecIso) > 1e-4) ? atan(eyeVecIso.y, eyeVecIso.x) : 0.0;
  float ca = cos(eyeAngle);
  float sa = sin(eyeAngle);

  float fRad = max(0.08, uFaceRadius);
  float erx = max(0.018, uEyeRadius * 1.18);
  float ery = max(0.011, uEyeRadius * clamp(uEyeAspect, 0.45, 0.88));

  // Evaluate bilateral eyes (brows, iris gaze, eyelid skin remaps, drop shadows, lashes)
  EyeDeformResult eyeL = evaluateEye(uLeftEye, uBlinkL, uBlinkR, uBrowLift.x, 1.0, erx, ery, ca, sa);
  EyeDeformResult eyeR = evaluateEye(uRightEye, uBlinkR, uBlinkL, uBrowLift.y, -1.0, erx, ery, ca, sa);

  vec2 sampleUv = vTexUv + eyeL.uvDelta + eyeR.uvDelta;

  // Per-pixel mouth lip/jaw pull & smile corner warp
  vec2 mLoc = rotToLocal(toIso(vGridUv - uMouthCenter), ca, sa);
  float mrx = max(0.028, fRad * 0.36);
  float mry = max(0.018, fRad * 0.22);
  vec2 mNorm = mLoc / vec2(mrx, mry);
  float mDistSq = dot(mNorm, mNorm);
  float vowelOpen = clamp(uMouthOpen * 0.78 + uVisemes.x * 0.42 + uVisemeOh * 0.34, 0.0, 1.0);
  float vowelWidth = clamp(uVisemes.y * 0.55 + uVisemes.w * 0.65 - uVisemes.z * 0.50, -0.55, 0.70);

  if (mDistSq < 5.5 && (vowelOpen > 0.005 || abs(vowelWidth) > 0.01 || abs(uSmile) > 0.01)) {
    float mMask = exp(-mDistSq * 1.25);
    float jawW = smoothstep(-0.25, 0.85, mLoc.y / mry) * mMask;
    float cornerMask = smoothstep(0.18, 0.88, abs(mLoc.x) / mrx) * mMask;
    vec2 dLoc = vec2(0.0);
    dLoc.y -= jawW * vowelOpen * mry * 0.55;
    dLoc.x -= mLoc.x * vowelWidth * 0.24 * mMask;
    dLoc.y += cornerMask * uSmile * mry * 0.38;
    sampleUv += localDeltaToTex(dLoc, ca, sa);
  }

  // Bilateral cheek anchors below eyes (used by cheek blush & poke squish)
  vec2 cL = uLeftEye + fromIso(rotFromLocal(vec2(-0.08 * fRad, 0.48 * fRad), ca, sa));
  vec2 cR = uRightEye + fromIso(rotFromLocal(vec2(0.08 * fRad, 0.48 * fRad), ca, sa));

  // Localized poke cheek squish dimple
  if (uCheekSquish.y > 0.01 && abs(uCheekSquish.x) > 0.25) {
    vec2 activeCheek = uCheekSquish.x < 0.0 ? cL : cR;
    vec2 dC = rotToLocal(toIso(vGridUv - activeCheek), ca, sa);
    float cRad = max(0.025, fRad * 0.28);
    float cDistSq = dot(dC / cRad, dC / cRad);
    if (cDistSq < 5.0) {
      float sEnv = exp(-cDistSq * 2.2) * uCheekSquish.y;
      vec2 pushLoc = vec2(uCheekSquish.x * 0.014, 0.008) * sEnv + dC * 0.18 * sEnv;
      sampleUv += localDeltaToTex(pushLoc, ca, sa);
    }
  }

  vec4 texel = texture(uPhotoTex, clamp(sampleUv, vec2(0.002), vec2(0.998)));
  vec3 col = texel.rgb;

  // Composite real-skin upper/lower eyelid remaps + drop shadow + tapered lash arcs
  if (eyeL.upperCover > 0.001) {
    vec3 lidColL = texture(uPhotoTex, clamp(eyeL.upperUv, vec2(0.002), vec2(0.998))).rgb;
    col = mix(col, lidColL * 0.96, eyeL.upperCover);
  }
  if (eyeL.lowerCover > 0.001) {
    vec3 lowColL = texture(uPhotoTex, clamp(eyeL.lowerUv, vec2(0.002), vec2(0.998))).rgb;
    col = mix(col, lowColL * 0.98, eyeL.lowerCover);
  }
  if (eyeL.shadowStrength > 0.001) {
    col *= 1.0 - eyeL.shadowStrength;
  }
  if (eyeL.lashMask > 0.001) {
    vec3 lashColL = min(col * 0.28, vec3(0.16, 0.12, 0.13));
    col = mix(col, lashColL, eyeL.lashMask * 0.92);
  }

  if (eyeR.upperCover > 0.001) {
    vec3 lidColR = texture(uPhotoTex, clamp(eyeR.upperUv, vec2(0.002), vec2(0.998))).rgb;
    col = mix(col, lidColR * 0.96, eyeR.upperCover);
  }
  if (eyeR.lowerCover > 0.001) {
    vec3 lowColR = texture(uPhotoTex, clamp(eyeR.lowerUv, vec2(0.002), vec2(0.998))).rgb;
    col = mix(col, lowColR * 0.98, eyeR.lowerCover);
  }
  if (eyeR.shadowStrength > 0.001) {
    col *= 1.0 - eyeR.shadowStrength;
  }
  if (eyeR.lashMask > 0.001) {
    vec3 lashColR = min(col * 0.28, vec3(0.16, 0.12, 0.13));
    col = mix(col, lashColR, eyeR.lashMask * 0.92);
  }

  // Warm feathered inner mouth cavity shading (visible even on closed-mouth portraits)
  if (vowelOpen > 0.08 && mDistSq < 4.0) {
    float innerRX = mrx * (0.68 + 0.24 * vowelWidth);
    float innerRY = mry * (0.14 + 0.56 * vowelOpen);
    float iDist = length((mLoc - vec2(0.0, mry * 0.12 * vowelOpen)) / vec2(innerRX, innerRY));
    float cavMask = (1.0 - smoothstep(0.58, 1.0, iDist)) * smoothstep(0.08, 0.28, vowelOpen);
    vec3 cavityCol = mix(col * 0.38, vec3(0.32, 0.13, 0.15), 0.72);
    col = mix(col, cavityCol, cavMask * 0.85);
  }

  // Localized bilateral rosy cheek blush
  if (uCheekBlush > 0.01) {
    vec2 chRad = vec2(max(0.025, fRad * 0.30), max(0.018, fRad * 0.20));
    vec2 dChL = rotToLocal(toIso(vGridUv - cL), ca, sa) / chRad;
    vec2 dChR = rotToLocal(toIso(vGridUv - cR), ca, sa) / chRad;
    float cheekMask = clamp(exp(-dot(dChL, dChL) * 1.45) + exp(-dot(dChR, dChR) * 1.45), 0.0, 1.0);
    float blushAlpha = cheekMask * uCheekBlush * 0.34;
    col = mix(col, mix(col * vec3(1.06, 0.88, 0.90), vec3(0.99, 0.52, 0.58), 0.55), blushAlpha);
  }

  // Screen-aligned coordinates (0..1)
  vec2 uv = clamp(vScreenUv, vec2(0.0), vec2(1.0));
  vec2 centered = (uv - vec2(0.5, 0.46)) * vec2(1.0, 1.08);
  float dist = length(centered);

  // Subtle contemplative upper-right key light during thinking
  if (uThinkingAura > 0.01) {
    float thinkGlow = 1.0 - smoothstep(0.10, 0.88, length((uv - vec2(0.76, 0.20)) * vec2(0.95, 1.05)));
    float pulse = 0.88 + 0.12 * sin(uTime * 2.1);
    vec3 thinkTint = mix(vec3(0.98, 0.95, 1.0), vec3(0.92, 0.95, 1.0), uNightAmbience);
    col = col + thinkTint * thinkGlow * uThinkingAura * pulse * 0.08 * (1.0 - col * 0.5);
  }

  // 1. Subtle crisp daylight key light (towel / proud)
  if (uCrispBoost > 0.005) {
    float keyLight = 1.0 - smoothstep(0.12, 0.95, length(uv - vec2(0.30, 0.20)));
    col *= 1.0 + uCrispBoost * (0.032 * keyLight + 0.012);
    col = mix(col, smoothstep(0.0, 1.0, col), uCrispBoost * 0.06);
  }

  // 2. Restrained warm amber / dusty-rose peripheral aura (soft / blush / gentle)
  if (uWarmBlush > 0.005) {
    float edgeGlow = smoothstep(0.24, 0.78, dist);
    vec3 blushTint = mix(vec3(0.98, 0.81, 0.64), vec3(0.95, 0.70, 0.68), smoothstep(0.18, 0.85, uv.y));
    float auraAlpha = edgeGlow * uWarmBlush * 0.17;
    col = col + blushTint * auraAlpha * (1.0 - col * 0.55);
    col *= mix(vec3(1.0), vec3(1.025, 0.992, 0.968), uWarmBlush);
  }

  // 3. Attentive watching focus vignette (soft center clarity)
  if (uWatching > 0.005) {
    float focusVignette = smoothstep(0.38, 0.92, dist);
    col *= 1.0 - focusVignette * uWatching * 0.09;
    float centerWarm = 1.0 - smoothstep(0.08, 0.55, dist);
    col += vec3(1.0, 0.94, 0.86) * centerWarm * uWatching * 0.025;
  }

  // 4. Real-time speaking vitality: warm acoustic halo anchored near calibrated mouth
  if (uVoiceEnergy > 0.01) {
    vec2 voiceCenter = clamp(uMouthCenter, vec2(0.15), vec2(0.85));
    float voiceDist = length((uv - voiceCenter) * vec2(1.04, 1.0));

    float cycleA = fract(uTime * 0.52);
    float cycleB = fract(uTime * 0.52 + 0.5);
    float radA = 0.22 + cycleA * 0.24;
    float radB = 0.22 + cycleB * 0.24;

    float ringA = exp(-pow((voiceDist - radA) / 0.048, 2.0)) * sin(cycleA * 3.14159265);
    float ringB = exp(-pow((voiceDist - radB) / 0.056, 2.0)) * sin(cycleB * 3.14159265);
    float rimWarmth = smoothstep(0.26, 0.72, voiceDist) * (1.0 - smoothstep(0.68, 0.94, voiceDist));

    float haloStrength = clamp((ringA * 0.52 + ringB * 0.36 + rimWarmth * 0.28) * uVoiceEnergy * 0.42, 0.0, 0.28);
    vec3 haloColor = mix(vec3(1.0, 0.93, 0.80), vec3(0.99, 0.84, 0.66), uNightAmbience);
    col = col + haloColor * haloStrength * (1.0 - col * 0.62);
  }

  // 5. Night ambience: cozy warm home lamp glow & espresso-umber dusk vignette
  if (uNightAmbience > 0.005) {
    vec3 warmTone = mix(vec3(1.0), vec3(1.04, 0.94, 0.82), uNightAmbience);
    col *= warmTone;

    float lampGlow = 1.0 - smoothstep(0.06, 0.86, length((uv - vec2(0.80, 0.18)) * vec2(0.92, 1.08)));
    col += vec3(1.0, 0.82, 0.56) * lampGlow * uNightAmbience * 0.13 * (1.0 - col * 0.5);

    float nightVignette = smoothstep(0.28, 0.92, dist);
    vec3 duskShadow = vec3(0.12, 0.085, 0.062);
    col = mix(col, col * 0.72 + duskShadow * 0.16, nightVignette * uNightAmbience * 0.58);
  } else {
    float softVignette = smoothstep(0.50, 1.02, dist);
    col *= 1.0 - softVignette * 0.05;
  }

  // Output alpha: smooth edge feathering in transparent pet mode, opaque otherwise
  float alpha = texel.a;
  if (uTransparent > 0.5) {
    vec2 edgeBox = abs(uv - 0.5) * 2.0;
    float squircle = pow(pow(edgeBox.x, 4.0) + pow(edgeBox.y, 4.0), 0.25);
    float edgeFeather = 1.0 - smoothstep(0.82, 0.99, squircle);
    alpha *= edgeFeather * uFade;
  } else {
    vec3 baseVeil = mix(vec3(0.96, 0.94, 0.91), vec3(0.11, 0.09, 0.08), uNightAmbience);
    col = mix(baseVeil, col, clamp(uFade, 0.0, 1.0));
    alpha = 1.0;
  }

  fragColor = vec4(clamp(col, 0.0, 1.0), clamp(alpha, 0.0, 1.0));
}
`;

function dampAlpha(speed, dt) {
  return 1 - Math.exp(-Math.max(0.01, speed) * Math.max(0.001, dt));
}

function lerp(a, b, t) {
  return a + (b - a) * clamp(t, 0, 1);
}

function finiteOr(val, fallback = 0) {
  return typeof val === 'number' && Number.isFinite(val) ? val : fallback;
}

function getNowMs() {
  if (typeof performance !== 'undefined' && typeof performance.now === 'function') {
    return performance.now();
  }
  return Date.now();
}

function detectReducedMotion() {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  try {
    return Boolean(window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  } catch {
    return false;
  }
}

export function isWebGL2Available() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl = canvas.getContext('webgl2', {
      alpha: true,
      antialias: true,
      failIfMajorPerformanceCaveat: false
    });
    return Boolean(gl);
  } catch {
    return false;
  }
}

function compileShader(gl, type, source) {
  const shader = gl.createShader(type);
  if (!shader) return null;
  gl.shaderSource(shader, source);
  gl.compileShader(shader);
  if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
    gl.deleteShader(shader);
    return null;
  }
  return shader;
}

function createShaderProgram(gl, vsSource, fsSource) {
  const vs = compileShader(gl, gl.VERTEX_SHADER, vsSource);
  if (!vs) return null;
  const fs = compileShader(gl, gl.FRAGMENT_SHADER, fsSource);
  if (!fs) {
    gl.deleteShader(vs);
    return null;
  }
  const program = gl.createProgram();
  if (!program) {
    gl.deleteShader(vs);
    gl.deleteShader(fs);
    return null;
  }
  gl.attachShader(program, vs);
  gl.attachShader(program, fs);
  gl.linkProgram(program);
  gl.deleteShader(vs);
  gl.deleteShader(fs);

  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
    gl.deleteProgram(program);
    return null;
  }
  return program;
}

function buildElasticGridGeometry(segments) {
  const cols = Math.max(4, Math.min(48, Math.floor(segments) || LIVE_PHOTO_GRID_SEGMENTS));
  const rows = cols;
  const vertCount = (cols + 1) * (rows + 1);
  const vertices = new Float32Array(vertCount * 2);

  let vPtr = 0;
  for (let y = 0; y <= rows; y += 1) {
    const v = y / rows;
    for (let x = 0; x <= cols; x += 1) {
      const u = x / cols;
      vertices[vPtr++] = u;
      vertices[vPtr++] = v;
    }
  }

  const indexCount = cols * rows * 6;
  const indices = new Uint16Array(indexCount);
  let iPtr = 0;
  const stride = cols + 1;
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      const tl = y * stride + x;
      const tr = tl + 1;
      const bl = tl + stride;
      const br = bl + 1;
      indices[iPtr++] = tl;
      indices[iPtr++] = bl;
      indices[iPtr++] = tr;
      indices[iPtr++] = tr;
      indices[iPtr++] = bl;
      indices[iPtr++] = br;
    }
  }

  return { vertices, indices, indexCount };
}

function parseStrictFinite(val) {
  if (typeof val !== 'number' && typeof val !== 'string') return NaN;
  if (typeof val === 'string' && !val.trim()) return NaN;
  const n = Number(val);
  return Number.isFinite(n) ? n : NaN;
}

function parseStrictPositive(val, fallback) {
  const n = parseStrictFinite(val);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

function isBlobLike(val) {
  if (!val || typeof val !== 'object') return false;
  if (typeof Blob !== 'undefined' && val instanceof Blob) return true;
  return typeof val.size === 'number' && typeof val.type === 'string' && typeof val.arrayBuffer === 'function';
}

function normalizeVideoSlotMap(slotMap) {
  const out = { idle: null, thinking: null, speaking: null, happy: null };
  if (!slotMap || typeof slotMap !== 'object') return out;
  for (const slot of VIDEO_SLOTS) {
    const v = slotMap[slot];
    if (typeof v === 'string' && v.trim()) {
      out[slot] = v.trim();
    } else if (isBlobLike(v)) {
      out[slot] = v;
    }
  }
  return out;
}

function hasAnyVideoClip(normalizedMap) {
  if (!normalizedMap || typeof normalizedMap !== 'object') return false;
  for (const slot of VIDEO_SLOTS) {
    if (normalizedMap[slot]) return true;
  }
  return false;
}

function getBoundSlotsFromMap(normalizedMap) {
  if (!normalizedMap || typeof normalizedMap !== 'object') return [];
  return VIDEO_SLOTS.filter((slot) => Boolean(normalizedMap[slot]));
}

export function computePortraitCoverTransform(canvasW, canvasH, imgW, imgH) {
  const safeCanvasW = Math.max(1, parseStrictPositive(canvasW, 1));
  const safeCanvasH = Math.max(1, parseStrictPositive(canvasH, 1));
  const safeImgW = Math.max(1, parseStrictPositive(imgW, 1));
  const safeImgH = Math.max(1, parseStrictPositive(imgH, 1));

  const canvasAspect = safeCanvasW / safeCanvasH;
  const imgAspect = safeImgW / safeImgH;

  let scaleX = 1;
  let scaleY = 1;
  let offsetX = 0;
  let offsetY = 0;

  if (imgAspect > canvasAspect) {
    // Wide image: crop sides evenly to preserve natural proportions
    scaleX = canvasAspect / imgAspect;
    scaleY = 1;
  } else {
    // Tall image: crop top/bottom with slight upper-portrait bias to preserve head framing
    scaleX = 1;
    scaleY = imgAspect / canvasAspect;
    const maxShift = Math.max(0, (1 - scaleY) * 0.5 - 0.01);
    offsetY = -Math.min(maxShift, (1 - scaleY) * 0.16);
  }

  return { scaleX, scaleY, offsetX, offsetY };
}

/**
 * Exact algebraic inverse of the cover texture mapping:
 * texUv = (gridUv - 0.5) * scale + 0.5 + offset
 * => gridUv = (texUv - 0.5 - offset) / scale + 0.5
 */
export function projectImagePointToGridUv(pt, cover) {
  const rawPx = parseStrictFinite(pt?.x);
  const rawPy = parseStrictFinite(pt?.y);
  const px = Number.isFinite(rawPx) ? rawPx : 0.5;
  const py = Number.isFinite(rawPy) ? rawPy : 0.5;
  const sx = Math.max(1e-4, parseStrictPositive(cover?.scaleX, 1));
  const sy = Math.max(1e-4, parseStrictPositive(cover?.scaleY, 1));
  const rawOx = parseStrictFinite(cover?.offsetX);
  const rawOy = parseStrictFinite(cover?.offsetY);
  const ox = Number.isFinite(rawOx) ? rawOx : 0;
  const oy = Number.isFinite(rawOy) ? rawOy : 0;
  return {
    x: (px - 0.5 - ox) / sx + 0.5,
    y: (py - 0.5 - oy) / sy + 0.5
  };
}

/**
 * Biological asymmetric eyelid blink weight curve in [0, 1]:
 * 65ms fast smooth close -> 20ms closed dwell (65..85ms) -> 110ms gentler open (85..195ms).
 */
export function sampleBlinkWeight(elapsedMs, durationMs = 195) {
  return fsmSampleBlinkWeight(elapsedMs, durationMs);
}

function isRemoteCrossOriginUrl(url) {
  if (typeof url !== 'string') return false;
  if (!/^https?:\/\//i.test(url)) return false;
  if (typeof window === 'undefined' || !window.location?.origin) return true;
  try {
    return new URL(url, window.location.href).origin !== window.location.origin;
  } catch {
    return true;
  }
}

function resolveDefaultPoseUrls(poseId) {
  const pose = STAGE_POSES[normalizePose(poseId)] || STAGE_POSES.idle;
  const urls = [];
  if (pose?.imageWebp) urls.push(pose.imageWebp);
  if (pose?.imageJpg) urls.push(pose.imageJpg);
  return urls;
}

function traceEllipsePath(ctx, cx, cy, rx, ry) {
  const safeRx = Math.max(0.5, rx);
  const safeRy = Math.max(0.5, ry);
  if (typeof ctx.ellipse === 'function') {
    ctx.ellipse(cx, cy, safeRx, safeRy, 0, 0, Math.PI * 2);
  } else if (typeof ctx.arc === 'function') {
    ctx.save();
    ctx.translate(cx, cy);
    ctx.scale(safeRx, safeRy);
    ctx.arc(0, 0, 1, 0, Math.PI * 2);
    ctx.restore();
  }
}

function rgbCss(rgb, alpha = 1) {
  const r = Math.round(clamp(rgb[0], 0, 255));
  const g = Math.round(clamp(rgb[1], 0, 255));
  const b = Math.round(clamp(rgb[2], 0, 255));
  if (alpha >= 0.999) return `rgb(${r}, ${g}, ${b})`;
  return `rgba(${r}, ${g}, ${b}, ${clamp(alpha, 0, 1).toFixed(3)})`;
}

export function createLivePhotoDriver({
  photoSource = null,
  defaultPhotoUrl = null,
  faceRig: initialFaceRig = null,
  gridSegments = LIVE_PHOTO_GRID_SEGMENTS,
  onPhotoLoaded = () => {},
  onPhotoError = () => {},
  onClickPortrait = () => {},
  onRendererChange = () => {},
  seed = null,
  initialClockMs = 0,
  externalTapGestures = false,
  disableBuiltInTapClick = false,
  onTelemetry = null
} = {}) {
  let containerEl = null;
  let stageWrapEl = null;
  let canvasEl = null;
  let mounted = false;
  let renderPaused = false;
  let contextLost = false;
  let fallbackPhoto = null;
  let disposed = false;

  // Renderer handles ('webgl2' | 'canvas2d' | 'headless')
  let rendererType = 'headless';
  let softwareRenderer = false;
  let gl = null;
  let ctx2d = null;
  let glProgram = null;
  let glVao = null;
  let glVertexBuffer = null;
  let glIndexBuffer = null;
  let glTexture = null;
  let glIndexCount = 0;
  let glUniforms = null;

  // DOM observers & listeners
  let rafId = null;
  let resizeObserver = null;
  let windowResizeHandler = null;
  let reducedMotionMql = null;
  let reducedMotionHandler = null;
  let contextLostHandler = null;
  let contextRestoredHandler = null;
  let canvasClickHandler = null;

  // Dimensions
  let cssWidth = 320;
  let cssHeight = 360;
  let dpr = 1;

  // Photo state
  let customPhotoSource = photoSource || null;
  let ownedBlobUrl = null;
  let activeImage = null;
  let activeImageUrl = null;
  let activeImageReady = false;
  let photoFade = 1;
  let loadSeq = 0;

  // Calibrated FaceRig + Meta + Canvas2D sampled palette
  let faceRig = normalizeFaceRig(initialFaceRig || DEFAULT_FACE_RIG);
  const faceRigMeta = {
    eyeAspect: 0.64,
    eyeOpennessHint: 'unknown',
    confidence: 1,
    source: 'default'
  };
  let sampledPalette = {
    leftLidRgb: [...DEFAULT_SAMPLED_PALETTE.leftLidRgb],
    rightLidRgb: [...DEFAULT_SAMPLED_PALETTE.rightLidRgb],
    lashRgb: [...DEFAULT_SAMPLED_PALETTE.lashRgb],
    cheekRgb: [...DEFAULT_SAMPLED_PALETTE.cheekRgb]
  };

  // Animation & AvatarDriver state
  let currentPose = 'idle';
  let currentExpression = 'neutral';
  let targetMouth = 0;
  let smoothMouth = 0;
  let targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let targetGaze = { x: 0, y: 0 };
  let isWatching = false;
  let isListening = false;
  let nightAmbience = false;
  let transparentBackground = false;
  let reducedMotion = detectReducedMotion();
  let suppressBuiltInTapClick = Boolean(externalTapGestures || disableBuiltInTapClick);
  let lastReactionWallMs = -1e9;

  // Speaking activity coordination (explicit vs viseme auto-hold)
  let explicitSpeaking = false;
  let visemeSpeakingHoldSec = 0;

  // Atmospheric mood scalars (preserved legacy mood grading)
  let smoothWarmBlush = 0;
  let smoothCrispBoost = 0;
  let smoothWatching = 0;
  let smoothNight = 0;
  let smoothLegacySmile = 0;

  // Transient motion pulse (playMotion: hand_towel / lower_voice / listen)
  let activeMotion = null; // { id, elapsed, duration }

  // Simulation clocks & telemetry counters
  let ambientTime = 0;
  let lastFrameMs = 0;
  let frameCount = 0;
  let lastTelemetry = null;
  let ownLastWindowState = null;
  const telemetryListeners = new Set();

  // Lazy P1 Video Loop Pool state (zero static import!)
  let videoPool = null;
  let videoLoadSeq = 0;
  let videoStateSyncSeq = 0;
  let pendingVideoClips = null;
  let lastVideoFsmState = null;
  let videoActive = false;
  let videoPoolSnapshot = { activeSlot: null, boundSlots: [] };

  // Autonomous M1 Behavior FSM
  const fsm = createAvatarBehaviorFSM({
    seed,
    initialClockMs,
    reducedMotion,
    eyeOpennessHint: faceRigMeta.eyeOpennessHint
  });

  function applyFaceRigMetaInternal(meta, fallbackObj = null) {
    const src =
      meta && typeof meta === 'object'
        ? meta
        : fallbackObj && typeof fallbackObj === 'object'
          ? fallbackObj
          : null;
    if (!src) return;

    const parsedAspect = parseStrictFinite(src.eyeAspect);
    if (Number.isFinite(parsedAspect)) {
      faceRigMeta.eyeAspect = clamp(parsedAspect, 0.45, 0.88);
    }
    if (typeof src.eyeOpennessHint === 'string') {
      const hint = src.eyeOpennessHint.trim().toLowerCase();
      if (hint === 'open' || hint === 'closed' || hint === 'unknown') {
        faceRigMeta.eyeOpennessHint = hint;
        fsm.setEyeOpennessHint(hint);
      }
    }
    const parsedConf = parseStrictFinite(src.confidence);
    if (Number.isFinite(parsedConf)) {
      faceRigMeta.confidence = clamp(parsedConf, 0, 1);
    }
    if (typeof src.source === 'string' && src.source.trim()) {
      faceRigMeta.source = src.source.trim();
    }
  }

  // Hydrate initial metadata if passed on initialFaceRig
  applyFaceRigMetaInternal(null, initialFaceRig);

  function formatFsmState(pose) {
    if (!pose) return 'idle';
    if (pose.state === 'reacting' && pose.reactionKind) {
      return `reacting:${pose.reactionKind}`;
    }
    return pose.state || 'idle';
  }

  function buildTelemetrySnapshot(poseInput = null, effectiveMouth = null) {
    const pose = poseInput || fsm.getSnapshot();
    const fsmStateStr = formatFsmState(pose);
    const mouthVal =
      effectiveMouth !== null && Number.isFinite(effectiveMouth)
        ? clamp(effectiveMouth, 0, 1)
        : reducedMotion
          ? 0
          : clamp(Math.max(smoothMouth, finiteOr(pose.mouthHint, 0) * 0.65), 0, 1);

    return {
      version: 2,
      renderer: videoActive ? 'video_loop' : rendererType,
      fsmState: fsmStateStr,
      ambientMicro: pose.subAction || null,
      emotion: pose.emotion || currentExpression || 'neutral',
      frameCount,
      blinkCount: finiteOr(pose.blinkCount, 0),
      blinkL: finiteOr(pose.blinkL, 0),
      blinkR: finiteOr(pose.blinkR, 0),
      happySquint: finiteOr(pose.happySquint, 0),
      sleepyDroop: finiteOr(pose.sleepyDroop, 0),
      eyeWide: finiteOr(pose.eyeWide, 0),
      eyeGaze: {
        x: finiteOr(pose.eyeGazeX, 0),
        y: finiteOr(pose.eyeGazeY, 0)
      },
      browLiftL: finiteOr(pose.browLiftL, 0),
      browLiftR: finiteOr(pose.browLiftR, 0),
      headYaw: finiteOr(pose.headYaw, 0),
      headRoll: finiteOr(pose.headRoll, 0),
      headPitch: finiteOr(pose.headPitch, 0),
      headNod: finiteOr(pose.headNod, 0),
      leanZoom: finiteOr(pose.leanZoom, 0),
      smile: finiteOr(pose.smile, 0),
      mouthOpen: finiteOr(mouthVal, 0),
      cheekBlush: finiteOr(pose.cheekBlush, 0),
      cheekSquish: {
        side: pose.cheekSquishSide === -1 ? -1 : pose.cheekSquishSide === 1 ? 1 : 0,
        amount: finiteOr(pose.cheekSquishAmount, 0)
      },
      thinkingAura: finiteOr(pose.thinkingAura, 0),
      faceRig: {
        leftEye: { ...faceRig.leftEye },
        rightEye: { ...faceRig.rightEye },
        mouth: { ...faceRig.mouth },
        neck: { ...faceRig.neck },
        faceScale: finiteOr(faceRig.faceScale, 1),
        calibrated: Boolean(faceRig.calibrated),
        eyeAspect: finiteOr(faceRigMeta.eyeAspect, 0.64),
        eyeOpennessHint: faceRigMeta.eyeOpennessHint,
        confidence: finiteOr(faceRigMeta.confidence, 1),
        source: faceRigMeta.source
      },
      videoPool: {
        activeSlot: videoPoolSnapshot.activeSlot || null,
        boundSlots: [...(videoPoolSnapshot.boundSlots || [])]
      }
    };
  }

  function publishTelemetry(poseInput = null, effectiveMouth = null, { notify = true } = {}) {
    const snapshot = buildTelemetrySnapshot(poseInput, effectiveMouth);
    lastTelemetry = snapshot;

    if (typeof window !== 'undefined' && !disposed) {
      ownLastWindowState = snapshot;
      try {
        window.__avatarState = snapshot;
      } catch {}
    }

    if (notify) {
      if (typeof onTelemetry === 'function') {
        try {
          onTelemetry(snapshot);
        } catch {}
      }
      for (const listener of telemetryListeners) {
        try {
          listener(snapshot);
        } catch {}
      }
    }
    return snapshot;
  }

  function samplePortraitPalette() {
    const fallback = {
      leftLidRgb: [...DEFAULT_SAMPLED_PALETTE.leftLidRgb],
      rightLidRgb: [...DEFAULT_SAMPLED_PALETTE.rightLidRgb],
      lashRgb: [...DEFAULT_SAMPLED_PALETTE.lashRgb],
      cheekRgb: [...DEFAULT_SAMPLED_PALETTE.cheekRgb]
    };

    if (typeof document === 'undefined' || !activeImage || !activeImageReady) {
      sampledPalette = fallback;
      return sampledPalette;
    }

    try {
      const off = document.createElement('canvas');
      off.width = 64;
      off.height = 64;
      const octx = off.getContext?.('2d');
      if (!octx || typeof octx.drawImage !== 'function' || typeof octx.getImageData !== 'function') {
        sampledPalette = fallback;
        return sampledPalette;
      }
      octx.drawImage(activeImage, 0, 0, 64, 64);
      const imgData = octx.getImageData(0, 0, 64, 64);
      const data = imgData?.data;
      if (!data || data.length < 64 * 64 * 4) {
        sampledPalette = fallback;
        return sampledPalette;
      }

      const iodImg = Math.hypot(
        faceRig.rightEye.x - faceRig.leftEye.x,
        faceRig.rightEye.y - faceRig.leftEye.y
      );
      const eyeRadImg = clamp(iodImg * 0.26, 0.02, 0.12);

      const samplePatchAboveEye = (eyePt) => {
        const cx = Math.round(clamp(eyePt.x, 0.04, 0.96) * 63);
        const cy = Math.round(clamp(eyePt.y - eyeRadImg * 1.25, 0.02, 0.96) * 63);
        let rSum = 0;
        let gSum = 0;
        let bSum = 0;
        let count = 0;
        for (let dy = -1; dy <= 1; dy += 1) {
          const py = clamp(cy + dy, 0, 63);
          for (let dx = -2; dx <= 2; dx += 1) {
            const px = clamp(cx + dx, 0, 63);
            const idx = (py * 64 + px) * 4;
            if (data[idx + 3] >= 128) {
              rSum += data[idx];
              gSum += data[idx + 1];
              bSum += data[idx + 2];
              count += 1;
            }
          }
        }
        if (count === 0) return [...DEFAULT_SAMPLED_PALETTE.leftLidRgb];
        return [Math.round(rSum / count), Math.round(gSum / count), Math.round(bSum / count)];
      };

      const leftLidRgb = samplePatchAboveEye(faceRig.leftEye);
      const rightLidRgb = samplePatchAboveEye(faceRig.rightEye);
      const avgR = (leftLidRgb[0] + rightLidRgb[0]) * 0.5;
      const avgG = (leftLidRgb[1] + rightLidRgb[1]) * 0.5;
      const avgB = (leftLidRgb[2] + rightLidRgb[2]) * 0.5;
      const lashRgb = [
        Math.round(Math.min(44, avgR * 0.24)),
        Math.round(Math.min(34, avgG * 0.20)),
        Math.round(Math.min(36, avgB * 0.22))
      ];

      sampledPalette = {
        leftLidRgb,
        rightLidRgb,
        lashRgb,
        cheekRgb: [...DEFAULT_SAMPLED_PALETTE.cheekRgb]
      };
    } catch {
      sampledPalette = fallback;
    }

    return sampledPalette;
  }

  function revokeOwnedBlobUrl() {
    if (ownedBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(ownedBlobUrl);
      } catch {}
    }
    ownedBlobUrl = null;
  }

  function releaseGlResources() {
    if (!gl) return;
    try {
      if (glTexture) gl.deleteTexture(glTexture);
      if (glVertexBuffer) gl.deleteBuffer(glVertexBuffer);
      if (glIndexBuffer) gl.deleteBuffer(glIndexBuffer);
      if (glVao) gl.deleteVertexArray(glVao);
      if (glProgram) gl.deleteProgram(glProgram);
    } catch {}
    glTexture = null;
    glVertexBuffer = null;
    glIndexBuffer = null;
    glVao = null;
    glProgram = null;
    glUniforms = null;
    glIndexCount = 0;
  }

  function initWebGL2(canvas) {
    try {
      const context = canvas.getContext('webgl2', {
        alpha: true,
        antialias: true,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        preserveDrawingBuffer: false,
        powerPreference: 'default'
      });
      if (!context) return false;

      const program = createShaderProgram(context, VERTEX_SHADER_SOURCE, FRAGMENT_SHADER_SOURCE);
      if (!program) return false;

      const { vertices, indices, indexCount } = buildElasticGridGeometry(gridSegments);

      const vao = context.createVertexArray();
      const vbo = context.createBuffer();
      const ibo = context.createBuffer();
      const tex = context.createTexture();
      if (!vao || !vbo || !ibo || !tex) {
        if (vao) context.deleteVertexArray(vao);
        if (vbo) context.deleteBuffer(vbo);
        if (ibo) context.deleteBuffer(ibo);
        if (tex) context.deleteTexture(tex);
        context.deleteProgram(program);
        return false;
      }

      context.bindVertexArray(vao);

      context.bindBuffer(context.ARRAY_BUFFER, vbo);
      context.bufferData(context.ARRAY_BUFFER, vertices, context.STATIC_DRAW);

      const gridUvLoc = context.getAttribLocation(program, 'aGridUv');
      if (gridUvLoc < 0) {
        context.bindVertexArray(null);
        context.deleteVertexArray(vao);
        context.deleteBuffer(vbo);
        context.deleteBuffer(ibo);
        context.deleteTexture(tex);
        context.deleteProgram(program);
        return false;
      }
      context.enableVertexAttribArray(gridUvLoc);
      context.vertexAttribPointer(gridUvLoc, 2, context.FLOAT, false, 0, 0);

      context.bindBuffer(context.ELEMENT_ARRAY_BUFFER, ibo);
      context.bufferData(context.ELEMENT_ARRAY_BUFFER, indices, context.STATIC_DRAW);
      context.bindVertexArray(null);

      // Seed 1x1 warm neutral placeholder pixel until photo uploads
      context.bindTexture(context.TEXTURE_2D, tex);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_S, context.CLAMP_TO_EDGE);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_WRAP_T, context.CLAMP_TO_EDGE);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MIN_FILTER, context.LINEAR);
      context.texParameteri(context.TEXTURE_2D, context.TEXTURE_MAG_FILTER, context.LINEAR);
      context.texImage2D(
        context.TEXTURE_2D,
        0,
        context.RGBA,
        1,
        1,
        0,
        context.RGBA,
        context.UNSIGNED_BYTE,
        new Uint8Array([242, 237, 230, 255])
      );
      context.bindTexture(context.TEXTURE_2D, null);

      gl = context;
      glProgram = program;
      glVao = vao;
      glVertexBuffer = vbo;
      glIndexBuffer = ibo;
      glTexture = tex;
      glIndexCount = indexCount;
      glUniforms = {
        uImageScale: gl.getUniformLocation(program, 'uImageScale'),
        uImageOffset: gl.getUniformLocation(program, 'uImageOffset'),
        uOverscan: gl.getUniformLocation(program, 'uOverscan'),
        uCanvasAspect: gl.getUniformLocation(program, 'uCanvasAspect'),
        uBreathChest: gl.getUniformLocation(program, 'uBreathChest'),
        uBreathHead: gl.getUniformLocation(program, 'uBreathHead'),
        uSway: gl.getUniformLocation(program, 'uSway'),
        uGaze: gl.getUniformLocation(program, 'uGaze'),
        uHeadYaw: gl.getUniformLocation(program, 'uHeadYaw'),
        uHeadPitch: gl.getUniformLocation(program, 'uHeadPitch'),
        uHeadTilt: gl.getUniformLocation(program, 'uHeadTilt'),
        uLeanZoom: gl.getUniformLocation(program, 'uLeanZoom'),
        uHeadNod: gl.getUniformLocation(program, 'uHeadNod'),
        uMouthOpen: gl.getUniformLocation(program, 'uMouthOpen'),
        uVisemes: gl.getUniformLocation(program, 'uVisemes'),
        uVisemeOh: gl.getUniformLocation(program, 'uVisemeOh'),
        uMotionPulse: gl.getUniformLocation(program, 'uMotionPulse'),
        uLeftEye: gl.getUniformLocation(program, 'uLeftEye'),
        uRightEye: gl.getUniformLocation(program, 'uRightEye'),
        uMouthCenter: gl.getUniformLocation(program, 'uMouthCenter'),
        uNeckPivot: gl.getUniformLocation(program, 'uNeckPivot'),
        uFaceRadius: gl.getUniformLocation(program, 'uFaceRadius'),
        uEyeRadius: gl.getUniformLocation(program, 'uEyeRadius'),
        uEyeAspect: gl.getUniformLocation(program, 'uEyeAspect'),
        uBlink: gl.getUniformLocation(program, 'uBlink'),
        uBlinkL: gl.getUniformLocation(program, 'uBlinkL'),
        uBlinkR: gl.getUniformLocation(program, 'uBlinkR'),
        uHappySquint: gl.getUniformLocation(program, 'uHappySquint'),
        uSleepyDroop: gl.getUniformLocation(program, 'uSleepyDroop'),
        uEyeWide: gl.getUniformLocation(program, 'uEyeWide'),
        uEyeGaze: gl.getUniformLocation(program, 'uEyeGaze'),
        uBrowLift: gl.getUniformLocation(program, 'uBrowLift'),
        uSmile: gl.getUniformLocation(program, 'uSmile'),
        uCheekBlush: gl.getUniformLocation(program, 'uCheekBlush'),
        uCheekSquish: gl.getUniformLocation(program, 'uCheekSquish'),
        uThinkingAura: gl.getUniformLocation(program, 'uThinkingAura'),
        uPhotoTex: gl.getUniformLocation(program, 'uPhotoTex'),
        uTime: gl.getUniformLocation(program, 'uTime'),
        uVoiceEnergy: gl.getUniformLocation(program, 'uVoiceEnergy'),
        uWarmBlush: gl.getUniformLocation(program, 'uWarmBlush'),
        uCrispBoost: gl.getUniformLocation(program, 'uCrispBoost'),
        uWatching: gl.getUniformLocation(program, 'uWatching'),
        uNightAmbience: gl.getUniformLocation(program, 'uNightAmbience'),
        uFade: gl.getUniformLocation(program, 'uFade'),
        uTransparent: gl.getUniformLocation(program, 'uTransparent')
      };

      softwareRenderer = false;
      try {
        const rendererStr = String(gl.getParameter(gl.RENDERER) || '');
        const dbg = gl.getExtension?.('WEBGL_debug_renderer_info');
        const unmasked = dbg ? String(gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) || '') : '';
        softwareRenderer = /swiftshader|llvmpipe|software|mesa offscreen|microsoft basic render/i.test(
          `${rendererStr} ${unmasked}`
        );
      } catch {
        softwareRenderer = false;
      }

      rendererType = 'webgl2';
      return true;
    } catch {
      releaseGlResources();
      gl = null;
      return false;
    }
  }

  function initCanvas2D(canvas) {
    try {
      const ctx = canvas.getContext('2d', { alpha: true });
      if (!ctx) return false;
      ctx2d = ctx;
      rendererType = 'canvas2d';
      return true;
    } catch {
      ctx2d = null;
      return false;
    }
  }

  function uploadImageToWebGL(img) {
    if (!gl || !glTexture || !img || gl.isContextLost?.()) return false;
    try {
      gl.bindTexture(gl.TEXTURE_2D, glTexture);
      gl.pixelStorei(gl.UNPACK_FLIP_Y_WEBGL, false);
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, img);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
      gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
      gl.bindTexture(gl.TEXTURE_2D, null);
      return true;
    } catch {
      // If cross-origin tainted image blocks WebGL texImage2D, degrade smoothly to Canvas2D
      if (canvasEl && !ctx2d) {
        releaseGlResources();
        gl = null;
        if (initCanvas2D(canvasEl)) {
          try {
            onRendererChange('canvas2d');
          } catch {}
        }
      }
      return false;
    }
  }

  function loadImageElement(url, { allowCrossOrigin = true } = {}) {
    return new Promise((resolve, reject) => {
      if (typeof Image === 'undefined') {
        resolve(null);
        return;
      }
      const img = new Image();
      img.decoding = 'async';
      if (allowCrossOrigin && isRemoteCrossOriginUrl(url)) {
        img.crossOrigin = 'anonymous';
      }
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error(`Failed to load photo: ${url}`));
      img.src = url;
    });
  }

  async function loadPhotoCandidateList(urls) {
    const seq = ++loadSeq;
    const validUrls = urls.filter((u) => typeof u === 'string' && u.trim());
    if (validUrls.length === 0) {
      return { ok: false, reason: 'empty_photo_source' };
    }

    if (typeof Image === 'undefined') {
      activeImageUrl = validUrls[0];
      activeImageReady = true;
      photoFade = 1;
      return { ok: true, headless: true, url: validUrls[0] };
    }

    let lastErr = null;
    for (const url of validUrls) {
      try {
        let img;
        try {
          img = await loadImageElement(url, { allowCrossOrigin: true });
        } catch (corsErr) {
          // Retry without crossOrigin for opaque remote images (will auto-fallback to Canvas2D if needed)
          if (isRemoteCrossOriginUrl(url)) {
            img = await loadImageElement(url, { allowCrossOrigin: false });
          } else {
            throw corsErr;
          }
        }

        if (disposed || seq !== loadSeq) {
          return { ok: false, reason: 'superseded' };
        }
        if (!img) {
          return { ok: true, headless: true, url };
        }

        activeImage = img;
        activeImageUrl = url;
        activeImageReady = true;
        photoFade = reducedMotion ? 0.25 : 0.08;

        samplePortraitPalette();

        if (contextLost || rendererType === 'headless') showStaticFallback();
        if (rendererType === 'webgl2' && !contextLost) {
          uploadImageToWebGL(img);
        }

        requestRenderOrStartLoop();

        try {
          onPhotoLoaded({ url, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height });
        } catch {}

        return { ok: true, url, width: img.naturalWidth || img.width, height: img.naturalHeight || img.height };
      } catch (err) {
        lastErr = err;
      }
    }

    if (!disposed && seq === loadSeq) {
      if (!activeImageReady && defaultPhotoUrl && !validUrls.includes(defaultPhotoUrl)) {
        return loadPhotoCandidateList([defaultPhotoUrl]);
      }
      try {
        onPhotoError({ reason: 'photo_load_failed', message: lastErr?.message || '角色图片加载失败' });
      } catch {}
    }
    return { ok: false, reason: 'photo_load_failed', message: lastErr?.message || '角色图片加载失败' };
  }

  function resolveCurrentPhotoUrls() {
    if (typeof customPhotoSource === 'string' && customPhotoSource.trim()) {
      return [customPhotoSource.trim()];
    }
    if (ownedBlobUrl) {
      return [ownedBlobUrl];
    }
    if (typeof defaultPhotoUrl === 'string' && defaultPhotoUrl.trim()) {
      return [defaultPhotoUrl.trim(), ...resolveDefaultPoseUrls(currentPose)];
    }
    return resolveDefaultPoseUrls(currentPose);
  }

  function syncCanvasSize() {
    if (!canvasEl || !containerEl) return;
    const rect = containerEl.getBoundingClientRect ? containerEl.getBoundingClientRect() : null;
    const nextCssW = Math.max(64, Math.round(rect?.width || containerEl.clientWidth || cssWidth || 320));
    const nextCssH = Math.max(64, Math.round(rect?.height || containerEl.clientHeight || cssHeight || 360));
    const rawDpr = typeof window !== 'undefined' && Number.isFinite(window.devicePixelRatio) ? window.devicePixelRatio : 1;
    let nextDpr = Math.min(2, Math.max(1, rawDpr));
    if (softwareRenderer) {
      const maxEdge = Math.max(nextCssW, nextCssH);
      nextDpr = Math.min(1, 240 / Math.max(1, maxEdge));
    }

    const pixelW = Math.max(1, Math.round(nextCssW * nextDpr));
    const pixelH = Math.max(1, Math.round(nextCssH * nextDpr));

    cssWidth = nextCssW;
    cssHeight = nextCssH;
    dpr = nextDpr;

    if (canvasEl.width !== pixelW || canvasEl.height !== pixelH) {
      canvasEl.width = pixelW;
      canvasEl.height = pixelH;
    }
    if (gl && !gl.isContextLost?.()) {
      gl.viewport(0, 0, pixelW, pixelH);
    }
  }

  function evaluateMoodTargets() {
    const isSoftMood =
      currentPose === 'soft' ||
      currentExpression === 'blush' ||
      currentExpression === 'gentle' ||
      currentExpression === 'listen' ||
      isWatching;
    const isProudMood = !isSoftMood && (currentPose === 'towel' || currentExpression === 'proud');

    const warmBlushTarget = clamp(isSoftMood ? (currentExpression === 'blush' ? 1.0 : 0.78) : 0.0, 0, 1);
    const crispBoostTarget = isProudMood ? 0.85 : 0.0;
    const watchingTarget = isWatching || currentExpression === 'listen' ? 1.0 : 0.0;
    const nightTarget = nightAmbience ? 1.0 : 0.0;

    let smileTarget = 0.08;
    if (currentExpression === 'proud' || currentPose === 'towel') smileTarget = 0.55;
    else if (currentExpression === 'blush') smileTarget = 0.68;
    else if (currentExpression === 'gentle' || currentPose === 'soft') smileTarget = 0.45;

    return {
      warmBlushTarget,
      crispBoostTarget,
      watchingTarget,
      nightTarget,
      smileTarget
    };
  }

  function evaluateTransientMotion(dt) {
    if (!activeMotion || reducedMotion) {
      if (reducedMotion) activeMotion = null;
      return { lean: 0, nod: 0, tilt: 0 };
    }

    activeMotion.elapsed += dt;
    const t = activeMotion.elapsed / Math.max(0.1, activeMotion.duration);
    if (t >= 1) {
      activeMotion = null;
      return { lean: 0, nod: 0, tilt: 0 };
    }

    const env = Math.sin(Math.pow(t, 0.72) * Math.PI);

    if (activeMotion.id === 'hand_towel') {
      const crispWave = Math.sin(t * Math.PI * 1.35);
      return {
        lean: 0.034 * env,
        nod: 0.18 * env,
        tilt: -0.042 * crispWave * (1 - t * 0.6)
      };
    }

    if (activeMotion.id === 'lower_voice') {
      const nodDip = Math.sin(Math.min(1, t * 1.15) * Math.PI);
      return {
        lean: 0.022 * env,
        nod: -0.68 * nodDip,
        tilt: 0.018 * env
      };
    }

    if (activeMotion.id === 'listen') {
      const holdEnv = Math.sin(Math.pow(t, 0.58) * Math.PI);
      return {
        lean: 0.016 * holdEnv,
        nod: -0.18 * holdEnv,
        tilt: 0.062 * holdEnv
      };
    }

    return {
      lean: 0.014 * env,
      nod: 0.08 * env,
      tilt: 0.012 * env
    };
  }

  function stepSimulation(dt, { bypassRealTimeCap = false } = {}) {
    const rawDt = finiteOr(dt, 0);
    const safeDt = bypassRealTimeCap
      ? Math.max(0, rawDt)
      : Math.min(0.15, Math.max(0.001, rawDt));

    ambientTime += safeDt;

    if (visemeSpeakingHoldSec > 0 && safeDt > 0) {
      visemeSpeakingHoldSec = Math.max(0, visemeSpeakingHoldSec - safeDt);
      if (visemeSpeakingHoldSec === 0 && !explicitSpeaking) {
        fsm.setSpeaking(false, 0);
      }
    }

    if (photoFade < 1 && safeDt > 0) {
      photoFade = Math.min(1, photoFade + safeDt * (reducedMotion ? 4.2 : 3.4));
    }

    const targets = evaluateMoodTargets();
    if (safeDt > 0) {
      const moodAlpha = dampAlpha(reducedMotion ? 20 : 4.2, safeDt);
      smoothWarmBlush += (targets.warmBlushTarget - smoothWarmBlush) * moodAlpha;
      smoothCrispBoost += (targets.crispBoostTarget - smoothCrispBoost) * moodAlpha;
      smoothWatching += (targets.watchingTarget - smoothWatching) * moodAlpha;
      smoothNight += (targets.nightTarget - smoothNight) * moodAlpha;
      smoothLegacySmile += (targets.smileTarget - smoothLegacySmile) * moodAlpha;

      const mouthSpeed = targetMouth > smoothMouth ? 22 : 12;
      const mouthAlpha = dampAlpha(mouthSpeed, safeDt);
      smoothMouth += (targetMouth - smoothMouth) * mouthAlpha;
      if (Math.abs(targetMouth - smoothMouth) < 0.002) smoothMouth = targetMouth;

      for (const key of ['open', 'aa', 'ih', 'ou', 'ee', 'oh']) {
        const next = targetVisemes[key];
        smoothVisemes[key] += (next - smoothVisemes[key]) * mouthAlpha;
        if (Math.abs(next - smoothVisemes[key]) < 0.002) smoothVisemes[key] = next;
      }
    }

    const pose = safeDt > 0 ? fsm.step(safeDt) : fsm.getSnapshot();
    const motionPulse = safeDt > 0 ? evaluateTransientMotion(safeDt) : { lean: 0, nod: 0, tilt: 0 };

    if (reducedMotion) {
      return {
        pose,
        breathChest: 0,
        breathHead: 0,
        swayX: 0,
        swayY: 0,
        gazeX: 0,
        gazeY: 0,
        eyeGazeX: 0,
        eyeGazeY: 0,
        headYaw: 0,
        headPitch: 0,
        headRoll: 0,
        headTilt: 0,
        leanZoom: 0,
        headNod: 0,
        blink: 0,
        blinkL: 0,
        blinkR: 0,
        happySquint: 0,
        sleepyDroop: 0,
        eyeWide: 0,
        browLiftL: 0,
        browLiftR: 0,
        smile: 0,
        cheekBlush: 0,
        cheekSquishSide: 0,
        cheekSquishAmount: 0,
        thinkingAura: 0,
        mouthOpen: 0,
        visemes: { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
        voiceEnergy: smoothMouth * 0.35,
        motionPulse: { lean: 0, nod: 0, tilt: 0 }
      };
    }

    const effectiveMouthOpen = clamp(Math.max(smoothMouth, finiteOr(pose.mouthHint, 0) * 0.65), 0, 1);
    const effectiveSmile = clamp(Math.max(finiteOr(pose.smile, 0), smoothLegacySmile * 0.45), -0.2, 1.0);
    const voiceEnergy = clamp(Math.max(effectiveMouthOpen, smoothVisemes.open, smoothVisemes.aa * 0.9), 0, 1);

    return {
      pose,
      breathChest: finiteOr(pose.breathChest, 0),
      breathHead: finiteOr(pose.breathHead, 0),
      swayX: finiteOr(pose.swayX, 0),
      swayY: finiteOr(pose.swayY, 0),
      gazeX: clamp(finiteOr(pose.eyeGazeX, 0) * 0.55, -1, 1),
      gazeY: clamp(finiteOr(pose.eyeGazeY, 0) * 0.55, -1, 1),
      eyeGazeX: finiteOr(pose.eyeGazeX, 0),
      eyeGazeY: finiteOr(pose.eyeGazeY, 0),
      headYaw: finiteOr(pose.headYaw, 0),
      headPitch: finiteOr(pose.headPitch, 0),
      headRoll: finiteOr(pose.headRoll, 0),
      headTilt: finiteOr(pose.headRoll, 0),
      leanZoom: finiteOr(pose.leanZoom, 0),
      headNod: finiteOr(pose.headNod, 0),
      blink: Math.max(finiteOr(pose.blinkL, 0), finiteOr(pose.blinkR, 0)),
      blinkL: finiteOr(pose.blinkL, 0),
      blinkR: finiteOr(pose.blinkR, 0),
      happySquint: finiteOr(pose.happySquint, 0),
      sleepyDroop: finiteOr(pose.sleepyDroop, 0),
      eyeWide: finiteOr(pose.eyeWide, 0),
      browLiftL: finiteOr(pose.browLiftL, 0),
      browLiftR: finiteOr(pose.browLiftR, 0),
      smile: effectiveSmile,
      cheekBlush: finiteOr(pose.cheekBlush, 0),
      cheekSquishSide: pose.cheekSquishSide === -1 ? -1 : pose.cheekSquishSide === 1 ? 1 : 0,
      cheekSquishAmount: finiteOr(pose.cheekSquishAmount, 0),
      thinkingAura: finiteOr(pose.thinkingAura, 0),
      mouthOpen: effectiveMouthOpen,
      visemes: smoothVisemes,
      voiceEnergy,
      motionPulse
    };
  }

  function projectFaceRigToGrid(cover, canvasW = cssWidth, canvasH = cssHeight) {
    const leftEyeG = projectImagePointToGridUv(faceRig.leftEye, cover);
    const rightEyeG = projectImagePointToGridUv(faceRig.rightEye, cover);
    const mouthG = projectImagePointToGridUv(faceRig.mouth, cover);
    const neckG = projectImagePointToGridUv(faceRig.neck, cover);
    const canvasAspect = Math.max(0.2, Math.max(1, canvasW) / Math.max(1, canvasH));
    const iodIso = Math.hypot(
      rightEyeG.x - leftEyeG.x,
      (rightEyeG.y - leftEyeG.y) / canvasAspect
    );
    const faceRadius = clamp(iodIso * 1.45, 0.08, 0.48);
    const eyeRadius = clamp(iodIso * 0.26, 0.015, 0.11);
    return { leftEyeG, rightEyeG, mouthG, neckG, faceRadius, eyeRadius, canvasAspect };
  }

  function renderWebGL2Frame(frame) {
    if (!gl || !glProgram || !glVao || gl.isContextLost?.()) return;

    const canvasW = Math.max(1, canvasEl?.width || cssWidth);
    const canvasH = Math.max(1, canvasEl?.height || cssHeight);
    const imgW = activeImage?.naturalWidth || activeImage?.width || canvasW;
    const imgH = activeImage?.naturalHeight || activeImage?.height || canvasH;
    const cover = computePortraitCoverTransform(canvasW, canvasH, imgW, imgH);
    const rigG = projectFaceRigToGrid(cover, canvasW, canvasH);

    gl.viewport(0, 0, canvasW, canvasH);
    gl.clearColor(0, 0, 0, 0);
    gl.clear(gl.COLOR_BUFFER_BIT);

    gl.useProgram(glProgram);
    gl.bindVertexArray(glVao);

    gl.activeTexture(gl.TEXTURE0);
    gl.bindTexture(gl.TEXTURE_2D, glTexture);
    gl.uniform1i(glUniforms.uPhotoTex, 0);

    gl.uniform2f(glUniforms.uImageScale, cover.scaleX, cover.scaleY);
    gl.uniform2f(glUniforms.uImageOffset, cover.offsetX, cover.offsetY);
    gl.uniform1f(glUniforms.uOverscan, MESH_OVERSCAN);
    gl.uniform1f(glUniforms.uCanvasAspect, rigG.canvasAspect);
    gl.uniform1f(glUniforms.uBreathChest, frame.breathChest);
    gl.uniform1f(glUniforms.uBreathHead, frame.breathHead);
    gl.uniform2f(glUniforms.uSway, frame.swayX, frame.swayY);
    gl.uniform2f(glUniforms.uGaze, frame.gazeX, frame.gazeY);
    gl.uniform1f(glUniforms.uHeadYaw, frame.headYaw);
    gl.uniform1f(glUniforms.uHeadPitch, frame.headPitch);
    gl.uniform1f(glUniforms.uHeadTilt, frame.headTilt);
    gl.uniform1f(glUniforms.uLeanZoom, frame.leanZoom);
    gl.uniform1f(glUniforms.uHeadNod, frame.headNod);
    gl.uniform1f(glUniforms.uMouthOpen, frame.mouthOpen);
    gl.uniform4f(
      glUniforms.uVisemes,
      frame.visemes.aa,
      frame.visemes.ih,
      frame.visemes.ou,
      frame.visemes.ee
    );
    gl.uniform1f(glUniforms.uVisemeOh, frame.visemes.oh);
    gl.uniform3f(
      glUniforms.uMotionPulse,
      frame.motionPulse.lean,
      frame.motionPulse.nod,
      frame.motionPulse.tilt
    );
    gl.uniform2f(glUniforms.uLeftEye, rigG.leftEyeG.x, rigG.leftEyeG.y);
    gl.uniform2f(glUniforms.uRightEye, rigG.rightEyeG.x, rigG.rightEyeG.y);
    gl.uniform2f(glUniforms.uMouthCenter, rigG.mouthG.x, rigG.mouthG.y);
    gl.uniform2f(glUniforms.uNeckPivot, rigG.neckG.x, rigG.neckG.y);
    gl.uniform1f(glUniforms.uFaceRadius, rigG.faceRadius);
    gl.uniform1f(glUniforms.uEyeRadius, rigG.eyeRadius);
    gl.uniform1f(glUniforms.uEyeAspect, faceRigMeta.eyeAspect);
    gl.uniform1f(glUniforms.uBlink, frame.blink);
    gl.uniform1f(glUniforms.uBlinkL, frame.blinkL);
    gl.uniform1f(glUniforms.uBlinkR, frame.blinkR);
    gl.uniform1f(glUniforms.uHappySquint, frame.happySquint);
    gl.uniform1f(glUniforms.uSleepyDroop, frame.sleepyDroop);
    gl.uniform1f(glUniforms.uEyeWide, frame.eyeWide);
    gl.uniform2f(glUniforms.uEyeGaze, frame.eyeGazeX, frame.eyeGazeY);
    gl.uniform2f(glUniforms.uBrowLift, frame.browLiftL, frame.browLiftR);
    gl.uniform1f(glUniforms.uSmile, frame.smile);
    gl.uniform1f(glUniforms.uCheekBlush, frame.cheekBlush);
    gl.uniform2f(glUniforms.uCheekSquish, frame.cheekSquishSide, frame.cheekSquishAmount);
    gl.uniform1f(glUniforms.uThinkingAura, frame.thinkingAura);
    gl.uniform1f(glUniforms.uTime, ambientTime);
    gl.uniform1f(glUniforms.uVoiceEnergy, frame.voiceEnergy);
    gl.uniform1f(glUniforms.uWarmBlush, smoothWarmBlush);
    gl.uniform1f(glUniforms.uCrispBoost, smoothCrispBoost);
    gl.uniform1f(glUniforms.uWatching, smoothWatching);
    gl.uniform1f(glUniforms.uNightAmbience, smoothNight);
    gl.uniform1f(glUniforms.uFade, photoFade);
    gl.uniform1f(glUniforms.uTransparent, transparentBackground ? 1.0 : 0.0);

    gl.drawElements(gl.TRIANGLES, glIndexCount, gl.UNSIGNED_SHORT, 0);
    gl.bindVertexArray(null);
  }

  function renderCanvas2DFrame(frame) {
    if (!ctx2d || !canvasEl) return;
    const w = Math.max(1, canvasEl.width || cssWidth);
    const h = Math.max(1, canvasEl.height || cssHeight);
    ctx2d.clearRect(0, 0, w, h);

    if (!transparentBackground) {
      ctx2d.fillStyle = nightAmbience ? '#1c1714' : '#f4efe9';
      ctx2d.fillRect(0, 0, w, h);
    }

    let rigG = null;
    if (activeImage && activeImageReady) {
      const imgW = activeImage.naturalWidth || activeImage.width || w;
      const imgH = activeImage.naturalHeight || activeImage.height || h;
      const cover = computePortraitCoverTransform(w, h, imgW, imgH);
      rigG = projectFaceRigToGrid(cover, w, h);

      const srcW = imgW * cover.scaleX;
      const srcH = imgH * cover.scaleY;
      const srcX = (imgW - srcW) * 0.5 + imgW * cover.offsetX;
      const srcY = Math.max(0, Math.min(imgH - srcH, (imgH - srcH) * 0.5 + imgH * cover.offsetY));

      const strips = 16;
      const overscanW = w * MESH_OVERSCAN;
      const overscanH = h * MESH_OVERSCAN;
      const baseLeft = (w - overscanW) * 0.5;
      const baseTop = (h - overscanH) * 0.5;
      const pivotX = clamp(rigG.neckG.x, 0.1, 0.9) * w;
      const pivotY = clamp(rigG.neckG.y, 0.1, 0.9) * h;
      const faceCenterY = (rigG.leftEyeG.y + rigG.rightEyeG.y) * 0.5;
      const mouthY = rigG.mouthG.y;

      const evalStripOffset = (vMid) => {
        const lowerAnchor = 1 - clamp((vMid - (rigG.neckG.y + 0.16)) / 0.26, 0, 1);
        const upperBody = 1 - clamp((vMid - (rigG.neckG.y - 0.1)) / 0.52, 0, 1);
        const headMask =
          1 - clamp((vMid - (faceCenterY - 0.12)) / Math.max(0.2, rigG.neckG.y - faceCenterY + 0.16), 0, 1);
        const chestMask = Math.exp(-Math.pow((vMid - Math.min(0.86, rigG.neckG.y + 0.1)) / 0.23, 2)) * lowerAnchor;
        const faceDepth =
          Math.exp(-Math.pow((vMid - faceCenterY) / Math.max(0.18, rigG.faceRadius * 1.6), 2)) * lowerAnchor;
        const mouthBand =
          Math.exp(-Math.pow((vMid - mouthY) / Math.max(0.06, rigG.faceRadius * 0.45), 2)) * lowerAnchor;

        const dx =
          ((frame.gazeX * 0.018 + frame.headYaw * 0.022) * faceDepth +
            frame.gazeX * upperBody * 0.006 +
            frame.swayX * upperBody * 0.008) *
          w;
        const dy =
          (-(frame.breathChest * chestMask * 0.009 + frame.breathHead * headMask * 0.007) +
            (frame.gazeY * 0.012 + frame.headPitch * 0.016) * faceDepth -
            (frame.headNod + frame.motionPulse.nod) * headMask * 0.012 -
            frame.mouthOpen * headMask * 0.004 +
            (vMid > mouthY - 0.02 ? mouthBand * frame.mouthOpen * 0.007 : 0)) *
          h;
        return { dx, dy, chestMask, mouthBand };
      };

      ctx2d.save();
      ctx2d.globalAlpha = clamp(photoFade, 0, 1);

      const leanScale = 1 + frame.leanZoom + frame.motionPulse.lean;
      // Positive headRoll = CW in Canvas2D (+Y=DOWN), matching negated WebGL2 clip-space tilt
      const headTiltRad = frame.headRoll + frame.gazeX * 0.022 + frame.motionPulse.tilt;
      ctx2d.translate(pivotX, pivotY);
      ctx2d.scale(leanScale, leanScale);
      ctx2d.rotate(headTiltRad);
      ctx2d.translate(-pivotX, -pivotY);

      for (let i = 0; i < strips; i += 1) {
        const v0 = i / strips;
        const v1 = (i + 1) / strips;
        const vMid = (v0 + v1) * 0.5;
        const { dx, dy, chestMask, mouthBand } = evalStripOffset(vMid);

        const stripScaleX = 1 + frame.breathChest * chestMask * 0.014 + mouthBand * frame.visemes.ee * 0.008;
        const destW = overscanW * stripScaleX;
        const destX = baseLeft - (destW - overscanW) * 0.5 + dx;
        const destY = baseTop + v0 * overscanH + dy;
        const destH = (v1 - v0) * overscanH + 1.5;

        const sy = srcY + v0 * srcH;
        const sh = (v1 - v0) * srcH;
        ctx2d.drawImage(activeImage, srcX, sy, srcW, sh, destX, destY, destW, destH);
      }

      // Exact overscan + strip-aligned pixel coordinates for facial landmarks
      const faceStrip = evalStripOffset(faceCenterY);
      const mouthStrip = evalStripOffset(mouthY);
      const toFaceCanvasPx = (pt) => ({
        x: baseLeft + pt.x * overscanW + faceStrip.dx,
        y: baseTop + pt.y * overscanH + faceStrip.dy
      });
      const leftEyeC = toFaceCanvasPx(rigG.leftEyeG);
      const rightEyeC = toFaceCanvasPx(rigG.rightEyeG);
      const mouthC = {
        x: baseLeft + rigG.mouthG.x * overscanW + mouthStrip.dx,
        y: baseTop + rigG.mouthG.y * overscanH + mouthStrip.dy
      };

      const iodPx = Math.hypot(rightEyeC.x - leftEyeC.x, rightEyeC.y - leftEyeC.y);
      const eyeAngle = iodPx > 1 ? Math.atan2(rightEyeC.y - leftEyeC.y, rightEyeC.x - leftEyeC.x) : 0;
      const ca = Math.cos(eyeAngle);
      const sa = Math.sin(eyeAngle);
      const faceRadPx = Math.max(12, iodPx * 1.45);
      const erxPx = Math.max(4, iodPx * 0.26 * 1.18);
      const eryPx = Math.max(3, iodPx * 0.26 * clamp(faceRigMeta.eyeAspect, 0.45, 0.88));
      const erxGrid = erxPx / Math.max(1, overscanW);
      const eryGrid = eryPx / Math.max(1, overscanH);

      const winkAsym = Math.abs(frame.blinkL - frame.blinkR);
      const eyesSpec = [
        {
          center: leftEyeC,
          grid: rigG.leftEyeG,
          blinkThis: frame.blinkL,
          blinkOther: frame.blinkR,
          lidRgb: sampledPalette.leftLidRgb
        },
        {
          center: rightEyeC,
          grid: rigG.rightEyeG,
          blinkThis: frame.blinkR,
          blinkOther: frame.blinkL,
          lidRgb: sampledPalette.rightLidRgb
        }
      ];

      // 1. Clipped inner-eye iris shift & 2. Per-eye lid occlusion, drop shadow, tapered lash arc
      const gazeMag = Math.hypot(frame.eyeGazeX, frame.eyeGazeY);
      for (const eye of eyesSpec) {
        const squintWeight = winkAsym > 0.15 && eye.blinkThis < eye.blinkOther ? 0.18 : 1.0;
        const effSquint = frame.happySquint * squintWeight;
        const cEye = clamp(
          Math.max(eye.blinkThis, frame.sleepyDroop * 0.65) + effSquint * 0.92 - frame.eyeWide * 0.25,
          0,
          1
        );

        // 1. Clipped inner-eye iris gaze shift
        if (gazeMag > 0.02 && cEye < 0.92) {
          const sxEye = clamp(srcX + (eye.grid.x - erxGrid) * srcW, 0, Math.max(0, imgW - 2));
          const syEye = clamp(srcY + (eye.grid.y - eryGrid) * srcH, 0, Math.max(0, imgH - 2));
          const swEye = Math.max(2, Math.min(imgW - sxEye, 2 * erxGrid * srcW));
          const shEye = Math.max(2, Math.min(imgH - syEye, 2 * eryGrid * srcH));
          const shiftX = frame.eyeGazeX * erxPx * 0.36;
          const shiftY = frame.eyeGazeY * eryPx * 0.32;

          ctx2d.save();
          ctx2d.translate(eye.center.x, eye.center.y);
          ctx2d.rotate(eyeAngle);
          ctx2d.beginPath();
          traceEllipsePath(ctx2d, 0, 0, erxPx * 0.90, eryPx * 0.88);
          ctx2d.clip?.();
          ctx2d.rotate(-eyeAngle);
          ctx2d.drawImage(
            activeImage,
            sxEye,
            syEye,
            swEye,
            shEye,
            -erxPx + shiftX,
            -eryPx + shiftY,
            erxPx * 2,
            eryPx * 2
          );
          ctx2d.restore();
        }

        // 2. Upper/lower eyelid skin occlusion + drop shadow + tapered lash arc
        if (cEye > 0.03) {
          const cornerMeetY = lerp(0.04, 0.14, effSquint) * eryPx;
          const centerMeetY = lerp(0.24, -0.34, effSquint) * eryPx;
          const yUpperCorner = lerp(-1.08 * eryPx, cornerMeetY, cEye);
          const yUpperCenter = lerp(-1.08 * eryPx, centerMeetY, cEye);
          const ctrlUpperY = 2 * yUpperCenter - yUpperCorner;

          const lowerFrac = cEye * (0.22 + 0.35 * effSquint);
          const yLowerCorner = lerp(1.08 * eryPx, cornerMeetY, lowerFrac);
          const yLowerCenter = lerp(1.08 * eryPx, centerMeetY, lowerFrac);
          const ctrlLowerY = 2 * yLowerCenter - yLowerCorner;

          ctx2d.save();
          ctx2d.translate(eye.center.x, eye.center.y);
          ctx2d.rotate(eyeAngle);
          ctx2d.beginPath();
          traceEllipsePath(ctx2d, 0, 0, erxPx * 1.08, eryPx * 1.08);
          ctx2d.clip?.();

          // Upper lid skin polygon
          let upperFill = rgbCss(eye.lidRgb);
          if (typeof ctx2d.createLinearGradient === 'function') {
            const lidGrad = ctx2d.createLinearGradient(0, -eryPx * 1.15, 0, Math.max(yUpperCorner, yUpperCenter) + 1);
            lidGrad.addColorStop(0, rgbCss(eye.lidRgb));
            lidGrad.addColorStop(
              1,
              rgbCss([eye.lidRgb[0] * 0.90, eye.lidRgb[1] * 0.90, eye.lidRgb[2] * 0.90])
            );
            upperFill = lidGrad;
          }
          ctx2d.fillStyle = upperFill;
          ctx2d.beginPath();
          ctx2d.moveTo(-erxPx * 1.18, -eryPx * 1.25);
          ctx2d.lineTo(erxPx * 1.18, -eryPx * 1.25);
          ctx2d.lineTo(erxPx * 1.12, yUpperCorner);
          ctx2d.quadraticCurveTo(0, ctrlUpperY, -erxPx * 1.12, yUpperCorner);
          ctx2d.closePath?.();
          ctx2d.fill?.();

          // Lower lid rise on happySquint / deep closure
          if (lowerFrac > 0.05) {
            ctx2d.fillStyle = rgbCss(eye.lidRgb);
            ctx2d.beginPath();
            ctx2d.moveTo(-erxPx * 1.12, yLowerCorner);
            ctx2d.quadraticCurveTo(0, ctrlLowerY, erxPx * 1.12, yLowerCorner);
            ctx2d.lineTo(erxPx * 1.18, eryPx * 1.25);
            ctx2d.lineTo(-erxPx * 1.18, eryPx * 1.25);
            ctx2d.closePath?.();
            ctx2d.fill?.();
          }

          // Soft upper-lid drop shadow below crease
          ctx2d.strokeStyle = `rgba(24, 16, 18, ${(0.18 * cEye).toFixed(3)})`;
          ctx2d.lineWidth = Math.max(1.2, eryPx * 0.24);
          ctx2d.lineCap = 'round';
          ctx2d.beginPath();
          ctx2d.moveTo(-erxPx * 0.96, yUpperCorner + eryPx * 0.14);
          ctx2d.quadraticCurveTo(0, ctrlUpperY + eryPx * 0.14, erxPx * 0.96, yUpperCorner + eryPx * 0.14);
          ctx2d.stroke();

          // Crisp tapered lash / crease arc
          ctx2d.strokeStyle = rgbCss(sampledPalette.lashRgb, clamp(0.42 + cEye * 0.52, 0, 0.94));
          ctx2d.lineWidth = Math.max(1.5, Math.min(4.2, eryPx * 0.26));
          ctx2d.lineCap = 'round';
          ctx2d.beginPath();
          ctx2d.moveTo(-erxPx * 0.98, yUpperCorner);
          ctx2d.quadraticCurveTo(0, ctrlUpperY, erxPx * 0.98, yUpperCorner);
          ctx2d.stroke();

          ctx2d.restore();
        }
      }

      // 3. Feathered inner mouth cavity shading
      const vowelOpen = clamp(frame.mouthOpen * 0.78 + frame.visemes.aa * 0.42 + frame.visemes.oh * 0.34, 0, 1);
      const vowelWidth = clamp(
        frame.visemes.ih * 0.55 + frame.visemes.ee * 0.65 - frame.visemes.ou * 0.50,
        -0.55,
        0.70
      );
      if (vowelOpen > 0.08) {
        const mrxPx = Math.max(5, faceRadPx * 0.36);
        const mryPx = Math.max(3, faceRadPx * 0.22);
        const innerRX = mrxPx * (0.68 + 0.24 * vowelWidth);
        const innerRY = mryPx * (0.14 + 0.56 * vowelOpen);
        const cavAlpha = clamp((vowelOpen - 0.08) / 0.25, 0, 1) * 0.82;

        ctx2d.save();
        ctx2d.translate(mouthC.x, mouthC.y + mryPx * 0.12 * vowelOpen);
        ctx2d.rotate(eyeAngle);
        if (typeof ctx2d.createRadialGradient === 'function') {
          const cavGrad = ctx2d.createRadialGradient(0, 0, Math.max(1, innerRY * 0.2), 0, 0, Math.max(innerRX, innerRY));
          cavGrad.addColorStop(0, `rgba(82, 33, 38, ${cavAlpha.toFixed(3)})`);
          cavGrad.addColorStop(0.7, `rgba(82, 33, 38, ${(cavAlpha * 0.68).toFixed(3)})`);
          cavGrad.addColorStop(1, 'rgba(82, 33, 38, 0)');
          ctx2d.fillStyle = cavGrad;
        } else {
          ctx2d.fillStyle = `rgba(82, 33, 38, ${cavAlpha.toFixed(3)})`;
        }
        ctx2d.beginPath();
        traceEllipsePath(ctx2d, 0, 0, innerRX, innerRY);
        ctx2d.fill?.();
        ctx2d.restore();
      }

      // 4. Localized bilateral cheek blush
      if (frame.cheekBlush > 0.02) {
        const chRadX = Math.max(8, faceRadPx * 0.30);
        const chRadY = Math.max(5, faceRadPx * 0.20);
        const offsetCheek = (eyePt, signX) => {
          const lx = signX * 0.08 * faceRadPx;
          const ly = 0.48 * faceRadPx;
          return {
            x: eyePt.x + lx * ca - ly * sa,
            y: eyePt.y + lx * sa + ly * ca
          };
        };
        const cheeks = [offsetCheek(leftEyeC, -1), offsetCheek(rightEyeC, 1)];
        const blushAlpha = clamp(frame.cheekBlush * 0.34, 0, 0.38);

        for (const ch of cheeks) {
          ctx2d.save();
          ctx2d.translate(ch.x, ch.y);
          ctx2d.rotate(eyeAngle);
          ctx2d.scale(1, chRadY / chRadX);
          if (typeof ctx2d.createRadialGradient === 'function') {
            const cGrad = ctx2d.createRadialGradient(0, 0, 1, 0, 0, chRadX);
            cGrad.addColorStop(0, rgbCss(sampledPalette.cheekRgb, blushAlpha));
            cGrad.addColorStop(1, rgbCss(sampledPalette.cheekRgb, 0));
            ctx2d.fillStyle = cGrad;
          } else {
            ctx2d.fillStyle = rgbCss(sampledPalette.cheekRgb, blushAlpha * 0.65);
          }
          ctx2d.beginPath();
          ctx2d.arc(0, 0, chRadX, 0, Math.PI * 2);
          ctx2d.fill?.();
          ctx2d.restore();
        }
      }

      ctx2d.restore();
    }

    // 5. Subtle thinking aura + contemplative micro-dots (suppressed in reducedMotion)
    if (!reducedMotion && frame.thinkingAura > 0.02) {
      if (typeof ctx2d.createRadialGradient === 'function') {
        const tGrad = ctx2d.createRadialGradient(w * 0.78, h * 0.18, w * 0.03, w * 0.78, h * 0.18, Math.max(w, h) * 0.45);
        tGrad.addColorStop(0, `rgba(246, 240, 255, ${(frame.thinkingAura * 0.16).toFixed(3)})`);
        tGrad.addColorStop(1, 'rgba(246, 240, 255, 0)');
        ctx2d.fillStyle = tGrad;
        ctx2d.fillRect(0, 0, w, h);
      }
      ctx2d.save();
      const baseX = w * 0.76;
      const baseY = h * 0.16;
      const rBase = Math.max(2, Math.min(w, h) * 0.015);
      for (let i = 0; i < 3; i += 1) {
        const pulse = 0.45 + 0.55 * Math.sin(ambientTime * 3.2 - i * 0.9);
        const dotAlpha = clamp(frame.thinkingAura * pulse * 0.55, 0, 0.65);
        ctx2d.fillStyle = nightAmbience
          ? `rgba(242, 236, 250, ${dotAlpha.toFixed(3)})`
          : `rgba(110, 96, 128, ${dotAlpha.toFixed(3)})`;
        ctx2d.beginPath();
        ctx2d.arc(baseX + i * rBase * 3.2, baseY - i * rBase * 0.6, rBase * (0.85 + i * 0.12), 0, Math.PI * 2);
        ctx2d.fill?.();
      }
      ctx2d.restore();
    }

    if (smoothWarmBlush > 0.01 && typeof ctx2d.createRadialGradient === 'function') {
      const grad = ctx2d.createRadialGradient(w * 0.5, h * 0.46, w * 0.18, w * 0.5, h * 0.48, Math.max(w, h) * 0.68);
      grad.addColorStop(0, 'rgba(248, 205, 168, 0)');
      grad.addColorStop(1, `rgba(242, 178, 168, ${(smoothWarmBlush * 0.22).toFixed(3)})`);
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, w, h);
    }

    if (frame.voiceEnergy > 0.015) {
      const pulse = (ambientTime * 0.52) % 1;
      const radius = Math.min(w, h) * (0.24 + pulse * 0.2);
      const ringAlpha = Math.sin(pulse * Math.PI) * frame.voiceEnergy * 0.24;
      const cx = rigG ? clamp(rigG.mouthG.x, 0.15, 0.85) * w : w * 0.5;
      const cy = rigG ? clamp(rigG.mouthG.y, 0.15, 0.85) * h : h * 0.47;
      ctx2d.save();
      ctx2d.strokeStyle = `rgba(255, 232, 194, ${ringAlpha.toFixed(3)})`;
      ctx2d.lineWidth = Math.max(2, Math.min(w, h) * 0.018);
      ctx2d.beginPath();
      ctx2d.arc(cx, cy, radius, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.restore();
    }

    if (smoothNight > 0.01 && typeof ctx2d.createRadialGradient === 'function') {
      const lamp = ctx2d.createRadialGradient(w * 0.8, h * 0.18, w * 0.04, w * 0.8, h * 0.18, Math.max(w, h) * 0.72);
      lamp.addColorStop(0, `rgba(255, 208, 142, ${(smoothNight * 0.16).toFixed(3)})`);
      lamp.addColorStop(1, 'rgba(255, 208, 142, 0)');
      ctx2d.fillStyle = lamp;
      ctx2d.fillRect(0, 0, w, h);

      const dusk = ctx2d.createRadialGradient(w * 0.5, h * 0.44, w * 0.22, w * 0.5, h * 0.46, Math.max(w, h) * 0.68);
      dusk.addColorStop(0, 'rgba(32, 22, 16, 0)');
      dusk.addColorStop(1, `rgba(32, 22, 16, ${(smoothNight * 0.46).toFixed(3)})`);
      ctx2d.fillStyle = dusk;
      ctx2d.fillRect(0, 0, w, h);
    }
  }

  async function syncVideoPoolState(force = false, poseInput = null) {
    if (disposed || !videoPool) return false;
    const pose = poseInput || fsm.getSnapshot();
    const fsmStateStr = formatFsmState(pose);
    if (!force && fsmStateStr === lastVideoFsmState) {
      return videoActive;
    }
    const syncSeq = ++videoStateSyncSeq;
    lastVideoFsmState = fsmStateStr;
    try {
      const isActive = await videoPool.setState(fsmStateStr);
      if (disposed || !videoPool || syncSeq !== videoStateSyncSeq) {
        return false;
      }
      videoActive = Boolean(isActive);
      videoPoolSnapshot = videoPool.getState();
      updateDomDatasets(pose);
      publishTelemetry(pose, null, { notify: true });
      return videoActive;
    } catch {
      if (!disposed && syncSeq === videoStateSyncSeq) {
        videoActive = false;
        videoPoolSnapshot = videoPool ? videoPool.getState() : { activeSlot: null, boundSlots: [] };
        updateDomDatasets(pose);
      }
      return false;
    }
  }

  function renderSingleFrame(dt = 0.016) {
    if (!mounted || disposed) return null;
    const frame = stepSimulation(dt);
    if (!contextLost) {
      if (rendererType === 'webgl2') {
        renderWebGL2Frame(frame);
      } else if (rendererType === 'canvas2d') {
        renderCanvas2DFrame(frame);
      }
    }
    frameCount += 1;
    updateDomDatasets(frame.pose);
    if (videoPool) {
      syncVideoPoolState(false, frame.pose).catch(() => {});
    }
    return publishTelemetry(frame.pose, frame.mouthOpen, { notify: true });
  }

  function tick(nowMs) {
    if (!mounted || disposed || renderPaused || contextLost) {
      rafId = null;
      return;
    }

    if (softwareRenderer && !reducedMotion && lastFrameMs > 0 && nowMs - lastFrameMs < 36) {
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(tick);
      } else {
        rafId = null;
      }
      return;
    }

    const dt = lastFrameMs > 0 ? (nowMs - lastFrameMs) / 1000 : 0.016;
    lastFrameMs = nowMs;

    renderSingleFrame(dt);

    const needsReducedContinue =
      reducedMotion &&
      (photoFade < 0.999 ||
        Math.abs(targetMouth - smoothMouth) > 0.004 ||
        Math.abs((nightAmbience ? 1 : 0) - smoothNight) > 0.005);

    if ((!reducedMotion || needsReducedContinue) && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  }

  function requestRenderOrStartLoop() {
    if (!mounted || disposed || renderPaused || contextLost || rendererType === 'headless') return;
    if (typeof requestAnimationFrame !== 'function') {
      renderSingleFrame(0.016);
      return;
    }
    if (rafId === null) {
      lastFrameMs = getNowMs();
      rafId = requestAnimationFrame(tick);
    }
  }

  function updateDomDatasets(poseInput = null) {
    if (!stageWrapEl) return;
    const pose = poseInput || fsm.getSnapshot();
    stageWrapEl.dataset.pose = currentPose;
    stageWrapEl.dataset.expression = currentExpression;
    stageWrapEl.dataset.renderer = rendererType;
    stageWrapEl.dataset.fsmState = formatFsmState(pose);
    stageWrapEl.dataset.blinkActive = pose.blinkL > 0.05 || pose.blinkR > 0.05 ? 'true' : 'false';
    stageWrapEl.dataset.ambientMicro = pose.subAction || 'none';
    stageWrapEl.dataset.videoActive = videoActive ? 'true' : 'false';
    stageWrapEl.classList.toggle('is-watching', isWatching);
    stageWrapEl.classList.toggle('is-night', nightAmbience);
    stageWrapEl.classList.toggle('is-transparent', transparentBackground);
    stageWrapEl.classList.toggle('is-reduced-motion', reducedMotion);
  }

  function setRenderPaused(paused) {
    if (renderPaused === paused) return;
    renderPaused = paused;
    if (paused) {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    } else {
      requestRenderOrStartLoop();
    }
  }

  function showStaticFallback() {
    if (!stageWrapEl) return;
    if (!fallbackPhoto) {
      fallbackPhoto = document.createElement('img');
      fallbackPhoto.alt = '角色静态头像';
      fallbackPhoto.className = 'absolute inset-0 h-full w-full object-cover';
      stageWrapEl.appendChild(fallbackPhoto);
    }
    const url = activeImageUrl || resolveCurrentPhotoUrls()[0];
    if (url && fallbackPhoto.getAttribute('src') !== url) fallbackPhoto.src = url;
  }

  function setReducedMotion(flag) {
    const next = Boolean(flag);
    reducedMotion = next;
    fsm.setReducedMotion(reducedMotion);
    if (videoPool) {
      try {
        videoPool.setReducedMotion(reducedMotion);
      } catch {}
      if (reducedMotion) {
        videoActive = false;
        videoPoolSnapshot = videoPool.getState();
      } else {
        syncVideoPoolState(true).catch(() => {});
      }
    }
    if (reducedMotion && rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
      rafId = null;
    }
    updateDomDatasets();
    if (mounted && !disposed) {
      if (rendererType === 'headless') {
        publishTelemetry(null, 0, { notify: true });
      } else {
        renderSingleFrame(0.001);
        requestRenderOrStartLoop();
      }
    }
  }

  function mount(container) {
    disposed = false;
    contextLost = false;
    containerEl = container || null;
    mounted = true;

    if (!containerEl || typeof document === 'undefined') {
      rendererType = 'headless';
      const urls = resolveCurrentPhotoUrls();
      if (urls.length > 0 && !activeImageUrl) {
        activeImageUrl = urls[0];
        activeImageReady = true;
      }
      frameCount = Math.max(1, frameCount);
      publishTelemetry(null, null, { notify: false });
      return {
        ok: true,
        headless: true,
        renderer: 'headless',
        statusMessage: '单图动态化身就绪（无头模式）'
      };
    }

    containerEl.innerHTML = '';
    stageWrapEl = document.createElement('div');
    stageWrapEl.className = 'livephoto-stage';
    stageWrapEl.dataset.role = 'livephoto-stage';
    stageWrapEl.style.cssText =
      'position:relative;width:100%;height:100%;overflow:hidden;border-radius:inherit;display:flex;align-items:center;justify-content:center;';

    canvasEl = document.createElement('canvas');
    canvasEl.className = 'livephoto-canvas';
    canvasEl.dataset.role = 'livephoto-canvas';
    canvasEl.setAttribute('role', 'img');
    canvasEl.setAttribute('aria-label', '单图动态化身舞台');
    canvasEl.style.cssText = 'display:block;width:100%;height:100%;cursor:pointer;';

    stageWrapEl.appendChild(canvasEl);
    containerEl.appendChild(stageWrapEl);

    // Initialize WebGL2 first, fall back seamlessly to Canvas2D
    const glReady = initWebGL2(canvasEl);
    if (!glReady) {
      const c2dReady = initCanvas2D(canvasEl);
      if (!c2dReady) {
        rendererType = 'headless';
        showStaticFallback();
      }
    }

    try {
      onRendererChange(rendererType);
    } catch {}

    syncCanvasSize();
    reducedMotion = detectReducedMotion();
    fsm.setReducedMotion(reducedMotion);
    updateDomDatasets();

    // Context loss resilience
    contextLostHandler = (event) => {
      event?.preventDefault?.();
      contextLost = true;
      showStaticFallback();
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
    };
    contextRestoredHandler = () => {
      if (disposed || !mounted || !canvasEl) return;
      releaseGlResources();
      gl = null;
      if (initWebGL2(canvasEl)) {
        contextLost = false;
        fallbackPhoto?.remove();
        fallbackPhoto = null;
        syncCanvasSize();
        if (activeImage && activeImageReady) {
          uploadImageToWebGL(activeImage);
        }
        requestRenderOrStartLoop();
      }
    };
    canvasClickHandler = () => {
      if (suppressBuiltInTapClick) return;
      const now = getNowMs();
      if (now - lastReactionWallMs < CLICK_REACTION_DEDUPE_MS) return;
      triggerTapReaction();
      try {
        onClickPortrait(currentPose, activeImageUrl);
      } catch {}
    };

    canvasEl.addEventListener?.('webglcontextlost', contextLostHandler, false);
    canvasEl.addEventListener?.('webglcontextrestored', contextRestoredHandler, false);
    canvasEl.addEventListener?.('click', canvasClickHandler, false);

    // Observe container resize
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        resize();
      });
      resizeObserver.observe(containerEl);
    } else if (typeof window !== 'undefined') {
      windowResizeHandler = () => resize();
      window.addEventListener?.('resize', windowResizeHandler);
    }

    // Track prefers-reduced-motion dynamically
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
        reducedMotionHandler = (ev) => {
          setReducedMotion(Boolean(ev?.matches));
        };
        if (typeof reducedMotionMql.addEventListener === 'function') {
          reducedMotionMql.addEventListener('change', reducedMotionHandler);
        } else if (typeof reducedMotionMql.addListener === 'function') {
          reducedMotionMql.addListener(reducedMotionHandler);
        }
      } catch {
        reducedMotionMql = null;
        reducedMotionHandler = null;
      }
    }

    // Load current photo source (or default portrait)
    const initialUrls = resolveCurrentPhotoUrls();
    if (activeImage && activeImageReady && initialUrls.includes(activeImageUrl)) {
      samplePortraitPalette();
      if (rendererType === 'webgl2') {
        uploadImageToWebGL(activeImage);
      }
    } else if (initialUrls.length > 0) {
      loadPhotoCandidateList(initialUrls);
    }

    // Deferred hydration of queued P1 video loops
    if (pendingVideoClips && hasAnyVideoClip(pendingVideoClips)) {
      setVideoLoops(pendingVideoClips).catch(() => {});
    }

    // Draw initial settled frame immediately so window.__avatarState & datasets are populated at mount
    renderSingleFrame(0.001);
    requestRenderOrStartLoop();

    return {
      ok: true,
      renderer: rendererType,
      statusMessage:
        rendererType === 'webgl2'
          ? '单图动态化身（WebGL2 弹性微动）'
          : '单图动态化身（Canvas2D 兼容微动）'
    };
  }

  function setPhotoSource(srcUrlOrDataUrl) {
    // Handle File / Blob seamlessly via managed object URL
    const isBlobLikeVal =
      srcUrlOrDataUrl &&
      typeof srcUrlOrDataUrl === 'object' &&
      typeof Blob !== 'undefined' &&
      srcUrlOrDataUrl instanceof Blob;

    if (isBlobLikeVal) {
      revokeOwnedBlobUrl();
      customPhotoSource = null;
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        ownedBlobUrl = URL.createObjectURL(srcUrlOrDataUrl);
        return loadPhotoCandidateList([ownedBlobUrl]);
      }
      return Promise.resolve({ ok: false, reason: 'object_url_unavailable' });
    }

    const normalized = typeof srcUrlOrDataUrl === 'string' && srcUrlOrDataUrl.trim() ? srcUrlOrDataUrl.trim() : null;

    if (normalized === null) {
      revokeOwnedBlobUrl();
      customPhotoSource = null;
      return loadPhotoCandidateList(resolveCurrentPhotoUrls());
    }

    if (normalized === customPhotoSource && activeImageReady && activeImageUrl === normalized) {
      return Promise.resolve({ ok: true, url: normalized, cached: true });
    }

    revokeOwnedBlobUrl();
    customPhotoSource = normalized;
    return loadPhotoCandidateList([normalized]);
  }

  function setPose(poseId) {
    const nextPose = normalizePose(poseId);
    const changed = nextPose !== currentPose;
    currentPose = nextPose;
    updateDomDatasets();

    // If no custom single photo is set, gracefully reflect default pose portrait when pose changes
    if (changed && !customPhotoSource && !ownedBlobUrl && !defaultPhotoUrl) {
      const poseUrls = resolveDefaultPoseUrls(nextPose);
      if (poseUrls.length > 0 && !poseUrls.includes(activeImageUrl)) {
        loadPhotoCandidateList(poseUrls);
      }
    }

    requestRenderOrStartLoop();
  }

  function setExpression(exprId) {
    currentExpression = normalizeExpression(exprId);
    fsm.setEmotion(currentExpression);
    updateDomDatasets();
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setEmotion(emotionId) {
    fsm.setEmotion(emotionId);
    if (typeof emotionId === 'string') {
      const trimmed = emotionId.trim().toLowerCase();
      if (['neutral', 'proud', 'blush', 'gentle', 'listen'].includes(trimmed)) {
        currentExpression = trimmed;
      }
    }
    updateDomDatasets();
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setMouthOpen(level) {
    if (level && typeof level === 'object') {
      setVisemes(level);
      return;
    }
    const clamped = clamp(level, 0, 1);
    targetMouth = clamped;
    targetVisemes = { open: clamped, aa: clamped, ih: 0, ou: 0, ee: 0, oh: 0 };
    if (clamped > 0.03) {
      visemeSpeakingHoldSec = 0.35;
      fsm.setSpeaking(true, clamped);
    } else if (!explicitSpeaking && clamped <= 0.01 && visemeSpeakingHoldSec <= 0) {
      fsm.setSpeaking(false, 0);
    }
    requestRenderOrStartLoop();
  }

  function setVisemes(visemes = {}) {
    const openVal = clamp(visemes?.open ?? visemes?.energy ?? 0, 0, 1);
    const next = {
      open: openVal,
      aa: clamp(visemes?.aa ?? 0, 0, 1),
      ih: clamp(visemes?.ih ?? 0, 0, 1),
      ou: clamp(visemes?.ou ?? 0, 0, 1),
      ee: clamp(visemes?.ee ?? 0, 0, 1),
      oh: clamp(visemes?.oh ?? 0, 0, 1)
    };
    targetVisemes = next;
    targetMouth = next.open;
    if (next.open > 0.03) {
      visemeSpeakingHoldSec = 0.35;
      fsm.setSpeaking(true, next.open);
    } else if (!explicitSpeaking && next.open <= 0.01 && visemeSpeakingHoldSec <= 0) {
      fsm.setSpeaking(false, 0);
    }
    requestRenderOrStartLoop();
  }

  function setGaze(coords = {}) {
    targetGaze = {
      x: clamp(coords?.x ?? 0, -1, 1),
      y: clamp(coords?.y ?? 0, -1, 1)
    };
    // Omit nowMs so pointer decay stays in FSM's internal clockMs domain
    fsm.setPointerGaze(targetGaze.x, targetGaze.y);
    requestRenderOrStartLoop();
  }

  function playMotion(actionId) {
    if (typeof actionId !== 'string' || !actionId) return;
    setPose(mapActionToPose(actionId));

    const durationByAction = {
      hand_towel: 1.05,
      lower_voice: 1.15,
      listen: 1.25
    };
    activeMotion = {
      id: actionId,
      elapsed: 0,
      duration: durationByAction[actionId] || 0.9
    };

    if (stageWrapEl) {
      stageWrapEl.dataset.motion = actionId;
    }
    requestRenderOrStartLoop();
  }

  function setWatching(flag) {
    isWatching = Boolean(flag);
    updateDomDatasets();
    requestRenderOrStartLoop();
  }

  function setNightAmbience(flag) {
    nightAmbience = Boolean(flag);
    fsm.setNightMode(nightAmbience);
    updateDomDatasets();
    requestRenderOrStartLoop();
  }

  function setTransparentBackground(flag) {
    transparentBackground = Boolean(flag);
    updateDomDatasets();
    requestRenderOrStartLoop();
  }

  function setFaceRig(rig, meta = null) {
    faceRig = normalizeFaceRig(rig || DEFAULT_FACE_RIG);
    applyFaceRigMetaInternal(meta, rig);
    if (activeImage && activeImageReady) {
      samplePortraitPalette();
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setFaceRigMeta(meta) {
    if (!meta || typeof meta !== 'object') {
      faceRigMeta.eyeAspect = 0.64;
      faceRigMeta.eyeOpennessHint = 'unknown';
      faceRigMeta.confidence = 1;
      faceRigMeta.source = 'default';
      fsm.setEyeOpennessHint('unknown');
    } else {
      applyFaceRigMetaInternal(meta, null);
    }
    updateDomDatasets();
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setEyeOpennessHint(hint) {
    applyFaceRigMetaInternal({ eyeOpennessHint: hint }, null);
    updateDomDatasets();
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setListening(flag, caretProgress) {
    isListening = Boolean(flag);
    fsm.setListening(isListening, caretProgress);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setUserTyping(active, caretProgress) {
    setListening(active, caretProgress);
  }

  function setThinking(active) {
    const next = Boolean(active);
    if (next) {
      explicitSpeaking = false;
      visemeSpeakingHoldSec = 0;
      fsm.setSpeaking(false, 0);
    }
    fsm.setThinking(next);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setSpeaking(active, energy) {
    const next = Boolean(active);
    explicitSpeaking = next;
    if (!next) {
      visemeSpeakingHoldSec = 0;
    }
    fsm.setSpeaking(next, energy);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setActivity(activityId) {
    const id = typeof activityId === 'string' ? activityId.trim().toLowerCase() : 'idle';
    explicitSpeaking = id === 'replying' || id === 'speaking';
    if (!explicitSpeaking) {
      visemeSpeakingHoldSec = 0;
    }
    if (id === 'listening' || id === 'recording') {
      isListening = true;
    } else if (id === 'idle' || id === 'preparing' || id === 'recognizing' || id === 'responding' || id === 'replying' || id === 'speaking' || id === 'dreaming') {
      isListening = false;
    }
    fsm.setActivity(id);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setBehaviorState(nextState, opts = {}) {
    const key = typeof nextState === 'string' ? nextState.trim().toLowerCase() : 'idle';
    if (key === 'thinking' || key === 'preparing' || key === 'recognizing' || key === 'responding') {
      setThinking(true);
      return;
    }
    if (key === 'speaking' || key === 'replying') {
      setSpeaking(true, opts?.energy);
      return;
    }
    if (key === 'listening' || key === 'recording') {
      setListening(true, opts?.caretProgress);
      return;
    }
    if (key === 'sleepy' || key === 'dreaming') {
      setActivity('dreaming');
      return;
    }
    if (key.startsWith('reacting:')) {
      const kind = key.slice('reacting:'.length);
      triggerReaction(kind, opts);
      return;
    }
    setActivity('idle');
  }

  function triggerReaction(kind, opts = {}) {
    lastReactionWallMs = getNowMs();
    fsm.triggerReaction(kind, opts);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function triggerTapReaction(opts = {}) {
    fsm.triggerReaction('tap', opts);
    updateDomDatasets();
    if (videoPool) {
      syncVideoPoolState(false).catch(() => {});
    }
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function triggerBlink(opts = {}) {
    fsm.triggerBlink(opts);
    updateDomDatasets();
    publishTelemetry(null, null, { notify: false });
    requestRenderOrStartLoop();
  }

  function setExternalTapGestures(flag) {
    suppressBuiltInTapClick = Boolean(flag);
  }

  async function setVideoLoops(slotMap) {
    const normalized = normalizeVideoSlotMap(slotMap);
    const hasClips = hasAnyVideoClip(normalized);

    if (!hasClips) {
      videoLoadSeq += 1;
      videoStateSyncSeq += 1;
      pendingVideoClips = null;
      lastVideoFsmState = null;
      if (videoPool) {
        try {
          videoPool.setClips({});
          await videoPool.setState('idle');
        } catch {}
        videoActive = false;
        videoPoolSnapshot = videoPool.getState();
      } else {
        videoActive = false;
        videoPoolSnapshot = { activeSlot: null, boundSlots: [] };
      }
      updateDomDatasets();
      publishTelemetry(null, null, { notify: true });
      return { ok: true, boundSlots: [], activeSlot: null };
    }

    pendingVideoClips = normalized;
    const boundSlots = getBoundSlotsFromMap(normalized);
    const mySeq = ++videoLoadSeq;

    if (!mounted || !stageWrapEl) {
      videoPoolSnapshot = { activeSlot: null, boundSlots };
      publishTelemetry(null, null, { notify: false });
      return { ok: true, deferred: true, boundSlots: [...boundSlots], activeSlot: null };
    }

    if (!videoPool) {
      let mod;
      try {
        mod = await import('./videoLoopPool.js');
      } catch {
        return { ok: false, reason: 'video_pool_import_failed', boundSlots: [], activeSlot: null };
      }
      if (disposed || !mounted || !stageWrapEl || mySeq !== videoLoadSeq) {
        return { ok: false, reason: 'superseded', boundSlots: [], activeSlot: null };
      }
      if (!videoPool) {
        videoPool = mod.createVideoLoopPool(stageWrapEl, { reducedMotion });
      }
    }

    videoPool.setClips(pendingVideoClips);
    videoPoolSnapshot = videoPool.getState();
    await syncVideoPoolState(true);
    return {
      ok: true,
      activeSlot: videoPoolSnapshot.activeSlot,
      boundSlots: [...videoPoolSnapshot.boundSlots]
    };
  }

  function subscribeTelemetry(listener) {
    if (typeof listener !== 'function' || disposed) {
      return () => {};
    }
    telemetryListeners.add(listener);
    return () => {
      telemetryListeners.delete(listener);
    };
  }

  function getTelemetry() {
    if (lastTelemetry) {
      return {
        ...lastTelemetry,
        eyeGaze: { ...lastTelemetry.eyeGaze },
        cheekSquish: { ...lastTelemetry.cheekSquish },
        faceRig: lastTelemetry.faceRig
          ? {
              ...lastTelemetry.faceRig,
              leftEye: { ...lastTelemetry.faceRig.leftEye },
              rightEye: { ...lastTelemetry.faceRig.rightEye },
              mouth: { ...lastTelemetry.faceRig.mouth },
              neck: { ...lastTelemetry.faceRig.neck }
            }
          : null,
        videoPool: {
          activeSlot: lastTelemetry.videoPool?.activeSlot || null,
          boundSlots: [...(lastTelemetry.videoPool?.boundSlots || [])]
        }
      };
    }
    return buildTelemetrySnapshot();
  }

  function stepFrameForTest(dtSec = SUBSTEP_MAX_SEC) {
    if (disposed) {
      return getTelemetry();
    }
    let clampedDt = SUBSTEP_MAX_SEC;
    if (dtSec !== undefined) {
      const parsed = parseStrictFinite(dtSec);
      clampedDt = Number.isFinite(parsed) ? clamp(parsed, 0, 60) : 0;
    }

    const substeps = clampedDt > 0 ? Math.max(1, Math.ceil(clampedDt / SUBSTEP_MAX_SEC)) : 1;
    const h = clampedDt / substeps;
    let frame = null;
    for (let i = 0; i < substeps; i += 1) {
      frame = stepSimulation(h, { bypassRealTimeCap: true });
    }

    if (mounted && !disposed && !contextLost && frame) {
      if (rendererType === 'webgl2') {
        renderWebGL2Frame(frame);
      } else if (rendererType === 'canvas2d') {
        renderCanvas2DFrame(frame);
      }
    }

    frameCount += 1;
    updateDomDatasets(frame?.pose);
    if (videoPool) {
      syncVideoPoolState(false, frame?.pose).catch(() => {});
    }
    return publishTelemetry(frame?.pose, frame?.mouthOpen ?? null, { notify: true });
  }

  function captureSnapshot({ width = 720, height = 720, mimeType = 'image/png', quality = 0.92 } = {}) {
    if (!mounted || disposed || !canvasEl || typeof document === 'undefined') {
      return { ok: false, reason: 'not_mounted', dataUrl: '' };
    }
    const outW = Math.max(64, Math.min(2048, Math.round(Number(width) || 720)));
    const outH = Math.max(64, Math.min(2048, Math.round(Number(height) || 720)));
    const prevFade = photoFade;
    const forcedFullFade = Boolean(activeImageReady && photoFade < 1);
    if (forcedFullFade) {
      photoFade = 1;
    }
    try {
      // Synchronous draw right before readback (works with preserveDrawingBuffer: false AND Canvas2D)
      renderSingleFrame(0.001);
      if (rendererType === 'webgl2' && gl && !gl.isContextLost?.()) {
        try {
          gl.finish();
        } catch {}
      }
    } finally {
      if (forcedFullFade) {
        photoFade = prevFade;
      }
    }
    try {
      const off = document.createElement('canvas');
      off.width = outW;
      off.height = outH;
      const octx = off.getContext('2d');
      if (!octx) return { ok: false, reason: 'canvas_2d_unavailable', dataUrl: '' };
      if (!transparentBackground) {
        octx.fillStyle = nightAmbience ? '#17191E' : '#ECE9E2';
        octx.fillRect(0, 0, outW, outH);
      }
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';
      const srcW = Math.max(1, canvasEl.width);
      const srcH = Math.max(1, canvasEl.height);
      const cover = computePortraitCoverTransform(outW, outH, srcW, srcH);
      const sx = (srcW - srcW * cover.scaleX) * 0.5 + srcW * cover.offsetX;
      const sy = Math.max(
        0,
        Math.min(srcH - srcH * cover.scaleY, (srcH - srcH * cover.scaleY) * 0.5 + srcH * cover.offsetY)
      );
      octx.drawImage(canvasEl, sx, sy, srcW * cover.scaleX, srcH * cover.scaleY, 0, 0, outW, outH);
      const dataUrl = off.toDataURL(mimeType, quality);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return { ok: true, dataUrl, width: outW, height: outH, mimeType, renderer: rendererType };
      }
    } catch {
      if (activeImage && activeImageReady) {
        try {
          const off = document.createElement('canvas');
          off.width = outW;
          off.height = outH;
          const octx = off.getContext('2d');
          const iw = activeImage.naturalWidth || activeImage.width || outW;
          const ih = activeImage.naturalHeight || activeImage.height || outH;
          const cover = computePortraitCoverTransform(outW, outH, iw, ih);
          const sx = (iw - iw * cover.scaleX) * 0.5 + iw * cover.offsetX;
          const sy = Math.max(
            0,
            Math.min(ih - ih * cover.scaleY, (ih - ih * cover.scaleY) * 0.5 + ih * cover.offsetY)
          );
          octx.drawImage(activeImage, sx, sy, iw * cover.scaleX, ih * cover.scaleY, 0, 0, outW, outH);
          const dataUrl = off.toDataURL(mimeType, quality);
          if (dataUrl.startsWith('data:image/')) {
            return { ok: true, dataUrl, width: outW, height: outH, mimeType, renderer: 'image_fallback' };
          }
        } catch {}
      }
    }
    return { ok: false, reason: 'capture_failed', dataUrl: '' };
  }

  function resize() {
    if (!mounted || disposed) return;
    syncCanvasSize();
    renderSingleFrame(0.001);
  }

  function getRendererType() {
    return rendererType;
  }

  function getState() {
    const pose = fsm.getSnapshot();
    return {
      type: 'livephoto',
      renderer: rendererType,
      mounted,
      disposed,
      photoSource: customPhotoSource || ownedBlobUrl || activeImageUrl,
      faceRig: { ...faceRig },
      pose: currentPose,
      expression: currentExpression,
      mouthOpen: targetMouth,
      visemes: { ...targetVisemes },
      gaze: { ...targetGaze },
      isWatching,
      isListening,
      nightAmbience,
      transparentBackground,
      reducedMotion,
      fsmState: formatFsmState(pose),
      ambientMicro: pose.subAction || null,
      emotion: pose.emotion || currentExpression,
      videoPool: {
        activeSlot: videoPoolSnapshot.activeSlot || null,
        boundSlots: [...(videoPoolSnapshot.boundSlots || [])]
      }
    };
  }

  function dispose() {
    disposed = true;
    mounted = false;
    loadSeq += 1;
    videoLoadSeq += 1;
    videoStateSyncSeq += 1;

    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;

    if (videoPool) {
      try {
        videoPool.dispose();
      } catch {}
      videoPool = null;
    }
    pendingVideoClips = null;
    lastVideoFsmState = null;
    videoActive = false;
    videoPoolSnapshot = { activeSlot: null, boundSlots: [] };

    if (resizeObserver) {
      try {
        resizeObserver.disconnect();
      } catch {}
      resizeObserver = null;
    }

    if (windowResizeHandler && typeof window !== 'undefined') {
      try {
        window.removeEventListener?.('resize', windowResizeHandler);
      } catch {}
      windowResizeHandler = null;
    }

    if (reducedMotionMql && reducedMotionHandler) {
      try {
        if (typeof reducedMotionMql.removeEventListener === 'function') {
          reducedMotionMql.removeEventListener('change', reducedMotionHandler);
        } else if (typeof reducedMotionMql.removeListener === 'function') {
          reducedMotionMql.removeListener(reducedMotionHandler);
        }
      } catch {}
    }
    reducedMotionMql = null;
    reducedMotionHandler = null;

    if (canvasEl) {
      try {
        if (contextLostHandler) canvasEl.removeEventListener?.('webglcontextlost', contextLostHandler, false);
        if (contextRestoredHandler) {
          canvasEl.removeEventListener?.('webglcontextrestored', contextRestoredHandler, false);
        }
        if (canvasClickHandler) canvasEl.removeEventListener?.('click', canvasClickHandler, false);
      } catch {}
    }
    contextLostHandler = null;
    contextRestoredHandler = null;
    canvasClickHandler = null;

    releaseGlResources();
    gl = null;
    ctx2d = null;

    if (canvasEl) {
      try {
        canvasEl.width = 0;
        canvasEl.height = 0;
      } catch {}
    }

    if (containerEl) {
      try {
        containerEl.innerHTML = '';
      } catch {}
    }

    revokeOwnedBlobUrl();

    if (typeof window !== 'undefined' && ownLastWindowState && window.__avatarState === ownLastWindowState) {
      try {
        delete window.__avatarState;
      } catch {}
    }
    ownLastWindowState = null;
    telemetryListeners.clear();

    containerEl = null;
    stageWrapEl = null;
    fallbackPhoto = null;
    canvasEl = null;
    activeImage = null;
    activeImageReady = false;
    activeMotion = null;
    explicitSpeaking = false;
    visemeSpeakingHoldSec = 0;
    targetMouth = 0;
    smoothMouth = 0;
    targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    lastFrameMs = 0;
  }

  return {
    type: 'livephoto',
    mount,
    setPhotoSource,
    setFaceRig,
    setFaceRigMeta,
    setEyeOpennessHint,
    setPose,
    setExpression,
    setEmotion,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setListening,
    setUserTyping,
    setThinking,
    setSpeaking,
    setActivity,
    setBehaviorState,
    setNightAmbience,
    setTransparentBackground,
    setReducedMotion,
    setExternalTapGestures,
    setRenderPaused,
    triggerTapReaction,
    triggerReaction,
    triggerBlink,
    setVideoLoops,
    subscribeTelemetry,
    getTelemetry,
    stepFrameForTest,
    captureSnapshot,
    resize,
    getRendererType,
    getState,
    dispose
  };
}
