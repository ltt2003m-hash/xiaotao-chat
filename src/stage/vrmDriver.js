// Tier 2 AvatarDriver: Open-source 3D VRM Driver (Three.js + @pixiv/three-vrm).
// - Lazily imports Three.js, GLTFLoader, OrbitControls, and @pixiv/three-vrm via standard ESM CDN
//   ONLY when mounted (zero first-screen bandwidth cost, safe to statically import in Node 22).
// - Dual-source open-source CC0/MIT placeholder VRM URLs with 10s timeout.
// - Supports local .vrm file loading (button or drag-and-drop).
// - Supports OrbitControls camera interaction (damped drag/zoom with safe angle & distance clamps) + resetCamera().
// - Refined upper-body humanoid bone state machine (idle / towel / soft / watching) + smooth transient playMotion() pulses.
// - Three-point studio soft lighting (warm key + cool fill + rim light) with night amber boost & transparent pet mode.
// - Gracefully returns { ok: false, reason, userMessage } on WebGL/network failure for silent fallback.

import { clamp, mapActionToPose, normalizePose } from './avatarDriver.js';

export const VRM_CDN_MODULES = Object.freeze({
  three: 'https://esm.sh/three@0.170.0',
  gltfLoader: 'https://esm.sh/three@0.170.0/examples/jsm/loaders/GLTFLoader.js',
  orbitControls: 'https://esm.sh/three@0.170.0/examples/jsm/controls/OrbitControls.js',
  threeVrm: 'https://esm.sh/@pixiv/three-vrm@3.3.3'
});

export const DEFAULT_PLACEHOLDER_VRM_URLS = Object.freeze([
  'https://cdn.jsdelivr.net/gh/pixiv/three-vrm@dev/packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm',
  'https://pixiv.github.io/three-vrm/packages/three-vrm/examples/models/VRM1_Constraint_Twist_Sample.vrm'
]);

const DEFAULT_TIMEOUT_MS = 10000;

let cachedLibsPromise = null;

function withTimeout(promise, ms, timeoutCode = 'timeout') {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      const err = new Error(`Operation timed out after ${ms}ms`);
      err.code = timeoutCode;
      reject(err);
    }, ms);

    Promise.resolve(promise).then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

function dampAlpha(speed, dt) {
  return 1 - Math.exp(-Math.max(0.01, speed) * Math.max(0.001, dt));
}

function detectPetModeFromLocation() {
  if (typeof window === 'undefined' || !window.location?.search) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    return params.get('mode') === 'pet';
  } catch {
    return false;
  }
}

export function isWebGLAvailable() {
  if (typeof window === 'undefined' || typeof document === 'undefined') return false;
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('experimental-webgl');
    return Boolean(gl);
  } catch {
    return false;
  }
}

async function loadThreeVrmLibs(timeoutMs = DEFAULT_TIMEOUT_MS) {
  if (!cachedLibsPromise) {
    cachedLibsPromise = Promise.all([
      import(/* @vite-ignore */ VRM_CDN_MODULES.three),
      import(/* @vite-ignore */ VRM_CDN_MODULES.gltfLoader),
      import(/* @vite-ignore */ VRM_CDN_MODULES.threeVrm),
      import(/* @vite-ignore */ VRM_CDN_MODULES.orbitControls).catch(() => null)
    ])
      .then(([THREE, gltfMod, vrmMod, orbitMod]) => ({
        THREE,
        GLTFLoader: gltfMod.GLTFLoader,
        VRMLoaderPlugin: vrmMod.VRMLoaderPlugin,
        VRMUtils: vrmMod.VRMUtils,
        OrbitControls: orbitMod?.OrbitControls || null
      }))
      .catch((err) => {
        cachedLibsPromise = null;
        throw err;
      });
  }
  return withTimeout(cachedLibsPromise, timeoutMs, 'cdn_timeout');
}

