// Tier 2 AvatarDriver: Open-source 3D VRM Driver (Three.js + @pixiv/three-vrm).
// - Lazily imports Three.js, GLTFLoader, and @pixiv/three-vrm via standard ESM CDN ONLY when mounted
//   (zero first-screen bandwidth cost, safe to statically import in Node 22).
// - Dual-source open-source CC0/MIT placeholder VRM URLs with 10s timeout.
// - Supports local .vrm file loading (button or drag-and-drop).
// - Supports setPose / setExpression / setMouthOpen (real-time LipSync) / auto-blink / breathing / gaze.
// - Gracefully returns { ok: false, reason, userMessage } on WebGL/network failure for silent fallback.

import { clamp, mapActionToPose, normalizePose } from './avatarDriver.js';

export const VRM_CDN_MODULES = Object.freeze({
  three: 'https://esm.sh/three@0.170.0',
  gltfLoader: 'https://esm.sh/three@0.170.0/examples/jsm/loaders/GLTFLoader.js',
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
      import(/* @vite-ignore */ VRM_CDN_MODULES.threeVrm)
    ])
      .then(([THREE, gltfMod, vrmMod]) => ({
        THREE,
        GLTFLoader: gltfMod.GLTFLoader,
        VRMLoaderPlugin: vrmMod.VRMLoaderPlugin,
        VRMUtils: vrmMod.VRMUtils
      }))
      .catch((err) => {
        cachedLibsPromise = null;
        throw err;
      });
  }
  return withTimeout(cachedLibsPromise, timeoutMs, 'cdn_timeout');
}

function getPoseBoneTargets(poseId, isWatching) {
  if (isWatching) {
    return {
      headX: 0.08,
      headY: 0,
      headZ: 0.06,
      spineX: 0.06,
      leftUpperArmZ: 1.15,
      rightUpperArmZ: -1.15,
      rightUpperArmX: 0.12
    };
  }
  if (poseId === 'towel') {
    return {
      headX: 0.04,
      headY: -0.06,
      headZ: -0.05,
      spineX: 0.05,
      leftUpperArmZ: 1.05,
      rightUpperArmZ: -0.78,
      rightUpperArmX: 0.45
    };
  }
  if (poseId === 'soft') {
    return {
      headX: 0.09,
      headY: 0.04,
      headZ: 0.08,
      spineX: 0.07,
      leftUpperArmZ: 1.18,
      rightUpperArmZ: -1.18,
      rightUpperArmX: 0.08
    };
  }
  // idle
  return {
    headX: 0.01,
    headY: 0,
    headZ: 0,
    spineX: 0.01,
    leftUpperArmZ: 1.22,
    rightUpperArmZ: -1.22,
    rightUpperArmX: 0.02
  };
}

