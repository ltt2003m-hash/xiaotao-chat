// Tier 1 AvatarDriver: 2.5D Enhanced Chibi Portrait Stage.
// Reuses the 3 official Q-version Xiaotao portraits (idle / towel / soft) with
// 60fps GPU-accelerated audio amplitude bounce, warm glow aura, gentle breathing,
// micro-gaze parallax, and click-to-zoom support. Zero external CDN dependencies.

import { STAGE_POSES } from '../config/scenes.js';
import { clamp, mapActionToPose, normalizePose } from './avatarDriver.js';

const POSE_ORDER = Object.freeze(['idle', 'towel', 'soft']);
const DEFAULT_XIAOTAO_ASSET_RE = /(?:^|\/)xiaotao-(idle|towel|soft)\.(webp|jpe?g)$/i;

export function buildChibiPictureMarkup(poseKey) {
  const pose = STAGE_POSES[poseKey] || STAGE_POSES.idle;
  const alt = `小涛 · ${pose.label}`;
  return `<picture class="stage-portrait-picture" data-pose-pic="${poseKey}">
    <source srcset="${pose.imageWebp}" type="image/webp" />
    <img class="stage-portrait-img" src="${pose.imageJpg}" alt="${alt}" width="56" height="56" decoding="async" />
  </picture>`;
}

