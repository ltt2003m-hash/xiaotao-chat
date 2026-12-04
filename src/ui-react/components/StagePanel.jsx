import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Ellipsis,
  ImagePlus,
  Minimize2,
  Moon,
  Move,
  Phone,
  PhoneOff,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { AVATAR_MODES } from '../../stage/avatarDriver.js';
import { resolveCharacterActivity } from '../../core/characterStore.js';
import { cn } from '../lib/cn.js';
import { useAvatarDock } from '../lib/useAvatarDock.js';
import { haptic } from '../lib/feedback.js';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';

function useIsDesktop(breakpointPx = 1024) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= breakpointPx : true
  );

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return undefined;
    const mql = window.matchMedia(`(min-width: ${breakpointPx}px)`);
    const update = () => setIsDesktop(mql.matches);
    update();
    mql.addEventListener?.('change', update);
    return () => mql.removeEventListener?.('change', update);
  }, [breakpointPx]);

  return isDesktop;
}

const MODE_OPTIONS = [
  { id: AVATAR_MODES.LIVE_PHOTO, label: '单图动态' },
  { id: AVATAR_MODES.CHIBI_25D, label: '2.5D' },
  { id: AVATAR_MODES.VRM_3D, label: '3D VRM' }
];

// Mobile stage height follows the 外观 → 虚拟形象大小 preference.
const MOBILE_STAGE_HEIGHT = {
  sm: 'h-[148px]',
  md: 'h-[min(248px,33dvh)]',
  lg: 'h-[min(372px,48dvh)]'
};

function ConversationStatus({ activity }) {
  return (
    <span
      role="status"
      aria-atomic="true"
      data-conversation-state={activity.id}
      className="inline-flex min-w-0 items-center gap-1.5"
    >
      <span
        aria-hidden="true"
        className={cn(
          'size-2 shrink-0 rounded-full',
          activity.id === 'idle' ? 'bg-[var(--accent-fill)] opacity-70' : 'bg-[var(--accent-fill)] animate-pulse'
        )}
      />
      <span className="truncate">{activity.label}</span>
    </span>
  );
}

/** Round icon button for stage overlays. tone: light (frosted cream) | dark (on glass-dark bar). */
function StageIcon({ tone = 'light', active = false, className, children, ...props }) {
  return (
    <button
      type="button"
      {...props}
      onClick={(e) => {
        haptic('tap');
        props.onClick?.(e);
      }}
      className={cn(
        'press inline-flex shrink-0 items-center justify-center rounded-full cursor-pointer disabled:opacity-50',
        tone === 'light' ? 'size-10' : 'size-9',
        active
          ? 'bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
          : tone === 'light'
            ? 'glass border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)]'
            : 'bg-white/14 text-white hover:bg-white/24',
        className
      )}
    >
      {children}
    </button>
  );
}

function MoreTile({ icon: Icon, label, active = false, ...props }) {
  return (
    <button
      type="button"
      {...props}
      onClick={(e) => {
        haptic('tap');
        props.onClick?.(e);
      }}
      className={cn(
        'press flex flex-col items-center gap-2 rounded-[16px] border px-2 py-3.5 text-[12.5px] font-semibold cursor-pointer disabled:opacity-50',
        active
          ? 'border-transparent bg-[var(--accent-soft)] text-[var(--accent-main)]'
          : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)]'
      )}
    >
      <span
        className={cn(
          'inline-flex size-10 items-center justify-center rounded-full',
          active ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]' : 'bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-[var(--shadow-card)]'
        )}
      >
        <Icon className="size-[18px]" strokeWidth={2.1} />
      </span>
      {label}
    </button>
  );
}

