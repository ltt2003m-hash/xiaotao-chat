import React from 'react';
import { Gift, Video } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';
import { LiveMiniAvatar } from './LiveMiniAvatar.jsx';

/**
 * Muse scroll-under-glass 3-zone floating header:
 *   Mobile (<1024px):  [= (dot)]   [Stacked LiveMiniAvatar / frosted h1 pill]   [📞  🎁] (divider-free)
 *   Desktop (>=1024px): compact centered/left character pill + floating [📞  🎁] capsule
 */
export function AppHeader({
  character,
  portraitUrl,
  statusText,
  avatarTelemetry = null,
  showOfflineBadge = false,
  onOfflineBadgeClick,
  inert = false,
  interactOpen = false,
  hasUnreadHint = false,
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
      className="muse-header-fade relative z-20 flex min-h-[72px] lg:min-h-[58px] shrink-0 items-center gap-2 px-3 pt-1.5 pb-1 sm:px-5"
    >
      {/* Left: Muse 2-bar `=` floating glass menu button with subtle unread dot */}
      <button
        type="button"
        aria-label="打开侧边栏"
        title="我的伙伴"
        onClick={() => {
          haptic('tap');
          onOpenSideSheet?.();
        }}
        className="press glass relative inline-flex size-11 shrink-0 items-center justify-center rounded-full border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] cursor-pointer"
      >
        <span aria-hidden="true" className="flex flex-col items-start gap-[4.5px]">
          <span className="block h-[2px] w-[17px] rounded-full bg-current" />
          <span className="block h-[2px] w-[12px] rounded-full bg-current" />
        </span>
        {hasUnreadHint && (
          <span
            aria-hidden="true"
            className="absolute right-2.5 top-2.5 size-2 rounded-full border-[1.5px] border-[var(--bg-surface)] bg-[var(--accent-fill)]"
          />
        )}
      </button>

      {/* Center: Mobile stacked LiveMiniAvatar over frosted h1 pill; Desktop inline pill */}
      <div className="flex min-w-0 flex-1 justify-center">
        <div className="flex min-w-0 max-w-full flex-col items-center lg:flex-row lg:items-center lg:gap-2.5">
          <button
            type="button"
            title="切换或定制角色"
            aria-label="切换或定制角色"
            onClick={() => {
              haptic('tap');
              onOpenCharacterStudio?.();
            }}
            className="press relative z-10 inline-flex shrink-0 items-center justify-center rounded-full border-2 border-[var(--accent-fill)] bg-[var(--bg-stage)] shadow-[var(--shadow-card)] cursor-pointer"
          >
            <LiveMiniAvatar
              portraitUrl={portraitUrl}
              size={44}
              telemetry={avatarTelemetry}
            />
          </button>

          <div className="glass relative z-20 -mt-2.5 flex min-w-0 max-w-[204px] sm:max-w-[260px] flex-col items-center rounded-full border border-[var(--border-hairline)] px-3.5 py-1 shadow-[var(--shadow-card)] lg:mt-0 lg:max-w-none lg:flex-row lg:items-center lg:gap-2 lg:py-1.5">
            <h1 className="truncate text-[13.5px] lg:text-[15px] font-bold tracking-[-0.01em] text-[var(--text-ink)] leading-tight">
              {name}
            </h1>
            {showOfflineBadge ? (
              <button
                type="button"
                data-offline-demo-badge="true"
                onClick={onOfflineBadgeClick}
                className="press block max-w-full truncate text-[10.5px] font-semibold text-[var(--accent-main)] cursor-pointer leading-tight"
              >
                离线体验中 · 接入模型
              </button>
            ) : (
              <span className="hidden lg:inline-flex items-center gap-1 truncate text-[11.5px] text-[var(--text-muted)]">
                <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-[var(--accent-fill)]" />
                <span className="truncate">{statusText}</span>
              </span>
            )}
          </div>
        </div>
      </div>

      {/* Right: Divider-free [📞 🎁] frosted glass capsule */}
      <div className="glass flex h-11 shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-hairline)] px-1 shadow-[var(--shadow-card)]">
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