export function createChibi25dDriver({
  onClickPortrait = () => {},
  onPoseRendered = () => {}
} = {}) {
  let containerEl = null;
  let portraitBtn = null;
  let figureEl = null;
  let voiceBarEl = null;
  let mounted = false;
  let renderPaused = false;

  let currentPose = 'towel';
  let lastRenderedKey = null;
  let customPhotoSource = null;
  let ownedBlobUrl = null;
  let currentExpression = 'proud';
  let targetMouth = 0;
  let smoothMouth = 0;
  let targetGaze = { x: 0, y: 0 };
  let smoothGaze = { x: 0, y: 0 };
  let isWatching = false;
  let isListening = false;
  let nightAmbience = false;
  let rafId = null;

  function revokeOwnedBlobUrl() {
    if (ownedBlobUrl && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
      try {
        URL.revokeObjectURL(ownedBlobUrl);
      } catch {}
    }
    ownedBlobUrl = null;
  }

  // Preload all 3 pose portraits once in browser for zero flicker
  if (typeof Image !== 'undefined') {
    for (const key of POSE_ORDER) {
      const preload = new Image();
      preload.src = STAGE_POSES[key].imageWebp;
    }
  }

  function applyVisualVars() {
    if (!portraitBtn || !figureEl) return;
    const bounceY = -(smoothMouth * 3.8);
    const scale = 1 + smoothMouth * 0.055 + (isListening ? 0.02 : 0);
    const tiltDeg = smoothGaze.x * 3.2;
    const shiftX = smoothGaze.x * 2.4;
    const shiftY = smoothGaze.y * 1.8 + bounceY;

    figureEl.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, 0) scale(${scale.toFixed(3)}) rotate(${tiltDeg.toFixed(2)}deg)`;
    portraitBtn.style.setProperty('--audio-level', smoothMouth.toFixed(3));
    portraitBtn.classList.toggle('is-speaking', smoothMouth > 0.04);
    portraitBtn.classList.toggle('is-listening', isListening);

    if (voiceBarEl) {
      voiceBarEl.style.setProperty('--voice-scale', (0.15 + smoothMouth * 0.85).toFixed(3));
      voiceBarEl.classList.toggle('active', smoothMouth > 0.04);
    }
  }

  function tick() {
    if (!mounted || renderPaused) {
      rafId = null;
      return;
    }

    smoothMouth += (targetMouth - smoothMouth) * 0.36;
    if (Math.abs(targetMouth - smoothMouth) < 0.004) {
      smoothMouth = targetMouth;
    }

    smoothGaze.x += (targetGaze.x - smoothGaze.x) * 0.16;
    smoothGaze.y += (targetGaze.y - smoothGaze.y) * 0.16;

    applyVisualVars();

    const needsContinue =
      smoothMouth > 0.004 ||
      targetMouth > 0.004 ||
      Math.abs(targetGaze.x - smoothGaze.x) > 0.005 ||
      Math.abs(targetGaze.y - smoothGaze.y) > 0.005;

    if (needsContinue && typeof requestAnimationFrame === 'function') {
      rafId = requestAnimationFrame(tick);
    } else {
      rafId = null;
    }
  }

  function ensureTick() {
    if (!mounted || renderPaused) return;
    if (typeof requestAnimationFrame !== 'function') {
      smoothMouth = targetMouth;
      smoothGaze = { ...targetGaze };
      applyVisualVars();
      return;
    }
    if (rafId === null) {
      rafId = requestAnimationFrame(tick);
    }
  }

  function setRenderPaused(paused) {
    renderPaused = paused;
    if (paused) {
      if (rafId !== null && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(rafId);
      rafId = null;
    } else {
      ensureTick();
    }
  }

  function renderPoseDom(poseKey) {
    if (!mounted || !portraitBtn || !figureEl) return;
    const displayPose = isWatching ? 'soft' : normalizePose(poseKey);
    portraitBtn.dataset.pose = displayPose;
    portraitBtn.dataset.expression = currentExpression;
    portraitBtn.classList.toggle('is-watching', isWatching);
    portraitBtn.classList.toggle('is-listening', isListening);
    portraitBtn.classList.toggle('is-night', nightAmbience);

    const renderKey = customPhotoSource ? `custom:${customPhotoSource}` : displayPose;
    if (lastRenderedKey !== renderKey) {
      const prevKey = lastRenderedKey;
      if (customPhotoSource && typeof document !== 'undefined') {
        figureEl.innerHTML = '';
        const pic = document.createElement('picture');
        pic.className = 'stage-portrait-picture';
        pic.dataset.posePic = 'custom';
        const img = document.createElement('img');
        img.className = 'stage-portrait-img';
        img.alt = '角色立绘';
        img.decoding = 'async';
        img.src = customPhotoSource;
        pic.appendChild(img);
        figureEl.appendChild(pic);
      } else {
        figureEl.innerHTML = buildChibiPictureMarkup(displayPose);
      }
      portraitBtn.classList.remove('pose-pop');
      void portraitBtn.offsetWidth;
      portraitBtn.classList.add('pose-pop');
      lastRenderedKey = renderKey;
      if (prevKey !== null) {
        try {
          onPoseRendered(displayPose, prevKey);
        } catch {}
      }
    }
  }

  function handleClick() {
    triggerTapReaction();
    const activePose = currentPose || 'towel';
    try {
      onClickPortrait(activePose, customPhotoSource);
    } catch {}
  }

  function mount(container) {
    containerEl = container || null;
    mounted = true;
    lastRenderedKey = null;

    if (!containerEl || typeof document === 'undefined') {
      return { ok: true, headless: true, statusMessage: 'Q版 2.5D 舞台就绪' };
    }

    containerEl.innerHTML = `
      <div class="chibi25d-stage" data-role="chibi25d-stage">
        <button
          type="button"
          class="stage-portrait-slot chibi25d-portrait"
          data-slot="xiaotao-portrait"
          data-pose="${currentPose}"
          aria-label="查看小涛当前立绘"
          title="点击查看大图"
        >
          <span class="chibi25d-aura" aria-hidden="true"></span>
          <span class="chibi25d-figure" data-role="chibi25d-figure"></span>
          <span class="chibi25d-voice-ring" data-role="chibi25d-voice-ring" aria-hidden="true"></span>
        </button>
      </div>
    `;

    portraitBtn = containerEl.querySelector('[data-slot="xiaotao-portrait"]');
    figureEl = containerEl.querySelector('[data-role="chibi25d-figure"]');
    voiceBarEl = containerEl.querySelector('[data-role="chibi25d-voice-ring"]');
    portraitBtn?.addEventListener('click', handleClick);

    renderPoseDom(currentPose);
    applyVisualVars();

    return { ok: true, statusMessage: 'Q版 2.5D 立绘律动' };
  }

  function setPose(poseId) {
    currentPose = normalizePose(poseId);
    renderPoseDom(currentPose);
  }

  function setExpression(exprId) {
    currentExpression = typeof exprId === 'string' && exprId ? exprId : 'neutral';
    if (portraitBtn) {
      portraitBtn.dataset.expression = currentExpression;
    }
  }

  function setMouthOpen(value0to1) {
    targetMouth = clamp(value0to1, 0, 1);
    if (targetMouth === 0) {
      smoothMouth = 0;
      applyVisualVars();
    } else {
      ensureTick();
    }
  }

  function setVisemes(visemes = {}) {
    const open = visemes && typeof visemes === 'object' ? visemes.open : visemes;
    setMouthOpen(open ?? 0);
  }

  function setGaze(coords = {}) {
    targetGaze = {
      x: clamp(coords?.x ?? 0, -1, 1),
      y: clamp(coords?.y ?? 0, -1, 1)
    };
    ensureTick();
  }

  function playMotion(actionId) {
    const mapped = mapActionToPose(actionId);
    setPose(mapped);
    if (portraitBtn && actionId) {
      portraitBtn.dataset.motion = actionId;
    }
  }

  function setWatching(flag) {
    isWatching = Boolean(flag);
    renderPoseDom(currentPose);
  }

  function setNightAmbience(enabled) {
    nightAmbience = Boolean(enabled);
    if (portraitBtn) {
      portraitBtn.classList.toggle('is-night', nightAmbience);
    }
  }

  function setPhotoSource(src) {
    const isBlobLike =
      src && typeof src === 'object' && typeof Blob !== 'undefined' && src instanceof Blob;
    if (isBlobLike) {
      revokeOwnedBlobUrl();
      if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
        ownedBlobUrl = URL.createObjectURL(src);
        customPhotoSource = ownedBlobUrl;
      } else {
        customPhotoSource = null;
      }
    } else if (typeof src === 'string' && src.trim() && !DEFAULT_XIAOTAO_ASSET_RE.test(src.trim())) {
      revokeOwnedBlobUrl();
      customPhotoSource = src.trim();
    } else {
      revokeOwnedBlobUrl();
      customPhotoSource = null;
    }
    if (mounted) {
      renderPoseDom(currentPose);
    }
    return { ok: true, photoSource: customPhotoSource };
  }

  function setListening(flag) {
    isListening = Boolean(flag);
    applyVisualVars();
  }

  function triggerTapReaction() {
    if (!portraitBtn) return;
    portraitBtn.classList.remove('pose-pop');
    void portraitBtn.offsetWidth;
    portraitBtn.classList.add('pose-pop');
  }

  function captureSnapshot({ width = 720, height = 720, mimeType = 'image/png', quality = 0.92 } = {}) {
    if (!mounted || typeof document === 'undefined') {
      return { ok: false, reason: 'not_mounted', dataUrl: '' };
    }
    const img = figureEl?.querySelector?.('img');
    const iw = img?.naturalWidth || img?.width || 0;
    const ih = img?.naturalHeight || img?.height || 0;
    if (!img || !img.complete || iw <= 0 || ih <= 0) {
      return { ok: false, reason: 'image_not_ready', dataUrl: '' };
    }
    const outW = Math.max(64, Math.min(2048, Math.round(Number(width) || 720)));
    const outH = Math.max(64, Math.min(2048, Math.round(Number(height) || 720)));
    try {
      const off = document.createElement('canvas');
      off.width = outW;
      off.height = outH;
      const octx = off.getContext('2d');
      if (!octx) return { ok: false, reason: 'canvas_2d_unavailable', dataUrl: '' };
      octx.fillStyle = nightAmbience ? '#17191E' : '#ECE9E2';
      octx.fillRect(0, 0, outW, outH);
      octx.imageSmoothingEnabled = true;
      octx.imageSmoothingQuality = 'high';

      const canvasAspect = outW / outH;
      const imgAspect = iw / ih;
      let sx = 0;
      let sy = 0;
      let sw = iw;
      let sh = ih;
      if (imgAspect > canvasAspect) {
        sw = ih * canvasAspect;
        sx = (iw - sw) * 0.5;
      } else {
        sh = iw / canvasAspect;
        const maxShift = Math.max(0, (ih - sh) * 0.5);
        sy = Math.max(0, (ih - sh) * 0.5 - Math.min(maxShift, (ih - sh) * 0.16));
      }
      octx.drawImage(img, sx, sy, sw, sh, 0, 0, outW, outH);
      const dataUrl = off.toDataURL(mimeType, quality);
      if (typeof dataUrl === 'string' && dataUrl.startsWith('data:image/')) {
        return { ok: true, dataUrl, width: outW, height: outH, mimeType, renderer: 'chibi25d' };
      }
    } catch {
      return { ok: false, reason: 'capture_failed', dataUrl: '' };
    }
    return { ok: false, reason: 'capture_failed', dataUrl: '' };
  }

  function getPortraitSlot() {
    return portraitBtn;
  }

  function getState() {
    return {
      type: 'chibi25d',
      mounted,
      pose: currentPose,
      expression: currentExpression,
      photoSource: customPhotoSource,
      isListening,
      isWatching,
      nightAmbience
    };
  }

  function dispose() {
    mounted = false;
    if (rafId !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(rafId);
    }
    rafId = null;
    portraitBtn?.removeEventListener('click', handleClick);
    if (containerEl) {
      containerEl.innerHTML = '';
    }
    revokeOwnedBlobUrl();
    containerEl = null;
    portraitBtn = null;
    figureEl = null;
    voiceBarEl = null;
    lastRenderedKey = null;
    targetMouth = 0;
    smoothMouth = 0;
  }

  return {
    type: 'chibi25d',
    mount,
    setRenderPaused,
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setListening,
    setNightAmbience,
    setPhotoSource,
    triggerTapReaction,
    captureSnapshot,
    getPortraitSlot,
    getState,
    dispose
  };
}
