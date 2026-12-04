import React from 'react';
import { Gift, Menu, Video } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

/**
 * Muse-style floating header:
 *   [≡ side sheet]   [avatar · name pill]   [face-to-face | interact] capsule
 */
export function AppHeader({
  character,
  portraitUrl,
  statusText,
  showOfflineBadge = false,
  onOfflineBadgeClick,
  inert = false,
  interactOpen = false,
  fullscreenTriggerRef,
  interactTriggerRef,
  onOpenSideSheet,
  onOpenCharacterStudio,
  onEnterFullscreen,
  onToggleInteract
}) {
  const name = character?.name || '小涛';

  return (
    <header
      inert={inert}
      className="relative z-20 flex h-[64px] shrink-0 items-center gap-2 px-3 sm:px-5"
    >
      <button
        type="button"
        aria-label="打开侧边栏"
        title="我的伙伴"
        onClick={() => {
          haptic('tap');
          onOpenSideSheet?.();
        }}
        className="press glass inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] cursor-pointer"
      >
        <Menu className="size-[18px]" strokeWidth={2.2} />
      </button>

      <div className="flex min-w-0 flex-1 justify-center">
        <div className="glass flex h-12 min-w-0 max-w-full items-center gap-2 rounded-full border border-[var(--border-hairline)] py-1 pl-1 pr-4 shadow-[var(--shadow-card)]">
          <button
            type="button"
            title="切换或定制角色"
            aria-label="切换或定制角色"
            onClick={() => {
              haptic('tap');
              onOpenCharacterStudio?.();
            }}
            className="press relative size-10 shrink-0 overflow-hidden rounded-full border-2 border-[var(--accent-fill)] bg-[var(--bg-stage)] cursor-pointer"
          >
            <img
              src={portraitUrl || './assets/xiaotao-idle.webp'}
              alt=""
              className="h-full w-full rounded-full object-cover"
            />
          </button>
          <div className="min-w-0 leading-tight">
            <h1 className="truncate text-[15px] font-bold tracking-[-0.01em] text-[var(--text-ink)]">
              {name}
            </h1>
            {showOfflineBadge ? (
              <button
                type="button"
                data-offline-demo-badge="true"
                onClick={onOfflineBadgeClick}
                className="press block max-w-full truncate text-left text-[11px] font-semibold text-[var(--accent-main)] cursor-pointer"
              >
                离线体验中 · 接入模型
              </button>
            ) : (
              <p className="flex items-center gap-1 truncate text-[11px] text-[var(--text-muted)]">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--accent-fill)]" />
                <span className="truncate">{statusText}</span>
              </p>
            )}
          </div>
        </div>
      </div>

      <div className="glass flex h-11 shrink-0 items-center rounded-full border border-[var(--border-hairline)] px-1 shadow-[var(--shadow-card)]">
        <button
          ref={fullscreenTriggerRef}
          type="button"
          aria-label="进入全屏面对面模式"
          title="面对面"
          onClick={() => {
            haptic('tap');
            onEnterFullscreen?.();
          }}
          className="press inline-flex size-9 items-center justify-center rounded-full text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          <Video className="size-[18px]" strokeWidth={2.1} />
        </button>
        <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-[var(--border-strong)]" />
        <button
          ref={interactTriggerRef}
          type="button"
          aria-label="和 TA 互动"
          aria-haspopup="menu"
          aria-expanded={interactOpen}
          title="互动小动作"
          onClick={() => {
            haptic('tap');
            onToggleInteract?.();
          }}
          className={cn(
            'press inline-flex size-9 items-center justify-center rounded-full cursor-pointer',
            interactOpen
              ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]'
              : 'text-[var(--text-ink)] hover:bg-[var(--bg-subtle)]'
          )}
        >
          <Gift className="size-[18px]" strokeWidth={2.1} />
        </button>
      </div>
    </header>
  );
}
