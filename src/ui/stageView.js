// Embodied Stage View for Episode 1 (雨夜归家) — V3 Upgrade.
// Supports one-click switching between Tier 1 ("Q版 2.5D" with 60fps audio bounce/glow)
// and Tier 2 ("3D 具身(VRM)" with lazy-loaded Three.js + @pixiv/three-vrm, local .vrm drop/load,
// and automatic silent fallback to 2.5D on WebGL/network failure).
// Desktop >= 960px uses AIRI-inspired 2-column layout (embodied stage left + chat right).

import { STAGE_POSES } from '../config/scenes.js';
import { AVATAR_MODES, createAvatarDriverManager } from '../stage/avatarDriver.js';
import { buildChibiPictureMarkup, createChibi25dDriver } from '../stage/chibi25dDriver.js';
import { createVrmDriver } from '../stage/vrmDriver.js';

const POSE_SHORT = Object.freeze({
  idle: '待机',
  towel: '递毛巾',
  soft: '轻声'
});

const POSE_ORDER = Object.freeze(['idle', 'towel', 'soft']);

export function createStageView({
  container,
  onToggleNightAmbience = () => {},
  onToggleRainAudio = () => {},
  onToggleDraftWatch = () => {},
  onToggleVad = () => {},
  onPoseRendered = () => {},
  onSaveWeatherCity = () => {},
  onAvatarModeChange = () => {},
  onStageNotice = () => {}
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
    vadListening: false,
    avatarMode: AVATAR_MODES.CHIBI_25D,
    catchupCard: null,
    catchupDismissed: false,
    weatherCity: ''
  };

  let lastRenderedPose = null;
  let cityFormOpen = false;
  let portraitZoomOpen = false;
  let vrmStatusText = '';

  container.innerHTML = `
    <div class="stage-rain-layer" aria-hidden="true"></div>
    <div class="stage-top">
      <div class="stage-scene-tag" data-role="scene-title"></div>
      <div class="stage-toggles">
        <div class="stage-mode-switch" role="group" aria-label="舞台形态切换">
          <button type="button" class="mode-btn active" data-role="mode-25d" aria-pressed="true">Q版2.5D</button>
          <button type="button" class="mode-btn" data-role="mode-vrm" aria-pressed="false">3D具身</button>
        </div>
        <button type="button" class="pill-toggle" data-role="vad-toggle" aria-pressed="false" title="开启免按键连续通话：说话自动打断、停顿自动识别发送（默认关闭）">
          <span class="pill-dot" aria-hidden="true"></span>
          <span data-role="vad-toggle-label">免提通话</span>
        </button>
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

    <div class="stage-card" data-role="stage-card" data-pose="towel" data-avatar-mode="chibi25d">
      <div class="stage-avatar-host" data-role="avatar-host"></div>

      <div class="stage-vrm-overlay hidden" data-role="vrm-overlay">
        <div class="stage-vrm-status" data-role="vrm-status">3D 具身</div>
        <div class="stage-vrm-actions">
          <button type="button" class="vrm-load-btn" data-role="vrm-reset-btn" title="重置 3D 镜头视角">重置视角</button>
          <button type="button" class="vrm-load-btn" data-role="vrm-load-btn" title="载入本地 .vrm 模型文件，也可直接拖拽到画布">载入本地 .vrm</button>
          <input type="file" accept=".vrm" class="hidden" data-role="vrm-file-input" />
        </div>
      </div>

      <div class="stage-vrm-loading hidden" data-role="vrm-loading" aria-live="polite">
        <span class="vrm-spinner" aria-hidden="true"></span>
        <span data-role="vrm-loading-text">正在载入 3D 具身模型...</span>
      </div>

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
    mode25dBtn: container.querySelector('[data-role="mode-25d"]'),
    modeVrmBtn: container.querySelector('[data-role="mode-vrm"]'),
    vadToggle: container.querySelector('[data-role="vad-toggle"]'),
    rainToggle: container.querySelector('[data-role="rain-toggle"]'),
    nightToggle: container.querySelector('[data-role="night-toggle"]'),
    watchToggle: container.querySelector('[data-role="watch-toggle"]'),
    stageCard: container.querySelector('[data-role="stage-card"]'),
    avatarHost: container.querySelector('[data-role="avatar-host"]'),
    vrmOverlay: container.querySelector('[data-role="vrm-overlay"]'),
    vrmStatus: container.querySelector('[data-role="vrm-status"]'),
    vrmLoadBtn: container.querySelector('[data-role="vrm-load-btn"]'),
    vrmFileInput: container.querySelector('[data-role="vrm-file-input"]'),
    vrmLoading: container.querySelector('[data-role="vrm-loading"]'),
    vrmLoadingText: container.querySelector('[data-role="vrm-loading-text"]'),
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

  function renderPortraitZoom(poseKey, poseInfo) {
    if (!portraitZoomOpen) return;
    els.portraitZoomImg.innerHTML = buildChibiPictureMarkup(poseKey);
    els.portraitZoomCaption.textContent = `${poseInfo.label} · ${poseInfo.caption}`;
  }

  function openPortraitZoom(poseKey) {
    portraitZoomOpen = true;
    const key = Object.prototype.hasOwnProperty.call(STAGE_POSES, poseKey) ? poseKey : 'towel';
    renderPortraitZoom(key, STAGE_POSES[key] || STAGE_POSES.towel);
    els.portraitZoom.classList.remove('hidden');
  }

  const chibiDriver = createChibi25dDriver({
    onClickPortrait: (poseKey) => openPortraitZoom(poseKey),
    onPoseRendered: (nextPose, prevPose) => {
      onPoseRendered(nextPose, prevPose);
    }
  });

  const vrmDriver = createVrmDriver({
    onModelLoaded: ({ label }) => {
      vrmStatusText = `3D 具身 · ${label}`;
      if (els.vrmStatus) {
        els.vrmStatus.textContent = vrmStatusText;
      }
    }
  });

  const avatarManager = createAvatarDriverManager({
    drivers: {
      [AVATAR_MODES.CHIBI_25D]: chibiDriver,
      [AVATAR_MODES.VRM_3D]: vrmDriver
    },
    initialMode: AVATAR_MODES.CHIBI_25D,
    fallbackMode: AVATAR_MODES.CHIBI_25D,
    onModeChange: ({ mode }) => {
      currentState.avatarMode = mode;
      renderModeChrome();
      onAvatarModeChange(mode);
    },
    onStatusChange: ({ mode, status, message }) => {
      const isLoadingVrm = mode === AVATAR_MODES.VRM_3D && status === 'loading';
      els.vrmLoading?.classList.toggle('hidden', !isLoadingVrm);
      if (isLoadingVrm && els.vrmLoadingText) {
        els.vrmLoadingText.textContent = message || '正在载入 3D 具身模型...';
      }
      if (status === 'ready' && mode === AVATAR_MODES.VRM_3D && message && els.vrmStatus) {
        vrmStatusText = message;
        els.vrmStatus.textContent = message;
      }
    },
    onFallback: ({ userMessage }) => {
      currentState.avatarMode = AVATAR_MODES.CHIBI_25D;
      renderModeChrome();
      onStageNotice(userMessage || '3D 占位模型加载失败，已自动切回 Q 版立绘，也可直接导入本地 .vrm');
    }
  });

  function renderModeChrome() {
    const isVrm = currentState.avatarMode === AVATAR_MODES.VRM_3D;
    els.stageCard.dataset.avatarMode = currentState.avatarMode;
    container.dataset.avatarMode = currentState.avatarMode;

    els.mode25dBtn.classList.toggle('active', !isVrm);
    els.mode25dBtn.setAttribute('aria-pressed', String(!isVrm));
    els.modeVrmBtn.classList.toggle('active', isVrm);
    els.modeVrmBtn.setAttribute('aria-pressed', String(isVrm));

    els.vrmOverlay.classList.toggle('hidden', !isVrm);
    if (isVrm && els.vrmStatus) {
      els.vrmStatus.textContent = vrmStatusText || '3D 具身 · VRM';
    }
  }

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

    const showWatch = Boolean(currentState.draftWatchEnabled && currentState.isWatchingDraft);
    const displayPoseKey = showWatch ? 'soft' : poseKey;
    const displayPoseInfo = STAGE_POSES[displayPoseKey] || poseInfo;

    els.sceneTitle.textContent = currentState.nightAmbience
      ? `${currentState.sceneTitle || '第一集 · 雨夜归家'} · 暖灯夜雨`
      : (currentState.sceneTitle || '第一集 · 雨夜归家');

    els.vadToggle.setAttribute('aria-pressed', String(Boolean(currentState.vadListening)));
    els.vadToggle.classList.toggle('is-vad-active', Boolean(currentState.vadListening));
    els.rainToggle.setAttribute('aria-pressed', String(Boolean(currentState.rainAudioEnabled)));
    els.nightToggle.setAttribute('aria-pressed', String(Boolean(currentState.nightAmbience)));
    els.watchToggle.setAttribute('aria-pressed', String(Boolean(currentState.draftWatchEnabled)));

    els.stageCard.dataset.pose = displayPoseKey;
    els.stageCard.classList.toggle('is-watching', showWatch);

    renderModeChrome();

    avatarManager.setWatching(showWatch);
    avatarManager.setNightAmbience(Boolean(currentState.nightAmbience));
    avatarManager.setPose(poseKey);

    if (lastRenderedPose !== displayPoseKey) {
      const prevPose = lastRenderedPose;
      lastRenderedPose = displayPoseKey;
      if (prevPose !== null && currentState.avatarMode === AVATAR_MODES.VRM_3D) {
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
      if (cityFormOpen && typeof document !== 'undefined' && document.activeElement !== els.cityInput) {
        els.cityInput.value = currentState.weatherCity || '';
      }
    }

    applyAmbience(Boolean(currentState.nightAmbience));
  }

  async function setAvatarMode(mode) {
    const target = mode === AVATAR_MODES.VRM_3D ? AVATAR_MODES.VRM_3D : AVATAR_MODES.CHIBI_25D;
    currentState.avatarMode = target;
    renderModeChrome();
    const res = await avatarManager.setMode(target);
    if (res.ok && target === AVATAR_MODES.VRM_3D) {
      avatarManager.resize();
      onStageNotice('已切换到 3D 具身舞台（支持拖拽或点击导入本地 .vrm）');
    }
    return res;
  }

  async function handleVrmFile(file) {
    if (!file) return;
    if (file.name && !/\.vrm$/i.test(file.name)) {
      onStageNotice('请选择 .vrm 格式的 3D 模型文件');
      return;
    }
    currentState.avatarMode = AVATAR_MODES.VRM_3D;
    renderModeChrome();
    const res = await avatarManager.loadCustomVrm(file);
    if (res.ok) {
      onStageNotice(`已载入本地模型：${file.name || 'VRM'}`);
    } else {
      onStageNotice(res.userMessage || '本地 .vrm 载入失败');
    }
  }

  // Event bindings
  els.mode25dBtn.addEventListener('click', () => {
    setAvatarMode(AVATAR_MODES.CHIBI_25D).catch(() => {});
  });

  els.modeVrmBtn.addEventListener('click', () => {
    setAvatarMode(AVATAR_MODES.VRM_3D).catch(() => {});
  });

  els.vrmLoadBtn.addEventListener('click', () => {
    els.vrmFileInput.value = '';
    els.vrmFileInput.click();
  });

  els.vrmFileInput.addEventListener('change', (e) => {
    const file = e.target?.files?.[0];
    if (file) {
      handleVrmFile(file).catch(() => {});
    }
  });

  // Drag & drop local .vrm onto stageCard
  els.stageCard.addEventListener('dragover', (e) => {
    e.preventDefault();
    els.stageCard.classList.add('is-dragover');
  });
  els.stageCard.addEventListener('dragleave', () => {
    els.stageCard.classList.remove('is-dragover');
  });
  els.stageCard.addEventListener('drop', (e) => {
    e.preventDefault();
    els.stageCard.classList.remove('is-dragover');
    const file = e.dataTransfer?.files?.[0];
    if (file && /\.vrm$/i.test(file.name || '')) {
      handleVrmFile(file).catch(() => {});
    }
  });

  // Gentle pointer gaze tracking on stage
  const onPointerMove = (e) => {
    const rect = els.stageCard.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
    avatarManager.setGaze({ x: nx, y: ny });
  };
  const onPointerLeave = () => {
    avatarManager.setGaze({ x: 0, y: 0 });
  };
  els.stageCard.addEventListener('pointermove', onPointerMove);
  els.stageCard.addEventListener('pointerleave', onPointerLeave);

  els.vadToggle.addEventListener('click', () => {
    onToggleVad(!currentState.vadListening);
  });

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

  els.portraitZoom.addEventListener('click', () => {
    portraitZoomOpen = false;
    els.portraitZoom.classList.add('hidden');
  });

  const onEscKey = (e) => {
    if (e.key === 'Escape' && portraitZoomOpen) {
      portraitZoomOpen = false;
      els.portraitZoom.classList.add('hidden');
    }
  };
  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', onEscKey);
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
    if (typeof patch.vadListening === 'boolean') {
      currentState.vadListening = patch.vadListening;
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

  function setMouthOpen(value0to1) {
    avatarManager.setMouthOpen(value0to1);
  }

  function setExpression(exprId) {
    avatarManager.setExpression(exprId);
  }

  function playMotion(actionId) {
    avatarManager.playMotion(actionId);
  }

  function setGaze(coords) {
    avatarManager.setGaze(coords);
  }

  function setVadListening(flag) {
    currentState.vadListening = Boolean(flag);
    render();
  }

  const HANDS_FREE_LABELS = {
    idle: '免提通话',
    listening: '免提聆听',
    recording: '收音中...',
    recognizing: '识别中...',
    responding: '通话中'
  };

  function setHandsFreeState(callState = 'idle') {
    const labelEl = container.querySelector('[data-role="vad-toggle-label"]');
    const active = callState !== 'idle';
    currentState.vadListening = active;
    if (labelEl) {
      labelEl.textContent = HANDS_FREE_LABELS[callState] || '免提通话';
    }
    render();
  }

  function resetCamera() {
    avatarManager.resetCamera();
  }

  function setTransparentBackground(enabled) {
    avatarManager.setTransparentBackground(enabled);
  }

  const vrmResetBtn = container.querySelector('[data-role="vrm-reset-btn"]');
  vrmResetBtn?.addEventListener('click', () => {
    avatarManager.resetCamera();
  });

  function getAvatarMode() {
    return avatarManager.getMode();
  }

  function getPortraitSlot() {
    return chibiDriver.getPortraitSlot();
  }

  function dispose() {
    els.stageCard.removeEventListener('pointermove', onPointerMove);
    els.stageCard.removeEventListener('pointerleave', onPointerLeave);
    if (typeof document !== 'undefined') {
      document.removeEventListener('keydown', onEscKey);
    }
    avatarManager.dispose();
  }

  // Initial mount with Tier 1 (2.5D chibi) — zero external CDN cost on first paint
  avatarManager.mount(els.avatarHost, AVATAR_MODES.CHIBI_25D);
  render();

  return {
    update,
    setDraftWatching,
    setAvatarMode,
    getAvatarMode,
    setMouthOpen,
    setExpression,
    playMotion,
    setGaze,
    setVadListening,
    setHandsFreeState,
    resetCamera,
    setTransparentBackground,
    getPortraitSlot,
    dispose
  };
}
