// Built-in Sprint 2 Plugin: 专注番茄钟搭子 (Focus Pomodoro Buddy).
// Features:
// - 25 / 50 min lightweight floating countdown with pause/resume/cancel.
// - Warm completion review (结束验收) capturing outcome & 1-line reflection.
// - Connected to Anthropic Dreaming sleep consolidation hook (onSleepConsolidate) with zero double-counting.
// Pure native ES Module compatible with browsers and Node 22.

import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../core/pluginRegistry.js';

export const FOCUS_POMODORO_PLUGIN_ID = 'builtin_focus_pomodoro';
export const POMODORO_PRESETS = Object.freeze([25, 50]);

const STORAGE_KEY = 'companion_v4_pomodoro_sessions_v1';
const MAX_STORED_SESSIONS = 30;

export function formatClockSeconds(totalSec) {
  const safe = Math.max(0, Math.floor(Number(totalSec) || 0));
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function loadPersistedSessions(storage) {
  if (!storage || typeof storage.getItem !== 'function') return [];
  try {
    const raw = storage.getItem(STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.slice(-MAX_STORED_SESSIONS) : [];
  } catch {
    return [];
  }
}

function savePersistedSessions(storage, sessions) {
  if (!storage || typeof storage.setItem !== 'function') return;
  try {
    storage.setItem(STORAGE_KEY, JSON.stringify(sessions.slice(-MAX_STORED_SESSIONS)));
  } catch {
    // Ignore storage quota errors
  }
}

function getDefaultStorage() {
  try {
    return typeof globalThis.localStorage !== 'undefined' ? globalThis.localStorage : null;
  } catch {
    return null;
  }
}

/**
 * Pure Focus Pomodoro state machine & achievement tracker.
 * Deterministic `tick(deltaSec)` makes full lifecycle & Dreaming hook testable in Node 22.
 */
export function createFocusPomodoroController({
  now = () => Date.now(),
  storage = getDefaultStorage(),
  onComplete = null,
  onStateChange = null
} = {}) {
  let completedSessions = loadPersistedSessions(storage);
  let sessionSeq = 0;

  let state = {
    phase: 'idle', // 'idle' | 'running' | 'paused' | 'awaiting_review'
    presetMinutes: 25,
    totalSec: 25 * 60,
    remainingSec: 25 * 60,
    taskLabel: '',
    startedAt: null,
    completedAt: null,
    turnCheckinsCount: 0,
    completedSessions: completedSessions.slice()
  };

  let timerId = null;
  const listeners = new Set();

  function getSnapshot() {
    const progress = state.totalSec > 0
      ? Math.max(0, Math.min(1, (state.totalSec - state.remainingSec) / state.totalSec))
      : 0;
    return {
      ...state,
      progress,
      formattedRemaining: formatClockSeconds(state.remainingSec),
      completedSessions: completedSessions.slice()
    };
  }

  function emit() {
    const snap = getSnapshot();
    try {
      onStateChange?.(snap);
    } catch {
      // Isolate listener errors
    }
    for (const fn of Array.from(listeners)) {
      try {
        fn(snap);
      } catch {
        // Isolate subscriber errors
      }
    }
    return snap;
  }

  function clearIntervalLoop() {
    if (timerId !== null) {
      clearInterval(timerId);
      timerId = null;
    }
  }

  function startIntervalLoop() {
    clearIntervalLoop();
    timerId = setInterval(() => {
      tick(1);
    }, 1000);
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('focusPomodoroController.subscribe expects a function');
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function setPreset(minutes = 25) {
    const valid = POMODORO_PRESETS.includes(Number(minutes)) ? Number(minutes) : 25;
    if (state.phase === 'idle') {
      state = {
        ...state,
        presetMinutes: valid,
        totalSec: valid * 60,
        remainingSec: valid * 60
      };
    } else {
      state = {
        ...state,
        presetMinutes: valid
      };
    }
    return emit();
  }

  function setTaskLabel(label = '') {
    state = {
      ...state,
      taskLabel: String(label || '').trim().slice(0, 60)
    };
    return emit();
  }

  function start({
    minutes = state.presetMinutes,
    taskLabel = state.taskLabel,
    durationSec = null,
    autoTick = false
  } = {}) {
    clearIntervalLoop();
    const cleanMin = Number.isFinite(Number(minutes)) && Number(minutes) > 0
      ? Math.round(Number(minutes))
      : 25;
    const totalSec = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0
      ? Math.round(Number(durationSec))
      : cleanMin * 60;
    const cleanTask = String(taskLabel ?? '').trim().slice(0, 60);

    state = {
      ...state,
      phase: 'running',
      presetMinutes: cleanMin,
      totalSec,
      remainingSec: totalSec,
      taskLabel: cleanTask,
      startedAt: now(),
      completedAt: null,
      turnCheckinsCount: 0
    };

    if (autoTick) {
      startIntervalLoop();
    }
    return emit();
  }

  function pause() {
    if (state.phase !== 'running') return getSnapshot();
    clearIntervalLoop();
    state = { ...state, phase: 'paused' };
    return emit();
  }

  function resume({ autoTick = false } = {}) {
    if (state.phase !== 'paused') return getSnapshot();
    state = { ...state, phase: 'running' };
    if (autoTick) {
      startIntervalLoop();
    }
    return emit();
  }

  function enterReview() {
    clearIntervalLoop();
    const ts = now();
    state = {
      ...state,
      phase: 'awaiting_review',
      remainingSec: 0,
      completedAt: ts
    };
    const snap = emit();
    try {
      onComplete?.(snap);
    } catch {
      // Isolate callback errors
    }
    return snap;
  }

  function tick(deltaSec = 1) {
    if (state.phase !== 'running') return getSnapshot();
    const step = Math.max(1, Math.floor(Number(deltaSec) || 1));
    const nextRemaining = Math.max(0, state.remainingSec - step);
    if (nextRemaining <= 0) {
      return enterReview();
    }
    state = {
      ...state,
      remainingSec: nextRemaining
    };
    return emit();
  }

  function finishEarly() {
    if (state.phase !== 'running' && state.phase !== 'paused') {
      return getSnapshot();
    }
    return enterReview();
  }

  function cancel() {
    clearIntervalLoop();
    state = {
      ...state,
      phase: 'idle',
      totalSec: state.presetMinutes * 60,
      remainingSec: state.presetMinutes * 60,
      startedAt: null,
      completedAt: null
    };
    return emit();
  }

  /**
   * Submit post-focus completion review (结束验收).
   */
  function submitReview({ outcome = 'completed', note = '' } = {}) {
    const cleanOutcome = outcome === 'partial' ? 'partial' : 'completed';
    const cleanNote = String(note || '').trim().slice(0, 120);
    const ts = now();
    sessionSeq += 1;

    const record = {
      id: `pomo_${ts}_${sessionSeq}`,
      minutes: state.presetMinutes,
      taskLabel: state.taskLabel || '专注任务',
      outcome: cleanOutcome,
      reviewNote: cleanNote,
      completedAt: state.completedAt || ts,
      consolidatedInDream: false
    };

    completedSessions = [...completedSessions, record].slice(-MAX_STORED_SESSIONS);
    savePersistedSessions(storage, completedSessions);

    clearIntervalLoop();
    state = {
      ...state,
      phase: 'idle',
      totalSec: state.presetMinutes * 60,
      remainingSec: state.presetMinutes * 60,
      startedAt: null,
      completedAt: null,
      completedSessions: completedSessions.slice()
    };

    const snap = emit();

    const outcomeText = cleanOutcome === 'completed' ? '顺利完成了' : '推进了一大半';
    const detailPart = cleanNote ? `，收获是：${cleanNote}` : '';
    const reviewMessage = `我刚结束一轮 ${record.minutes} 分钟专注（${record.taskLabel}），${outcomeText}${detailPart}。`;

    return {
      record,
      reviewMessage,
      state: snap
    };
  }

  function observeTurn() {
    if (state.phase === 'running' || state.phase === 'awaiting_review') {
      state.turnCheckinsCount += 1;
    }
  }

  function getUnconsolidatedSessions() {
    return completedSessions.filter((s) => !s.consolidatedInDream);
  }

  function markSessionsConsolidated(ids = []) {
    const idSet = new Set(ids);
    if (idSet.size === 0) return;
    let changed = false;
    completedSessions = completedSessions.map((s) => {
      if (idSet.has(s.id) && !s.consolidatedInDream) {
        changed = true;
        return { ...s, consolidatedInDream: true };
      }
      return s;
    });
    if (changed) {
      savePersistedSessions(storage, completedSessions);
      state = {
        ...state,
        completedSessions: completedSessions.slice()
      };
      emit();
    }
  }

  function dispose() {
    clearIntervalLoop();
    listeners.clear();
  }

  return {
    getState: getSnapshot,
    subscribe,
    setPreset,
    setTaskLabel,
    start,
    pause,
    resume,
    tick,
    finishEarly,
    cancel,
    submitReview,
    observeTurn,
    getUnconsolidatedSessions,
    markSessionsConsolidated,
    dispose
  };
}

/**
 * Create the pluginRegistry definition for 专注番茄钟搭子.
 */
export function createFocusPomodoroPlugin(controller, { enabled = true } = {}) {
  return {
    id: FOCUS_POMODORO_PLUGIN_ID,
    name: '专注番茄钟搭子',
    shortDesc: '25/50 分钟轻悬浮倒计时静音陪伴，结束时温柔验收进度，并自动同步至睡眠梦境记忆巩固。',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: [PLUGIN_SLOTS.COMPOSER_DOCK, PLUGIN_SLOTS.STAGE_OVERLAY, PLUGIN_SLOTS.DRAWER_TAB],
    version: '1.0.0',
    status: 'ready',
    enabled,
    priority: 20,
    phase: 'Sprint 2',
    permissions: ['timer_state', 'context_hint', 'turn_observer', 'sleep_hook'],
    hooks: {
      onContextBuild() {
        const st = controller.getState();
        if (st.phase === 'running' || st.phase === 'paused') {
          const taskPart = st.taskLabel ? `，手头目标是「${st.taskLabel}」` : '';
          const pauseNote = st.phase === 'paused' ? '（当前短暂暂停中）' : '';
          return {
            promptSegment: `【专注番茄钟状态】用户正在进行 ${st.presetMinutes} 分钟专注${pauseNote}，还剩 ${st.formattedRemaining}${taskPart}。回复请保持简短轻声鼓励，不闲聊打断节奏。`,
            stateFragment: {
              phase: st.phase,
              presetMinutes: st.presetMinutes,
              remainingSec: st.remainingSec,
              taskLabel: st.taskLabel
            }
          };
        }
        if (st.phase === 'awaiting_review') {
          const taskPart = st.taskLabel ? `「${st.taskLabel}」` : '本轮任务';
          return {
            promptSegment: `【番茄钟结束验收】用户刚刚完成一轮 ${st.presetMinutes} 分钟专注（${taskPart}）。请温柔夸奖用户的坚持，自然询问完成得怎么样，并提醒喝口温水、活动一下肩颈。`,
            stateFragment: {
              phase: 'awaiting_review',
              presetMinutes: st.presetMinutes,
              taskLabel: st.taskLabel
            }
          };
        }
        return null;
      },
      onBeforeSend() {
        const st = controller.getState();
        if (st.phase === 'idle') return null;
        return {
          meta: {
            pomodoroPhase: st.phase,
            presetMinutes: st.presetMinutes,
            remainingSec: st.remainingSec
          }
        };
      },
      onTurnFinished() {
        controller.observeTurn();
        return { observed: true };
      },
      onSleepConsolidate() {
        const pending = controller.getUnconsolidatedSessions();
        if (pending.length === 0) return null;

        const totalMinutes = pending.reduce((sum, s) => sum + (Number(s.minutes) || 0), 0);
        const taskLabels = Array.from(
          new Set(pending.map((s) => s.taskLabel).filter((t) => t && t !== '专注任务'))
        ).slice(0, 3);
        const notes = pending
          .map((s) => s.reviewNote)
          .filter(Boolean)
          .slice(0, 2);

        const taskClause = taskLabels.length > 0 ? `（完成：${taskLabels.join('、')}）` : '';
        const noteClause = notes.length > 0 ? `，小结：${notes.join('；')}` : '';
        const dreamHint = `今天专注打卡 ${pending.length} 轮番茄钟共 ${totalMinutes} 分钟${taskClause}${noteClause}`;

        controller.markSessionsConsolidated(pending.map((s) => s.id));
        return {
          dreamHint,
          sessionsCount: pending.length,
          totalMinutes
        };
      }
    }
  };
}
