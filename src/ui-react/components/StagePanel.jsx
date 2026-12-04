import React, { useEffect, useRef, useState } from 'react';
import {
  Box,
  ChevronDown,
  ChevronUp,
  CloudRain,
  Maximize2,
  Minimize2,
  Moon,
  Move,
  Phone,
  PhoneOff,
  RotateCcw,
  Sparkles,
  Square,
  Sun,
  Upload,
  Users,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { AVATAR_MODES } from '../../stage/avatarDriver.js';
import { resolveCharacterActivity } from '../../core/characterStore.js';
import { cn } from '../lib/cn.js';
import { useAvatarDock } from '../lib/useAvatarDock.js';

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
          'h-1.5 w-1.5 shrink-0 rounded-full',
          activity.id === 'idle' ? 'bg-current' : 'bg-[#57B4A5]'
        )}
      />
      <span className="truncate">{activity.label}</span>
    </span>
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
  onSelectAvatarMode,
  onToggleFullscreenCall,
  onToggleNightTheme,
  onToggleRain,
  onToggleVoiceOutput,
  onToggleHandsFreeCall,
  onStopPlayback,
  onStageVisibilityChange,
  onOpenCharacterStudio,
  onTriggerDream,
  onQuickUploadPhoto,
  onQuickUploadVrm,
  onResetVrmCamera,
  stageToolbarSlot = null,
  stageOverlaySlot = null
}) {
  const isDesktop = useIsDesktop(1024);
  const [mobileExpanded, setMobileExpanded] = useState(true);
  const [dockHidden, setDockHidden] = useState(false);
  const dock = useAvatarDock();
  const [isDragOver, setIsDragOver] = useState(false);
  const fileInputRef = useRef(null);
  const sectionRef = useRef(null);
  const fullscreenTriggerRef = useRef(null);
  const wasFullscreenRef = useRef(false);
  const expandRef = useRef(null);
  const activity = resolveCharacterActivity(character);
  const showsStage = isDesktop || mobileExpanded || isFullscreenCall;
  const isDocked = !isPetMode && !showsStage && !dockHidden;

  useEffect(() => {
    onStageVisibilityChange?.(isPetMode || showsStage || isDocked);
  }, [isPetMode, showsStage, isDocked, onStageVisibilityChange]);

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
      fullscreenTriggerRef.current?.focus();
    }
    wasFullscreenRef.current = Boolean(isFullscreenCall);
  }, [isFullscreenCall]);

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

  const isCallActive = callState && callState !== 'idle';

  // Transparent Electron Desktop Pet layout (?mode=pet)
  if (isPetMode) {
    return (
      <div className="relative h-screen w-screen overflow-hidden select-none">
        <div
          ref={stageMountRef}
          className="stage-canvas-host pet-drag-region h-full w-full"
        />
        <div className="pet-no-drag fixed bottom-4 left-1/2 -translate-x-1/2 flex items-center gap-2 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)]/85 backdrop-blur-md px-3 py-1.5 shadow-[var(--shadow-float)]">
          <span className="text-[12px] font-medium text-[var(--text-ink)]">
            {character?.name}
          </span>
          <button
            type="button"
            onClick={onToggleHandsFreeCall}
            className={cn(
              'tx-surface inline-flex h-7 w-7 items-center justify-center rounded-[10px] cursor-pointer',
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
          ? 'fixed inset-0 z-50 overflow-hidden bg-[var(--bg-stage)] focus:outline-none'
          : 'overflow-visible lg:overflow-hidden lg:h-full lg:w-[44%] lg:min-w-[400px] lg:max-w-[520px] lg:p-4 lg:pr-2'
      )}
    >
      <input
        ref={fileInputRef}
        type="file"
        accept="image/*,.vrm"
        className="hidden"
        onChange={handleFilePick}
      />

      {/* Gallery Stage Frame */}
      <div
        className={cn(
          'relative flex flex-col overflow-hidden bg-[var(--bg-stage)] border-[var(--border-hairline)]',
          isFullscreenCall
            ? 'h-full w-full rounded-none border-0 bg-[#121316]'
            : cn(
                'lg:h-full lg:rounded-[24px] lg:border lg:shadow-[var(--shadow-stage)]',
                'border-b lg:border-b',
                mobileExpanded ? 'h-[236px] sm:h-[280px] lg:h-full' : 'h-[56px] lg:h-full'
              ),
          isDragOver && 'ring-2 ring-[var(--accent-main)]'
        )}
      >
        {isFullscreenCall && portraitUrl && (
          <img
            src={portraitUrl}
            alt=""
            aria-hidden="true"
            className="pointer-events-none absolute inset-0 hidden h-full w-full scale-110 object-cover opacity-25 blur-3xl sm:block"
          />
        )}
        {/* Top floating controls bar */}
        <div
          className={cn(
            'absolute top-3 left-3 right-3 z-20 flex items-center justify-between gap-2 pointer-events-none',
            !mobileExpanded && !isFullscreenCall && 'top-2.5'
          )}
        >
          {isFullscreenCall ? (
            <span className="min-w-0 truncate rounded-[10px] bg-black/65 px-3 py-2 text-[13px] font-semibold text-white">
              {character?.name || '小涛'}
            </span>
          ) : (
            <div className="flex min-w-0 items-center gap-2">
              <button
                type="button"
                onClick={onOpenCharacterStudio}
                className="pointer-events-auto tx-surface inline-flex min-w-0 items-center gap-2 h-11 sm:h-9 pl-2.5 pr-3 rounded-full bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] shadow-[var(--shadow-card)] hover:bg-[var(--bg-surface)] cursor-pointer"
                title="切换或定制角色"
              >
                <span className="h-2 w-2 rounded-full bg-[var(--accent-main)] shrink-0" />
                <span className="truncate text-[13px] font-semibold text-[var(--text-ink)]">
                  {character?.name || '小涛'}
                </span>
                <Users className="h-3.5 w-3.5 text-[var(--text-muted)] shrink-0" strokeWidth={1.7} />
              </button>
              {!showsStage && (
                <div className="min-w-0 rounded-[6px] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-ink)]">
                  <ConversationStatus activity={conversationActivity} />
                </div>
              )}
            </div>
          )}

          {/* Right: Mode switcher + compact actions */}
          <div className="pointer-events-auto flex shrink-0 items-center gap-1.5">
            {showsStage && !isFullscreenCall && (
              <div
                role="tablist"
                aria-label="化身呈现模式"
                className="hidden sm:flex items-center rounded-[10px] bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] p-0.5 shadow-[var(--shadow-card)]"
              >
                {MODE_OPTIONS.map((opt) => {
                  const active = avatarMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      role="tab"
                      aria-selected={active}
                      onClick={() => onSelectAvatarMode(opt.id)}
                      className={cn(
                        'tx-surface h-7 px-2.5 rounded-[6px] text-[11.5px] font-medium cursor-pointer',
                        active
                          ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                          : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                      )}
                    >
                      {opt.label}
                    </button>
                  );
                })}
              </div>
            )}

            {/* Voice Output (Browser TTS + Synthetic Lip-Sync) toggle */}
            {showsStage && !isFullscreenCall && onToggleVoiceOutput && (
              <button
                type="button"
                data-voice-output-toggle="true"
                aria-pressed={voiceOutputEnabled}
                onClick={() => onToggleVoiceOutput(!voiceOutputEnabled)}
                title={voiceOutputEnabled ? '关闭语音朗读' : '开启语音朗读与合成口型'}
                aria-label={voiceOutputEnabled ? '关闭语音朗读' : '开启语音朗读'}
                className={cn(
                  'tx-surface inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-[10px] backdrop-blur-md border shadow-[var(--shadow-card)] cursor-pointer',
                  voiceOutputEnabled
                    ? 'border-transparent bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                    : 'border-[var(--border-hairline)] bg-[var(--bg-surface)]/86 text-[var(--text-ink)] hover:bg-[var(--bg-surface)]'
                )}
              >
                {voiceOutputEnabled ? (
                  <Volume2 className="h-3.5 w-3.5" strokeWidth={1.85} />
                ) : (
                  <VolumeX className="h-3.5 w-3.5" strokeWidth={1.8} />
                )}
              </button>
            )}

            {/* Quick single-photo / VRM upload */}
            {showsStage && !isFullscreenCall && (
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                title="上传 1 张照片秒变动态化身，或导入 .vrm 模型"
                aria-label="上传照片或 VRM 模型"
                className="tx-surface inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-[10px] bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] hover:bg-[var(--bg-surface)] cursor-pointer"
              >
                <Upload className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            )}

            {avatarMode === AVATAR_MODES.VRM_3D && showsStage && !isFullscreenCall && (
              <button
                type="button"
                onClick={onResetVrmCamera}
                title="重置 3D 视角"
                aria-label="重置 3D 视角"
                className="tx-surface inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-[10px] bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] hover:bg-[var(--bg-surface)] cursor-pointer"
              >
                <RotateCcw className="h-3.5 w-3.5" strokeWidth={1.8} />
              </button>
            )}

            {/* The same button opens and closes the existing stage. */}
            <button
              ref={fullscreenTriggerRef}
              type="button"
              onClick={() => onToggleFullscreenCall(!isFullscreenCall)}
              title={isFullscreenCall ? '退出全屏面对面' : '全屏面对面模式'}
              aria-label={isFullscreenCall ? '退出全屏面对面' : '进入全屏面对面模式'}
              className="tx-surface relative inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-[10px] bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] hover:bg-[var(--bg-surface)] cursor-pointer"
            >
              {isFullscreenCall ? (
                <Minimize2 className="h-3.5 w-3.5" strokeWidth={1.8} />
              ) : (
                <Maximize2 className="h-3.5 w-3.5" strokeWidth={1.8} />
              )}
            </button>

            {/* Mobile collapse toggle */}
            {!isFullscreenCall && (
              <button
                ref={expandRef}
                type="button"
                onClick={() => {
                  if (mobileExpanded) setDockHidden(false);
                  setMobileExpanded((v) => !v);
                }}
                aria-label={mobileExpanded ? '收起舞台' : '展开舞台'}
                aria-expanded={mobileExpanded}
                className="lg:hidden tx-surface relative inline-flex h-11 w-11 sm:h-9 sm:w-9 items-center justify-center rounded-[10px] bg-[var(--bg-surface)]/86 backdrop-blur-md border border-[var(--border-hairline)] text-[var(--text-ink)] shadow-[var(--shadow-card)] cursor-pointer"
              >
                {mobileExpanded ? (
                  <ChevronUp className="h-4 w-4" strokeWidth={1.8} />
                ) : (
                  <ChevronDown className="h-4 w-4" strokeWidth={1.8} />
                )}
              </button>
            )}
          </div>
        </div>

        {/* Live Avatar Canvas Host (always mounted so switching mobile/fullscreen never loses WebGL context) */}
        <div
          ref={dock.panelRef}
          data-avatar-dock={isDocked ? `${dock.placement.side}-${dock.placement.edge}` : undefined}
          data-avatar-dragging={isDocked && dock.dragPosition ? true : undefined}
          style={isDocked ? dock.dragPosition ?? undefined : undefined}
          className={isDocked
            ? 'avatar-dock fixed z-30 flex flex-col overflow-hidden rounded-[16px] border border-[var(--border-strong)] bg-[var(--bg-stage)] shadow-[var(--shadow-stage)]'
            : cn('relative flex min-h-0 w-full flex-1 items-center justify-center', !showsStage && 'invisible pointer-events-none')}
        >
          <div
            ref={stageMountRef}
            className={cn(
              'stage-canvas-host h-full w-full',
              isFullscreenCall && 'max-w-[900px] mx-auto shadow-2xl'
            )}
          />

          {isDocked && (
            <div className="flex shrink-0 justify-between bg-[var(--bg-surface)] text-[var(--text-ink)]">
              <button
                type="button"
                aria-label="移动头像小窗"
                title="拖动，或用方向键停靠"
                {...dock.handleProps}
                className="inline-flex size-11 touch-none cursor-grab items-center justify-center rounded-[10px] hover:bg-[var(--bg-subtle)] active:cursor-grabbing"
              >
                <Move className="size-4" strokeWidth={1.7} />
              </button>
              <button
                type="button"
                aria-label="隐藏头像小窗"
                onClick={() => {
                  setDockHidden(true);
                  expandRef.current?.focus();
                }}
                className="inline-flex size-11 items-center justify-center rounded-[10px] hover:bg-[var(--bg-subtle)]"
              >
                <X className="size-4" strokeWidth={1.7} />
              </button>
            </div>
          )}

          {/* Subtle gradient scrim ONLY at bottom edge for clean caption contrast */}
          {showsStage && <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 bottom-0 h-36 bg-gradient-to-t from-black/52 via-black/18 to-transparent"
          />}

          {/* Drag-over drop hint */}
          {showsStage && isDragOver && (
            <div className="pointer-events-none absolute inset-4 z-30 flex flex-col items-center justify-center rounded-[24px] border-2 border-dashed border-[var(--accent-main)] bg-[var(--bg-surface)]/88 backdrop-blur-sm">
              <Box className="h-7 w-7 text-[var(--accent-main)] mb-2" strokeWidth={1.7} />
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
              className="pointer-events-none absolute top-14 left-3 right-3 z-20 flex flex-col gap-2 max-w-[380px]"
            >
              {stageOverlaySlot}
            </div>
          )}
        </div>

        {/* Bottom overlay: Fullscreen Call controls OR Everyday Living Room status bar */}
        {isFullscreenCall ? (
          <div className="pointer-events-none absolute inset-x-0 bottom-0 z-20 px-4 pb-[max(2rem,env(safe-area-inset-bottom))] pt-6 flex flex-col items-center gap-3">
            <div className="rounded-[6px] bg-black/65 px-2.5 py-1 text-[12px] text-white">
              <ConversationStatus activity={conversationActivity} />
            </div>
            {liveSubtitle && (
              <div
                data-call-subtitle
                tabIndex={0}
                className="pointer-events-auto clean-scroll max-h-[22dvh] max-w-xl overflow-y-auto whitespace-pre-wrap break-words [overflow-wrap:anywhere] rounded-[16px] bg-black/65 backdrop-blur-md px-5 py-3 text-center text-[15px] leading-relaxed text-white shadow-lg"
              >
                {liveSubtitle}
              </div>
            )}

            <div className="pointer-events-auto flex flex-wrap items-center justify-center gap-2 sm:gap-3">
              <button
                type="button"
                onClick={onToggleHandsFreeCall}
                className={cn(
                  'tx-surface inline-flex items-center gap-2 h-12 px-6 rounded-[10px] text-[14px] font-medium shadow-lg cursor-pointer',
                  isCallActive
                    ? 'bg-[var(--danger-main)] text-[var(--danger-ink)]'
                    : 'bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                )}
              >
                {isCallActive ? (
                  <>
                    <PhoneOff className="h-4 w-4" strokeWidth={1.8} />
                    结束通话
                  </>
                ) : (
                  <>
                    <Phone className="h-4 w-4" strokeWidth={1.8} />
                    开启免提语音
                  </>
                )}
              </button>

              {onToggleVoiceOutput && (
                <button
                  type="button"
                  aria-pressed={voiceOutputEnabled}
                  onClick={() => onToggleVoiceOutput(!voiceOutputEnabled)}
                  className={cn(
                    'tx-surface inline-flex items-center gap-1.5 h-12 px-4 rounded-[10px] text-[14px] font-medium shadow-lg cursor-pointer',
                    voiceOutputEnabled
                      ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
                      : 'bg-white/18 text-white hover:bg-white/28'
                  )}
                >
                  {voiceOutputEnabled ? (
                    <Volume2 className="h-4 w-4" strokeWidth={1.8} />
                  ) : (
                    <VolumeX className="h-4 w-4" strokeWidth={1.8} />
                  )}
                  {voiceOutputEnabled ? '朗读开' : '朗读关'}
                </button>
              )}

              {canInterrupt && (
                <button
                  type="button"
                  onClick={onStopPlayback}
                  className="tx-surface inline-flex items-center gap-1.5 h-12 px-4 rounded-[10px] bg-[var(--danger-main)] text-[var(--danger-ink)] text-[14px] font-medium shadow-lg cursor-pointer"
                >
                  <Square className="h-3.5 w-3.5 fill-current" />
                  打断
                </button>
              )}
            </div>
          </div>
        ) : (
          showsStage && (
            <div className="absolute inset-x-3 bottom-3 z-20 flex flex-col gap-2">
              <div className="flex min-w-0 items-center justify-between gap-2 sm:hidden">
                <div className="flex shrink-0 items-center gap-1 rounded-[10px] bg-black/60 backdrop-blur-md p-0.5">
                  {MODE_OPTIONS.map((opt) => {
                    const active = avatarMode === opt.id;
                    return (
                      <button
                        key={opt.id}
                        type="button"
                        onClick={() => onSelectAvatarMode(opt.id)}
                        className={cn(
                          "tx-surface relative after:content-[''] after:absolute after:-inset-y-2 after:inset-x-0 h-7 min-w-11 px-2.5 rounded-[6px] text-[11px] font-medium cursor-pointer",
                          active ? 'bg-white text-[#181A1E]' : 'text-white'
                        )}
                      >
                        {opt.label}
                      </button>
                    );
                  })}
                </div>
                <div className="flex min-w-0 rounded-[6px] bg-black/65 px-2.5 py-1 text-[12px] text-white">
                  <ConversationStatus activity={conversationActivity} />
                </div>
              </div>

              {/* Character living-room status + calm stage utility controls */}
              <div className="flex items-center justify-center gap-2 rounded-[16px] bg-black/65 backdrop-blur-md px-2 py-2 text-white sm:justify-between sm:px-3">
                <div className="hidden min-w-0 flex-1 sm:block">
                  <div className="flex items-center gap-1.5 whitespace-nowrap truncate text-[11.5px] text-white/85">
                    <span className="rounded-[6px] bg-white/14 px-1.5 py-0.5 text-[10.5px] font-medium text-white shrink-0">
                      {String(activity.periodLabel || '').split('/')[0].trim()}
                    </span>
                    <ConversationStatus activity={conversationActivity} />
                  </div>
                  <p className="mt-0.5 truncate text-[12px] sm:text-[12.5px] text-white/92">
                    {activity.activity}
                  </p>
                </div>

                <div className="flex items-center gap-1 shrink-0">
                  {/* Dynamic Plugin Slot: stage_toolbar */}
                  {stageToolbarSlot && (
                    <div
                      data-slot-host="stage_toolbar"
                      className="flex items-center gap-1 pr-1 mr-0.5 border-r border-white/15"
                    >
                      {stageToolbarSlot}
                    </div>
                  )}

                  <button
                    type="button"
                    onClick={onTriggerDream}
                    disabled={dreamRunning}
                    title="让 TA 睡一觉，运行 Dreaming 睡眠记忆巩固"
                    aria-label="睡眠记忆巩固"
                    className="tx-surface inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] bg-white/14 text-white hover:bg-white/24 disabled:opacity-50 cursor-pointer"
                  >
                    <Sparkles
                      className={cn('h-3.5 w-3.5', dreamRunning && 'animate-pulse')}
                      strokeWidth={1.8}
                    />
                  </button>

                  <button
                    type="button"
                    onClick={onToggleHandsFreeCall}
                    title={isCallActive ? '关闭免提语音通话' : '开启免提语音通话'}
                    aria-label="免提语音通话"
                    className={cn(
                      'tx-surface inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] cursor-pointer',
                      isCallActive
                        ? 'bg-[var(--danger-main)] text-[var(--danger-ink)]'
                        : 'bg-white/14 text-white hover:bg-white/24'
                    )}
                  >
                    {isCallActive ? (
                      <PhoneOff className="h-3.5 w-3.5" strokeWidth={1.8} />
                    ) : (
                      <Phone className="h-3.5 w-3.5" strokeWidth={1.8} />
                    )}
                  </button>

                  <button
                    type="button"
                    onClick={onToggleRain}
                    title={rainEnabled ? '关闭窗外雨声' : '开启窗外雨声氛围'}
                    aria-label="切换窗外雨声"
                    className={cn(
                      'tx-surface inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] cursor-pointer',
                      rainEnabled
                        ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
                        : 'bg-white/14 text-white hover:bg-white/24'
                    )}
                  >
                    <CloudRain className="h-3.5 w-3.5" strokeWidth={1.8} />
                  </button>

                  <button
                    type="button"
                    onClick={onToggleNightTheme}
                    title={nightTheme ? '切回日间居室画布' : '切换深色伴眠画布'}
                    aria-label="切换日夜画布"
                    className="tx-surface inline-flex h-11 w-11 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] bg-white/14 text-white hover:bg-white/24 cursor-pointer"
                  >
                    {nightTheme ? (
                      <Sun className="h-3.5 w-3.5" strokeWidth={1.8} />
                    ) : (
                      <Moon className="h-3.5 w-3.5" strokeWidth={1.8} />
                    )}
                  </button>
                </div>
              </div>
            </div>
          )
        )}
      </div>

      {/* Dynamic Plugin Slot: stage_overlay (Mobile docked strip below stage — zero collision!) */}
      {dockOverlayBelowStage && stageOverlaySlot && (
        <div
          data-slot-host="stage_overlay"
          className="lg:hidden shrink-0 px-3 py-2 bg-[var(--bg-canvas)] border-b border-[var(--border-hairline)] flex flex-col gap-2 max-h-[38dvh] overflow-y-auto clean-scroll empty:hidden"
        >
          {stageOverlaySlot}
        </div>
      )}
    </section>
  );
}
