import React, { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';

import { createId } from '../core/events.js';
import {
  DEFAULT_CHARACTER_ID,
  createCharacterStore,
  normalizeFaceRig,
  resolveCharacterActivity
} from '../core/characterStore.js';
import {
  createHermesMemoryStore,
  extractHeuristicCandidates
} from '../core/hermesMemory.js';
import {
  createDreamLlmCaller,
  runDreamConsolidation,
  shouldTriggerDream
} from '../core/dreamConsolidator.js';
import {
  checkLateNightRestNudge,
  evaluateUserInputSafety
} from '../core/safetyGuardrail.js';
import { PLUGIN_SLOTS, createPluginRegistry } from '../core/pluginRegistry.js';
import {
  DEEP_LINK_ACTIONS,
  buildCheckinGreeting,
  parseDeepLinkParams,
  resolveDeepLinkCharacter
} from '../core/deepLinkRouter.js';
import {
  FOCUS_POMODORO_PLUGIN_ID,
  LATE_NIGHT_SLEEP_PLUGIN_ID,
  WATCH_TOGETHER_PLUGIN_ID,
  createBrowserScreenSampler,
  createFocusPomodoroController,
  createLateNightSleepController,
  createWatchTogetherController,
  registerSprint2BuiltinPlugins
} from '../plugins/index.js';
import {
  PROACTIVE_WHISPER_PROMPT_DIRECTIVE,
  parseProactiveWhisperResult
} from '../plugins/watchTogetherPlugin.js';
import {
  DEFAULT_BASE_URL,
  DEFAULT_MODEL,
  buildBoundedContext,
  clearApiKey,
  clearVisionApiKey,
  getProviderConfig,
  getVisionReadiness,
  isLocalEndpoint,
  resolveModelRoute,
  setProviderConfig
} from '../adapters/modelAdapter.js';
import { createDeepSeekTextAdapter } from '../adapters/deepseekText.js';
import {
  clearSavedWsUrl,
  createWsBackendAdapter,
  getSavedWsUrl,
  getWsBackendEnabled,
  setSavedWsUrl,
  setWsBackendEnabled
} from '../adapters/wsBackend.js';

import {
  AVATAR_MODES,
  createAvatarDriverManager,
  mapActionToPose,
  mapPoseToExpression
} from '../stage/avatarDriver.js';
import { createLivePhotoDriver } from '../stage/livePhotoDriver.js';
import { createChibi25dDriver } from '../stage/chibi25dDriver.js';
import { createVrmDriver } from '../stage/vrmDriver.js';
import { createLipSyncController } from '../stage/lipSync.js';
import { createTextCadenceLipSync } from '../stage/textCadenceLipSync.js';

import { createAmbientAudio } from '../runtime/ambientAudio.js';
import {
  createBrowserTtsController,
  getVoiceOutputEnabled,
  setVoiceOutputEnabled,
  splitIntoSpeechSentences
} from '../runtime/browserTts.js';
import { createVoiceRecorder } from '../runtime/voiceRecorder.js';
import { createHandsFreeCallController } from '../runtime/handsFreeCall.js';
import {
  captureCameraSnapshot,
  captureScreenSnapshot,
  compressImageBlobToDataUrl,
  createVisionAttachment,
  VISION_SOURCES
} from '../runtime/visionCapture.js';
import {
  OFFLINE_DEMO_BEATS,
  createOfflineDemoEngine,
  generateOfflineReply,
  getOfflineDemoReplyChips
} from '../core/offlineDemoEngine.js';

import { StagePanel } from './components/StagePanel.jsx';
import { TimelineChat } from './components/TimelineChat.jsx';
import { AppHeader } from './components/AppHeader.jsx';
import { TabBar } from './components/TabBar.jsx';
import { cn } from './lib/cn.js';

const InteractMenu = lazy(() => import('./components/InteractMenu.jsx')
  .then(({ InteractMenu }) => ({ default: InteractMenu })));
const SideSheet = lazy(() => import('./components/SideSheet.jsx')
  .then(({ SideSheet }) => ({ default: SideSheet })));
const AppearanceSheet = lazy(() => import('./components/AppearanceSheet.jsx')
  .then(({ AppearanceSheet }) => ({ default: AppearanceSheet })));
import {
  applyPalette,
  extractPaletteFromImage,
  loadAppearance,
  saveAppearance
} from './lib/appearance.js';
import { feedback, getFeedbackSettings, haptic, setFeedbackSettings } from './lib/feedback.js';
import { PluginSlotRenderer } from './plugins/PluginSlot.jsx';
import { resolveConversationActivity } from './lib/conversationActivity.js';

const CharacterStudioDrawer = lazy(() => import('./components/CharacterStudioDrawer.jsx')
  .then(({ CharacterStudioDrawer }) => ({ default: CharacterStudioDrawer })));
const MemoryDreamDrawer = lazy(() => import('./components/MemoryDreamDrawer.jsx')
  .then(({ MemoryDreamDrawer }) => ({ default: MemoryDreamDrawer })));
const PluginDockDrawer = lazy(() => import('./components/PluginDockDrawer.jsx')
  .then(({ PluginDockDrawer }) => ({ default: PluginDockDrawer })));
const SettingsModal = lazy(() => import('./components/SettingsModal.jsx')
  .then(({ SettingsModal }) => ({ default: SettingsModal })));

const THEME_STORAGE_KEY = 'companion_v4_theme';
const AVATAR_MODE_STORAGE_KEY = 'companion_v4_avatar_mode';
const PLUGIN_ENABLED_STORAGE_KEY = 'companion_v4_plugin_enabled_v1';

function loadSavedPluginEnabledMap() {
  try {
    const raw = localStorage.getItem(PLUGIN_ENABLED_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function savePluginEnabledMap(map) {
  try {
    localStorage.setItem(PLUGIN_ENABLED_STORAGE_KEY, JSON.stringify(map));
  } catch {}
}

function detectPetMode() {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('mode') === 'pet';
  } catch {
    return false;
  }
}



function mapCharAvatarModeToDriver(charMode) {
  if (charMode === 'vrm') return AVATAR_MODES.VRM_3D;
  if (charMode === '2.5d' || charMode === 'portrait') return AVATAR_MODES.CHIBI_25D;
  return AVATAR_MODES.LIVE_PHOTO;
}

export function App() {
  const isPetMode = useMemo(() => detectPetMode(), []);

  // Core singleton stores/engines (persist across renders)
  const charStoreRef = useRef(null);
  const hermesRef = useRef(null);
  const pluginRegRef = useRef(null);
  const deepseekRef = useRef(null);
  const wsAdapterRef = useRef(null);
  const avatarMgrRef = useRef(null);
  const lipSyncRef = useRef(null);
  const browserTtsRef = useRef(null);
  const offlineDemoRef = useRef(null);
  const ambientRef = useRef(null);
  const voiceRecRef = useRef(null);
  const handsFreeRef = useRef(null);
  const stageMountRef = useRef(null);
  const stageVisibleRef = useRef(true);

  // Sprint 2 built-in plugin controllers
  const watchTogetherRef = useRef(null);
  const screenSamplerRef = useRef(null);
  const pomodoroRef = useRef(null);
  const sleepRef = useRef(null);
  const runDreamRef = useRef(null);
  const deepLinkAppliedRef = useRef(false);

  // Active turn cancellation controller & fresh callback/race-guard refs
  const activeAbortRef = useRef(null);
  const activeRunIdRef = useRef(null);
  const sendPreparingRef = useRef(false);
  const sendSeqRef = useRef(0);
  const backendAudioActiveRunRef = useRef(null);
  const workspaceLoadSeqRef = useRef(0);
  const sendMessageRef = useRef(null);
  const stopCurrentTurnRef = useRef(null);
  const wsEnabledRef = useRef(false);
  const wsUrlRef = useRef('');
  const activeCharIdRef = useRef(DEFAULT_CHARACTER_ID);
  const sessionStartRef = useRef(Date.now());
  const lateNightDismissedRef = useRef(false);
  const voiceOutputEnabledRef = useRef(false);
  const voiceUserExplicitPrefRef = useRef(false);
  const typingListenTimerRef = useRef(null);
  const portraitTapTimerRef = useRef(null);
  const handlePortraitTapRef = useRef(null);
  const currentPoseRef = useRef('towel');

  // Watch-Together proactive whisper runtime refs
  const proactiveAbortRef = useRef(null);
  const proactiveRunIdRef = useRef(null);
  const proactiveInFlightRef = useRef(false);
  const lastComposerInputAtRef = useRef(0);
  const lastUserActivityAtRef = useRef(0);
  const proactiveRuntimeRef = useRef({});
  const triggerProactiveEvalRef = useRef(null);

  // App UI State
  const [ready, setReady] = useState(false);
  const [bootFailed, setBootFailed] = useState(false);
  const [browserOnline, setBrowserOnline] = useState(() => navigator.onLine);
  const [characters, setCharacters] = useState([]);
  const [activeCharId, setActiveCharId] = useState(DEFAULT_CHARACTER_ID);
  const [characterPhotoMap, setCharacterPhotoMap] = useState({});

  const [messages, setMessages] = useState([]);
  const [episodicSummary, setEpisodicSummary] = useState('');
  const [memoryDocs, setMemoryDocs] = useState({ userMd: '', memoryMd: '' });
  const [pendingCandidates, setPendingCandidates] = useState([]);
  const [tombstones, setTombstones] = useState([]);
  const [dreamLogs, setDreamLogs] = useState([]);
  const [dreamRunning, setDreamRunning] = useState(false);
  const [sendBusy, setSendBusy] = useState(false);

  const [plugins, setPlugins] = useState([]);
  const [watchTogetherState, setWatchTogetherState] = useState({
    active: false,
    paused: false,
    framesAccepted: 0,
    framesSkippedStatic: 0,
    framesSkippedThrottled: 0,
    lastDiffRatio: 0,
    minIntervalMs: 8000,
    diffThreshold: 0.08,
    proactiveEnabled: false,
    proactiveMuted: false,
    proactiveCooldownMs: 60000,
    proactiveCount10Min: 0,
    proactiveMaxPer10Min: 4,
    lastProactiveAt: null,
    hasSettledProactiveCandidate: false
  });
  const [pomodoroState, setPomodoroState] = useState({
    phase: 'idle',
    presetMinutes: 25,
    remainingSec: 25 * 60,
    formattedRemaining: '25:00',
    progress: 0,
    taskLabel: '',
    completedSessions: []
  });
  const [sleepState, setSleepState] = useState({
    phase: 'idle',
    durationMinutes: 30,
    remainingSec: 30 * 60,
    formattedRemaining: '30:00',
    rainVolume: 1,
    rainVolumePercent: 100,
    autoNightTheme: true,
    enableRainFade: true,
    autoDreamOnSleep: true
  });
  const [checkinCard, setCheckinCard] = useState(null);

  // Stage & playback state
  const [avatarMode, setAvatarMode] = useState(() => {
    try {
      const saved = localStorage.getItem(AVATAR_MODE_STORAGE_KEY);
      if (saved && Object.values(AVATAR_MODES).includes(saved)) return saved;
    } catch {}
    return AVATAR_MODES.LIVE_PHOTO;
  });
  const [avatarStatus, setAvatarStatus] = useState({ status: 'idle', message: '' });
  const [currentPose, setCurrentPose] = useState('towel');
  const [currentExpr, setCurrentExpr] = useState('neutral');
  const [isFullscreenCall, setIsFullscreenCall] = useState(false);

  // Theme & audio
  const [nightTheme, setNightTheme] = useState(() => {
    try {
      return localStorage.getItem(THEME_STORAGE_KEY) === 'night';
    } catch {
      return false;
    }
  });
  const [rainEnabled, setRainEnabled] = useState(false);
  const [voiceOutputEnabled, setVoiceOutputEnabledState] = useState(() =>
    getVoiceOutputEnabled({ fallback: false })
  );
  const [availableVoices, setAvailableVoices] = useState([]);

  // Offline demo & onboarding state
  const [offlineDemoActive, setOfflineDemoActive] = useState(false);
  const [offlineDemoBeat, setOfflineDemoBeat] = useState(OFFLINE_DEMO_BEATS.IDLE);
  const [unconfiguredPrompt, setUnconfiguredPrompt] = useState(null);

  // Streaming & composer state
  const [isStreaming, setIsStreaming] = useState(false);
  const [isPlayingVoice, setIsPlayingVoice] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveSubtitle, setLiveSubtitle] = useState('');
  const [attachedVision, setAttachedVision] = useState(null);
  const [visionDegradePrompt, setVisionDegradePrompt] = useState(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceInterimText, setVoiceInterimText] = useState('');
  const [callState, setCallState] = useState('idle');
  const [lateNightNudge, setLateNightNudge] = useState(null);

  // Connection & dual-channel provider settings
  const [providerConfig, setProviderConfigState] = useState(() => getProviderConfig());
  const apiKey = providerConfig.apiKey;
  const model = providerConfig.model || DEFAULT_MODEL;
  const [wsUrl, setWsUrlState] = useState(() => getSavedWsUrl());
  const [wsEnabled, setWsEnabledState] = useState(() => getWsBackendEnabled());
  const [wsStatus, setWsStatus] = useState(() => (getWsBackendEnabled() ? '已配置' : '浏览器直连'));

  // Drawers
  const [charDrawerOpen, setCharDrawerOpen] = useState(false);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [memoryDrawerTab, setMemoryDrawerTab] = useState('hermes');
  const [pluginDrawerOpen, setPluginDrawerOpen] = useState(false);
  const [pluginDrawerTab, setPluginDrawerTab] = useState('overview');
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsFocusVision, setSettingsFocusVision] = useState(false);

  // V5 shell: side sheet, appearance, interact menu, living-photo reactions
  const [sideSheetOpen, setSideSheetOpen] = useState(false);
  const [appearanceOpen, setAppearanceOpen] = useState(false);
  const [interactOpen, setInteractOpen] = useState(false);
  const [appearance, setAppearance] = useState(() => loadAppearance());
  const [autoPaletteVars, setAutoPaletteVars] = useState(null);
  const [feedbackPrefs, setFeedbackPrefs] = useState(() => getFeedbackSettings());
  const [stageAct, setStageAct] = useState(null);
  const [stageCaption, setStageCaption] = useState(null);
  const stageCaptionTimerRef = useRef(null);
  const fullscreenTriggerRef = useRef(null);
  const interactTriggerRef = useRef(null);
  const textLipSyncRef = useRef(null);
  const textLipRafRef = useRef(null);
  const [avatarTelemetry, setAvatarTelemetry] = useState(null);
  const [videoLoopSlots, setVideoLoopSlots] = useState({});

  const activeCharacter = useMemo(
    () => characters.find((c) => c.id === activeCharId) || characters[0] || null,
    [characters, activeCharId]
  );

  const offlineDemoChips = useMemo(
    () => getOfflineDemoReplyChips(activeCharacter),
    [activeCharacter]
  );

  const wsReady = Boolean(wsEnabled && wsUrl && (browserOnline || isLocalEndpoint(wsUrl)));
  const isLocalTextEndpoint = isLocalEndpoint(providerConfig.baseUrl || DEFAULT_BASE_URL);
  const textRouteReady = Boolean(wsReady || isLocalTextEndpoint || (browserOnline && providerConfig.apiKey));
  const visionReadiness = useMemo(
    () => getVisionReadiness(providerConfig, { wsReady }),
    [providerConfig, wsReady]
  );
  const visionReady = visionReadiness.ready;

  // Keep synchronous refs fresh on every render for callbacks/async timers
  wsEnabledRef.current = wsEnabled;
  wsUrlRef.current = wsUrl;
  activeCharIdRef.current = activeCharId;
  voiceOutputEnabledRef.current = voiceOutputEnabled;
  currentPoseRef.current = currentPose;

  handlePortraitTapRef.current = () => {
    avatarMgrRef.current?.triggerTapReaction?.();
    if (!activeRunIdRef.current) {
      avatarMgrRef.current?.setExpression?.('blush');
      setCurrentExpr('blush');
      if (portraitTapTimerRef.current) clearTimeout(portraitTapTimerRef.current);
      portraitTapTimerRef.current = setTimeout(() => {
        if (!activeRunIdRef.current) {
          const rest = mapPoseToExpression(currentPoseRef.current);
          avatarMgrRef.current?.setExpression?.(rest);
          setCurrentExpr(rest);
        }
      }, 1500);
    }
  };
  proactiveRuntimeRef.current = {
    visionReady,
    providerConfig,
    wsReady,
    isStreaming,
    activeCharacter,
    messages,
    memoryDocs,
    episodicSummary,
    currentPose,
    nightTheme
  };

  const abortProactiveWhisper = useCallback(() => {
    proactiveRunIdRef.current = null;
    proactiveInFlightRef.current = false;
    try {
      proactiveAbortRef.current?.abort?.();
    } catch {}
    proactiveAbortRef.current = null;
  }, []);

  const isUserCurrentlyTyping = useCallback((nowTs = Date.now()) => {
    if (nowTs - lastComposerInputAtRef.current < 6000) {
      return true;
    }
    try {
      const el = document.activeElement;
      if (el?.matches?.('textarea[aria-label="输入消息"]') && String(el.value || '').trim().length > 0) {
        return true;
      }
    } catch {}
    return false;
  }, []);

  // Auto-lock Watch-Together proactive commentary whenever vision model becomes unavailable
  useEffect(() => {
    if (!visionReady && watchTogetherRef.current?.getState?.().proactiveEnabled) {
      watchTogetherRef.current.setProactiveEnabled(false);
      abortProactiveWhisper();
    }
  }, [visionReady, abortProactiveWhisper]);

  // Helper to dispatch recorded backend audio to local SenseVoice ASR via wsBackend.sendAudioInput
  const dispatchBackendAudioToAsr = useCallback(async (recRes) => {
    if (!recRes?.audioBase64 || !wsEnabledRef.current || !wsUrlRef.current || !wsAdapterRef.current) {
      return;
    }
    try {
      const asr = await wsAdapterRef.current.sendAudioInput({
        audioBase64: recRes.audioBase64,
        mimeType: recRes.mimeType || 'audio/webm',
        sessionId: activeCharIdRef.current || DEFAULT_CHARACTER_ID
      });
      if (asr?.text?.trim()) {
        sendMessageRef.current?.(asr.text.trim());
      } else if (asr?.fallbackToBrowserAsr) {
        toast.info(asr.message || '本地语音识别不可用，可改用浏览器语音识别或直接打字');
      } else {
        toast.info(asr?.message || '没有听清说话内容，请再试一次');
      }
    } catch {
      toast.error('语音识别失败，请检查本地语音后端');
    }
  }, []);

  useEffect(() => {
    const updateOnline = () => setBrowserOnline(navigator.onLine);
    window.addEventListener('online', updateOnline);
    window.addEventListener('offline', updateOnline);
    updateOnline();
    return () => {
      window.removeEventListener('online', updateOnline);
      window.removeEventListener('offline', updateOnline);
    };
  }, []);

  // Apply day / night theme & pet mode class
  useEffect(() => {
    const root = document.documentElement;
    if (nightTheme) {
      root.setAttribute('data-theme', 'night');
    } else {
      root.removeAttribute('data-theme');
    }
    try {
      localStorage.setItem(THEME_STORAGE_KEY, nightTheme ? 'night' : 'day');
    } catch {}
    avatarMgrRef.current?.setNightAmbience?.(nightTheme);
  }, [nightTheme]);

  useEffect(() => {
    if (!isPetMode) return;
    document.documentElement.classList.add('pet-mode');
    document.body.classList.add('pet-mode');
    return () => {
      document.documentElement.classList.remove('pet-mode');
      document.body.classList.remove('pet-mode');
    };
  }, [isPetMode]);

  // Load a specific character's isolated Hermes timeline, docs, candidates, tombstones, dreamLogs & avatar assets
  const loadCharacterWorkspace = useCallback(async (charObj) => {
    if (!charObj || !hermesRef.current || !charStoreRef.current) return;
    const cid = charObj.id;
    const seq = ++workspaceLoadSeqRef.current;

    const [timeline, docs, cands, tombs, logs, photoAsset, vrmAsset, vidIdle, vidThink, vidSpeak, vidHappy] = await Promise.all([
      hermesRef.current.getTimeline(cid),
      hermesRef.current.getMemoryDocs(cid),
      hermesRef.current.listPendingCandidates(cid),
      hermesRef.current.listTombstones(cid),
      hermesRef.current.listDreamLogs(cid),
      charStoreRef.current.getCharacterAsset(cid, 'photo'),
      charStoreRef.current.getCharacterAsset(cid, 'vrm'),
      charStoreRef.current.getCharacterAsset(cid, 'video_idle'),
      charStoreRef.current.getCharacterAsset(cid, 'video_thinking'),
      charStoreRef.current.getCharacterAsset(cid, 'video_speaking'),
      charStoreRef.current.getCharacterAsset(cid, 'video_happy')
    ]);
    if (workspaceLoadSeqRef.current !== seq) return;

    let timelineMessages = Array.isArray(timeline?.messages) ? timeline.messages : [];
    if (timelineMessages.length === 0 && charObj.openingMessage) {
      const opening = {
        id: createId('open'),
        role: 'assistant',
        content: charObj.openingMessage,
        ts: Date.now()
      };
      await hermesRef.current.appendTurn(cid, opening);
      if (workspaceLoadSeqRef.current !== seq) return;
      timelineMessages = [opening];
    }

    setMessages(timelineMessages);
    setEpisodicSummary(timeline?.episodicSummary || '');
    setMemoryDocs(docs || { userMd: '', memoryMd: '' });
    setPendingCandidates(Array.isArray(cands) ? cands : []);
    setTombstones(Array.isArray(tombs) ? tombs : []);
    setDreamLogs(Array.isArray(logs) ? logs : []);
    setLiveSubtitle('');

    // Sync avatar photo / VRM asset
    const resolvedPhoto =
      (typeof photoAsset?.data === 'string' && photoAsset.data) ||
      charObj.defaultAvatarUrl ||
      './assets/xiaotao-idle.webp';

    setCharacterPhotoMap((prev) => ({ ...prev, [cid]: resolvedPhoto }));

    const slotBlobs = {
      idle: vidIdle?.data || null,
      thinking: vidThink?.data || null,
      speaking: vidSpeak?.data || null,
      happy: vidHappy?.data || null
    };
    setVideoLoopSlots({
      idle: Boolean(slotBlobs.idle),
      thinking: Boolean(slotBlobs.thinking),
      speaking: Boolean(slotBlobs.speaking),
      happy: Boolean(slotBlobs.happy)
    });

    if (avatarMgrRef.current) {
      avatarMgrRef.current.setPhotoSource(resolvedPhoto);
      avatarMgrRef.current.setFaceRig?.(charObj.faceRig || null);
      avatarMgrRef.current.setVideoLoops?.(slotBlobs);
      if (vrmAsset?.data && avatarMode === AVATAR_MODES.VRM_3D) {
        avatarMgrRef.current.loadCustomVrm(vrmAsset.data).catch(() => {});
      }
    }

    // Check cross-session idle Dreaming consolidation gently in background (online LLM if configured -> offline fallback)
    if (shouldTriggerDream(timeline, { minIdleHours: 6, minPendingTurns: 6 })) {
      const cfg = getProviderConfig();
      const idleLlmCaller = createDreamLlmCaller({
        apiUrl: cfg.baseUrl,
        apiKey: cfg.apiKey,
        model: cfg.model || DEFAULT_MODEL,
        wsEnabled: getWsBackendEnabled(),
        wsUrl: getSavedWsUrl()
      });
      runDreamConsolidation({
        characterId: cid,
        character: charObj,
        memoryStore: hermesRef.current,
        llmCaller: idleLlmCaller,
        pluginRegistry: pluginRegRef.current
      })
        .then(async (res) => {
          if (!res?.ok || activeCharIdRef.current !== cid) return;
          const [nextDocs, nextLogs, nextTimeline] = await Promise.all([
            hermesRef.current.getMemoryDocs(cid),
            hermesRef.current.listDreamLogs(cid),
            hermesRef.current.getTimeline(cid)
          ]);
          if (activeCharIdRef.current !== cid) return;
          setMemoryDocs(nextDocs);
          setDreamLogs(nextLogs);
          setEpisodicSummary(nextTimeline?.episodicSummary || res.episodicSummary || '');
          if (res.dreamNote) {
            toast.message(`${charObj.name} 刚睡醒，整理了上次聊天的记忆`, {
              description: res.dreamNote
            });
          }
        })
        .catch(() => {});
    }
  }, [avatarMode]);

  // Evaluate and run Watch-Together proactive whisper commentary (silently buffers for [SKIP])
  const evaluateAndRunProactiveWhisper = useCallback(async () => {
    const wtCtrl = watchTogetherRef.current;
    const rt = proactiveRuntimeRef.current;
    if (!wtCtrl || !rt?.activeCharacter || !hermesRef.current || proactiveInFlightRef.current) {
      return;
    }

    const nowTs = Date.now();
    const decision = wtCtrl.evaluateProactiveTrigger({
      now: nowTs,
      visionReady: Boolean(rt.visionReady),
      isStreaming: Boolean(rt.isStreaming || proactiveInFlightRef.current),
      isUserTyping: isUserCurrentlyTyping(nowTs),
      isSpeaking: Boolean(lipSyncRef.current?.isSpeaking?.() || browserTtsRef.current?.isSpeaking?.()),
      isTabHidden: typeof document !== 'undefined' ? Boolean(document.hidden) : false,
      lastUserActivityAt: lastUserActivityAtRef.current
    });

    if (!decision.shouldTrigger || !decision.frame?.dataUrl) {
      return;
    }

    const route = resolveModelRoute({
      hasImage: true,
      config: rt.providerConfig,
      wsReady: Boolean(rt.wsReady)
    });
    if (!route.ok) {
      return;
    }

    // Lock cooldown & 10-min cap immediately before starting background request
    wtCtrl.recordProactiveTriggered(nowTs);

    const charObj = rt.activeCharacter;
    const charId = charObj.id;
    const activity = resolveCharacterActivity(charObj);
    const recentHistory = (Array.isArray(rt.messages) ? rt.messages : [])
      .filter((m) => m.kind !== 'safety_crisis' && m.kind !== 'dream_note')
      .slice(-8)
      .map((m) => ({ role: m.role, content: m.content }));

    const bounded = buildBoundedContext({
      personaPrompt: `${charObj.systemPrompt}\n\n【此刻时间与状态】${activity.periodLabel}：${activity.activity}`,
      includeStageHint: true,
      sceneState: {
        sceneId: charId,
        pose: rt.currentPose || 'idle',
        nightAmbience: Boolean(rt.nightTheme)
      },
      recentMessages: [
        ...recentHistory,
        {
          role: 'user',
          content: '（当前屏幕画面刚刚发生了明显变化，若值得轻声搭话请自然说一句，否则只回复 [SKIP]）'
        }
      ],
      pendingImage: decision.frame.dataUrl,
      hermesUserMd: rt.memoryDocs?.userMd || '',
      hermesMemoryMd: rt.memoryDocs?.memoryMd || '',
      episodicSummary: rt.episodicSummary || '',
      pluginContextHints: [PROACTIVE_WHISPER_PROMPT_DIRECTIVE],
      enableAnchor: true
    });

    const runId = createId('proactive');
    const abortCtrl = new AbortController();
    proactiveAbortRef.current = abortCtrl;
    proactiveRunIdRef.current = runId;
    proactiveInFlightRef.current = true;

    let acc = '';
    let bufferedAction = null;

    const finalizeWhisper = async (rawText) => {
      if (proactiveRunIdRef.current !== runId) return;
      proactiveRunIdRef.current = null;
      proactiveAbortRef.current = null;
      proactiveInFlightRef.current = false;

      const latestWt = wtCtrl.getState();
      if (
        activeCharIdRef.current !== charId ||
        !latestWt.active ||
        latestWt.paused ||
        !latestWt.proactiveEnabled ||
        latestWt.proactiveMuted ||
        isUserCurrentlyTyping(Date.now()) ||
        proactiveRuntimeRef.current?.isStreaming
      ) {
        return;
      }

      const parsed = parseProactiveWhisperResult(rawText);
      if (parsed.skip || !parsed.text) {
        return;
      }

      if (bufferedAction) {
        const mood = bufferedAction.payload?.mood;
        const expr = bufferedAction.payload?.expr;
        const action = bufferedAction.payload?.action || bufferedAction.actionId;
        if (action) {
          avatarMgrRef.current?.playMotion?.(action);
          setCurrentPose(mapActionToPose(action));
        } else if (mood) {
          avatarMgrRef.current?.setPose?.(mood);
          setCurrentPose(mood);
        }
        if (expr) {
          avatarMgrRef.current?.setExpression?.(expr);
          setCurrentExpr(expr);
        }
      }

      const whisperMsg = {
        id: createId('whisper'),
        role: 'assistant',
        content: parsed.text,
        isProactiveWhisper: true,
        source: 'watch_together_proactive',
        ts: Date.now()
      };
      setMessages((prev) => [...prev, whisperMsg]);
      setLiveSubtitle(parsed.text);
      await hermesRef.current?.appendTurn?.(charId, whisperMsg).catch(() => {});
    };

    try {
      if (route.channel === 'ws' && wsAdapterRef.current) {
        await wsAdapterRef.current.streamTurn({
          messages: bounded.messages,
          model: route.model,
          runId,
          sceneRevision: 1,
          sessionId: charId,
          signal: abortCtrl.signal,
          onAction: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (proactiveRunIdRef.current === runId) {
              bufferedAction = evt;
            }
          },
          onChunk: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (proactiveRunIdRef.current !== runId) return;
            acc += evt?.payload?.delta || '';
          },
          onDone: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            finalizeWhisper(evt?.payload?.text || evt?.payload?.replyText || acc);
          },
          onError: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (proactiveRunIdRef.current === runId) {
              abortProactiveWhisper();
            }
          }
        });
      } else if (deepseekRef.current) {
        await deepseekRef.current.streamTurn({
          apiUrl: route.apiUrl,
          apiKey: route.apiKey,
          model: route.model,
          messages: bounded.messages,
          runId,
          sceneRevision: 1,
          sessionId: charId,
          signal: abortCtrl.signal,
          onAction: (evt) => {
            if (proactiveRunIdRef.current === runId) {
              bufferedAction = evt;
            }
          },
          onChunk: (evt) => {
            if (proactiveRunIdRef.current !== runId) return;
            acc += evt?.payload?.delta || '';
          },
          onDone: (evt) => {
            finalizeWhisper(evt?.payload?.text || evt?.payload?.replyText || acc);
          },
          onError: () => {
            if (proactiveRunIdRef.current === runId) {
              abortProactiveWhisper();
            }
          }
        });
      }
    } catch {
      if (proactiveRunIdRef.current === runId) {
        abortProactiveWhisper();
      }
    } finally {
      if (proactiveRunIdRef.current === runId) {
        proactiveRunIdRef.current = null;
        proactiveAbortRef.current = null;
        proactiveInFlightRef.current = false;
      }
    }
  }, [abortProactiveWhisper, isUserCurrentlyTyping]);

  triggerProactiveEvalRef.current = evaluateAndRunProactiveWhisper;

  // Gentle periodic retry ONLY while a settled proactive candidate is waiting for user typing/cooldown to clear
  useEffect(() => {
    const shouldPoll = Boolean(
      watchTogetherState.active &&
        !watchTogetherState.paused &&
        watchTogetherState.proactiveEnabled &&
        !watchTogetherState.proactiveMuted &&
        watchTogetherState.hasSettledProactiveCandidate &&
        visionReady
    );
    if (!shouldPoll) return undefined;
    const timer = setInterval(() => {
      triggerProactiveEvalRef.current?.();
    }, 2500);
    return () => clearInterval(timer);
  }, [
    watchTogetherState.active,
    watchTogetherState.paused,
    watchTogetherState.proactiveEnabled,
    watchTogetherState.proactiveMuted,
    watchTogetherState.hasSettledProactiveCandidate,
    visionReady
  ]);

  // One-time bootstrap of all core stores, Sprint 2 plugins, avatar drivers, audio, voice, and deep links
  useEffect(() => {
    let cancelled = false;

    async function boot() {
      const charStore = createCharacterStore();
      const hermes = createHermesMemoryStore();
      const pluginReg = createPluginRegistry();
      const deepseek = createDeepSeekTextAdapter();
      const ambient = createAmbientAudio();

      await Promise.all([charStore.init(), hermes.init()]);
      if (cancelled) return;

      charStoreRef.current = charStore;
      hermesRef.current = hermes;
      pluginRegRef.current = pluginReg;
      deepseekRef.current = deepseek;
      ambientRef.current = ambient;

      // Instantiate Sprint 2 built-in plugin controllers
      const watchTogetherCtrl = createWatchTogetherController({
        onStateChange: (snap) => {
          if (!cancelled) setWatchTogetherState(snap);
        },
        onProactiveCandidateReady: () => {
          if (!cancelled) {
            triggerProactiveEvalRef.current?.();
          }
        }
      });
      const screenSampler = createBrowserScreenSampler({
        controller: watchTogetherCtrl,
        onError: (err) => {
          toast.error(err?.message || '无法开启陪我看屏幕共享');
        }
      });

      const pomodoroCtrl = createFocusPomodoroController({
        onStateChange: (snap) => {
          if (!cancelled) setPomodoroState(snap);
        },
        onComplete: (snap) => {
          ambient.playCue('memory');
          avatarMgrRef.current?.setPose?.('towel');
          avatarMgrRef.current?.setExpression?.('gentle');
          setCurrentPose('towel');
          setCurrentExpr('gentle');
          toast.success(`${snap.presetMinutes} 分钟专注完成啦`, {
            description: '来舞台上方轻轻验收一下这一轮的小成果吧'
          });
        }
      });

      const sleepCtrl = createLateNightSleepController({
        onStateChange: (snap) => {
          if (!cancelled) setSleepState(snap);
        },
        onThemeChange: (isNight) => {
          setNightTheme(Boolean(isNight));
        },
        onRainVolumeChange: (vol) => {
          ambient.setVolume(vol, { rampSec: 0.9 });
        },
        onRainEnableChange: (shouldEnable) => {
          setRainEnabled(Boolean(shouldEnable));
          ambient.setEnabled(Boolean(shouldEnable)).then((res) => {
            if (shouldEnable && !res?.enabled) {
              toast.info('已进入深夜伴眠画布，轻点舞台雨声按钮可启动雨声渐弱');
            }
          });
        },
        onSleepDreamTrigger: () => {
          runDreamRef.current?.({ source: 'late_night_sleep' });
        }
      });

      watchTogetherRef.current = watchTogetherCtrl;
      screenSamplerRef.current = screenSampler;
      pomodoroRef.current = pomodoroCtrl;
      sleepRef.current = sleepCtrl;

      setWatchTogetherState(watchTogetherCtrl.getState());
      setPomodoroState(pomodoroCtrl.getState());
      setSleepState(sleepCtrl.getState());

      registerSprint2BuiltinPlugins(pluginReg, {
        watchTogether: watchTogetherCtrl,
        focusPomodoro: pomodoroCtrl,
        lateNightSleep: sleepCtrl,
        savedEnabledMap: loadSavedPluginEnabledMap()
      });

      setPlugins(pluginReg.listPlugins());
      const unsubPlugins = pluginReg.subscribe((snap) => {
        setPlugins(snap.plugins);
      });

      // Parse URL deep-link (?char=&action=focus|sleep|checkin)
      const deepLink =
        typeof window !== 'undefined' ? parseDeepLinkParams(window.location.search) : { hasDeepLink: false };

      const list = await charStore.listCharacters();
      const savedActiveId = (await charStore.getActiveCharacterId()) || list[0]?.id || DEFAULT_CHARACTER_ID;
      const activeObj = resolveDeepLinkCharacter(list, deepLink.charQuery, savedActiveId) || list[0];

      if (deepLink.charQuery && activeObj && activeObj.id !== savedActiveId) {
        await charStore.setActiveCharacterId(activeObj.id).catch(() => {});
      }

      // Preload character photo thumbnails
      const photoEntries = await Promise.all(
        list.map(async (c) => {
          const asset = await charStore.getCharacterAsset(c.id, 'photo');
          return [
            c.id,
            (typeof asset?.data === 'string' && asset.data) ||
              c.defaultAvatarUrl ||
              './assets/xiaotao-idle.webp'
          ];
        })
      );
      if (cancelled) {
        unsubPlugins();
        return;
      }

      const photoMap = Object.fromEntries(photoEntries);
      setCharacterPhotoMap(photoMap);
      setCharacters(list);
      activeCharIdRef.current = activeObj.id;
      setActiveCharId(activeObj.id);

      // Initialize AvatarDriverManager with Photo-to-Live (Tier A), Chibi 2.5D, and 3D VRM
      const livePhoto = createLivePhotoDriver({
        photoSource: photoMap[activeObj.id] || './assets/xiaotao-idle.webp',
        faceRig: activeObj.faceRig || null,
        externalTapGestures: true,
        onClickPortrait: () => handlePortraitTapRef.current?.()
      });
      const chibi25d = createChibi25dDriver({
        onClickPortrait: () => handlePortraitTapRef.current?.()
      });
      const vrmDriver = createVrmDriver();

      const avatarMgr = createAvatarDriverManager({
        drivers: {
          [AVATAR_MODES.LIVE_PHOTO]: livePhoto,
          [AVATAR_MODES.CHIBI_25D]: chibi25d,
          [AVATAR_MODES.VRM_3D]: vrmDriver
        },
        initialMode: avatarMode,
        fallbackMode: AVATAR_MODES.CHIBI_25D,
        onModeChange: ({ mode }) => {
          setAvatarMode(mode);
          try {
            localStorage.setItem(AVATAR_MODE_STORAGE_KEY, mode);
          } catch {}
        },
        onStatusChange: (st) => {
          setAvatarStatus(st);
        },
        onFallback: ({ userMessage }) => {
          if (userMessage) toast.info(userMessage);
        }
      });
      avatarMgrRef.current = avatarMgr;
      let lastTelEmit = 0;
      avatarMgr.subscribeTelemetry?.((tel) => {
        if (cancelled) return;
        const now = performance.now();
        if (now - lastTelEmit >= 110) {
          lastTelEmit = now;
          setAvatarTelemetry(tel);
        }
      });

      const textLipSync = createTextCadenceLipSync({
        onViseme: (visemes) => {
          if (!voiceOutputEnabledRef.current && !lipSyncRef.current?.isSpeaking?.() && !browserTtsRef.current?.isSpeaking?.()) {
            avatarMgr.setVisemes(visemes);
          }
        }
      });
      textLipSyncRef.current = textLipSync;

      // Coordinated speaking state across both Web Audio LipSync (CosyVoice) & Browser TTS
      const syncHandsFreeSpeaking = (isNowSpeaking) => {
        if (cancelled) return;
        const playing = Boolean(
          isNowSpeaking ||
            lipSyncRef.current?.isSpeaking?.() ||
            browserTtsRef.current?.isSpeaking?.()
        );
        setIsPlayingVoice(playing);
        if (playing) {
          handsFreeRef.current?.notifyPlaybackStart?.();
        } else {
          handsFreeRef.current?.notifyPlaybackEnd?.();
        }
      };

      // LipSync controller wired directly to AvatarDriverManager & hands-free echo protection
      const lipSync = createLipSyncController({
        onViseme: (visemes) => {
          avatarMgr.setVisemes(visemes);
        },
        onSpeakingChange: (speaking) => {
          syncHandsFreeSpeaking(speaking);
        }
      });
      lipSyncRef.current = lipSync;

      // Browser-Direct Lightweight TTS + Synthetic Mandarin 5-Vowel Lip-Sync controller
      const browserTts = createBrowserTtsController({
        onViseme: (visemes) => {
          if (!lipSyncRef.current?.isSpeaking?.()) {
            avatarMgr.setVisemes(visemes);
          }
        },
        onSpeakingChange: (speaking) => {
          syncHandsFreeSpeaking(speaking);
        }
      });
      browserTtsRef.current = browserTts;
      setAvailableVoices(browserTts.listChineseVoices());
      const onVoicesChanged = () => {
        if (!cancelled) {
          setAvailableVoices(browserTts.listChineseVoices());
        }
      };
      if (typeof window !== 'undefined' && window.speechSynthesis?.addEventListener) {
        try {
          window.speechSynthesis.addEventListener('voiceschanged', onVoicesChanged);
        } catch {}
      }

      // Offline Interactive Demo Engine
      offlineDemoRef.current = createOfflineDemoEngine({ character: activeObj });

      // WebSocket local / same-origin backend adapter
      wsAdapterRef.current = createWsBackendAdapter({
        wsUrl: getSavedWsUrl(),
        onConnectionChange: (st) => {
          if (st?.state === 'connected') setWsStatus('已连接后端网关');
          else if (st?.state === 'connecting') setWsStatus('连接中...');
          else if (st?.state === 'error') setWsStatus('后端离线 · 可切直连');
          else setWsStatus(getWsBackendEnabled() ? '已配置' : '浏览器直连');
        },
        onWebhookTrigger: (evt) => {
          const msg = evt?.payload?.message || evt?.message;
          if (msg) {
            toast.message('收到外部快捷触发', { description: msg });
          }
        }
      });

      // Zero-config same-origin backend auto-discovery (for LAN http://<ip>:8000 & Cloudflare Tunnel https://*.trycloudflare.com)
      if (!getSavedWsUrl() && typeof window !== 'undefined' && window.location?.origin) {
        const host = String(window.location.hostname || '').toLowerCase();
        const port = String(window.location.port || '');
        const proto = String(window.location.protocol || '').toLowerCase();
        const isSameOriginHosted =
          (proto === 'http:' || proto === 'https:') &&
          Boolean(host) &&
          !host.endsWith('.github.io') &&
          !((host === '127.0.0.1' || host === 'localhost') && (port === '4173' || port === '5173'));

        if (isSameOriginHosted) {
          fetch(`${window.location.origin}/api/capabilities`, { method: 'GET' })
            .then((r) => (r.ok ? r.json() : null))
            .then((caps) => {
              if (cancelled || !caps || caps.openAiCompatEndpoint !== '/v1/chat/completions') return;
              const wsProto = proto === 'https:' ? 'wss:' : 'ws:';
              const sameOriginWs = `${wsProto}//${window.location.host}/ws/chat`;
              wsAdapterRef.current?.setUrl?.(sameOriginWs);
              setWsUrlState(sameOriginWs);
              if (caps.managedLlm) {
                setWsEnabledState(true);
                setWsStatus(`同源后端就绪（${caps.defaultModel || caps.llmProvider || 'LLM'}）`);
              } else if (caps.videoEnabled) {
                setWsStatus(`同源视频代理就绪（${caps.videoModel || caps.videoProvider}）`);
              }
            })
            .catch(() => {});
        }
      }

      // Voice recorder with unified start/stop + auto-complete/auto-stop callbacks
      voiceRecRef.current = createVoiceRecorder({
        onInterimTranscript: (text) => setVoiceInterimText(text || ''),
        onTranscript: (text) => {
          setVoiceInterimText('');
          if (text?.trim()) {
            sendMessageRef.current?.(text.trim());
          }
        },
        onAutoStop: (result) => {
          if (result?.ok && result.audioBase64) {
            toast.info('已达录音时长上限，正在识别...');
            dispatchBackendAudioToAsr(result);
          }
        },
        onError: (err) => {
          if (err?.message) toast.error(err.message);
        },
        onStateChange: (st) => {
          const recording = typeof st === 'object' ? Boolean(st?.recording) : Boolean(st);
          setIsRecordingVoice(recording);
          if (!recording) setVoiceInterimText('');
        }
      });

      await loadCharacterWorkspace(activeObj);

      // Execute one-shot deep-link action (?action=focus|sleep|checkin) before first render
      if (!cancelled && !deepLinkAppliedRef.current && deepLink.action) {
        deepLinkAppliedRef.current = true;
        if (deepLink.action === DEEP_LINK_ACTIONS.FOCUS) {
          pluginReg.setEnabled(FOCUS_POMODORO_PLUGIN_ID, true);
          const mins = deepLink.minutes === 50 ? 50 : deepLink.minutes || 25;
          pomodoroCtrl.start({
            minutes: mins,
            taskLabel: deepLink.task || '',
            autoTick: true
          });
          toast.success(`已为你开启 ${mins} 分钟专注番茄钟`, {
            description: `${activeObj.name} 正在安静陪你专注`
          });
        } else if (deepLink.action === DEEP_LINK_ACTIONS.SLEEP) {
          pluginReg.setEnabled(LATE_NIGHT_SLEEP_PLUGIN_ID, true);
          const mins = deepLink.minutes || 30;
          sleepCtrl.start({
            durationMinutes: mins,
            autoNightTheme: true,
            enableRainFade: true,
            autoDreamOnSleep: true,
            previousNightTheme: nightTheme,
            autoTick: true
          });
          avatarMgr.setPose('soft');
          avatarMgr.setExpression('gentle');
          setCurrentPose('soft');
          setCurrentExpr('gentle');
          toast.message(`已进入 ${mins} 分钟深夜伴眠`, {
            description: '夜色画布与雨声渐弱已就绪，入睡后将自动整理记忆'
          });
        } else if (deepLink.action === DEEP_LINK_ACTIONS.CHECKIN) {
          const greeting = buildCheckinGreeting(activeObj);
          setCheckinCard(greeting);
          avatarMgr.setPose('towel');
          avatarMgr.setExpression('gentle');
          setCurrentPose('towel');
          setCurrentExpr('gentle');
          setLiveSubtitle(greeting.message);
        }
      }

      if (!cancelled) {
        setReady(true);
      }

      return () => {
        unsubPlugins();
        if (typeof window !== 'undefined' && window.speechSynthesis?.removeEventListener) {
          try {
            window.speechSynthesis.removeEventListener('voiceschanged', onVoicesChanged);
          } catch {}
        }
      };
    }

    let cleanupFn = null;
    boot().then((fn) => {
      if (cancelled) fn?.();
      else cleanupFn = fn;
    }).catch(() => {
      if (cancelled) return;
      setBootFailed(true);
      setReady(false);
    });

    return () => {
      cancelled = true;
      cleanupFn?.();
      clearTimeout(typingListenTimerRef.current);
      clearTimeout(portraitTapTimerRef.current);
      abortProactiveWhisper();
      activeAbortRef.current?.abort?.();
      screenSamplerRef.current?.dispose?.();
      pomodoroRef.current?.dispose?.();
      sleepRef.current?.dispose?.();
      voiceRecRef.current?.dispose?.();
      browserTtsRef.current?.dispose?.();
      lipSyncRef.current?.dispose?.();
      ambientRef.current?.dispose?.();
      handsFreeRef.current?.dispose?.();
      avatarMgrRef.current?.dispose?.();
      wsAdapterRef.current?.disconnect?.();
    };
  }, []);

  const setStageVisibility = useCallback((visible) => {
    stageVisibleRef.current = visible;
    avatarMgrRef.current?.setRenderPaused?.(!visible || document.hidden);
  }, []);

  // Mount AvatarDriverManager once stage container is in DOM
  useEffect(() => {
    if (!ready || !stageMountRef.current || !avatarMgrRef.current) return;
    const mgr = avatarMgrRef.current;
    const onVisibilityChange = () => setStageVisibility(stageVisibleRef.current);
    onVisibilityChange();
    document.addEventListener('visibilitychange', onVisibilityChange);
    mgr.mount(stageMountRef.current, avatarMode).then(() => {
      if (isPetMode) {
        mgr.setTransparentBackground(true);
      }
      mgr.setNightAmbience(nightTheme);
      const photo = activeCharacter
        ? characterPhotoMap[activeCharacter.id] || activeCharacter.defaultAvatarUrl
        : './assets/xiaotao-idle.webp';
      if (photo) mgr.setPhotoSource(photo);
      if (activeCharacter?.faceRig) {
        mgr.setFaceRig?.(activeCharacter.faceRig);
      }
    });

    // Subtle pointer gaze follow across the viewport
    const onPointerMove = (e) => {
      if (!stageVisibleRef.current) return;
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      mgr.setGaze({ x: nx * 0.85, y: ny * 0.65 });
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [ready, isPetMode, setStageVisibility]);

  // Synchronous Local Stop (Redline <= 250ms; Browser TTS stop <5ms)
  const stopCurrentTurn = useCallback(() => {
    const prevRunId = activeRunIdRef.current;
    activeRunIdRef.current = null;
    sendSeqRef.current += 1;
    sendPreparingRef.current = false;
    setSendBusy(false);
    backendAudioActiveRunRef.current = null;
    clearTimeout(typingListenTimerRef.current);
    abortProactiveWhisper();
    try {
      activeAbortRef.current?.abort?.();
    } catch {}
    activeAbortRef.current = null;
    try {
      if (wsAdapterRef.current?.isOpen?.()) {
        wsAdapterRef.current.sendInterrupt({
          sessionId: activeCharIdRef.current || DEFAULT_CHARACTER_ID,
          runId: prevRunId,
          reason: 'user_stop'
        });
      }
    } catch {}
    try {
      lipSyncRef.current?.stopAll?.();
    } catch {}
    try {
      browserTtsRef.current?.stop?.();
    } catch {}
    try {
      textLipSyncRef.current?.stop?.();
    } catch {}
    if (textLipRafRef.current) {
      cancelAnimationFrame(textLipRafRef.current);
      textLipRafRef.current = null;
    }
    avatarMgrRef.current?.setVisemes?.({ energy: 0, aa: 0, ih: 0, ou: 0, ee: 0, oh: 0 });
    avatarMgrRef.current?.setThinking?.(false);
    avatarMgrRef.current?.setWatching?.(false);
    avatarMgrRef.current?.setListening?.(false);
    avatarMgrRef.current?.setUserTyping?.(false, 0);
    setIsStreaming(false);
    setStreamingText('');
  }, [abortProactiveWhisper]);
  stopCurrentTurnRef.current = stopCurrentTurn;

  const handleToggleVoiceOutput = useCallback((nextEnabled) => {
    const next = Boolean(nextEnabled);
    voiceUserExplicitPrefRef.current = true;
    setVoiceOutputEnabled(next);
    setVoiceOutputEnabledState(next);
    voiceOutputEnabledRef.current = next;
    if (!next) {
      browserTtsRef.current?.stop?.();
    }
  }, []);

  const handleStartOfflineDemo = useCallback(async () => {
    if (!activeCharacter || !hermesRef.current) return;
    stopCurrentTurn();
    setUnconfiguredPrompt(null);
    setSettingsOpen(false);

    if (!offlineDemoRef.current) {
      offlineDemoRef.current = createOfflineDemoEngine({ character: activeCharacter });
    }
    const started = offlineDemoRef.current.start(activeCharacter);
    setOfflineDemoActive(true);
    setOfflineDemoBeat(OFFLINE_DEMO_BEATS.CHOREOGRAPHY);

    if (!voiceUserExplicitPrefRef.current && !voiceOutputEnabledRef.current) {
      setVoiceOutputEnabledState(true);
      voiceOutputEnabledRef.current = true;
    }

    const runId = createId('demo');
    activeRunIdRef.current = runId;
    const abortCtrl = new AbortController();
    activeAbortRef.current = abortCtrl;

    setIsStreaming(true);
    setStreamingText('');

    let acc = '';
    let speechBuf = '';
    let latestExpr = 'proud';

    const flushSpeechSentences = (forceAll = false) => {
      if (!voiceOutputEnabledRef.current || !browserTtsRef.current) return;
      if (forceAll) {
        const tail = speechBuf.trim();
        speechBuf = '';
        if (tail) {
          browserTtsRef.current.enqueueSentence(tail, {
            voiceProfile: activeCharacter.voiceProfile,
            emotion: latestExpr
          });
        }
        return;
      }
      const match = speechBuf.match(/^([\s\S]*?[。！？!?…\n]+)([\s\S]*)$/);
      if (match) {
        const readyPart = match[1].trim();
        speechBuf = match[2] || '';
        if (readyPart) {
          browserTtsRef.current.enqueueSentence(readyPart, {
            voiceProfile: activeCharacter.voiceProfile,
            emotion: latestExpr
          });
        }
      }
    };

    await offlineDemoRef.current.streamScript({
      rawScript: started.rawScript,
      runId,
      sessionId: activeCharacter.id,
      signal: abortCtrl.signal,
      chunkDelayMs: 12,
      onAction: (evt) => {
        if (activeRunIdRef.current !== runId) return;
        const mood = evt?.payload?.mood;
        const expr = evt?.payload?.expr;
        const action = evt?.payload?.action;
        let nextPose = currentPoseRef.current;
        if (action) {
          avatarMgrRef.current?.playMotion?.(action);
          nextPose = mapActionToPose(action);
          setCurrentPose(nextPose);
        } else if (mood) {
          avatarMgrRef.current?.setPose?.(mood);
          nextPose = mood;
          setCurrentPose(nextPose);
        }
        const resolvedExpr = expr || mapPoseToExpression(nextPose);
        latestExpr = resolvedExpr;
        avatarMgrRef.current?.setExpression?.(resolvedExpr);
        setCurrentExpr(resolvedExpr);
      },
      onChunk: (evt) => {
        if (activeRunIdRef.current !== runId) return;
        const delta = evt?.payload?.delta || '';
        acc += delta;
        speechBuf += delta;
        setStreamingText(acc);
        setLiveSubtitle(acc);
        flushSpeechSentences(false);
      },
      onAborted: () => {
        if (activeRunIdRef.current === runId) {
          activeRunIdRef.current = null;
          activeAbortRef.current = null;
          setIsStreaming(false);
          setStreamingText('');
        }
        // If user clicked Stop mid-Beat 1 while still in offline demo mode, advance cleanly to Beat 2 chips
        if (offlineDemoRef.current?.getState?.().active) {
          offlineDemoRef.current.advanceToMemoryCapture();
          setOfflineDemoBeat(OFFLINE_DEMO_BEATS.MEMORY_CAPTURE);
        }
      },
      onDone: async (evt) => {
        if (activeRunIdRef.current !== runId) return;
        if (!offlineDemoRef.current?.getState?.().active) return;
        activeRunIdRef.current = null;
        activeAbortRef.current = null;
        setIsStreaming(false);
        setStreamingText('');
        flushSpeechSentences(true);

        const cleanReply = String(evt?.payload?.text || acc).trim();
        if (cleanReply) {
          const msg = {
            id: createId('demo_ast'),
            role: 'assistant',
            content: cleanReply,
            ts: Date.now()
          };
          setMessages((prev) => [...prev, msg]);
          setLiveSubtitle(cleanReply);
          await hermesRef.current?.appendTurn?.(activeCharacter.id, msg).catch(() => {});
        }
        if (!offlineDemoRef.current?.getState?.().active) return;
        offlineDemoRef.current?.advanceToMemoryCapture?.();
        setOfflineDemoBeat(OFFLINE_DEMO_BEATS.MEMORY_CAPTURE);
      }
    });
  }, [activeCharacter, stopCurrentTurn]);

  // Switch active character (never overwrites timelines!)
  const handleSelectCharacter = useCallback(async (charId) => {
    if (!charStoreRef.current || charId === activeCharId) {
      setCharDrawerOpen(false);
      return;
    }
    if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
      offlineDemoRef.current?.stop?.();
      setOfflineDemoActive(false);
      setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
    }
    abortProactiveWhisper();
    stopCurrentTurn();
    const target = characters.find((c) => c.id === charId);
    if (!target) return;
    await charStoreRef.current.setActiveCharacterId(charId);
    activeCharIdRef.current = charId;
    setActiveCharId(charId);
    await loadCharacterWorkspace(target);
    setCharDrawerOpen(false);
    toast.success(`已切换到「${target.name}」`);
  }, [activeCharId, characters, loadCharacterWorkspace, stopCurrentTurn, abortProactiveWhisper, offlineDemoActive]);

  // Save new or edited character
  const handleSaveCharacter = useCallback(async (draft) => {
    const saved = await charStoreRef.current.saveCharacter(draft);
    const updatedList = await charStoreRef.current.listCharacters();
    setCharacters(updatedList);
    if (saved.id !== activeCharIdRef.current) {
      if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
        offlineDemoRef.current?.stop?.();
        setOfflineDemoActive(false);
        setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
      }
      abortProactiveWhisper();
      stopCurrentTurn();
    }
    await charStoreRef.current.setActiveCharacterId(saved.id);
    activeCharIdRef.current = saved.id;
    setActiveCharId(saved.id);
    await loadCharacterWorkspace(saved);
    return saved;
  }, [loadCharacterWorkspace, abortProactiveWhisper, stopCurrentTurn, offlineDemoActive]);

  const handleDeleteCharacter = useCallback(async (charId) => {
    try {
      const res = await charStoreRef.current.deleteCharacter(charId);
      const updatedList = await charStoreRef.current.listCharacters();
      setCharacters(updatedList);
      const nextActive = updatedList.find((c) => c.id === res.activeCharacterId) || updatedList[0];
      if (charId === activeCharIdRef.current || nextActive.id !== activeCharIdRef.current) {
        if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
          offlineDemoRef.current?.stop?.();
          setOfflineDemoActive(false);
          setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
        }
        abortProactiveWhisper();
        stopCurrentTurn();
      }
      activeCharIdRef.current = nextActive.id;
      setActiveCharId(nextActive.id);
      await loadCharacterWorkspace(nextActive);
      toast.success('已删除角色');
    } catch (err) {
      toast.error(err?.message || '删除角色失败');
    }
  }, [loadCharacterWorkspace, abortProactiveWhisper, stopCurrentTurn, offlineDemoActive]);

  const handleImportCardJson = useCallback(async (rawJson) => {
    const imported = await charStoreRef.current.importCharacterCard(rawJson);
    const updatedList = await charStoreRef.current.listCharacters();
    setCharacters(updatedList);
    if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
      offlineDemoRef.current?.stop?.();
      setOfflineDemoActive(false);
      setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
    }
    abortProactiveWhisper();
    stopCurrentTurn();
    await charStoreRef.current.setActiveCharacterId(imported.id);
    activeCharIdRef.current = imported.id;
    setActiveCharId(imported.id);
    await loadCharacterWorkspace(imported);
    return imported;
  }, [loadCharacterWorkspace, abortProactiveWhisper, stopCurrentTurn, offlineDemoActive]);

  const handleUploadCharacterPhoto = useCallback(async (charId, dataUrlOrFile) => {
    let finalDataUrl = '';
    if (dataUrlOrFile && typeof dataUrlOrFile !== 'string') {
      const compressed = await compressImageBlobToDataUrl(dataUrlOrFile, { maxEdge: 1280, quality: 0.86 });
      finalDataUrl = compressed.dataUrl;
    } else if (typeof dataUrlOrFile === 'string') {
      finalDataUrl = dataUrlOrFile;
      if (finalDataUrl.startsWith('data:image/') && finalDataUrl.length > 2 * 1024 * 1024 && typeof fetch === 'function') {
        try {
          const blob = await (await fetch(finalDataUrl)).blob();
          const compressed = await compressImageBlobToDataUrl(blob, { maxEdge: 1280, quality: 0.86 });
          finalDataUrl = compressed.dataUrl;
        } catch {
          // Keep original dataUrl if browser refuses data: fetch
        }
      }
    }
    if (!finalDataUrl) return;
    await charStoreRef.current.saveCharacterAsset(charId, 'photo', finalDataUrl);
    setCharacterPhotoMap((prev) => ({ ...prev, [charId]: finalDataUrl }));
    if (charId === activeCharIdRef.current) {
      avatarMgrRef.current?.setPhotoSource(finalDataUrl);
      if (avatarMode !== AVATAR_MODES.LIVE_PHOTO) {
        await avatarMgrRef.current?.setMode(AVATAR_MODES.LIVE_PHOTO);
      }
    }
  }, [avatarMode]);

  const handleUploadCharacterVrm = useCallback(async (charId, file) => {
    await charStoreRef.current.saveCharacterAsset(charId, 'vrm', file, { fileName: file.name });
    if (charId === activeCharIdRef.current) {
      const res = await avatarMgrRef.current?.loadCustomVrm(file);
      if (res?.ok) {
        toast.success(`已载入 3D VRM 模型：${file.name}`);
      } else {
        toast.error(res?.userMessage || 'VRM 模型载入失败');
      }
    }
  }, []);

  const handleQuickStagePhoto = useCallback(async (file) => {
    if (!activeCharacter || !file) return;
    try {
      const compressed = await compressImageBlobToDataUrl(file, { maxEdge: 1280, quality: 0.86 });
      let detectedRig = null;
      try {
        const { detectFaceRigFromImage } = await import('../stage/faceRigDetector.js');
        const det = await detectFaceRigFromImage(compressed.dataUrl);
        if (det?.rig) {
          detectedRig = normalizeFaceRig({
            ...det.rig,
            calibrated: true,
            eyeAspect: det.eyeAspect,
            eyeOpennessHint: det.eyeOpennessHint
          });
        }
      } catch {}
      await handleUploadCharacterPhoto(activeCharacter.id, compressed.dataUrl);
      if (detectedRig) {
        avatarMgrRef.current?.setFaceRig?.(detectedRig);
        const updated = await charStoreRef.current?.saveCharacter?.({
          ...activeCharacter,
          avatarMode: 'photo_live',
          faceRig: detectedRig
        });
        if (updated) {
          const nextList = await charStoreRef.current.listCharacters();
          setCharacters(nextList);
        }
      }
      toast.success(`已为「${activeCharacter.name}」激活单图动态化身`);
    } catch (err) {
      toast.error(err?.message || '图片已损坏或格式不支持，已保留原化身');
    }
  }, [activeCharacter, handleUploadCharacterPhoto]);

  const handleUploadVideoLoop = useCallback(async (charId, slotId, file) => {
    if (!charId || !slotId || !file || !charStoreRef.current) return;
    await charStoreRef.current.saveCharacterAsset(charId, `video_${slotId}`, file, {
      fileName: file.name || `${slotId}.mp4`
    });
    if (charId === activeCharIdRef.current) {
      const slots = ['idle', 'thinking', 'speaking', 'happy'];
      const assets = await Promise.all(
        slots.map((slot) => charStoreRef.current.getCharacterAsset(charId, `video_${slot}`))
      );
      const slotBlobs = Object.fromEntries(slots.map((slot, i) => [slot, assets[i]?.data || null]));
      setVideoLoopSlots(Object.fromEntries(slots.map((slot) => [slot, Boolean(slotBlobs[slot])])));
      avatarMgrRef.current?.setVideoLoops?.(slotBlobs);
    }
    toast.success(`已绑定 ${slotId} 状态动态循环视频`);
  }, []);

  const handleClearVideoLoop = useCallback(async (charId, slotId) => {
    if (!charId || !slotId || !charStoreRef.current) return;
    await charStoreRef.current.deleteCharacterAsset(charId, `video_${slotId}`);
    if (charId === activeCharIdRef.current) {
      const slots = ['idle', 'thinking', 'speaking', 'happy'];
      const assets = await Promise.all(
        slots.map((slot) => charStoreRef.current.getCharacterAsset(charId, `video_${slot}`))
      );
      const slotBlobs = Object.fromEntries(slots.map((slot, i) => [slot, assets[i]?.data || null]));
      setVideoLoopSlots(Object.fromEntries(slots.map((slot) => [slot, Boolean(slotBlobs[slot])])));
      avatarMgrRef.current?.setVideoLoops?.(slotBlobs);
    }
    toast.info(`已清除 ${slotId} 视频循环，自动切回单图动态`);
  }, []);

  const handleQuickStageVrm = useCallback(async (file) => {
    if (!activeCharacter) return;
    await handleUploadCharacterVrm(activeCharacter.id, file);
  }, [activeCharacter, handleUploadCharacterVrm]);

  // Main message send pipeline (Safety Guardrail -> Offline Demo / Dual-Channel Route -> Hermes Recall -> Stream -> TTS -> Candidates)
  const handleSendMessage = useCallback(async (rawText, { stripImage = false, forceOfflineDemo = false, fromDemoChip = false } = {}) => {
    if (!activeCharacter || !hermesRef.current) return false;
    // Synchronous re-entrancy guard BEFORE any await to prevent rapid double-click orphan user bubbles
    if (sendPreparingRef.current) return false;
    if (fromDemoChip && activeRunIdRef.current) return false;
    const text = String(rawText || '').trim();
    const visionToUse = stripImage ? null : attachedVision;
    if (!text && !visionToUse) return false;

    lastUserActivityAtRef.current = Date.now();
    abortProactiveWhisper();
    stopCurrentTurn();

    const sendSeq = ++sendSeqRef.current;
    sendPreparingRef.current = true;
    setSendBusy(true);
    setVisionDegradePrompt(null);
    setUnconfiguredPrompt(null);

    const releaseSendGuard = () => {
      if (sendSeqRef.current === sendSeq) {
        sendPreparingRef.current = false;
        setSendBusy(false);
      }
    };

    try {
    // Check gentle late-night care nudge (00:00-05:00 & >= 120m)
    if (!lateNightDismissedRef.current) {
      const nudge = checkLateNightRestNudge({
        sessionStartedAt: sessionStartRef.current,
        alreadyNudged: false
      });
      if (nudge.shouldNudge) {
        setLateNightNudge(nudge);
      }
    }

    const outgoingText = text || '帮我看看这张图。';

    // 1. Independent Crisis Safety Guardrail FIRST (NEVER blocked by Offline Demo, missing API key, or vision model)
    const safety = evaluateUserInputSafety(outgoingText);
    if (safety.triggered) {
      setIsFullscreenCall(false);
      const userMsg = {
        id: createId('usr'),
        role: 'user',
        content: outgoingText,
        imagePreview: visionToUse?.dataUrl || null,
        ts: Date.now()
      };
      setAttachedVision(null);
      setCheckinCard(null);
      setMessages((prev) => [...prev, userMsg]);
      await hermesRef.current.appendTurn(activeCharacter.id, {
        id: userMsg.id,
        role: 'user',
        content: outgoingText,
        ts: userMsg.ts
      });

      setStageAct(null);
      setStageCaption(null);
      if (typeof document !== 'undefined') {
        document.querySelectorAll('.fx-layer .fx-particle').forEach((n) => n.remove());
      }
      avatarMgrRef.current?.setThinking?.(false);
      avatarMgrRef.current?.setActivity?.('idle');
      avatarMgrRef.current?.setPose('soft');
      avatarMgrRef.current?.setExpression('gentle');
      setCurrentPose('soft');
      setCurrentExpr('gentle');

      const crisisMsg = {
        id: createId('safety'),
        role: 'assistant',
        kind: 'safety_crisis',
        content: safety.replyText,
        resources: safety.resources,
        ts: Date.now()
      };
      setMessages((prev) => [...prev, crisisMsg]);
      setLiveSubtitle(safety.replyText);
      return true;
    }

    // 1.5 Offline Demo Mode responder when active (or explicitly triggered from unconfigured banner) & no remote route ready
    const useOfflineDemo = (offlineDemoActive || forceOfflineDemo) && !textRouteReady;
    if (useOfflineDemo) {
      if (!offlineDemoRef.current) {
        offlineDemoRef.current = createOfflineDemoEngine({ character: activeCharacter });
      }
      if (!offlineDemoActive) {
        offlineDemoRef.current.start(activeCharacter);
        setOfflineDemoActive(true);
        setOfflineDemoBeat(OFFLINE_DEMO_BEATS.MEMORY_CAPTURE);
        if (!voiceUserExplicitPrefRef.current && !voiceOutputEnabledRef.current) {
          setVoiceOutputEnabledState(true);
          voiceOutputEnabledRef.current = true;
        }
      }
      if (visionToUse) {
        toast.info('离线体验模式仅模拟文字与语音交互；配置视觉模型后可开启识图');
      }

      // Pre-allocate runId & AbortController synchronously BEFORE first await
      const runId = createId('demo_turn');
      activeRunIdRef.current = runId;
      const abortCtrl = new AbortController();
      activeAbortRef.current = abortCtrl;
      setIsStreaming(true);
      setStreamingText('');

      const userMsg = {
        id: createId('usr'),
        role: 'user',
        content: outgoingText,
        ts: Date.now()
      };
      setAttachedVision(null);
      setCheckinCard(null);
      setMessages((prev) => [...prev, userMsg]);
      await hermesRef.current.appendTurn(activeCharacter.id, userMsg);

      if (activeRunIdRef.current !== runId || !offlineDemoRef.current?.getState?.().active) {
        return false;
      }

      const offlineResult = generateOfflineReply({
        text: outgoingText,
        character: activeCharacter,
        memoryDocs,
        recentMessages: [...messages, userMsg],
        beat: offlineDemoBeat || OFFLINE_DEMO_BEATS.MEMORY_CAPTURE
      });

      releaseSendGuard();

      let acc = '';
      let speechBuf = '';
      let latestExpr = 'gentle';

      const flushDemoSpeech = (forceAll = false) => {
        if (!voiceOutputEnabledRef.current || !browserTtsRef.current) return;
        if (forceAll) {
          const tail = speechBuf.trim();
          speechBuf = '';
          if (tail) {
            browserTtsRef.current.enqueueSentence(tail, {
              voiceProfile: activeCharacter.voiceProfile,
              emotion: latestExpr
            });
          }
          return;
        }
        const m = speechBuf.match(/^([\s\S]*?[。！？!?…\n]+)([\s\S]*)$/);
        if (m) {
          const part = m[1].trim();
          speechBuf = m[2] || '';
          if (part) {
            browserTtsRef.current.enqueueSentence(part, {
              voiceProfile: activeCharacter.voiceProfile,
              emotion: latestExpr
            });
          }
        }
      };

      await offlineDemoRef.current.streamScript({
        rawScript: offlineResult.scriptedText,
        runId,
        sessionId: activeCharacter.id,
        signal: abortCtrl.signal,
        chunkDelayMs: 12,
        onAction: (evt) => {
          if (activeRunIdRef.current !== runId) return;
          const mood = evt?.payload?.mood;
          const expr = evt?.payload?.expr;
          const action = evt?.payload?.action;
          let nextPose = currentPoseRef.current;
          if (action) {
            avatarMgrRef.current?.playMotion?.(action);
            nextPose = mapActionToPose(action);
            setCurrentPose(nextPose);
          } else if (mood) {
            avatarMgrRef.current?.setPose?.(mood);
            nextPose = mood;
            setCurrentPose(nextPose);
          }
          const resolvedExpr = expr || mapPoseToExpression(nextPose);
          latestExpr = resolvedExpr;
          avatarMgrRef.current?.setExpression?.(resolvedExpr);
          setCurrentExpr(resolvedExpr);
        },
        onChunk: (evt) => {
          if (activeRunIdRef.current !== runId) return;
          const delta = evt?.payload?.delta || '';
          acc += delta;
          speechBuf += delta;
          setStreamingText(acc);
          setLiveSubtitle(acc);
          if (!voiceOutputEnabledRef.current && delta) {
            textLipSyncRef.current?.pushTextDelta?.(delta);
          }
          flushDemoSpeech(false);
        },
        onAborted: () => {
          if (activeRunIdRef.current === runId) {
            activeRunIdRef.current = null;
            activeAbortRef.current = null;
            setIsStreaming(false);
            setStreamingText('');
          }
        },
        onDone: async (evt) => {
          if (activeRunIdRef.current !== runId) return;
          if (!offlineDemoRef.current?.getState?.().active) return;
          activeRunIdRef.current = null;
          activeAbortRef.current = null;
          setIsStreaming(false);
          setStreamingText('');
          textLipSyncRef.current?.finish?.();
          flushDemoSpeech(true);

          const cleanReply = String(evt?.payload?.text || acc).trim();
          if (cleanReply) {
            const assistantMsg = {
              id: createId('ast'),
              role: 'assistant',
              content: cleanReply,
              ts: Date.now()
            };
            setMessages((prev) => [...prev, assistantMsg]);
            setLiveSubtitle(cleanReply);
            await hermesRef.current.appendTurn(activeCharacter.id, assistantMsg);
          }

          if (!offlineDemoRef.current?.getState?.().active) return;

          // Run REAL heuristic candidate extraction so Beat 2 pops a genuine 1-Tap Hermes Memory Card
          const candidates = extractHeuristicCandidates(outgoingText);
          if (candidates.length > 0) {
            for (const cand of candidates.slice(0, 2)) {
              await hermesRef.current.addCandidate(activeCharacter.id, cand).catch(() => {});
            }
            const nextCands = await hermesRef.current.listPendingCandidates(activeCharacter.id);
            setPendingCandidates(nextCands);
          }

          if (!offlineDemoRef.current?.getState?.().active) return;

          if (offlineResult.nextBeat === OFFLINE_DEMO_BEATS.DREAMING && offlineDemoBeat <= OFFLINE_DEMO_BEATS.MEMORY_CAPTURE) {
            offlineDemoRef.current?.advanceToDreaming?.();
            setOfflineDemoBeat(OFFLINE_DEMO_BEATS.DREAMING);
          }
        }
      });
      return true;
    }

    if (!browserOnline && !textRouteReady) {
      setUnconfiguredPrompt({
        pendingText: text,
        message: '设备当前离线。联网后可以继续发送，也可以先用离线体验。'
      });
      return false;
    }

    // 2. Run plugin before-send hooks (isolated)
    let beforeSendHints = [];
    let volatileWatchFrame = null;
    if (pluginRegRef.current) {
      const hookOut = await pluginRegRef.current.runBeforeSendHooks({
        characterId: activeCharacter.id,
        text: outgoingText,
        hasExplicitVision: Boolean(visionToUse)
      });
      const hookPayload = hookOut?.payload || {};
      if (Array.isArray(hookPayload.contextHints) && hookPayload.contextHints.length > 0) {
        beforeSendHints = hookPayload.contextHints;
      }
      if (
        !stripImage &&
        !visionToUse &&
        typeof hookPayload.watchFrameDataUrl === 'string' &&
        hookPayload.watchFrameDataUrl.startsWith('data:image/')
      ) {
        volatileWatchFrame = hookPayload.watchFrameDataUrl;
      }
    }

    // 3. Pre-Flight Dual-Channel Route Check BEFORE appending user bubble or clearing attachedVision
    const hasExplicitImage = Boolean(visionToUse?.dataUrl);
    let effectiveImageDataUrl = hasExplicitImage ? visionToUse.dataUrl : volatileWatchFrame;
    let route = resolveModelRoute({
      hasImage: Boolean(effectiveImageDataUrl),
      config: providerConfig,
      wsReady
    });

    if (!route.ok && !hasExplicitImage && volatileWatchFrame) {
      effectiveImageDataUrl = null;
      toast.info('当前未配置视觉模型，已仅发送文字；可在设置中配置视觉模型开启识图');
      route = resolveModelRoute({
        hasImage: false,
        config: providerConfig,
        wsReady
      });
    }

    if (!route.ok) {
      if (hasExplicitImage && (route.code === 'vision_model_unconfigured' || route.canStripImage)) {
        setVisionDegradePrompt({
          pendingText: text,
          message: route.message,
          code: route.code,
          canStripImage: Boolean(route.canStripImage)
        });
        return false;
      }
      // Calm inline prompt instead of slamming Settings modal open or stranding orphan bubbles
      setUnconfiguredPrompt({
        pendingText: text,
        message: route.message
      });
      return false;
    }

    // 4. Route confirmed ready — append user turn & clear transient attachment
    if (sendSeqRef.current !== sendSeq) return false;
    const userMsg = {
      id: createId('usr'),
      role: 'user',
      content: outgoingText,
      imagePreview: visionToUse?.dataUrl || null,
      ts: Date.now()
    };
    setAttachedVision(null);
    setCheckinCard(null);
    setMessages((prev) => [...prev, userMsg]);
    await hermesRef.current.appendTurn(activeCharacter.id, {
      id: userMsg.id,
      role: 'user',
      content: outgoingText,
      ts: userMsg.ts
    });

    // 5. Build bounded Hermes + Session Recall + Plugin Context + A-Anchor payload
    const [recalled, pluginCtx] = await Promise.all([
      hermesRef.current.searchSessions(activeCharacter.id, outgoingText, { limit: 3 }).catch(() => []),
      pluginRegRef.current
        ? pluginRegRef.current.runContextHooks({
            character: activeCharacter,
            characterId: activeCharacter.id,
            userText: outgoingText
          })
        : Promise.resolve({ segments: [] })
    ]);

    const mergedPluginHints = [
      ...(Array.isArray(pluginCtx?.segments) ? pluginCtx.segments : []),
      ...beforeSendHints
    ];

    const activity = resolveCharacterActivity(activeCharacter);
    const contextRecent = [...messages, userMsg]
      .filter((m) => m.kind !== 'safety_crisis' && m.kind !== 'dream_note')
      .map((m) => ({ role: m.role, content: m.content }));

    const bounded = buildBoundedContext({
      personaPrompt: `${activeCharacter.systemPrompt}\n\n【此刻时间与状态】${activity.periodLabel}：${activity.activity}`,
      includeStageHint: true,
      sceneState: {
        sceneId: activeCharacter.id,
        pose: currentPose,
        nightAmbience: nightTheme
      },
      recentMessages: contextRecent,
      pendingImage: effectiveImageDataUrl || null,
      hermesUserMd: memoryDocs.userMd,
      hermesMemoryMd: memoryDocs.memoryMd,
      episodicSummary,
      recalledSnippets: recalled,
      pluginContextHints: mergedPluginHints,
      enableAnchor: true
    });

    if (sendSeqRef.current !== sendSeq) return false;
    const runId = createId('run');
    activeRunIdRef.current = runId;
    backendAudioActiveRunRef.current = null;
    const abortCtrl = new AbortController();
    activeAbortRef.current = abortCtrl;
    releaseSendGuard();

    setIsStreaming(true);
    setStreamingText('');
    avatarMgrRef.current?.setWatching?.(true);

    let lastExprForRun = currentExpr || 'neutral';
    let streamSpeechBuf = '';
    let streamedAnySpeech = false;

    const flushOnlineSpeech = (forceAll = false) => {
      if (!voiceOutputEnabledRef.current || !browserTtsRef.current) return;
      if (backendAudioActiveRunRef.current === runId) return;
      if (forceAll) {
        const tail = streamSpeechBuf.trim();
        streamSpeechBuf = '';
        if (tail) {
          streamedAnySpeech = true;
          browserTtsRef.current.enqueueSentence(tail, {
            voiceProfile: activeCharacter.voiceProfile,
            emotion: lastExprForRun
          });
        }
        return;
      }
      const match = streamSpeechBuf.match(/^([\s\S]*?[。！？!?…\n]+)([\s\S]*)$/);
      if (match) {
        const sentence = match[1].trim();
        streamSpeechBuf = match[2] || '';
        if (sentence) {
          streamedAnySpeech = true;
          browserTtsRef.current.enqueueSentence(sentence, {
            voiceProfile: activeCharacter.voiceProfile,
            emotion: lastExprForRun
          });
        }
      }
    };

    const handleActionEvent = (evt) => {
      if (evt?.runId && evt.runId !== runId) return;
      if (activeRunIdRef.current !== runId) return;
      const mood = evt?.payload?.mood;
      const expr = evt?.payload?.expr;
      const action = evt?.payload?.action || evt?.actionId;
      let nextPose = currentPoseRef.current;
      if (action) {
        avatarMgrRef.current?.playMotion?.(action);
        nextPose = mapActionToPose(action);
        setCurrentPose(nextPose);
      } else if (mood) {
        avatarMgrRef.current?.setPose?.(mood);
        nextPose = mood;
        setCurrentPose(nextPose);
      }
      const resolvedExpr = expr || mapPoseToExpression(nextPose);
      lastExprForRun = resolvedExpr;
      avatarMgrRef.current?.setExpression?.(resolvedExpr);
      setCurrentExpr(resolvedExpr);
    };

    const finalizeAssistantTurn = async (fullText) => {
      if (activeRunIdRef.current !== runId) return;
      activeRunIdRef.current = null;
      activeAbortRef.current = null;
      avatarMgrRef.current?.setWatching?.(false);
      textLipSyncRef.current?.finish?.();
      setIsStreaming(false);
      setStreamingText('');

      const cleanReply = String(fullText || '').trim();
      if (!cleanReply) return;

      // Flush remaining Browser TTS sentence tail unless WS CosyVoice audio took over
      if (voiceOutputEnabledRef.current && backendAudioActiveRunRef.current !== runId) {
        if (streamedAnySpeech) {
          flushOnlineSpeech(true);
        } else {
          browserTtsRef.current?.speak?.(cleanReply, {
            voiceProfile: activeCharacter.voiceProfile,
            emotion: lastExprForRun
          });
        }
      }

      const assistantMsg = {
        id: createId('ast'),
        role: 'assistant',
        content: cleanReply,
        ts: Date.now()
      };
      setMessages((prev) => [...prev, assistantMsg]);
      setLiveSubtitle(cleanReply);

      await hermesRef.current.appendTurn(activeCharacter.id, assistantMsg);

      // Extract 1-Tap candidate memories heuristically from user utterance (never auto-persisted without confirmation)
      const candidates = extractHeuristicCandidates(outgoingText);
      if (candidates.length > 0) {
        for (const cand of candidates.slice(0, 2)) {
          await hermesRef.current.addCandidate(activeCharacter.id, cand).catch(() => {});
        }
        const nextCands = await hermesRef.current.listPendingCandidates(activeCharacter.id);
        setPendingCandidates(nextCands);
      }

      // Notify plugins
      pluginRegRef.current
        ?.runTurnFinishedHooks({
          characterId: activeCharacter.id,
          userText: outgoingText,
          assistantText: cleanReply
        })
        .catch(() => {});
    };

    try {
      if (route.channel === 'ws' && wsAdapterRef.current) {
        let acc = '';
        const wsRes = await wsAdapterRef.current.streamTurn({
          messages: bounded.messages,
          model: route.model,
          runId,
          sceneRevision: 1,
          sessionId: activeCharacter.id,
          signal: abortCtrl.signal,
          onAction: handleActionEvent,
          onChunk: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (activeRunIdRef.current !== runId) return;
            const delta = evt?.payload?.delta || '';
            acc += delta;
            setStreamingText(acc);
            setLiveSubtitle(acc);
            if (!voiceOutputEnabledRef.current && delta) {
              textLipSyncRef.current?.pushTextDelta?.(delta);
            }
          },
          onAudioChunk: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (activeRunIdRef.current !== runId) return;
            const p = evt?.payload;
            if (p && (p.audioBase64 || p.pcm16Base64 || p.audioUrl)) {
              // Automatically yield Browser TTS to WS backend CosyVoice audio
              backendAudioActiveRunRef.current = runId;
              browserTtsRef.current?.stop?.();
              lipSyncRef.current?.enqueueAudio?.(p);
            }
          },
          onDone: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            finalizeAssistantTurn(evt?.payload?.text || evt?.payload?.replyText || acc);
          },
          onError: (evt) => {
            if (evt?.runId && evt.runId !== runId) return;
            if (activeRunIdRef.current !== runId) return;
            stopCurrentTurn();
            toast.error(
              evt?.payload?.message ||
                evt?.payload?.userMessage ||
                '本地语音后端连接异常，可在设置中切回浏览器直连'
            );
          }
        });
        if (activeRunIdRef.current === runId && wsRes && !wsRes.ok && !wsRes.aborted) {
          stopCurrentTurn();
          toast.error(wsRes.error || '本地语音后端连接异常，可在设置中切回浏览器直连');
        }
      } else {
        let acc = '';
        await deepseekRef.current.streamTurn({
          apiUrl: route.apiUrl,
          apiKey: route.apiKey,
          model: route.model,
          messages: bounded.messages,
          runId,
          sceneRevision: 1,
          sessionId: activeCharacter.id,
          signal: abortCtrl.signal,
          onAction: handleActionEvent,
          onChunk: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            const delta = evt?.payload?.delta || '';
            acc += delta;
            streamSpeechBuf += delta;
            setStreamingText(acc);
            setLiveSubtitle(acc);
            if (!voiceOutputEnabledRef.current && delta) {
              textLipSyncRef.current?.pushTextDelta?.(delta);
            }
            flushOnlineSpeech(false);
          },
          onDone: (evt) => {
            finalizeAssistantTurn(evt?.payload?.text || evt?.payload?.replyText || acc);
          },
          onError: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            stopCurrentTurn();
            toast.error(
              evt?.payload?.message ||
                evt?.payload?.userMessage ||
                '请求模型失败，请检查网络或接口设置'
            );
          }
        });
      }
    } catch (err) {
      if (activeRunIdRef.current === runId) {
        stopCurrentTurn();
        if (err?.name !== 'AbortError') {
          toast.error(err?.message || '发送失败');
        }
      }
    }
    return true;
    } finally {
      releaseSendGuard();
    }
  }, [
    activeCharacter,
    attachedVision,
    abortProactiveWhisper,
    stopCurrentTurn,
    providerConfig,
    wsReady,
    textRouteReady,
    browserOnline,
    offlineDemoActive,
    offlineDemoBeat,
    messages,
    currentPose,
    currentExpr,
    nightTheme,
    memoryDocs,
    episodicSummary
  ]);
  sendMessageRef.current = handleSendMessage;

  // 1-Tap Candidate Memory confirm / ignore
  const handleConfirmCandidate = useCallback(async (candId) => {
    if (!activeCharacter || !hermesRef.current) return;
    await hermesRef.current.confirmCandidate(activeCharacter.id, candId);
    const [nextDocs, nextCands] = await Promise.all([
      hermesRef.current.getMemoryDocs(activeCharacter.id),
      hermesRef.current.listPendingCandidates(activeCharacter.id)
    ]);
    setMemoryDocs(nextDocs);
    setPendingCandidates(nextCands);
    if (offlineDemoActive && offlineDemoBeat === OFFLINE_DEMO_BEATS.MEMORY_CAPTURE) {
      offlineDemoRef.current?.advanceToDreaming?.();
      setOfflineDemoBeat(OFFLINE_DEMO_BEATS.DREAMING);
    }
    toast.success('已写入 Hermes 常驻记忆');
  }, [activeCharacter, offlineDemoActive, offlineDemoBeat]);

  const handleIgnoreCandidate = useCallback(async (candId) => {
    if (!activeCharacter || !hermesRef.current) return;
    await hermesRef.current.ignoreCandidate(activeCharacter.id, candId);
    const nextCands = await hermesRef.current.listPendingCandidates(activeCharacter.id);
    setPendingCandidates(nextCands);
  }, [activeCharacter]);

  // Anthropic Dreaming sleep consolidation trigger (Online LLM -> Offline Heuristic fallback) & Undo
  const handleRunDream = useCallback(async ({ source = 'manual' } = {}) => {
    if (!activeCharacter || !hermesRef.current || dreamRunning) return;
    const targetChar = activeCharacter;
    const cid = targetChar.id;
    setDreamRunning(true);
    try {
      const llmCaller = createDreamLlmCaller({
        apiUrl: providerConfig.baseUrl,
        apiKey: providerConfig.apiKey,
        model: providerConfig.model || DEFAULT_MODEL,
        wsEnabled,
        wsUrl
      });

      const res = await runDreamConsolidation({
        characterId: cid,
        character: targetChar,
        memoryStore: hermesRef.current,
        llmCaller,
        pluginRegistry: pluginRegRef.current
      });

      if (activeCharIdRef.current === cid) {
        const [nextDocs, nextLogs, nextTimeline] = await Promise.all([
          hermesRef.current.getMemoryDocs(cid),
          hermesRef.current.listDreamLogs(cid),
          hermesRef.current.getTimeline(cid)
        ]);
        if (activeCharIdRef.current === cid) {
          setMemoryDocs(nextDocs);
          setDreamLogs(nextLogs);
          setEpisodicSummary(nextTimeline?.episodicSummary || '');

          if (res?.dreamNote) {
            setMessages((prev) => [
              ...prev,
              {
                id: createId('dream_msg'),
                role: 'assistant',
                kind: 'dream_note',
                content: res.dreamNote,
                ts: Date.now()
              }
            ]);
          }
          if (offlineDemoActive) {
            offlineDemoRef.current?.markDreamCompleted?.();
            setOfflineDemoBeat(OFFLINE_DEMO_BEATS.FREE_CHAT);
          }
        }
      }

      const modeTitle = res?.usedLlm
        ? `「${targetChar.name}」睡醒啦（在线模型巩固完成）`
        : llmCaller && res?.fallbackReason
          ? `「${targetChar.name}」睡醒啦（已自动降级为离线巩固）`
          : source === 'late_night_sleep'
            ? `伴眠结束，「${targetChar.name}」已自动整理今晚记忆`
            : `「${targetChar.name}」睡醒啦，记忆已整理完成`;

      toast.success(modeTitle, {
        description: res?.dreamNote || `新增 ${res?.added?.length || 0} 条，精简 ${res?.pruned?.length || 0} 条`,
        action: res?.dreamId
          ? {
              label: '撤销',
              onClick: () => handleUndoDream(res.dreamId)
            }
          : undefined
      });
    } catch (err) {
      toast.error(err?.message || '睡眠记忆整理失败');
    } finally {
      setDreamRunning(false);
    }
  }, [activeCharacter, dreamRunning, providerConfig, wsEnabled, wsUrl, offlineDemoActive]);

  useEffect(() => {
    runDreamRef.current = handleRunDream;
  }, [handleRunDream]);

  const handleUndoDream = useCallback(async (dreamId) => {
    if (!activeCharacter || !hermesRef.current) return;
    try {
      await hermesRef.current.undoDreamLog(activeCharacter.id, dreamId);
      const [nextDocs, nextLogs] = await Promise.all([
        hermesRef.current.getMemoryDocs(activeCharacter.id),
        hermesRef.current.listDreamLogs(activeCharacter.id)
      ]);
      setMemoryDocs(nextDocs);
      setDreamLogs(nextLogs);
      toast.success('已精确回滚本次梦境变更');
    } catch (err) {
      toast.error(err?.message || '回滚失败');
    }
  }, [activeCharacter]);

  // Voice recording toggle
  const handleToggleVoiceRecord = useCallback(async () => {
    const rec = voiceRecRef.current;
    if (!rec) return;
    lastUserActivityAtRef.current = Date.now();
    abortProactiveWhisper();
    if (isRecordingVoice) {
      const res = await rec.stop();
      setVoiceInterimText('');
      if (res?.transcript?.trim() && !res?.alreadyDelivered) {
        handleSendMessage(res.transcript.trim());
      } else if (res?.audioBase64 && wsEnabled && wsUrl && wsAdapterRef.current) {
        await dispatchBackendAudioToAsr(res);
      }
      return;
    }
    const channel = wsEnabled && wsUrl ? 'backend' : 'browser';
    const started = await rec.start({ preferredChannel: channel });
    if (!started?.ok) {
      toast.error(started?.message || '当前浏览器不支持麦克风语音输入');
    }
  }, [isRecordingVoice, handleSendMessage, wsEnabled, wsUrl, dispatchBackendAudioToAsr, abortProactiveWhisper]);

  // Hands-free full-duplex call toggle (all callbacks use fresh refs — zero stale closures)
  const handleToggleHandsFreeCall = useCallback(async () => {
    if (callState !== 'idle' && handsFreeRef.current) {
      await handsFreeRef.current.stop();
      setCallState('idle');
      toast.info('已结束免提语音通话');
      return;
    }
    if (!handsFreeRef.current) {
      handsFreeRef.current = createHandsFreeCallController({
        onStateChange: ({ state }) => setCallState(state),
        onInterruptPlayback: () => stopCurrentTurnRef.current?.(),
        onStartSegmentRecord: async () => {
          if (wsEnabledRef.current && wsUrlRef.current && voiceRecRef.current) {
            return voiceRecRef.current.startBackendRecording();
          }
          return { ok: true };
        },
        onStopSegmentRecord: async () => {
          if (voiceRecRef.current?.getMode?.() === 'recording_backend') {
            return voiceRecRef.current.stopBackendRecording();
          }
          if (!(wsEnabledRef.current && wsUrlRef.current)) {
            return {
              ok: false,
              audioBase64: '',
              mimeType: '',
              durationMs: 500,
              fallbackToBrowserAsr: true,
              message: '未配置本地语音后端，尝试使用浏览器语音识别'
            };
          }
          return { ok: false, audioBase64: '', mimeType: '', durationMs: 0, reason: 'not_recording' };
        },
        onCancelSegmentRecord: () => {
          voiceRecRef.current?.cancelBackendRecording?.();
          voiceRecRef.current?.stopBrowserRecognition?.();
        },
        onRecognizeAudio: async ({ audioBase64, mimeType }) => {
          if (wsEnabledRef.current && wsUrlRef.current && wsAdapterRef.current) {
            return wsAdapterRef.current.sendAudioInput({
              audioBase64,
              mimeType,
              sessionId: activeCharIdRef.current || DEFAULT_CHARACTER_ID
            });
          }
          return {
            ok: false,
            text: '',
            emotionHint: '',
            fallbackToBrowserAsr: true,
            message: '本地语音后端未连接，切换浏览器语音识别'
          };
        },
        fallbackBrowserRecognition: () =>
          new Promise((resolve) => {
            const rec = voiceRecRef.current;
            if (!rec) {
              resolve({ ok: false, text: '', message: '语音录制器未就绪' });
              return;
            }
            let settled = false;
            const finish = (payload) => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              setVoiceInterimText('');
              resolve(payload);
            };
            const timer = setTimeout(() => {
              rec.stopBrowserRecognition?.();
              finish({ ok: false, text: '', message: '浏览器语音识别超时' });
            }, 10000);
            const started = rec.startBrowserRecognition({
              lang: 'zh-CN',
              interimResults: true,
              onInterim: (t) => setVoiceInterimText(t || ''),
              onTranscript: (text) => finish({ ok: true, text }),
              onError: (err) => finish({ ok: false, text: '', message: err?.message || '浏览器语音识别失败' }),
              onEnd: ({ transcript }) => finish({ ok: Boolean(transcript), text: transcript || '' })
            });
            if (!started?.ok) {
              finish({ ok: false, text: '', message: started?.message || '当前浏览器不支持原生语音识别' });
            }
          }),
        onTranscriptReady: async ({ text }) => {
          const cleaned = text?.trim();
          if (!cleaned) return { ok: false };
          await sendMessageRef.current?.(cleaned);
          if (!lipSyncRef.current?.isSpeaking?.() && !browserTtsRef.current?.isSpeaking?.()) {
            handsFreeRef.current?.notifyPlaybackEnd?.();
          }
          return { ok: true };
        },
        onError: (err) => {
          toast.error(err?.message || '免提通话不可用');
        }
      });
    }
    const res = await handsFreeRef.current.start();
    if (res?.ok) {
      toast.success('免提通话已开启，直接开口说话即可');
    } else {
      setCallState('idle');
      toast.error(res?.error || res?.message || '需要麦克风权限才能开启免提通话');
    }
  }, [callState]);

  // Vision capture actions
  const handlePickVisionPhoto = useCallback(async (file) => {
    try {
      const compressed = await compressImageBlobToDataUrl(file, { maxEdge: 1024, quality: 0.82 });
      setAttachedVision(
        createVisionAttachment({
          source: VISION_SOURCES.PHOTO,
          dataUrl: compressed.dataUrl,
          label: '照片'
        })
      );
    } catch (err) {
      toast.error(err?.message || '图片处理失败');
    }
  }, []);

  const handleCaptureCamera = useCallback(async () => {
    try {
      const snap = await captureCameraSnapshot();
      setAttachedVision(
        createVisionAttachment({
          source: VISION_SOURCES.CAMERA,
          dataUrl: snap.dataUrl,
          label: '摄像头抓拍'
        })
      );
    } catch (err) {
      toast.error(err?.message || '无法打开摄像头');
    }
  }, []);

  const handleCaptureScreen = useCallback(async () => {
    try {
      const snap = await captureScreenSnapshot();
      setAttachedVision(
        createVisionAttachment({
          source: VISION_SOURCES.SCREEN,
          dataUrl: snap.dataUrl,
          label: '屏幕截图'
        })
      );
    } catch (err) {
      toast.error(err?.message || '屏幕截取已取消或不受支持');
    }
  }, []);

  // Encrypted Archive Export / Import
  const handleExportEncryptedArchive = useCallback(async (passphrase) => {
    if (!activeCharacter || !hermesRef.current) return;
    const bundle = await hermesRef.current.exportCharacterBundle(activeCharacter.id);
    const { DEFAULT_ARCHIVE_SCHEMA_VERSION, encryptArchivePayload } = await import('../core/archiveCrypto.js');
    const { messages, ...timeline } = bundle.timeline;
    const envelope = await encryptArchivePayload(
      {
        schemaVersion: DEFAULT_ARCHIVE_SCHEMA_VERSION,
        confirmedMemories: [],
        storyJournal: [],
        history: messages,
        sceneSnapshot: { hermesBundle: { ...bundle, timeline } }
      },
      passphrase
    );
    const blob = new Blob([JSON.stringify(envelope, null, 2)], {
      type: 'application/json;charset=utf-8'
    });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${activeCharacter.name || 'companion'}-${new Date().toISOString().slice(0, 10)}.xiaotao.json`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }, [activeCharacter]);

  const handleImportEncryptedArchive = useCallback(async (rawText, passphrase) => {
    if (!activeCharacter || !hermesRef.current) throw new Error('请先选择要恢复的角色');
    const { decryptArchivePayload } = await import('../core/archiveCrypto.js');
    const archive = await decryptArchivePayload(rawText, passphrase);
    const bundle = archive.sceneSnapshot?.hermesBundle;
    if (bundle?.schemaVersion !== 'hermes-bundle-v1' || !bundle.timeline || !bundle.docs) {
      throw new Error('该文件不包含小涛角色档案，当前角色的数据未被覆盖');
    }
    if (activeCharIdRef.current !== activeCharacter.id) {
      throw new Error('恢复已取消，当前角色已切换');
    }
    stopCurrentTurn();
    await hermesRef.current.importCharacterBundle(activeCharacter.id, {
      ...bundle,
      timeline: { ...bundle.timeline, messages: archive.history }
    });
    if (activeCharIdRef.current === activeCharacter.id) await loadCharacterWorkspace(activeCharacter);
  }, [activeCharacter, loadCharacterWorkspace, stopCurrentTurn]);

  const outboundSummary = useMemo(() => {
    const userLen = memoryDocs?.userMd?.length || 0;
    const memLen = memoryDocs?.memoryMd?.length || 0;
    const turnCount = Math.min(8, Math.ceil(messages.length / 2));
    return `本轮上下文：${activeCharacter?.name || '角色'}人设 + 画像 ${userLen}字 + 记忆 ${memLen}字 + 最近 ${turnCount} 轮`;
  }, [activeCharacter?.name, memoryDocs, messages.length]);

  const conversationActivity = resolveConversationActivity({
    callState,
    isRecordingVoice,
    isPlayingVoice,
    isStreaming,
    hasReplyText: Boolean(streamingText),
    sendBusy,
    dreamRunning
  });

  const enabledPluginCount = useMemo(
    () => plugins.filter((p) => p.enabled && p.status !== 'planned').length,
    [plugins]
  );

  // Toggle plugin enabled/disabled state with localStorage persistence & clean runtime teardown
  const handleTogglePlugin = useCallback((pluginId, nextEnabled) => {
    pluginRegRef.current?.setEnabled(pluginId, nextEnabled);
    const saved = loadSavedPluginEnabledMap();
    saved[pluginId] = Boolean(nextEnabled);
    savePluginEnabledMap(saved);

    if (!nextEnabled) {
      if (pluginId === WATCH_TOGETHER_PLUGIN_ID) {
        abortProactiveWhisper();
        screenSamplerRef.current?.stopSharing?.();
      } else if (pluginId === FOCUS_POMODORO_PLUGIN_ID) {
        pomodoroRef.current?.cancel?.();
      } else if (pluginId === LATE_NIGHT_SLEEP_PLUGIN_ID) {
        sleepRef.current?.stop?.({ restoreTheme: false });
      }
    }
  }, [abortProactiveWhisper]);

  // Direct-entry daily check-in quick reply handler
  const handleSelectCheckinReply = useCallback(async (replyText) => {
    setCheckinCard(null);
    if (!replyText) return;
    if (textRouteReady) {
      await handleSendMessage(replyText);
      return;
    }
    if (!activeCharacter || !hermesRef.current) return;
    const userTurn = {
      id: createId('usr'),
      role: 'user',
      content: replyText,
      ts: Date.now()
    };
    const localReply = {
      id: createId('ast'),
      role: 'assistant',
      content: `收到你的今日打卡啦。「${replyText}」，我记在心里了，有空慢慢聊，${activeCharacter.name}随时都在。`,
      ts: Date.now() + 10
    };
    setMessages((prev) => [...prev, userTurn, localReply]);
    setLiveSubtitle(localReply.content);
    await hermesRef.current.appendTurn(activeCharacter.id, userTurn);
    await hermesRef.current.appendTurn(activeCharacter.id, localReply);
  }, [textRouteReady, handleSendMessage, activeCharacter]);

  // Unified context passed to all 4 dynamic plugin UI slots
  const pluginSlotContext = useMemo(
    () => ({
      watchTogetherState,
      pomodoroState,
      sleepState,
      visionReady,
      visionBadgeText: visionReadiness.badgeText,
      onOpenVisionSettings: () => {
        setPluginDrawerOpen(false);
        setSettingsFocusVision(true);
        setSettingsOpen(true);
      },
      onOpenPluginTab: (tabId) => {
        setPluginDrawerTab(tabId || 'overview');
        setPluginDrawerOpen(true);
      },
      // Watch-Together actions
      onStartWatchTogether: async () => {
        const res = await screenSamplerRef.current?.startSharing?.();
        if (res?.ok) {
          toast.success('陪我看已开启（像素差分节流抽帧）', {
            description: '画面仅存于临时内存，可随时一键暂停或停止共享'
          });
        }
      },
      onPauseWatchTogether: () => {
        abortProactiveWhisper();
        watchTogetherRef.current?.pause?.();
        toast.info('陪我看已隐私暂停，临时画面缓存已清空');
      },
      onResumeWatchTogether: () => {
        watchTogetherRef.current?.resume?.();
        toast.success('已恢复陪我看像素差分采样');
      },
      onStopWatchTogether: () => {
        abortProactiveWhisper();
        screenSamplerRef.current?.stopSharing?.();
        toast.info('已停止屏幕共享并立即清空临时画面缓存');
      },
      onConfigureWatchTogether: (cfg) => {
        watchTogetherRef.current?.configure?.(cfg);
      },
      onToggleWatchTogetherProactive: (enabled) => {
        if (enabled && !visionReady) {
          toast.info('请先在设置中配置视觉模型，再开启画面大变化主动搭话');
          return;
        }
        if (!enabled) {
          abortProactiveWhisper();
        }
        watchTogetherRef.current?.setProactiveEnabled?.(Boolean(enabled));
        toast.success(
          enabled
            ? '已开启「画面大变化主动搭话」（强冷却节流，随时可一键静音）'
            : '已关闭画面大变化主动搭话'
        );
      },
      onToggleWatchTogetherProactiveMute: (muted) => {
        if (muted) {
          abortProactiveWhisper();
        }
        watchTogetherRef.current?.setProactiveMuted?.(Boolean(muted));
        toast.info(muted ? '已静音主动搭话（仍保留陪我看画面共享）' : '已恢复主动轻声搭话');
      },
      onSetWatchTogetherProactiveCooldown: (ms) => {
        watchTogetherRef.current?.setProactiveCooldownMs?.(ms);
      },
      // Focus Pomodoro actions
      onSetPomodoroTask: (label) => {
        pomodoroRef.current?.setTaskLabel?.(label);
      },
      onStartPomodoro: ({ minutes = 25, taskLabel = '' } = {}) => {
        pomodoroRef.current?.start?.({ minutes, taskLabel, autoTick: true });
        avatarMgrRef.current?.setPose?.('idle');
        avatarMgrRef.current?.setExpression?.('listen');
        setCurrentPose('idle');
        setCurrentExpr('listen');
        toast.success(`专注番茄钟已开启（${minutes} 分钟）`);
      },
      onPausePomodoro: () => {
        pomodoroRef.current?.pause?.();
      },
      onResumePomodoro: () => {
        pomodoroRef.current?.resume?.({ autoTick: true });
      },
      onFinishPomodoroEarly: () => {
        pomodoroRef.current?.finishEarly?.();
      },
      onCancelPomodoro: () => {
        pomodoroRef.current?.cancel?.();
      },
      onSubmitPomodoroReview: async ({ outcome = 'completed', note = '' } = {}) => {
        const res = pomodoroRef.current?.submitReview?.({ outcome, note });
        if (!res) return;
        toast.success('专注验收已记录，将在下次睡眠梦境中自动巩固', {
          description: res.record.reviewNote || `${res.record.minutes} 分钟专注（${res.record.taskLabel}）`
        });
        if (textRouteReady) {
          await handleSendMessage(res.reviewMessage);
        } else if (activeCharacter && hermesRef.current) {
          const summaryMsg = {
            id: createId('pomo_note'),
            role: 'assistant',
            content: `辛苦啦！刚才这轮 ${res.record.minutes} 分钟专注（${res.record.taskLabel}）已经记下小成就了，先站起来喝口温水歇两分钟吧。`,
            ts: Date.now()
          };
          setMessages((prev) => [...prev, summaryMsg]);
          setLiveSubtitle(summaryMsg.content);
          await hermesRef.current.appendTurn(activeCharacter.id, summaryMsg);
        }
      },
      // Late-Night Sleep actions
      onConfigureSleep: (cfg) => {
        sleepRef.current?.configure?.(cfg);
      },
      onStartSleep: ({ durationMinutes = 30 } = {}) => {
        sleepRef.current?.start?.({
          durationMinutes,
          previousNightTheme: nightTheme,
          autoTick: true
        });
        avatarMgrRef.current?.setPose?.('soft');
        avatarMgrRef.current?.setExpression?.('gentle');
        setCurrentPose('soft');
        setCurrentExpr('gentle');
        toast.message(`深夜伴眠已开启（${durationMinutes} 分钟）`, {
          description: '暖灯夜色画布与雨声定时渐弱已启动，入睡后将自动整理记忆'
        });
      },
      onSleepNow: () => {
        sleepRef.current?.triggerSleepNow?.();
      },
      onStopSleep: () => {
        sleepRef.current?.stop?.({ restoreTheme: false });
      },
      onTriggerDream: () => {
        handleRunDream({ source: 'plugin_action' });
      }
    }),
    [
      watchTogetherState,
      pomodoroState,
      sleepState,
      visionReady,
      visionReadiness.badgeText,
      textRouteReady,
      handleSendMessage,
      activeCharacter,
      nightTheme,
      handleRunDream,
      abortProactiveWhisper
    ]
  );

  // ---------- V5 shell: appearance, tabs, living-photo interactions ----------
  const activePortraitUrl =
    (activeCharacter && characterPhotoMap[activeCharacter.id]) ||
    activeCharacter?.defaultAvatarUrl ||
    './assets/xiaotao-idle.webp';

  const headerStatusText =
    conversationActivity?.label && conversationActivity.id !== 'idle'
      ? conversationActivity.label
      : !browserOnline && !textRouteReady
        ? '设备离线'
        : wsReady
          ? '本地语音后端'
          : isLocalTextEndpoint
            ? '本地 Ollama'
            : apiKey
              ? '在线 · 随时陪你'
              : '未连接模型';

  // Colour mode shown in the sheet: "system" when following the OS, otherwise mirrors nightTheme.
  const appearanceMode = appearance.mode === 'system' ? 'system' : nightTheme ? 'dark' : 'light';

  useEffect(() => {
    applyPalette(appearance.palette, autoPaletteVars);
  }, [appearance.palette, autoPaletteVars]);

  useEffect(() => {
    saveAppearance(appearance);
  }, [appearance]);

  useEffect(() => {
    if (appearance.palette !== 'auto') return undefined;
    let alive = true;
    extractPaletteFromImage(activePortraitUrl).then((vars) => {
      if (alive) setAutoPaletteVars(vars);
    });
    return () => {
      alive = false;
    };
  }, [appearance.palette, activePortraitUrl]);

  useEffect(() => {
    if (appearance.mode !== 'system' || typeof window === 'undefined' || !window.matchMedia) return undefined;
    const mq = window.matchMedia('(prefers-color-scheme: dark)');
    const sync = () => setNightTheme(mq.matches);
    sync();
    mq.addEventListener?.('change', sync);
    return () => mq.removeEventListener?.('change', sync);
  }, [appearance.mode]);

  const handleAppearanceChange = (patch) => {
    if (patch.mode === 'light') setNightTheme(false);
    if (patch.mode === 'dark') setNightTheme(true);
    setAppearance((prev) => ({ ...prev, ...patch }));
  };

  const handleToggleNightTheme = () => {
    haptic('soft');
    const next = !nightTheme;
    setNightTheme(next);
    if (appearance.mode === 'system') {
      setAppearance((prev) => ({ ...prev, mode: next ? 'dark' : 'light' }));
    }
  };

  const activeTab = memoryDrawerOpen
    ? 'memory'
    : pluginDrawerOpen
      ? 'play'
      : appearanceOpen
        ? 'look'
        : settingsOpen
          ? 'settings'
          : 'chat';

  const handleSelectTab = (id) => {
    setInteractOpen(false);
    if (id === 'memory') {
      setMemoryDrawerTab('hermes');
      setMemoryDrawerOpen(true);
    } else if (id === 'play') {
      setPluginDrawerTab('overview');
      setPluginDrawerOpen(true);
    } else if (id === 'look') {
      setAppearanceOpen(true);
    } else if (id === 'settings') {
      setSettingsFocusVision(false);
      setSettingsOpen(true);
    } else {
      setMemoryDrawerOpen(false);
      setPluginDrawerOpen(false);
      setAppearanceOpen(false);
      setSettingsOpen(false);
      setSideSheetOpen(false);
    }
  };

  const INTERACT_REACTIONS = {
    pat: { expr: 'blush', motion: 'lower_voice', act: 'nod', caption: '被摸摸头啦 (〃ω〃)', particles: 'heart', count: 6, haptic: 'tap' },
    poke: { expr: 'listen', tap: true, act: 'shake', caption: '哎呀，被戳到了！', particles: 'star', count: 6, haptic: 'tap' },
    hug: { expr: 'gentle', act: 'squash', caption: '抱抱～', particles: 'heart', count: 10, haptic: 'success' },
    heart: { expr: 'blush', act: 'hop', caption: '比心 ♡', particles: 'heart', count: 8, haptic: 'heart' },
    flower: { expr: 'proud', act: 'sway', caption: '好香！谢谢你', particles: 'flower', count: 8, haptic: 'success' },
    lift: { expr: 'proud', act: 'lift', caption: '哇，好高！', particles: 'star', count: 8, haptic: 'success' },
    night: { expr: 'gentle', motion: 'lower_voice', act: 'sleepy', caption: '晚安，做个好梦', particles: 'sparkle', count: 6, haptic: 'soft' }
  };

  // Sync avatar FSM thinking & silent text-cadence lip-sync
  const isThinkingNow = Boolean(sendBusy || (isStreaming && !streamingText));
  useEffect(() => {
    avatarMgrRef.current?.setThinking?.(isThinkingNow);
  }, [isThinkingNow]);

  useEffect(() => {
    if (!isStreaming || voiceOutputEnabled) {
      if (textLipRafRef.current) {
        cancelAnimationFrame(textLipRafRef.current);
        textLipRafRef.current = null;
      }
      return undefined;
    }
    let lastT = performance.now();
    const tick = (now) => {
      const dt = Math.min(0.05, Math.max(0.004, (now - lastT) / 1000));
      lastT = now;
      textLipSyncRef.current?.step?.(dt);
      textLipRafRef.current = requestAnimationFrame(tick);
    };
    textLipRafRef.current = requestAnimationFrame(tick);
    return () => {
      if (textLipRafRef.current) {
        cancelAnimationFrame(textLipRafRef.current);
        textLipRafRef.current = null;
      }
    };
  }, [isStreaming, voiceOutputEnabled]);

  function handleAvatarInteract(kind, point) {
    const r = INTERACT_REACTIONS[kind];
    if (!r) return;
    const mgr = avatarMgrRef.current;
    lastUserActivityAtRef.current = Date.now();
    // Drive v2 facial + body choreography via AvatarDriver Hub FSM
    mgr?.triggerReaction?.(kind, { side: point?.side });
    if (!activeRunIdRef.current) {
      mgr?.setExpression?.(r.expr);
      setCurrentExpr(r.expr);
      if (portraitTapTimerRef.current) clearTimeout(portraitTapTimerRef.current);
      portraitTapTimerRef.current = setTimeout(() => {
        if (activeRunIdRef.current) return;
        const rest = mapPoseToExpression(currentPoseRef.current);
        mgr?.setExpression?.(rest);
        setCurrentExpr(rest);
      }, 1600);
    }
    const key = Date.now();
    setStageAct({ id: r.act, key });
    setStageCaption({ text: r.caption, key });
    clearTimeout(stageCaptionTimerRef.current);
    stageCaptionTimerRef.current = setTimeout(() => setStageCaption(null), 1800);

    let x = point?.x;
    let y = point?.y;
    if (!Number.isFinite(x) || !Number.isFinite(y)) {
      const host = stageMountRef.current?.getBoundingClientRect?.();
      if (host && host.width > 0) {
        x = host.left + host.width / 2;
        y = host.top + host.height * 0.4;
      } else {
        x = window.innerWidth / 2;
        y = window.innerHeight * 0.3;
      }
    }
    feedback(r.haptic, { x, y, particles: { kind: r.particles, count: r.count, spread: 80 } });
  }

  if (!ready) {
    return (
      <main className="grid min-h-dvh place-items-center px-6">
        <div className="w-full max-w-sm space-y-4 text-center">
          <p role={bootFailed ? 'alert' : 'status'} className="text-base text-[var(--text-ink)]">
            {bootFailed ? '暂时无法打开小涛的本地档案。' : '正在打开小涛的客厅…'}
          </p>
          {bootFailed && (
            <button type="button" onClick={() => window.location.reload()} className="tx-surface min-h-11 rounded-[10px] bg-[var(--accent-main)] px-4 text-sm font-medium text-[var(--accent-ink)]">
              重新加载
            </button>
          )}
        </div>
      </main>
    );
  }

  if (isPetMode) {
    return (
      <>
        <Toaster position="top-center" richColors />
        <StagePanel
          stageMountRef={stageMountRef}
          character={activeCharacter}
          avatarMode={avatarMode}
          avatarStatus={avatarStatus}
          isFullscreenCall={false}
          isPetMode={true}
          nightTheme={nightTheme}
          rainEnabled={rainEnabled}
          callState={callState}
          liveSubtitle={liveSubtitle}
          dreamRunning={dreamRunning}
          onToggleHandsFreeCall={handleToggleHandsFreeCall}
          onStageVisibilityChange={setStageVisibility}
        />
      </>
    );
  }

  return (
    <div
      className="relative flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-ink)]"
      onInputCapture={(e) => {
        if (e.target?.matches?.('textarea[aria-label="输入消息"]')) {
          const nowTs = Date.now();
          lastComposerInputAtRef.current = nowTs;
          lastUserActivityAtRef.current = nowTs;
          abortProactiveWhisper();
          const hasText = String(e.target.value || '').trim().length > 0;
          avatarMgrRef.current?.setListening?.(hasText && !isStreaming);
          clearTimeout(typingListenTimerRef.current);
          if (hasText && !isStreaming) {
            typingListenTimerRef.current = setTimeout(() => {
              avatarMgrRef.current?.setListening?.(false);
            }, 2200);
          }
        }
      }}
      onKeyDownCapture={(e) => {
        if (e.target?.matches?.('textarea[aria-label="输入消息"]')) {
          const nowTs = Date.now();
          lastComposerInputAtRef.current = nowTs;
          lastUserActivityAtRef.current = nowTs;
          abortProactiveWhisper();
        }
      }}
    >
      <Toaster
        position="top-center"
        offset={isFullscreenCall ? { top: 64 } : undefined}
        mobileOffset={isFullscreenCall ? { top: 64 } : undefined}
        theme={nightTheme ? 'dark' : 'light'}
        toastOptions={{ style: { borderRadius: '16px' } }}
      />

      {/* Main Responsive Shell: Push-slides right when mobile SideSheet opens; Desktop 3-Zone Muse Workbench */}
      <div
        data-main-shell="true"
        className={cn(
          'shell-push relative flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden bg-[var(--bg-canvas)]',
          sideSheetOpen && 'translate-x-[77.4vw] scale-[0.96] rounded-[24px] shadow-[var(--shadow-float)] lg:translate-x-0 lg:scale-100 lg:rounded-none lg:shadow-none'
        )}
      >
        {/* Mobile bottom 5-slot pill (order-last) / Desktop far-left 56px vertical Icon Rail (lg:order-first) */}
        <TabBar
          active={activeTab}
          onSelect={handleSelectTab}
          inert={isFullscreenCall}
          badges={{ settings: !textRouteReady && !offlineDemoActive }}
        />

        {/* Responsive Grid: Mobile [Header / Stage / Chat] | Desktop [Center (Header + Chat) | Right Stage Inspector] */}
        <div className="grid flex-1 min-h-0 min-w-0 grid-cols-1 grid-rows-[auto_auto_minmax(0,1fr)] lg:grid-cols-[minmax(0,1fr)_minmax(340px,440px)] lg:grid-rows-[auto_minmax(0,1fr)] overflow-hidden">
          <div className="min-w-0 lg:col-start-1 lg:row-start-1">
            <AppHeader
              character={activeCharacter}
              portraitUrl={activePortraitUrl}
              statusText={headerStatusText}
              avatarTelemetry={avatarTelemetry}
              showOfflineBadge={offlineDemoActive && !textRouteReady}
              hasUnreadHint={pendingCandidates.length > 0 || Boolean(checkinCard)}
              onOfflineBadgeClick={() => {
                setSettingsFocusVision(false);
                setSettingsOpen(true);
              }}
              inert={isFullscreenCall}
              interactOpen={interactOpen}
              fullscreenTriggerRef={fullscreenTriggerRef}
              interactTriggerRef={interactTriggerRef}
              onOpenSideSheet={() => setSideSheetOpen(true)}
              onOpenCharacterStudio={() => setCharDrawerOpen(true)}
              onEnterFullscreen={() => {
                setInteractOpen(false);
                setIsFullscreenCall(true);
              }}
              onToggleInteract={() => setInteractOpen((v) => !v)}
            />
          </div>

          <div className="min-w-0 lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:h-full">
            <StagePanel
              stageMountRef={stageMountRef}
              character={activeCharacter}
              portraitUrl={characterPhotoMap[activeCharacter?.id] || activeCharacter?.defaultAvatarUrl}
              avatarMode={avatarMode}
              avatarStatus={avatarStatus}
              conversationActivity={conversationActivity}
              canInterrupt={sendBusy || isStreaming || isPlayingVoice}
              isFullscreenCall={isFullscreenCall}
              isPetMode={false}
              nightTheme={nightTheme}
              rainEnabled={rainEnabled}
              voiceOutputEnabled={voiceOutputEnabled}
              callState={callState}
              liveSubtitle={isStreaming || sendBusy ? streamingText : liveSubtitle}
              dreamRunning={dreamRunning}
              onSelectAvatarMode={(mode) => avatarMgrRef.current?.setMode(mode)}
              onToggleFullscreenCall={setIsFullscreenCall}
              onToggleNightTheme={handleToggleNightTheme}
              onToggleRain={() => {
                const next = !rainEnabled;
                setRainEnabled(next);
                if (next) {
                  ambientRef.current?.setVolume?.(sleepState?.phase === 'active' ? sleepState.rainVolume : 1);
                }
                ambientRef.current?.setEnabled?.(next);
              }}
              onToggleVoiceOutput={handleToggleVoiceOutput}
              onToggleHandsFreeCall={handleToggleHandsFreeCall}
              onStopPlayback={stopCurrentTurn}
              onStageVisibilityChange={setStageVisibility}
              avatarSize={appearance.avatarSize}
              stageAct={stageAct}
              stageCaption={stageCaption}
              fullscreenReturnFocusRef={fullscreenTriggerRef}
              onAvatarInteract={handleAvatarInteract}
              onTriggerDream={() => handleRunDream({ source: 'stage_button' })}
              onQuickUploadPhoto={handleQuickStagePhoto}
              onQuickUploadVrm={handleQuickStageVrm}
              onResetVrmCamera={() => avatarMgrRef.current?.resetCamera?.()}
              stageToolbarSlot={
                <PluginSlotRenderer
                  slot={PLUGIN_SLOTS.STAGE_TOOLBAR}
                  plugins={plugins}
                  context={pluginSlotContext}
                />
              }
              stageOverlaySlot={
                <PluginSlotRenderer
                  slot={PLUGIN_SLOTS.STAGE_OVERLAY}
                  plugins={plugins}
                  context={pluginSlotContext}
                />
              }
            />
          </div>

          <div inert={isFullscreenCall} className="flex min-h-0 min-w-0 flex-col lg:col-start-1 lg:row-start-2">
            {visionDegradePrompt && (
              <div
                role="alert"
                data-vision-degrade-banner="true"
                className="shrink-0 mx-4 sm:mx-6 mt-3 rounded-[24px] bg-[var(--bg-surface)] px-4 py-3 shadow-[var(--shadow-card)] space-y-2.5"
              >
                <div className="flex items-start justify-between gap-2">
                  <p className="text-[12.5px] leading-relaxed text-[var(--text-ink)]">
                    {visionDegradePrompt.message}
                  </p>
                  <button
                    type="button"
                    onClick={() => setVisionDegradePrompt(null)}
                    aria-label="关闭提示"
                    className="press shrink-0 inline-flex size-8 items-center justify-center rounded-full text-[16px] leading-none text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    ×
                  </button>
                </div>
                {visionDegradePrompt.pendingText && (
                  <p className="truncate text-[11.5px] text-[var(--text-muted)]">
                    待发文字：「{visionDegradePrompt.pendingText}」
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setSettingsFocusVision(true);
                      setSettingsOpen(true);
                    }}
                    className="press h-9 px-4 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    打开设置配置视觉模型
                  </button>
                  {visionDegradePrompt.canStripImage && (
                    <button
                      type="button"
                      onClick={() => {
                        const textOnly = visionDegradePrompt.pendingText;
                        setVisionDegradePrompt(null);
                        setAttachedVision(null);
                        if (textOnly) {
                          handleSendMessage(textOnly, { stripImage: true });
                        } else {
                          toast.info('已移除图片，可直接输入文字发送');
                        }
                      }}
                      className="press h-9 px-4 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      移除图片仅发文字
                    </button>
                  )}
                </div>
              </div>
            )}

            <TimelineChat
              character={activeCharacter}
              messages={messages}
              streamingText={streamingText}
              isStreaming={isStreaming}
              isPlayingVoice={isPlayingVoice}
              sendBusy={sendBusy}
              pendingCandidates={pendingCandidates}
              lateNightNudge={lateNightNudge}
              outboundSummary={outboundSummary}
              attachedVision={attachedVision}
              isRecordingVoice={isRecordingVoice}
              voiceInterimText={voiceInterimText}
              checkinCard={checkinCard}
              showFirstRunWelcome={!textRouteReady && !offlineDemoActive}
              offlineDemoActive={offlineDemoActive}
              offlineDemoBeat={offlineDemoBeat}
              offlineDemoChips={offlineDemoChips}
              dreamRunning={dreamRunning}
              unconfiguredPrompt={unconfiguredPrompt}
              onStartOfflineDemo={handleStartOfflineDemo}
              onQuickUploadPhoto={handleQuickStagePhoto}
              onOpenSettings={() => {
                setSettingsFocusVision(false);
                setSettingsOpen(true);
              }}
              onSelectDemoChip={(chipText) => {
                handleSendMessage(chipText, { forceOfflineDemo: true, fromDemoChip: true });
              }}
              onTriggerDream={() => handleRunDream({ source: 'offline_demo' })}
              onDismissUnconfiguredPrompt={() => setUnconfiguredPrompt(null)}
              onSendInOfflineDemo={(pendingText) => {
                setUnconfiguredPrompt(null);
                if (pendingText) {
                  handleSendMessage(pendingText, { forceOfflineDemo: true });
                } else {
                  handleStartOfflineDemo();
                }
              }}
              onSelectCheckinReply={handleSelectCheckinReply}
              onDismissCheckinCard={() => setCheckinCard(null)}
              composerDockSlot={
                <PluginSlotRenderer
                  slot={PLUGIN_SLOTS.COMPOSER_DOCK}
                  plugins={plugins}
                  context={pluginSlotContext}
                />
              }
              onSendMessage={handleSendMessage}
              onStopStreaming={stopCurrentTurn}
              onConfirmCandidate={handleConfirmCandidate}
              onIgnoreCandidate={handleIgnoreCandidate}
              onDismissLateNightNudge={() => {
                lateNightDismissedRef.current = true;
                setLateNightNudge(null);
              }}
              onPickVisionPhoto={handlePickVisionPhoto}
              onCaptureVisionCamera={handleCaptureCamera}
              onCaptureVisionScreen={handleCaptureScreen}
              onClearVision={() => {
                setAttachedVision(null);
                setVisionDegradePrompt(null);
              }}
              onToggleVoiceRecord={handleToggleVoiceRecord}
              onTypingChange={(active, caretProgress) => {
                avatarMgrRef.current?.setUserTyping?.(active && !isStreaming, caretProgress);
              }}
              petEnabled={appearance.pet}
              portraitUrl={activePortraitUrl}
              faceRig={activeCharacter?.faceRig || null}
              avatarTelemetry={avatarTelemetry}
              nightTheme={nightTheme}
            />
          </div>
        </div>
      </div>

      {/* Drawers & Modals */}
      <Suspense fallback={<p role="status" className="fixed bottom-4 left-4 right-4 z-40 mx-auto w-fit rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-4 py-3 text-sm">正在打开面板…</p>}>
      {charDrawerOpen && <CharacterStudioDrawer
        open={charDrawerOpen}
        onOpenChange={setCharDrawerOpen}
        characters={characters}
        activeCharacterId={activeCharId}
        characterPhotoMap={characterPhotoMap}
        onSelectCharacter={handleSelectCharacter}
        onSaveCharacter={handleSaveCharacter}
        onDeleteCharacter={handleDeleteCharacter}
        onImportCardJson={handleImportCardJson}
        avatarTelemetry={avatarTelemetry}
        videoLoopSlots={videoLoopSlots}
        wsUrl={wsUrl}
        onUploadCharacterPhoto={handleUploadCharacterPhoto}
        onUploadCharacterVrm={handleUploadCharacterVrm}
        onUploadVideoLoop={handleUploadVideoLoop}
        onClearVideoLoop={handleClearVideoLoop}
        onPreviewAvatarState={(mode) => {
          if (mode === 'blink') avatarMgrRef.current?.triggerBlink?.({ double: true });
          else if (mode === 'thinking') {
            avatarMgrRef.current?.setThinking?.(true);
            setTimeout(() => avatarMgrRef.current?.setThinking?.(false), 1800);
          } else if (mode === 'pat') {
            handleAvatarInteract('pat');
          }
        }}
        onOpenMemoryDrawer={() => {
          setMemoryDrawerTab('hermes');
          setMemoryDrawerOpen(true);
        }}
        onPreviewFaceRig={(rig, opts) => {
          avatarMgrRef.current?.setFaceRig?.(rig);
          if (opts?.simulateMotion) {
            avatarMgrRef.current?.triggerTapReaction?.();
            browserTtsRef.current?.speak?.('五官锚点校准预览中，眨眼和说话口型都对齐啦。', {
              voiceProfile: activeCharacter?.voiceProfile,
              emotion: 'gentle'
            });
          }
        }}
        availableVoices={availableVoices}
        onPreviewVoice={(vp, name) => {
          browserTtsRef.current?.speak?.(`你好呀，我是${name || '小涛'}，现在听起来自然吗？`, {
            voiceProfile: vp,
            emotion: 'gentle'
          });
        }}
      />}

      {memoryDrawerOpen && <MemoryDreamDrawer
        open={memoryDrawerOpen}
        onOpenChange={setMemoryDrawerOpen}
        initialTab={memoryDrawerTab}
        character={activeCharacter}
        memoryDocs={memoryDocs}
        tombstones={tombstones}
        dreamLogs={dreamLogs}
        dreamRunning={dreamRunning}
        onSaveMemoryDocs={async (next) => {
          if (!activeCharacter) return;
          const saved = await hermesRef.current.saveMemoryDocs(activeCharacter.id, next);
          setMemoryDocs(saved);
        }}
        onAddTombstone={async (text) => {
          if (!activeCharacter) return;
          await hermesRef.current.addTombstone(activeCharacter.id, text);
          const [nextDocs, nextTombs, nextCands] = await Promise.all([
            hermesRef.current.getMemoryDocs(activeCharacter.id),
            hermesRef.current.listTombstones(activeCharacter.id),
            hermesRef.current.listPendingCandidates(activeCharacter.id)
          ]);
          setMemoryDocs(nextDocs);
          setTombstones(nextTombs);
          setPendingCandidates(nextCands);
        }}
        onRunDream={() => handleRunDream({ source: 'memory_drawer' })}
        onUndoDream={handleUndoDream}
        onSearchSessions={async (query) => {
          if (!activeCharacter) return [];
          return hermesRef.current.searchSessions(activeCharacter.id, query, { limit: 12 });
        }}
        onExportEncryptedArchive={handleExportEncryptedArchive}
        onImportEncryptedArchive={handleImportEncryptedArchive}
        onClearCharacterTimeline={async () => {
          if (!activeCharacter) return;
          stopCurrentTurn();
          await hermesRef.current.clearTimeline(activeCharacter.id);
          await loadCharacterWorkspace(activeCharacter);
          toast.success(`已清空「${activeCharacter.name}」的对话时间线`);
        }}
      />}

      {pluginDrawerOpen && <PluginDockDrawer
        open={pluginDrawerOpen}
        onOpenChange={setPluginDrawerOpen}
        initialTab={pluginDrawerTab}
        plugins={plugins}
        pluginSlotContext={pluginSlotContext}
        onTogglePlugin={handleTogglePlugin}
      />}

      {settingsOpen && <SettingsModal
        open={settingsOpen}
        onOpenChange={(nextOpen) => {
          setSettingsOpen(nextOpen);
          if (!nextOpen) {
            setSettingsFocusVision(false);
          }
        }}
        initialExpandVision={settingsFocusVision}
        providerConfig={providerConfig}
        wsUrl={wsUrl}
        wsEnabled={wsEnabled}
        wsStatus={wsStatus}
        voiceOutputEnabled={voiceOutputEnabled}
        voiceSupported={Boolean(browserTtsRef.current?.isSupported?.())}
        chineseVoiceCount={availableVoices.length}
        onToggleVoiceOutput={handleToggleVoiceOutput}
        onSaveProviderConfig={(patch) => {
          const next = setProviderConfig(patch);
          setProviderConfigState(next);
          const nextRouteReady = Boolean(
            wsReady || next.apiKey || isLocalEndpoint(next.baseUrl || DEFAULT_BASE_URL)
          );
          if (nextRouteReady) {
            setUnconfiguredPrompt(null);
            if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
              offlineDemoRef.current?.stop?.();
              stopCurrentTurn();
              setOfflineDemoActive(false);
              setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
              toast.success('已切换至真实大模型对话');
            }
          }
          if (getVisionReadiness(next, { wsReady }).ready) {
            setVisionDegradePrompt(null);
          }
        }}
        onClearApiKey={() => {
          clearApiKey();
          setProviderConfigState(getProviderConfig());
        }}
        onClearVisionApiKey={() => {
          clearVisionApiKey();
          setProviderConfigState(getProviderConfig());
        }}
        onSaveWsConfig={(url, enabled) => {
          setSavedWsUrl(url);
          setWsBackendEnabled(enabled);
          setWsUrlState(url);
          setWsEnabledState(enabled);
          if (!enabled) {
            wsAdapterRef.current?.disconnect?.('disabled');
          }
          wsAdapterRef.current?.setUrl?.(url);
          setWsStatus(enabled ? '已启用' : '浏览器直连');
          if (enabled && url) {
            setVisionDegradePrompt(null);
            setUnconfiguredPrompt(null);
            if (offlineDemoActive || offlineDemoRef.current?.getState?.().active) {
              offlineDemoRef.current?.stop?.();
              stopCurrentTurn();
              setOfflineDemoActive(false);
              setOfflineDemoBeat(OFFLINE_DEMO_BEATS.IDLE);
              toast.success('已切换至本地语音后端对话');
            }
          }
        }}
        onTestWsConnection={async (url) => {
          if (!wsAdapterRef.current?.checkHealth) {
            return { ok: false, message: 'WebSocket 适配器尚未就绪' };
          }
          const res = await wsAdapterRef.current.checkHealth(url);
          return {
            ...res,
            message: res?.error || res?.message || ''
          };
        }}
        onClearWsConfig={() => {
          clearSavedWsUrl();
          wsAdapterRef.current?.disconnect?.('config_cleared');
          wsAdapterRef.current?.setUrl?.('');
          setWsUrlState('');
          setWsEnabledState(false);
          setWsStatus('浏览器直连');
        }}
      />}

      {interactOpen && <InteractMenu
        open={interactOpen}
        onClose={() => setInteractOpen(false)}
        triggerRef={interactTriggerRef}
        onAction={(id) => {
          setInteractOpen(false);
          handleAvatarInteract(id);
        }}
      />}

      {sideSheetOpen && <SideSheet
        open={sideSheetOpen}
        onOpenChange={setSideSheetOpen}
        characters={characters}
        activeCharacterId={activeCharId}
        characterPhotoMap={characterPhotoMap}
        onSelectCharacter={handleSelectCharacter}
        onOpenCharacterStudio={() => {
          setSideSheetOpen(false);
          setCharDrawerOpen(true);
        }}
        onOpenSettings={() => {
          setSideSheetOpen(false);
          setSettingsFocusVision(false);
          setSettingsOpen(true);
        }}
        onNewChat={() => {
          setSideSheetOpen(false);
          document.querySelector('textarea[aria-label="输入消息"]')?.focus?.();
        }}
      />}

      {appearanceOpen && <AppearanceSheet
        open={appearanceOpen}
        onOpenChange={setAppearanceOpen}
        appearance={{ ...appearance, mode: appearanceMode }}
        onChange={handleAppearanceChange}
        feedbackSettings={feedbackPrefs}
        onFeedbackChange={(patch) => setFeedbackPrefs(setFeedbackSettings(patch))}
        portraitUrl={activePortraitUrl}
        characterName={activeCharacter?.name || '小涛'}
        autoPaletteReady={true}
      />}
      </Suspense>
    </div>
  );
}