// Upper-body humanoid normalized bone pose targets (radians).
// Designed for VRM 1.0 / rotated VRM 0.x normalized rig conventions.
function getPoseBoneTargets(poseId, isWatching) {
  if (isWatching) {
    return {
      spine: { x: 0.055, y: 0, z: 0 },
      chest: { x: 0.03, y: 0, z: 0 },
      neck: { x: 0.03, y: 0, z: 0.025 },
      head: { x: 0.06, y: 0, z: 0.055 },
      leftShoulder: { x: 0, y: 0, z: -0.02 },
      rightShoulder: { x: 0, y: 0, z: 0.02 },
      leftUpperArm: { x: 0.08, y: 0.06, z: 1.16 },
      rightUpperArm: { x: 0.14, y: -0.06, z: -1.16 },
      leftLowerArm: { x: 0.12, y: 0.16, z: 0.12 },
      rightLowerArm: { x: 0.14, y: -0.18, z: -0.12 },
      leftHand: { x: 0, y: 0, z: -0.04 },
      rightHand: { x: 0, y: 0, z: 0.04 }
    };
  }

  if (poseId === 'towel') {
    // Caring "handing over a towel" posture:
    // Both upper arms and forearms lift gently forward to hold/offer a towel,
    // chin slightly raised with a subtle tsundere seriousness.
    return {
      spine: { x: 0.035, y: -0.02, z: 0 },
      chest: { x: 0.025, y: -0.02, z: 0 },
      neck: { x: -0.035, y: -0.02, z: -0.02 },
      head: { x: -0.05, y: -0.065, z: -0.045 },
      leftShoulder: { x: 0.04, y: 0.06, z: 0.03 },
      rightShoulder: { x: 0.04, y: -0.06, z: -0.03 },
      leftUpperArm: { x: 0.56, y: 0.28, z: 0.86 },
      rightUpperArm: { x: 0.62, y: -0.28, z: -0.82 },
      leftLowerArm: { x: 0.34, y: 0.58, z: 0.26 },
      rightLowerArm: { x: 0.36, y: -0.62, z: -0.26 },
      leftHand: { x: 0.12, y: 0.1, z: -0.14 },
      rightHand: { x: 0.12, y: -0.1, z: 0.14 }
    };
  }

  if (poseId === 'soft') {
    // Gentle soothing posture:
    // Spine leans softly forward, head tilts warmly, shoulders completely relaxed.
    return {
      spine: { x: 0.075, y: 0.015, z: 0.01 },
      chest: { x: 0.045, y: 0.01, z: 0.012 },
      neck: { x: 0.035, y: 0.02, z: 0.045 },
      head: { x: 0.065, y: 0.045, z: 0.09 },
      leftShoulder: { x: -0.02, y: 0, z: -0.06 },
      rightShoulder: { x: -0.02, y: 0, z: 0.06 },
      leftUpperArm: { x: 0.08, y: 0.08, z: 1.24 },
      rightUpperArm: { x: 0.1, y: -0.08, z: -1.24 },
      leftLowerArm: { x: 0.08, y: 0.18, z: 0.08 },
      rightLowerArm: { x: 0.08, y: -0.18, z: -0.08 },
      leftHand: { x: 0.02, y: 0, z: -0.06 },
      rightHand: { x: 0.02, y: 0, z: 0.06 }
    };
  }

  // idle: natural relaxed standing posture
  return {
    spine: { x: 0.012, y: 0, z: 0 },
    chest: { x: 0.008, y: 0, z: 0 },
    neck: { x: 0.006, y: 0, z: 0 },
    head: { x: 0.01, y: 0, z: 0 },
    leftShoulder: { x: 0, y: 0, z: -0.025 },
    rightShoulder: { x: 0, y: 0, z: 0.025 },
    leftUpperArm: { x: 0.04, y: 0.04, z: 1.24 },
    rightUpperArm: { x: 0.04, y: -0.04, z: -1.24 },
    leftLowerArm: { x: 0.06, y: 0.14, z: 0.08 },
    rightLowerArm: { x: 0.06, y: -0.14, z: -0.08 },
    leftHand: { x: 0, y: 0, z: -0.05 },
    rightHand: { x: 0, y: 0, z: 0.05 }
  };
}

function getTransientMotionOffsets(transient) {
  if (!transient || transient.duration <= 0) return null;
  const t = clamp(transient.elapsed / transient.duration, 0, 1);
  // Smooth bell envelope: 0 -> 1 -> 0 with gentle ease
  const env = Math.sin(Math.PI * t);
  const smoothEnv = env * env * (3 - 2 * env);

  if (transient.id === 'hand_towel') {
    // Forward offering pulse with a slight proud chin lift
    return {
      spine: { x: 0.05 * smoothEnv, y: 0, z: 0 },
      chest: { x: 0.04 * smoothEnv, y: 0, z: 0 },
      head: { x: -0.055 * smoothEnv, y: -0.04 * smoothEnv, z: -0.03 * smoothEnv },
      leftUpperArm: { x: 0.24 * smoothEnv, y: 0.1 * smoothEnv, z: -0.14 * smoothEnv },
      rightUpperArm: { x: 0.26 * smoothEnv, y: -0.1 * smoothEnv, z: 0.14 * smoothEnv },
      leftLowerArm: { x: 0.14 * smoothEnv, y: 0.16 * smoothEnv, z: 0.06 * smoothEnv },
      rightLowerArm: { x: 0.14 * smoothEnv, y: -0.16 * smoothEnv, z: -0.06 * smoothEnv }
    };
  }

  if (transient.id === 'lower_voice') {
    // Gentle comforting nod + shoulder drop
    const nodWave = Math.sin(Math.PI * Math.min(1, t * 1.65)) * (1 - t * 0.35);
    return {
      spine: { x: 0.04 * smoothEnv, y: 0, z: 0 },
      neck: { x: 0.055 * nodWave, y: 0, z: 0.03 * smoothEnv },
      head: { x: 0.11 * nodWave, y: 0.03 * smoothEnv, z: 0.05 * smoothEnv },
      leftShoulder: { x: -0.02 * smoothEnv, y: 0, z: -0.04 * smoothEnv },
      rightShoulder: { x: -0.02 * smoothEnv, y: 0, z: 0.04 * smoothEnv }
    };
  }

  if (transient.id === 'listen') {
    // Attentive head tilt + subtle lean-in
    return {
      spine: { x: 0.035 * smoothEnv, y: 0, z: 0.015 * smoothEnv },
      neck: { x: 0.03 * smoothEnv, y: 0.03 * smoothEnv, z: 0.055 * smoothEnv },
      head: { x: 0.045 * smoothEnv, y: 0.05 * smoothEnv, z: 0.12 * smoothEnv }
    };
  }

  // Generic gentle acknowledgement pulse
  return {
    spine: { x: 0.025 * smoothEnv, y: 0, z: 0 },
    head: { x: 0.07 * smoothEnv, y: 0, z: 0.025 * smoothEnv }
  };
}

