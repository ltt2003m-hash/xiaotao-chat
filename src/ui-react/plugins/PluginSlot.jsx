import React, { Component, useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import {
  Check,
  CheckCircle2,
  CloudRain,
  Eye,
  EyeOff,
  Lock,
  Monitor,
  MonitorOff,
  MoonStar,
  Pause,
  Play,
  ShieldCheck,
  Sparkles,
  Square,
  Timer,
  Volume2,
  VolumeX,
  X
} from 'lucide-react';
import { PLUGIN_SLOTS } from '../../core/pluginRegistry.js';
import {
  WATCH_TOGETHER_PLUGIN_ID,
  FOCUS_POMODORO_PLUGIN_ID,
  LATE_NIGHT_SLEEP_PLUGIN_ID,
  POMODORO_PRESETS,
  SLEEP_PRESETS
} from '../../plugins/index.js';
import { PROACTIVE_COOLDOWN_PRESETS_MS } from '../../plugins/watchTogetherPlugin.js';
import { cn } from '../lib/cn.js';

/**
 * React Error Boundary that isolates any plugin slot UI error so a faulty plugin
 * can never crash StagePanel, TimelineChat, or PluginDockDrawer.
 */
export class PluginSlotErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { hasError: false };
  }

  static getDerivedStateFromError() {
    return { hasError: true };
  }

  componentDidCatch() {
    // Intentionally isolated; host UI stays unaffected.
  }

  render() {
    if (this.state.hasError) {
      return null;
    }
    return this.props.children;
  }
}

// ---------------------------------------------------------------------------
// 1. Watch-Together Plugin UI Renderers
// ---------------------------------------------------------------------------

function useProactiveCooldownSec(wt) {
  const [nowTs, setNowTs] = useState(() => Date.now());
  const cooldownMs = wt?.proactiveCooldownMs || 60000;
  const targetEndAt =
    wt?.proactiveEnabled && wt?.lastProactiveAt && !wt?.proactiveMuted
      ? wt.lastProactiveAt + cooldownMs
      : 0;
  const shouldTick = Boolean(targetEndAt && targetEndAt > nowTs);

  useEffect(() => {
    if (!targetEndAt) return undefined;
    const current = Date.now();
    setNowTs(current);
    if (current >= targetEndAt) return undefined;
    const timer = setInterval(() => {
      const ts = Date.now();
      setNowTs(ts);
      if (ts >= targetEndAt) {
        clearInterval(timer);
      }
    }, 1000);
    return () => clearInterval(timer);
  }, [targetEndAt]);

  if (!shouldTick) return 0;
  return Math.ceil(Math.max(0, targetEndAt - nowTs) / 1000);
}

function WatchTogetherStageToolbar({ ctx }) {
  const wt = ctx.watchTogetherState;
  const active = Boolean(wt?.active);

  return (
    <button
      type="button"
      data-plugin-slot="stage_toolbar"
      data-plugin-id={WATCH_TOGETHER_PLUGIN_ID}
      onClick={() => {
        if (active) {
          ctx.onStopWatchTogether?.();
        } else {
          ctx.onStartWatchTogether?.();
        }
      }}
      title={active ? '一键停止陪我看屏幕共享（立即清除画面缓存）' : '开启陪我看屏幕共感'}
      aria-label={active ? '停止陪我看屏幕共享' : '开启陪我看屏幕共感'}
      aria-pressed={active}
      className={cn(
        "tx-surface relative after:content-[''] after:absolute after:-inset-2 sm:after:inset-0 inline-flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] cursor-pointer",
        active
          ? 'bg-[var(--danger-main)] text-[var(--danger-ink)] hover:opacity-90'
          : 'bg-white/14 text-white hover:bg-white/24'
      )}
    >
      {active ? (
        <MonitorOff className="h-3.5 w-3.5" strokeWidth={1.85} />
      ) : (
        <Monitor className="h-3.5 w-3.5" strokeWidth={1.8} />
      )}
    </button>
  );
}

