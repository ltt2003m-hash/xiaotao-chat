import React, { useRef, useState } from 'react';
import {
  Check,
  Download,
  Image as ImageIcon,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Box
} from 'lucide-react';
import { toast } from 'sonner';
import {
  createBlankCharacterDraft,
  exportCharacterCard,
  resolveCharacterActivity
} from '../../core/characterStore.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { cn } from '../lib/cn.js';

function readFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(typeof reader.result === 'string' ? reader.result : '');
    reader.onerror = () => reject(reader.error || new Error('读取图片失败'));
    reader.readAsDataURL(file);
  });
}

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
  onUploadCharacterVrm
}) {
  const [editing, setEditing] = useState(null);
  const [pendingPhotoDataUrl, setPendingPhotoDataUrl] = useState('');
  const [pendingVrmFile, setPendingVrmFile] = useState(null);
  const [saving, setSaving] = useState(false);

  const photoInputRef = useRef(null);
  const vrmInputRef = useRef(null);
  const cardInputRef = useRef(null);

  const startCreate = () => {
    setEditing(createBlankCharacterDraft());
    setPendingPhotoDataUrl('');
    setPendingVrmFile(null);
  };

  const startEdit = (char) => {
    setEditing({
      ...char,
      dailySchedule: { ...(char.dailySchedule || {}) },
      tags: Array.isArray(char.tags) ? [...char.tags] : []
    });
    setPendingPhotoDataUrl(characterPhotoMap?.[char.id] || char.defaultAvatarUrl || '');
    setPendingVrmFile(null);
  };

  const cancelEdit = () => {
    setEditing(null);
    setPendingPhotoDataUrl('');
    setPendingVrmFile(null);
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
      const dataUrl = await readFileAsDataUrl(file);
      setPendingPhotoDataUrl(dataUrl);
      setEditing((prev) => (prev ? { ...prev, avatarMode: 'photo_live' } : prev));
      toast.success('单图已载入，保存后立即生成动态化身');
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
              className="tx-surface h-10 px-5 rounded-[10px] bg-[var(--accent-main)] text-white text-[13.5px] font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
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
                    className="relative h-14 w-14 shrink-0 overflow-hidden rounded-[14px] border border-[var(--border-hairline)] bg-[var(--bg-subtle)] cursor-pointer"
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
                      <span className="absolute right-1 bottom-1 flex h-4 w-4 items-center justify-center rounded-full bg-[var(--accent-main)] text-white">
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
                        <span className="rounded-[6px] bg-[var(--accent-main)] px-1.5 py-0.5 text-[11px] font-medium text-white">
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
                          className="tx-surface h-7 px-2.5 rounded-[8px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12px] font-medium hover:opacity-90 cursor-pointer"
                        >
                          切换到 TA
                        </button>
                      )}
                      <button
                        type="button"
                        onClick={() => startEdit(char)}
                        className="tx-surface h-7 px-2.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        编辑 / 换图
                      </button>
                      <button
                        type="button"
                        onClick={() => handleExport(char)}
                        className="tx-surface inline-flex items-center gap-1 h-7 px-2.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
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
                          className="tx-surface inline-flex items-center gap-1 h-7 px-2 rounded-[8px] text-[12px] text-[var(--danger-main)] hover:bg-[var(--danger-soft)] cursor-pointer ml-auto"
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
          {/* Muse-style Single Photo Upload Card */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5">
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
                  上传任意 1 张二次元立绘、3D 渲染或人像照片，即刻赋予呼吸、微抬头、目光跟随与说话律动；也可绑定本地 `.vrm` 模型。
                </p>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] bg-[var(--accent-main)] text-white text-[12.5px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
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

          <div className="space-y-2 rounded-[14px] border border-[var(--border-hairline)] p-3.5 bg-[var(--bg-canvas)]/50">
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
                    className="flex-1 h-8 px-2.5 rounded-[8px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)]"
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
