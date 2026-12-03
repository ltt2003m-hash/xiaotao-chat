// Tier A AvatarDriver: Muse-grade Photo-to-Live WebGL2 Elastic Mesh Engine.
// Brings any single character portrait / illustration / photo to life locally with zero GPU backend:
// - Subdivided 24x24 WebGL2 elastic vertex mesh (with seamless Canvas2D elastic-strip fallback).
// - Non-uniform chest/shoulder/head organic breathing (lower body anchored, head phase-lagged).
// - 2.5D gaze parallax & damped micro-head-tilt around the facial center.
// - Real-time audio speaking vitality (subtle lower-face micro-motion + warm acoustic halo).
// - Tasteful pose/expression/night-ambience atmospheric grading (zero garish neon).
// - Transient playMotion pulses (hand_towel / lower_voice / listen).
// - Respects prefers-reduced-motion: reduce; zero memory leaks; 100% Node 22 headless-safe.

import { STAGE_POSES } from '../config/scenes.js';
import { clamp, mapActionToPose, normalizeExpression, normalizePose } from './avatarDriver.js';

export const LIVE_PHOTO_GRID_SEGMENTS = 24;

const MESH_OVERSCAN = 1.06;

const VERTEX_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 aGridUv;

uniform vec2 uImageScale;
uniform vec2 uImageOffset;
uniform float uOverscan;
uniform float uBreathChest;
uniform float uBreathHead;
uniform vec2 uSway;
uniform vec2 uGaze;
uniform float uHeadTilt;
uniform float uLeanZoom;
uniform float uHeadNod;
uniform float uMouthOpen;
uniform vec4 uVisemes; // aa, ih, ou, ee
uniform float uVisemeOh;
uniform vec3 uMotionPulse; // x: forward lean, y: vertical nod, z: roll tilt

out vec2 vTexUv;
out vec2 vScreenUv;