function WatchTogetherStageOverlay({ ctx }) {
  const wt = ctx.watchTogetherState;
  const cooldownSec = useProactiveCooldownSec(wt);
  if (!wt?.active) return null;
  const diffPct = Math.round((wt.lastDiffRatio || 0) * 100);

  return (
    <motion.div
      data-plugin-slot="stage_overlay"
      data-plugin-id={WATCH_TOGETHER_PLUGIN_ID}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      className="pointer-events-auto flex flex-wrap items-center justify-between gap-2 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/92 backdrop-blur-md px-3 py-2 shadow-[var(--shadow-float)]"
    >
      <div className="flex items-center gap-2 min-w-0">
        <span
          className={cn(
            'h-2 w-2 rounded-full shrink-0',
            wt.paused ? 'bg-[var(--text-muted)]' : 'bg-[var(--danger-main)] animate-pulse'
          )}
        />
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-1.5 text-[12px] font-semibold text-[var(--text-ink)]">
            <span>{wt.paused ? '陪我看已暂停' : '陪我看共享中'}</span>
            <span className="tabular-nums rounded-[6px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
              变化 {diffPct}% / 已抽 {wt.framesAccepted} 帧
            </span>
            {wt.proactiveEnabled && (
              <span
                data-proactive-status-badge="true"
                className={cn(
                  'tabular-nums rounded-[6px] px-1.5 py-0.5 text-[10.5px] font-medium',
                  wt.proactiveMuted
                    ? 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                    : 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
                )}
              >
                {wt.proactiveMuted
                  ? '搭话已静音'
                  : cooldownSec > 0
                    ? `冷却 ${cooldownSec}s`
                    : '轻声搭话'}
              </span>
            )}
          </div>
          <p className="truncate text-[11px] text-[var(--text-muted)]">
            像素差分节流，仅本轮记忆外单帧可见
          </p>
        </div>
      </div>

      <div className="flex items-center gap-2 sm:gap-1 shrink-0">
        {wt.proactiveEnabled && (
          <button
            type="button"
            onClick={() => ctx.onToggleWatchTogetherProactiveMute?.(!wt.proactiveMuted)}
            aria-label={wt.proactiveMuted ? '恢复主动轻声搭话' : '一键静音主动搭话'}
            aria-pressed={Boolean(wt.proactiveMuted)}
            title={wt.proactiveMuted ? '恢复主动轻声搭话' : '一键静音主动搭话（保留共享）'}
            className={cn(
              "tx-surface relative after:content-[''] after:absolute after:-inset-2 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] border cursor-pointer",
              wt.proactiveMuted
                ? 'border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                : 'border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--accent-main)] hover:bg-[var(--bg-subtle)]'
            )}
          >
            {wt.proactiveMuted ? (
              <VolumeX className="h-3.5 w-3.5" strokeWidth={1.8} />
            ) : (
              <Volume2 className="h-3.5 w-3.5" strokeWidth={1.8} />
            )}
          </button>
        )}
        <button
          type="button"
          onClick={() => (wt.paused ? ctx.onResumeWatchTogether?.() : ctx.onPauseWatchTogether?.())}
          aria-label={wt.paused ? '恢复画面采样' : '暂停画面采样'}
          title={wt.paused ? '恢复采样' : '暂停并清空缓存帧'}
          className="tx-surface relative after:content-[''] after:absolute after:-inset-2 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          {wt.paused ? (
            <Eye className="h-3.5 w-3.5" strokeWidth={1.8} />
          ) : (
            <EyeOff className="h-3.5 w-3.5" strokeWidth={1.8} />
          )}
        </button>
        <button
          type="button"
          onClick={() => ctx.onStopWatchTogether?.()}
          className="tx-surface relative after:content-[''] after:absolute after:-inset-y-2 after:inset-x-0 sm:after:inset-0 inline-flex h-8 sm:h-7 items-center gap-1 px-2.5 rounded-[10px] bg-[var(--danger-main)] text-[var(--danger-ink)] text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
        >
          <Square className="h-2.5 w-2.5 fill-current" />
          停止共享
        </button>
      </div>
    </motion.div>
  );
}

