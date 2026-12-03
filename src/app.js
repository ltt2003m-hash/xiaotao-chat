// Main application entry point: wires diagnostics, memoryStore, sceneKernel,
// model adapters (DeepSeek text + Realtime voice fallback), playbackEngine,
// and minimal mobile-first views (stageView, chatView, drawerView).

import {
  EPISODE_TITLE,
  OPENING_MESSAGE,
  getSceneOpening,
  getSceneSystemPrompt
} from './config/persona.js';
import {
  SCENE_ID,
  getSceneConfig,
  listScenes,
  parseSceneFromUrl
} from './config/scenes.js';
import { createId } from './core/events.js';
import { createSceneKernel } from './core/sceneKernel.js';
import {
  LEGACY_HISTORY_KEYS,
  createMemoryStore
} from './core/memoryStore.js';
import {
  ArchiveCryptoError,
  createArchiveDecryptor,
  createArchiveEncryptor,
  inspectArchiveEnvelope,
  isEncryptedArchive,
  parseArchiveForOfflinePreview
} from './core/archiveCrypto.js';
import {
  buildBoundedContext,
  clearApiKey,
  getApiKey,
  getModel,
  getRememberKeyFlag,
  setApiKey,
  setModel
} from './adapters/modelAdapter.js';
import { createDeepSeekTextAdapter } from './adapters/deepseekText.js';
import { createRealtimeVoiceAdapter } from './adapters/realtimeVoice.js';
import {
  clearSavedWsUrl,
  createWsBackendAdapter,
  getSavedWsUrl,
  getWsBackendEnabled,
  normalizeWsUrl,
  setSavedWsUrl,
  setWsBackendEnabled
} from './adapters/wsBackend.js';
import { createPlaybackEngine } from './runtime/playbackEngine.js';
import { createDiagnostics } from './runtime/diagnostics.js';
import { createAmbientAudio } from './runtime/ambientAudio.js';
import { createVadDetector } from './runtime/vadDetector.js';
import { createVoiceRecorder } from './runtime/voiceRecorder.js';
import { createHandsFreeCallController } from './runtime/handsFreeCall.js';
import {
  captureCameraSnapshot,
  captureScreenSnapshot,
  compressImageBlobToDataUrl,
  createVisionAttachment
} from './runtime/visionCapture.js';
import { createLipSyncController } from './stage/lipSync.js';
import {
  clearSavedWeatherCity,
  fetchOptionalCityWeather,
  getSavedWeatherCity,
  planCatchupMiniScene,
  setSavedWeatherCity
} from './core/catchupPlanner.js';
import { createStageView } from './ui/stageView.js';
import { createChatView } from './ui/chatView.js';
import { createDrawerView } from './ui/drawerView.js';

const SESSION_ID = 'default';
const MAX_BOUNDED_MEMORIES = 12;
const MAX_BOUNDED_TURNS = 8;

function createOpeningHistory(sceneId = SCENE_ID) {
  return [
    {
      id: createId('msg'),
      role: 'assistant',
      content: getSceneOpening(sceneId) || OPENING_MESSAGE,
      ts: Date.now()
    }
  ];
}

function updateUrlSceneParam(sceneId, source = '') {
  try {
    if (typeof window === 'undefined' || !window.history || typeof window.history.replaceState !== 'function') {
      return;
    }
    const url = new URL(window.location.href);
    url.searchParams.set('scene', sceneId);
    if (source) {
      url.searchParams.set('src', source);
    }
    window.history.replaceState(null, '', url.toString());
  } catch {
    // Ignore history errors in restricted origins (e.g. file://)
  }
}

function registerServiceWorkerSafe() {
  try {
    if (typeof navigator === 'undefined' || !('serviceWorker' in navigator)) return;
    const { protocol, hostname } = window.location;
    const isSecureContext =
      protocol === 'https:' || hostname === 'localhost' || hostname === '127.0.0.1';
    if (!isSecureContext) return;
    navigator.serviceWorker.register('./sw.js').catch(() => {});
  } catch {
    // Silently ignore Service Worker registration failures
  }
}