void main() {
  float u = aGridUv.x;
  float v = aGridUv.y; // 0.0 = top (head), 1.0 = bottom (base)

  // Aspect-preserving portrait-framed texture coordinates (strictly within [0, 1])
  vec2 texUv = (aGridUv - 0.5) * uImageScale + 0.5 + uImageOffset;
  vTexUv = clamp(texUv, vec2(0.002), vec2(0.998));

  // Base clip-space coordinate with slight overscan bleed so edges never detach
  vec2 pos = vec2((u * 2.0 - 1.0) * uOverscan, (1.0 - v * 2.0) * uOverscan);

  // Smooth anatomical weights (C1 continuous, zero creases)
  float lowerAnchor = 1.0 - smoothstep(0.74, 1.0, v);
  float upperBody = 1.0 - smoothstep(0.46, 0.98, v);
  float headMask = 1.0 - smoothstep(0.16, 0.60, v);
  float chestMask = exp(-pow((v - 0.55) / 0.23, 2.0)) * lowerAnchor;

  // Pseudo-depth mask centered on face & upper torso for 2.5D gaze parallax
  vec2 dFace = vec2((u - 0.5) * 1.35, (v - 0.34) * 1.08);
  float faceDepth = exp(-dot(dFace, dFace) * 2.15) * lowerAnchor;

  // 1. Non-uniform organic chest & shoulder breathing + phase-lagged head float
  pos.x += (u - 0.5) * uBreathChest * chestMask * 0.022;
  pos.y += (uBreathChest * chestMask * 0.015 + uBreathHead * headMask * 0.012);

  // Gentle slow ambient micro-sway on upper body
  pos.x += uSway.x * upperBody * 0.014;
  pos.y += uSway.y * headMask * 0.009;

  // 2. 2.5D Gaze parallax + subtle perspective foreshortening + neck-pivot head roll
  pos.x += uGaze.x * (faceDepth * 0.030 + upperBody * 0.010);
  pos.y -= uGaze.y * (faceDepth * 0.022 + headMask * 0.009);
  pos.x *= 1.0 + (u - 0.5) * uGaze.x * upperBody * 0.028;

  // Rotate head gently around neck pivot (clip space x=0, y=-0.04 => v=0.52)
  float totalTilt = (uGaze.x * 0.028 + uHeadTilt + uMotionPulse.z) * headMask;
  if (abs(totalTilt) > 0.0001) {
    vec2 neckPivot = vec2(0.0, -0.04);
    vec2 rel = pos - neckPivot;
    float c = cos(totalTilt);
    float s = sin(totalTilt);
    pos = neckPivot + vec2(rel.x * c - rel.y * s, rel.x * s + rel.y * c);
  }

  // 3. Pose / expression / transient forward lean & gentle nod
  float leanScale = 1.0 + (uLeanZoom + uMotionPulse.x) * (0.35 + 0.65 * upperBody);
  vec2 leanOrigin = vec2(0.0, -0.35);
  pos = leanOrigin + (pos - leanOrigin) * leanScale;
  pos.y += (uHeadNod + uMotionPulse.y) * (headMask * 0.024 + chestMask * 0.008);

  // 4. Real-time audio speaking vitality (subtle localized lower-face micro-motion)
  vec2 mouthRel = vec2(u - 0.5, v - 0.44);
  float mouthMask = exp(-(mouthRel.x * mouthRel.x / 0.030 + mouthRel.y * mouthRel.y / 0.022)) * lowerAnchor;
  float jawWeight = smoothstep(0.37, 0.50, v) * mouthMask;
  float vowelOpen = clamp(uMouthOpen * 0.7 + uVisemes.x * 0.45 + uVisemeOh * 0.35, 0.0, 1.0);
  float vowelWide = clamp(uVisemes.y * 0.55 + uVisemes.w * 0.65 - uVisemes.z * 0.45, -0.5, 0.7);

  // Subtle vertical jaw vitality + cheek micro-lift + horizontal vowel shaping
  pos.y -= jawWeight * vowelOpen * 0.015;
  pos.y += mouthMask * uMouthOpen * 0.005;
  pos.x += (u - 0.5) * mouthMask * vowelWide * 0.018;
  // Soft speech cadence micro-lift on head
  pos.y += headMask * uMouthOpen * 0.007;

  vScreenUv = vec2(pos.x * 0.5 + 0.5, 0.5 - pos.y * 0.5);
  gl_Position = vec4(pos, 0.0, 1.0);
}
`;

const FRAGMENT_SHADER_SOURCE = `#version 300 es
precision highp float;

in vec2 vTexUv;
in vec2 vScreenUv;

uniform sampler2D uPhotoTex;
uniform float uTime;
uniform float uVoiceEnergy;
uniform float uWarmBlush;
uniform float uCrispBoost;
uniform float uWatching;
uniform float uNightAmbience;
uniform float uFade;
uniform float uTransparent;

out vec4 fragColor;