function WatchTogetherDrawerTab({ ctx }) {
  const wt = ctx.watchTogetherState || {};
  const visionReady = Boolean(ctx.visionReady);
  const cooldownSec = useProactiveCooldownSec(wt);
  const intervalOptions = [
    { label: '5 秒', ms: 5000 },
    { label: '8 秒', ms: 8000 },
    { label: '15 秒', ms: 15000 }
  ];
  const diffOptions = [
    { label: '灵敏 5%', val: 0.05 },
    { label: '均衡 8%', val: 0.08 },
    { label: '省流 15%', val: 0.15 }
  ];
  const proactiveActive = Boolean(wt.proactiveEnabled && visionReady);

  return (
    <div className="space-y-4" data-plugin-slot="drawer_tab" data-plugin-id={WATCH_TOGETHER_PLUGIN_ID}>
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h4 className="text-[14px] font-semibold text-[var(--text-ink)]">陪我看屏幕共感</h4>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
              本地 64×36 像素差分比对，静态页面自动跳过抽帧；仅在画面显著变化后，随你的下一句聊天附带单帧视角。
            </p>
          </div>
          <span
            className={cn(
              'shrink-0 rounded-[6px] px-2 py-0.5 text-[11px] font-medium',
              wt.active
                ? 'bg-[var(--danger-soft)] text-[var(--danger-main)]'
                : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
            )}
          >
            {wt.active ? (wt.paused ? '已暂停' : '共享中') : '未开启'}
          </span>
        </div>

        <div className="flex flex-wrap gap-2">
          {wt.active ? (
            <>
              <button
                type="button"
                onClick={() => (wt.paused ? ctx.onResumeWatchTogether?.() : ctx.onPauseWatchTogether?.())}
                className="tx-surface inline-flex h-9 items-center gap-1.5 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                {wt.paused ? <Eye className="h-3.5 w-3.5" /> : <EyeOff className="h-3.5 w-3.5" />}
                {wt.paused ? '恢复采样' : '隐私暂停'}
              </button>
              <button
                type="button"
                onClick={() => ctx.onStopWatchTogether?.()}
                className="tx-surface inline-flex h-9 items-center gap-1.5 px-3.5 rounded-[10px] bg-[var(--danger-main)] text-[var(--danger-ink)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
              >
                <MonitorOff className="h-3.5 w-3.5" />
                一键停止共享
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => ctx.onStartWatchTogether?.()}
              className="tx-surface inline-flex h-9 items-center gap-1.5 px-4 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12.5px] font-medium hover:opacity-90 cursor-pointer"
            >
              <Monitor className="h-3.5 w-3.5" />
              选择窗口开始陪看
            </button>
          )}
        </div>
      </div>

      {/* P0 #2 Proactive Screen Commentary Opt-in Card */}
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-3">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <h5 className="text-[13px] font-semibold text-[var(--text-ink)]">画面大变化主动搭话</h5>
              <span className="rounded-[6px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                轻声搭话
              </span>
            </div>
            <p className="mt-1 text-[12px] leading-relaxed text-[var(--text-muted)]">
              仅在画面明显切换并稳定后轻声吐槽一句；你正在打字、播放语音或冷却期内自动沉默，绝不刷屏。
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={proactiveActive}
            aria-label="画面大变化主动搭话开关"
            disabled={!visionReady}
            data-proactive-toggle="true"
            title={visionReady ? '开启或关闭画面大变化主动轻声搭话' : '需先配置视觉模型后才可开启'}
            onClick={() => ctx.onToggleWatchTogetherProactive?.(!wt.proactiveEnabled)}
            className={cn(
              'tx-surface shrink-0 h-8 px-3 rounded-[10px] text-[12px] font-medium',
              !visionReady
                ? 'border border-[var(--border-hairline)] bg-[var(--bg-subtle)] text-[var(--text-muted)] opacity-70 cursor-not-allowed'
                : proactiveActive
                  ? 'bg-[var(--text-ink)] text-[var(--bg-surface)] cursor-pointer'
                  : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer'
            )}
          >
            {proactiveActive ? '已开启' : '未开启'}
          </button>
        </div>

        {!visionReady ? (
          <div
            data-proactive-vision-lock="true"
            className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2"
          >
            <div className="flex items-center gap-2 min-w-0 text-[12px] text-[var(--text-muted)]">
              <Lock className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" strokeWidth={1.8} />
              <span>需先配置视觉模型后才可开启主动搭话</span>
            </div>
            <button
              type="button"
              onClick={() => ctx.onOpenVisionSettings?.()}
              className="tx-surface shrink-0 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent-main)] px-2.5 h-7 text-[12px] font-medium hover:opacity-85 cursor-pointer"
            >
              去配置视觉模型
            </button>
          </div>
        ) : (
          <div className="space-y-3 pt-1 border-t border-[var(--border-hairline)]">
            <div>
              <div className="text-[12px] font-medium text-[var(--text-ink)]">主动搭话冷却间隔</div>
              <div className="mt-1.5 flex flex-wrap gap-1.5">
                {PROACTIVE_COOLDOWN_PRESETS_MS.map((ms) => {
                  const sec = Math.round(ms / 1000);
                  const selected = (wt.proactiveCooldownMs || 60000) === ms;
                  return (
                    <button
                      key={ms}
                      type="button"
                      onClick={() => ctx.onSetWatchTogetherProactiveCooldown?.(ms)}
                      className={cn(
                        'tx-surface tabular-nums h-8 px-3 rounded-[10px] text-[12px] font-medium cursor-pointer',
                        selected
                          ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                          : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                      )}
                    >
                      {sec} 秒
                    </button>
                  );
                })}
              </div>
            </div>

            {wt.proactiveEnabled && (
              <div className="rounded-[10px] bg-[var(--bg-canvas)] px-3 py-2.5 flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2 text-[11.5px] text-[var(--text-muted)] tabular-nums">
                  <span>
                    10 分钟配额 {wt.proactiveCount10Min || 0}/{wt.proactiveMaxPer10Min || 4}
                  </span>
                  <span className="rounded-[6px] bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11px] text-[var(--text-ink)]">
                    {wt.proactiveMuted
                      ? '已静音'
                      : cooldownSec > 0
                        ? `冷却 ${cooldownSec}s`
                        : '轻声搭话待命'}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={() => ctx.onToggleWatchTogetherProactiveMute?.(!wt.proactiveMuted)}
                  className="tx-surface inline-flex h-7 items-center gap-1 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                >
                  {wt.proactiveMuted ? (
                    <>
                      <Volume2 className="h-3.5 w-3.5" strokeWidth={1.8} />
                      恢复搭话
                    </>
                  ) : (
                    <>
                      <VolumeX className="h-3.5 w-3.5" strokeWidth={1.8} />
                      静音搭话
                    </>
                  )}
                </button>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Throttle & Diff Configuration */}
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-3.5">
        <div>
          <div className="text-[12.5px] font-semibold text-[var(--text-ink)]">最小抽帧节流间隔</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {intervalOptions.map((opt) => {
              const selected = wt.minIntervalMs === opt.ms;
              return (
                <button
                  key={opt.ms}
                  type="button"
                  onClick={() => ctx.onConfigureWatchTogether?.({ minIntervalMs: opt.ms })}
                  className={cn(
                    'tx-surface h-8 px-3 rounded-[10px] text-[12px] font-medium cursor-pointer',
                    selected
                      ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                      : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div>
          <div className="text-[12.5px] font-semibold text-[var(--text-ink)]">像素差分触发阈值</div>
          <div className="mt-2 flex flex-wrap gap-1.5">
            {diffOptions.map((opt) => {
              const selected = Math.abs((wt.diffThreshold || 0.08) - opt.val) < 0.005;
              return (
                <button
                  key={opt.val}
                  type="button"
                  onClick={() => ctx.onConfigureWatchTogether?.({ diffThreshold: opt.val })}
                  className={cn(
                    'tx-surface h-8 px-3 rounded-[10px] text-[12px] font-medium cursor-pointer',
                    selected
                      ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                      : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {opt.label}
                </button>
              );
            })}
          </div>
        </div>

        <div className="grid grid-cols-3 gap-2 pt-1">
          <div className="rounded-[10px] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">已同步帧</div>
            <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[var(--text-ink)]">
              {wt.framesAccepted || 0}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">跳过静帧</div>
            <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[var(--text-ink)]">
              {wt.framesSkippedStatic || 0}
            </div>
          </div>
          <div className="rounded-[10px] bg-[var(--bg-canvas)] px-3 py-2">
            <div className="text-[11px] text-[var(--text-muted)]">节流拦截</div>
            <div className="tabular-nums mt-0.5 text-[15px] font-semibold text-[var(--text-ink)]">
              {wt.framesSkippedThrottled || 0}
            </div>
          </div>
        </div>
      </div>

      {/* Privacy Notice */}
      <div className="rounded-[16px] border border-[var(--safety-border)] bg-[var(--safety-bg)] px-3.5 py-3 flex items-start gap-2.5">
        <ShieldCheck className="h-4 w-4 text-[var(--accent-main)] mt-0.5 shrink-0" strokeWidth={1.8} />
        <p className="text-[12px] leading-relaxed text-[var(--text-ink)]">
          画面仅驻留浏览器临时内存，绝不写入 Hermes 记忆库或导出档案；点击「隐私暂停」或「停止共享」后立即清空缓存并切断系统录屏轨道。
        </p>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 2. Focus Pomodoro Plugin UI Renderers
// ---------------------------------------------------------------------------

function FocusPomodoroComposerDock({ ctx }) {
  const pomo = ctx.pomodoroState;
  const [popoverOpen, setPopoverOpen] = useState(false);
  const [taskDraft, setTaskDraft] = useState(pomo?.taskLabel || '');
  const dockWrapRef = useRef(null);
  const triggerRef = useRef(null);

  const isRunning = pomo?.phase === 'running' || pomo?.phase === 'paused';
  const isReview = pomo?.phase === 'awaiting_review';

  useEffect(() => {
    if (!popoverOpen) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        setPopoverOpen(false);
        triggerRef.current?.focus?.();
      }
    };
    const onPointerDown = (e) => {
      if (dockWrapRef.current && !dockWrapRef.current.contains(e.target)) {
        setPopoverOpen(false);
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [popoverOpen]);

  return (
    <div
      ref={dockWrapRef}
      className="relative"
      data-plugin-slot="composer_dock"
      data-plugin-id={FOCUS_POMODORO_PLUGIN_ID}
    >
      <button
        ref={triggerRef}
        type="button"
        onClick={() => {
          if (isRunning || isReview) {
            ctx.onOpenPluginTab?.(FOCUS_POMODORO_PLUGIN_ID);
          } else {
            setPopoverOpen((v) => !v);
          }
        }}
        title={isRunning ? '查看专注番茄钟进度' : '开启 25/50 分钟专注番茄钟'}
        aria-label={isRunning ? `专注番茄钟剩余 ${pomo.formattedRemaining}` : '开启专注番茄钟'}
        aria-expanded={!isRunning && !isReview ? popoverOpen : undefined}
        aria-haspopup={!isRunning && !isReview ? 'dialog' : undefined}
        className={cn(
          'tx-surface inline-flex h-9 items-center justify-center rounded-[10px] cursor-pointer',
          isRunning
            ? 'w-9 sm:w-auto sm:gap-1.5 sm:px-2.5 bg-[var(--accent-soft)] text-[var(--accent-main)] font-medium'
            : isReview
              ? 'w-9 sm:w-auto sm:gap-1.5 sm:px-2.5 bg-[var(--accent-main)] text-[var(--accent-ink)] font-medium'
              : popoverOpen
                ? 'w-9 bg-[var(--accent-soft)] text-[var(--accent-main)]'
                : 'w-9 text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)]'
        )}
      >
        <Timer className="h-4 w-4 shrink-0" strokeWidth={1.8} />
        {isRunning && (
          <span className="hidden sm:inline tabular-nums text-[12px]">{pomo.formattedRemaining}</span>
        )}
        {isReview && <span className="hidden sm:inline text-[12px]">待验收</span>}
      </button>

      <AnimatePresence>
        {popoverOpen && !isRunning && !isReview && (
          <motion.div
            role="dialog"
            aria-label="专注番茄钟快捷菜单"
            initial={{ opacity: 0, y: 6 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: 6 }}
            transition={{ duration: 0.14 }}
            className="absolute bottom-full left-0 mb-2 z-30 w-[264px] rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3 shadow-[var(--shadow-float)] space-y-2.5"
          >
            <div className="flex items-center justify-between">
              <span className="text-[12.5px] font-semibold text-[var(--text-ink)]">专注番茄钟搭子</span>
              <button
                type="button"
                onClick={() => setPopoverOpen(false)}
                aria-label="关闭番茄钟快捷菜单"
                className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            <input
              type="text"
              value={taskDraft}
              onChange={(e) => setTaskDraft(e.target.value)}
              placeholder="这一轮想完成什么（选填）"
              className="w-full h-8 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-ink)] placeholder:text-[var(--text-muted)]/75"
            />
            <div className="grid grid-cols-2 gap-1.5">
              {POMODORO_PRESETS.map((min) => (
                <button
                  key={min}
                  type="button"
                  onClick={() => {
                    ctx.onStartPomodoro?.({ minutes: min, taskLabel: taskDraft });
                    setPopoverOpen(false);
                  }}
                  className="tx-surface h-8 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer tabular-nums"
                >
                  开始 {min} 分钟
                </button>
              ))}
            </div>
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
}

function FocusPomodoroStageOverlay({ ctx }) {
  const pomo = ctx.pomodoroState;
  const [outcome, setOutcome] = useState('completed');
  const [note, setNote] = useState('');

  if (!pomo || pomo.phase === 'idle') return null;

  if (pomo.phase === 'awaiting_review') {
    return (
      <motion.div
        data-plugin-slot="stage_overlay"
        data-plugin-id={FOCUS_POMODORO_PLUGIN_ID}
        initial={{ opacity: 0, y: -8 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -8 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        className="pointer-events-auto rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/95 backdrop-blur-md p-3.5 shadow-[var(--shadow-float)] space-y-2.5"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-[13px] font-semibold text-[var(--text-ink)]">
            <CheckCircle2 className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.9} />
            <span className="tabular-nums">{pomo.presetMinutes} 分钟专注完成，来验收一下吧</span>
          </div>
          <button
            type="button"
            onClick={() => ctx.onCancelPomodoro?.()}
            aria-label="跳过本次验收"
            className="text-[var(--text-muted)] hover:text-[var(--text-ink)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <button
            type="button"
            onClick={() => setOutcome('completed')}
            className={cn(
              'tx-surface flex-1 h-8 rounded-[10px] text-[12px] font-medium cursor-pointer',
              outcome === 'completed'
                ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
                : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
            )}
          >
            顺利完成
          </button>
          <button
            type="button"
            onClick={() => setOutcome('partial')}
            className={cn(
              'tx-surface flex-1 h-8 rounded-[10px] text-[12px] font-medium cursor-pointer',
              outcome === 'partial'
                ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
                : 'border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-muted)]'
            )}
          >
            推进大半
          </button>
        </div>

        <div className="flex items-center gap-1.5">
          <input
            type="text"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="记一句此刻小收获（将同步至梦境整理）"
            className="flex-1 min-w-0 h-8 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[12px] text-[var(--text-ink)]"
          />
          <button
            type="button"
            onClick={() => {
              ctx.onSubmitPomodoroReview?.({ outcome, note });
              setNote('');
            }}
            className="tx-surface shrink-0 inline-flex h-8 items-center gap-1 px-3 rounded-[10px] bg-[var(--text-ink)] text-[var(--bg-surface)] text-[12px] font-medium hover:opacity-90 cursor-pointer"
          >
            <Check className="h-3.5 w-3.5" />
            验收
          </button>
        </div>
      </motion.div>
    );
  }

  const progressScale = Math.max(0, Math.min(1, pomo.progress || 0));
  const paused = pomo.phase === 'paused';

  return (
    <motion.div
      data-plugin-slot="stage_overlay"
      data-plugin-id={FOCUS_POMODORO_PLUGIN_ID}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      className="pointer-events-auto overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/92 backdrop-blur-md shadow-[var(--shadow-float)]"
    >
      <div className="flex items-center justify-between gap-2.5 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <Timer className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.85} />
          <span className="tabular-nums text-[15px] font-semibold tracking-tight text-[var(--text-ink)]">
            {pomo.formattedRemaining}
          </span>
          <span className="truncate text-[12px] text-[var(--text-muted)]">
            {pomo.taskLabel || `${pomo.presetMinutes} 分钟静音陪伴`}
          </span>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-1 shrink-0">
          <button
            type="button"
            onClick={() => (paused ? ctx.onResumePomodoro?.() : ctx.onPausePomodoro?.())}
            aria-label={paused ? '继续番茄钟' : '暂停番茄钟'}
            className="tx-surface relative after:content-[''] after:absolute after:-inset-2 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            {paused ? <Play className="h-3 w-3" /> : <Pause className="h-3 w-3" />}
          </button>
          <button
            type="button"
            onClick={() => ctx.onFinishPomodoroEarly?.()}
            aria-label="提前完成并验收"
            title="提前结束并进入验收"
            className="tx-surface relative after:content-[''] after:absolute after:-inset-y-2 after:inset-x-0 sm:after:inset-0 inline-flex h-8 sm:h-7 min-w-[44px] sm:min-w-0 justify-center px-2 items-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent-main)] text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
          >
            验收
          </button>
          <button
            type="button"
            onClick={() => ctx.onCancelPomodoro?.()}
            aria-label="取消本次专注"
            className="tx-surface relative after:content-[''] after:absolute after:-inset-1.5 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      {/* Subtle celadon hairline progress bar (GPU scaleX) */}
      <div className="h-[2.5px] w-full overflow-hidden bg-[var(--bg-subtle)]">
        <div
          className="h-full w-full origin-left bg-[var(--accent-main)] tx-transform"
          style={{ transform: `scaleX(${progressScale})` }}
        />
      </div>
    </motion.div>
  );
}

function FocusPomodoroDrawerTab({ ctx }) {
  const pomo = ctx.pomodoroState || {};
  const [taskInput, setTaskInput] = useState(pomo.taskLabel || '');
  const sessions = Array.isArray(pomo.completedSessions) ? pomo.completedSessions : [];
  const pendingCount = sessions.filter((s) => !s.consolidatedInDream).length;
  const totalMinutes = sessions.reduce((acc, s) => acc + (Number(s.minutes) || 0), 0);

  return (
    <div className="space-y-4" data-plugin-slot="drawer_tab" data-plugin-id={FOCUS_POMODORO_PLUGIN_ID}>
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
        <div className="flex items-center justify-between">
          <div>
            <h4 className="text-[14px] font-semibold text-[var(--text-ink)]">专注番茄钟搭子</h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              25 或 50 分钟静音陪伴，结束验收后自动挂入 Dreaming 睡眠记忆整理。
            </p>
          </div>
          <span className="tabular-nums text-[18px] font-semibold text-[var(--accent-main)]">
            {pomo.formattedRemaining || '25:00'}
          </span>
        </div>

        <input
          type="text"
          value={taskInput}
          onChange={(e) => {
            setTaskInput(e.target.value);
            ctx.onSetPomodoroTask?.(e.target.value);
          }}
          placeholder="当前专注小目标（例如：写完方案、整理笔记）"
          className="w-full h-9 px-3 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[13px] text-[var(--text-ink)]"
        />

        <div className="flex flex-wrap gap-2">
          {POMODORO_PRESETS.map((min) => (
            <button
              key={min}
              type="button"
              onClick={() => ctx.onStartPomodoro?.({ minutes: min, taskLabel: taskInput })}
              className={cn(
                'tx-surface h-9 px-4 rounded-[10px] text-[12.5px] font-medium tabular-nums cursor-pointer',
                pomo.phase === 'running' && pomo.presetMinutes === min
                  ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                  : 'bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
              )}
            >
              开启 {min} 分钟专注
            </button>
          ))}
          {(pomo.phase === 'running' || pomo.phase === 'paused') && (
            <button
              type="button"
              onClick={() => ctx.onFinishPomodoroEarly?.()}
              className="tx-surface h-9 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
            >
              提前验收
            </button>
          )}
        </div>
      </div>

      {/* Achievements & Dreaming Hook Status */}
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <div className="text-[13px] font-semibold text-[var(--text-ink)]">
              累计专注记录（{sessions.length} 轮 / <span className="tabular-nums">{totalMinutes}</span> 分钟）
            </div>
            <div className="text-[11.5px] text-[var(--text-muted)]">
              {pendingCount > 0
                ? `有 ${pendingCount} 轮小成就待写入下次睡眠梦境整理`
                : '全部记录已同步至记忆或暂无新记录'}
            </div>
          </div>
          {pendingCount > 0 && (
            <button
              type="button"
              onClick={() => ctx.onTriggerDream?.()}
              className="tx-surface shrink-0 inline-flex items-center gap-1 h-8 px-3 rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent-main)] text-[12px] font-medium hover:opacity-90 cursor-pointer"
            >
              <Sparkles className="h-3.5 w-3.5" />
              立即巩固
            </button>
          )}
        </div>

        {sessions.length === 0 ? (
          <div className="rounded-[16px] border border-dashed border-[var(--border-strong)] p-4 text-center text-[12px] text-[var(--text-muted)]">
            开启一轮 25 或 50 分钟专注，完成后验收即可留下今日成就。
          </div>
        ) : (
          <div className="space-y-2 max-h-56 overflow-y-auto clean-scroll">
            {sessions
              .slice()
              .reverse()
              .map((item) => (
                <div
                  key={item.id}
                  className="rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/60 px-3 py-2.5 flex items-start justify-between gap-2"
                >
                  <div className="min-w-0">
                    <div className="text-[12.5px] font-medium text-[var(--text-ink)] truncate">
                      {item.taskLabel}
                    </div>
                    {item.reviewNote && (
                      <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">{item.reviewNote}</p>
                    )}
                  </div>
                  <div className="shrink-0 flex flex-col items-end gap-1">
                    <span className="tabular-nums text-[11.5px] font-medium text-[var(--text-ink)]">
                      {item.minutes} 分钟
                    </span>
                    <span
                      className={cn(
                        'rounded-[6px] px-1.5 py-0.5 text-[10.5px]',
                        item.consolidatedInDream
                          ? 'bg-[var(--accent-soft)] text-[var(--accent-main)]'
                          : 'bg-[var(--bg-subtle)] text-[var(--text-muted)]'
                      )}
                    >
                      {item.consolidatedInDream ? '已入梦境' : '待巩固'}
                    </span>
                  </div>
                </div>
              ))}
          </div>
        )}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 3. Late-Night Sleep Plugin UI Renderers
// ---------------------------------------------------------------------------

function LateNightSleepStageToolbar({ ctx }) {
  const sleep = ctx.sleepState;
  const active = sleep?.phase === 'active';

  return (
    <button
      type="button"
      data-plugin-slot="stage_toolbar"
      data-plugin-id={LATE_NIGHT_SLEEP_PLUGIN_ID}
      onClick={() => {
        if (active) {
          ctx.onStopSleep?.();
        } else {
          ctx.onStartSleep?.({ durationMinutes: sleep?.durationMinutes || 30 });
        }
      }}
      title={active ? '退出深夜伴眠模式' : '开启深夜伴眠（自动夜色画布与雨声渐弱）'}
      aria-label={active ? '退出深夜伴眠' : '开启深夜伴眠'}
      aria-pressed={active}
      className={cn(
        "tx-surface relative after:content-[''] after:absolute after:-inset-2 sm:after:inset-0 inline-flex h-7 w-7 sm:h-8 sm:w-8 items-center justify-center rounded-[10px] cursor-pointer",
        active
          ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]'
          : 'bg-white/14 text-white hover:bg-white/24'
      )}
    >
      <MoonStar className="h-3.5 w-3.5" strokeWidth={1.8} />
    </button>
  );
}

function LateNightSleepStageOverlay({ ctx }) {
  const sleep = ctx.sleepState;
  if (!sleep || sleep.phase === 'idle') return null;

  if (sleep.phase === 'asleep') {
    return (
      <motion.div
        data-plugin-slot="stage_overlay"
        data-plugin-id={LATE_NIGHT_SLEEP_PLUGIN_ID}
        initial={{ opacity: 0, y: -6 }}
        animate={{ opacity: 1, y: 0 }}
        exit={{ opacity: 0, y: -6 }}
        transition={{ type: 'spring', stiffness: 320, damping: 30 }}
        className="pointer-events-auto flex items-center justify-between gap-2 rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/92 backdrop-blur-md px-3.5 py-2.5 shadow-[var(--shadow-float)]"
      >
        <div className="flex items-center gap-2 text-[12.5px] text-[var(--text-ink)]">
          <Sparkles className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.8} />
          <span>雨声已淡出，伴眠结束并已自动整理今晚记忆</span>
        </div>
        <button
          type="button"
          onClick={() => ctx.onStopSleep?.()}
          aria-label="收起伴眠提示"
          className="tx-surface relative after:content-[''] after:absolute after:-inset-1.5 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
        >
          <X className="h-3.5 w-3.5" />
        </button>
      </motion.div>
    );
  }

  return (
    <motion.div
      data-plugin-slot="stage_overlay"
      data-plugin-id={LATE_NIGHT_SLEEP_PLUGIN_ID}
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: -6 }}
      transition={{ type: 'spring', stiffness: 320, damping: 30 }}
      className="pointer-events-auto overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)]/92 backdrop-blur-md shadow-[var(--shadow-float)]"
    >
      <div className="flex items-center justify-between gap-2.5 px-3 py-2">
        <div className="flex items-center gap-2 min-w-0">
          <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent-main)] animate-pulse shrink-0" />
          <div className="min-w-0">
            <div className="flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-ink)]">
              <span>深夜伴眠</span>
              <span className="tabular-nums text-[var(--accent-main)]">{sleep.formattedRemaining}</span>
            </div>
            <div className="flex items-center gap-2 text-[11px] text-[var(--text-muted)]">
              <span className="inline-flex items-center gap-1 tabular-nums">
                <CloudRain className="h-3 w-3" />
                雨声渐弱 {sleep.rainVolumePercent}%
              </span>
              {sleep.autoDreamOnSleep && <span>入睡自动巩固记忆</span>}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-1.5 sm:gap-1 shrink-0">
          <button
            type="button"
            onClick={() => ctx.onSleepNow?.()}
            className="tx-surface relative after:content-[''] after:absolute after:-inset-y-2 after:inset-x-0 sm:after:inset-0 inline-flex h-8 sm:h-7 px-2.5 items-center rounded-[10px] bg-[var(--accent-soft)] text-[var(--accent-main)] text-[11.5px] font-medium hover:opacity-90 cursor-pointer"
          >
            入睡整理
          </button>
          <button
            type="button"
            onClick={() => ctx.onStopSleep?.()}
            aria-label="结束深夜伴眠"
            className="tx-surface relative after:content-[''] after:absolute after:-inset-1.5 sm:after:inset-0 inline-flex h-8 w-8 sm:h-7 sm:w-7 items-center justify-center rounded-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] cursor-pointer"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      </div>

      <div className="h-[2.5px] w-full overflow-hidden bg-[var(--bg-subtle)]">
        <div
          className="h-full w-full origin-left bg-[var(--accent-main)] tx-transform"
          style={{ transform: `scaleX(${Math.max(0.02, Math.min(1, (sleep.rainVolumePercent || 0) / 100))})` }}
        />
      </div>
    </motion.div>
  );
}

function LateNightSleepDrawerTab({ ctx }) {
  const sleep = ctx.sleepState || {};
  const isActive = sleep.phase === 'active';

  return (
    <div className="space-y-4" data-plugin-slot="drawer_tab" data-plugin-id={LATE_NIGHT_SLEEP_PLUGIN_ID}>
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-4 space-y-3">
        <div className="flex items-center justify-between gap-2">
          <div>
            <h4 className="text-[14px] font-semibold text-[var(--text-ink)]">深夜伴眠仪式</h4>
            <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
              切换低刺激暖灯夜色画布，窗外雨声按曲线定时淡出，结束后自动运行 Dreaming 睡眠巩固。
            </p>
          </div>
          {isActive && (
            <span className="tabular-nums text-[16px] font-semibold text-[var(--accent-main)]">
              {sleep.formattedRemaining}
            </span>
          )}
        </div>

        {/* Duration Presets */}
        <div>
          <div className="text-[12px] font-medium text-[var(--text-muted)]">伴眠定时</div>
          <div className="mt-1.5 flex gap-2">
            {SLEEP_PRESETS.map((min) => {
              const selected = (sleep.durationMinutes || 30) === min;
              return (
                <button
                  key={min}
                  type="button"
                  onClick={() => ctx.onConfigureSleep?.({ durationMinutes: min })}
                  className={cn(
                    'tx-surface flex-1 h-9 rounded-[10px] text-[12.5px] font-medium tabular-nums cursor-pointer',
                    selected
                      ? 'bg-[var(--text-ink)] text-[var(--bg-surface)]'
                      : 'border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {min} 分钟
                </button>
              );
            })}
          </div>
        </div>

        {/* Toggles */}
        <div className="space-y-2 pt-1">
          {[
            { key: 'autoNightTheme', label: '自动切换暖灯夜色画布' },
            { key: 'enableRainFade', label: '窗外雨声定时渐弱淡出' },
            { key: 'autoDreamOnSleep', label: '入睡后自动触发 Dreaming 记忆巩固' }
          ].map((opt) => {
            const checked = Boolean(sleep[opt.key]);
            return (
              <label
                key={opt.key}
                className="flex items-center justify-between gap-2 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-3 py-2 cursor-pointer"
              >
                <span className="text-[12.5px] text-[var(--text-ink)]">{opt.label}</span>
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={(e) => ctx.onConfigureSleep?.({ [opt.key]: e.target.checked })}
                  className="h-4 w-4 accent-[var(--accent-main)] cursor-pointer"
                />
              </label>
            );
          })}
        </div>

        <div className="flex flex-wrap gap-2 pt-1">
          {isActive ? (
            <>
              <button
                type="button"
                onClick={() => ctx.onSleepNow?.()}
                className="tx-surface inline-flex h-9 items-center gap-1.5 px-4 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
              >
                <Sparkles className="h-3.5 w-3.5" />
                现在入睡并整理记忆
              </button>
              <button
                type="button"
                onClick={() => ctx.onStopSleep?.()}
                className="tx-surface h-9 px-3.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] text-[12.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
              >
                结束伴眠
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => ctx.onStartSleep?.({ durationMinutes: sleep.durationMinutes || 30 })}
              className="tx-surface inline-flex h-9 items-center gap-1.5 px-4 rounded-[10px] bg-[var(--accent-main)] text-[var(--accent-ink)] text-[12.5px] font-medium hover:bg-[var(--accent-hover)] cursor-pointer"
            >
              <MoonStar className="h-3.5 w-3.5" />
              开启深夜伴眠
            </button>
          )}
        </div>
      </div>

      {/* Live Rain Attenuation Meter */}
      <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-4 space-y-2">
        <div className="flex items-center justify-between text-[12.5px]">
          <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-ink)]">
            <Volume2 className="h-3.5 w-3.5 text-[var(--accent-main)]" />
            雨声渐弱曲线音量
          </span>
          <span className="tabular-nums font-semibold text-[var(--accent-main)]">
            {sleep.rainVolumePercent ?? 100}%
          </span>
        </div>
        <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--bg-subtle)]">
          <div
            className="h-full w-full origin-left rounded-full bg-[var(--accent-main)] tx-transform"
            style={{ transform: `scaleX(${Math.max(0, Math.min(1, (sleep.rainVolumePercent ?? 100) / 100))})` }}
          />
        </div>
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------
// Built-in Slot Renderer Registry Map + Generic Dynamic Slot Renderer
// ---------------------------------------------------------------------------

export const BUILTIN_PLUGIN_SLOT_RENDERERS = {
  [WATCH_TOGETHER_PLUGIN_ID]: {
    [PLUGIN_SLOTS.STAGE_TOOLBAR]: WatchTogetherStageToolbar,
    [PLUGIN_SLOTS.STAGE_OVERLAY]: WatchTogetherStageOverlay,
    [PLUGIN_SLOTS.DRAWER_TAB]: WatchTogetherDrawerTab
  },
  [FOCUS_POMODORO_PLUGIN_ID]: {
    [PLUGIN_SLOTS.COMPOSER_DOCK]: FocusPomodoroComposerDock,
    [PLUGIN_SLOTS.STAGE_OVERLAY]: FocusPomodoroStageOverlay,
    [PLUGIN_SLOTS.DRAWER_TAB]: FocusPomodoroDrawerTab
  },
  [LATE_NIGHT_SLEEP_PLUGIN_ID]: {
    [PLUGIN_SLOTS.STAGE_TOOLBAR]: LateNightSleepStageToolbar,
    [PLUGIN_SLOTS.STAGE_OVERLAY]: LateNightSleepStageOverlay,
    [PLUGIN_SLOTS.DRAWER_TAB]: LateNightSleepDrawerTab
  }
};

/**
 * Dynamic React slot renderer backed by pluginRegistry descriptors.
 * Renders every enabled, ready plugin that declares `slot`, each isolated in an ErrorBoundary.
 */
export function PluginSlotRenderer({
  slot,
  plugins = [],
  pluginId = null,
  context = {},
  customRenderers = {},
  className = ''
}) {
  const matched = plugins.filter((p) => {
    if (!p || !p.enabled || p.status === 'planned') return false;
    if (pluginId && p.id !== pluginId) return false;
    return Array.isArray(p.slots) && p.slots.includes(slot);
  });

  if (matched.length === 0) return null;

  const nodes = matched
    .map((plugin) => {
      const Renderer =
        customRenderers?.[plugin.id]?.[slot] ||
        BUILTIN_PLUGIN_SLOT_RENDERERS?.[plugin.id]?.[slot] ||
        null;
      if (!Renderer) return null;
      return (
        <PluginSlotErrorBoundary key={`${plugin.id}:${slot}`} pluginId={plugin.id}>
          <Renderer plugin={plugin} ctx={context} />
        </PluginSlotErrorBoundary>
      );
    })
    .filter(Boolean);

  if (nodes.length === 0) return null;

  if (!className) {
    return <>{nodes}</>;
  }
  return <div className={className}>{nodes}</div>;
}