function formatFileStamp() {
  const d = new Date();
  const pad = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${pad(d.getMonth() + 1)}${pad(d.getDate())}-${pad(d.getHours())}${pad(d.getMinutes())}`;
}

function downloadJsonFile(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function createArchivePassModalController({
  modalEl,
  titleEl,
  descEl,
  formEl,
  passInputEl,
  confirmWrapEl,
  confirmInputEl,
  toggleEyeBtnEl,
  errorEl,
  cancelBtnEl,
  closeBtnEl,
  submitBtnEl
}) {
  let isOpen = false;
  let isBusy = false;
  let requireConfirm = false;
  let defaultSubmitLabel = '确认';
  let submitHandler = null;

  function clearError() {
    if (!errorEl) return;
    errorEl.textContent = '';
    errorEl.classList.add('hidden');
  }

  function showError(message, { focusField = 'pass' } = {}) {
    if (errorEl && message) {
      errorEl.textContent = message;
      errorEl.classList.remove('hidden');
    }
    const target = focusField === 'confirm' ? confirmInputEl : passInputEl;
    if (target) {
      target.focus();
      if (typeof target.select === 'function') {
        target.select();
      }
    }
  }

  function setMasked(masked) {
    const inputType = masked ? 'password' : 'text';
    if (passInputEl) passInputEl.type = inputType;
    if (confirmInputEl) confirmInputEl.type = inputType;
    if (toggleEyeBtnEl) toggleEyeBtnEl.textContent = masked ? '显示' : '隐藏';
  }

  function setBusyState(busy, busyLabel = '处理中...') {
    isBusy = busy;
    if (submitBtnEl) {
      submitBtnEl.disabled = busy;
      submitBtnEl.textContent = busy ? busyLabel : defaultSubmitLabel;
    }
    if (cancelBtnEl) cancelBtnEl.disabled = busy;
    if (closeBtnEl) closeBtnEl.disabled = busy;
    if (passInputEl) passInputEl.disabled = busy;
    if (confirmInputEl) confirmInputEl.disabled = busy;
  }

  function close() {
    if (!modalEl) return;
    isOpen = false;
    isBusy = false;
    submitHandler = null;
    if (passInputEl) passInputEl.value = '';
    if (confirmInputEl) confirmInputEl.value = '';
    setMasked(true);
    clearError();
    setBusyState(false);
    modalEl.classList.add('hidden');
  }

  function open({
    title,
    desc,
    submitLabel = '确认',
    confirmPassphrase = false,
    placeholder = '输入档案口令...',
    onSubmit
  }) {
    if (!modalEl) return;
    isOpen = true;
    requireConfirm = Boolean(confirmPassphrase);
    defaultSubmitLabel = submitLabel;
    submitHandler = onSubmit;

    if (titleEl) titleEl.textContent = title;
    if (descEl) descEl.textContent = desc;
    if (passInputEl) {
      passInputEl.value = '';
      passInputEl.placeholder = placeholder;
    }
    if (confirmInputEl) {
      confirmInputEl.value = '';
    }
    if (confirmWrapEl) {
      confirmWrapEl.classList.toggle('hidden', !requireConfirm);
    }

    setMasked(true);
    clearError();
    setBusyState(false);
    modalEl.classList.remove('hidden');

    setTimeout(() => {
      passInputEl?.focus();
    }, 20);
  }

  toggleEyeBtnEl?.addEventListener('click', () => {
    const currentlyMasked = passInputEl?.type !== 'text';
    setMasked(!currentlyMasked);
    passInputEl?.focus();
  });

  passInputEl?.addEventListener('input', clearError);
  confirmInputEl?.addEventListener('input', clearError);

  cancelBtnEl?.addEventListener('click', () => {
    if (!isBusy) close();
  });
  closeBtnEl?.addEventListener('click', () => {
    if (!isBusy) close();
  });
  modalEl?.addEventListener('click', (e) => {
    if (e.target === modalEl && !isBusy) {
      close();
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && isOpen && !isBusy) {
      e.stopPropagation();
      close();
    }
  });

  formEl?.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (isBusy || typeof submitHandler !== 'function') return;

    const pass = passInputEl ? passInputEl.value : '';
    const confirmPass = confirmInputEl ? confirmInputEl.value : '';

    if (!pass || !pass.trim()) {
      showError(requireConfirm ? '请设置非空的档案加密口令' : '请输入档案解密口令');
      return;
    }

    if (requireConfirm && pass !== confirmPass) {
      showError('两次输入的口令不一致，请核对后重试', { focusField: 'confirm' });
      return;
    }

    clearError();
    setBusyState(true, requireConfirm ? '正在加密...' : '正在解密...');
    try {
      await submitHandler(pass, { showError, close });
    } finally {
      if (isOpen) {
        setBusyState(false);
      }
    }
  });

  return {
    open,
    close,
    showError,
    isOpen: () => isOpen
  };
}

function createToastController(toastEl) {
  let timer = null;
  return function showToast(message, durationMs = 2600) {
    if (!toastEl || !message) return;
    toastEl.textContent = message;
    toastEl.classList.remove('hidden');
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timer = null;
      toastEl.classList.add('hidden');
    }, durationMs);
  };
}

async function bootstrap() {
  const els = {
    statusText: document.getElementById('statusText'),
    keyDot: document.getElementById('keyDot'),
    toggleKeyBtn: document.getElementById('toggleKeyBtn'),
    openDrawerBtn: document.getElementById('openDrawerBtn'),
    resetSceneBtn: document.getElementById('resetSceneBtn'),
    keyPanel: document.getElementById('keyPanel'),
    apiKeyInput: document.getElementById('apiKeyInput'),
    toggleEyeBtn: document.getElementById('toggleEyeBtn'),
    saveKeyBtn: document.getElementById('saveKeyBtn'),
    rememberKeyCheckbox: document.getElementById('rememberKeyCheckbox'),
    modelSelect: document.getElementById('modelSelect'),
    voiceEntryBtn: document.getElementById('voiceEntryBtn'),
    clearKeyBtn: document.getElementById('clearKeyBtn'),
    wsUrlInput: document.getElementById('wsUrlInput'),
    wsEnabledCheckbox: document.getElementById('wsEnabledCheckbox'),
    testWsBtn: document.getElementById('testWsBtn'),
    saveWsBtn: document.getElementById('saveWsBtn'),
    clearWsBtn: document.getElementById('clearWsBtn'),
    wsStatusText: document.getElementById('wsStatusText'),
    keyPanelNotice: document.getElementById('keyPanelNotice'),
    stageContainer: document.getElementById('stageContainer'),
    offlineBanner: document.getElementById('offlineBanner'),
    offlineBannerText: document.getElementById('offlineBannerText'),
    exitOfflineQuickBtn: document.getElementById('exitOfflineQuickBtn'),
    messages: document.getElementById('messages'),
    chatForm: document.getElementById('chatForm'),
    msgInput: document.getElementById('msgInput'),
    voiceRecordBtn: document.getElementById('voiceRecordBtn'),
    sendBtn: document.getElementById('sendBtn'),
    outboundSummary: document.getElementById('outboundSummary'),
    rememberModal: document.getElementById('rememberModal'),
    rememberTextInput: document.getElementById('rememberTextInput'),
    rememberTagsInput: document.getElementById('rememberTagsInput'),
    rememberConfirmBtn: document.getElementById('rememberConfirmBtn'),
    rememberCancelBtn: document.getElementById('rememberCancelBtn'),
    rememberModalClose: document.getElementById('rememberModalClose'),
    archivePassModal: document.getElementById('archivePassModal'),
    archivePassModalTitle: document.getElementById('archivePassModalTitle'),
    archivePassModalDesc: document.getElementById('archivePassModalDesc'),
    archivePassForm: document.getElementById('archivePassForm'),
    archivePassInput: document.getElementById('archivePassInput'),
    archivePassConfirmWrap: document.getElementById('archivePassConfirmWrap'),
    archivePassConfirmInput: document.getElementById('archivePassConfirmInput'),
    archivePassToggleEyeBtn: document.getElementById('archivePassToggleEyeBtn'),
    archivePassError: document.getElementById('archivePassError'),
    archivePassCancelBtn: document.getElementById('archivePassCancelBtn'),
    archivePassModalClose: document.getElementById('archivePassModalClose'),
    archivePassSubmitBtn: document.getElementById('archivePassSubmitBtn'),
    drawerOverlay: document.getElementById('drawerOverlay'),
    drawerBackdrop: document.getElementById('drawerBackdrop'),
    drawerPanel: document.getElementById('drawerPanel'),
    toast: document.getElementById('toast')
  };

  const showToast = createToastController(els.toast);
  const archivePassModal = createArchivePassModalController({
    modalEl: els.archivePassModal,
    titleEl: els.archivePassModalTitle,
    descEl: els.archivePassModalDesc,
    formEl: els.archivePassForm,
    passInputEl: els.archivePassInput,
    confirmWrapEl: els.archivePassConfirmWrap,
    confirmInputEl: els.archivePassConfirmInput,
    toggleEyeBtnEl: els.archivePassToggleEyeBtn,
    errorEl: els.archivePassError,
    cancelBtnEl: els.archivePassCancelBtn,
    closeBtnEl: els.archivePassModalClose,
    submitBtnEl: els.archivePassSubmitBtn
  });

  // Core runtime modules
  const diagnostics = createDiagnostics({ maxEvents: 1000 });
  const memoryStore = createMemoryStore({ diagnostics });
  await memoryStore.init();
  await memoryStore.migrateFromLegacyLocalStorage();

  const urlScene = parseSceneFromUrl(window.location.search);
  const loadedSession = await memoryStore.getSession(SESSION_ID);
  let storeRevision = loadedSession?.revision ?? 0;
  const savedSceneId = loadedSession?.sceneSnapshot?.sceneId || SCENE_ID;
  const hasExplicitUrlScene = urlScene.source !== 'web_default';
  const loadedMessages = Array.isArray(loadedSession?.messages) ? loadedSession.messages : [];
  const isOnlyInitialOpening =
    loadedMessages.length === 1 && loadedMessages[0]?.role === 'assistant';
  let history =
    loadedMessages.length > 0 && !(hasExplicitUrlScene && urlScene.sceneId !== savedSceneId && isOnlyInitialOpening)
      ? loadedMessages
      : createOpeningHistory(urlScene.sceneId);
  let confirmedMemories = await memoryStore.listConfirmedMemories({ includeDeleted: false });
  let storyJournal = await memoryStore.listJournalEntries();

  const kernel = createSceneKernel({
    initialState: loadedSession?.sceneSnapshot || null,
    sessionId: SESSION_ID,
    diagnostics
  });

  const previousVisitedAt = loadedSession?.sceneSnapshot?.lastVisitedAt ?? null;
  let weatherCity = getSavedWeatherCity();
  let latestWeather = null;
  const ambientAudio = createAmbientAudio();

  const entryResult = kernel.enterScene({
    source: urlScene.source,
    sceneId: hasExplicitUrlScene ? urlScene.sceneId : savedSceneId,
    latestConfirmedMemory: confirmedMemories[0] || null
  });
  const initialSceneCfg = getSceneConfig(entryResult.state.sceneId);
  document.title = `小涛 · ${initialSceneCfg.shortTitle}`;
  // Opt-in audio rule: never autoplay on page load; always start muted until user click
  if (kernel.getSnapshot().rainAudioEnabled) {
    kernel.setPreference({ rainAudioEnabled: false });
  }

  const deepseekAdapter = createDeepSeekTextAdapter();
  const realtimeVoice = createRealtimeVoiceAdapter({
    tokenEndpoint: null,
    diagnostics
  });

  let wsBackendUrl = getSavedWsUrl();
  let wsBackendEnabled = getWsBackendEnabled();
  let wsConnectionState = 'disconnected';

  const wsBackend = createWsBackendAdapter({
    wsUrl: wsBackendUrl,
    onConnectionChange: ({ state }) => {
      wsConnectionState = state;
      syncHeaderAndKeyUI();
    }
  });

  // Runtime coordination state
  let sessionEpoch = 1;
  let activeTurn = null;
  let offlineState = {
    active: false,
    sourceLabel: null,
    history: [],
    memories: [],
    journal: [],
    sceneTitle: EPISODE_TITLE,
    pose: 'towel'
  };

  // Forward declarations for UI views
  let stageView = null;
  let chatView = null;
  let drawerView = null;

  const lipSync = createLipSyncController({
    onViseme: (visemes) => {
      stageView?.setMouthOpen(visemes);
    }
  });

  let voiceProcessing = false;

  const voiceRecorder = createVoiceRecorder({
    maxDurationMs: 30000,
    onStateChange: ({ mode }) => {
      if (voiceProcessing) return;
      if (mode === 'recording_backend') {
        chatView?.setVoiceState('recording', { label: '说完' });
      } else if (mode === 'recognizing_browser') {
        chatView?.setVoiceState('recording', { label: '聆听中' });
      } else {
        chatView?.setVoiceState('idle');
      }
    },
    onAutoStop: (result) => {
      if (offlineState.active) return;
      showToast('已达 30 秒录音上限，正在识别发送...');
      processBackendRecording(result).catch(() => {});
    }
  });

  const vadDetector = createVadDetector({
    onSpeechStart: () => {
      if (offlineState.active) return;
      const isTurnRunning = Boolean(activeTurn && !activeTurn.settled);
      const isAudioPlaying = lipSync.isSpeaking();
      if (isTurnRunning) {
        stopActiveTurn('vad_interrupt');
        showToast('检测到你开口，小涛已停下倾听');
      } else if (isAudioPlaying) {
        playbackEngine.stopLocal({ reason: 'vad_interrupt' });
        showToast('检测到你开口，已立即停止播报');
      }
    },
    onStateChange: ({ listening }) => {
      stageView?.setVadListening(listening);
    }
  });

  let pendingImage = null;

  const handsFreeCall = createHandsFreeCallController({
    vadDetector,
    onStateChange: ({ state }) => {
      stageView?.setHandsFreeState(state);
    },
    onInterruptPlayback: (reason) => {
      if (offlineState.active) return;
      const isTurnRunning = Boolean(activeTurn && !activeTurn.settled);
      if (isTurnRunning) {
        stopActiveTurn(reason || 'handsfree_vad_interrupt');
      } else if (lipSync.isSpeaking()) {
        playbackEngine.stopLocal({ reason: reason || 'handsfree_vad_interrupt' });
      }
    },
    onStartSegmentRecord: async () => {
      if (!isWsModeActive()) {
        return { ok: false, reason: 'ws_disabled' };
      }
      return voiceRecorder.startBackendRecording();
    },
    onStopSegmentRecord: async () => {
      if (voiceRecorder.getMode() === 'recording_backend') {
        return voiceRecorder.stopBackendRecording();
      }
      return { ok: false, reason: 'not_recording', durationMs: 0 };
    },
    onRecognizeAudio: async ({ audioBase64, mimeType }) => {
      const snap = kernel.getSnapshot();
      return wsBackend.sendAudioInput({
        audioBase64,
        mimeType,
        sessionId: SESSION_ID,
        turnId: snap.turnCounter,
        runId: snap.activeRunId,
        sceneRevision: snap.sceneRevision
      });
    },
    onTranscriptReady: async ({ text, emotionHint }) => {
      if (offlineState.active || !text) return;
      await handleSend(text, { emotionHint: emotionHint || '' });
    },
    onError: (err) => {
      if (err?.message) showToast(err.message, 2800);
    }
  });

  function isWsModeActive() {
    return Boolean(wsBackendEnabled && wsBackend.getUrl());
  }

  const playbackEngine = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender: (evt) => {
      if (!activeTurn || activeTurn.settled) return;
      if (evt.runId !== activeTurn.runId || evt.sceneRevision !== activeTurn.sceneRevision) return;
      const fullText = typeof evt.payload?.text === 'string' ? evt.payload.text : '';
      activeTurn.replyText = fullText;
      if (fullText.trim()) {
        activeTurn.hasReceivedText = true;
      }
      chatView?.updateStreamingText(evt.runId, fullText);
    },
    onAudioRender: (evt) => {
      if (!evt || !evt.payload) return;
      lipSync.enqueueAudio(evt.payload);
    },
    onActionRender: (_evt, actionRecord) => {
      const snap = kernel.getSnapshot();
      stageView?.update({
        sceneTitle: snap.sceneTitle,
        pose: actionRecord?.pose || snap.pose
      });
      if (actionRecord?.action) {
        stageView?.playMotion(actionRecord.action);
      }
    },
    onAudioStop: ({ reason = 'local_stop', runId = null } = {}) => {
      lipSync.stopAll();
      stageView?.setMouthOpen(0);
      realtimeVoice.interrupt(reason);
      if (wsBackend.isOpen()) {
        const snap = kernel.getSnapshot();
        wsBackend.sendInterrupt({
          sessionId: SESSION_ID,
          turnId: snap.turnCounter,
          runId,
          sceneRevision: snap.sceneRevision,
          reason
        });
      }
    },
    onPlaybackStateChange: () => {
      syncDrawerData();
    }
  });

  // Helpers
  function getActiveHistory() {
    return offlineState.active ? offlineState.history : history;
  }

  function getActiveMemories() {
    return offlineState.active ? offlineState.memories : confirmedMemories;
  }

  function getActiveJournal() {
    return offlineState.active ? offlineState.journal : storyJournal;
  }

  function showKeyNotice(text) {
    if (!els.keyPanelNotice) return;
    if (!text) {
      els.keyPanelNotice.textContent = '';
      els.keyPanelNotice.classList.add('hidden');
      return;
    }
    els.keyPanelNotice.textContent = text;
    els.keyPanelNotice.classList.remove('hidden');
  }

  function syncHeaderAndKeyUI({ autoTogglePanel = false } = {}) {
    const apiKey = getApiKey();
    const model = getModel();
    const remember = getRememberKeyFlag();
    const hasKey = Boolean(apiKey);
    const useWs = isWsModeActive();
    const isReady = hasKey || useWs;

    if (els.apiKeyInput && document.activeElement !== els.apiKeyInput) {
      els.apiKeyInput.value = apiKey;
    }
    if (els.modelSelect) {
      els.modelSelect.value = model;
    }
    if (els.rememberKeyCheckbox) {
      els.rememberKeyCheckbox.checked = remember;
    }
    if (els.wsUrlInput && document.activeElement !== els.wsUrlInput) {
      els.wsUrlInput.value = wsBackendUrl;
    }
    if (els.wsEnabledCheckbox) {
      els.wsEnabledCheckbox.checked = wsBackendEnabled;
      els.wsEnabledCheckbox.disabled = !wsBackendUrl;
    }
    if (els.wsStatusText) {
      if (!wsBackendUrl) {
        els.wsStatusText.textContent = '未配置 · 浏览器直连';
        els.wsStatusText.dataset.state = 'idle';
      } else if (!wsBackendEnabled) {
        els.wsStatusText.textContent = '已保存 · 当前走浏览器直连';
        els.wsStatusText.dataset.state = 'idle';
      } else if (wsConnectionState === 'connected') {
        els.wsStatusText.textContent = '已连接 · 本地语音后端';
        els.wsStatusText.dataset.state = 'connected';
      } else if (wsConnectionState === 'connecting') {
        els.wsStatusText.textContent = '连接中...';
        els.wsStatusText.dataset.state = 'connecting';
      } else if (wsConnectionState === 'error') {
        els.wsStatusText.textContent = '连接异常 · 可切回直连';
        els.wsStatusText.dataset.state = 'error';
      } else {
        els.wsStatusText.textContent = '已启用 · 待发消息连接';
        els.wsStatusText.dataset.state = 'ready';
      }
    }
    if (els.keyDot) {
      els.keyDot.classList.toggle('ready', isReady);
    }

    if (els.statusText) {
      if (offlineState.active) {
        els.statusText.textContent = '离线只读查看';
      } else if (activeTurn && !activeTurn.settled) {
        els.statusText.textContent = useWs ? '语音后端回复中...' : '正在回复...';
      } else if (useWs) {
        els.statusText.textContent = wsConnectionState === 'connected' ? '在线 · 本地语音后端' : '本地语音后端已启用';
      } else if (hasKey) {
        els.statusText.textContent = '在线';
      } else {
        els.statusText.textContent = '请填写 API Key 或本地后端';
      }
    }

    if (els.resetSceneBtn) {
      els.resetSceneBtn.disabled = offlineState.active;
    }

    if (els.offlineBanner) {
      els.offlineBanner.classList.toggle('hidden', !offlineState.active);
      if (offlineState.active && els.offlineBannerText) {
        els.offlineBannerText.textContent = `离线只读查看：${offlineState.sourceLabel || '本机档案快照'}`;
      }
    }

    if (autoTogglePanel && els.keyPanel) {
      const shouldOpen = !isReady && !offlineState.active;
      els.keyPanel.classList.toggle('hidden', !shouldOpen);
      els.toggleKeyBtn?.setAttribute('aria-expanded', String(shouldOpen));
    }
  }

  function setPendingImage(attachment) {
    pendingImage = attachment || null;
    const bar = document.getElementById('visionPreviewBar');
    const thumb = document.getElementById('visionPreviewThumb');
    const label = document.getElementById('visionPreviewLabel');
    if (bar && thumb && label) {
      if (pendingImage && pendingImage.dataUrl) {
        thumb.src = pendingImage.dataUrl;
        label.textContent = pendingImage.label || '本轮附带画面';
        bar.classList.remove('hidden');
      } else {
        thumb.removeAttribute('src');
        bar.classList.add('hidden');
      }
    }
    refreshOutboundSummary();
  }

  function refreshOutboundSummary(recentOverride = null) {
    const snap = kernel.getSnapshot();
    const { outboundSummary } = buildBoundedContext({
      personaPrompt: getSceneSystemPrompt(snap.sceneId),
      includeStageHint: true,
      sceneState: snap,
      confirmedMemories: getActiveMemories(),
      recentMessages: recentOverride || getActiveHistory(),
      pendingImage,
      maxMemories: MAX_BOUNDED_MEMORIES,
      maxTurns: MAX_BOUNDED_TURNS
    });
    chatView?.setOutboundSummary(outboundSummary.summaryText);
    return outboundSummary;
  }

  function syncDrawerData() {
    const snap = kernel.getSnapshot();
    drawerView?.update({
      currentSceneId: snap.sceneId,
      scenes: listScenes(),
      memories: getActiveMemories(),
      journal: getActiveJournal(),
      isOfflineReadOnly: offlineState.active,
      offlineSourceLabel: offlineState.sourceLabel,
      diagnosticsMetrics: diagnostics.getMetrics()
    });
  }

  async function persistSessionSafe({ eventId = createId('save') } = {}) {
    if (offlineState.active) return { ok: false, reason: 'offline_read_only' };
    const snap = kernel.getSnapshot();

    let res = await memoryStore.saveSession({
      sessionId: SESSION_ID,
      messages: history,
      sceneSnapshot: snap,
      expectedRevision: storeRevision,
      eventId
    });

    if (!res.ok && res.reason === 'revision_conflict') {
      const latest = await memoryStore.getSession(SESSION_ID);
      if (latest) {
        storeRevision = latest.revision;
      }
      res = await memoryStore.saveSession({
        sessionId: SESSION_ID,
        messages: history,
        sceneSnapshot: snap,
        expectedRevision: storeRevision,
        eventId: createId('save_retry')
      });
    }

    if (res.ok && typeof res.revision === 'number') {
      storeRevision = res.revision;
    }
    return res;
  }

  async function reloadFromStore() {
    const [latestSession, latestMemories, latestJournal] = await Promise.all([
      memoryStore.getSession(SESSION_ID),
      memoryStore.listConfirmedMemories({ includeDeleted: false }),
      memoryStore.listJournalEntries()
    ]);

    confirmedMemories = latestMemories;
    storyJournal = latestJournal;

    if (latestSession) {
      storeRevision = latestSession.revision;
      history =
        Array.isArray(latestSession.messages) && latestSession.messages.length > 0
          ? latestSession.messages
          : createOpeningHistory();
      if (latestSession.sceneSnapshot) {
        kernel.hydrate(latestSession.sceneSnapshot);
      }
    } else {
      storeRevision = 0;
      history = createOpeningHistory();
    }

    if (!offlineState.active) {
      const snap = kernel.getSnapshot();
      stageView?.update({
        sceneTitle: snap.sceneTitle,
        pose: snap.pose,
        nightAmbience: snap.nightAmbience,
        draftWatchEnabled: snap.draftWatchEnabled
      });
      chatView?.renderMessages(history, { episodeTitle: snap.sceneTitle });
      refreshOutboundSummary();
      syncDrawerData();
      syncHeaderAndKeyUI();
    }
  }

  async function selectPrioritizedMemories(queryText) {
    const relevant = await memoryStore.queryRelevantMemories(queryText, {
      limit: MAX_BOUNDED_MEMORIES
    });
    const seen = new Set(relevant.map((m) => m.id));
    const merged = [...relevant];
    for (const mem of confirmedMemories) {
      if (merged.length >= MAX_BOUNDED_MEMORIES) break;
      if (!seen.has(mem.id)) {
        seen.add(mem.id);
        merged.push(mem);
      }
    }
    return merged;
  }

  // Stop active generation synchronously via playbackEngine
  function stopActiveTurn(reason = 'user_stop') {
    const turn = activeTurn;
    if (!turn || turn.settled) {
      playbackEngine.clearPendingTimers();
      return;
    }

    turn.stoppedLocally = true;
    turn.stopReason = reason;
    turn.settled = true;

    playbackEngine.stopLocal({
      abortController: turn.abortController,
      reason
    });

    const partialText = typeof turn.replyText === 'string' ? turn.replyText : '';

    if (
      reason === 'user_stop' ||
      reason === 'vad_interrupt' ||
      reason === 'voice_input_interrupt'
    ) {
      if (partialText.trim()) {
        const assistantMsg = {
          id: createId('msg'),
          role: 'assistant',
          content: partialText,
          ts: Date.now(),
          turnId: turn.turnId
        };
        history.push(turn.userMsg, assistantMsg);
        chatView.finalizeStreamingTurn(turn.runId, assistantMsg);
        persistSessionSafe({ eventId: createId('stop_save') }).catch(() => {});
      } else {
        chatView.removeStreamingTurn(turn.runId);
        if (reason !== 'voice_input_interrupt') {
          chatView.restoreUnsentTextIfEmpty(turn.userText);
        }
      }
    } else {
      chatView.removeStreamingTurn(turn.runId);
    }

    activeTurn = null;
    chatView.setGenerating(false);
    syncHeaderAndKeyUI();
    refreshOutboundSummary();
    syncDrawerData();
  }

  // Send a user turn with bounded context and strict runId/sceneRevision protection
  async function handleSend(rawText, { emotionHint = '' } = {}) {
    if (offlineState.active) return;
    if (activeTurn && !activeTurn.settled) {
      stopActiveTurn('user_stop');
      return;
    }

    const attachment = pendingImage;
    const rawTrimmed = typeof rawText === 'string' ? rawText.trim() : '';
    const text = rawTrimmed || (attachment ? '帮我看看这个画面。' : '');
    if (!text) return;

    const useWs = isWsModeActive();
    const apiKey = getApiKey();
    if (!useWs && !apiKey) {
      els.keyPanel?.classList.remove('hidden');
      els.toggleKeyBtn?.setAttribute('aria-expanded', 'true');
      els.apiKeyInput?.focus();
      chatView.showError('请先填写并保存 DeepSeek API Key，或配置本地 Python 具身语音后端。');
      return;
    }

    if (attachment) {
      setPendingImage(null);
    }

    const prioritizedMemories = await selectPrioritizedMemories(text);
    const displayContent = attachment ? `${text} [${attachment.label || '附带画面'}]` : text;
    const userMsg = {
      id: createId('msg'),
      role: 'user',
      content: displayContent,
      ts: Date.now()
    };

    const preTurnSnap = kernel.getSnapshot();
    const bounded = buildBoundedContext({
      personaPrompt: getSceneSystemPrompt(preTurnSnap.sceneId),
      includeStageHint: true,
      sceneState: preTurnSnap,
      confirmedMemories: prioritizedMemories,
      recentMessages: [...history, { ...userMsg, content: text }],
      pendingImage: attachment,
      maxMemories: MAX_BOUNDED_MEMORIES,
      maxTurns: MAX_BOUNDED_TURNS
    });

    // Ephemeral per-turn voice emotion hint: never mutates userMsg or confirmed_memories
    const cleanEmotionHint = typeof emotionHint === 'string' ? emotionHint.trim() : '';
    const outboundMessages = cleanEmotionHint
      ? [
          ...bounded.messages.slice(0, -1),
          {
            role: 'system',
            content: `[本轮语音语气提示（仅作本轮回应参考，勿提及系统提示，勿写入长期记忆）] ${cleanEmotionHint}`
          },
          ...bounded.messages.slice(-1)
        ]
      : bounded.messages;

    const turnMeta = kernel.startTurn();
    const { runId, turnId, sceneRevision } = turnMeta;
    const abortController = new AbortController();
    const turnEpoch = sessionEpoch;

    const turnContext = {
      runId,
      turnId,
      sceneRevision,
      epoch: turnEpoch,
      userText: text,
      userMsg,
      replyText: '',
      hasReceivedText: false,
      abortController,
      settled: false,
      stoppedLocally: false,
      stopReason: null
    };
    activeTurn = turnContext;
    handsFreeCall.notifyPlaybackStart();

    chatView.setInputValue('');
    chatView.appendStreamingTurn(runId, userMsg);
    chatView.setGenerating(true);
    chatView.setOutboundSummary(bounded.outboundSummary.summaryText);
    syncHeaderAndKeyUI();

    try {
      const result = useWs
        ? await wsBackend.streamTurn({
            messages: outboundMessages,
            userText: text,
            sceneState: preTurnSnap,
            confirmedMemories: prioritizedMemories,
            model: getModel(),
            runId,
            sceneRevision,
            sessionId: SESSION_ID,
            turnId,
            signal: abortController.signal,
            onAction: (actionEvt) => {
              playbackEngine.enqueueAction(actionEvt);
            },
            onChunk: (chunkEvt) => {
              playbackEngine.enqueueTextDelta(chunkEvt);
            },
            onAudioChunk: (audioEvt) => {
              playbackEngine.enqueueAudioChunk(audioEvt);
            }
          })
        : await deepseekAdapter.streamTurn({
            apiKey,
            model: getModel(),
            messages: outboundMessages,
            runId,
            sceneRevision,
            sessionId: SESSION_ID,
            turnId,
            signal: abortController.signal,
            onAction: (actionEvt) => {
              playbackEngine.enqueueAction(actionEvt);
            },
            onChunk: (chunkEvt) => {
              playbackEngine.enqueueTextDelta(chunkEvt);
            }
          });

      // Ignore any stale resolution after stopLocal, scene reset, archive import, or clearAll
      if (turnContext.settled || turnEpoch !== sessionEpoch || offlineState.active) {
        return;
      }

      const currentSnap = kernel.getSnapshot();
      const stillCurrent =
        currentSnap.activeRunId === runId && currentSnap.sceneRevision === sceneRevision;

      if (!stillCurrent) {
        turnContext.settled = true;
        chatView.removeStreamingTurn(runId);
        return;
      }

      if (result.ok && typeof result.text === 'string' && result.text.trim()) {
        const fin = kernel.finishTurn({ runId, sceneRevision });
        turnContext.settled = true;
        if (!fin.ok) {
          chatView.removeStreamingTurn(runId);
          return;
        }

        const assistantMsg = {
          id: createId('msg'),
          role: 'assistant',
          content: result.text,
          ts: Date.now(),
          turnId
        };
        history.push(userMsg, assistantMsg);
        chatView.finalizeStreamingTurn(runId, assistantMsg);
        await persistSessionSafe({ eventId: createId('turn_save') });
        return;
      }

      if (result.aborted) {
        turnContext.settled = true;
        const partial = typeof result.text === 'string' ? result.text : turnContext.replyText;
        kernel.finishTurn({ runId, sceneRevision });
        if (partial.trim()) {
          const assistantMsg = {
            id: createId('msg'),
            role: 'assistant',
            content: partial,
            ts: Date.now(),
            turnId
          };
          history.push(userMsg, assistantMsg);
          chatView.finalizeStreamingTurn(runId, assistantMsg);
          await persistSessionSafe({ eventId: createId('abort_save') });
        } else {
          chatView.removeStreamingTurn(runId);
          chatView.restoreUnsentTextIfEmpty(text);
        }
        return;
      }

      // Error without valid reply: cleanly rollback unsent user text to input box
      kernel.finishTurn({ runId, sceneRevision });
      turnContext.settled = true;
      chatView.removeStreamingTurn(runId);
      chatView.restoreUnsentTextIfEmpty(text);
      if (useWs && result.disconnected) {
        const hasDirectKey = Boolean(getApiKey());
        if (hasDirectKey) {
          wsBackendEnabled = setWsBackendEnabled(false);
          syncHeaderAndKeyUI();
          chatView.showError('本地语音后端连接已断开，已自动切回「浏览器直连 DeepSeek」，可直接再次发送。');
          showToast('语音后端断连，已自动切回浏览器直连', 3200);
        } else {
          els.keyPanel?.classList.remove('hidden');
          els.toggleKeyBtn?.setAttribute('aria-expanded', 'true');
          chatView.showError(result.error || '本地语音后端连接失败，请检查后端服务或填写 DeepSeek API Key 切回直连。');
        }
      } else {
        chatView.showError(result.error || '请求失败，请稍后重试。');
      }
    } catch (err) {
      if (turnContext.settled || turnEpoch !== sessionEpoch) return;
      kernel.finishTurn({ runId, sceneRevision });
      turnContext.settled = true;
      chatView.removeStreamingTurn(runId);
      chatView.restoreUnsentTextIfEmpty(text);
      chatView.showError(err?.message || '请求出错，请稍后重试。');
    } finally {
      if (activeTurn === turnContext) {
        activeTurn = null;
        chatView.setGenerating(false);
        handsFreeCall.notifyPlaybackEnd();
        syncHeaderAndKeyUI();
        refreshOutboundSummary();
        syncDrawerData();
      }
    }
  }

  // Hands-free voice input: local Python SenseVoice ASR -> automatic browser SpeechRecognition fallback
  function startBrowserVoiceFallback({ notice = '' } = {}) {
    if (offlineState.active) return;
    if (notice) {
      showToast(notice, 3200);
    }
    const res = voiceRecorder.startBrowserRecognition({
      lang: 'zh-CN',
      interimResults: true,
      onInterim: (interimText) => {
        if (!offlineState.active && interimText) {
          chatView?.setInputValue(interimText);
        }
      },
      onTranscript: (finalText) => {
        if (offlineState.active) return;
        const cleaned = typeof finalText === 'string' ? finalText.trim() : '';
        if (!cleaned) return;
        chatView?.setInputValue(cleaned);
        handleSend(cleaned).catch(() => {});
      },
      onError: ({ message }) => {
        if (message) {
          showToast(message, 3200);
        }
      },
      onEnd: () => {
        if (!voiceProcessing) {
          chatView?.setVoiceState('idle');
        }
      }
    });

    if (!res.ok) {
      chatView?.setVoiceState('idle');
      showToast(
        res.message || '当前浏览器不支持原生中文语音识别，可开启本地语音后端或直接打字。',
        3400
      );
      return;
    }

    chatView?.setVoiceState('recording', { label: '聆听中' });
    if (!notice) {
      showToast('正在听你说话，说完自动发送...');
    }
  }

  async function processBackendRecording(rec) {
    if (offlineState.active) {
      voiceProcessing = false;
      chatView?.setVoiceState('idle');
      return;
    }
    if (!rec || rec.cancelled) {
      voiceProcessing = false;
      chatView?.setVoiceState('idle');
      return;
    }
    if (!rec.ok || !rec.audioBase64) {
      voiceProcessing = false;
      chatView?.setVoiceState('idle');
      showToast(rec.message || '没有录到清晰声音，可以再试一次。');
      return;
    }

    voiceProcessing = true;
    chatView?.setVoiceState('processing', { label: '识别中' });

    try {
      const snap = kernel.getSnapshot();
      const asrRes = await wsBackend.sendAudioInput({
        audioBase64: rec.audioBase64,
        mimeType: rec.mimeType || 'audio/webm',
        sessionId: SESSION_ID,
        turnId: snap.turnCounter,
        sceneRevision: snap.sceneRevision,
        timeoutMs: 15000
      });

      if (offlineState.active) {
        return;
      }

      if (asrRes.ok && asrRes.text) {
        voiceProcessing = false;
        chatView?.setVoiceState('idle');
        await handleSend(asrRes.text, {
          emotionHint: asrRes.emotionHint || ''
        });
        return;
      }

      voiceProcessing = false;
      chatView?.setVoiceState('idle');

      if (asrRes.fallbackToBrowserAsr) {
        startBrowserVoiceFallback({
          notice:
            asrRes.message ||
            '本地语音识别暂不可用，已切到浏览器语音识别，请再说一次'
        });
        return;
      }

      showToast(asrRes.message || '没听清刚才那句话，可以再试一次。', 3000);
    } catch {
      voiceProcessing = false;
      chatView?.setVoiceState('idle');
      startBrowserVoiceFallback({
        notice: '本地语音识别异常，已切到浏览器语音识别，请再说一次'
      });
    } finally {
      if (voiceProcessing) {
        voiceProcessing = false;
        chatView?.setVoiceState('idle');
      }
    }
  }

  async function handleVoiceToggle() {
    if (offlineState.active || voiceProcessing) return;

    const currentMode = voiceRecorder.getMode();
    if (currentMode === 'recording_backend') {
      const rec = await voiceRecorder.stopBackendRecording();
      await processBackendRecording(rec);
      return;
    }

    if (currentMode === 'recognizing_browser') {
      voiceRecorder.stopBrowserRecognition();
      chatView?.setVoiceState('idle');
      return;
    }

    // Interrupt active generation or playing audio immediately before listening
    if (activeTurn && !activeTurn.settled) {
      stopActiveTurn('voice_input_interrupt');
    } else if (lipSync.isSpeaking()) {
      playbackEngine.stopLocal({ reason: 'voice_input_interrupt' });
    }

    if (isWsModeActive()) {
      const startRes = await voiceRecorder.startBackendRecording();
      if (startRes.ok) {
        chatView?.setVoiceState('recording', { label: '说完' });
        showToast('正在录音，说完再点一次即可发送');
        return;
      }
      if (startRes.reason === 'permission_denied' || startRes.reason === 'device_not_found') {
        showToast(startRes.message || '无法访问麦克风，请检查浏览器权限。', 3400);
        return;
      }
      // MediaRecorder unavailable -> gracefully fall back to browser SpeechRecognition
      startBrowserVoiceFallback({
        notice: startRes.message || '已切换浏览器原生中文语音识别'
      });
      return;
    }

    // Local Python backend not enabled -> directly use browser native Chinese SpeechRecognition
    startBrowserVoiceFallback();
  }

  // Offline Read-Only Mode Transitions
  function enterOfflineReadOnly({
    sourceLabel = '本机当前快照',
    offlineHistory = null,
    offlineMemories = null,
    offlineJournal = null,
    sceneTitle = null,
    pose = null
  } = {}) {
    if (activeTurn && !activeTurn.settled) {
      stopActiveTurn('offline_enter');
    }
    voiceProcessing = false;
    voiceRecorder.dispose();

    const snap = kernel.getSnapshot();
    offlineState = {
      active: true,
      sourceLabel,
      history: offlineHistory ? offlineHistory.slice() : history.slice(),
      memories: offlineMemories ? offlineMemories.slice() : confirmedMemories.slice(),
      journal: offlineJournal ? offlineJournal.slice() : storyJournal.slice(),
      sceneTitle: sceneTitle || snap.sceneTitle || EPISODE_TITLE,
      pose: pose || snap.pose || 'towel'
    };

    stageView.update({
      sceneTitle: offlineState.sceneTitle,
      pose: offlineState.pose,
      catchupHint: null
    });
    chatView.setOfflineReadOnly(true);
    chatView.renderMessages(offlineState.history, { episodeTitle: offlineState.sceneTitle });
    refreshOutboundSummary();
    syncHeaderAndKeyUI({ autoTogglePanel: true });
    syncDrawerData();
    showToast(`已进入离线只读查看：${sourceLabel}`);
  }

  function exitOfflineReadOnly() {
    if (!offlineState.active) return;
    offlineState = {
      active: false,
      sourceLabel: null,
      history: [],
      memories: [],
      journal: [],
      sceneTitle: EPISODE_TITLE,
      pose: 'towel'
    };

    const snap = kernel.getSnapshot();
    stageView.update({
      sceneTitle: snap.sceneTitle,
      pose: snap.pose,
      nightAmbience: snap.nightAmbience,
      draftWatchEnabled: snap.draftWatchEnabled
    });
    chatView.setOfflineReadOnly(false);
    chatView.renderMessages(history, { episodeTitle: snap.sceneTitle });
    refreshOutboundSummary();
    syncHeaderAndKeyUI({ autoTogglePanel: true });
    syncDrawerData();
    showToast('已退出离线只读模式');
  }

  async function refreshCatchupMiniScene({ prevTs = previousVisitedAt, fetchWeather = false } = {}) {
    if (fetchWeather && weatherCity) {
      latestWeather = await fetchOptionalCityWeather(weatherCity);
    }
    const card = planCatchupMiniScene({
      previousVisitedAt: prevTs,
      latestConfirmedMemory: confirmedMemories[0] || null,
      weather: weatherCity ? latestWeather : null
    });
    if (!offlineState.active) {
      stageView?.update({
        catchupCard: card,
        weatherCity
      });
    }
    return card;
  }

  // Mount UI Views
  stageView = createStageView({
    container: els.stageContainer,
    onToggleRainAudio: async (enabled) => {
      const res = await ambientAudio.setEnabled(enabled);
      kernel.setPreference({ rainAudioEnabled: res.enabled });
      stageView.update({ rainAudioEnabled: res.enabled });
      if (enabled && !res.supported) {
        showToast('当前浏览器不支持轻雨声音效');
      } else if (res.enabled) {
        showToast('已开启窗外轻雨与交互微音效');
      } else {
        showToast('已关闭轻雨声');
      }
    },
    onToggleNightAmbience: (enabled) => {
      kernel.setPreference({ nightAmbience: enabled });
      ambientAudio.playCue('pose');
      persistSessionSafe({ eventId: createId('pref_night') }).catch(() => {});
    },
    onToggleDraftWatch: (enabled) => {
      kernel.setPreference({ draftWatchEnabled: enabled });
      if (!enabled) {
        chatView?.resetDraftWatch();
      }
      persistSessionSafe({ eventId: createId('pref_watch') }).catch(() => {});
    },
    onToggleVad: async (enabled) => {
      if (!enabled) {
        handsFreeCall.stop();
        vadDetector.stop();
        stageView.setHandsFreeState('idle');
        showToast('已关闭免提通话');
        return;
      }
      if (isWsModeActive()) {
        const res = await handsFreeCall.start();
        if (res.ok) {
          showToast('已开启免提通话：开口自动打断，停顿自动识别发送', 3200);
        } else {
          stageView.setHandsFreeState('idle');
          showToast(res.error || '无法开启免提通话，请检查麦克风权限', 3200);
        }
        return;
      }
      // Without local Python ASR backend, still enable instant VAD barge-in interrupt
      const res = await vadDetector.start();
      if (res.ok) {
        stageView.setHandsFreeState('listening');
        showToast('已开启语音打断监听（连上本地 Python 后端即可解锁全自动免提通话）', 3600);
      } else {
        stageView.setHandsFreeState('idle');
        showToast(res.error || '无法开启麦克风语音打断', 3200);
      }
    },
    onPoseRendered: () => {
      ambientAudio.playCue('pose');
    },
    onStageNotice: (msg) => {
      if (msg) showToast(msg, 3400);
    },
    onSaveWeatherCity: async (city) => {
      weatherCity = setSavedWeatherCity(city);
      latestWeather = null;
      if (!weatherCity) {
        await refreshCatchupMiniScene({ fetchWeather: false });
        showToast('已关闭可选城市天气');
        return;
      }
      showToast(`已设置可选城市：${weatherCity}`);
      await refreshCatchupMiniScene({ fetchWeather: true });
    }
  });

  chatView = createChatView({
    messagesEl: els.messages,
    formEl: els.chatForm,
    inputEl: els.msgInput,
    voiceBtnEl: els.voiceRecordBtn,
    sendBtnEl: els.sendBtn,
    outboundSummaryEl: els.outboundSummary,
    rememberModalEl: els.rememberModal,
    rememberTextEl: els.rememberTextInput,
    rememberTagsEl: els.rememberTagsInput,
    rememberConfirmBtnEl: els.rememberConfirmBtn,
    rememberCancelBtnEl: els.rememberCancelBtn,
    rememberCloseBtnEl: els.rememberModalClose,
    onSend: (text) => {
      handleSend(text);
    },
    onStop: () => {
      stopActiveTurn('user_stop');
    },
    onVoiceToggle: () => {
      handleVoiceToggle().catch(() => {});
    },
    onRememberConfirm: async ({ text, tags, sourceTurnId }) => {
      if (offlineState.active) return;
      try {
        await memoryStore.addConfirmedMemory({ text, tags, sourceTurnId });
        confirmedMemories = await memoryStore.listConfirmedMemories({ includeDeleted: false });
        ambientAudio.playCue('memory');
        refreshOutboundSummary();
        syncDrawerData();
        showToast('已写入「已确认记忆」');
      } catch (err) {
        showToast(err?.message || '保存记忆失败');
      }
    },
    onDraftWatchChange: (watching) => {
      const snap = kernel.getSnapshot();
      stageView.setDraftWatching(Boolean(watching) && Boolean(snap.draftWatchEnabled));
    }
  });

  async function switchScene(nextSceneId, { source = 'drawer_switch' } = {}) {
    if (offlineState.active) {
      showToast('请先退出离线只读模式再切换场景');
      return;
    }

    const targetCfg = getSceneConfig(nextSceneId);
    const currentSnap = kernel.getSnapshot();
    const isSameScene = currentSnap.sceneId === targetCfg.id;

    if (activeTurn && !activeTurn.settled) {
      stopActiveTurn('scene_switch');
    }
    sessionEpoch += 1;

    updateUrlSceneParam(targetCfg.id, source);
    document.title = `小涛 · ${targetCfg.shortTitle}`;

    if (!isSameScene || history.length <= 1) {
      history = createOpeningHistory(targetCfg.id);
    }

    const switched = kernel.enterScene({
      source,
      sceneId: targetCfg.id,
      latestConfirmedMemory: confirmedMemories[0] || null
    });
    await persistSessionSafe({ eventId: createId('scene_switch') });

    stageView.update({
      sceneTitle: switched.state.sceneTitle,
      pose: switched.state.pose,
      nightAmbience: switched.state.nightAmbience,
      draftWatchEnabled: switched.state.draftWatchEnabled
    });
    chatView.renderMessages(history, { episodeTitle: switched.state.sceneTitle });
    refreshOutboundSummary();
    syncHeaderAndKeyUI();
    syncDrawerData();

    if (switched.gentleHint) {
      showToast(`已切换《${targetCfg.shortTitle}》· ${switched.gentleHint}`, 3600);
    } else {
      showToast(`已切换至${targetCfg.title}`);
    }
  }

  drawerView = createDrawerView({
    overlayEl: els.drawerOverlay,
    backdropEl: els.drawerBackdrop,
    panelEl: els.drawerPanel,
    onSwitchScene: async (nextSceneId) => {
      await switchScene(nextSceneId, { source: 'drawer_switch' });
    },
    onCopyCardUrl: async (cardInfo) => {
      if (cardInfo?.url) {
        showToast(`已复制贴片短链（${cardInfo.ndefBytes} B）`);
      }
    },
    onNfcFeedback: (fb) => {
      if (fb?.text) {
        showToast(fb.text, 3200);
      }
    },
    onAddMemory: async ({ text, tags }) => {
      if (offlineState.active) return;
      try {
        await memoryStore.addConfirmedMemory({ text, tags });
        confirmedMemories = await memoryStore.listConfirmedMemories({ includeDeleted: false });
        refreshOutboundSummary();
        syncDrawerData();
        showToast('已新增一条确认记忆');
      } catch (err) {
        showToast(err?.message || '新增记忆失败');
      }
    },
    onUpdateMemory: async (id, { text, tags }) => {
      if (offlineState.active) return;
      try {
        await memoryStore.updateConfirmedMemory(id, { text, tags });
        confirmedMemories = await memoryStore.listConfirmedMemories({ includeDeleted: false });
        refreshOutboundSummary();
        syncDrawerData();
        showToast('记忆已更正');
      } catch (err) {
        showToast(err?.message || '更正记忆失败');
      }
    },
    onDeleteMemory: async (id) => {
      if (offlineState.active) return;
      try {
        await memoryStore.deleteConfirmedMemory(id);
        confirmedMemories = await memoryStore.listConfirmedMemories({ includeDeleted: false });
        refreshOutboundSummary();
        syncDrawerData();
        showToast('已删除该条记忆');
      } catch (err) {
        showToast(err?.message || '删除记忆失败');
      }
    },
    onAddJournal: async ({ text }) => {
      if (offlineState.active) return;
      try {
        const snap = kernel.getSnapshot();
        await memoryStore.addJournalEntry({
          text,
          turnId: snap.turnCounter || null
        });
        storyJournal = await memoryStore.listJournalEntries();
        syncDrawerData();
        showToast('已记入剧情手账');
      } catch (err) {
        showToast(err?.message || '记录手账失败');
      }
    },
    onExportArchive: async () => {
      if (offlineState.active) {
        showToast('当前为离线只读模式，请先退出后再导出本机档案');
        return;
      }
      drawerView?.update({ archiveFeedback: null });
      archivePassModal.open({
        title: '设置档案加密口令',
        desc: '采用 PBKDF2-SHA256 + AES-256-GCM 标准加密导出，强制剥离任何 API Key。请务必牢记口令，遗忘后无法找回。',
        submitLabel: '加密导出',
        confirmPassphrase: true,
        placeholder: '设置导出加密口令...',
        onSubmit: async (passphrase, { showError, close }) => {
          try {
            const archive = await memoryStore.exportArchive({
              sessionId: SESSION_ID,
              includeHistory: true,
              encryptor: createArchiveEncryptor(passphrase)
            });
            downloadJsonFile(`xiaotao-${formatFileStamp()}.xiaotao.json`, archive);
            close();
            syncDrawerData();
            drawerView?.update({
              archiveFeedback: {
                type: 'ok',
                text: '已加密导出 .xiaotao.json 档案（PBKDF2 + AES-256-GCM 保护，不含 API Key）'
              }
            });
            showToast('已加密导出 .xiaotao.json 档案（不含 API Key）');
          } catch (err) {
            showError(err?.message || '加密导出档案失败，请重试');
          }
        }
      });
    },
    onImportArchive: async (file) => {
      if (offlineState.active) return;
      drawerView?.update({ archiveFeedback: null });

      let rawText = '';
      try {
        rawText = await file.text();
      } catch {
        const msg = '读取档案文件失败，原数据未改动';
        drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
        showToast(msg, 3200);
        return;
      }

      if (isEncryptedArchive(rawText)) {
        try {
          inspectArchiveEnvelope(rawText);
        } catch (err) {
          const msg = err?.message || '加密档案格式损坏或版本不兼容，已原子拒绝恢复';
          drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
          showToast(msg, 3400);
          return;
        }

        archivePassModal.open({
          title: '输入档案解密口令',
          desc: `文件「${file.name || '加密档案'}」受口令加密保护。输入正确口令即可恢复；口令错误不会改动当前本机数据。`,
          submitLabel: '解密并恢复',
          confirmPassphrase: false,
          placeholder: '输入该档案的解密口令...',
          onSubmit: async (passphrase, { showError, close }) => {
            try {
              const res = await memoryStore.importArchive(rawText, {
                sessionId: SESSION_ID,
                decryptor: createArchiveDecryptor(passphrase)
              });
              if (activeTurn && !activeTurn.settled) {
                stopActiveTurn('archive_import');
              }
              sessionEpoch += 1;
              close();
              await reloadFromStore();
              drawerView?.update({
                archiveFeedback: {
                  type: 'ok',
                  text: `加密档案恢复成功：${res.counts.history} 条对话，${res.counts.confirmedMemories} 条已确认记忆，${res.counts.storyJournal} 条手账`
                }
              });
              showToast(
                `档案恢复成功：${res.counts.history} 条对话，${res.counts.confirmedMemories} 条记忆`
              );
            } catch (err) {
              if (
                err instanceof ArchiveCryptoError &&
                (err.code === 'DECRYPT_AUTH_FAILED' || err.code === 'PASSPHRASE_REQUIRED')
              ) {
                showError('口令不正确，无法解密该档案；请核对后重试（本机原有数据未受任何影响）');
                return;
              }
              close();
              const msg = err?.message || '档案解密校验失败，原数据未改动';
              drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
              showToast(msg, 3400);
            }
          }
        });
        return;
      }

      try {
        const res = await memoryStore.importArchive(rawText, { sessionId: SESSION_ID });
        if (activeTurn && !activeTurn.settled) {
          stopActiveTurn('archive_import');
        }
        sessionEpoch += 1;
        await reloadFromStore();
        drawerView?.update({
          archiveFeedback: {
            type: 'ok',
            text: `档案恢复成功：${res.counts.history} 条对话，${res.counts.confirmedMemories} 条已确认记忆`
          }
        });
        showToast(
          `档案恢复成功：${res.counts.history} 条对话，${res.counts.confirmedMemories} 条记忆`
        );
      } catch (err) {
        const msg = err?.message || '导入档案失败，原数据未改动';
        drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
        showToast(msg, 3400);
      }
    },
    onImportOfflinePreview: async (file) => {
      drawerView?.update({ archiveFeedback: null });

      let rawText = '';
      try {
        rawText = await file.text();
      } catch {
        const msg = '读取预览文件失败';
        drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
        showToast(msg, 3200);
        return;
      }

      const activateOfflinePreview = (preview, label) => {
        enterOfflineReadOnly({
          sourceLabel: label,
          offlineHistory: preview.history.length > 0 ? preview.history : createOpeningHistory(),
          offlineMemories: preview.confirmedMemories,
          offlineJournal: preview.storyJournal,
          sceneTitle: preview.sceneSnapshot?.sceneTitle || EPISODE_TITLE,
          pose: preview.sceneSnapshot?.pose || 'towel'
        });
        drawerView?.update({
          archiveFeedback: {
            type: 'ok',
            text: `已进入离线只读预览：${label}（未覆盖本机存储）`
          }
        });
      };

      if (isEncryptedArchive(rawText)) {
        try {
          inspectArchiveEnvelope(rawText);
        } catch (err) {
          const msg = err?.message || '加密档案已损坏或版本不兼容，无法预览';
          drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
          showToast(msg, 3400);
          return;
        }

        archivePassModal.open({
          title: '解密并只读预览档案',
          desc: `离线打开「${file.name || '加密档案'}」：无需联网、无需填写 API Key，仅在内存中解密浏览，绝不覆盖本机当前数据。`,
          submitLabel: '解密预览',
          confirmPassphrase: false,
          placeholder: '输入该档案的解密口令...',
          onSubmit: async (passphrase, { showError, close }) => {
            try {
              const preview = await parseArchiveForOfflinePreview(rawText, { passphrase });
              close();
              activateOfflinePreview(preview, `${file.name || '加密档案'}（解密只读）`);
            } catch (err) {
              if (
                err instanceof ArchiveCryptoError &&
                (err.code === 'DECRYPT_AUTH_FAILED' || err.code === 'PASSPHRASE_REQUIRED')
              ) {
                showError('口令不正确，无法解密预览；请重新输入口令（本机存储未受影响）');
                return;
              }
              close();
              const msg = err?.message || '无法解密预览该档案文件';
              drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
              showToast(msg, 3400);
            }
          }
        });
        return;
      }

      try {
        const preview = await parseArchiveForOfflinePreview(rawText);
        activateOfflinePreview(preview, file.name || '已导入档案');
      } catch (err) {
        const msg = err?.message || '无法解析档案文件';
        drawerView?.update({ archiveFeedback: { type: 'error', text: msg } });
        showToast(msg, 3400);
      }
    },
    onToggleOfflineMode: async (enter) => {
      if (enter) {
        enterOfflineReadOnly({ sourceLabel: '本机当前快照' });
      } else {
        exitOfflineReadOnly();
      }
    },
    onExportDiagnostics: () => {
      try {
        const meta = diagnostics.exportMetadata();
        downloadJsonFile(`xiaotao-diagnostics-${formatFileStamp()}.json`, meta);
        showToast('已导出脱敏诊断元数据');
      } catch (err) {
        showToast(err?.message || '导出诊断失败');
      }
    },
    onClearAllData: async () => {
      const confirmed = window.confirm(
        '确定彻底清除本机全部数据吗？对话记录、已确认记忆、剧情手账及已保存的 API Key 都会被清空。'
      );
      if (!confirmed) return;

      if (activeTurn && !activeTurn.settled) {
        stopActiveTurn('clear_all');
      }
      sessionEpoch += 1;

      await memoryStore.clearAllData();
      clearApiKey();
      clearSavedWsUrl();
      wsBackendUrl = '';
      wsBackendEnabled = false;
      wsBackend.setUrl('');
      wsBackend.disconnect('clear_all');
      lipSync.stopAll();
      vadDetector.stop();
      voiceProcessing = false;
      voiceRecorder.dispose();
      clearSavedWeatherCity();
      weatherCity = '';
      latestWeather = null;
      await ambientAudio.setEnabled(false);
      for (const legacyKey of LEGACY_HISTORY_KEYS) {
        try {
          window.localStorage.removeItem(legacyKey);
        } catch {}
      }
      diagnostics.clear();

      offlineState.active = false;
      offlineState.sourceLabel = null;
      confirmedMemories = [];
      storyJournal = [];
      storeRevision = 0;
      const clearSceneId = kernel.getSnapshot().sceneId || urlScene.sceneId;
      history = createOpeningHistory(clearSceneId);

      const freshEntry = kernel.enterScene({
        source: 'clear_all',
        sceneId: clearSceneId,
        latestConfirmedMemory: null
      });
      await persistSessionSafe({ eventId: createId('clear_init') });

      chatView.setOfflineReadOnly(false);
      stageView.update({
        sceneTitle: freshEntry.state.sceneTitle,
        pose: freshEntry.state.pose,
        nightAmbience: freshEntry.state.nightAmbience,
        rainAudioEnabled: false,
        draftWatchEnabled: freshEntry.state.draftWatchEnabled,
        weatherCity: '',
        catchupCard: null
      });
      chatView.renderMessages(history, { episodeTitle: freshEntry.state.sceneTitle });
      refreshOutboundSummary();
      syncHeaderAndKeyUI({ autoTogglePanel: true });
      syncDrawerData();
      drawerView.close();
      showToast('已彻底清除本机全部数据');
    }
  });

  // Subscribe kernel state -> stageView & header
  kernel.subscribe((snap) => {
    if (offlineState.active) return;
    stageView.update({
      sceneTitle: snap.sceneTitle,
      pose: snap.pose,
      nightAmbience: snap.nightAmbience,
      rainAudioEnabled: snap.rainAudioEnabled,
      draftWatchEnabled: snap.draftWatchEnabled
    });
    syncHeaderAndKeyUI();
  });

  // Multi-tab BroadcastChannel synchronization
  memoryStore.onRemoteSync(async () => {
    if (offlineState.active) return;
    if (activeTurn && !activeTurn.settled) return;
    try {
      await reloadFromStore();
    } catch {
      // Ignore transient sync read errors
    }
  });

  // Header & API Key Panel Events
  els.toggleKeyBtn?.addEventListener('click', () => {
    const isHidden = els.keyPanel.classList.toggle('hidden');
    els.toggleKeyBtn.setAttribute('aria-expanded', String(!isHidden));
    if (!isHidden) {
      els.apiKeyInput?.focus();
    }
  });

  els.openDrawerBtn?.addEventListener('click', () => {
    ambientAudio.playCue('paper');
    syncDrawerData();
    drawerView.open();
  });

  els.resetSceneBtn?.addEventListener('click', async () => {
    if (offlineState.active) {
      showToast('请先退出离线只读模式');
      return;
    }
    const activeSceneCfg = getSceneConfig(kernel.getSnapshot().sceneId);
    const ok = window.confirm(
      `确定重新开始《${activeSceneCfg.shortTitle}》这一集吗？当前对话记录会被重置（已确认记忆与手账保留）。`
    );
    if (!ok) return;

    if (activeTurn && !activeTurn.settled) {
      stopActiveTurn('scene_reset');
    }
    sessionEpoch += 1;

    history = createOpeningHistory(activeSceneCfg.id);
    const reEntered = kernel.enterScene({
      source: 'user_reset',
      sceneId: activeSceneCfg.id,
      latestConfirmedMemory: confirmedMemories[0] || null
    });
    await persistSessionSafe({ eventId: createId('reset_save') });

    const resetCard = planCatchupMiniScene({
      previousVisitedAt: Date.now() - 1000,
      latestConfirmedMemory: confirmedMemories[0] || null,
      weather: weatherCity ? latestWeather : null
    });

    stageView.update({
      sceneTitle: reEntered.state.sceneTitle,
      pose: reEntered.state.pose,
      catchupCard: resetCard,
      weatherCity
    });
    chatView.renderMessages(history, { episodeTitle: reEntered.state.sceneTitle });
    refreshOutboundSummary();
    syncHeaderAndKeyUI();
    syncDrawerData();
    showToast(`已重新开始《${activeSceneCfg.shortTitle}》`);
  });

  els.toggleEyeBtn?.addEventListener('click', () => {
    const masked = els.apiKeyInput.type === 'password';
    els.apiKeyInput.type = masked ? 'text' : 'password';
    els.toggleEyeBtn.textContent = masked ? '隐藏' : '显示';
  });

  els.saveKeyBtn?.addEventListener('click', () => {
    const keyVal = els.apiKeyInput.value.trim();
    const rememberOnDevice = Boolean(els.rememberKeyCheckbox?.checked);
    setApiKey(keyVal, { rememberOnDevice });
    setModel(els.modelSelect.value);
    showKeyNotice(
      keyVal
        ? (rememberOnDevice
            ? 'API Key 已保存在本机 localStorage（公用设备请记得清除）。'
            : 'API Key 已保存在当前标签页会话（关闭标签页后自动清除）。')
        : 'API Key 已清空。'
    );
    syncHeaderAndKeyUI({ autoTogglePanel: Boolean(keyVal) });
    if (keyVal) {
      showToast('API Key 已保存');
    }
  });

  els.apiKeyInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      els.saveKeyBtn?.click();
    }
  });

  els.modelSelect?.addEventListener('change', () => {
    setModel(els.modelSelect.value);
    showToast(`已切换模型：${els.modelSelect.value}`);
  });

  els.clearKeyBtn?.addEventListener('click', () => {
    clearApiKey();
    if (els.apiKeyInput) els.apiKeyInput.value = '';
    if (els.rememberKeyCheckbox) els.rememberKeyCheckbox.checked = false;
    showKeyNotice('已清除本机和当前会话中的 API Key。');
    syncHeaderAndKeyUI();
    showToast('API Key 已清除');
  });

  els.saveWsBtn?.addEventListener('click', () => {
    const raw = els.wsUrlInput ? els.wsUrlInput.value.trim() : '';
    if (!raw) {
      clearSavedWsUrl();
      wsBackendUrl = '';
      wsBackendEnabled = false;
      wsBackend.setUrl('');
      wsBackend.disconnect('cleared');
      showKeyNotice('已清空本地语音后端地址，当前走浏览器直连 DeepSeek。');
      syncHeaderAndKeyUI();
      showToast('已切换为浏览器直连模式');
      return;
    }
    const normalized = normalizeWsUrl(raw);
    if (!normalized) {
      showKeyNotice('WS 地址格式不正确，请填写如 ws://127.0.0.1:8000/ws/chat');
      return;
    }
    wsBackendUrl = setSavedWsUrl(normalized);
    wsBackend.setUrl(wsBackendUrl);
    wsBackendEnabled = setWsBackendEnabled(true);
    if (els.wsUrlInput) els.wsUrlInput.value = wsBackendUrl;
    showKeyNotice(`已保存本地语音后端：${wsBackendUrl}（仅保存地址，不含 API Key）。`);
    syncHeaderAndKeyUI();
    showToast('本地语音后端地址已保存并启用');
  });

  els.wsUrlInput?.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      els.saveWsBtn?.click();
    }
  });

  els.testWsBtn?.addEventListener('click', async () => {
    const raw = (els.wsUrlInput?.value || wsBackendUrl || '').trim();
    if (!raw) {
      showKeyNotice('请先填写本地 Python 语音后端 WS 地址，例如 ws://127.0.0.1:8000/ws/chat');
      els.wsUrlInput?.focus();
      return;
    }
    if (els.testWsBtn) {
      els.testWsBtn.disabled = true;
      els.testWsBtn.textContent = '测试中...';
    }
    try {
      const res = await wsBackend.checkHealth(raw);
      if (res.ok) {
        showKeyNotice(`本地语音后端连通正常（耗时 ${res.latencyMs ?? 0}ms）：${res.url}`);
        showToast('本地语音后端连通正常');
      } else {
        showKeyNotice(res.error || '本地语音后端连通失败，请确认 Python 服务已启动。');
        showToast('本地语音后端连通失败', 3000);
      }
    } finally {
      if (els.testWsBtn) {
        els.testWsBtn.disabled = false;
        els.testWsBtn.textContent = '连通测试';
      }
    }
  });

  els.wsEnabledCheckbox?.addEventListener('change', () => {
    const wantEnable = Boolean(els.wsEnabledCheckbox.checked);
    if (wantEnable && !wsBackendUrl) {
      els.wsEnabledCheckbox.checked = false;
      showKeyNotice('请先填写并保存本地语音后端 WS 地址。');
      return;
    }
    wsBackendEnabled = setWsBackendEnabled(wantEnable);
    if (!wantEnable) {
      wsBackend.disconnect('user_disabled');
      showKeyNotice('已切回浏览器直连 DeepSeek 模式。');
      showToast('已切回浏览器直连');
    } else {
      showKeyNotice(`已优先启用本地语音后端：${wsBackendUrl}`);
      showToast('已启用本地语音后端');
    }
    syncHeaderAndKeyUI();
  });

  els.clearWsBtn?.addEventListener('click', () => {
    clearSavedWsUrl();
    wsBackendUrl = '';
    wsBackendEnabled = false;
    wsBackend.setUrl('');
    wsBackend.disconnect('user_clear');
    if (els.wsUrlInput) els.wsUrlInput.value = '';
    showKeyNotice('已清除本地语音后端地址，当前走浏览器直连 DeepSeek。');
    syncHeaderAndKeyUI();
    showToast('已清除本地后端地址');
  });

  els.voiceEntryBtn?.addEventListener('click', async () => {
    const snap = kernel.getSnapshot();
    const res = await realtimeVoice.connect({
      sessionId: SESSION_ID,
      turnId: snap.turnCounter,
      runId: snap.activeRunId,
      sceneRevision: snap.sceneRevision
    });
    syncDrawerData();
    if (res.fallbackToText) {
      showKeyNotice(res.userMessage);
      showToast(res.userMessage, 3200);
    }
  });

  els.exitOfflineQuickBtn?.addEventListener('click', () => {
    exitOfflineReadOnly();
  });

  // Initial render & persist opening state if needed
  const initialCatchup = planCatchupMiniScene({
    previousVisitedAt,
    latestConfirmedMemory: confirmedMemories[0] || null,
    weather: null
  });

  stageView.update({
    sceneTitle: entryResult.state.sceneTitle,
    pose: initialCatchup?.poseHint || entryResult.state.pose,
    nightAmbience: entryResult.state.nightAmbience,
    rainAudioEnabled: false,
    vadListening: false,
    draftWatchEnabled: entryResult.state.draftWatchEnabled,
    weatherCity,
    catchupCard: initialCatchup
  });
  chatView.renderMessages(history, { episodeTitle: entryResult.state.sceneTitle });
  refreshOutboundSummary();
  syncHeaderAndKeyUI({ autoTogglePanel: true });
  syncDrawerData();

  if (weatherCity) {
    refreshCatchupMiniScene({ prevTs: previousVisitedAt, fetchWeather: true }).catch(() => {});
  }

  // Multimodal Vision Capture UI (opt-in only: photo / single camera frame / single screen frame)
  const visionMenuBtn = document.getElementById('visionMenuBtn');
  const visionMenu = document.getElementById('visionMenu');
  const visionPhotoInput = document.getElementById('visionPhotoInput');
  const visionPickPhotoBtn = document.getElementById('visionPickPhotoBtn');
  const visionTakeCamBtn = document.getElementById('visionTakeCamBtn');
  const visionCapScreenBtn = document.getElementById('visionCapScreenBtn');
  const visionClearBtn = document.getElementById('visionClearBtn');

  function closeVisionMenu() {
    visionMenu?.classList.add('hidden');
    visionMenuBtn?.setAttribute('aria-expanded', 'false');
  }

  visionMenuBtn?.addEventListener('click', (e) => {
    e.stopPropagation();
    if (offlineState.active) return;
    const isHidden = visionMenu?.classList.toggle('hidden');
    visionMenuBtn.setAttribute('aria-expanded', String(!isHidden));
  });

  document.addEventListener('click', (e) => {
    if (!visionMenu || visionMenu.classList.contains('hidden')) return;
    if (!visionMenu.contains(e.target) && e.target !== visionMenuBtn) {
      closeVisionMenu();
    }
  });

  visionClearBtn?.addEventListener('click', () => {
    setPendingImage(null);
  });

  visionPickPhotoBtn?.addEventListener('click', () => {
    closeVisionMenu();
    visionPhotoInput?.click();
  });

  visionPhotoInput?.addEventListener('change', async () => {
    const file = visionPhotoInput.files?.[0];
    visionPhotoInput.value = '';
    if (!file) return;
    try {
      const compressed = await compressImageBlobToDataUrl(file);
      setPendingImage(createVisionAttachment({
        ...compressed,
        source: 'photo',
        label: `照片：${file.name.slice(0, 18)}`
      }));
      showToast('已附带照片（仅本轮发送，不存档案）');
    } catch (err) {
      showToast(err?.message || '处理照片失败', 3000);
    }
  });

  visionTakeCamBtn?.addEventListener('click', async () => {
    closeVisionMenu();
    try {
      showToast('正在开启摄像头拍一帧（拍完立即关闭）...');
      const snap = await captureCameraSnapshot();
      setPendingImage(createVisionAttachment({
        ...snap,
        source: 'camera',
        label: '摄像头抓拍'
      }));
      showToast('已抓拍 1 帧并关闭摄像头（仅本轮发送）');
    } catch (err) {
      showToast(err?.message || '无法使用摄像头拍照', 3200);
    }
  });

  visionCapScreenBtn?.addEventListener('click', async () => {
    closeVisionMenu();
    try {
      const snap = await captureScreenSnapshot();
      setPendingImage(createVisionAttachment({
        ...snap,
        source: 'screen',
        label: '当前屏幕截图'
      }));
      showToast('已截取 1 帧屏幕并关闭共享（仅本轮发送）');
    } catch (err) {
      showToast(err?.message || '无法截取屏幕画面', 3200);
    }
  });

  // Desktop Transparent Pet Mode (?mode=pet)
  const urlMode = new URLSearchParams(window.location.search).get('mode');
  if (urlMode === 'pet') {
    document.documentElement.dataset.mode = 'pet';
    stageView.setTransparentBackground(true);
    stageView.setAvatarMode('vrm3d').catch(() => {});
  }

  window.addEventListener('beforeunload', () => {
    handsFreeCall.stop();
    ambientAudio.dispose();
    lipSync.dispose();
    vadDetector.dispose();
    voiceRecorder.dispose();
    wsBackend.dispose();
    stageView?.dispose?.();
  });

  if (entryResult.gentleHint && !offlineState.active) {
    showToast(entryResult.gentleHint, 3600);
  }

  if (!loadedSession || !Array.isArray(loadedSession.messages) || loadedSession.messages.length === 0) {
    await persistSessionSafe({ eventId: createId('init_open') });
  } else {
    await persistSessionSafe({ eventId: createId('init_scene') });
  }

  // Safely register PWA Service Worker on HTTPS or localhost (silent no-op on failure)
  registerServiceWorkerSafe();
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', () => {
    bootstrap().catch((err) => {
      console.error('Xiaotao bootstrap failed:', err);
    });
  });
} else {
  bootstrap().catch((err) => {
    console.error('Xiaotao bootstrap failed:', err);
  });
}