function getExpressionPresetWeights(exprId, poseId) {
  let base;
  switch (exprId) {
    case 'proud':
      base = { happy: 0.38, relaxed: 0.2, neutral: 0.25 };
      break;
    case 'blush':
      base = { happy: 0.48, relaxed: 0.35, neutral: 0.1 };
      break;
    case 'gentle':
      base = { happy: 0.32, relaxed: 0.64, neutral: 0.08 };
      break;
    case 'listen':
      base = { happy: 0.18, relaxed: 0.44, neutral: 0.32 };
      break;
    default:
      base = { happy: 0.1, relaxed: 0.18, neutral: 0.7 };
      break;
  }

  // Soft posture gently softens the smile even when expression is neutral/listen
  if (poseId === 'soft') {
    return {
      happy: clamp(Math.max(base.happy, 0.28), 0, 1),
      relaxed: clamp(Math.max(base.relaxed, 0.56), 0, 1),
      neutral: clamp(base.neutral * 0.65, 0, 1)
    };
  }
  return base;
}

const UPPER_BODY_BONES = [
  'spine',
  'chest',
  'neck',
  'head',
  'leftShoulder',
  'rightShoulder',
  'leftUpperArm',
  'rightUpperArm',
  'leftLowerArm',
  'rightLowerArm',
  'leftHand',
  'rightHand'
];