export function StagePanel({
  stageMountRef,
  character,
  portraitUrl,
  avatarMode,
  avatarStatus,
  conversationActivity,
  canInterrupt,
  isFullscreenCall,
  isPetMode,
  nightTheme,
  rainEnabled,
  voiceOutputEnabled = false,
  callState,
  liveSubtitle,
  dreamRunning,
  avatarSize = 'md',
  stageAct = null,
  stageCaption = null,
  fullscreenReturnFocusRef = null,
  onSelectAvatarMode,
  onToggleFullscreenCall,
  onToggleNightTheme,
  onToggleRain,
  onToggleVoiceOutput,
  onToggleHandsFreeCall,
  onStopPlayback,
  onStageVisibilityChange,
  onTriggerDream,
  onQuickUploadPhoto,
  onQuickUploadVrm,
  onResetVrmCamera,
  onAvatarInteract,
  stageToolbarSlot = null,
  stageOverlaySlot = null
}) {
  const isDesktop = useIsDesktop(1024);
  const [mobileExpanded, setMobileExpanded] = useState(true);
  const [dockHidden, setDockHidden] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);
  const dock = useAvatarDock();
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef(null);
  const sectionRef = useRef(null);
  const exitFullscreenRef = useRef(null);
  const wasFullscreenRef = useRef(false);
  const expandRef = useRef(null);
  const stageActRef = useRef(null);
  const gestureRef = useRef(null);
  const singleTapTimerRef = useRef(null);
  const activity = resolveCharacterActivity(character);
  const showsStage = isDesktop || mobileExpanded || isFullscreenCall;
  const isDocked = !isPetMode && !showsStage && !dockHidden;

  useEffect(() => () => {
    clearTimeout(singleTapTimerRef.current);
  }, []);

  useEffect(() => {
    const el = stageActRef.current;
    if (!el) return undefined;
    if (!stageAct?.id) {
      el.removeAttribute('data-act');
      return undefined;
    }
    el.removeAttribute('data-act');
    void el.offsetWidth;
    el.setAttribute('data-act', stageAct.id);
    const timer = setTimeout(() => {
      el.removeAttribute('data-act');
    }, 1450);
    return () => clearTimeout(timer);
  }, [stageAct?.id, stageAct?.key]);

  useEffect(() => {
    onStageVisibilityChange?.(isPetMode || showsStage || isDocked);
  }, [isPetMode, showsStage, isDocked, onStageVisibilityChange]);

  useEffect(() => {
    if (isDesktop) setMoreOpen(false);
  }, [isDesktop]);

  useEffect(() => {
    if (!isFullscreenCall) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        onToggleFullscreenCall(false);
        return;
      }
      if (e.key !== 'Tab') return;
      const dialog = sectionRef.current;
      if (!dialog) return;
      const controls = Array.from(
        dialog.querySelectorAll('button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]')
      ).filter((control) => control.tabIndex >= 0 && control.getClientRects().length > 0);
      const first = controls[0];
      const last = controls[controls.length - 1];
      const active = document.activeElement;
      if (!first || active === dialog || !dialog.contains(active) ||
          (e.shiftKey ? active === first : active === last)) {
        e.preventDefault();
        (e.shiftKey ? last : first)?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreenCall, onToggleFullscreenCall]);

  useEffect(() => {
    if (!wasFullscreenRef.current && isFullscreenCall) {
      sectionRef.current?.focus?.();
    } else if (wasFullscreenRef.current && !isFullscreenCall) {
      // Return focus to the header trigger that opened face-to-face mode.
      fullscreenReturnFocusRef?.current?.focus?.();
    }
    wasFullscreenRef.current = Boolean(isFullscreenCall);
  }, [isFullscreenCall, fullscreenReturnFocusRef]);

  const handleFileDrop = (e) => {
    e.preventDefault();
    setIsDragOver(false);
    const file = e.dataTransfer?.files?.[0];
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.vrm')) {
      onQuickUploadVrm?.(file);
    } else if (file.type.startsWith('image/')) {
      onQuickUploadPhoto?.(file);
    }
  };

  const handleFilePick = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.name.toLowerCase().endsWith('.vrm')) {
      onQuickUploadVrm?.(file);
    } else if (file.type.startsWith('image/')) {
      onQuickUploadPhoto?.(file);
    }
  };

  // Touch zones on the living photo: head (<=38%) = 摸摸头, cheek/body = 戳一戳, long-press = 抱抱, double-tap = 比心.
  const zonesEnabled = !isDocked && avatarMode !== AVATAR_MODES.VRM_3D && Boolean(onAvatarInteract);
  const gestureHandlers = zonesEnabled
    ? {
        onPointerDown(e) {
          if (e.button !== 0 || !e.isPrimary) return;
          const rect = e.currentTarget.getBoundingClientRect();
          const point = { x: e.clientX, y: e.clientY };
          const g = { x: e.clientX, y: e.clientY, rect, fired: false, timer: null };
          g.timer = setTimeout(() => {
            g.fired = true;
            if (singleTapTimerRef.current) {
              clearTimeout(singleTapTimerRef.current);
              singleTapTimerRef.current = null;
            }
            onAvatarInteract('hug', point);
          }, 520);
          gestureRef.current = g;
        },
        onPointerMove(e) {
          const g = gestureRef.current;
          if (g && Math.hypot(e.clientX - g.x, e.clientY - g.y) > 10) {
            clearTimeout(g.timer);
            gestureRef.current = null;
          }
        },
        onPointerUp(e) {
          const g = gestureRef.current;
          gestureRef.current = null;
          if (!g) return;
          clearTimeout(g.timer);
          if (g.fired) return;
          const point = { x: e.clientX, y: e.clientY };
          if (singleTapTimerRef.current) {
            clearTimeout(singleTapTimerRef.current);
            singleTapTimerRef.current = null;
            onAvatarInteract('heart', point);
            return;
          }
          const relX = (e.clientX - g.rect.left) / Math.max(1, g.rect.width);
          const relY = (e.clientY - g.rect.top) / Math.max(1, g.rect.height);
          const kind = relY < 0.38 ? 'pat' : 'poke';
          const side = relX < 0.5 ? -1 : 1;
          singleTapTimerRef.current = setTimeout(() => {
            singleTapTimerRef.current = null;
            onAvatarInteract(kind, { ...point, side });
          }, 210);
        },
        onPointerCancel() {
          const g = gestureRef.current;
          if (g) clearTimeout(g.timer);
          gestureRef.current = null;
        }
      }
    : {};

  const isCallActive = callState && callState !== 'idle';

  // Transparent Electron Desktop Pet layout (?mode=pet)
  if (isPetMode) {
    return (
      <div className="relative h-screen w-screen overflow-hidden select-none">
        <div
          ref={stageMountRef}
          className="stage-canvas-host pet-drag-region h-full w-full"
        />
        <div className="pet-no-drag glass fixed bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border border-[var(--border-hairline)] px-3 py-1.5 shadow-[var(--shadow-float)]">
          <span className="text-[12px] font-semibold text-[var(--text-ink)]">
            {character?.name}
          </span>
          <button
            type="button"
            onClick={onToggleHandsFreeCall}
            className={cn(
              'press inline-flex h-7 w-7 items-center justify-center rounded-full cursor-pointer',
              isCallActive
                ? 'bg-[var(--danger-main)] text-[var(--danger-ink)]'
                : 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
            )}
            aria-label={isCallActive ? '挂断语音通话' : '开启免提语音通话'}
          >
            {isCallActive ? <PhoneOff className="h-3.5 w-3.5" /> : <Phone className="h-3.5 w-3.5" />}
          </button>
        </div>
      </div>
    );
  }

  const dockOverlayBelowStage = !isDesktop && !isFullscreenCall;
  const voiceLabel = voiceOutputEnabled ? '关闭语音朗读' : '开启语音朗读';

  return (
    <section
      ref={sectionRef}
      aria-label="角色具身舞台"
      role={isFullscreenCall ? 'dialog' : undefined}
      aria-modal={isFullscreenCall ? 'true' : undefined}
      tabIndex={isFullscreenCall ? -1 : undefined}
      onDragOver={(e) => {
        e.preventDefault();
        setIsDragOver(true);
      }}
      onDragLeave={() => setIsDragOver(false)}
      onDrop={handleFileDrop}
      className={cn(
        'relative flex flex-col shrink-0 w-full max-w-full',
        isFullscreenCall
          ? 'fixed inset-0 z-50 overflow-hidden bg-[#141116] focus:outline-none'
          : 'overflow-visible px-3 pb-2 lg:overflow-hidden lg:h-full lg:w-full lg:py-4 lg:pr-5 lg:pl-2'
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.vrm"
        className="hidden"
        onChange={handleFilePick}
      />

      {/* Living stage card */}
      <div
        className={cn(
          'relative flex flex-col overflow-hidden',
          isFullscreenCall
            ? 'h-full w-full'
            : cn(
                'stage-wallpaper rounded-[24px] border border-[var(--border-hairline)] shadow-[var(--shadow-stage)] lg:h-full',
                mobileExpanded ? MOBILE_STAGE_HEIGHT[avatarSize] || MOBILE_STAGE_HEIGHT.md : 'h-[52px]',
                'lg:h-full'
              ),
          isDragOver && 'ring-2 ring-[var(--accent-main)]'
        )}
      >
        {isFullscreenCall && (
          <>
            {portraitUrl && (
              <img
                src={portraitUrl}
                alt=""
                aria-hidden="true"
                className="pointer-events-none absolute inset-0 h-full w-full scale-125 object-cover opacity-45 blur-3xl"
              />
            )}
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-[rgb(var(--accent-rgb)/0.22)]" />
            <div aria-hidden="true" className="pointer-events-none absolute inset-0 bg-gradient-to-b from-black/30 via-transparent to-black/60" />
          </>
        )}

        {/* Top overlay row */}
        {isFullscreenCall ? (
          <div className="absolute inset-x-4 top-[max(16px,env(safe-area-inset-top))] z-20 flex items-center justify-between gap-2">
            <span className="glass-dark inline-flex min-w-0 items-center gap-2 rounded-full py-1 pl-1 pr-3.5 text-[14px] font-bold text-white">
              {portraitUrl && <img src={portraitUrl} alt="" className="size-8 rounded-full object-cover" />}
              <span className="truncate">{character?.name || '小涛'}</span>
            </span>
            <button
              ref={exitFullscreenRef}
              type="button"
              onClick={() => onToggleFullscreenCall(false)}
              title="退出全屏面对面"
              aria-label="退出全屏面对面"
              className="press glass-dark inline-flex size-11 items-center justify-center rounded-full text-white cursor-pointer"
            >
              <Minimize2 className="size-[18px]" strokeWidth={2.2} />
            </button>
          </div>
        ) : (
          showsStage && isDesktop && (
            <div className="pointer-events-none absolute inset-x-3 top-3 z-20 flex items-start justify-end gap-2">
              <div className="pointer-events-auto flex items-center gap-2">
                <div
                  role="tablist"
                  aria-label="化身呈现模式"
                  className="glass flex items-center gap-0.5 rounded-full border border-[var(--border-hairline)] p-1 shadow-[var(--shadow-card)]"
                >
                  {MODE_OPTIONS.map((opt) => {
                    const active = avatarMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => {
                          haptic('tap');
                          onSelectAvatarMode(opt.id);
                        }}
                        className={cn(
                          'press h-8 rounded-full px-3 text-[12px] font-semibold cursor-pointer',
                          active
                            ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]'
                            : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                {avatarMode === AVATAR_MODES.VRM_3D && (
                  <StageIcon onClick={onResetVrmCamera} title="重置 3D 视角" aria-label="重置 3D 视角">
                    <RotateCcw className="size-4" strokeWidth={2.1} />
                  </StageIcon>
                )}
                <StageIcon
                  onClick={() => fileInputRef.current?.click()}
                  title="上传 1 张照片秒变动态化身，或导入 .vrm 模型"
                  aria-label="上传照片或 VRM 模型"
                >
                  <ImagePlus className="size-4" strokeWidth={2.1} />
                </StageIcon>
              </div>
            </div>
          )
        )}

        {/* Collapsed mobile strip */}
        {!isFullscreenCall && !isDesktop && !mobileExpanded && (
          <div className="absolute inset-0 z-20 flex items-center justify-between gap-2 px-2">
            <div className="glass min-w-0 rounded-full border border-[var(--border-hairline)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--text-ink)]">
              <ConversationStatus activity={conversationActivity} />
            </div>
            <StageIcon
              ref={expandRef}
              className="size-9"
              onClick={() => setMobileExpanded(true)}
              aria-label="展开舞台"
              aria-expanded={false}
            >
              <ChevronDown className="size-4" strokeWidth={2.4} />
            </StageIcon>
          </div>
        )}

        {/* Live Avatar Canvas Host (always mounted so switching mobile/fullscreen never loses WebGL context) */}
        <div
          ref={dock.panelRef}
          data-avatar-dock={isDocked ? `${dock.placement.side}-${dock.placement.edge}` : undefined}
          data-avatar-dragging={isDocked && dock.dragPosition ? true : undefined}
          style={isDocked ? dock.dragPosition ?? undefined : undefined}
          className={isDocked
            ? 'avatar-dock fixed z-30 flex flex-col overflow-hidden rounded-[24px] border-[3px] border-[var(--bg-surface)] stage-wallpaper shadow-[var(--shadow-stage)]'
            : cn('relative flex flex-col min-h-0 w-full flex-1', !showsStage && 'invisible pointer-events-none')}
        >
          <div
            ref={stageActRef}
            className={cn('stage-act relative flex flex-col min-h-0 h-full w-full flex-1', zonesEnabled && 'touch-manipulation')}
            {...gestureHandlers}
          >
            <div
              ref={stageMountRef}
              className={cn(
                'stage-canvas-host h-full w-full flex-1',
                isFullscreenCall && 'max-w-[900px] mx-auto'
              )}
            />
          </div>

          {isDocked && (
            <div className="flex shrink-0 justify-between bg-[var(--bg-surface)] text-[var(--text-ink)]">
              <button
                type="button"
                aria-label="移动头像小窗"
                title="拖动，或用方向键停靠"
                {...dock.handleProps}
                className="inline-flex size-11 touch-none cursor-grab items-center justify-center rounded-full hover:bg-[var(--bg-subtle)] active:cursor-grabbing"
              >
                <Move className="size-4" strokeWidth={2} />
              </button>
              <button
                type="button"
                aria-label="隐藏头像小窗"
                onClick={() => {
                  setDockHidden(true);
                  expandRef.current?.focus();
                }}
                className="inline-flex size-11 items-center justify-center rounded-full hover:bg-[var(--bg-subtle)]"
              >
                <X className="size-4" strokeWidth={2} />
              </button>
            </div>
          )}

          {/* Interaction caption bubble */}
          {showsStage && stageCaption?.text && (
            <div
              key={stageCaption.key}
              aria-live="polite"
              className="stage-caption pointer-events-none absolute left-1/2 top-[13%] z-20 whitespace-nowrap rounded-full bg-[var(--bg-surface)] px-4 py-2 text-[13.5px] font-bold text-[var(--text-ink)] shadow-[var(--shadow-float)]"
            >
              {stageCaption.text}
            </div>
          )}

          {/* Drag-over drop hint */}
          {showsStage && isDragOver && (
            <div className="pointer-events-none absolute inset-4 z-30 flex flex-col items-center justify-center rounded-[24px] border-2 border-dashed border-[var(--accent-main)] bg-[var(--bg-surface)]/88 backdrop-blur-sm">
              <Box className="h-7 w-7 text-[var(--accent-main)] mb-2" strokeWidth={1.9} />
              <p className="text-[14px] font-semibold text-[var(--text-ink)]">
                松开即刻替换角色单图动态化身或 3D .vrm 模型
              </p>
            </div>
          )}

          {/* Avatar driver loading / status pill */}
          {showsStage && avatarStatus?.status === 'loading' && avatarStatus?.message && (
            <div className="pointer-events-none absolute top-14 left-1/2 -translate-x-1/2 z-20 rounded-full bg-[var(--bg-surface)]/90 px-3 py-1 text-[12px] text-[var(--text-ink)] shadow-[var(--shadow-card)]">
              {avatarStatus.message}
            </div>
          )}

          {/* Dynamic Plugin Slot: stage_overlay (Desktop / Fullscreen floating) */}
          {!dockOverlayBelowStage && showsStage && stageOverlaySlot && (
            <div
              data-slot-host="stage_overlay"
              className={cn(
                'pointer-events-none absolute left-3 right-3 z-20 flex flex-col gap-2 max-w-[380px]',
                isFullscreenCall ? 'top-20' : 'top-16'
              )}
            >
              {stageOverlaySlot}
            </div>
          )}
        </div>

        {/* Bottom overlay: Fullscreen call controls OR everyday stage controls */}
        {isFullscreenCall ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 flex flex-col items-center gap-4 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-6">
            <div className="glass-dark rounded-full px-3 py-1.5 text-[12.5px] font-semibold text-white">
              <ConversationStatus activity={conversationActivity} />
            </div>
            {liveSubtitle && (
              <div
                data-call-subtitle
                tabIndex={0}
                className="glass-dark pointer-events-auto clean-scroll max-h-[22dvh] max-w-xl overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-[24px] px-5 py-3 text-center text-[15px] leading-relaxed text-white"
              >
                {liveSubtitle}
              </div>
            )}

            <div className="pointer-events-auto flex items-end justify-center gap-6">
              {onToggleVoiceOutput && (
                <div className="flex flex-col items-center gap-2">
                  <button
                    type="button"
                    aria-pressed={voiceOutputEnabled}
                    aria-label={voiceLabel}
                    onClick={() => {
                      haptic('tap');
                      onToggleVoiceOutput(!voiceOutputEnabled);
                    }}
                    className={cn(
                      'press inline-flex size-14 items-center justify-center rounded-full cursor-pointer',
                      voiceOutputEnabled
                        ? 'bg-[var(--bg-surface)] text-[var(--text-ink)]'
                        : 'bg-white/16 text-white hover:bg-white/26'
                    )}
                  >
                    {voiceOutputEnabled ? <Volume2 className="size-5" strokeWidth={2.1} /> : <VolumeX className="size-5" strokeWidth={2.1} />}
                  </button>
                  <span aria-hidden="true" className="text-[12px] font-medium text-white/85">
                    {voiceOutputEnabled ? '朗读开' : '朗读关'}
                  </span>
                </div>
              )}

              <div className="flex flex-col items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    haptic(isCallActive ? 'warn' : 'success');
                    onToggleHandsFreeCall?.();
                  }}
                  aria-label={isCallActive ? '结束通话' : '开启免提语音'}
                  className={cn(
                    'press inline-flex size-[72px] items-center justify-center rounded-full shadow-[0_16px_32px_-12px_rgba(0,0,0,0.55)] cursor-pointer',
                    isCallActive
                      ? 'bg-[var(--danger-main)] text-[var(--danger-ink)]'
                      : 'bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                  )}
                >
                  {isCallActive ? <PhoneOff className="size-7" strokeWidth={2.1} /> : <Phone className="size-7" strokeWidth={2.1} />}
                </button>
                <span aria-hidden="true" className="text-[12px] font-medium text-white/85">
                  {isCallActive ? '结束通话' : '开启免提'}
                </span>
              </div>

              {canInterrupt && (
                <div className="flex flex-col items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      haptic('warn');
                      onStopPlayback?.();
                    }}
                    aria-label="打断"
                    className="press inline-flex size-14 items-center justify-center rounded-full bg-[var(--danger-main)] text-[var(--danger-ink)] cursor-pointer"
                  >
                    <Square className="size-4 fill-current" />
                  </button>
                  <span aria-hidden="true" className="text-[12px] font-medium text-white/85">打断</span>
                </div>
              )}
            </div>
          </div>
        ) : (
          showsStage && (
            <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex items-end justify-between gap-2">
              {/* Status chip */}
              <div className="glass pointer-events-auto min-w-0 rounded-[16px] border border-[var(--border-hairline)] px-3 py-1.5 text-[12.5px] font-semibold text-[var(--text-ink)] shadow-[var(--shadow-card)]">
                <ConversationStatus activity={conversationActivity} />
                {isDesktop && (
                  <p className="mt-0.5 max-w-[220px] truncate text-[11.5px] font-normal text-[var(--text-muted)]">
                    {String(activity.periodLabel || '').split('/')[0].trim()} · {activity.activity}
                  </p>
                )}
              </div>

              {isDesktop ? (
                <div className="glass-dark pointer-events-auto flex shrink-0 items-center gap-1 rounded-full p-1.5">
                  {stageToolbarSlot && (
                    <div
                      data-slot-host="stage_toolbar"
                      className="mr-0.5 flex items-center gap-1 border-r border-white/15 pr-1.5"
                    >
                      {stageToolbarSlot}
                    </div>
                  )}
                  <StageIcon
                    tone="dark"
                    onClick={onTriggerDream}
                    disabled={dreamRunning}
                    title="让 TA 睡一觉，运行 Dreaming 睡眠记忆巩固"
                    aria-label="睡眠记忆巩固"
                  >
                    <Sparkles className={cn('size-4', dreamRunning && 'animate-pulse')} strokeWidth={2.1} />
                  </StageIcon>
                  <StageIcon
                    tone="dark"
                    active={rainEnabled}
                    onClick={onToggleRain}
                    title={rainEnabled ? '关闭窗外雨声' : '开启窗外雨声氛围'}
                    aria-label="切换窗外雨声"
                  >
                    <CloudRain className="size-4" strokeWidth={2.1} />
                  </StageIcon>
                  <StageIcon
                    tone="dark"
                    onClick={onToggleNightTheme}
                    title={nightTheme ? '切回日间画布' : '切换深色伴眠画布'}
                    aria-label="切换日夜画布"
                  >
                    {nightTheme ? <Sun className="size-4" strokeWidth={2.1} /> : <Moon className="size-4" strokeWidth={2.1} />}
                  </StageIcon>
                  {onToggleVoiceOutput && (
                    <StageIcon
                      tone="dark"
                      active={voiceOutputEnabled}
                      data-voice-output-toggle="true"
                      aria-pressed={voiceOutputEnabled}
                      onClick={() => onToggleVoiceOutput(!voiceOutputEnabled)}
                      title={voiceOutputEnabled ? '关闭语音朗读' : '开启语音朗读与合成口型'}
                      aria-label={voiceLabel}
                    >
                      {voiceOutputEnabled ? <Volume2 className="size-4" strokeWidth={2.1} /> : <VolumeX className="size-4" strokeWidth={2.1} />}
                    </StageIcon>
                  )}
                </div>
              ) : (
                <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
                  <StageIcon
                    onClick={onToggleNightTheme}
                    title={nightTheme ? '切回日间画布' : '切换深色伴眠画布'}
                    aria-label="切换日夜画布"
                  >
                    {nightTheme ? <Sun className="size-4" strokeWidth={2.2} /> : <Moon className="size-4" strokeWidth={2.2} />}
                  </StageIcon>
                  {onToggleVoiceOutput && (
                    <StageIcon
                      active={voiceOutputEnabled}
                      data-voice-output-toggle="true"
                      aria-pressed={voiceOutputEnabled}
                      onClick={() => onToggleVoiceOutput(!voiceOutputEnabled)}
                      title={voiceOutputEnabled ? '关闭语音朗读' : '开启语音朗读与合成口型'}
                      aria-label={voiceLabel}
                    >
                      {voiceOutputEnabled ? <Volume2 className="size-4" strokeWidth={2.2} /> : <VolumeX className="size-4" strokeWidth={2.2} />}
                    </StageIcon>
                  )}
                  <StageIcon
                    onClick={() => setMoreOpen(true)}
                    aria-label="舞台更多功能"
                    aria-haspopup="dialog"
                    title="雨声、睡眠巩固、换照片…"
                  >
                    <Ellipsis className="size-[18px]" strokeWidth={2.4} />
                  </StageIcon>
                </div>
              )}
            </div>
          )
        )}

        {/* Mobile bottom-center Muse pill grabber (collapses stage into mini-dock) */}
        {!isFullscreenCall && !isDesktop && mobileExpanded && (
          <button
            ref={expandRef}
            type="button"
            data-stage-grabber="true"
            aria-label="收起舞台"
            aria-expanded={true}
            title="收起舞台，头像变成小窗"
            onClick={() => {
              haptic('soft');
              setDockHidden(false);
              setMobileExpanded(false);
            }}
            className="press absolute bottom-1.5 left-1/2 z-30 inline-flex h-5 w-12 -translate-x-1/2 items-center justify-center rounded-full cursor-pointer"
          >
            <span aria-hidden="true" className="block h-1 w-9 rounded-full bg-[var(--text-ink)]/35 shadow-[0_1px_2px_rgba(255,255,255,0.65)]" />
          </button>
        )}
      </div>

      {/* Dynamic Plugin Slot: stage_overlay (Mobile docked strip below stage — zero collision!) */}
      {dockOverlayBelowStage && stageOverlaySlot && (
        <div
          data-slot-host="stage_overlay"
          className="lg:hidden shrink-0 pt-2 flex flex-col gap-2 max-h-[38dvh] overflow-y-auto clean-scroll empty:hidden"
        >
          {stageOverlaySlot}
        </div>
      )}

      {/* Mobile "more" sheet: everything that would clutter the stage */}
      {!isDesktop && moreOpen && (
        <ResponsiveDrawer
          open={moreOpen}
          onOpenChange={setMoreOpen}
          title="舞台小工具"
          subtitle={`和${character?.name || '小涛'}待在一起的小开关`}
        >
          <div className="space-y-5 pb-2">
            <div className="grid grid-cols-3 gap-2">
              <MoreTile
                icon={CloudRain}
                label="窗外雨声"
                active={rainEnabled}
                aria-label="切换窗外雨声"
                aria-pressed={rainEnabled}
                onClick={onToggleRain}
              />
              <MoreTile
                icon={Sparkles}
                label={dreamRunning ? '整理中…' : '睡一觉'}
                disabled={dreamRunning}
                aria-label="睡眠记忆巩固"
                onClick={() => {
                  setMoreOpen(false);
                  onTriggerDream?.();
                }}
              />
              <MoreTile
                icon={isCallActive ? PhoneOff : Phone}
                label={isCallActive ? '挂断免提' : '免提通话'}
                active={isCallActive}
                aria-label="免提语音通话"
                onClick={onToggleHandsFreeCall}
              />
              <MoreTile
                icon={ImagePlus}
                label="换照片"
                aria-label="上传照片或 VRM 模型"
                onClick={() => {
                  setMoreOpen(false);
                  fileInputRef.current?.click();
                }}
              />
              {avatarMode === AVATAR_MODES.VRM_3D && (
                <MoreTile icon={RotateCcw} label="重置视角" aria-label="重置 3D 视角" onClick={onResetVrmCamera} />
              )}
            </div>

            <div className="space-y-2">
              <h3 className="px-1 text-[12.5px] font-semibold text-[var(--text-muted)]">呈现方式</h3>
              <div className="grid grid-cols-3 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1">
                {MODE_OPTIONS.map((opt) => {
                  const active = avatarMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      aria-pressed={active}
                      onClick={() => {
                        haptic('tap');
                        onSelectAvatarMode(opt.id);
                      }}
                      className={cn(
                        'press h-10 rounded-full text-[13px] font-semibold cursor-pointer',
                        active
                          ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            </div>

            {stageToolbarSlot && (
              <div className="space-y-2">
                <h3 className="px-1 text-[12.5px] font-semibold text-[var(--text-muted)]">玩法快捷键</h3>
                <div
                  data-slot-host="stage_toolbar"
                  className="glass-dark flex w-fit items-center gap-1.5 rounded-full p-1.5"
                >
                  {stageToolbarSlot}
                </div>
              </div>
            )}
          </div>
        </ResponsiveDrawer>
      )}
    </section>
  );
}
