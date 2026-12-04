import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  Check,
  Crosshair,
  Download,
  Film,
  Image as ImageIcon,
  Pencil,
  Play,
  Plus,
  RotateCcw,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Volume2
} from 'lucide-react';
import { toast } from 'sonner';
import {
  DEFAULT_FACE_RIG,
  DEFAULT_VOICE_PROFILE,
  createBlankCharacterDraft,
  exportCharacterCard,
  normalizeFaceRig,
  normalizeVoiceProfile,
  resolveCharacterActivity
} from '../../core/characterStore.js';
import { compressImageBlobToDataUrl } from '../../runtime/visionCapture.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { LiveMiniAvatar } from './LiveMiniAvatar.jsx';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

const PROFILE_TABS = [
  { id: 'activity', label: '动态' },
  { id: 'safety', label: '安全' },
  { id: 'avatar', label: '化身与互动' },
  { id: 'persona', label: '人设与声音' },
  { id: 'memory', label: '记忆与卡片' }
];

const VIDEO_SLOT_META = [
  { id: 'idle', label: '待机循环 (idle)', hint: '平时安静呼吸与眨眼' },
  { id: 'thinking', label: '思考动态 (thinking)', hint: '收到消息正在构思时播放' },
  { id: 'speaking', label: '说话动态 (speaking)', hint: '流式回复或语音朗读时播放' },
  { id: 'happy', label: '开心互动 (happy)', hint: '摸头、比心、送花等互动时播放' }
];

const VOICE_STYLE_OPTIONS = [
  { id: 'warm', label: '温润自然' },
  { id: 'warm_firm', label: '笃定护短' },
  { id: 'gentle', label: '轻柔安抚' },
  { id: 'crisp', label: '清亮利落' },
  { id: 'calm', label: '沉静低语' }
];

const LANDMARK_HANDLES = [
  { key: 'leftEye', label: '左眼', ariaLabel: '左眼锚点' },
  { key: 'rightEye', label: '右眼', ariaLabel: '右眼锚点' },
  { key: 'mouth', label: '嘴部', ariaLabel: '嘴部锚点' }
];

function readFileAsText(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('读取文件失败'));
    reader.readAsText(file, 'utf-8');
  });
}