void main() {
  vec4 texel = texture(uPhotoTex, clamp(vTexUv, vec2(0.002), vec2(0.998)));
  vec3 col = texel.rgb;

  // Screen-aligned coordinates (0..1)
  vec2 uv = clamp(vScreenUv, vec2(0.0), vec2(1.0));
  vec2 centered = (uv - vec2(0.5, 0.46)) * vec2(1.0, 1.08);
  float dist = length(centered);

  // 1. Subtle crisp daylight key light (towel / proud)
  if (uCrispBoost > 0.005) {
    float keyLight = smoothstep(0.95, 0.12, length(uv - vec2(0.30, 0.20)));
    col *= 1.0 + uCrispBoost * (0.032 * keyLight + 0.012);
    col = mix(col, smoothstep(0.0, 1.0, col), uCrispBoost * 0.06);
  }

  // 2. Restrained warm amber / dusty-rose peripheral aura (soft / blush / gentle)
  if (uWarmBlush > 0.005) {
    float edgeGlow = smoothstep(0.24, 0.78, dist);
    vec3 blushTint = mix(vec3(0.98, 0.81, 0.64), vec3(0.95, 0.70, 0.68), smoothstep(0.18, 0.85, uv.y));
    float auraAlpha = edgeGlow * uWarmBlush * 0.17;
    col = col + blushTint * auraAlpha * (1.0 - col * 0.55);
    // Whisper of warmth across midtones
    col *= mix(vec3(1.0), vec3(1.025, 0.992, 0.968), uWarmBlush);
  }

  // 3. Attentive watching focus vignette (soft center clarity)
  if (uWatching > 0.005) {
    float focusVignette = smoothstep(0.38, 0.92, dist);
    col *= 1.0 - focusVignette * uWatching * 0.09;
    float centerWarm = smoothstep(0.55, 0.08, dist);
    col += vec3(1.0, 0.94, 0.86) * centerWarm * uWatching * 0.025;
  }

  // 4. Real-time speaking vitality: warm acoustic halo (ivory-champagne, never harsh)
  if (uVoiceEnergy > 0.01) {
    vec2 voiceCenter = vec2(0.5, 0.47);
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

  // 5. Night ambience: cozy warm home lamp glow & espresso-umber dusk vignette (zero purple/blue neon)
  if (uNightAmbience > 0.005) {
    vec3 warmTone = mix(vec3(1.0), vec3(1.04, 0.94, 0.82), uNightAmbience);
    col *= warmTone;

    float lampGlow = smoothstep(0.86, 0.06, length((uv - vec2(0.80, 0.18)) * vec2(0.92, 1.08)));
    col += vec3(1.0, 0.82, 0.56) * lampGlow * uNightAmbience * 0.13 * (1.0 - col * 0.5);

    float nightVignette = smoothstep(0.28, 0.92, dist);
    vec3 duskShadow = vec3(0.12, 0.085, 0.062);
    col = mix(col, col * 0.72 + duskShadow * 0.16, nightVignette * uNightAmbience * 0.58);
  } else {
    // Subtle natural gallery polish vignette in daytime mode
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

function computePortraitCoverTransform(canvasW, canvasH, imgW, imgH) {
  const safeCanvasW = Math.max(1, canvasW || 1);
  const safeCanvasH = Math.max(1, canvasH || 1);
  const safeImgW = Math.max(1, imgW || 1);
  const safeImgH = Math.max(1, imgH || 1);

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

export function createLivePhotoDriver({
  photoSource = null,
  defaultPhotoUrl = null,
  gridSegments = LIVE_PHOTO_GRID_SEGMENTS,
  onPhotoLoaded = () => {},
  onPhotoError = () => {},
  onClickPortrait = () => {},
  onRendererChange = () => {}
} = {}) {
  let containerEl = null;
  let stageWrapEl = null;
  let canvasEl = null;
  let mounted = false;
  let disposed = false;

  // Renderer handles ('webgl2' | 'canvas2d' | 'headless')
  let rendererType = 'headless';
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

  // Animation & AvatarDriver state
  let currentPose = 'idle';
  let currentExpression = 'neutral';
  let targetMouth = 0;
  let smoothMouth = 0;
  let targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let targetGaze = { x: 0, y: 0 };
  let smoothGaze = { x: 0, y: 0 };
  let isWatching = false;
  let nightAmbience = false;
  let transparentBackground = false;
  let reducedMotion = detectReducedMotion();

  // Smoothly damped mood / posture scalars
  let smoothWarmBlush = 0;
  let smoothCrispBoost = 0;
  let smoothWatching = 0;
  let smoothNight = 0;
  let smoothLeanZoom = 0;
  let smoothHeadNod = 0;
  let smoothHeadTilt = 0;

  // Transient motion pulse (playMotion)
  let activeMotion = null; // { id, elapsed, duration }

  // Ambient idle gaze micro-drift
  let ambientTime = 0;
  let lastFrameMs = 0;
  let nextDriftAt = 2.6;
  let driftTarget = { x: 0, y: 0 };
  let driftSmooth = { x: 0, y: 0 };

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
        uBreathChest: gl.getUniformLocation(program, 'uBreathChest'),
        uBreathHead: gl.getUniformLocation(program, 'uBreathHead'),
        uSway: gl.getUniformLocation(program, 'uSway'),
        uGaze: gl.getUniformLocation(program, 'uGaze'),
        uHeadTilt: gl.getUniformLocation(program, 'uHeadTilt'),
        uLeanZoom: gl.getUniformLocation(program, 'uLeanZoom'),
        uHeadNod: gl.getUniformLocation(program, 'uHeadNod'),
        uMouthOpen: gl.getUniformLocation(program, 'uMouthOpen'),
        uVisemes: gl.getUniformLocation(program, 'uVisemes'),
        uVisemeOh: gl.getUniformLocation(program, 'uVisemeOh'),
        uMotionPulse: gl.getUniformLocation(program, 'uMotionPulse'),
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

        if (rendererType === 'webgl2') {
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
    const nextDpr = Math.min(2, Math.max(1, rawDpr));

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

    const warmBlushTarget = isSoftMood ? (currentExpression === 'blush' ? 1.0 : 0.78) : 0.0;
    const crispBoostTarget = isProudMood ? 0.85 : 0.0;
    const watchingTarget = isWatching || currentExpression === 'listen' ? 1.0 : 0.0;
    const nightTarget = nightAmbience ? 1.0 : 0.0;

    let leanZoomTarget = 0.0;
    let headNodTarget = 0.0;
    let headTiltTarget = 0.0;

    if (isSoftMood) {
      leanZoomTarget = 0.024;
      headNodTarget = -0.32; // Gentle affectionate lean-in & slight downward listening inclination
      headTiltTarget = isWatching ? 0.036 : 0.022;
    } else if (isProudMood) {
      leanZoomTarget = 0.018;
      headNodTarget = 0.22; // Crisp poised chin-up posture
      headTiltTarget = -0.014;
    }

    return {
      warmBlushTarget,
      crispBoostTarget,
      watchingTarget,
      nightTarget,
      leanZoomTarget,
      headNodTarget,
      headTiltTarget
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

    // Smooth quick attack + silky ease-out release bell
    const env = Math.sin(Math.pow(t, 0.72) * Math.PI);

    if (activeMotion.id === 'hand_towel') {
      // Crisp forward reach + subtle shoulder twist + lively bounce settle
      const crispWave = Math.sin(t * Math.PI * 1.35);
      return {
        lean: 0.034 * env,
        nod: 0.18 * env,
        tilt: -0.042 * crispWave * (1 - t * 0.6)
      };
    }

    if (activeMotion.id === 'lower_voice') {
      // Gentle reassuring downward nod + subtle warm lean-in
      const nodDip = Math.sin(Math.min(1, t * 1.15) * Math.PI);
      return {
        lean: 0.022 * env,
        nod: -0.68 * nodDip,
        tilt: 0.018 * env
      };
    }

    if (activeMotion.id === 'listen') {
      // Attentive slight head tilt with soft hold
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

  function stepSimulation(dt) {
    const safeDt = Math.min(0.05, Math.max(0.001, dt));
    ambientTime += safeDt;

    // Photo fade-in progression
    if (photoFade < 1) {
      photoFade = Math.min(1, photoFade + safeDt * (reducedMotion ? 4.2 : 3.4));
    }

    const targets = evaluateMoodTargets();
    const moodAlpha = dampAlpha(reducedMotion ? 20 : 4.2, safeDt);
    smoothWarmBlush += (targets.warmBlushTarget - smoothWarmBlush) * moodAlpha;
    smoothCrispBoost += (targets.crispBoostTarget - smoothCrispBoost) * moodAlpha;
    smoothWatching += (targets.watchingTarget - smoothWatching) * moodAlpha;
    smoothNight += (targets.nightTarget - smoothNight) * moodAlpha;
    smoothLeanZoom += (targets.leanZoomTarget - smoothLeanZoom) * moodAlpha;
    smoothHeadNod += (targets.headNodTarget - smoothHeadNod) * moodAlpha;
    smoothHeadTilt += (targets.headTiltTarget - smoothHeadTilt) * moodAlpha;

    // Mouth & visemes smoothing
    const mouthSpeed = targetMouth > smoothMouth ? 22 : 12;
    const mouthAlpha = dampAlpha(mouthSpeed, safeDt);
    smoothMouth += (targetMouth - smoothMouth) * mouthAlpha;
    if (Math.abs(targetMouth - smoothMouth) < 0.002) smoothMouth = targetMouth;

    for (const key of ['open', 'aa', 'ih', 'ou', 'ee', 'oh']) {
      const next = targetVisemes[key];
      smoothVisemes[key] += (next - smoothVisemes[key]) * mouthAlpha;
      if (Math.abs(next - smoothVisemes[key]) < 0.002) smoothVisemes[key] = next;
    }

    // Gaze damping + subtle organic idle micro-drift when gaze is quiet
    if (!reducedMotion && ambientTime >= nextDriftAt) {
      nextDriftAt = ambientTime + 2.8 + Math.random() * 3.4;
      const driftScale = isWatching ? 0.06 : 0.14;
      driftTarget = {
        x: (Math.random() * 2 - 1) * driftScale,
        y: (Math.random() * 2 - 1) * (driftScale * 0.65)
      };
    }

    const driftAlpha = dampAlpha(1.25, safeDt);
    driftSmooth.x += (driftTarget.x - driftSmooth.x) * driftAlpha;
    driftSmooth.y += (driftTarget.y - driftSmooth.y) * driftAlpha;

    const gazeAlpha = dampAlpha(4.8, safeDt);
    smoothGaze.x += (targetGaze.x - smoothGaze.x) * gazeAlpha;
    smoothGaze.y += (targetGaze.y - smoothGaze.y) * gazeAlpha;

    const motionPulse = evaluateTransientMotion(safeDt);

    if (reducedMotion) {
      return {
        breathChest: 0,
        breathHead: 0,
        swayX: 0,
        swayY: 0,
        gazeX: 0,
        gazeY: 0,
        headTilt: 0,
        leanZoom: 0,
        headNod: 0,
        mouthOpen: 0,
        visemes: { aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 },
        voiceEnergy: smoothMouth * 0.35,
        motionPulse: { lean: 0, nod: 0, tilt: 0 }
      };
    }

    // Organic asymmetric breathing cycle (~0.24 Hz in idle/soft, slightly livelier in towel/proud)
    const breathFreq = currentPose === 'towel' ? 1.72 : currentPose === 'soft' ? 1.32 : 1.48;
    const breathAmp = currentPose === 'soft' ? 0.88 : 1.0;
    const phase = ambientTime * breathFreq;
    const breathChest = (Math.sin(phase) + 0.16 * Math.sin(phase * 2.0 - 0.7)) * 0.86 * breathAmp;
    const breathHead = (Math.sin(phase - 0.38) + 0.14 * Math.sin((phase - 0.38) * 2.0 - 0.7)) * 0.82 * breathAmp;

    // Gentle non-repeating upper-body micro-sway
    const swayBoost = currentPose === 'towel' ? 1.18 : 0.92;
    const swayX = (Math.sin(ambientTime * 0.63) * 0.65 + Math.sin(ambientTime * 1.17 + 1.2) * 0.35) * swayBoost;
    const swayY = Math.cos(ambientTime * 0.49 + 0.4) * 0.55;

    const combinedGazeX = clamp(smoothGaze.x + driftSmooth.x, -1, 1);
    const combinedGazeY = clamp(smoothGaze.y + driftSmooth.y, -1, 1);

    return {
      breathChest,
      breathHead,
      swayX,
      swayY,
      gazeX: combinedGazeX,
      gazeY: combinedGazeY,
      headTilt: smoothHeadTilt,
      leanZoom: smoothLeanZoom,
      headNod: smoothHeadNod,
      mouthOpen: smoothMouth,
      visemes: smoothVisemes,
      voiceEnergy: clamp(Math.max(smoothMouth, smoothVisemes.open, smoothVisemes.aa * 0.9), 0, 1),
      motionPulse
    };
  }

  function renderWebGL2Frame(frame) {
    if (!gl || !glProgram || !glVao || gl.isContextLost?.()) return;

    const imgW = activeImage?.naturalWidth || activeImage?.width || cssWidth;
    const imgH = activeImage?.naturalHeight || activeImage?.height || cssHeight;
    const cover = computePortraitCoverTransform(canvasEl.width, canvasEl.height, imgW, imgH);

    gl.viewport(0, 0, canvasEl.width, canvasEl.height);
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
    gl.uniform1f(glUniforms.uBreathChest, frame.breathChest);
    gl.uniform1f(glUniforms.uBreathHead, frame.breathHead);
    gl.uniform2f(glUniforms.uSway, frame.swayX, frame.swayY);
    gl.uniform2f(glUniforms.uGaze, frame.gazeX, frame.gazeY);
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
    const w = canvasEl.width;
    const h = canvasEl.height;
    ctx2d.clearRect(0, 0, w, h);

    if (!transparentBackground) {
      ctx2d.fillStyle = nightAmbience ? '#1c1714' : '#f4efe9';
      ctx2d.fillRect(0, 0, w, h);
    }

    if (activeImage && activeImageReady) {
      const imgW = activeImage.naturalWidth || activeImage.width || w;
      const imgH = activeImage.naturalHeight || activeImage.height || h;
      const cover = computePortraitCoverTransform(w, h, imgW, imgH);

      const srcW = imgW * cover.scaleX;
      const srcH = imgH * cover.scaleY;
      const srcX = (imgW - srcW) * 0.5 + imgW * cover.offsetX;
      const srcY = Math.max(0, Math.min(imgH - srcH, (imgH - srcH) * 0.5 + imgH * cover.offsetY));

      // Elastic multi-strip draw (16 horizontal bands with non-uniform breathing, parallax & jaw vitality)
      const strips = 16;
      const overscanW = w * MESH_OVERSCAN;
      const overscanH = h * MESH_OVERSCAN;
      const baseLeft = (w - overscanW) * 0.5;
      const baseTop = (h - overscanH) * 0.5;

      ctx2d.save();
      ctx2d.globalAlpha = clamp(photoFade, 0, 1);

      // Gentle neck-pivot rotation + forward lean zoom
      const leanScale = 1 + frame.leanZoom + frame.motionPulse.lean;
      const headTiltRad = -(frame.gazeX * 0.022 + frame.headTilt + frame.motionPulse.tilt);
      ctx2d.translate(w * 0.5, h * 0.58);
      ctx2d.scale(leanScale, leanScale);
      ctx2d.rotate(headTiltRad);
      ctx2d.translate(-w * 0.5, -h * 0.58);

      for (let i = 0; i < strips; i += 1) {
        const v0 = i / strips;
        const v1 = (i + 1) / strips;
        const vMid = (v0 + v1) * 0.5;

        const lowerAnchor = 1 - clamp((vMid - 0.74) / 0.26, 0, 1);
        const upperBody = 1 - clamp((vMid - 0.46) / 0.52, 0, 1);
        const headMask = 1 - clamp((vMid - 0.16) / 0.44, 0, 1);
        const chestMask = Math.exp(-Math.pow((vMid - 0.55) / 0.23, 2)) * lowerAnchor;
        const faceDepth = Math.exp(-Math.pow((vMid - 0.34) / 0.38, 2)) * lowerAnchor;
        const mouthBand = Math.exp(-Math.pow((vMid - 0.44) / 0.11, 2)) * lowerAnchor;

        const dx =
          (frame.gazeX * (faceDepth * 0.018 + upperBody * 0.006) + frame.swayX * upperBody * 0.008) * w;
        const dy =
          (-(frame.breathChest * chestMask * 0.009 + frame.breathHead * headMask * 0.007) +
            frame.gazeY * faceDepth * 0.012 -
            (frame.headNod + frame.motionPulse.nod) * headMask * 0.012 -
            frame.mouthOpen * headMask * 0.004 +
            (vMid > 0.42 ? mouthBand * frame.mouthOpen * 0.007 : 0)) *
          h;

        const stripScaleX = 1 + frame.breathChest * chestMask * 0.014 + mouthBand * frame.visemes.ee * 0.008;
        const destW = overscanW * stripScaleX;
        const destX = baseLeft - (destW - overscanW) * 0.5 + dx;
        const destY = baseTop + v0 * overscanH + dy;
        const destH = (v1 - v0) * overscanH + 1.5; // +1.5px overlap prevents subpixel seams

        const sy = srcY + v0 * srcH;
        const sh = (v1 - v0) * srcH;
        ctx2d.drawImage(activeImage, srcX, sy, srcW, sh, destX, destY, destW, destH);
      }

      ctx2d.restore();
    }

    // Soft mood aura (soft / blush / gentle)
    if (smoothWarmBlush > 0.01) {
      const grad = ctx2d.createRadialGradient(w * 0.5, h * 0.46, w * 0.18, w * 0.5, h * 0.48, Math.max(w, h) * 0.68);
      grad.addColorStop(0, 'rgba(248, 205, 168, 0)');
      grad.addColorStop(1, `rgba(242, 178, 168, ${(smoothWarmBlush * 0.22).toFixed(3)})`);
      ctx2d.fillStyle = grad;
      ctx2d.fillRect(0, 0, w, h);
    }

    // Real-time warm speaking acoustic halo
    if (frame.voiceEnergy > 0.015) {
      const pulse = (ambientTime * 0.52) % 1;
      const radius = Math.min(w, h) * (0.24 + pulse * 0.2);
      const ringAlpha = Math.sin(pulse * Math.PI) * frame.voiceEnergy * 0.24;
      ctx2d.save();
      ctx2d.strokeStyle = `rgba(255, 232, 194, ${ringAlpha.toFixed(3)})`;
      ctx2d.lineWidth = Math.max(2, Math.min(w, h) * 0.018);
      ctx2d.beginPath();
      ctx2d.arc(w * 0.5, h * 0.47, radius, 0, Math.PI * 2);
      ctx2d.stroke();
      ctx2d.restore();
    }

    // Night ambience: warm table-lamp glow + cozy dusk vignette
    if (smoothNight > 0.01) {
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

  function renderSingleFrame(dt = 0.016) {
    if (!mounted || disposed) return;
    const frame = stepSimulation(dt);
    if (rendererType === 'webgl2') {
      renderWebGL2Frame(frame);
    } else if (rendererType === 'canvas2d') {
      renderCanvas2DFrame(frame);
    }
  }

  function tick(nowMs) {
    if (!mounted || disposed) {
      rafId = null;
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
    if (!mounted || disposed || rendererType === 'headless') return;
    if (typeof requestAnimationFrame !== 'function') {
      renderSingleFrame(0.016);
      return;
    }
    if (rafId === null) {
      lastFrameMs = getNowMs();
      rafId = requestAnimationFrame(tick);
    }
  }

  function updateDomDatasets() {
    if (!stageWrapEl) return;
    stageWrapEl.dataset.pose = currentPose;
    stageWrapEl.dataset.expression = currentExpression;
    stageWrapEl.dataset.renderer = rendererType;
    stageWrapEl.classList.toggle('is-watching', isWatching);
    stageWrapEl.classList.toggle('is-night', nightAmbience);
    stageWrapEl.classList.toggle('is-transparent', transparentBackground);
    stageWrapEl.classList.toggle('is-reduced-motion', reducedMotion);
  }

  function mount(container) {
    disposed = false;
    containerEl = container || null;
    mounted = true;

    if (!containerEl || typeof document === 'undefined') {
      rendererType = 'headless';
      const urls = resolveCurrentPhotoUrls();
      if (urls.length > 0 && !activeImageUrl) {
        activeImageUrl = urls[0];
        activeImageReady = true;
      }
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
      'position:relative;width:100%;height:100%;min-height:220px;overflow:hidden;border-radius:inherit;display:flex;align-items:center;justify-content:center;';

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
      }
    }

    try {
      onRendererChange(rendererType);
    } catch {}

    syncCanvasSize();
    updateDomDatasets();

    // Context loss resilience
    contextLostHandler = (event) => {
      event?.preventDefault?.();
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
        syncCanvasSize();
        if (activeImage && activeImageReady) {
          uploadImageToWebGL(activeImage);
        }
        requestRenderOrStartLoop();
      }
    };
    canvasClickHandler = () => {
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
    reducedMotion = detectReducedMotion();
    if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
      try {
        reducedMotionMql = window.matchMedia('(prefers-reduced-motion: reduce)');
        reducedMotionHandler = (ev) => {
          reducedMotion = Boolean(ev?.matches);
          updateDomDatasets();
          requestRenderOrStartLoop();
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
      if (rendererType === 'webgl2') {
        uploadImageToWebGL(activeImage);
      }
    } else if (initialUrls.length > 0) {
      loadPhotoCandidateList(initialUrls);
    }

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
    const isBlobLike =
      srcUrlOrDataUrl &&
      typeof srcUrlOrDataUrl === 'object' &&
      typeof Blob !== 'undefined' &&
      srcUrlOrDataUrl instanceof Blob;

    if (isBlobLike) {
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
    updateDomDatasets();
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
    requestRenderOrStartLoop();
  }

  function setVisemes(visemes = {}) {
    const next = {
      open: clamp(visemes?.open ?? 0, 0, 1),
      aa: clamp(visemes?.aa ?? 0, 0, 1),
      ih: clamp(visemes?.ih ?? 0, 0, 1),
      ou: clamp(visemes?.ou ?? 0, 0, 1),
      ee: clamp(visemes?.ee ?? 0, 0, 1),
      oh: clamp(visemes?.oh ?? 0, 0, 1)
    };
    targetVisemes = next;
    targetMouth = next.open;
    requestRenderOrStartLoop();
  }

  function setGaze(coords = {}) {
    targetGaze = {
      x: clamp(coords?.x ?? 0, -1, 1),
      y: clamp(coords?.y ?? 0, -1, 1)
    };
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
    updateDomDatasets();
    requestRenderOrStartLoop();
  }

  function setTransparentBackground(flag) {
    transparentBackground = Boolean(flag);
    updateDomDatasets();
    requestRenderOrStartLoop();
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
    return {
      type: 'livephoto',
      renderer: rendererType,
      mounted,
      disposed,
      photoSource: customPhotoSource || ownedBlobUrl || activeImageUrl,
      pose: currentPose,
      expression: currentExpression,
      mouthOpen: targetMouth,
      visemes: { ...targetVisemes },
      gaze: { ...targetGaze },
      isWatching,
      nightAmbience,
      transparentBackground,
      reducedMotion
    };
  }

  function dispose() {
    disposed = true;
    mounted = false;
    loadSeq += 1;

    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;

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

    containerEl = null;
    stageWrapEl = null;
    canvasEl = null;
    activeImage = null;
    activeImageReady = false;
    activeMotion = null;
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
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setNightAmbience,
    setTransparentBackground,
    resize,
    getRendererType,
    getState,
    dispose
  };
}
