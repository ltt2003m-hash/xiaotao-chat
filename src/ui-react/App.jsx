import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Toaster, toast } from 'sonner';
import {
  BookOpen,
  Settings2,
  Users
} from 'lucide-react';

import { createId } from '../core/events.js';
import {
  DEFAULT_CHARACTER_ID,
  createCharacterStore,
  resolveCharacterActivity
} from '../core/characterStore.js';
import {
  createHermesMemoryStore,
  extractHeuristicCandidates
} from '../core/hermesMemory.js';
import {
  runDreamConsolidation,
  shouldTriggerDream
} from '../core/dreamConsolidator.js';
import {
  checkLateNightRestNudge,
  evaluateUserInputSafety
} from '../core/safetyGuardrail.js';
import { createPluginRegistry } from '../core/pluginRegistry.js';
import {
  decryptArchivePayload,
  encryptArchivePayload
} from '../core/archiveCrypto.js';

import {
  DEFAULT_MODEL,
  buildBoundedContext,
  clearApiKey,
  getApiKey,
  getModel,
  getRememberKeyFlag,
  setApiKey,
  setModel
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
  mapActionToPose
} from '../stage/avatarDriver.js';
import { createLivePhotoDriver } from '../stage/livePhotoDriver.js';
import { createChibi25dDriver } from '../stage/chibi25dDriver.js';
import { createVrmDriver } from '../stage/vrmDriver.js';
import { createLipSyncController } from '../stage/lipSync.js';

import { createAmbientAudio } from '../runtime/ambientAudio.js';
import { createVoiceRecorder } from '../runtime/voiceRecorder.js';
import { createHandsFreeCallController } from '../runtime/handsFreeCall.js';
import {
  captureCameraSnapshot,
  captureScreenSnapshot,
  compressImageBlobToDataUrl,
  createVisionAttachment,
  VISION_SOURCES
} from '../runtime/visionCapture.js';

import { StagePanel } from './components/StagePanel.jsx';
import { TimelineChat } from './components/TimelineChat.jsx';
import { CharacterStudioDrawer } from './components/CharacterStudioDrawer.jsx';
import { MemoryDreamDrawer } from './components/MemoryDreamDrawer.jsx';
import { PluginDockDrawer } from './components/PluginDockDrawer.jsx';
import { SettingsModal } from './components/SettingsModal.jsx';

const THEME_STORAGE_KEY = 'companion_v4_theme';
const AVATAR_MODE_STORAGE_KEY = 'companion_v4_avatar_mode';

