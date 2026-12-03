// Compact stage view for Episode 1 (雨夜归家) — H3 Route A upgrade.
// Renders official 3-pose Q-version Xiaotao portraits (idle / towel / soft) with
// GPU-accelerated gentle breathing, opt-in rain audio toggle (default muted),
// night ambience toggle, local draft watch, and next-open catchup note card.

import { STAGE_POSES } from '../config/scenes.js';

const POSE_SHORT = Object.freeze({
  idle: '待机',
  towel: '递毛巾',
  soft: '轻声'
});

const POSE_ORDER = Object.freeze(['idle', 'towel', 'soft']);

function buildPortraitMarkup(poseKey) {
  const pose = STAGE_POSES[poseKey] || STAGE_POSES.idle;
  const alt = `小涛 · ${pose.label}`;
  return `<picture class="stage-portrait-picture" data-pose-pic="${poseKey}">
    <source srcset="${pose.imageWebp}" type="image/webp" />
    <img class="stage-portrait-img" src="${pose.imageJpg}" alt="${alt}" width="56" height="56" decoding="async" />
  </picture>`;
}

export function createStageView({
  container,
  onToggleNightAmbience = () => {},
  onToggleRainAudio = () => {},
  onToggleDraftWatch = () => {},
  onPoseRendered = () => {},
  onSaveWeatherCity = () => {}
} = {}) {
  if (!container) {
    throw new Error('createStageView requires a container element');
  }

  let currentState = {
    sceneTitle: '第一集 · 雨夜归家',
    pose: 'towel',
    nightAmbience: false,
    rainAudioEnabled: false,
    draftWatchEnabled: true,
    isWatchingDraft: false,
    catchupCard: null, // { id, tag, actionBeat, noteText, weatherBadge } or legacy string via catchupHint
    catchupDismissed: false,
    weatherCity: ''
  };

  let lastRenderedPose = null;
  let cityFormOpen = false;
  let portraitZoomOpen = false;

  // Preload all 3 pose portraits so switching has zero flicker on mobile
  if (typeof Image !== 'undefined') {
    for (const key of POSE_ORDER) {
      const preload = new Image();
      preload.src = STAGE_POSES[key].imageWebp;
    }
  }

  container.innerHTML = `
    <div class="stage-rain-layer" aria-hidden="true"></div>
    <div class="stage-top">
      <div class="stage-scene-tag" data-role="scene-title"></div>
      <div class="stage-toggles">
        <button type="button" class="pill-toggle" data-role="rain-toggle" aria-pressed="false" title="点击开启或关闭窗外轻雨与交互短音效（默认静音）">
          <span class="pill-dot" aria-hidden="true"></span>
          <span>轻雨声</span>
        </button>
        <button type="button" class="pill-toggle" data-role="night-toggle" aria-pressed="false">
          <span class="pill-dot" aria-hidden="true"></span>
          <span>暖灯夜雨</span>
        </button>
        <button type="button" class="pill-toggle" data-role="watch-toggle" aria-pressed="true">
          <span class="pill-dot" aria-hidden="true"></span>
          <span>轻注视</span>
        </button>
      </div>
    </div>
    <div class="stage-card" data-role="stage-card" data-pose="towel">
      <button
        type="button"
        class="stage-portrait-slot"
        data-slot="xiaotao-portrait"
        data-pose="towel"
        aria-label="查看小涛当前立绘"
        title="点击查看大图"
      ></button>
      <div class="stage-info">
        <div class="stage-pose-row">
          <span class="stage-pose-badge" data-role="pose-label"></span>
          <div class="stage-pose-dots" data-role="pose-dots" aria-hidden="true">
            ${POSE_ORDER.map((id) => `<span class="pose-chip" data-pose-chip="${id}">${POSE_SHORT[id]}</span>`).join('')}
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
      <div class="stage-catchup-main">
        <div class="stage-catchup-head">
          <span class="stage-catchup-tag" data-role="catchup-tag">玄关小纸条</span>
          <span class="stage-catchup-weather hidden" data-role="catchup-weather"></span>
          <button type="button" class="stage-city-btn" data-role="city-btn">城市天气</button>
        </div>
        <div class="stage-catchup-beat hidden" data-role="catchup-beat"></div>
        <div class="stage-catchup-text" data-role="catchup-text"></div>
        <form class="stage-city-form hidden" data-role="city-form">
          <input
            type="text"
            class="stage-city-input"
            data-role="city-input"
            placeholder="可选填城市名（如 上海），留空关闭"
            maxlength="24"
            autocomplete="off"
          />
          <button type="submit" class="stage-city-save">保存</button>
        </form>
      </div>
      <button type="button" class="stage-catchup-close" data-role="catchup-close" aria-label="收起纸条">×</button>
    </div>
    <div class="portrait-zoom-backdrop hidden" data-role="portrait-zoom" role="dialog" aria-modal="true" aria-label="小涛立绘大图">
      <div class="portrait-zoom-card">
        <div class="portrait-zoom-img-wrap" data-role="portrait-zoom-img"></div>
        <div class="portrait-zoom-caption" data-role="portrait-zoom-caption"></div>
      </div>
    </div>
  `;

  const els = {
    sceneTitle: container.querySelector('[data-role="scene-title"]'),
    rainToggle: container.querySelector('[data-role="rain-toggle"]'),
    nightToggle: container.querySelector('[data-role="night-toggle"]'),
    watchToggle: container.querySelector('[data-role="watch-toggle"]'),
    stageCard: container.querySelector('[data-role="stage-card"]'),
    portraitSlot: container.querySelector('[data-slot="xiaotao-portrait"]'),
    poseLabel: container.querySelector('[data-role="pose-label"]'),
    poseCaption: container.querySelector('[data-role="pose-caption"]'),
    poseChips: Array.from(container.querySelectorAll('[data-pose-chip]')),
    watchLine: container.querySelector('[data-role="watch-line"]'),
    catchupBox: container.querySelector('[data-role="catchup-box"]'),
    catchupTag: container.querySelector('[data-role="catchup-tag"]'),
    catchupWeather: container.querySelector('[data-role="catchup-weather"]'),
    catchupBeat: container.querySelector('[data-role="catchup-beat"]'),
    catchupText: container.querySelector('[data-role="catchup-text"]'),
    catchupClose: container.querySelector('[data-role="catchup-close"]'),
    cityBtn: container.querySelector('[data-role="city-btn"]'),
    cityForm: container.querySelector('[data-role="city-form"]'),
    cityInput: container.querySelector('[data-role="city-input"]'),
    portraitZoom: container.querySelector('[data-role="portrait-zoom"]'),
    portraitZoomImg: container.querySelector('[data-role="portrait-zoom-img"]'),
    portraitZoomCaption: container.querySelector('[data-role="portrait-zoom-caption"]')
  };

  function applyAmbience(enabled) {
    if (typeof document === 'undefined' || !document.documentElement) return;
    if (enabled) {
      document.documentElement.dataset.ambience = 'night';
    } else {
      delete document.documentElement.dataset.ambience;
    }
  }

  function renderPortraitZoom(poseKey, poseInfo) {
    if (!portraitZoomOpen) return;
    els.portraitZoomImg.innerHTML = buildPortraitMarkup(poseKey);
    els.portraitZoomCaption.textContent = `${poseInfo.label} · ${poseInfo.caption}`;
  }

  function render() {
    const poseKey = Object.prototype.hasOwnProperty.call(STAGE_POSES, currentState.pose)
      ? currentState.pose
      : 'idle';
    const poseInfo = STAGE_POSES[poseKey];

    const showWatch = Boolean(currentState.draftWatchEnabled && currentState.isWatchingDraft);
    const displayPoseKey = showWatch ? 'soft' : poseKey;
    const displayPoseInfo = STAGE_POSES[displayPoseKey] || poseInfo;

    els.sceneTitle.textContent = currentState.nightAmbience
      ? `${currentState.sceneTitle || '第一集 · 雨夜归家'} · 暖灯夜雨`
      : (currentState.sceneTitle || '第一集 · 雨夜归家');

    els.rainToggle.setAttribute('aria-pressed', String(Boolean(currentState.rainAudioEnabled)));
    els.nightToggle.setAttribute('aria-pressed', String(Boolean(currentState.nightAmbience)));
    els.watchToggle.setAttribute('aria-pressed', String(Boolean(currentState.draftWatchEnabled)));

    els.stageCard.dataset.pose = displayPoseKey;
    els.stageCard.classList.toggle('is-watching', showWatch);

    if (lastRenderedPose !== displayPoseKey) {
      const prevPose = lastRenderedPose;
      els.portraitSlot.dataset.pose = displayPoseKey;
      els.portraitSlot.innerHTML = buildPortraitMarkup(displayPoseKey);
      els.stageCard.classList.remove('pose-pop');
      void els.stageCard.offsetWidth;
      els.stageCard.classList.add('pose-pop');
      lastRenderedPose = displayPoseKey;
      if (prevPose !== null) {
        onPoseRendered(displayPoseKey, prevPose);
      }
    }

    if (portraitZoomOpen) {
      renderPortraitZoom(displayPoseKey, displayPoseInfo);
    }

    els.poseLabel.textContent = showWatch ? '轻声注视 · 等你开口' : poseInfo.label;
    els.poseCaption.textContent = showWatch
      ? '不急，写完想说的话再发给我就好（草稿仅留在本机）。'
      : poseInfo.caption;

    for (const chip of els.poseChips) {
      chip.classList.toggle('active', chip.dataset.poseChip === displayPoseKey);
    }

    els.watchLine.classList.toggle('hidden', !showWatch);

    const card = currentState.catchupCard;
    const hasCatchup = Boolean(card && card.noteText && !currentState.catchupDismissed);
    els.catchupBox.classList.toggle('hidden', !hasCatchup);
    if (hasCatchup) {
      els.catchupTag.textContent = card.tag || '玄关小纸条';
      if (card.weatherBadge) {
        els.catchupWeather.textContent = card.weatherBadge;
        els.catchupWeather.classList.remove('hidden');
      } else {
        els.catchupWeather.textContent = '';
        els.catchupWeather.classList.add('hidden');
      }
      if (card.actionBeat) {
        els.catchupBeat.textContent = card.actionBeat;
        els.catchupBeat.classList.remove('hidden');
      } else {
        els.catchupBeat.textContent = '';
        els.catchupBeat.classList.add('hidden');
      }
      els.catchupText.textContent = card.noteText;
      els.cityBtn.textContent = currentState.weatherCity ? `城市：${currentState.weatherCity}` : '可选天气';
      els.cityForm.classList.toggle('hidden', !cityFormOpen);
      if (cityFormOpen && document.activeElement !== els.cityInput) {
        els.cityInput.value = currentState.weatherCity || '';
      }
    }

    applyAmbience(Boolean(currentState.nightAmbience));
  }

  els.rainToggle.addEventListener('click', () => {
    onToggleRainAudio(!currentState.rainAudioEnabled);
  });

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
    cityFormOpen = false;
    render();
  });

  els.cityBtn.addEventListener('click', () => {
    cityFormOpen = !cityFormOpen;
    render();
    if (cityFormOpen) {
      els.cityInput.value = currentState.weatherCity || '';
      els.cityInput.focus();
    }
  });

  els.cityForm.addEventListener('submit', (e) => {
    e.preventDefault();
    const city = els.cityInput.value.trim();
    cityFormOpen = false;
    currentState.weatherCity = city;
    render();
    onSaveWeatherCity(city);
  });

  els.portraitSlot.addEventListener('click', () => {
    portraitZoomOpen = true;
    const poseKey = lastRenderedPose || currentState.pose || 'towel';
    renderPortraitZoom(poseKey, STAGE_POSES[poseKey] || STAGE_POSES.towel);
    els.portraitZoom.classList.remove('hidden');
  });

  els.portraitZoom.addEventListener('click', () => {
    portraitZoomOpen = false;
    els.portraitZoom.classList.add('hidden');
  });

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && portraitZoomOpen) {
        portraitZoomOpen = false;
        els.portraitZoom.classList.add('hidden');
      }
    });
  }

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
    if (typeof patch.rainAudioEnabled === 'boolean') {
      currentState.rainAudioEnabled = patch.rainAudioEnabled;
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
    if (typeof patch.weatherCity === 'string') {
      currentState.weatherCity = patch.weatherCity;
    }
    if ('catchupCard' in patch) {
      currentState.catchupCard = patch.catchupCard || null;
      currentState.catchupDismissed = false;
    } else if ('catchupHint' in patch) {
      currentState.catchupCard = patch.catchupHint
        ? {
            id: 'legacy_hint',
            tag: '玄关小纸条',
            actionBeat: '',
            noteText: patch.catchupHint,
            weatherBadge: null
          }
        : null;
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
