// Tier 1 AvatarDriver: 2.5D Enhanced Chibi Portrait Stage.
// Reuses the 3 official Q-version Xiaotao portraits (idle / towel / soft) with
// 60fps GPU-accelerated audio amplitude bounce, warm glow aura, gentle breathing,
// micro-gaze parallax, and click-to-zoom support. Zero external CDN dependencies.

import { STAGE_POSES } from '../config/scenes.js';
import { clamp, mapActionToPose, normalizePose } from './avatarDriver.js';

const POSE_ORDER = Object.freeze(['idle', 'towel', 'soft']);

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

  let currentPose = 'towel';
  let lastRenderedPose = null;
  let currentExpression = 'proud';
  let targetMouth = 0;
  let smoothMouth = 0;
  let targetGaze = { x: 0, y: 0 };
  let smoothGaze = { x: 0, y: 0 };
  let isWatching = false;
  let nightAmbience = false;
  let rafId = null;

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
    const scale = 1 + smoothMouth * 0.055;
    const tiltDeg = smoothGaze.x * 3.2;
    const shiftX = smoothGaze.x * 2.4;
    const shiftY = smoothGaze.y * 1.8 + bounceY;

    figureEl.style.transform = `translate3d(${shiftX.toFixed(2)}px, ${shiftY.toFixed(2)}px, 0) scale(${scale.toFixed(3)}) rotate(${tiltDeg.toFixed(2)}deg)`;
    portraitBtn.style.setProperty('--audio-level', smoothMouth.toFixed(3));
    portraitBtn.classList.toggle('is-speaking', smoothMouth > 0.04);

    if (voiceBarEl) {
      voiceBarEl.style.setProperty('--voice-scale', (0.15 + smoothMouth * 0.85).toFixed(3));
      voiceBarEl.classList.toggle('active', smoothMouth > 0.04);
    }
  }

  function tick() {
    if (!mounted) {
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
    if (!mounted) return;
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

  function renderPoseDom(poseKey) {
    if (!mounted || !portraitBtn || !figureEl) return;
    const displayPose = isWatching ? 'soft' : normalizePose(poseKey);
    portraitBtn.dataset.pose = displayPose;
    portraitBtn.dataset.expression = currentExpression;
    portraitBtn.classList.toggle('is-watching', isWatching);
    portraitBtn.classList.toggle('is-night', nightAmbience);

    if (lastRenderedPose !== displayPose) {
      const prevPose = lastRenderedPose;
      figureEl.innerHTML = buildChibiPictureMarkup(displayPose);
      portraitBtn.classList.remove('pose-pop');
      void portraitBtn.offsetWidth;
      portraitBtn.classList.add('pose-pop');
      lastRenderedPose = displayPose;
      if (prevPose !== null) {
        try {
          onPoseRendered(displayPose, prevPose);
        } catch {}
      }
    }
  }

  function handleClick() {
    const activePose = lastRenderedPose || currentPose || 'towel';
    try {
      onClickPortrait(activePose);
    } catch {}
  }

  function mount(container) {
    containerEl = container || null;
    mounted = true;
    lastRenderedPose = null;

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

  function getPortraitSlot() {
    return portraitBtn;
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
    containerEl = null;
    portraitBtn = null;
    figureEl = null;
    voiceBarEl = null;
    lastRenderedPose = null;
    targetMouth = 0;
    smoothMouth = 0;
  }

  return {
    type: 'chibi25d',
    mount,
    setPose,
    setExpression,
    setMouthOpen,
    setVisemes,
    setGaze,
    playMotion,
    setWatching,
    setNightAmbience,
    getPortraitSlot,
    dispose
  };
}
