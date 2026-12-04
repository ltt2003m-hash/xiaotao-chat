import React, { useEffect, useRef, useState } from 'react';
import {
  Archive,
  BookOpen,
  MoonStar,
  QrCode,
  RotateCcw,
  Search,
  ShieldCheck,
  Sparkles,
  Trash2,
  Upload,
  Download
} from 'lucide-react';
import { toast } from 'sonner';
import {
  USER_MD_CHAR_LIMIT,
  MEMORY_MD_CHAR_LIMIT
} from '../../core/hermesMemory.js';
import {
  buildCharacterActionCardUrl,
  isWebNfcSupported,
  renderQrSvg,
  writeSceneToNfcTag
} from '../../ui/nfcCardTool.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { cn } from '../lib/cn.js';

const TABS = [
  { id: 'hermes', label: '常驻记忆', icon: BookOpen },
  { id: 'dream', label: '睡眠梦境', icon: MoonStar },
  { id: 'search', label: '历史检索', icon: Search },
  { id: 'archive', label: '加密档案', icon: Archive }
];

function formatTime(ts) {
  if (!ts) return '';
  try {
    const d = new Date(ts);
    return `${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
  } catch {
    return '';
  }
}

export function MemoryDreamDrawer({
  open,
  onOpenChange,
  initialTab = 'hermes',
  character,
  memoryDocs,
  tombstones = [],
  dreamLogs = [],
  dreamRunning = false,
  onSaveMemoryDocs,
  onAddTombstone,
  onRunDream,
  onUndoDream,
  onSearchSessions,
  onExportEncryptedArchive,
  onImportEncryptedArchive,
  onClearCharacterTimeline
}) {
  const [activeTab, setActiveTab] = useState(initialTab);
  const [userMdDraft, setUserMdDraft] = useState(memoryDocs?.userMd || '');
  const [memoryMdDraft, setMemoryMdDraft] = useState(memoryDocs?.memoryMd || '');
  const [tombstoneInput, setTombstoneInput] = useState('');
  const [savingDocs, setSavingDocs] = useState(false);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const [archivePass, setArchivePass] = useState('');
  const [archivePassConfirm, setArchivePassConfirm] = useState('');
  const [archiveBusy, setArchiveBusy] = useState(false);
  const [nfcAction, setNfcAction] = useState('checkin');
  const importArchiveRef = useRef(null);

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab);
    }
  }, [open, initialTab]);

  useEffect(() => {
    setUserMdDraft(memoryDocs?.userMd || '');
    setMemoryMdDraft(memoryDocs?.memoryMd || '');
  }, [memoryDocs?.userMd, memoryDocs?.memoryMd, character?.id]);

  const handleSaveDocs = async () => {
    setSavingDocs(true);
    try {
      await onSaveMemoryDocs({
        userMd: userMdDraft,
        memoryMd: memoryMdDraft
      });
      toast.success('Hermes 常驻记忆已保存');
    } catch (err) {
      toast.error(err?.message || '保存失败');
    } finally {
      setSavingDocs(false);
    }
  };

  const handleAddTombstoneSubmit = async (e) => {
    e.preventDefault();
    const cleaned = tombstoneInput.trim();
    if (!cleaned) return;
    try {
      await onAddTombstone(cleaned);
      setTombstoneInput('');
      toast.success('已写入永久遗忘墓碑，后续睡眠巩固不会再复活该条记忆');
    } catch (err) {
      toast.error(err?.message || '写入墓碑失败');
    }
  };

  const handleSearchSubmit = async (e) => {
    e?.preventDefault?.();
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      return;
    }
    setSearching(true);
    try {
      const hits = await onSearchSessions(q);
      setSearchResults(Array.isArray(hits) ? hits : []);
    } catch (err) {
      toast.error(err?.message || '检索失败');
    } finally {
      setSearching(false);
    }
  };

  const handleExportEncrypted = async () => {
    if (archivePass.length < 4) {
      toast.error('请设置至少 4 位加密口令');
      return;
    }
    if (archivePass !== archivePassConfirm) {
      toast.error('两次输入的口令不一致');
      return;
    }
    setArchiveBusy(true);
    try {
      await onExportEncryptedArchive(archivePass);
      setArchivePass('');
      setArchivePassConfirm('');
      toast.success('已加密导出 .xiaotao.json 档案（零 API Key）');
    } catch (err) {
      toast.error(err?.message || '导出失败');
    } finally {
      setArchiveBusy(false);
    }
  };

  const handleImportFileChange = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (!archivePass.trim()) {
      toast.error('请先在上方口令框填写该档案的解密口令，再选择文件导入');
      return;
    }
    setArchiveBusy(true);
    try {
      const text = await file.text();
      await onImportEncryptedArchive(text, archivePass);
      setArchivePass('');
      setArchivePassConfirm('');
      toast.success('加密档案已解密恢复');
    } catch (err) {
      toast.error(err?.message || '解密导入失败，请检查口令是否正确');
    } finally {
      setArchiveBusy(false);
    }
  };

  const nfcCard = buildCharacterActionCardUrl({
    charId: character?.id || 'char_xiaotao',
    action: nfcAction
  });
  const qrSvg = renderQrSvg(nfcCard.url, { size: 132, fg: '#181A1E', bg: '#FFFFFF' });

  const userPct = Math.min(100, Math.round((userMdDraft.length / USER_MD_CHAR_LIMIT) * 100));
  const memPct = Math.min(100, Math.round((memoryMdDraft.length / MEMORY_MD_CHAR_LIMIT) * 100));

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title={`${character?.name || '角色'} · 记忆与梦境`}
      subtitle="Hermes 分层常驻档案 × Anthropic Dreaming 睡眠巩固。所有记忆按角色完全隔离存储在本机。"
      widthClass="lg:w-[540px]"
    >
      {/* Clean segmented tab bar */}
      <div className="mb-4 grid grid-cols-4 gap-1 rounded-[16px] bg-[var(--bg-subtle)] p-1">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setActiveTab(tab.id)}
              className={cn(
                'tx-surface flex items-center justify-center gap-1 sm:gap-1.5 h-9 sm:h-8 px-1.5 sm:px-2.5 rounded-[10px] text-[12px] sm:text-[12.5px] font-medium cursor-pointer',
                active
                  ? 'bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-[var(--shadow-card)]'
                  : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
              )}
            >
              <Icon className="hidden sm:block h-3.5 w-3.5 shrink-0" strokeWidth={1.7} />
              <span className="truncate">{tab.label}</span>
            </button>
          );
        })}
      </div>

      {/* Tab 1: Hermes Persistent Markdown Profiles */}
      {activeTab === 'hermes' && (
        <div className="space-y-4">
          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--text-ink)]">USER.md · 关于你的稳定画像</span>
              <span className={cn('tabular-nums text-[12px]', userMdDraft.length > USER_MD_CHAR_LIMIT ? 'text-[var(--danger-main)]' : 'text-[var(--text-muted)]')}>
                {userMdDraft.length} / {USER_MD_CHAR_LIMIT}
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full w-full origin-left rounded-full bg-[var(--accent-main)] tx-transform"
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, userPct / 100))})` }}
              />
            </div>
            <textarea
              rows={5}
              value={userMdDraft}
              onChange={(e) => setUserMdDraft(e.target.value)}
              placeholder="例如：&#10;- 不吃香菜，晚饭偏爱热汤&#10;- 习惯晚上十一点后复盘工作&#10;- 喜欢直接坦诚的沟通方式"
              className="w-full p-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 text-[13px] leading-relaxed text-[var(--text-ink)] resize-y"
            />
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center justify-between text-[12.5px]">
              <span className="font-semibold text-[var(--text-ink)]">MEMORY.md · 共同记忆与近期牵挂</span>
              <span className={cn('tabular-nums text-[12px]', memoryMdDraft.length > MEMORY_MD_CHAR_LIMIT ? 'text-[var(--danger-main)]' : 'text-[var(--text-muted)]')}>
                {memoryMdDraft.length} / {MEMORY_MD_CHAR_LIMIT}
              </span>
            </div>
            <div className="h-1 w-full rounded-full bg-[var(--bg-subtle)] overflow-hidden">
              <div
                className="h-full w-full origin-left rounded-full bg-[var(--accent-main)] tx-transform"
                style={{ transform: `scaleX(${Math.max(0, Math.min(1, memPct / 100))})` }}
              />
            </div>
            <textarea
              rows={6}
              value={memoryMdDraft}
              onChange={(e) => setMemoryMdDraft(e.target.value)}
              placeholder="例如：&#10;- 下周五有重要方案汇报，最近比较辛苦&#10;- 上周雨夜聊过想去海边看日出"
              className="w-full p-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 text-[13px] leading-relaxed text-[var(--text-ink)] resize-y"
            />
          </div>

          <div className="flex justify-end">
            <button
              type="button"
              onClick={handleSaveDocs}
              disabled={savingDocs}
              className="tx-surface h-9 px-4 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13px] font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              {savingDocs ? '保存中...' : '保存常驻记忆'}
            </button>
          </div>

          {/* Permanent Tombstone block */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/55 p-3.5 space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[13px] font-semibold text-[var(--text-ink)]">
                永久遗忘墓碑（防睡眠复活）
              </span>
              <span className="tabular-nums text-[11.5px] text-[var(--text-muted)]">
                {tombstones.length} 条
              </span>
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
              加入墓碑的事实会立即从档案中抹除，并在后续 Dreaming 睡眠巩固时 100% 拦截，绝不再提。
            </p>
            <form onSubmit={handleAddTombstoneSubmit} className="flex gap-2">
              <input
                type="text"
                value={tombstoneInput}
                onChange={(e) => setTombstoneInput(e.target.value)}
                placeholder="输入希望彻底遗忘的事实关键词..."
                className="flex-1 h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] text-[var(--text-ink)]"
              />
              <button
                type="submit"
                className="tx-surface h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                永久抹除
              </button>
            </form>
            {tombstones.length > 0 && (
              <div className="flex flex-wrap gap-1.5 pt-1">
                {tombstones.slice(0, 12).map((t) => (
                  <span
                    key={t.id}
                    className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11.5px] text-[var(--text-muted)] line-through"
                  >
                    {t.rawText}
                  </span>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Tab 2: Anthropic Dreaming Sleep Consolidation */}
      {activeTab === 'dream' && (
        <div className="space-y-4">
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 text-[14px] font-semibold text-[var(--text-ink)]">
                  <MoonStar className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
                  睡眠期记忆巩固（Dreaming）
                </div>
                <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                  回放近期对话、清理过时寒暄与矛盾旧事实、压缩常驻画像，并生成一句自然温柔的睡醒短笺。所有变更均可一键撤销。
                </p>
              </div>
            </div>
            <button
              type="button"
              disabled={dreamRunning}
              onClick={onRunDream}
              className="tx-surface w-full inline-flex items-center justify-center gap-2 h-10 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[13.5px] font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
            >
              <Sparkles className="h-4 w-4" strokeWidth={1.7} />
              {dreamRunning ? '正在安静梳理记忆...' : `让「${character?.name || 'TA'}」睡一觉并整理记忆`}
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-[var(--text-muted)]">
                最近梦境日志
              </span>
              <span className="tabular-nums text-[11.5px] text-[var(--text-muted)]">
                共 {dreamLogs.length} 次
              </span>
            </div>

            {dreamLogs.length === 0 ? (
              <div className="rounded-[16px] border border-dashed border-[var(--border-strong)] p-6 text-center text-[13px] text-[var(--text-muted)]">
                还没有睡眠整理记录。聊过几轮后点上方按钮，TA 会在梦里记住你的偏好。
              </div>
            ) : (
              dreamLogs.map((log) => (
                <div
                  key={log.id}
                  className={cn(
                    'rounded-[16px] border p-3.5 space-y-2',
                    log.undone
                      ? 'border-[var(--border-hairline)] bg-[var(--bg-subtle)]/50 opacity-70'
                      : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]'
                  )}
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                      <span className="tabular-nums text-[12px] text-[var(--text-muted)]">
                        {formatTime(log.createdAt)}
                      </span>
                      <span
                        className={cn(
                          'rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium',
                          log.usedLlm
                            ? 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
                            : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                        )}
                      >
                        {log.usedLlm ? '在线模型巩固' : '离线启发式'}
                      </span>
                    </div>
                    {log.undone ? (
                      <span className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                        已撤销回滚
                      </span>
                    ) : (
                      <button
                        type="button"
                        onClick={() => onUndoDream(log.id)}
                        className="tx-surface inline-flex items-center gap-1 h-7 px-2.5 rounded-[10px] border border-[var(--border-hairline)] text-[12px] text-[var(--text-muted)] hover:text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                      >
                        <RotateCcw className="h-3 w-3" strokeWidth={1.7} />
                        一键撤销
                      </button>
                    )}
                  </div>

                  {log.dreamNote && (
                    <p className="text-[13px] leading-relaxed text-[var(--text-ink)]">
                      “{log.dreamNote}”
                    </p>
                  )}

                  <div className="flex flex-wrap gap-1.5 text-[11.5px]">
                    {log.added?.length > 0 && (
                      <span className="rounded-[6px] bg-[var(--accent-soft)] px-2 py-0.5 text-[var(--accent-main)] tabular-nums">
                        +{log.added.length} 新增
                      </span>
                    )}
                    {log.updated?.length > 0 && (
                      <span className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-ink)] tabular-nums">
                        ~{log.updated.length} 更新
                      </span>
                    )}
                    {log.pruned?.length > 0 && (
                      <span className="rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[var(--text-muted)] tabular-nums">
                        -{log.pruned.length} 精简
                      </span>
                    )}
                  </div>
                </div>
              ))
            )}
          </div>
        </div>
      )}

      {/* Tab 3: Hermes session_search */}
      {activeTab === 'search' && (
        <div className="space-y-3.5">
          <form onSubmit={handleSearchSubmit} className="flex gap-2">
            <input
              type="text"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="搜索和 TA 聊过的往事、约定或关键词..."
              className="flex-1 h-10 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13.5px] text-[var(--text-ink)]"
            />
            <button
              type="submit"
              disabled={searching}
              className="tx-surface h-10 px-4 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[13px] font-medium hover:opacity-90 cursor-pointer"
            >
              检索
            </button>
          </form>

          {searchResults.length === 0 ? (
            <div className="rounded-[16px] border border-dashed border-[var(--border-strong)] p-6 text-center text-[13px] text-[var(--text-muted)]">
              {searchQuery.trim() ? '未找到匹配的历史片段，换个词试试。' : '输入关键词，在本角色完整历史时间线中精准召回。'}
            </div>
          ) : (
            <div className="space-y-2.5">
              {searchResults.map((hit) => (
                <div
                  key={hit.id}
                  className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 p-3 space-y-1"
                >
                  <div className="flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                    <span>{hit.role === 'user' ? '你说' : `${character?.name || 'TA'}说`}</span>
                    <span className="tabular-nums">{formatTime(hit.ts)}</span>
                  </div>
                  <p className="text-[13px] leading-relaxed text-[var(--text-ink)]">
                    {hit.snippet || hit.content}
                  </p>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Tab 4: Encrypted Archive & NFC Card */}
      {activeTab === 'archive' && (
        <div className="space-y-4">
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
            <div className="flex items-center gap-2 text-[13.5px] font-semibold text-[var(--text-ink)]">
              <ShieldCheck className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
              本地端到端加密档案（PBKDF2 + AES-256-GCM）
            </div>
            <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
              所有对话与记忆仅存于你自己的设备。导出档案经过 210,000 轮密钥派生加密，且严格剥离所有 API Key。
            </p>
            <input
              type="password"
              value={archivePass}
              onChange={(e) => setArchivePass(e.target.value)}
              placeholder="输入加密 / 解密口令（至少 4 位）"
              className="w-full h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
            />
            <input
              type="password"
              value={archivePassConfirm}
              onChange={(e) => setArchivePassConfirm(e.target.value)}
              placeholder="再次输入口令（导出时确认）"
              className="w-full h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
            />
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={archiveBusy}
                onClick={handleExportEncrypted}
                className="tx-surface inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-medium hover:bg-[var(--accent-hover)] disabled:opacity-50 cursor-pointer"
              >
                <Download className="h-3.5 w-3.5" strokeWidth={1.7} />
                加密导出
              </button>
              <button
                type="button"
                disabled={archiveBusy}
                onClick={() => importArchiveRef.current?.click()}
                className="tx-surface inline-flex items-center gap-1.5 h-9 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={1.7} />
                解密恢复
              </button>
              <input
                ref={importArchiveRef}
                type="file"
                accept=".json,application/json"
                className="hidden"
                onChange={handleImportFileChange}
              />
            </div>
          </div>

          {/* Physical NFC / QR card */}
          <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 flex items-center gap-4">
            {qrSvg && (
              <div
                className="shrink-0 overflow-hidden rounded-[10px] border border-[var(--border-hairline)] bg-white p-1.5"
                dangerouslySetInnerHTML={{ __html: qrSvg }}
              />
            )}
            <div className="min-w-0 flex-1 space-y-2">
              <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text-ink)]">
                <QrCode className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
                实体桌面 NFC / 扫码直达
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  { id: 'checkin', label: '每日打卡' },
                  { id: 'focus', label: '专注番茄' },
                  { id: 'sleep', label: '深夜伴眠' }
                ].map((act) => (
                  <button
                    key={act.id}
                    type="button"
                    onClick={() => setNfcAction(act.id)}
                    className={cn(
                      'tx-surface h-8 px-2.5 rounded-[10px] text-[11.5px] font-medium cursor-pointer',
                      nfcAction === act.id
                        ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
                        : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                    )}
                  >
                    {act.label}
                  </button>
                ))}
              </div>
              <p className="text-[12px] leading-relaxed text-[var(--text-muted)]">
                手机一碰 NTAG213 贴纸或扫码即可直达（<span className="tabular-nums">{nfcCard.ndefBytes}/{nfcCard.maxBytes}</span> 字节）。
              </p>
              {isWebNfcSupported() && (
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      const res = await writeSceneToNfcTag(nfcCard.url);
                      if (res?.ok) toast.success('已写入 NFC 贴纸');
                      else toast.error(res?.message || 'NFC 写入失败');
                    } catch (err) {
                      toast.error(err?.message || 'NFC 写入失败');
                    }
                  }}
                  className="tx-surface h-8 px-3 rounded-[10px] border border-[var(--border-hairline)] text-[12px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  写入实体 NFC 贴纸
                </button>
              )}
            </div>
          </div>

          <div className="pt-1 flex justify-end">
            <button
              type="button"
              onClick={onClearCharacterTimeline}
              className="tx-surface inline-flex items-center gap-1.5 h-8 px-3 rounded-[10px] text-[12.5px] text-[var(--danger-main)] hover:bg-[var(--danger-soft)] cursor-pointer"
            >
              <Trash2 className="h-3.5 w-3.5" strokeWidth={1.7} />
              清空当前角色对话记录
            </button>
          </div>
        </div>
      )}
    </ResponsiveDrawer>
  );
}
