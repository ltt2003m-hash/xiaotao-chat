// Minimal compact stage view for Episode 1 (雨夜归家).
// Renders the 3-pose Xiaotao card (with reserved H3 portrait slot),
// catchupHint banner, and two lightweight toggles (night ambience & local draft watch).

import { STAGE_POSES } from '../config/scenes.js';

const POSE_META = Object.freeze({
  idle: {
    short: '待机',
    code: 'IDLE',
    svg: `<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
      <circle cx="32" cy="30" r="18" fill="#f7dec8" stroke="#3a2f27" stroke-width="2.2"/>
      <path d="M14 27c2-11 10-16 18-16s16 5 18 16c-5-4-11-5-18-5s-13 1-18 5z" fill="#2b2623"/>
      <circle cx="25" cy="31" r="2.2" fill="#2b2623"/>
      <circle cx="39" cy="31" r="2.2" fill="#2b2623"/>
      <path d="M27 38c3 2 7 2 10 0" fill="none" stroke="#3a2f27" stroke-width="2" stroke-linecap="round"/>
      <path d="M18 56c2-7 8-10 14-10s12 3 14 10" fill="#d9cfc2" stroke="#3a2f27" stroke-width="2"/>
      <circle cx="51" cy="14" r="4" fill="#f5c469" opacity="0.9"/>
    </svg>`
  },
  towel: {
    short: '递毛巾',
    code: 'TOWEL',
    svg: `<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
      <circle cx="30" cy="30" r="18" fill="#f7dec8" stroke="#3a2f27" stroke-width="2.2"/>
      <path d="M12 27c2-11 10-16 18-16s16 5 18 16c-5-4-11-5-18-5s-13 1-18 5z" fill="#2b2623"/>
      <path d="M20 27l6 2M40 27l-6 2" stroke="#2b2623" stroke-width="2.2" stroke-linecap="round"/>
      <circle cx="24" cy="32" r="2.1" fill="#2b2623"/>
      <circle cx="36" cy="32" r="2.1" fill="#2b2623"/>
      <path d="M26 39c3-1.5 5-1.5 8 0" fill="none" stroke="#3a2f27" stroke-width="2" stroke-linecap="round"/>
      <ellipse cx="19" cy="35" rx="2.6" ry="1.4" fill="#e88a78" opacity="0.55"/>
      <ellipse cx="41" cy="35" rx="2.6" ry="1.4" fill="#e88a78" opacity="0.55"/>
      <rect x="40" y="39" width="16" height="14" rx="4" fill="#fffaf2" stroke="#8a6d4b" stroke-width="2"/>
      <path d="M44 44h8M44 48h6" stroke="#c8ab84" stroke-width="1.8" stroke-linecap="round"/>
      <path d="M16 56c2-7 8-10 14-10s10 2 12 7" fill="#d9cfc2" stroke="#3a2f27" stroke-width="2"/>
    </svg>`
  },
  soft: {
    short: '放低声音',
    code: 'SOFT',
    svg: `<svg viewBox="0 0 64 64" width="44" height="44" aria-hidden="true">
      <circle cx="32" cy="31" r="18" fill="#f7dec8" stroke="#3a2f27" stroke-width="2.2"/>
      <path d="M14 28c2-11 10-16 18-16s16 5 18 16c-5-4-11-5-18-5s-13 1-18 5z" fill="#2b2623"/>
      <path d="M22 32c1.8-1.8 4.2-1.8 6 0M36 32c1.8-1.8 4.2-1.8 6 0" fill="none" stroke="#2b2623" stroke-width="2.2" stroke-linecap="round"/>
      <path d="M28 39c2.5 1.8 5.5 1.8 8 0" fill="none" stroke="#3a2f27" stroke-width="2" stroke-linecap="round"/>
      <ellipse cx="21" cy="36" rx="3" ry="1.6" fill="#e88a78" opacity="0.65"/>
      <ellipse cx="43" cy="36" rx="3" ry="1.6" fill="#e88a78" opacity="0.65"/>
      <path d="M18 56c2-7 8-10 14-10s12 3 14 10" fill="#d9cfc2" stroke="#3a2f27" stroke-width="2"/>
      <path d="M51 22c2 2 2 5 0 7M55 19c3 3.5 3 9.5 0 13" fill="none" stroke="#d99a5b" stroke-width="1.8" stroke-linecap="round"/>
    </svg>`
  }
});