function getExpressionPresetWeights(exprId) {
  switch (exprId) {
    case 'proud':
      return { happy: 0.38, relaxed: 0.2, neutral: 0.25 };
    case 'blush':
      return { happy: 0.48, relaxed: 0.35, neutral: 0.1 };
    case 'gentle':
      return { happy: 0.24, relaxed: 0.62, neutral: 0.1 };
    case 'listen':
      return { happy: 0.15, relaxed: 0.42, neutral: 0.35 };
    default:
      return { happy: 0.1, relaxed: 0.18, neutral: 0.7 };
  }
}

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
  let keyLight = null;
  let rimLight = null;
  let ambientLight = null;
  let currentVrm = null;
  let currentBlobUrl = null;
  let resizeObserver = null;
  let rafId = null;
  let lastFrameTs = 0;
  let mounted = false;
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

  // Natural auto-blink state
  let nextBlinkAt = 0;
  let blinkElapsed = -1;
  const BLINK_DURATION_SEC = 0.15;

  function scheduleNextBlink(nowSec) {
    nextBlinkAt = nowSec + 2.4 + Math.random() * 3.0;
  }

  function applyLightingForAmbience() {
    if (!keyLight || !rimLight || !ambientLight) return;
    if (nightAmbience) {
      keyLight.color.setHex(0xffd7a3);
      keyLight.intensity = 1.65;
      rimLight.color.setHex(0xffb86b);
      rimLight.intensity = 1.05;
      ambientLight.color.setHex(0xffe7c7);
      ambientLight.intensity = 0.72;
    } else {
      keyLight.color.setHex(0xfff7ee);
      keyLight.intensity = 1.45;
      rimLight.color.setHex(0xffe1be);
      rimLight.intensity = 0.65;
      ambientLight.color.setHex(0xffffff);
      ambientLight.intensity = 0.9;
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

  function frameCameraToVrm(vrm) {
    if (!camera || !vrm?.scene || !libs?.THREE) return;
    const { THREE } = libs;
    const headNode = vrm.humanoid?.getNormalizedBoneNode?.('head');
    if (headNode) {
      const headPos = new THREE.Vector3();
      headNode.getWorldPosition(headPos);
      // Frame upper-body bust nicely like AIRI stage
      camera.position.set(0, headPos.y - 0.04, 1.38);
      camera.lookAt(0, headPos.y - 0.12, 0);
    } else {
      camera.position.set(0, 1.32, 1.45);
      camera.lookAt(0, 1.22, 0);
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

  function updateVrmProcedural(dt, nowSec) {
    if (!currentVrm) return;

    const mouthLerp = Math.min(1, dt * 18);
    smoothMouth += (targetMouth - smoothMouth) * mouthLerp;
    if (smoothMouth < 0.004 && targetMouth === 0) smoothMouth = 0;

    const visemeLerp = Math.min(1, dt * 20);
    smoothVisemes.open += (targetVisemes.open - smoothVisemes.open) * visemeLerp;
    if (smoothVisemes.open < 0.004 && targetVisemes.open === 0) smoothVisemes.open = 0;
    for (const key of VISEME_KEYS) {
      smoothVisemes[key] += (targetVisemes[key] - smoothVisemes[key]) * visemeLerp;
      if (smoothVisemes[key] < 0.004 && targetVisemes[key] === 0) {
        smoothVisemes[key] = 0;
      }
    }

    smoothGaze.x += (targetGaze.x - smoothGaze.x) * Math.min(1, dt * 7);
    smoothGaze.y += (targetGaze.y - smoothGaze.y) * Math.min(1, dt * 7);

    // 1. Natural breathing + pose blend on humanoid bones
    const humanoid = currentVrm.humanoid;
    if (humanoid && typeof humanoid.getNormalizedBoneNode === 'function') {
      const targets = getPoseBoneTargets(currentPose, isWatching);
      const breath = Math.sin(nowSec * 1.9);
      const sway = Math.sin(nowSec * 0.85) * 0.018;
      const lerpAlpha = Math.min(1, dt * 6);

      const spine = humanoid.getNormalizedBoneNode('spine');
      if (spine) {
        const goalX = targets.spineX + breath * 0.016;
        spine.rotation.x += (goalX - spine.rotation.x) * lerpAlpha;
        spine.rotation.z += (sway - spine.rotation.z) * lerpAlpha;
      }

      const head = humanoid.getNormalizedBoneNode('head');
      if (head) {
        const goalX = targets.headX + smoothGaze.y * 0.14 + smoothMouth * 0.04;
        const goalY = targets.headY + smoothGaze.x * 0.24;
        const goalZ = targets.headZ + smoothGaze.x * -0.05;
        head.rotation.x += (goalX - head.rotation.x) * lerpAlpha;
        head.rotation.y += (goalY - head.rotation.y) * lerpAlpha;
        head.rotation.z += (goalZ - head.rotation.z) * lerpAlpha;
      }

      const leftUpperArm = humanoid.getNormalizedBoneNode('leftUpperArm');
      if (leftUpperArm) {
        leftUpperArm.rotation.z += (targets.leftUpperArmZ - leftUpperArm.rotation.z) * lerpAlpha;
      }
      const rightUpperArm = humanoid.getNormalizedBoneNode('rightUpperArm');
      if (rightUpperArm) {
        rightUpperArm.rotation.z += (targets.rightUpperArmZ - rightUpperArm.rotation.z) * lerpAlpha;
        rightUpperArm.rotation.x += (targets.rightUpperArmX - rightUpperArm.rotation.x) * lerpAlpha;
      }
    }

    // 2. Expressions + real-time 5-vowel LipSync + auto-blink
    const exprMgr = currentVrm.expressionManager;
    if (exprMgr && typeof exprMgr.setValue === 'function') {
      const weights = getExpressionPresetWeights(currentExpression);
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
    if (!mounted || disposed || !renderer || !scene || !camera) {
      rafId = null;
      return;
    }

    const nowSec = ts * 0.001;
    const dt = lastFrameTs > 0 ? Math.min(0.05, Math.max(0.001, (ts - lastFrameTs) * 0.001)) : 0.016;
    lastFrameTs = ts;

    updateVrmProcedural(dt, nowSec);
    renderer.render(scene, camera);

    rafId = requestAnimationFrame(animate);
  }

  async function initRenderer(container) {
    const { THREE } = libs;
    container.innerHTML = `<div class="vrm-canvas-wrap" data-role="vrm-canvas-wrap"></div>`;
    canvasWrapEl = container.querySelector('[data-role="vrm-canvas-wrap"]');

    renderer = new THREE.WebGLRenderer({
      antialias: true,
      alpha: true,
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
    camera.position.set(0, 1.32, 1.45);
    camera.lookAt(0, 1.22, 0);

    ambientLight = new THREE.AmbientLight(0xffffff, 0.9);
    scene.add(ambientLight);

    keyLight = new THREE.DirectionalLight(0xfff7ee, 1.45);
    keyLight.position.set(1.2, 2.0, 2.2);
    scene.add(keyLight);

    rimLight = new THREE.DirectionalLight(0xffe1be, 0.65);
    rimLight.position.set(-1.5, 1.4, -1.6);
    scene.add(rimLight);

    applyLightingForAmbience();
    resize();

    if (typeof ResizeObserver !== 'undefined' && canvasWrapEl) {
      resizeObserver = new ResizeObserver(() => resize());
      resizeObserver.observe(canvasWrapEl);
    }

    lastFrameTs = 0;
    if (typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(animate);
    }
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
  }

  function setWatching(flag) {
    isWatching = Boolean(flag);
  }

  function setNightAmbience(enabled) {
    nightAmbience = Boolean(enabled);
    applyLightingForAmbience();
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
    rimLight = null;
    ambientLight = null;
    targetMouth = 0;
    smoothMouth = 0;
    targetVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    smoothVisemes = { open: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 };
    hasExplicitVisemes = false;
    nextBlinkAt = 0;
    blinkElapsed = -1;
  }

  return {
    type: 'vrm',
    mount,
    loadCustomModel,
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setNightAmbience,
    resize,
    dispose
  };
}
