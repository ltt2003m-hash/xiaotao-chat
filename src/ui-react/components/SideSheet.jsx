import React from 'react';
import { Drawer } from 'vaul';
import { ChevronRight, Lock, Sparkles, X } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

/** Muse-style left side sheet: quick character switching + studio entry. */
export function SideSheet({
  open,
  onOpenChange,
  characters = [],
  activeCharacterId,
  characterPhotoMap = {},
  onSelectCharacter,
  onOpenCharacterStudio
}) {
  return (
    <Drawer.Root open={open} onOpenChange={onOpenChange} direction="left" shouldScaleBackground={false}>
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-black/30 backdrop-blur-[2px]" />
        <Drawer.Content
          aria-describedby={undefined}
          className="fixed bottom-0 left-0 top-0 z-50 flex w-[300px] max-w-[86vw] flex-col rounded-r-[24px] bg-[var(--bg-canvas)] text-[var(--text-ink)] shadow-[var(--shadow-float)] outline-none"
        >
          <div className="flex items-center justify-between px-5 pb-3 pt-[max(20px,env(safe-area-inset-top))]">
            <Drawer.Title className="text-[20px] font-bold tracking-[-0.01em]">我的伙伴</Drawer.Title>
            <button
              type="button"
              aria-label="关闭面板"
              onClick={() => onOpenChange(false)}
              className="press inline-flex size-9 items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              <X className="size-4" strokeWidth={2.2} />
            </button>
          </div>

          <div className="clean-scroll flex-1 space-y-2 overflow-y-auto px-3 pb-3">
            {characters.map((c) => {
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
                      'size-12 shrink-0 rounded-full object-cover',
                      active ? 'border-[3px] border-[var(--accent-fill)]' : 'border-2 border-[var(--bg-surface)]'
                    )}
                  />
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-[15px] font-semibold">{c.name}</span>
                    <span className="block truncate text-[12px] text-[var(--text-muted)]">
                      {c.subtitle || '本地私密陪伴'}
                    </span>
                  </span>
                  {active && (
                    <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent-main)]">
                      聊天中
                    </span>
                  )}
                </button>
              );
            })}
          </div>

          <div className="space-y-3 px-3 pb-[max(16px,env(safe-area-inset-bottom))]">
            <button
              type="button"
              onClick={() => {
                haptic('tap');
                onOpenChange(false);
                onOpenCharacterStudio?.();
              }}
              className="press flex w-full items-center gap-3 rounded-[16px] bg-[var(--accent-fill)] px-4 py-3.5 text-left text-[var(--accent-fill-ink)] shadow-[0_12px_24px_-14px_rgb(var(--accent-rgb)/0.9)] cursor-pointer"
            >
              <span className="inline-flex size-9 items-center justify-center rounded-full bg-white/45">
                <Sparkles className="size-[18px]" strokeWidth={2.2} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-[14.5px] font-bold">角色工坊</span>
                <span className="block text-[12px] opacity-80">新建、换照片、调声音和五官</span>
              </span>
              <ChevronRight className="size-4 shrink-0" strokeWidth={2.4} />
            </button>
            <p className="flex items-center justify-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
              <Lock className="size-3" strokeWidth={2.2} />
              聊天和记忆只保存在这台设备
            </p>
          </div>
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