function downloadJson(filename, data) {
  const blob = new Blob([JSON.stringify(data, null, 2)], {
    type: 'application/json;charset=utf-8'
  });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function FaceRigCalibrationBox({
  photoUrl,
  rig,
  calibOpen,
  setCalibOpen,
  previewingRig,
  draggingKey,
  setDraggingKey,
  calibBoxRef,
  onUpdateFromPointer,
  onLandmarkKeyDown,
  onPreviewMotion,
  onResetFaceRig,
  onAutoDetect
}) {
  const iod = Math.hypot(rig.rightEye.x - rig.leftEye.x, rig.rightEye.y - rig.leftEye.y);
  const faceCx = ((rig.leftEye.x + rig.rightEye.x) * 0.5) * 100;
  const faceCy = ((rig.leftEye.y + rig.rightEye.y) * 0.5 + iod * 0.25) * 100;
  const ovalRx = Math.max(8, iod * 1.15 * 100);
  const ovalRy = Math.max(10, iod * 1.45 * 100);

  return (
    <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2.5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            aria-expanded={calibOpen}
            onClick={() => setCalibOpen((v) => !v)}
            className="press inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <Crosshair className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.8} />
            校准五官锚点
          </button>
          {onAutoDetect && photoUrl && (
            <button
              type="button"
              onClick={onAutoDetect}
              className="press inline-flex items-center gap-1 h-8 px-2.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[11.5px] font-medium text-[var(--accent-main)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <Sparkles className="h-3 w-3" strokeWidth={2} />
              自动识别
            </button>
          )}
        </div>
        <span
          className={cn(
            'rounded-[6px] px-2 py-0.5 text-[11px] font-medium',
            rig.calibrated
              ? 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
              : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
          )}
        >
          {rig.calibrated ? '已校准' : '默认居中'}
        </span>
      </div>

      {calibOpen && (
        <div className="space-y-2.5">
          <p className="text-[11.5px] leading-relaxed text-[var(--text-muted)]">
            拖拽「左眼」「右眼」「嘴部」圆点对齐原图五官，也可用键盘方向键微调（按住 Shift 步长更大）。
          </p>

          <div className="flex justify-center">
            <div
              ref={calibBoxRef}
              data-vaul-no-drag=""
              style={{ touchAction: 'none' }}
              onPointerDown={(e) => e.stopPropagation()}
              onPointerMove={(e) => e.stopPropagation()}
              onPointerUp={(e) => e.stopPropagation()}
              className="relative inline-block max-w-[260px] overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] select-none"
            >
              <img
                src={photoUrl || './assets/xiaotao-idle.webp'}
                alt="锚点校准预览"
                draggable={false}
                className="block w-auto h-auto max-w-full max-h-[280px] pointer-events-none select-none"
              />

              <svg
                aria-hidden="true"
                viewBox="0 0 100 100"
                preserveAspectRatio="none"
                className="pointer-events-none absolute inset-0 h-full w-full"
              >
                <ellipse
                  cx={faceCx}
                  cy={faceCy}
                  rx={ovalRx}
                  ry={ovalRy}
                  fill="none"
                  stroke="var(--accent-main)"
                  strokeWidth="0.6"
                  strokeDasharray="2 1.8"
                  opacity="0.7"
                />
                <line x1={rig.neck.x * 100 - 3} y1={rig.neck.y * 100} x2={rig.neck.x * 100 + 3} y2={rig.neck.y * 100} stroke="var(--accent-main)" strokeWidth="0.7" opacity="0.75" />
                <line x1={rig.neck.x * 100} y1={rig.neck.y * 100 - 3} x2={rig.neck.x * 100} y2={rig.neck.y * 100 + 3} stroke="var(--accent-main)" strokeWidth="0.7" opacity="0.75" />
                {previewingRig && (
                  <>
                    <line x1={rig.leftEye.x * 100 - 3.2} y1={rig.leftEye.y * 100} x2={rig.leftEye.x * 100 + 3.2} y2={rig.leftEye.y * 100} stroke="var(--accent-main)" strokeWidth="1.2" strokeLinecap="round" />
                    <line x1={rig.rightEye.x * 100 - 3.2} y1={rig.rightEye.y * 100} x2={rig.rightEye.x * 100 + 3.2} y2={rig.rightEye.y * 100} stroke="var(--accent-main)" strokeWidth="1.2" strokeLinecap="round" />
                    <ellipse cx={rig.mouth.x * 100} cy={rig.mouth.y * 100} rx="3.4" ry="2.2" fill="var(--accent-soft)" stroke="var(--accent-main)" strokeWidth="0.9" />
                  </>
                )}
              </svg>

              {LANDMARK_HANDLES.map((item) => {
                const pt = rig[item.key];
                const active = draggingKey === item.key;
                return (
                  <button
                    key={item.key}
                    type="button"
                    data-landmark={item.key}
                    data-vaul-no-drag=""
                    aria-label={item.ariaLabel}
                    aria-valuetext={`${pt.x.toFixed(3)}, ${pt.y.toFixed(3)}`}
                    style={{
                      left: `${(pt.x * 100).toFixed(2)}%`,
                      top: `${(pt.y * 100).toFixed(2)}%`,
                      touchAction: 'none'
                    }}
                    onPointerDown={(e) => {
                      e.preventDefault();
                      e.stopPropagation();
                      e.currentTarget.setPointerCapture?.(e.pointerId);
                      setDraggingKey(item.key);
                      onUpdateFromPointer(item.key, e.clientX, e.clientY);
                    }}
                    onPointerMove={(e) => {
                      e.stopPropagation();
                      if (draggingKey !== item.key) return;
                      onUpdateFromPointer(item.key, e.clientX, e.clientY);
                    }}
                    onPointerUp={(e) => {
                      e.stopPropagation();
                      if (draggingKey === item.key) {
                        e.currentTarget.releasePointerCapture?.(e.pointerId);
                        setDraggingKey(null);
                      }
                    }}
                    onPointerCancel={(e) => {
                      e.stopPropagation();
                      setDraggingKey(null);
                    }}
                    onKeyDown={(e) => onLandmarkKeyDown(item.key, e)}
                    className={cn(
                      'tx-transform absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 whitespace-nowrap rounded-[6px] border px-1.5 py-0.5 text-[10.5px] font-semibold shadow-[var(--shadow-card)] cursor-grab active:cursor-grabbing',
                      active
                        ? 'z-20 scale-110 border-[var(--bg-surface)] bg-[var(--accent-main)] text-[var(--accent-ink)]'
                        : 'z-10 border-[var(--accent-main)] bg-[var(--bg-surface)]/92 text-[var(--text-ink)] hover:bg-[var(--accent-main)] hover:text-[var(--accent-ink)]'
                    )}
                  >
                    <span className="h-1.5 w-1.5 rounded-full bg-current shrink-0" />
                    {item.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div
            data-facerig-readout="true"
            className="tabular-nums flex flex-wrap items-center justify-between gap-2 rounded-[10px] bg-[var(--bg-subtle)] px-2.5 py-1.5 text-[11px] text-[var(--text-muted)]"
          >
            <span>左眼 ({rig.leftEye.x.toFixed(2)}, {rig.leftEye.y.toFixed(2)})</span>
            <span>右眼 ({rig.rightEye.x.toFixed(2)}, {rig.rightEye.y.toFixed(2)})</span>
            <span>嘴部 ({rig.mouth.x.toFixed(2)}, {rig.mouth.y.toFixed(2)})</span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={onPreviewMotion}
              className="press inline-flex items-center gap-1.5 h-8 px-3 rounded-full bg-[var(--accent-soft)] text-[12px] font-medium text-[var(--accent-main)] hover:opacity-90 cursor-pointer"
            >
              <Play className="h-3 w-3" strokeWidth={2.2} />
              预览眨眼与说话
            </button>
            <button
              type="button"
              onClick={onResetFaceRig}
              className="press inline-flex items-center gap-1.5 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              <RotateCcw className="h-3 w-3" strokeWidth={2} />
              恢复默认居中
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

export function CharacterStudioDrawer({
  open,
  onOpenChange,
  characters,
  activeCharacterId,
  characterPhotoMap,
  avatarTelemetry = null,
  videoLoopSlots = {},
  wsUrl = '',
  onSelectCharacter,
  onSaveCharacter,
  onDeleteCharacter,
  onImportCardJson,
  onUploadCharacterPhoto,
  onUploadCharacterVrm,
  onUploadVideoLoop,
  onClearVideoLoop,
  onPreviewFaceRig,
  onPreviewAvatarState,
  onOpenMemoryDrawer,
  availableVoices = [],
  onPreviewVoice
}) {
  const [activeTab, setActiveTab] = useState('activity');
  const [editing, setEditing] = useState(null);
  const [pendingPhotoDataUrl, setPendingPhotoDataUrl] = useState('');
  const [pendingVrmFile, setPendingVrmFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [calibOpen, setCalibOpen] = useState(false);
  const [draggingKey, setDraggingKey] = useState(null);
  const [previewingRig, setPreviewingRig] = useState(false);
  const [videoGenState, setVideoGenState] = useState({});
  const [videoBatchRunning, setVideoBatchRunning] = useState(false);
  const [videoBackendInfo, setVideoBackendInfo] = useState(null);

  const photoInputRef = useRef(null);
  const vrmInputRef = useRef(null);
  const cardInputRef = useRef(null);
  const calibBoxRef = useRef(null);
  const previewTimerRef = useRef(null);
  const videoAbortRef = useRef(null);

  const activeChar = characters.find((c) => c.id === activeCharacterId) || characters[0] || null;
  const activeThumb = (activeChar && characterPhotoMap?.[activeChar.id]) || activeChar?.defaultAvatarUrl || './assets/xiaotao-idle.webp';

  useEffect(() => {
    return () => {
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
      try {
        videoAbortRef.current?.abort?.();
      } catch {}
    };
  }, []);

  const startCreate = () => {
    const draft = createBlankCharacterDraft();
    setEditing({
      ...draft,
      faceRig: normalizeFaceRig(DEFAULT_FACE_RIG),
      voiceProfile: normalizeVoiceProfile(DEFAULT_VOICE_PROFILE)
    });
    setPendingPhotoDataUrl('');
    setPendingVrmFile(null);
    setCalibOpen(false);
    setPreviewingRig(false);
  };

  const startEdit = (char) => {
    if (!char) return;
    setEditing({
      ...char,
      faceRig: normalizeFaceRig(char.faceRig),
      voiceProfile: normalizeVoiceProfile(char.voiceProfile),
      dailySchedule: { ...(char.dailySchedule || {}) },
      tags: Array.isArray(char.tags) ? [...char.tags] : []
    });
    setPendingPhotoDataUrl(characterPhotoMap?.[char.id] || char.defaultAvatarUrl || '');
    setPendingVrmFile(null);
    setCalibOpen(false);
    setPreviewingRig(false);
  };

  const cancelEdit = () => {
    setEditing(null);
    setPendingPhotoDataUrl('');
    setPendingVrmFile(null);
    setCalibOpen(false);
    setDraggingKey(null);
    setPreviewingRig(false);
  };

  const [liveRig, setLiveRig] = useState(() => normalizeFaceRig(activeChar?.faceRig));
  const activeRigKey = activeChar ? `${activeChar.id}:${JSON.stringify(activeChar.faceRig || null)}` : '';

  useEffect(() => {
    setLiveRig(normalizeFaceRig(activeChar?.faceRig));
  }, [activeRigKey]);

  // Current calibration target: either the draft being edited OR the active character in the `化身与互动` tab
  const calibTarget = editing || activeChar;
  const calibRig = editing ? normalizeFaceRig(editing.faceRig) : liveRig;
  const calibPhotoUrl = editing
    ? (pendingPhotoDataUrl || './assets/xiaotao-idle.webp')
    : activeThumb;

  const commitFaceRig = (nextRig) => {
    const normalized = normalizeFaceRig(nextRig);
    if (editing) {
      setEditing((prev) => (prev ? { ...prev, faceRig: normalized } : prev));
      if (editing.id === activeCharacterId) {
        onPreviewFaceRig?.(normalized);
      }
    } else if (activeChar) {
      setLiveRig(normalized);
      onPreviewFaceRig?.(normalized);
      onSaveCharacter?.({ ...activeChar, faceRig: normalized });
    }
  };

  const updateLandmarkPoint = (key, nextX, nextY) => {
    const curRig = calibRig;
    const clampedX = Math.round(Math.min(0.9, Math.max(0.1, nextX)) * 10000) / 10000;
    const clampedY = Math.round(Math.min(0.9, Math.max(0.1, nextY)) * 10000) / 10000;
    const nextRig = normalizeFaceRig({
      calibrated: true,
      leftEye: key === 'leftEye' ? { x: clampedX, y: clampedY } : curRig.leftEye,
      rightEye: key === 'rightEye' ? { x: clampedX, y: clampedY } : curRig.rightEye,
      mouth: key === 'mouth' ? { x: clampedX, y: clampedY } : curRig.mouth
    });
    commitFaceRig(nextRig);
  };

  const updateLandmarkFromPointer = (key, clientX, clientY) => {
    const box = calibBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    updateLandmarkPoint(key, (clientX - rect.left) / rect.width, (clientY - rect.top) / rect.height);
  };

  const handleLandmarkKeyDown = (key, e) => {
    const step = e.shiftKey ? 0.02 : 0.005;
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -step;
    else if (e.key === 'ArrowRight') dx = step;
    else if (e.key === 'ArrowUp') dy = -step;
    else if (e.key === 'ArrowDown') dy = step;
    else return;
    e.preventDefault();
    const pt = calibRig[key];
    if (pt) updateLandmarkPoint(key, pt.x + dx, pt.y + dy);
  };

  const handleResetFaceRig = () => {
    commitFaceRig(normalizeFaceRig(DEFAULT_FACE_RIG));
    toast.success('已恢复默认居中五官锚点');
  };

  const handleAutoDetectRig = async (overrideUrl) => {
    const src = overrideUrl || calibPhotoUrl;
    if (!src) return;
    try {
      const { detectFaceRigFromImage } = await import('../../stage/faceRigDetector.js');
      const res = await detectFaceRigFromImage(src);
      if (res?.rig) {
        const nextRig = normalizeFaceRig({
          ...res.rig,
          calibrated: true,
          eyeAspect: res.eyeAspect,
          eyeOpennessHint: res.eyeOpennessHint
        });
        commitFaceRig(nextRig);
        toast.success('已自动识别五官锚点');
      }
    } catch {
      toast.info('未能自动定位五官，可手动拖拽微调');
    }
  };

  const handlePreviewMotion = () => {
    setPreviewingRig(true);
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    onPreviewFaceRig?.(calibRig, { simulateMotion: true });
    previewTimerRef.current = setTimeout(() => setPreviewingRig(false), 2500);
  };

  const handlePhotoPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.type.startsWith('image/')) {
      toast.error('请选择图片文件（PNG / JPG / WebP）');
      return;
    }
    try {
      const compressed = await compressImageBlobToDataUrl(file, { maxEdge: 1280, quality: 0.86 });
      let detectedRig = null;
      try {
        const { detectFaceRigFromImage } = await import('../../stage/faceRigDetector.js');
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

      if (editing) {
        setPendingPhotoDataUrl(compressed.dataUrl);
        setEditing((prev) =>
          prev
            ? {
                ...prev,
                avatarMode: 'photo_live',
                faceRig: detectedRig || prev.faceRig
              }
            : prev
        );
        if (detectedRig && editing.id === activeCharacterId) {
          onPreviewFaceRig?.(detectedRig);
        }
        toast.success('单图已载入并自动识别五官，可展开校准或直接保存启用');
      } else if (activeChar) {
        await onUploadCharacterPhoto?.(activeChar.id, compressed.dataUrl);
        if (detectedRig) {
          onPreviewFaceRig?.(detectedRig);
          await onSaveCharacter?.({ ...activeChar, avatarMode: 'photo_live', faceRig: detectedRig });
        }
        toast.success('已更新角色动态照片并自动对齐五官');
      }
    } catch (err) {
      toast.error(err?.message || '图片已损坏或格式不支持，请换一张重试');
    }
  };

  const handleVrmPick = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.vrm')) {
      toast.error('请选择 .vrm 格式的 3D 模型文件');
      return;
    }
    if (editing) {
      setPendingVrmFile(file);
      setEditing((prev) => (prev ? { ...prev, avatarMode: 'vrm' } : prev));
      toast.success(`已选择 3D 模型：${file.name}`);
    } else if (activeChar) {
      await onUploadCharacterVrm?.(activeChar.id, file);
    }
  };

  const handleVideoSlotPick = async (slotId, e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file || !activeChar) return;
    try {
      await onUploadVideoLoop?.(activeChar.id, slotId, file);
    } catch (err) {
      toast.error(err?.message || '视频循环绑定失败，已保持单图动态渲染');
    }
  };

  const handleCheckVideoBackend = async () => {
    try {
      const { fetchVideoCapabilities } = await import('../../adapters/videoApi.js');
      const info = await fetchVideoCapabilities(wsUrl);
      setVideoBackendInfo(info);
      if (!info.reachable) {
        toast.info(`未检测到本机后端（${info.baseUrl}）`, {
          description: '请先在本机 server/.env 填入 XIAOTAO_VIDEO_API_KEY 并启动 uvicorn server.app:app --port 8000'
        });
      } else if (!info.videoEnabled) {
        toast.info('本机后端已连通，但尚未配置图生视频 Key', {
          description: '请在 server/.env 填入 XIAOTAO_VIDEO_PROVIDER 与 XIAOTAO_VIDEO_API_KEY 后重启后端'
        });
      } else {
        toast.success(`本机图生视频代理就绪（${info.videoProvider} · ${info.videoModel}）`);
      }
      return info;
    } catch {
      toast.error('检测本机视频代理失败');
      return null;
    }
  };

  const handleCancelVideoGen = () => {
    try {
      videoAbortRef.current?.abort?.();
    } catch {}
    videoAbortRef.current = null;
    setVideoBatchRunning(false);
    setVideoGenState({});
    toast.info('已停止等待视频生成');
  };

  const handleGenerateVideoSlots = async (slotIds) => {
    if (!activeChar || videoBatchRunning) return;
    const targets = Array.isArray(slotIds) && slotIds.length > 0 ? slotIds : ['idle'];
    const controller = new AbortController();
    videoAbortRef.current = controller;
    setVideoBatchRunning(true);

    try {
      const { fetchVideoCapabilities, generateAvatarVideoSlot } = await import('../../adapters/videoApi.js');
      const info = await fetchVideoCapabilities(wsUrl);
      setVideoBackendInfo(info);

      if (!info.reachable) {
        toast.error(`无法连接本机后端（${info.baseUrl}）`, {
          description: '请先在本机运行 uvicorn server.app:app --port 8000，再点 AI 生成'
        });
        return;
      }
      if (!info.videoEnabled) {
        toast.error('本机后端未启用图生视频代理', {
          description: '请在 server/.env 填好 XIAOTAO_VIDEO_PROVIDER 和 XIAOTAO_VIDEO_API_KEY 后重启后端'
        });
        return;
      }

      let succeeded = 0;
      for (const slotId of targets) {
        if (controller.signal.aborted) break;
        setVideoGenState((prev) => ({
          ...prev,
          [slotId]: { stage: 'submitting', label: '提交中…', progress: 10 }
        }));
        try {
          const result = await generateAvatarVideoSlot({
            wsUrl,
            slot: slotId,
            imageUrl: activeThumb,
            characterName: activeChar.name || '',
            signal: controller.signal,
            onStatus: (st) => {
              setVideoGenState((prev) => ({ ...prev, [slotId]: st }));
            }
          });
          if (controller.signal.aborted) break;
          await onUploadVideoLoop?.(activeChar.id, slotId, result.blob);
          succeeded += 1;
          setVideoGenState((prev) => {
            const next = { ...prev };
            delete next[slotId];
            return next;
          });
        } catch (err) {
          if (err?.name === 'AbortError') break;
          setVideoGenState((prev) => {
            const next = { ...prev };
            delete next[slotId];
            return next;
          });
          toast.error(`${slotId} 视频生成失败：${err?.message || '请稍后重试'}`);
          if (targets.length === 1) break;
        }
      }

      if (!controller.signal.aborted && succeeded > 1) {
        toast.success(`已为「${activeChar.name}」生成并离线保存 ${succeeded}/${targets.length} 段动态视频`);
      }
    } finally {
      if (videoAbortRef.current === controller) {
        videoAbortRef.current = null;
      }
      setVideoBatchRunning(false);
    }
  };

  const handleCardImport = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const raw = await readFileAsText(file);
      const imported = await onImportCardJson(raw);
      toast.success(`已导入角色卡「${imported.name}」`);
    } catch (err) {
      toast.error(err?.message || '角色卡解析失败');
    }
  };

  const handleSave = async (e) => {
    e.preventDefault();
    if (!editing) return;
    if (!editing.name.trim()) {
      toast.error('请先填写角色名称');
      return;
    }
    setSaving(true);
    try {
      const saved = await onSaveCharacter(editing);
      if (pendingPhotoDataUrl && pendingPhotoDataUrl.startsWith('data:image/')) {
        await onUploadCharacterPhoto(saved.id, pendingPhotoDataUrl);
      }
      if (pendingVrmFile) {
        await onUploadCharacterVrm(saved.id, pendingVrmFile);
      }
      toast.success(`已保存角色「${saved.name}」`);
      cancelEdit();
    } catch (err) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSaving(false);
    }
  };

  const handleExport = (char) => {
    try {
      const card = exportCharacterCard(char);
      downloadJson(`${char.name || 'character'}-card-v2.json`, card);
      toast.success(`已导出「${char.name}」SillyTavern v2 角色卡（零密钥）`);
    } catch (err) {
      toast.error(err?.message || '导出失败');
    }
  };

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={(next) => {
        if (!next) cancelEdit();
        onOpenChange(next);
      }}
      title={editing ? (editing.name ? `编辑角色 · ${editing.name}` : '新建自定义角色') : '角色档案与工坊'}
      subtitle={
        editing
          ? '上传 1 张照片即可秒变动态呼吸化身，或自由定制性格、开场白与声音。'
          : '切换伴侣、校准五官与动态循环、定制人设声线，每个角色记忆完全隔离。'
      }
      widthClass="lg:w-[540px]"
      footer={
        editing ? (
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={cancelEdit}
              className="press h-10 px-4 rounded-full border border-[var(--border-hairline)] text-[13.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              返回列表
            </button>
            <button
              type="submit"
              form="char-studio-form"
              disabled={saving}
              className="press h-10 px-5 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13.5px] font-semibold hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              {saving ? '保存中...' : '保存并启用'}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => cardInputRef.current?.click()}
              className="press inline-flex items-center gap-1.5 h-10 px-3.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <Upload className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.8} />
              导入角色卡 JSON
            </button>
            <button
              type="button"
              onClick={startCreate}
              className="press inline-flex items-center gap-1.5 h-10 px-4 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13.5px] font-semibold hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <Plus className="h-4 w-4" strokeWidth={2.2} />
              新建角色
            </button>
          </div>
        )
      }
    >
      <input
        ref={cardInputRef}
        type="file"
        accept=".json,application/json"
        className="hidden"
        onChange={handleCardImport}
      />
      <input
        ref={photoInputRef}
        type="file"
        accept="image/*"
        className="hidden"
        onChange={handlePhotoPick}
      />
      <input
        ref={vrmInputRef}
        type="file"
        accept=".vrm"
        className="hidden"
        onChange={handleVrmPick}
      />

      {!editing ? (
        <div className="space-y-4">
          {/* Muse Profile Hero */}
          {activeChar && (
            <div
              data-profile-hero="true"
              className="flex flex-col items-center rounded-[24px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-4 py-4 text-center"
            >
              <div className="relative">
                <LiveMiniAvatar
                  portraitUrl={activeThumb}
                  size={76}
                  telemetry={avatarTelemetry}
                  className="border-[3px] border-[var(--accent-fill)] shadow-[var(--shadow-card)]"
                />
                <button
                  type="button"
                  aria-label="编辑头像照片"
                  title="更换角色照片"
                  onClick={() => photoInputRef.current?.click()}
                  className="press absolute -bottom-1 -right-1 inline-flex size-7 items-center justify-center rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] shadow-[var(--shadow-card)] cursor-pointer"
                >
                  <Pencil className="size-3.5" strokeWidth={2.2} />
                </button>
              </div>
              <h3 className="mt-2.5 text-[18px] font-bold text-[var(--text-ink)]">
                {activeChar.name}
              </h3>
              <p className="mt-0.5 max-w-[300px] truncate text-[12.5px] text-[var(--text-muted)]">
                {activeChar.subtitle || '本地私密具身伴侣'}
              </p>
            </div>
          )}

          {/* Muse 5-Slot Pill Segmented Bar */}
          <div
            role="tablist"
            aria-label="角色档案分栏"
            className="grid grid-cols-5 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1"
          >
            {PROFILE_TABS.map((tab) => {
              const selected = activeTab === tab.id;
              return (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={selected}
                  onClick={() => {
                    haptic('soft');
                    setActiveTab(tab.id);
                  }}
                  className={cn(
                    'press h-8 rounded-full px-1 text-[11.5px] font-semibold truncate cursor-pointer',
                    selected
                      ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] shadow-[var(--shadow-card)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {tab.label}
                </button>
              );
            })}
          </div>

          {/* Tab 1: 动态 (Activity + Partner List preserving T1_05/T1_06/T2_09) */}
          {activeTab === 'activity' && (
            <div className="space-y-3">
              {characters.map((char) => {
                const isActive = char.id === activeCharacterId;
                const thumb = characterPhotoMap?.[char.id] || char.defaultAvatarUrl || './assets/xiaotao-idle.webp';
                const activity = resolveCharacterActivity(char);

                return (
                  <div
                    key={char.id}
                    className={cn(
                      'tx-surface rounded-[16px] border p-3.5',
                      isActive
                        ? 'border-[var(--accent-main)] bg-[var(--accent-soft)]'
                        : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 hover:border-[var(--border-strong)]'
                    )}
                  >
                    <div className="flex items-start gap-3">
                      <button
                        type="button"
                        onClick={() => onSelectCharacter(char.id)}
                        className="relative h-12 w-12 shrink-0 overflow-hidden rounded-full border border-[var(--border-hairline)] bg-[var(--bg-subtle)] cursor-pointer"
                        aria-label={`切换到 ${char.name}`}
                      >
                        <img src={thumb} alt={char.name} className="h-full w-full object-cover object-top" />
                        {isActive && (
                          <span className="absolute right-0 bottom-0 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)]">
                            <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                          </span>
                        )}
                      </button>

                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-[14.5px] font-bold text-[var(--text-ink)]">
                            {char.name}
                          </span>
                          {isActive && (
                            <span className="rounded-full bg-[var(--accent-fill)] px-2 py-0.5 text-[10.5px] font-bold text-[var(--accent-fill-ink)]">
                              当前聊天
                            </span>
                          )}
                        </div>
                        <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                          {char.subtitle || '自定义伙伴'}
                        </p>
                        <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                          {String(activity.periodLabel || '').split('/')[0].trim()} · {activity.activity}
                        </p>

                        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                          {!isActive && (
                            <button
                              type="button"
                              onClick={() => onSelectCharacter(char.id)}
                              className="press h-8 px-3 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
                            >
                              切换
                            </button>
                          )}
                          <button
                            type="button"
                            onClick={() => startEdit(char)}
                            className="press h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            编辑
                          </button>
                          <button
                            type="button"
                            onClick={() => handleExport(char)}
                            className="press inline-flex items-center gap-1 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <Download className="h-3 w-3" strokeWidth={2} />
                            导出卡
                          </button>
                          {characters.length > 1 && (
                            <button
                              type="button"
                              onClick={() => onDeleteCharacter(char.id)}
                              aria-label={`删除 ${char.name}`}
                              className="press inline-flex h-8 w-8 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--danger-main)] hover:bg-[var(--danger-soft)] cursor-pointer"
                            >
                              <Trash2 className="h-3.5 w-3.5" strokeWidth={2} />
                            </button>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Tab 2: 安全 */}
          {activeTab === 'safety' && (
            <div className="space-y-3">
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-2">
                <div className="flex items-center gap-2 text-[14px] font-bold text-[var(--text-ink)]">
                  <ShieldCheck className="size-4 text-[var(--accent-main)]" strokeWidth={2.2} />
                  隐私与安全守护
                </div>
                <ul className="space-y-1.5 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                  <li>• 角色照片、视频循环与全部记忆仅存于你的本机浏览器 IndexedDB。</li>
                  <li>• 角色卡导出自动剥离全部 API Key 与本地地址，零密钥泄露。</li>
                  <li>• 内置心理危机独立护栏：高危词立即呈现 12356 / 400-161-9995 热线，零外发 LLM 请求。</li>
                </ul>
              </div>
            </div>
          )}

          {/* Tab 3: 化身与互动 (Photo/VRM + Auto-Rig + 3-Point Calibration + P1 Video Loop Pool) */}
          {activeTab === 'avatar' && activeChar && (
            <div className="space-y-4">
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[13.5px] font-bold text-[var(--text-ink)]">单图动态化身与五官</span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => photoInputRef.current?.click()}
                      className="press inline-flex items-center gap-1 h-8 px-3 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
                    >
                      <ImageIcon className="size-3.5" strokeWidth={2} />
                      上传照片
                    </button>
                    <button
                      type="button"
                      onClick={() => vrmInputRef.current?.click()}
                      className="press inline-flex items-center gap-1 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] cursor-pointer"
                    >
                      <Box className="size-3.5" strokeWidth={2} />
                      导入 VRM
                    </button>
                  </div>
                </div>

                {/* Quick live state preview buttons */}
                <div className="flex flex-wrap items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onPreviewAvatarState?.('blink')}
                    className="press h-7 px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    测试眨眼
                  </button>
                  <button
                    type="button"
                    onClick={() => onPreviewAvatarState?.('thinking')}
                    className="press h-7 px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    测试思考态
                  </button>
                  <button
                    type="button"
                    onClick={() => onPreviewAvatarState?.('pat')}
                    className="press h-7 px-2.5 rounded-full bg-[var(--bg-surface)] border border-[var(--border-hairline)] text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
                  >
                    测试摸摸头
                  </button>
                </div>

                <FaceRigCalibrationBox
                  photoUrl={calibPhotoUrl}
                  rig={calibRig}
                  calibOpen={calibOpen}
                  setCalibOpen={setCalibOpen}
                  previewingRig={previewingRig}
                  draggingKey={draggingKey}
                  setDraggingKey={setDraggingKey}
                  calibBoxRef={calibBoxRef}
                  onUpdateFromPointer={updateLandmarkFromPointer}
                  onLandmarkKeyDown={handleLandmarkKeyDown}
                  onPreviewMotion={handlePreviewMotion}
                  onResetFaceRig={handleResetFaceRig}
                  onAutoDetect={() => handleAutoDetectRig(calibPhotoUrl)}
                />
              </div>

              {/* P1 Video Loop Pool (4 state slots: idle / thinking / speaking / happy) */}
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[13.5px] font-bold text-[var(--text-ink)]">
                    <Film className="size-4 text-[var(--accent-main)]" strokeWidth={2} />
                    多态动态视频循环（Muse Video / 本地挂载）
                  </div>
                  <span className="rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent-main)]">
                    双缓冲无缝淡入
                  </span>
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                  可直接上传 MP4 / WebM，或通过本机 <code className="rounded-[6px] bg-[var(--bg-subtle)] px-1 py-0.5 text-[11px]">server/</code> 代理调用 Muse Video 从角色头像一键生成并永久离线保存（Key 仅存本机，绝不暴露给浏览器）。
                </p>

                {/* Local proxy AI video generation bar */}
                <div className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-2.5 space-y-2">
                  <div className="flex flex-wrap items-center gap-1.5">
                    {!videoBatchRunning ? (
                      <>
                        <button
                          type="button"
                          data-video-ai-generate="all"
                          onClick={() => {
                            haptic('tap');
                            handleGenerateVideoSlots(['idle', 'thinking', 'speaking', 'happy']);
                          }}
                          className="press inline-flex h-8 items-center gap-1.5 rounded-full bg-[var(--accent-main)] px-3 text-[11.5px] font-semibold text-[var(--accent-ink)] hover:bg-[var(--accent-hover)] cursor-pointer"
                        >
                          <Sparkles className="size-3.5" strokeWidth={2} />
                          AI 生成全部 4 态
                        </button>
                        <button
                          type="button"
                          data-video-ai-generate="idle"
                          onClick={() => {
                            haptic('tap');
                            handleGenerateVideoSlots(['idle']);
                          }}
                          className="press inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 text-[11.5px] font-medium text-[var(--accent-main)] hover:opacity-90 cursor-pointer"
                        >
                          先试 1 段待机
                        </button>
                        <button
                          type="button"
                          onClick={handleCheckVideoBackend}
                          className="press inline-flex h-8 items-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                        >
                          检测本机代理
                        </button>
                      </>
                    ) : (
                      <button
                        type="button"
                        onClick={handleCancelVideoGen}
                        className="press inline-flex h-8 items-center gap-1 rounded-full bg-[var(--danger-main)] px-3 text-[11.5px] font-semibold text-[var(--danger-ink)] cursor-pointer"
                      >
                        停止等待
                      </button>
                    )}
                  </div>
                  {videoBackendInfo && (
                    <div className="text-[11px] text-[var(--text-muted)]">
                      {videoBackendInfo.reachable && videoBackendInfo.videoEnabled
                        ? `本机代理就绪：${videoBackendInfo.videoProvider}（${videoBackendInfo.videoModel}） · ${videoBackendInfo.baseUrl}`
                        : videoBackendInfo.reachable
                          ? `本机后端已连通（${videoBackendInfo.baseUrl}），请在 server/.env 配置 XIAOTAO_VIDEO_PROVIDER 与 XIAOTAO_VIDEO_API_KEY 后重启。`
                          : `未检测到本机后端（${videoBackendInfo.baseUrl}），请在本机启动 uvicorn server.app:app --port 8000。`}
                    </div>
                  )}
                </div>

                <div className="space-y-2">
                  {VIDEO_SLOT_META.map((slot) => {
                    const bound = Boolean(videoLoopSlots?.[slot.id]);
                    const genInfo = videoGenState?.[slot.id];
                    return (
                      <div
                        key={slot.id}
                        data-video-loop-slot={slot.id}
                        className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2"
                      >
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-ink)]">
                            <span>{slot.label}</span>
                            {genInfo ? (
                              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-main)]">
                                {genInfo.label || '生成中…'}
                              </span>
                            ) : bound ? (
                              <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--accent-main)]">
                                已绑定
                              </span>
                            ) : null}
                          </div>
                          <div className="text-[11px] text-[var(--text-muted)]">{slot.hint}</div>
                        </div>
                        <div className="flex items-center gap-1.5 shrink-0">
                          <button
                            type="button"
                            disabled={videoBatchRunning}
                            aria-label={`AI 生成 ${slot.id} 视频循环`}
                            onClick={() => {
                              haptic('tap');
                              handleGenerateVideoSlots([slot.id]);
                            }}
                            className="press inline-flex h-8 items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2.5 text-[11px] font-semibold text-[var(--accent-main)] hover:opacity-90 disabled:opacity-45 cursor-pointer"
                          >
                            <Sparkles className="size-3" strokeWidth={2} />
                            AI
                          </button>
                          <label className="press inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2.5 text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer">
                            <Upload className="size-3" strokeWidth={2} />
                            {bound ? '替换' : '上传'}
                            <input
                              type="file"
                              accept="video/webm,video/mp4,video/*"
                              className="hidden"
                              onChange={(e) => handleVideoSlotPick(slot.id, e)}
                            />
                          </label>
                          {bound && (
                            <button
                              type="button"
                              aria-label={`清除 ${slot.id} 视频循环`}
                              onClick={() => onClearVideoLoop?.(activeChar.id, slot.id)}
                              className="press h-8 px-2.5 rounded-full text-[11.5px] font-medium text-[var(--danger-main)] hover:bg-[var(--danger-soft)] cursor-pointer"
                            >
                              清除
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Tab 4: 人设与声音 */}
          {activeTab === 'persona' && activeChar && (
            <div className="space-y-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[13.5px] font-bold text-[var(--text-ink)]">性格人设与朗读声线</span>
                <button
                  type="button"
                  onClick={() => startEdit(activeChar)}
                  className="press h-8 px-3.5 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12px] font-semibold cursor-pointer"
                >
                  进入完整编辑
                </button>
              </div>
              <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)] line-clamp-4">
                {activeChar.systemPrompt || '暂无系统人设描述'}
              </p>
              <div className="flex items-center justify-between pt-2 border-t border-[var(--border-hairline)]">
                <span className="text-[12px] text-[var(--text-muted)]">
                  语速 {Number(activeChar.voiceProfile?.rate || 1).toFixed(2)}× · 音调 {Number(activeChar.voiceProfile?.pitch || 1).toFixed(2)}
                </span>
                <button
                  type="button"
                  onClick={() => onPreviewVoice?.(activeChar.voiceProfile, activeChar.name)}
                  className="press inline-flex items-center gap-1 h-8 px-3 rounded-full bg-[var(--accent-soft)] text-[12px] font-semibold text-[var(--accent-main)] cursor-pointer"
                >
                  <Volume2 className="size-3.5" strokeWidth={2} />
                  试听声音
                </button>
              </div>
            </div>
          )}

          {/* Tab 5: 记忆与卡片 */}
          {activeTab === 'memory' && activeChar && (
            <div className="space-y-3 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-4">
              <div className="text-[13.5px] font-bold text-[var(--text-ink)]">SillyTavern Card v2 与长期记忆</div>
              <p className="text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                支持标准角色卡无损导入导出，或直接打开记忆与梦境面板审阅常驻画像。
              </p>
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => handleExport(activeChar)}
                  className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] cursor-pointer"
                >
                  <Download className="size-3.5" strokeWidth={2} />
                  导出角色卡 JSON
                </button>
                <button
                  type="button"
                  onClick={() => cardInputRef.current?.click()}
                  className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] cursor-pointer"
                >
                  <Upload className="size-3.5" strokeWidth={2} />
                  导入角色卡
                </button>
                {onOpenMemoryDrawer && (
                  <button
                    type="button"
                    onClick={() => {
                      onOpenChange(false);
                      onOpenMemoryDrawer();
                    }}
                    className="press inline-flex items-center gap-1.5 h-9 px-3.5 rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-semibold cursor-pointer"
                  >
                    打开记忆与梦境
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      ) : (
        /* Full Create / Edit Character Form (preserves T1_05, T1_06, T2_09, T3_03, T3_04) */
        <form id="char-studio-form" onSubmit={handleSave} className="space-y-4">
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-3">
            <div className="flex items-center gap-3.5">
              <div className="h-16 w-16 shrink-0 overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)]">
                {pendingPhotoDataUrl ? (
                  <img src={pendingPhotoDataUrl} alt="角色预览" className="h-full w-full object-cover object-top" />
                ) : (
                  <div className="flex h-full w-full items-center justify-center text-[var(--text-muted)]">
                    <ImageIcon className="h-6 w-6" strokeWidth={1.6} />
                  </div>
                )}
              </div>
              <div className="flex-1 min-w-0 space-y-1.5">
                <div className="text-[13px] font-semibold text-[var(--text-ink)]">角色照片 / 3D 模型</div>
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="press inline-flex items-center gap-1 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Upload className="h-3.5 w-3.5" strokeWidth={1.8} />
                    上传单图化身
                  </button>
                  <button
                    type="button"
                    onClick={() => vrmInputRef.current?.click()}
                    className="press inline-flex items-center gap-1 h-8 px-3 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Box className="h-3.5 w-3.5" strokeWidth={1.8} />
                    {pendingVrmFile ? pendingVrmFile.name : '导入 .vrm'}
                  </button>
                </div>
              </div>
            </div>

            {pendingPhotoDataUrl && (
              <FaceRigCalibrationBox
                photoUrl={pendingPhotoDataUrl}
                rig={calibRig}
                calibOpen={calibOpen}
                setCalibOpen={setCalibOpen}
                previewingRig={previewingRig}
                draggingKey={draggingKey}
                setDraggingKey={setDraggingKey}
                calibBoxRef={calibBoxRef}
                onUpdateFromPointer={updateLandmarkFromPointer}
                onLandmarkKeyDown={handleLandmarkKeyDown}
                onPreviewMotion={handlePreviewMotion}
                onResetFaceRig={handleResetFaceRig}
                onAutoDetect={() => handleAutoDetectRig(pendingPhotoDataUrl)}
              />
            )}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1">
              <span className="text-[12.5px] font-medium text-[var(--text-ink)]">角色名称 *</span>
              <input
                type="text"
                value={editing.name}
                onChange={(e) => setEditing((prev) => ({ ...prev, name: e.target.value }))}
                placeholder="例如：阿野、林晚"
                className="w-full h-10 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[13.5px] text-[var(--text-ink)] focus:border-[var(--accent-main)] focus:outline-none"
              />
            </label>
            <label className="block space-y-1">
              <span className="text-[12.5px] font-medium text-[var(--text-ink)]">一句话定位</span>
              <input
                type="text"
                value={editing.subtitle || ''}
                onChange={(e) => setEditing((prev) => ({ ...prev, subtitle: e.target.value }))}
                placeholder="例如：深夜电台主理人"
                className="w-full h-10 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 text-[13.5px] text-[var(--text-ink)] focus:border-[var(--accent-main)] focus:outline-none"
              />
            </label>
          </div>

          <label className="block space-y-1">
            <span className="text-[12.5px] font-medium text-[var(--text-ink)]">开场白</span>
            <textarea
              rows={2}
              value={editing.greeting || ''}
              onChange={(e) => setEditing((prev) => ({ ...prev, greeting: e.target.value }))}
              placeholder="Ta 见到你说的第一句话…"
              className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-[13.5px] text-[var(--text-ink)] focus:border-[var(--accent-main)] focus:outline-none"
            />
          </label>

          <label className="block space-y-1">
            <span className="text-[12.5px] font-medium text-[var(--text-ink)]">核心人设与语气（System Prompt）</span>
            <textarea
              rows={4}
              value={editing.systemPrompt || ''}
              onChange={(e) => setEditing((prev) => ({ ...prev, systemPrompt: e.target.value }))}
              placeholder="描述 Ta 的性格、说话习惯、边界感与和你相处的氛围…"
              className="w-full rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] leading-relaxed text-[var(--text-ink)] focus:border-[var(--accent-main)] focus:outline-none"
            />
          </label>

          {/* Voice profile */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-3.5 space-y-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[12.5px] font-semibold text-[var(--text-ink)]">声线配置</span>
              <button
                type="button"
                onClick={() => onPreviewVoice?.(editing.voiceProfile, editing.name)}
                className="press inline-flex items-center gap-1 h-7 px-2.5 rounded-full bg-[var(--accent-soft)] text-[11.5px] font-semibold text-[var(--accent-main)] cursor-pointer"
              >
                <Volume2 className="h-3 w-3" strokeWidth={2} />
                试听
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {VOICE_STYLE_OPTIONS.map((opt) => {
                const selected = (editing.voiceProfile?.style || 'warm') === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() =>
                      setEditing((prev) => ({
                        ...prev,
                        voiceProfile: normalizeVoiceProfile({ ...(prev.voiceProfile || {}), style: opt.id })
                      }))
                    }
                    className={cn(
                      'press h-7 px-2.5 rounded-full text-[11.5px] font-medium cursor-pointer',
                      selected
                        ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]'
                        : 'border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)]'
                    )}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>
            {availableVoices.length > 0 && (
              <select
                aria-label="浏览器语音音色"
                value={editing.voiceProfile?.browserVoiceURI || ''}
                onChange={(e) =>
                  setEditing((prev) => ({
                    ...prev,
                    voiceProfile: normalizeVoiceProfile({
                      ...(prev.voiceProfile || {}),
                      browserVoiceURI: e.target.value
                    })
                  }))
                }
                className="w-full h-9 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[12.5px] text-[var(--text-ink)]"
              >
                <option value="">自动匹配中文音色</option>
                {availableVoices.map((v) => (
                  <option key={v.voiceURI} value={v.voiceURI}>
                    {v.name} ({v.lang})
                  </option>
                ))}
              </select>
            )}
          </div>
        </form>
      )}
    </ResponsiveDrawer>
  );
}