export function createVrmDriver({
  placeholderUrls = DEFAULT_PLACEHOLDER_VRM_URLS,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  onModelLoaded = () => {}
} = {}) {
  let containerEl = null;
  let canvasWrapEl = null;
  let libs = null;
  let renderer = null;
  let scene = null;
  let camera = null;
  let controls = null;
  let keyLight = null;
  let fillLight = null;
  let rimLight = null;
  let ambientLight = null;
  let hemiLight = null;
  let currentVrm = null;
  let currentBlobUrl = null;
  let resizeObserver = null;
  let rafId = null;
  let lastFrameTs = 0;
  let mounted = false;
  let renderPaused = false;
  let disposed = false;

  const VISEME_KEYS = ['aa', 'ih', 'ou', 'ee', 'oh'];

  let currentPose = 'towel';
  let currentExpression = 'proud';
  let targetMouth = 0;
  let smoothMouth = 0;
  let targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
  let hasExplicitVisemes = false;
  let targetGaze = { x: 0, y: 0 };
  let smoothGaze = { x: 0, y: 0 };
  let isWatching = false;
  let nightAmbience = false;
  let transparentBackground = detectPetModeFromLocation();

  // Default camera framing state for resetCamera()
  let defaultCameraPos = { x: 0, y: 1.32, z: 1.45 };
  let defaultCameraTarget = { x: 0, y: 1.22, z: 0 };
  let cameraResetActive = false;

  // Transient motion pulse state triggered by playMotion(actionId)
  let activeTransient = null;

  // Natural idle micro-behavior (occasional gentle head tilt & micro gaze shift)
  let nextIdleQuirkAt = 0;
  let idleQuirkElapsed = -1;
  let idleQuirkDuration = 2.6;
  let idleQuirkTiltZ = 0;
  let idleQuirkGazeX = 0;
  let idleQuirkGazeY = 0;

  // Natural auto-blink state
  let nextBlinkAt = 0;
  let blinkElapsed = -1;
  const BLINK_DURATION_SEC = 0.15;

  function scheduleNextBlink(nowSec) {
    nextBlinkAt = nowSec + 2.4 + Math.random() * 3.0;
  }

  function scheduleNextIdleQuirk(nowSec) {
    nextIdleQuirkAt = nowSec + 4.2 + Math.random() * 4.5;
  }

  function applyBackgroundTransparency() {
    if (scene) {
      scene.background = null;
    }
    if (renderer) {
      try {
        renderer.setClearColor(0x000000, 0);
        if (typeof renderer.setClearAlpha === 'function') {
          renderer.setClearAlpha(0);
        }
        if (renderer.domElement?.style) {
          renderer.domElement.style.background = 'transparent';
        }
      } catch {}
    }
    if (canvasWrapEl) {
      canvasWrapEl.dataset.transparentPet = transparentBackground ? 'true' : 'false';
      if (transparentBackground && canvasWrapEl.style) {
        canvasWrapEl.style.background = 'transparent';
      }
    }
  }

  function applyLightingForAmbience() {
    if (!keyLight || !rimLight || !ambientLight) return;

    if (nightAmbience) {
      // Warm amber night studio ambience
      keyLight.color.setHex(0xffc98b);
      keyLight.intensity = 1.82;

      if (fillLight) {
        fillLight.color.setHex(0x88a8e6);
        fillLight.intensity = 0.42;
      }

      rimLight.color.setHex(0xffa954);
      rimLight.intensity = 1.22;

      ambientLight.color.setHex(0xffe1be);
      ambientLight.intensity = 0.56;

      if (hemiLight) {
        hemiLight.color.setHex(0xffd7ab);
        hemiLight.groundColor.setHex(0x2d2438);
        hemiLight.intensity = 0.45;
      }
    } else {
      // Crisp 3-point studio soft lighting: warm key + cool-blue subtle fill + rim contour light
      keyLight.color.setHex(0xfff4e6);
      keyLight.intensity = 1.55;

      if (fillLight) {
        fillLight.color.setHex(0xb8d4ff);
        fillLight.intensity = 0.52;
      }

      rimLight.color.setHex(0xffe2c2);
      rimLight.intensity = 0.85;

      ambientLight.color.setHex(0xffffff);
      ambientLight.intensity = 0.62;

      if (hemiLight) {
        hemiLight.color.setHex(0xf6f9ff);
        hemiLight.groundColor.setHex(0x524b5c);
        hemiLight.intensity = 0.42;
      }
    }
  }

  function resize() {
    if (!mounted || !renderer || !camera || !canvasWrapEl) return;
    const width = Math.max(120, canvasWrapEl.clientWidth || 300);
    const height = Math.max(160, canvasWrapEl.clientHeight || 240);
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
    renderer.setSize(width, height, false);
  }

  function disposeCurrentVrm() {
    if (!currentVrm) return;
    try {
      if (scene && currentVrm.scene) {
        scene.remove(currentVrm.scene);
      }
      if (libs?.VRMUtils && typeof libs.VRMUtils.deepDispose === 'function') {
        libs.VRMUtils.deepDispose(currentVrm.scene);
      }
    } catch {}
    currentVrm = null;
  }

  function revokeBlobUrl() {
    if (currentBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(currentBlobUrl);
      } catch {}
    }
    currentBlobUrl = null;
  }

  function applyCameraImmediately(pos, target) {
    if (!camera) return;
    camera.position.set(pos.x, pos.y, pos.z);
    if (controls && controls.target) {
      controls.target.set(target.x, target.y, target.z);
      controls.update();
    } else {
      camera.lookAt(target.x, target.y, target.z);
    }
  }

  function frameCameraToVrm(vrm) {
    if (!camera || !vrm?.scene || !libs?.THREE) return;
    const { THREE } = libs;
    const headNode = vrm.humanoid?.getNormalizedBoneNode?.('head');
    if (headNode) {
      const headPos = new THREE.Vector3();
      headNode.getWorldPosition(headPos);
      // Frame upper-body bust nicely like AIRI stage
      defaultCameraPos = { x: 0, y: headPos.y - 0.04, z: 1.38 };
      defaultCameraTarget = { x: 0, y: headPos.y - 0.12, z: 0 };
    } else {
      defaultCameraPos = { x: 0, y: 1.32, z: 1.45 };
      defaultCameraTarget = { x: 0, y: 1.22, z: 0 };
    }
    cameraResetActive = false;
    applyCameraImmediately(defaultCameraPos, defaultCameraTarget);
  }

  function resetCamera() {
    if (!camera) return;
    if (controls) {
      cameraResetActive = true;
    } else {
      applyCameraImmediately(defaultCameraPos, defaultCameraTarget);
    }
  }

  function setupOrbitControls() {
    if (!libs?.OrbitControls || !camera || !renderer?.domElement) return;
    try {
      controls = new libs.OrbitControls(camera, renderer.domElement);
      controls.enableDamping = true;
      controls.dampingFactor = 0.08;
      controls.enablePan = false;
      controls.rotateSpeed = 0.62;
      controls.zoomSpeed = 0.72;
      // Restrict orbit range to prevent rotating behind the model or clipping
      controls.minAzimuthAngle = -Math.PI * 0.34;
      controls.maxAzimuthAngle = Math.PI * 0.34;
      controls.minPolarAngle = Math.PI * 0.34;
      controls.maxPolarAngle = Math.PI * 0.62;
      controls.minDistance = 0.85;
      controls.maxDistance = 2.25;
      controls.target.set(defaultCameraTarget.x, defaultCameraTarget.y, defaultCameraTarget.z);
      controls.addEventListener('start', () => {
        cameraResetActive = false;
      });
      controls.update();
    } catch {
      controls = null;
    }
  }

  async function loadVrmFromUrl(url, label = '占位 VRM') {
    if (!libs || !scene) {
      return { ok: false, reason: 'renderer_not_ready', userMessage: '3D 渲染器未初始化' };
    }

    const loader = new libs.GLTFLoader();
    loader.crossOrigin = 'anonymous';
    loader.register((parser) => new libs.VRMLoaderPlugin(parser));

    const gltf = await withTimeout(
      new Promise((resolve, reject) => {
        loader.load(url, resolve, undefined, reject);
      }),
      timeoutMs,
      'vrm_timeout'
    );

    if (disposed || !mounted) {
      return { ok: false, reason: 'disposed' };
    }

    const vrm = gltf?.userData?.vrm;
    if (!vrm) {
      throw new Error('文件中未找到有效的 VRM 模型数据');
    }

    if (typeof libs.VRMUtils?.removeUnnecessaryVertices === 'function') {
      try {
        libs.VRMUtils.removeUnnecessaryVertices(gltf.scene);
      } catch {}
    }
    if (typeof libs.VRMUtils?.rotateVRM0 === 'function') {
      try {
        libs.VRMUtils.rotateVRM0(vrm);
      } catch {}
    }

    vrm.scene.traverse((obj) => {
      obj.frustumCulled = false;
    });

    disposeCurrentVrm();
    currentVrm = vrm;
    scene.add(vrm.scene);
    vrm.update(0);
    frameCameraToVrm(vrm);

    try {
      onModelLoaded({ label, url });
    } catch {}

    return { ok: true, statusMessage: `3D 具身 · ${label}` };
  }

  function updateCameraReset(dt) {
    if (!cameraResetActive || !camera || !controls) return;
    const alpha = dampAlpha(8.5, dt);
    camera.position.x += (defaultCameraPos.x - camera.position.x) * alpha;
    camera.position.y += (defaultCameraPos.y - camera.position.y) * alpha;
    camera.position.z += (defaultCameraPos.z - camera.position.z) * alpha;
    controls.target.x += (defaultCameraTarget.x - controls.target.x) * alpha;
    controls.target.y += (defaultCameraTarget.y - controls.target.y) * alpha;
    controls.target.z += (defaultCameraTarget.z - controls.target.z) * alpha;

    const posDist =
      Math.abs(defaultCameraPos.x - camera.position.x) +
      Math.abs(defaultCameraPos.y - camera.position.y) +
      Math.abs(defaultCameraPos.z - camera.position.z);
    const targetDist =
      Math.abs(defaultCameraTarget.x - controls.target.x) +
      Math.abs(defaultCameraTarget.y - controls.target.y) +
      Math.abs(defaultCameraTarget.z - controls.target.z);

    if (posDist < 0.002 && targetDist < 0.002) {
      camera.position.set(defaultCameraPos.x, defaultCameraPos.y, defaultCameraPos.z);
      controls.target.set(defaultCameraTarget.x, defaultCameraTarget.y, defaultCameraTarget.z);
      cameraResetActive = false;
    }
  }

  function updateVrmProcedural(dt, nowSec) {
    if (!currentVrm) return;

    const mouthLerp = dampAlpha(18, dt);
    smoothMouth += (targetMouth - smoothMouth) * mouthLerp;
    if (smoothMouth < 0.004 && targetMouth === 0) smoothMouth = 0;

    const visemeLerp = dampAlpha(20, dt);
    smoothVisemes.open += (targetVisemes.open - smoothVisemes.open) * visemeLerp;
    if (smoothVisemes.open < 0.004 && targetVisemes.open === 0) smoothVisemes.open = 0;
    for (const key of VISEME_KEYS) {
      smoothVisemes[key] += (targetVisemes[key] - smoothVisemes[key]) * visemeLerp;
      if (smoothVisemes[key] < 0.004 && targetVisemes[key] === 0) {
        smoothVisemes[key] = 0;
      }
    }

    // Idle micro-quirk: occasional gentle head tilt & subtle gaze drift
    if (nextIdleQuirkAt === 0) {
      scheduleNextIdleQuirk(nowSec);
    }
    if (idleQuirkElapsed < 0 && currentPose === 'idle' && !isWatching && nowSec >= nextIdleQuirkAt) {
      idleQuirkElapsed = 0;
      idleQuirkDuration = 2.2 + Math.random() * 1.4;
      idleQuirkTiltZ = (Math.random() > 0.5 ? 1 : -1) * (0.045 + Math.random() * 0.045);
      idleQuirkGazeX = (Math.random() - 0.5) * 0.28;
      idleQuirkGazeY = (Math.random() - 0.5) * 0.14;
    }
    let quirkFactor = 0;
    if (idleQuirkElapsed >= 0) {
      idleQuirkElapsed += dt;
      if (idleQuirkElapsed >= idleQuirkDuration) {
        idleQuirkElapsed = -1;
        scheduleNextIdleQuirk(nowSec);
      } else {
        const qt = clamp(idleQuirkElapsed / idleQuirkDuration, 0, 1);
        quirkFactor = Math.sin(Math.PI * qt);
      }
    }

    const effGazeX = clamp(targetGaze.x + idleQuirkGazeX * quirkFactor, -1, 1);
    const effGazeY = clamp(targetGaze.y + idleQuirkGazeY * quirkFactor, -1, 1);
    const gazeLerp = dampAlpha(7, dt);
    smoothGaze.x += (effGazeX - smoothGaze.x) * gazeLerp;
    smoothGaze.y += (effGazeY - smoothGaze.y) * gazeLerp;

    // Advance transient motion pulse
    if (activeTransient) {
      activeTransient.elapsed += dt;
      if (activeTransient.elapsed >= activeTransient.duration) {
        activeTransient = null;
      }
    }
    const transientOffsets = getTransientMotionOffsets(activeTransient);

    // 1. Upper-body humanoid bone state machine with smooth damped interpolation
    const humanoid = currentVrm.humanoid;
    if (humanoid && typeof humanoid.getNormalizedBoneNode === 'function') {
      const targets = getPoseBoneTargets(currentPose, isWatching);
      const breathPrimary = Math.sin(nowSec * 1.85);
      const breathSecondary = Math.sin(nowSec * 0.92 + 0.6);
      const bodySway = Math.sin(nowSec * 0.78) * 0.016;
      const armSway = Math.sin(nowSec * 1.15) * 0.024;
      const armBreath = breathPrimary * 0.014;
      const boneAlpha = dampAlpha(6.5, dt);

      for (const boneName of UPPER_BODY_BONES) {
        const node = humanoid.getNormalizedBoneNode(boneName);
        if (!node) continue;

        const base = targets[boneName] || { x: 0, y: 0, z: 0 };
        const pulse = transientOffsets?.[boneName] || { x: 0, y: 0, z: 0 };

        let goalX = base.x + pulse.x;
        let goalY = base.y + pulse.y;
        let goalZ = base.z + pulse.z;

        // Procedural breathing, natural sway, and gaze tracking layered per bone
        if (boneName === 'spine') {
          goalX += breathPrimary * 0.015;
          goalZ += bodySway;
        } else if (boneName === 'chest') {
          goalX += breathPrimary * 0.014 + breathSecondary * 0.006;
          goalZ += bodySway * 0.55;
        } else if (boneName === 'neck') {
          goalX += smoothGaze.y * 0.05;
          goalY += smoothGaze.x * 0.08;
        } else if (boneName === 'head') {
          goalX += smoothGaze.y * 0.13 + smoothMouth * 0.036;
          goalY += smoothGaze.x * 0.22;
          goalZ += smoothGaze.x * -0.045 + idleQuirkTiltZ * quirkFactor;
        } else if (boneName === 'leftShoulder') {
          goalZ += -breathPrimary * 0.012;
        } else if (boneName === 'rightShoulder') {
          goalZ += breathPrimary * 0.012;
        } else if (boneName === 'leftUpperArm') {
          const swayScale = currentPose === 'idle' ? 1 : 0.45;
          goalX += armSway * swayScale;
          goalZ += armBreath * swayScale;
        } else if (boneName === 'rightUpperArm') {
          const swayScale = currentPose === 'idle' ? 1 : 0.45;
          goalX += -armSway * swayScale;
          goalZ += -armBreath * swayScale;
        } else if (boneName === 'leftLowerArm') {
          goalX += Math.sin(nowSec * 1.15 - 0.5) * 0.015;
        } else if (boneName === 'rightLowerArm') {
          goalX += -Math.sin(nowSec * 1.15 - 0.5) * 0.015;
        }

        node.rotation.x += (goalX - node.rotation.x) * boneAlpha;
        node.rotation.y += (goalY - node.rotation.y) * boneAlpha;
        node.rotation.z += (goalZ - node.rotation.z) * boneAlpha;
      }
    }

    // 2. Expressions + real-time 5-vowel LipSync + auto-blink
    const exprMgr = currentVrm.expressionManager;
    if (exprMgr && typeof exprMgr.setValue === 'function') {
      const weights = getExpressionPresetWeights(currentExpression, currentPose);
      for (const preset of ['happy', 'relaxed', 'neutral']) {
        try {
          exprMgr.setValue(preset, weights[preset] ?? 0);
        } catch {}
      }

      // LipSync: 5-vowel visemes (aa/ih/ou/ee/oh) with automatic aa-only model fallback
      try {
        if (hasExplicitVisemes) {
          const canCheckExpr = typeof exprMgr.getExpression === 'function';
          const supportsMultiVowel =
            !canCheckExpr ||
            Boolean(
              exprMgr.getExpression('ih') ||
              exprMgr.getExpression('ou') ||
              exprMgr.getExpression('ee') ||
              exprMgr.getExpression('oh')
            );

          if (supportsMultiVowel) {
            exprMgr.setValue('aa', clamp(smoothVisemes.aa, 0, 1));
            exprMgr.setValue('ih', clamp(smoothVisemes.ih, 0, 1));
            exprMgr.setValue('ou', clamp(smoothVisemes.ou, 0, 1));
            exprMgr.setValue('ee', clamp(smoothVisemes.ee, 0, 1));
            exprMgr.setValue('oh', clamp(smoothVisemes.oh, 0, 1));
          } else {
            exprMgr.setValue('aa', clamp(smoothVisemes.open * 0.92, 0, 1));
          }
        } else {
          exprMgr.setValue('aa', clamp(smoothMouth * 0.92, 0, 1));
          exprMgr.setValue('oh', clamp(smoothMouth * 0.22, 0, 0.35));
          exprMgr.setValue('ih', 0);
          exprMgr.setValue('ou', 0);
          exprMgr.setValue('ee', 0);
        }
      } catch {}

      // Auto-blink curve
      if (nextBlinkAt === 0) {
        scheduleNextBlink(nowSec);
      }
      if (blinkElapsed < 0 && nowSec >= nextBlinkAt) {
        blinkElapsed = 0;
      }
      let blinkWeight = 0;
      if (blinkElapsed >= 0) {
        blinkElapsed += dt;
        if (blinkElapsed >= BLINK_DURATION_SEC) {
          blinkElapsed = -1;
          blinkWeight = 0;
          scheduleNextBlink(nowSec);
        } else {
          const half = BLINK_DURATION_SEC * 0.5;
          blinkWeight =
            blinkElapsed <= half
              ? blinkElapsed / half
              : Math.max(0, 1 - (blinkElapsed - half) / half);
        }
      }
      try {
        exprMgr.setValue('blink', blinkWeight);
      } catch {}
    }

    currentVrm.update(dt);
  }

  function animate(ts) {
    if (!mounted || disposed || renderPaused || !renderer || !scene || !camera) {
      rafId = null;
      return;
    }

    const nowSec = ts * 0.001;
    const dt = lastFrameTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - lastFrameTs) * 0.001)) : 0.016;
    lastFrameTs = ts;

    updateCameraReset(dt);
    if (controls && typeof controls.update === 'function') {
      controls.update();
    }

    updateVrmProcedural(dt, nowSec);
    renderer.render(scene, camera);

    rafId = requestAnimationFrame(animate);
  }

  function setRenderPaused(paused) {
    renderPaused = paused;
    if (paused) {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
      return;
    }
    if (mounted && rafId === null && typeof requestAnimationFrame === 'function') {
      lastFrameTs = 0;
      rafId = requestAnimationFrame(animate);
    }
  }

  async function initRenderer(container) {
    const { THREE } = libs;
    container.innerHTML = `<div class="vrm-canvas-wrap" data-role="vrm-canvas-wrap"></div>`;
    canvasWrapEl = container.querySelector('[data-role="vrm-canvas-wrap"]');

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
      premultipliedAlpha: true,
      powerPreference: 'default'
    });
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
    if ('outputColorSpace' in renderer && THREE.SRGBColorSpace) {
      renderer.outputColorSpace = THREE.SRGBColorSpace;
    }
    renderer.domElement.className = 'vrm-canvas';
    canvasWrapEl.appendChild(renderer.domElement);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(28, 1.25, 0.1, 20);
    camera.position.set(defaultCameraPos.x, defaultCameraPos.y, defaultCameraPos.z);
    camera.lookAt(defaultCameraTarget.x, defaultCameraTarget.y, defaultCameraTarget.z);

    // Three-point studio soft lighting + hemisphere ambient lift
    ambientLight = new THREE.AmbientLight(0xffffff, 0.62);
    scene.add(ambientLight);

    if (typeof THREE.HemisphereLight === 'function') {
      hemiLight = new THREE.HemisphereLight(0xf6f9ff, 0x524b5c, 0.42);
      hemiLight.position.set(0, 3.0, 0);
      scene.add(hemiLight);
    }

    // 1. Warm Key Light (front-right elevated)
    keyLight = new THREE.DirectionalLight(0xfff4e6, 1.55);
    keyLight.position.set(1.35, 2.05, 2.15);
    scene.add(keyLight);

    // 2. Cool-Blue Subtle Fill Light (front-left soft shadow lift)
    fillLight = new THREE.DirectionalLight(0xb8d4ff, 0.52);
    fillLight.position.set(-1.6, 1.15, 1.65);
    scene.add(fillLight);

    // 3. Rim / Contour Light (back-left elevated edge separation)
    rimLight = new THREE.DirectionalLight(0xffe2c2, 0.85);
    rimLight.position.set(-1.45, 1.85, -1.75);
    scene.add(rimLight);

    applyBackgroundTransparency();
    applyLightingForAmbience();
    setupOrbitControls();
    resize();

    if (typeof ResizeObserver !== 'undefined' && canvasWrapEl) {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(canvasWrapEl);
    }

    setRenderPaused(renderPaused);
  }

  async function mount(container) {
    disposed = false;
    containerEl = container || null;

    if (typeof window === 'undefined' || typeof document === 'undefined' || !containerEl) {
      return {
        ok: false,
        reason: 'dom_unavailable',
        userMessage: '当前环境不支持 3D 画布，已自动切回 Q 版立绘。'
      };
    }

    if (!isWebGLAvailable()) {
      return {
        ok: false,
        reason: 'webgl_unavailable',
        userMessage: '当前浏览器或设备未开启 WebGL，已自动切回 Q 版立绘。'
      };
    }

    try {
      libs = await loadThreeVrmLibs(timeoutMs);
    } catch (err) {
      return {
        ok: false,
        reason: err?.code === 'cdn_timeout' ? 'cdn_timeout' : 'cdn_load_failed',
        userMessage: '3D 引擎加载超时或网络受限，已自动切回 Q 版立绘。'
      };
    }

    if (disposed) {
      return { ok: false, reason: 'disposed' };
    }

    mounted = true;
    try {
      await initRenderer(containerEl);
    } catch {
      dispose();
      return {
        ok: false,
        reason: 'webgl_init_failed',
        userMessage: '3D 画布初始化失败，已自动切回 Q 版立绘。'
      };
    }

    // Try loading built-in placeholder VRM with dual-source fallback
    let lastErr = null;
    for (let i = 0; i < placeholderUrls.length; i += 1) {
      const url = placeholderUrls[i];
      try {
        const res = await loadVrmFromUrl(url, '开源占位模型');
        if (res.ok) {
          return res;
        }
      } catch (err) {
        lastErr = err;
      }
    }

    return {
      ok: false,
      reason: lastErr?.code === 'vrm_timeout' ? 'vrm_timeout' : 'vrm_load_failed',
      userMessage: '3D 占位模型加载失败，已自动切回 Q 版立绘，也可直接导入本地 .vrm'
    };
  }

  async function loadCustomModel(fileOrUrl) {
    if (!fileOrUrl) {
      return { ok: false, reason: 'empty_source', userMessage: '未选择 .vrm 模型文件' };
    }
    if (!mounted || !libs || !scene) {
      if (!isWebGLAvailable()) {
        return { ok: false, reason: 'webgl_unavailable', userMessage: '当前设备不支持 WebGL，无法载入 .vrm' };
      }
      if (!libs) {
        try {
          libs = await loadThreeVrmLibs(timeoutMs);
        } catch {
          return { ok: false, reason: 'cdn_load_failed', userMessage: '3D 引擎加载失败，无法解析 .vrm' };
        }
      }
      if (containerEl && !renderer) {
        mounted = true;
        disposed = false;
        await initRenderer(containerEl);
      }
    }

    let url = '';
    let label = '本地 VRM';
    let createdBlob = null;

    if (typeof fileOrUrl === 'string') {
      url = fileOrUrl;
      label = fileOrUrl.split('/').pop() || '自定义 VRM';
    } else if (typeof Blob !== 'undefined' && fileOrUrl instanceof Blob) {
      createdBlob = URL.createObjectURL(fileOrUrl);
      url = createdBlob;
      label = fileOrUrl.name || '本地 VRM';
    } else {
      return { ok: false, reason: 'invalid_source', userMessage: '不支持的模型格式，请选择 .vrm 文件' };
    }

    try {
      const res = await loadVrmFromUrl(url, label);
      if (res.ok) {
        revokeBlobUrl();
        currentBlobUrl = createdBlob;
        return res;
      }
      if (createdBlob) URL.revokeObjectURL(createdBlob);
      return res;
    } catch (err) {
      if (createdBlob) URL.revokeObjectURL(createdBlob);
      return {
        ok: false,
        reason: err?.code || 'vrm_parse_error',
        userMessage: '本地 .vrm 模型解析失败，请确认文件为标准 VRM 0.x / 1.0 格式。'
      };
    }
  }

  function setPose(poseId) {
    currentPose = normalizePose(poseId);
  }

  function setExpression(exprId) {
    currentExpression = typeof exprId === 'string' && exprId ? exprId : 'neutral';
  }

  function zeroAllVrmVisemes() {
    targetMouth = 0;
    smoothMouth = 0;
    targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    if (currentVrm?.expressionManager && typeof currentVrm.expressionManager.setValue === 'function') {
      for (const key of VISEME_KEYS) {
        try {
          currentVrm.expressionManager.setValue(key, 0);
        } catch {}
      }
    }
  }

  function setMouthOpen(value0to1) {
    hasExplicitVisemes = false;
    const clamped = clamp(value0to1, 0, 1);
    targetMouth = clamped;
    if (clamped === 0) {
      zeroAllVrmVisemes();
    }
  }

  function setVisemes(visemes = {}) {
    if (!visemes || typeof visemes !== 'object') {
      setMouthOpen(visemes ?? 0);
      return;
    }
    const next = {
      open: clamp(visemes.open ?? 0, 0, 1),
      aa: clamp(visemes.aa ?? 0, 0, 1),
      ih: clamp(visemes.ih ?? 0, 0, 1),
      ou: clamp(visemes.ou ?? 0, 0, 1),
      ee: clamp(visemes.ee ?? 0, 0, 1),
      oh: clamp(visemes.oh ?? 0, 0, 1)
    };
    hasExplicitVisemes = true;
    targetVisemes = next;
    targetMouth = next.open;
    const isAllZero =
      next.open === 0 &&
      next.aa === 0 &&
      next.ih === 0 &&
      next.ou === 0 &&
      next.ee === 0 &&
      next.oh === 0;
    if (isAllZero) {
      zeroAllVrmVisemes();
    }
  }

  function setGaze(coords = {}) {
    targetGaze = {
      x: clamp(coords?.x ?? 0, -1, 1),
      y: clamp(coords?.y ?? 0, -1, 1)
    };
  }

  function playMotion(actionId) {
    setPose(mapActionToPose(actionId));
    const durationByAction = {
      hand_towel: 1.15,
      lower_voice: 1.1,
      listen: 1.25
    };
    const normalizedAction = typeof actionId === 'string' && actionId ? actionId : 'default';
    activeTransient = {
      id: normalizedAction,
      elapsed: 0,
      duration: durationByAction[normalizedAction] || 0.85
    };
  }

  function setWatching(flag) {
    isWatching = Boolean(flag);
  }

  function setNightAmbience(enabled) {
    nightAmbience = Boolean(enabled);
    applyLightingForAmbience();
  }

  function setTransparentBackground(enabled) {
    transparentBackground = Boolean(enabled);
    applyBackgroundTransparency();
  }

  function captureSnapshot({ width = 720, height = 720, mimeType = 'image/png', quality = 0.92 } = {}) {
    if (!mounted || disposed || !renderer || !scene || !camera || typeof document === 'undefined') {
      return { ok: false, reason: 'not_mounted', dataUrl: '' };
    }
    const outW = Math.max(64, Math.min(2048, Math.round(Number(width) || 720)));
    const outH = Math.max(64, Math.min(2048, Math.round(Number(height) || 720)));
    try {
      // Synchronous render right before readback (safe with preserveDrawingBuffer: false)
      renderer.render(scene, camera);
      const srcCanvas = renderer.domElement;
      const srcW = Math.max(1, srcCanvas?.width || 1);
      const srcH = Math.max(1, srcCanvas?.height || 1);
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
      const canvasAspect = outW / outH;
      const srcAspect = srcW / srcH;
      let sx = 0;
      let sy = 0;
      let sw = srcW;
      let sh = srcH;
      if (srcAspect > canvasAspect) {
        sw = srcH * canvasAspect;
        sx = (srcW - sw) * 0.5;
      } else {
        sh = srcW / canvasAspect;
        sy = Math.max(0, (srcH - sh) * 0.42);
      }
      octx.drawImage(srcCanvas, sx, sy, sw, sh, 0, 0, outW, outH);
      const dataUrl = off.toDataURL(mimeType, quality);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return { ok: true, dataUrl, width: outW, height: outH, mimeType, renderer: 'vrm' };
      }
    } catch {
      return { ok: false, reason: 'capture_failed', dataUrl: '' };
    }
    return { ok: false, reason: 'capture_failed', dataUrl: '' };
  }

  function dispose() {
    disposed = true;
    mounted = false;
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

    if (controls) {
      try {
        controls.dispose();
      } catch {}
      controls = null;
    }

    disposeCurrentVrm();
    revokeBlobUrl();

    if (renderer) {
      try {
        renderer.dispose();
        renderer.domElement?.remove?.();
      } catch {}
      renderer = null;
    }

    if (containerEl) {
      containerEl.innerHTML = '';
    }
    containerEl = null;
    canvasWrapEl = null;
    scene = null;
    camera = null;
    keyLight = null;
    fillLight = null;
    rimLight = null;
    ambientLight = null;
    hemiLight = null;
    cameraResetActive = false;
    activeTransient = null;
    targetMouth = 0;
    smoothMouth = 0;
    targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    hasExplicitVisemes = false;
    nextBlinkAt = 0;
    blinkElapsed = -1;
    nextIdleQuirkAt = 0;
    idleQuirkElapsed = -1;
  }

  return {
    type: 'vrm',
    mount,
    setRenderPaused,
    loadCustomModel,
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setNightAmbience,
    setTransparentBackground,
    captureSnapshot,
    resetCamera,
    resize,
    dispose
  };
}
