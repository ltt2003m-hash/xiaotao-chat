// Minimal compact stage view for Episode 1 (雨夜归家).
// Renders the 3-pose Xiaotao card (with reserved H3 portrait slot),
// catchupHint banner, and two lightweight toggles (night ambience & local draft watch).

import { STAGE_POSES } from '../config/scenes.js';

const POSE_META = Object.freeze({
  idle: { short: '待机', icon: '灯', code: 'IDLE' },
  towel: { short: '递毛巾', icon: '巾', code: 'TOWEL' },
  soft: { short: '轻声', icon: '听', code: 'SOFT' }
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

  container.innerHTML = `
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
        aria-label="小涛状态立绘预留位"
      >
        <span class="stage-portrait-icon" data-role="portrait-icon">巾</span>
        <span class="stage-portrait-code" data-role="portrait-code">TOWEL</span>
      </div>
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
      <span>慢慢说，我在听</span>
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
    portraitIcon: container.querySelector('[data-role="portrait-icon"]'),
    portraitCode: container.querySelector('[data-role="portrait-code"]'),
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

    els.sceneTitle.textContent = currentState.sceneTitle || '第一集 · 雨夜归家';
    els.nightToggle.setAttribute('aria-pressed', String(Boolean(currentState.nightAmbience)));
    els.watchToggle.setAttribute('aria-pressed', String(Boolean(currentState.draftWatchEnabled)));

    els.stageCard.dataset.pose = displayPoseKey;
    els.stageCard.classList.toggle('is-watching', showWatch);

    els.portraitSlot.dataset.pose = displayPoseKey;
    els.portraitIcon.textContent = displayMeta.icon;
    els.portraitCode.textContent = displayMeta.code;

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