function detectPetMode() {
  if (typeof window === 'undefined') return false;
  try {
    return new URLSearchParams(window.location.search).get('mode') === 'pet';
  } catch {
    return false;
  }
}

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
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
  const ambientRef = useRef(null);
  const voiceRecRef = useRef(null);
  const handsFreeRef = useRef(null);
  const stageMountRef = useRef(null);

  // Active turn cancellation controller
  const activeAbortRef = useRef(null);
  const activeRunIdRef = useRef(null);
  const sessionStartRef = useRef(Date.now());
  const lateNightDismissedRef = useRef(false);

  // App UI State
  const [ready, setReady] = useState(false);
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

  const [plugins, setPlugins] = useState([]);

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

  // Streaming & composer state
  const [isStreaming, setIsStreaming] = useState(false);
  const [streamingText, setStreamingText] = useState('');
  const [liveSubtitle, setLiveSubtitle] = useState('');
  const [attachedVision, setAttachedVision] = useState(null);
  const [isRecordingVoice, setIsRecordingVoice] = useState(false);
  const [voiceInterimText, setVoiceInterimText] = useState('');
  const [callState, setCallState] = useState('idle');
  const [lateNightNudge, setLateNightNudge] = useState(null);

  // Connection & settings
  const [apiKey, setApiKeyState] = useState(() => getApiKey());
  const [rememberKey, setRememberKeyState] = useState(() => getRememberKeyFlag());
  const [model, setModelState] = useState(() => getModel() || DEFAULT_MODEL);
  const [wsUrl, setWsUrlState] = useState(() => getSavedWsUrl());
  const [wsEnabled, setWsEnabledState] = useState(() => getWsBackendEnabled());
  const [wsStatus, setWsStatus] = useState(() => (getWsBackendEnabled() ? '已配置' : '浏览器直连'));

  // Drawers
  const [charDrawerOpen, setCharDrawerOpen] = useState(false);
  const [memoryDrawerOpen, setMemoryDrawerOpen] = useState(false);
  const [memoryDrawerTab, setMemoryDrawerTab] = useState('hermes');
  const [pluginDrawerOpen, setPluginDrawerOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);

  const activeCharacter = useMemo(
    () => characters.find((c) => c.id === activeCharId) || characters[0] || null,
    [characters, activeCharId]
  );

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

    const [timeline, docs, cands, tombs, logs, photoAsset, vrmAsset] = await Promise.all([
      hermesRef.current.getTimeline(cid),
      hermesRef.current.getMemoryDocs(cid),
      hermesRef.current.listPendingCandidates(cid),
      hermesRef.current.listTombstones(cid),
      hermesRef.current.listDreamLogs(cid),
      charStoreRef.current.getCharacterAsset(cid, 'photo'),
      charStoreRef.current.getCharacterAsset(cid, 'vrm')
    ]);

    let timelineMessages = Array.isArray(timeline?.messages) ? timeline.messages : [];
    if (timelineMessages.length === 0 && charObj.openingMessage) {
      const opening = {
        id: createId('open'),
        role: 'assistant',
        content: charObj.openingMessage,
        ts: Date.now()
      };
      await hermesRef.current.appendTurn(cid, opening);
      timelineMessages = [opening];
    }

    setMessages(timelineMessages);
    setEpisodicSummary(timeline?.episodicSummary || '');
    setMemoryDocs(docs || { userMd: '', memoryMd: '' });
    setPendingCandidates(Array.isArray(cands) ? cands : []);
    setTombstones(Array.isArray(tombs) ? tombs : []);
    setDreamLogs(Array.isArray(logs) ? logs : []);
    setLiveSubtitle(charObj.openingMessage || '');

    // Sync avatar photo / VRM asset
    const resolvedPhoto =
      (typeof photoAsset?.data === 'string' && photoAsset.data) ||
      charObj.defaultAvatarUrl ||
      './assets/xiaotao-idle.webp';

    setCharacterPhotoMap((prev) => ({ ...prev, [cid]: resolvedPhoto }));

    if (avatarMgrRef.current) {
      avatarMgrRef.current.setPhotoSource(resolvedPhoto);
      if (vrmAsset?.data && avatarMode === AVATAR_MODES.VRM_3D) {
        avatarMgrRef.current.loadCustomVrm(vrmAsset.data).catch(() => {});
      }
    }

    // Check cross-session idle Dreaming consolidation gently in background
    if (shouldTriggerDream(timeline, { minIdleHours: 6, minPendingTurns: 6 })) {
      runDreamConsolidation({
        characterId: cid,
        character: charObj,
        memoryStore: hermesRef.current,
        pluginRegistry: pluginRegRef.current
      })
        .then(async (res) => {
          if (res?.ok) {
            const [nextDocs, nextLogs] = await Promise.all([
              hermesRef.current.getMemoryDocs(cid),
              hermesRef.current.listDreamLogs(cid)
            ]);
            setMemoryDocs(nextDocs);
            setDreamLogs(nextLogs);
            if (res.dreamNote) {
              toast.message(`${charObj.name} 刚睡醒，整理了上次聊天的记忆`, {
                description: res.dreamNote
              });
            }
          }
        })
        .catch(() => {});
    }
  }, [avatarMode]);

  // One-time bootstrap of all core stores, avatar drivers, audio, and voice controllers
  useEffect(() => {
    let cancelled = false;

    async function boot() {
      const charStore = createCharacterStore();
      const hermes = createHermesMemoryStore();
      const pluginReg = createPluginRegistry({ includeUpcoming: true });
      const deepseek = createDeepSeekTextAdapter();
      const ambient = createAmbientAudio();

      await Promise.all([charStore.init(), hermes.init()]);
      if (cancelled) return;

      charStoreRef.current = charStore;
      hermesRef.current = hermes;
      pluginRegRef.current = pluginReg;
      deepseekRef.current = deepseek;
      ambientRef.current = ambient;

      setPlugins(pluginReg.listPlugins());
      const unsubPlugins = pluginReg.subscribe((snap) => {
        setPlugins(snap.plugins);
      });

      const list = await charStore.listCharacters();
      const activeId = (await charStore.getActiveCharacterId()) || list[0]?.id || DEFAULT_CHARACTER_ID;
      const activeObj = list.find((c) => c.id === activeId) || list[0];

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
      setActiveCharId(activeObj.id);

      // Initialize AvatarDriverManager with Photo-to-Live (Tier A), Chibi 2.5D, and 3D VRM
      const livePhoto = createLivePhotoDriver({
        initialPhoto: photoMap[activeObj.id] || './assets/xiaotao-idle.webp'
      });
      const chibi25d = createChibi25dDriver();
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

      // LipSync controller wired directly to AvatarDriverManager
      const lipSync = createLipSyncController({
        onVisemes: (visemes) => {
          avatarMgr.setVisemes(visemes);
        },
        onMouthOpen: (val) => {
          avatarMgr.setMouthOpen(val);
        }
      });
      lipSyncRef.current = lipSync;

      // WebSocket local 5060 Ti backend adapter
      wsAdapterRef.current = createWsBackendAdapter({
        url: getSavedWsUrl(),
        onStatusChange: (st) => {
          if (st?.state === 'connected') setWsStatus('已连接 5060 Ti 后端');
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

      // Voice recorder
      voiceRecRef.current = createVoiceRecorder({
        onInterimTranscript: (text) => setVoiceInterimText(text),
        onStateChange: (st) => {
          setIsRecordingVoice(st === 'recording');
        }
      });

      setReady(true);
      await loadCharacterWorkspace(activeObj);

      return () => {
        unsubPlugins();
      };
    }

    let cleanupFn = null;
    boot().then((fn) => {
      cleanupFn = fn;
    });

    return () => {
      cancelled = true;
      cleanupFn?.();
      activeAbortRef.current?.abort?.();
      lipSyncRef.current?.stopAll?.();
      ambientRef.current?.dispose?.();
      handsFreeRef.current?.stop?.();
      avatarMgrRef.current?.dispose?.();
      wsAdapterRef.current?.disconnect?.();
    };
  }, []);

  // Mount AvatarDriverManager once stage container is in DOM
  useEffect(() => {
    if (!ready || !stageMountRef.current || !avatarMgrRef.current) return;
    const mgr = avatarMgrRef.current;
    mgr.mount(stageMountRef.current, avatarMode).then(() => {
      if (isPetMode) {
        mgr.setTransparentBackground(true);
      }
      mgr.setNightAmbience(nightTheme);
      const photo = activeCharacter
        ? characterPhotoMap[activeCharacter.id] || activeCharacter.defaultAvatarUrl
        : './assets/xiaotao-idle.webp';
      if (photo) mgr.setPhotoSource(photo);
    });

    // Subtle pointer gaze follow across the viewport
    const onPointerMove = (e) => {
      const nx = (e.clientX / Math.max(1, window.innerWidth)) * 2 - 1;
      const ny = (e.clientY / Math.max(1, window.innerHeight)) * 2 - 1;
      mgr.setGaze({ x: nx * 0.85, y: ny * 0.65 });
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
    };
  }, [ready, isPetMode]);

  // Synchronous Local Stop (Redline <= 250ms)
  const stopCurrentTurn = useCallback(() => {
    activeRunIdRef.current = null;
    try {
      activeAbortRef.current?.abort?.();
    } catch {}
    activeAbortRef.current = null;
    try {
      wsAdapterRef.current?.interrupt?.();
    } catch {}
    try {
      lipSyncRef.current?.stopAll?.();
    } catch {}
    avatarMgrRef.current?.setWatching?.(false);
    setIsStreaming(false);
    setStreamingText('');
  }, []);

  // Switch active character (never overwrites timelines!)
  const handleSelectCharacter = useCallback(async (charId) => {
    if (!charStoreRef.current || charId === activeCharId) {
      setCharDrawerOpen(false);
      return;
    }
    stopCurrentTurn();
    const target = characters.find((c) => c.id === charId);
    if (!target) return;
    await charStoreRef.current.setActiveCharacterId(charId);
    setActiveCharId(charId);
    await loadCharacterWorkspace(target);
    setCharDrawerOpen(false);
    toast.success(`已切换到「${target.name}」`);
  }, [activeCharId, characters, loadCharacterWorkspace, stopCurrentTurn]);

  // Save new or edited character
  const handleSaveCharacter = useCallback(async (draft) => {
    const saved = await charStoreRef.current.saveCharacter(draft);
    const updatedList = await charStoreRef.current.listCharacters();
    setCharacters(updatedList);
    await charStoreRef.current.setActiveCharacterId(saved.id);
    setActiveCharId(saved.id);
    await loadCharacterWorkspace(saved);
    return saved;
  }, [loadCharacterWorkspace]);

  const handleDeleteCharacter = useCallback(async (charId) => {
    try {
      const res = await charStoreRef.current.deleteCharacter(charId);
      const updatedList = await charStoreRef.current.listCharacters();
      setCharacters(updatedList);
      const nextActive = updatedList.find((c) => c.id === res.activeCharacterId) || updatedList[0];
      setActiveCharId(nextActive.id);
      await loadCharacterWorkspace(nextActive);
      toast.success('已删除角色');
    } catch (err) {
      toast.error(err?.message || '删除角色失败');
    }
  }, [loadCharacterWorkspace]);

  const handleImportCardJson = useCallback(async (rawJson) => {
    const imported = await charStoreRef.current.importCharacterCard(rawJson);
    const updatedList = await charStoreRef.current.listCharacters();
    setCharacters(updatedList);
    await charStoreRef.current.setActiveCharacterId(imported.id);
    setActiveCharId(imported.id);
    await loadCharacterWorkspace(imported);
    return imported;
  }, [loadCharacterWorkspace]);

  const handleUploadCharacterPhoto = useCallback(async (charId, dataUrl) => {
    await charStoreRef.current.saveCharacterAsset(charId, 'photo', dataUrl);
    setCharacterPhotoMap((prev) => ({ ...prev, [charId]: dataUrl }));
    if (charId === activeCharId) {
      avatarMgrRef.current?.setPhotoSource(dataUrl);
      if (avatarMode !== AVATAR_MODES.LIVE_PHOTO) {
        await avatarMgrRef.current?.setMode(AVATAR_MODES.LIVE_PHOTO);
      }
    }
  }, [activeCharId, avatarMode]);

  const handleUploadCharacterVrm = useCallback(async (charId, file) => {
    await charStoreRef.current.saveCharacterAsset(charId, 'vrm', file, { fileName: file.name });
    if (charId === activeCharId) {
      const res = await avatarMgrRef.current?.loadCustomVrm(file);
      if (res?.ok) {
        toast.success(`已载入 3D VRM 模型：${file.name}`);
      } else {
        toast.error(res?.userMessage || 'VRM 模型载入失败');
      }
    }
  }, [activeCharId]);

  const handleQuickStagePhoto = useCallback(async (file) => {
    if (!activeCharacter) return;
    try {
      const dataUrl = await readFileAsDataUrl(file);
      await handleUploadCharacterPhoto(activeCharacter.id, dataUrl);
      toast.success(`已为「${activeCharacter.name}」激活单图动态化身`);
    } catch (err) {
      toast.error(err?.message || '图片载入失败');
    }
  }, [activeCharacter, handleUploadCharacterPhoto]);

  const handleQuickStageVrm = useCallback(async (file) => {
    if (!activeCharacter) return;
    await handleUploadCharacterVrm(activeCharacter.id, file);
  }, [activeCharacter, handleUploadCharacterVrm]);

  // Main message send pipeline (Safety Guardrail -> Plugin Hooks -> Hermes Recall -> DeepSeek / WS -> Inline Multi-Emotion -> Candidate Extraction)
  const handleSendMessage = useCallback(async (rawText) => {
    if (!activeCharacter || !hermesRef.current) return;
    const text = String(rawText || '').trim();
    const visionToUse = attachedVision;
    if (!text && !visionToUse) return;

    stopCurrentTurn();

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

    // Run plugin before-send hooks (isolated)
    let outgoingText = text || '帮我看看这张图。';
    if (pluginRegRef.current) {
      const hookOut = await pluginRegRef.current.runBeforeSendHooks({
        characterId: activeCharacter.id,
        text: outgoingText
      });
      if (typeof hookOut?.text === 'string' && hookOut.text.trim()) {
        outgoingText = hookOut.text.trim();
      }
    }

    // Append user turn to persistent per-character timeline
    const userMsg = {
      id: createId('usr'),
      role: 'user',
      content: outgoingText,
      imagePreview: visionToUse?.dataUrl || null,
      ts: Date.now()
    };
    setAttachedVision(null);
    setMessages((prev) => [...prev, userMsg]);
    await hermesRef.current.appendTurn(activeCharacter.id, {
      id: userMsg.id,
      role: 'user',
      content: outgoingText,
      ts: userMsg.ts
    });

    // 1. Independent Crisis Safety Guardrail (NEVER overridden by any persona)
    const safety = evaluateUserInputSafety(outgoingText);
    if (safety.triggered) {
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
      return;
    }

    // Check API connection before calling model
    const useWs = Boolean(wsEnabled && wsUrl);
    if (!useWs && !apiKey) {
      setSettingsOpen(true);
      toast.info('请先填写 DeepSeek API Key，或配置本地 5060 Ti 语音后端');
      return;
    }

    // 2. Build bounded Hermes + Session Recall + Plugin Context + A-Anchor payload
    const [recalled, pluginCtx] = await Promise.all([
      hermesRef.current.searchSessions(activeCharacter.id, outgoingText, { limit: 3 }).catch(() => []),
      pluginRegRef.current
        ? pluginRegRef.current.runContextHooks({
            character: activeCharacter,
            userText: outgoingText
          })
        : Promise.resolve({ hints: [] })
    ]);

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
      pendingImage: visionToUse?.dataUrl || null,
      hermesUserMd: memoryDocs.userMd,
      hermesMemoryMd: memoryDocs.memoryMd,
      episodicSummary,
      recalledSnippets: recalled,
      pluginContextHints: pluginCtx?.hints || [],
      enableAnchor: true
    });

    const runId = createId('run');
    activeRunIdRef.current = runId;
    const abortCtrl = new AbortController();
    activeAbortRef.current = abortCtrl;

    setIsStreaming(true);
    setStreamingText('');
    avatarMgrRef.current?.setWatching?.(true);

    const handleActionEvent = (evt) => {
      if (activeRunIdRef.current !== runId) return;
      const mood = evt?.payload?.mood;
      const expr = evt?.payload?.expr;
      const action = evt?.payload?.action || evt?.actionId;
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
    };

    const finalizeAssistantTurn = async (fullText) => {
      if (activeRunIdRef.current !== runId) return;
      activeRunIdRef.current = null;
      activeAbortRef.current = null;
      avatarMgrRef.current?.setWatching?.(false);
      setIsStreaming(false);
      setStreamingText('');

      const cleanReply = String(fullText || '').trim();
      if (!cleanReply) return;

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
      if (useWs && wsAdapterRef.current) {
        let acc = '';
        await wsAdapterRef.current.streamTurn({
          messages: bounded.messages,
          model,
          runId,
          sceneRevision: 1,
          sessionId: activeCharacter.id,
          signal: abortCtrl.signal,
          onAction: handleActionEvent,
          onChunk: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            const delta = evt?.payload?.delta || '';
            acc += delta;
            setStreamingText(acc);
            setLiveSubtitle(acc);
          },
          onAudioChunk: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            if (evt?.payload?.audioBase64) {
              lipSyncRef.current?.enqueueAudio?.(evt.payload);
            }
          },
          onDone: (evt) => {
            finalizeAssistantTurn(evt?.payload?.replyText || acc);
          },
          onError: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            stopCurrentTurn();
            toast.error(evt?.payload?.userMessage || '本地语音后端连接异常，可在设置中切回浏览器直连');
          }
        });
      } else {
        let acc = '';
        await deepseekRef.current.streamTurn({
          apiKey,
          model,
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
            setStreamingText(acc);
            setLiveSubtitle(acc);
          },
          onDone: (evt) => {
            finalizeAssistantTurn(evt?.payload?.replyText || acc);
          },
          onError: (evt) => {
            if (activeRunIdRef.current !== runId) return;
            stopCurrentTurn();
            toast.error(evt?.payload?.userMessage || '请求模型失败，请检查网络或 API Key');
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
  }, [
    activeCharacter,
    attachedVision,
    stopCurrentTurn,
    wsEnabled,
    wsUrl,
    apiKey,
    messages,
    currentPose,
    nightTheme,
    memoryDocs,
    episodicSummary,
    model
  ]);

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
    toast.success('已写入 Hermes 常驻记忆');
  }, [activeCharacter]);

  const handleIgnoreCandidate = useCallback(async (candId) => {
    if (!activeCharacter || !hermesRef.current) return;
    await hermesRef.current.ignoreCandidate(activeCharacter.id, candId);
    const nextCands = await hermesRef.current.listPendingCandidates(activeCharacter.id);
    setPendingCandidates(nextCands);
  }, [activeCharacter]);

  // Anthropic Dreaming sleep consolidation trigger & Undo
  const handleRunDream = useCallback(async () => {
    if (!activeCharacter || !hermesRef.current || dreamRunning) return;
    setDreamRunning(true);
    try {
      const res = await runDreamConsolidation({
        characterId: activeCharacter.id,
        character: activeCharacter,
        memoryStore: hermesRef.current,
        pluginRegistry: pluginRegRef.current
      });

      const [nextDocs, nextLogs, nextTimeline] = await Promise.all([
        hermesRef.current.getMemoryDocs(activeCharacter.id),
        hermesRef.current.listDreamLogs(activeCharacter.id),
        hermesRef.current.getTimeline(activeCharacter.id)
      ]);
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

      toast.success(`「${activeCharacter.name}」睡醒啦，记忆已整理完成`, {
        description: res?.dreamNote || `新增 ${res?.added?.length || 0} 条 · 精简 ${res?.pruned?.length || 0} 条`,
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
  }, [activeCharacter, dreamRunning]);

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
    if (isRecordingVoice) {
      const res = await rec.stop();
      setVoiceInterimText('');
      if (res?.transcript?.trim()) {
        handleSendMessage(res.transcript.trim());
      } else if (res?.audioBase64 && wsEnabled && wsUrl && wsAdapterRef.current) {
        try {
          const asr = await wsAdapterRef.current.recognizeAudio({
            audioBase64: res.audioBase64,
            mimeType: res.mimeType
          });
          if (asr?.text?.trim()) {
            handleSendMessage(asr.text.trim());
          } else {
            toast.info('没有听清说话内容，请再试一次');
          }
        } catch {
          toast.error('语音识别失败，请检查本地语音后端');
        }
      }
      return;
    }
    const channel = wsEnabled && wsUrl ? 'backend' : 'browser';
    const started = await rec.start({ preferredChannel: channel });
    if (!started?.ok) {
      toast.error(started?.message || '当前浏览器不支持麦克风语音输入');
    }
  }, [isRecordingVoice, handleSendMessage, wsEnabled, wsUrl]);

  // Hands-free full-duplex call toggle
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
        onInterruptPlayback: () => stopCurrentTurn(),
        onTranscriptReady: async ({ text }) => {
          if (text?.trim()) {
            await handleSendMessage(text.trim());
          }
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
      toast.error(res?.message || '需要麦克风权限才能开启免提通话');
    }
  }, [callState, handleSendMessage, stopCurrentTurn]);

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
    const envelope = await encryptArchivePayload(
      {
        character: activeCharacter,
        bundle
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
    const parsed = JSON.parse(rawText);
    const decrypted = await decryptArchivePayload(parsed, passphrase);
    const payload = decrypted?.payload || decrypted;
    const bundle = payload?.bundle || payload;
    if (!bundle || !activeCharacter) {
      throw new Error('档案格式无法识别');
    }
    await hermesRef.current.importCharacterBundle(activeCharacter.id, bundle);
    await loadCharacterWorkspace(activeCharacter);
  }, [activeCharacter, loadCharacterWorkspace]);

  const outboundSummary = useMemo(() => {
    const userLen = memoryDocs?.userMd?.length || 0;
    const memLen = memoryDocs?.memoryMd?.length || 0;
    const turnCount = Math.min(8, Math.ceil(messages.length / 2));
    return `本轮上下文：${activeCharacter?.name || '角色'}人设 + 画像 ${userLen}字 + 记忆 ${memLen}字 + 最近 ${turnCount} 轮`;
  }, [activeCharacter?.name, memoryDocs, messages.length]);

  if (isPetMode) {
    return (
      <>
        <Toaster position="top-center" richColors />
        <StagePanel
          stageMountRef={stageMountRef}
          character={activeCharacter}
          avatarMode={avatarMode}
          avatarStatus={avatarStatus}
          currentPose={currentPose}
          currentExpr={currentExpr}
          isStreaming={isStreaming}
          isFullscreenCall={false}
          isPetMode={true}
          nightTheme={nightTheme}
          rainEnabled={rainEnabled}
          callState={callState}
          liveSubtitle={liveSubtitle}
          dreamRunning={dreamRunning}
          onToggleHandsFreeCall={handleToggleHandsFreeCall}
        />
      </>
    );
  }

  return (
    <div className="flex h-dvh w-screen flex-col overflow-hidden bg-[var(--bg-canvas)] text-[var(--text-ink)]">
      <Toaster position="top-center" />

      {/* Minimal Top Bar */}
      <header className="shrink-0 h-14 px-4 sm:px-5 border-b border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-md flex items-center justify-between gap-3 z-20">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="h-8 w-8 rounded-[10px] overflow-hidden border border-[var(--border-hairline)] bg-[var(--bg-subtle)] shrink-0">
            <img
              src={
                (activeCharacter && characterPhotoMap[activeCharacter.id]) ||
                activeCharacter?.defaultAvatarUrl ||
                './assets/xiaotao-idle.webp'
              }
              alt={activeCharacter?.name || '小涛'}
              className="h-full w-full object-cover"
            />
          </div>
          <div className="min-w-0">
            <div className="flex items-center gap-2">
              <h1 className="truncate text-[15px] font-semibold tracking-[-0.01em] text-[var(--text-ink)]">
                {activeCharacter?.name || '小涛'}
              </h1>
              <span className="hidden sm:inline-block rounded-[6px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                {wsEnabled && wsUrl ? '本地语音后端' : apiKey ? '已就绪' : '待填 Key'}
              </span>
            </div>
            <p className="truncate text-[12px] text-[var(--text-muted)]">
              {activeCharacter?.subtitle || '具身伴侣引擎 · 本地私密陪伴'}
            </p>
          </div>
        </div>

        {/* Clean 3-button header utility group (zero toolbar bloat) */}
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={() => setCharDrawerOpen(true)}
            className="tx-surface inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <Users className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />
            <span className="hidden sm:inline">角色工坊</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setMemoryDrawerTab('hermes');
              setMemoryDrawerOpen(true);
            }}
            className="tx-surface inline-flex items-center gap-1.5 h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <BookOpen className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
            <span className="hidden sm:inline">记忆与梦境</span>
          </button>

          <button
            type="button"
            onClick={() => setSettingsOpen(true)}
            aria-label="连接与模型设置"
            className="tx-surface relative inline-flex h-9 w-9 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <Settings2 className="h-4 w-4" strokeWidth={1.7} />
            {!apiKey && !(wsEnabled && wsUrl) && (
              <span
                aria-hidden="true"
                className="absolute top-1.5 right-1.5 h-2 w-2 rounded-full bg-[var(--accent-main)]"
              />
            )}
          </button>
        </div>
      </header>

      {/* Main Responsive Workspace: Desktop Left Gallery Stage + Right Timeline / Mobile Vertical Stack */}
      <div className="flex flex-1 min-h-0 flex-col lg:flex-row overflow-hidden">
        <StagePanel
          stageMountRef={stageMountRef}
          character={activeCharacter}
          avatarMode={avatarMode}
          avatarStatus={avatarStatus}
          currentPose={currentPose}
          currentExpr={currentExpr}
          isStreaming={isStreaming}
          isFullscreenCall={isFullscreenCall}
          isPetMode={false}
          nightTheme={nightTheme}
          rainEnabled={rainEnabled}
          callState={callState}
          liveSubtitle={liveSubtitle}
          dreamRunning={dreamRunning}
          onSelectAvatarMode={(mode) => avatarMgrRef.current?.setMode(mode)}
          onToggleFullscreenCall={(next) => setIsFullscreenCall(next)}
          onToggleNightTheme={() => setNightTheme((v) => !v)}
          onToggleRain={() => {
            const next = !rainEnabled;
            setRainEnabled(next);
            ambientRef.current?.setEnabled?.(next);
          }}
          onToggleHandsFreeCall={handleToggleHandsFreeCall}
          onStopPlayback={stopCurrentTurn}
          onOpenCharacterStudio={() => setCharDrawerOpen(true)}
          onTriggerDream={handleRunDream}
          onQuickUploadPhoto={handleQuickStagePhoto}
          onQuickUploadVrm={handleQuickStageVrm}
          onResetVrmCamera={() => avatarMgrRef.current?.resetCamera?.()}
        />

        <TimelineChat
          character={activeCharacter}
          messages={messages}
          streamingText={streamingText}
          isStreaming={isStreaming}
          pendingCandidates={pendingCandidates}
          lateNightNudge={lateNightNudge}
          outboundSummary={outboundSummary}
          attachedVision={attachedVision}
          isRecordingVoice={isRecordingVoice}
          voiceInterimText={voiceInterimText}
          pluginCount={plugins.length}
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
          onClearVision={() => setAttachedVision(null)}
          onToggleVoiceRecord={handleToggleVoiceRecord}
          onOpenPluginDock={() => setPluginDrawerOpen(true)}
        />
      </div>

      {/* Drawers & Modals */}
      <CharacterStudioDrawer
        open={charDrawerOpen}
        onOpenChange={setCharDrawerOpen}
        characters={characters}
        activeCharacterId={activeCharId}
        characterPhotoMap={characterPhotoMap}
        onSelectCharacter={handleSelectCharacter}
        onSaveCharacter={handleSaveCharacter}
        onDeleteCharacter={handleDeleteCharacter}
        onImportCardJson={handleImportCardJson}
        onUploadCharacterPhoto={handleUploadCharacterPhoto}
        onUploadCharacterVrm={handleUploadCharacterVrm}
      />

      <MemoryDreamDrawer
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
        onRunDream={handleRunDream}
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
      />

      <PluginDockDrawer
        open={pluginDrawerOpen}
        onOpenChange={setPluginDrawerOpen}
        plugins={plugins}
        onTogglePlugin={(id, enabled) => {
          pluginRegRef.current?.setEnabled(id, enabled);
        }}
      />

      <SettingsModal
        open={settingsOpen}
        onOpenChange={setSettingsOpen}
        apiKey={apiKey}
        rememberKey={rememberKey}
        model={model}
        wsUrl={wsUrl}
        wsEnabled={wsEnabled}
        wsStatus={wsStatus}
        onSaveApiKey={(key, remember) => {
          setApiKey(key, { rememberOnDevice: remember });
          setApiKeyState(key);
          setRememberKeyState(remember);
        }}
        onClearApiKey={() => {
          clearApiKey();
          setApiKeyState('');
          setRememberKeyState(false);
        }}
        onChangeModel={(nextModel) => {
          setModel(nextModel);
          setModelState(nextModel);
        }}
        onSaveWsConfig={(url, enabled) => {
          setSavedWsUrl(url);
          setWsBackendEnabled(enabled);
          setWsUrlState(url);
          setWsEnabledState(enabled);
          wsAdapterRef.current?.setUrl?.(url);
          setWsStatus(enabled ? '已启用' : '浏览器直连');
        }}
        onTestWsConnection={async (url) => {
          const t0 = performance.now();
          const healthUrl = url.replace(/^wss:/i, 'https:').replace(/^ws:/i, 'http:').replace(/\/ws\/chat.*$/i, '/health');
          const res = await fetch(healthUrl, { method: 'GET' });
          if (!res.ok) return { ok: false, message: `HTTP ${res.status}` };
          return { ok: true, latencyMs: Math.round(performance.now() - t0) };
        }}
        onClearWsConfig={() => {
          clearSavedWsUrl();
          setWsUrlState('');
          setWsEnabledState(false);
          setWsStatus('浏览器直连');
        }}
      />
    </div>
  );
}
