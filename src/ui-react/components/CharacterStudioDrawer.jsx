import React, { useEffect, useRef, useState } from 'react';
import {
  Check,
  Crosshair,
  Download,
  Image as ImageIcon,
  Play,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Box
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
import { cn } from '../lib/cn.js';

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

export function CharacterStudioDrawer({
  open,
  onOpenChange,
  characters,
  activeCharacterId,
  characterPhotoMap,
  onSelectCharacter,
  onSaveCharacter,
  onDeleteCharacter,
  onImportCardJson,
  onUploadCharacterPhoto,
  onUploadCharacterVrm,
  onPreviewFaceRig,
  availableVoices = [],
  onPreviewVoice
}) {
  const [editing, setEditing] = useState(null);
  const [pendingPhotoDataUrl, setPendingPhotoDataUrl] = useState('');
  const [pendingVrmFile, setPendingVrmFile] = useState(null);
  const [saving, setSaving] = useState(false);
  const [calibOpen, setCalibOpen] = useState(false);
  const [draggingKey, setDraggingKey] = useState(null);
  const [previewingRig, setPreviewingRig] = useState(false);

  const photoInputRef = useRef(null);
  const vrmInputRef = useRef(null);
  const cardInputRef = useRef(null);
  const calibBoxRef = useRef(null);
  const previewTimerRef = useRef(null);

  useEffect(() => {
    return () => {
      if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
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

  const updateLandmarkPoint = (key, nextX, nextY) => {
    setEditing((prev) => {
      if (!prev) return prev;
      const curRig = normalizeFaceRig(prev.faceRig);
      const clampedX = Math.round(Math.min(0.9, Math.max(0.1, nextX)) * 10000) / 10000;
      const clampedY = Math.round(Math.min(0.9, Math.max(0.1, nextY)) * 10000) / 10000;
      const nextRig = normalizeFaceRig({
        calibrated: true,
        leftEye: key === 'leftEye' ? { x: clampedX, y: clampedY } : curRig.leftEye,
        rightEye: key === 'rightEye' ? { x: clampedX, y: clampedY } : curRig.rightEye,
        mouth: key === 'mouth' ? { x: clampedX, y: clampedY } : curRig.mouth
      });
      if (prev.id === activeCharacterId) {
        onPreviewFaceRig?.(nextRig);
      }
      return { ...prev, faceRig: nextRig };
    });
  };

  const updateLandmarkFromPointer = (key, clientX, clientY) => {
    const box = calibBoxRef.current;
    if (!box) return;
    const rect = box.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) return;
    const nx = (clientX - rect.left) / rect.width;
    const ny = (clientY - rect.top) / rect.height;
    updateLandmarkPoint(key, nx, ny);
  };

  const nudgeLandmarkPoint = (key, dx, dy) => {
    setEditing((prev) => {
      if (!prev) return prev;
      const curRig = normalizeFaceRig(prev.faceRig);
      const pt = curRig[key];
      if (!pt) return prev;
      const clampedX = Math.round(Math.min(0.9, Math.max(0.1, pt.x + dx)) * 10000) / 10000;
      const clampedY = Math.round(Math.min(0.9, Math.max(0.1, pt.y + dy)) * 10000) / 10000;
      const nextRig = normalizeFaceRig({
        calibrated: true,
        leftEye: key === 'leftEye' ? { x: clampedX, y: clampedY } : curRig.leftEye,
        rightEye: key === 'rightEye' ? { x: clampedX, y: clampedY } : curRig.rightEye,
        mouth: key === 'mouth' ? { x: clampedX, y: clampedY } : curRig.mouth
      });
      if (prev.id === activeCharacterId) {
        onPreviewFaceRig?.(nextRig);
      }
      return { ...prev, faceRig: nextRig };
    });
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
    nudgeLandmarkPoint(key, dx, dy);
  };

  const handleResetFaceRig = () => {
    const resetRig = normalizeFaceRig(DEFAULT_FACE_RIG);
    setEditing((prev) => (prev ? { ...prev, faceRig: resetRig } : prev));
    if (editing?.id === activeCharacterId) {
      onPreviewFaceRig?.(resetRig);
    }
    toast.success('已恢复默认居中五官锚点');
  };

  const handlePreviewMotion = () => {
    const curRig = normalizeFaceRig(editing?.faceRig);
    setPreviewingRig(true);
    if (previewTimerRef.current) clearTimeout(previewTimerRef.current);
    onPreviewFaceRig?.(curRig, { simulateMotion: true });
    previewTimerRef.current = setTimeout(() => {
      setPreviewingRig(false);
    }, 2500);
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
      setPendingPhotoDataUrl(compressed.dataUrl);
      setEditing((prev) => (prev ? { ...prev, avatarMode: 'photo_live' } : prev));
      toast.success('单图已压缩载入，可展开校准五官锚点或直接保存启用');
    } catch (err) {
      toast.error(err?.message || '图片读取失败');
    }
  };

  const handleVrmPick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.vrm')) {
      toast.error('请选择 .vrm 格式的 3D 模型文件');
      return;
    }
    setPendingVrmFile(file);
    setEditing((prev) => (prev ? { ...prev, avatarMode: 'vrm' } : prev));
    toast.success(`已选择 3D 模型：${file.name}`);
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
      title={editing ? (editing.name ? `编辑角色 · ${editing.name}` : '新建自定义角色') : '角色工坊'}
      subtitle={
        editing
          ? '上传 1 张照片即可秒变动态呼吸化身，或自由定制性格、开场白与实时作息。'
          : '切换伴侣、自由捏造任意角色，或导入 SillyTavern Card v2 角色卡。每个角色拥有完全隔离的记忆与时间线。'
      }
      widthClass="lg:w-[540px]"
      footer={
        editing ? (
          <div className="flex items-center justify-end gap-2.5">
            <button
              type="button"
              onClick={cancelEdit}
              className="tx-surface h-10 px-4 rounded-[10px] border border-[var(--border-hairline)] text-[13.5px] font-medium text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              返回列表
            </button>
            <button
              type="submit"
              form="char-studio-form"
              disabled={saving}
              className="tx-surface h-10 px-5 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13.5px] font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              {saving ? '保存中...' : '保存并启用'}
            </button>
          </div>
        ) : (
          <div className="flex items-center justify-between gap-2.5">
            <button
              type="button"
              onClick={() => cardInputRef.current?.click()}
              className="tx-surface inline-flex items-center gap-1.5 h-10 px-3.5 rounded-[10px] border border-[var(--border-hairline)] text-[13px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              <Upload className="h-4 w-4 text-[var(--text-muted)]" strokeWidth={1.7} />
              导入角色卡 JSON
            </button>
            <button
              type="button"
              onClick={startCreate}
              className="tx-surface inline-flex items-center gap-1.5 h-10 px-4 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[13.5px] font-medium hover:opacity-90 cursor-pointer"
            >
              <Plus className="h-4 w-4" strokeWidth={1.8} />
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
                <div className="flex items-start gap-3.5">
                  <button
                    type="button"
                    onClick={() => onSelectCharacter(char.id)}
                    className="relative h-14 w-14 shrink-0 overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] cursor-pointer"
                    aria-label={`切换到 ${char.name}`}
                  >
                    {thumb ? (
                      <img
                        src={thumb}
                        alt={char.name}
                        className="h-full w-full object-cover"
                      />
                    ) : (
                      <div className="flex h-full w-full items-center justify-center text-[18px] font-semibold text-[var(--text-muted)]">
                        {char.name.slice(0, 1)}
                      </div>
                    )}
                    {isActive && (
                      <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-main)] text-[var(--accent-ink)]">
                        <Check className="h-2.5 w-2.5" strokeWidth={2.5} />
                      </span>
                    )}
                  </button>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => onSelectCharacter(char.id)}
                        className="truncate text-[15px] font-semibold text-[var(--text-ink)] hover:underline cursor-pointer"
                      >
                        {char.name}
                      </button>
                      {char.isPreset && (
                        <span className="rounded-[6px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                          内置示范
                        </span>
                      )}
                      {isActive && (
                        <span className="rounded-[6px] bg-[var(--accent-main)] px-1.5 py-0.5 text-[11px] font-medium text-[var(--accent-ink)]">
                          当前对话
                        </span>
                      )}
                    </div>

                    {char.subtitle && (
                      <p className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]">
                        {char.subtitle}
                      </p>
                    )}

                    <p className="mt-1.5 line-clamp-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                      {activity.periodLabel} · {activity.activity}
                    </p>

                    <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                      {!isActive && (
                        <button
                          type="button"
                          onClick={() => onSelectCharacter(char.id)}
                          className="tx-surface h-7 px-2.5 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12px] font-medium hover:opacity-90 cursor-pointer"
                        >
                          切换到 TA
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEdit(char)}
                        className="tx-surface h-7 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        编辑 / 换图
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport(char)}
                        className="tx-surface inline-flex items-center gap-1 h-7 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
                      >
                        <Download className="h-3 w-3" strokeWidth={1.7} />
                        导出卡
                      </button>
                      {characters.length > 1 && (
                        <button
                          type="button"
                          onClick={() => {
                            onDeleteCharacter(char.id);
                          }}
                          className="tx-surface inline-flex items-center gap-1 h-7 px-2 rounded-[10px] text-[12px] text-[var(--danger-main)] hover:bg-[var(--danger-soft)] cursor-pointer ml-auto"
                          aria-label={`删除 ${char.name}`}
                        >
                          <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
                        </button>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <form id="char-studio-form" onSubmit={handleSave} className="space-y-4">
          {/* Muse-style Single Photo Upload & Visual FaceRig Calibration Card */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5 space-y-3">
            <div className="flex items-center gap-3.5">
              <div className="h-20 w-20 shrink-0 overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] flex items-center justify-center">
                {pendingPhotoDataUrl ? (
                  <img
                    src={pendingPhotoDataUrl}
                    alt="角色照片预览"
                    className="h-full w-full object-cover"
                  />
                ) : (
                  <Sparkles className="h-6 w-6 text-[var(--text-muted)]" strokeWidth={1.6} />
                )}
              </div>
              <div className="min-w-0 flex-1 space-y-2">
                <div className="text-[13.5px] font-semibold text-[var(--text-ink)]">
                  单图秒变动态化身（Photo-to-Live）
                </div>
                <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                  上传任意 1 张二次元立绘、3D 渲染或人像照片，即刻赋予呼吸、眨眼、目光跟随与说话口型；支持五官锚点精准校准。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
                  >
                    <ImageIcon className="h-3.5 w-3.5" strokeWidth={1.8} />
                    {pendingPhotoDataUrl ? '更换照片' : '上传一张照片'}
                  </button>
                  <button
                    type="button"
                    onClick={() => vrmInputRef.current?.click()}
                    className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                  >
                    <Box className="h-3.5 w-3.5" strokeWidth={1.7} />
                    {pendingVrmFile ? pendingVrmFile.name : '绑定 .vrm 模型'}
                  </button>
                </div>
              </div>
            </div>

            {pendingPhotoDataUrl && (() => {
              const rig = normalizeFaceRig(editing.faceRig);
              const iod = Math.hypot(rig.rightEye.x - rig.leftEye.x, rig.rightEye.y - rig.leftEye.y);
              const faceCx = ((rig.leftEye.x + rig.rightEye.x) * 0.5) * 100;
              const faceCy = ((rig.leftEye.y + rig.rightEye.y) * 0.5 + iod * 0.25) * 100;
              const ovalRx = Math.max(8, iod * 1.15 * 100);
              const ovalRy = Math.max(10, iod * 1.45 * 100);

              return (
                <div className="pt-2 border-t border-[var(--border-hairline)] space-y-2.5">
                  <div className="flex items-center justify-between gap-2">
                    <button
                      type="button"
                      aria-expanded={calibOpen}
                      onClick={() => setCalibOpen((v) => !v)}
                      className="tx-surface inline-flex items-center gap-1.5 h-8 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <Crosshair className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.8} />
                      校准五官锚点
                    </button>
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
                            src={pendingPhotoDataUrl}
                            alt="锚点校准预览"
                            draggable={false}
                            className="block w-auto h-auto max-w-full max-h-[300px] pointer-events-none select-none"
                          />

                          {/* Derived face oval, neck pivot, and live blink/talk preview guides */}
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
                            <line
                              x1={rig.neck.x * 100 - 3}
                              y1={rig.neck.y * 100}
                              x2={rig.neck.x * 100 + 3}
                              y2={rig.neck.y * 100}
                              stroke="var(--accent-main)"
                              strokeWidth="0.7"
                              opacity="0.75"
                            />
                            <line
                              x1={rig.neck.x * 100}
                              y1={rig.neck.y * 100 - 3}
                              x2={rig.neck.x * 100}
                              y2={rig.neck.y * 100 + 3}
                              stroke="var(--accent-main)"
                              strokeWidth="0.7"
                              opacity="0.75"
                            />
                            {previewingRig && (
                              <>
                                <line
                                  x1={rig.leftEye.x * 100 - 3.2}
                                  y1={rig.leftEye.y * 100}
                                  x2={rig.leftEye.x * 100 + 3.2}
                                  y2={rig.leftEye.y * 100}
                                  stroke="var(--accent-main)"
                                  strokeWidth="1.2"
                                  strokeLinecap="round"
                                />
                                <line
                                  x1={rig.rightEye.x * 100 - 3.2}
                                  y1={rig.rightEye.y * 100}
                                  x2={rig.rightEye.x * 100 + 3.2}
                                  y2={rig.rightEye.y * 100}
                                  stroke="var(--accent-main)"
                                  strokeWidth="1.2"
                                  strokeLinecap="round"
                                />
                                <ellipse
                                  cx={rig.mouth.x * 100}
                                  cy={rig.mouth.y * 100}
                                  rx="3.4"
                                  ry="2.2"
                                  fill="var(--accent-soft)"
                                  stroke="var(--accent-main)"
                                  strokeWidth="0.9"
                                />
                              </>
                            )}
                          </svg>

                          {/* Draggable & keyboard-nudgeable landmark handles */}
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
                                  updateLandmarkFromPointer(item.key, e.clientX, e.clientY);
                                }}
                                onPointerMove={(e) => {
                                  e.stopPropagation();
                                  if (draggingKey !== item.key) return;
                                  updateLandmarkFromPointer(item.key, e.clientX, e.clientY);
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
                                onKeyDown={(e) => handleLandmarkKeyDown(item.key, e)}
                                className={cn(
                                  'tx-transform absolute -translate-x-1/2 -translate-y-1/2 flex items-center gap-1 whitespace-nowrap rounded-[6px] border px-1.5 py-0.5 text-[10.5px] font-semibold shadow-[var(--shadow-card)] cursor-grab active:cursor-grabbing',
                                  active
                                    ? 'z-20 scale-110 border-[var(--bg-surface)] bg-[var(--accent-main)] text-[var(--accent-ink)]'
                                    : 'z-10 border-[var(--accent-main)] bg-[var(--bg-surface)]/92 text-[var(--text-ink)] hover:bg-[var(--accent-main)] hover:text-[var(--accent-ink)]'
                                )}
                              >
                                <span className="h-1.5 w-1.5 rounded-full bg-current shrink-0" />
                                <span>{item.label}</span>
                              </button>
                            );
                          })}
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={handlePreviewMotion}
                          className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                        >
                          <Play className="h-3 w-3 text-[var(--accent-main)]" strokeWidth={2} />
                          {previewingRig ? '预览中...' : '预览眨眼与说话'}
                        </button>
                        <button
                          type="button"
                          onClick={handleResetFaceRig}
                          className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                        >
                          <RotateCcw className="h-3 w-3" strokeWidth={1.8} />
                          恢复默认
                        </button>
                      </div>

                      <div
                        data-facerig-readout="true"
                        className="tabular-nums text-[11.5px] text-[var(--text-muted)]"
                      >
                        左眼 ({rig.leftEye.x.toFixed(3)}, {rig.leftEye.y.toFixed(3)}) · 右眼 ({rig.rightEye.x.toFixed(3)}, {rig.rightEye.y.toFixed(3)}) · 嘴部 ({rig.mouth.x.toFixed(3)}, {rig.mouth.y.toFixed(3)})
                      </div>
                    </div>
                  )}
                </div>
              );
            })()}
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--text-ink)]">角色名字 *</span>
              <input
                type="text"
                required
                value={editing.name}
                onChange={(e) => setEditing({ ...editing, name: e.target.value })}
                placeholder="例如：阿野、林晚、小涛"
                className="w-full h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
              />
            </label>
            <label className="block space-y-1.5">
              <span className="text-[12.5px] font-medium text-[var(--text-ink)]">怎么称呼你</span>
              <input
                type="text"
                value={editing.userAddress || ''}
                onChange={(e) => setEditing({ ...editing, userAddress: e.target.value })}
                placeholder="例如：你、宝贝、搭档"
                className="w-full h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
              />
            </label>
          </div>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--text-ink)]">一句话标签 / 副标题</span>
            <input
              type="text"
              value={editing.subtitle || ''}
              onChange={(e) => setEditing({ ...editing, subtitle: e.target.value })}
              placeholder="例如：深夜电台主理人 · 毒舌但护短"
              className="w-full h-10 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--text-ink)]">角色人设与说话风格（System Prompt）</span>
            <textarea
              rows={5}
              value={editing.systemPrompt || ''}
              onChange={(e) => setEditing({ ...editing, systemPrompt: e.target.value })}
              placeholder="描述 TA 的性格、经历、口头禅、和你的关系以及边界（留空将根据简介自动合成）..."
              className="w-full p-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] leading-relaxed text-[var(--text-ink)] resize-y"
            />
          </label>

          <label className="block space-y-1.5">
            <span className="text-[12.5px] font-medium text-[var(--text-ink)]">初次见面开场白</span>
            <textarea
              rows={3}
              value={editing.openingMessage || ''}
              onChange={(e) => setEditing({ ...editing, openingMessage: e.target.value })}
              placeholder="打开新时间线时 TA 对你说的第一句话..."
              className="w-full p-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] leading-relaxed text-[var(--text-ink)] resize-y"
            />
          </label>

          {/* Per-character Voice Profile Controls */}
          {(() => {
            const vp = normalizeVoiceProfile(editing.voiceProfile);
            return (
              <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/50 p-3.5 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-ink)]">
                    <Volume2 className="h-3.5 w-3.5 text-[var(--accent-main)]" strokeWidth={1.8} />
                    TA 的专属声线与朗读节奏
                  </div>
                  {onPreviewVoice && (
                    <button
                      type="button"
                      onClick={() => onPreviewVoice(vp, editing.name || '小涛')}
                      className="tx-surface inline-flex items-center gap-1 h-7 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                    >
                      <Play className="h-3 w-3 text-[var(--accent-main)]" strokeWidth={2} />
                      试听
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-1.5">
                  {VOICE_STYLE_OPTIONS.map((opt) => {
                    const selected = vp.style === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() =>
                          setEditing({
                            ...editing,
                            voiceProfile: { ...vp, style: opt.id }
                          })
                        }
                        className={cn(
                          'tx-surface h-8 px-2.5 rounded-[10px] text-[12px] font-medium cursor-pointer',
                          selected
                            ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                            : 'border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-[var(--text-muted)]">语速</span>
                      <span className="tabular-nums font-medium text-[var(--text-ink)]">{vp.rate.toFixed(2)}×</span>
                    </div>
                    <input
                      type="range"
                      min="0.7"
                      max="1.4"
                      step="0.05"
                      value={vp.rate}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          voiceProfile: { ...vp, rate: Number(e.target.value) }
                        })
                      }
                      className="w-full accent-[var(--accent-main)] cursor-pointer"
                    />
                  </label>
                  <label className="block space-y-1">
                    <div className="flex items-center justify-between text-[12px]">
                      <span className="text-[var(--text-muted)]">音调</span>
                      <span className="tabular-nums font-medium text-[var(--text-ink)]">{vp.pitch.toFixed(2)}</span>
                    </div>
                    <input
                      type="range"
                      min="0.7"
                      max="1.4"
                      step="0.05"
                      value={vp.pitch}
                      onChange={(e) =>
                        setEditing({
                          ...editing,
                          voiceProfile: { ...vp, pitch: Number(e.target.value) }
                        })
                      }
                      className="w-full accent-[var(--accent-main)] cursor-pointer"
                    />
                  </label>
                </div>

                <label className="block space-y-1">
                  <span className="text-[12px] text-[var(--text-muted)]">浏览器偏好声线</span>
                  <select
                    value={vp.voiceName || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        voiceProfile: { ...vp, voiceName: e.target.value }
                      })
                    }
                    className="w-full h-9 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)]"
                  >
                    <option value="">自动优选自然中文声线</option>
                    {availableVoices.map((v) => (
                      <option key={`${v.name}-${v.lang}`} value={v.name}>
                        {v.name} ({v.lang})
                      </option>
                    ))}
                  </select>
                </label>
              </div>
            );
          })()}

          <div className="space-y-2 rounded-[16px] border border-[var(--border-hairline)] p-3.5 bg-[var(--bg-canvas)]/50">
            <div className="text-[12.5px] font-medium text-[var(--text-ink)]">
              TA 的生活作息（让舞台随真实时间呈现生活感）
            </div>
            <div className="grid grid-cols-1 gap-2">
              {[
                ['morning', '清晨 / 上午'],
                ['afternoon', '午后 / 下午'],
                ['evening', '傍晚 / 夜晚'],
                ['lateNight', '深夜']
              ].map(([key, label]) => (
                <div key={key} className="flex items-center gap-2">
                  <span className="w-20 shrink-0 text-[12px] text-[var(--text-muted)]">{label}</span>
                  <input
                    type="text"
                    value={editing.dailySchedule?.[key] || ''}
                    onChange={(e) =>
                      setEditing({
                        ...editing,
                        dailySchedule: {
                          ...(editing.dailySchedule || {}),
                          [key]: e.target.value
                        }
                      })
                    }
                    className="flex-1 h-8 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)]"
                  />
                </div>
              ))}
            </div>
          </div>
        </form>
      )}
    </ResponsiveDrawer>
  );
}
