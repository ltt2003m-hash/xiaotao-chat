import React, { useMemo, useState } from 'react';
import { Drawer } from 'vaul';
import { Lock, Plus, Search, Settings2, SquarePen, X } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

/**
 * Muse-style push-slide left drawer (~77.4% width on mobile):
 * active character title, `+ 创建空间 / 新建伙伴`, flat searchable partner list,
 * and pinned bottom `[⚙] [搜索] [📝]` dock.
 */
export function SideSheet({
  open,
  onOpenChange,
  characters = [],
  activeCharacterId,
  characterPhotoMap = {},
  onSelectCharacter,
  onOpenCharacterStudio,
  onOpenSettings,
  onNewChat
}) {
  const [query, setQuery] = useState('');

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return characters;
    return characters.filter((c) => {
      const text = `${c.name || ''} ${c.subtitle || ''} ${(c.tags || []).join(' ')}`.toLowerCase();
      return text.includes(q);
    });
  }, [characters, query]);

  const activeChar = characters.find((c) => c.id === activeCharacterId) || characters[0];

  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} direction="left" shouldScaleBackground={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-black/22" />
        <Drawer.Content
          aria-describedby={undefined}
          className="fixed bottom-0 left-0 top-0 z-50 flex w-[77.4vw] max-w-[320px] flex-col rounded-r-[24px] bg-[var(--bg-canvas)] text-[var(--text-ink)] shadow-[var(--shadow-float)] outline-none"
        >
          {/* Header */}
          <div className="flex items-center justify-between px-5 pb-3 pt-[max(20px,env(safe-area-inset-top))]">
            <div className="min-w-0">
              <Drawer.Title className="truncate text-[20px] font-bold tracking-[-0.01em]">
                {activeChar?.name || '我的伙伴'}
              </Drawer.Title>
              <p className="text-[11.5px] text-[var(--text-muted)]">主聊天与专属空间</p>
            </div>
            <button
              type="button"
              aria-label="关闭面板"
              onClick={() => onOpenChange(false)}
              className="press inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              <X className="size-4" strokeWidth={2.2} />
            </button>
          </div>

          {/* + 创建空间 / 新建伙伴 action */}
          <div className="px-3 pb-2">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onOpenChange(false);
                onOpenCharacterStudio?.();
              }}
              className="press flex w-full items-center gap-2.5 rounded-[16px] border border-dashed border-[var(--accent-ring)] bg-[var(--bg-surface)] px-3.5 py-2.5 text-left text-[13.5px] font-semibold text-[var(--accent-main)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)]">
                <Plus className="size-4" strokeWidth={2.4} />
              </span>
              <span className="truncate">创建空间 · 新建伙伴</span>
            </button>
          </div>

          {/* Searchable flat partner/space list */}
          <div className="clean-scroll flex-1 space-y-1 overflow-y-auto px-3 pb-3">
            <div className="px-2 py-1 text-[11px] font-semibold text-[var(--text-muted)]">
              伙伴列表（{filtered.length}）
            </div>
            {filtered.length === 0 ? (
              <div className="rounded-[16px] bg-[var(--bg-surface)] px-4 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                没有找到匹配的伙伴
              </div>
            ) : (
              filtered.map((c) => {
                const active = c.id === activeCharacterId;
                const photo = characterPhotoMap[c.id] || c.defaultAvatarUrl || './assets/xiaotao-idle.webp';
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-current={active ? 'true' : undefined}
                    onClick={() => {
                      haptic('tap');
                      if (!active) onSelectCharacter?.(c.id);
                      onOpenChange(false);
                    }}
                    className={cn(
                      'press flex w-full items-center gap-3 rounded-[16px] px-3 py-2.5 text-left cursor-pointer',
                      active
                        ? 'bg-[var(--bg-surface)] shadow-[var(--shadow-card)]'
                        : 'hover:bg-[var(--bg-subtle)]'
                    )}
                  >
                    <img
                      src={photo}
                      alt=""
                      className={cn(
                        'size-11 shrink-0 rounded-full object-cover object-top',
                        active ? 'border-[2.5px] border-[var(--accent-fill)]' : 'border border-[var(--border-hairline)]'
                      )}
                    />
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-[14.5px] font-semibold">{c.name}</span>
                      <span className="block truncate text-[12px] text-[var(--text-muted)]">
                        {c.subtitle || '本地私密陪伴'}
                      </span>
                    </span>
                    {active && (
                      <span
                        aria-label="当前聊天中"
                        className="size-2.5 shrink-0 rounded-full bg-[var(--accent-fill)]"
                      />
                    )}
                  </button>
                );
              })
            )}
          </div>

          {/* Pinned bottom Muse dock: [⚙] [搜索] [📝] */}
          <div className="space-y-2 border-t border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 pt-2.5 pb-[max(14px,env(safe-area-inset-bottom))]">
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                aria-label="打开设置"
                title="连接与模型设置"
                onClick={() => {
                  haptic('tap');
                  onOpenChange(false);
                  onOpenSettings?.();
                }}
                className="press inline-flex size-10 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                <Settings2 className="size-[17px]" strokeWidth={2} />
              </button>

              <label className="relative flex flex-1 min-w-0 items-center">
                <Search className="pointer-events-none absolute left-3 size-3.5 text-[var(--text-muted)]" strokeWidth={2.2} />
                <input
                  type="search"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索伙伴…"
                  aria-label="搜索伙伴或空间"
                  className="h-10 w-full rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] pl-8 pr-3 text-[13px] text-[var(--text-ink)] placeholder:text-[var(--text-muted)] focus:outline-none focus:border-[var(--accent-main)]"
                />
              </label>

              <button
                type="button"
                aria-label="新建对话"
                title="新建对话"
                onClick={() => {
                  haptic('tap');
                  onOpenChange(false);
                  onNewChat?.();
                }}
                className="press inline-flex size-10 shrink-0 items-center justify-center rounded-full bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] cursor-pointer"
              >
                <SquarePen className="size-[17px]" strokeWidth={2.1} />
              </button>
            </div>
            <p className="flex items-center justify-center gap-1.5 text-[11px] text-[var(--text-muted)]">
              <Lock className="size-3" strokeWidth={2.2} />
              聊天和记忆只保存在这台设备
            </p>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