const POSE_ORDER = Object.freeze(['idle', 'towel', 'soft']);

export function createStageView({
  container,
  onToggleNightAmbience = () => {},
  onToggleDraftWatch = () => {}
} = {}) {
  if (!container) {
    throw new Error('createStageView requires a container element');
  }

  let currentState = {
    sceneTitle: '第一集 · 雨夜归家',
    pose: 'towel',
    nightAmbience: false,
    draftWatchEnabled: true,
    isWatchingDraft: false,
    catchupHint: null,
    catchupDismissed: false
  };

  let lastRenderedPose = null;

  container.innerHTML = `
    <div class="stage-rain-layer" aria-hidden="true"></div>
    <div class="stage-top">
      <div class="stage-scene-tag" data-role="scene-title"></div>
      <div class="stage-toggles">
        <button type="button" class="pill-toggle" data-role="night-toggle" aria-pressed="false">
          <span class="pill-dot" aria-hidden="true"></span>
          <span>夜间暖氛围</span>
        </button>
        <button type="button" class="pill-toggle" data-role="watch-toggle" aria-pressed="true">
          <span class="pill-dot" aria-hidden="true"></span>
          <span>输入轻注视</span>
        </button>
      </div>
    </div>
    <div class="stage-card" data-role="stage-card" data-pose="towel">
      <div
        class="stage-portrait-slot"
        data-slot="xiaotao-portrait"
        data-pose="towel"
        aria-label="小涛状态立绘"
      ></div>
      <div class="stage-info">
        <div class="stage-pose-row">
          <span class="stage-pose-badge" data-role="pose-label"></span>
          <div class="stage-pose-dots" data-role="pose-dots" aria-hidden="true">
            ${POSE_ORDER.map((id) => `<span class="pose-chip" data-pose-chip="${id}">${POSE_META[id].short}</span>`).join('')}
          </div>
        </div>
        <div class="stage-caption" data-role="pose-caption"></div>
      </div>
    </div>
    <div class="stage-watch-line hidden" data-role="watch-line" aria-live="polite">
      <span class="stage-watch-dot" aria-hidden="true"></span>
      <span>小涛正看着你：慢慢说，我在听（草稿仅留本机）</span>
    </div>
    <div class="stage-catchup hidden" data-role="catchup-box">
      <span data-role="catchup-text"></span>
      <button type="button" class="stage-catchup-close" data-role="catchup-close" aria-label="关闭提示">×</button>
    </div>
  `;

  const els = {
    sceneTitle: container.querySelector('[data-role="scene-title"]'),
    nightToggle: container.querySelector('[data-role="night-toggle"]'),
    watchToggle: container.querySelector('[data-role="watch-toggle"]'),
    stageCard: container.querySelector('[data-role="stage-card"]'),
    portraitSlot: container.querySelector('[data-slot="xiaotao-portrait"]'),
    poseLabel: container.querySelector('[data-role="pose-label"]'),
    poseCaption: container.querySelector('[data-role="pose-caption"]'),
    poseChips: Array.from(container.querySelectorAll('[data-pose-chip]')),
    watchLine: container.querySelector('[data-role="watch-line"]'),
    catchupBox: container.querySelector('[data-role="catchup-box"]'),
    catchupText: container.querySelector('[data-role="catchup-text"]'),
    catchupClose: container.querySelector('[data-role="catchup-close"]')
  };

  function applyAmbience(enabled) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    if (enabled) {
      document.documentElement.dataset.ambience = 'night';
    } else {
      delete document.documentElement.dataset.ambience;
    }
  }

  function render() {
    const poseKey = Object.prototype.hasOwnProperty.call(STAGE_POSES, currentState.pose)
      ? currentState.pose
      : 'idle';
    const poseInfo = STAGE_POSES[poseKey];
    const meta = POSE_META[poseKey] || POSE_META.idle;

    const showWatch = Boolean(currentState.draftWatchEnabled && currentState.isWatchingDraft);
    const displayPoseKey = showWatch ? 'soft' : poseKey;
    const displayMeta = POSE_META[displayPoseKey] || meta;

    els.sceneTitle.textContent = currentState.nightAmbience
      ? `${currentState.sceneTitle || '第一集 · 雨夜归家'} · 暖灯夜雨`
      : (currentState.sceneTitle || '第一集 · 雨夜归家');
    els.nightToggle.setAttribute('aria-pressed', String(Boolean(currentState.nightAmbience)));
    els.watchToggle.setAttribute('aria-pressed', String(Boolean(currentState.draftWatchEnabled)));

    els.stageCard.dataset.pose = displayPoseKey;
    els.stageCard.classList.toggle('is-watching', showWatch);

    if (lastRenderedPose !== displayPoseKey) {
      els.portraitSlot.dataset.pose = displayPoseKey;
      els.portraitSlot.innerHTML = displayMeta.svg;
      els.stageCard.classList.remove('pose-pop');
      void els.stageCard.offsetWidth;
      els.stageCard.classList.add('pose-pop');
      lastRenderedPose = displayPoseKey;
    }

    els.poseLabel.textContent = showWatch ? '轻声注视 · 等你开口' : poseInfo.label;
    els.poseCaption.textContent = showWatch
      ? '不急，写完想说的话再发给我就好（草稿仅留在本机）。'
      : poseInfo.caption;

    for (const chip of els.poseChips) {
      chip.classList.toggle('active', chip.dataset.poseChip === displayPoseKey);
    }

    els.watchLine.classList.toggle('hidden', !showWatch);

    const hasCatchup = Boolean(currentState.catchupHint && !currentState.catchupDismissed);
    els.catchupBox.classList.toggle('hidden', !hasCatchup);
    if (hasCatchup) {
      els.catchupText.textContent = currentState.catchupHint;
    }

    applyAmbience(Boolean(currentState.nightAmbience));
  }

  els.nightToggle.addEventListener('click', () => {
    onToggleNightAmbience(!currentState.nightAmbience);
  });

  els.watchToggle.addEventListener('click', () => {
    const next = !currentState.draftWatchEnabled;
    if (!next) {
      currentState.isWatchingDraft = false;
    }
    onToggleDraftWatch(next);
  });

  els.catchupClose.addEventListener('click', () => {
    currentState.catchupDismissed = true;
    render();
  });

  function update(patch = {}) {
    if (typeof patch.sceneTitle === 'string') {
      currentState.sceneTitle = patch.sceneTitle;
    }
    if (typeof patch.pose === 'string') {
      currentState.pose = patch.pose;
    }
    if (typeof patch.nightAmbience === 'boolean') {
      currentState.nightAmbience = patch.nightAmbience;
    }
    if (typeof patch.draftWatchEnabled === 'boolean') {
      currentState.draftWatchEnabled = patch.draftWatchEnabled;
      if (!patch.draftWatchEnabled) {
        currentState.isWatchingDraft = false;
      }
    }
    if (typeof patch.isWatchingDraft === 'boolean') {
      currentState.isWatchingDraft = patch.isWatchingDraft;
    }
    if ('catchupHint' in patch) {
      currentState.catchupHint = patch.catchupHint || null;
      currentState.catchupDismissed = false;
    }
    render();
  }

  function setDraftWatching(flag) {
    const next = Boolean(flag) && Boolean(currentState.draftWatchEnabled);
    if (currentState.isWatchingDraft === next) return;
    currentState.isWatchingDraft = next;
    render();
  }

  function getPortraitSlot() {
    return els.portraitSlot;
  }

  render();

  return {
    update,
    setDraftWatching,
    getPortraitSlot
  };
}
