// Built-in Sprint 2 Plugin: 深夜伴眠 (Late-Night Sleep Companion).
// Features:
// - Automatically switches to the warm-lamp dark canvas (`data-theme="night"`).
// - Smoothly fades window-rain ambient audio down to silence over the sleep countdown.
// - Automatically triggers Anthropic Dreaming sleep memory consolidation when the user drifts off.
// Pure native ES Module compatible with browsers and Node 22.

import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../core/pluginRegistry.js';
import { formatClockSeconds } from './focusPomodoroPlugin.js';

export const LATE_NIGHT_SLEEP_PLUGIN_ID = 'builtin_late_night_sleep';
export const SLEEP_PRESETS = Object.freeze([15, 30, 45]);

/**
 * Compute smooth ease-out rain volume (1.0 -> 0.0) across the sleep countdown.
 * Keeps a cozy steady volume at the start and gently curves down to 0 at completion.
 */
export function computeSleepRainVolume(remainingSec, totalSec) {
  const total = Number(totalSec) || 0;
  const rem = Math.max(0, Number(remainingSec) || 0);
  if (total <= 0 || rem <= 0) return 0;
  const ratio = Math.max(0, Math.min(1, rem / total));
  // Smooth sine-eased curve so fade feels natural to human hearing
  const curved = Math.sin((ratio * Math.PI) / 2);
  return Math.round(curved * 1000) / 1000;
}

/**
 * Pure Late-Night Sleep state machine.
 * Fully deterministic via `tick(deltaSec)` for Node 22 automated testing.
 */
export function createLateNightSleepController({
  now = () => Date.now(),
  onThemeChange = null,
  onRainEnableChange = null,
  onRainVolumeChange = null,
  onSleepDreamTrigger = null,
  onStateChange = null
} = {}) {
  let state = {
    phase: 'idle', // 'idle' | 'active' | 'asleep'
    durationMinutes: 30,
    totalSec: 30 * 60,
    remainingSec: 30 * 60,
    autoNightTheme: true,
    enableRainFade: true,
    autoDreamOnSleep: true,
    rainVolume: 1,
    previousNightTheme: false,
    startedAt: null,
    asleepAt: null,
    dreamTriggeredCount: 0,
    pendingSleepHint: null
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
      rainVolumePercent: Math.round(state.rainVolume * 100)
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
      throw new TypeError('lateNightSleepController.subscribe expects a function');
    }
    listeners.add(listener);
    return () => listeners.delete(listener);
  }

  function configure({ durationMinutes, autoNightTheme, enableRainFade, autoDreamOnSleep } = {}) {
    if (Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0) {
      const m = Math.max(5, Math.min(120, Math.round(Number(durationMinutes))));
      state.durationMinutes = m;
      if (state.phase === 'idle') {
        state.totalSec = m * 60;
        state.remainingSec = m * 60;
      }
    }
    if (typeof autoNightTheme === 'boolean') state.autoNightTheme = autoNightTheme;
    if (typeof enableRainFade === 'boolean') state.enableRainFade = enableRainFade;
    if (typeof autoDreamOnSleep === 'boolean') state.autoDreamOnSleep = autoDreamOnSleep;
    return emit();
  }

  function start({
    durationMinutes = state.durationMinutes,
    durationSec = null,
    autoNightTheme = state.autoNightTheme,
    enableRainFade = state.enableRainFade,
    autoDreamOnSleep = state.autoDreamOnSleep,
    previousNightTheme = false,
    autoTick = false
  } = {}) {
    clearIntervalLoop();
    const cleanMin = Number.isFinite(Number(durationMinutes)) && Number(durationMinutes) > 0
      ? Math.max(1, Math.min(120, Math.round(Number(durationMinutes))))
      : 30;
    const totalSec = Number.isFinite(Number(durationSec)) && Number(durationSec) > 0
      ? Math.round(Number(durationSec))
      : cleanMin * 60;

    state = {
      ...state,
      phase: 'active',
      durationMinutes: cleanMin,
      totalSec,
      remainingSec: totalSec,
      autoNightTheme: Boolean(autoNightTheme),
      enableRainFade: Boolean(enableRainFade),
      autoDreamOnSleep: Boolean(autoDreamOnSleep),
      previousNightTheme: Boolean(previousNightTheme),
      rainVolume: enableRainFade ? 1 : 0,
      startedAt: now(),
      asleepAt: null
    };

    if (state.autoNightTheme) {
      try {
        onThemeChange?.(true);
      } catch {}
    }
    if (state.enableRainFade) {
      try {
        onRainVolumeChange?.(1);
        onRainEnableChange?.(true);
      } catch {}
    }

    if (autoTick) {
      startIntervalLoop();
    }
    return emit();
  }

  function completeSleep({ reason = 'timer_elapsed' } = {}) {
    clearIntervalLoop();
    const ts = now();
    const sleptMinutes = state.durationMinutes;

    state = {
      ...state,
      phase: 'asleep',
      remainingSec: 0,
      rainVolume: 0,
      asleepAt: ts,
      pendingSleepHint: `今晚开启了 ${sleptMinutes} 分钟深夜伴眠，在渐弱雨声与暖灯夜色里安稳入睡。`
    };

    if (state.enableRainFade) {
      try {
        onRainVolumeChange?.(0);
        onRainEnableChange?.(false);
      } catch {}
    }

    if (state.autoDreamOnSleep) {
      state.dreamTriggeredCount += 1;
      try {
        onSleepDreamTrigger?.({
          reason,
          durationMinutes: sleptMinutes,
          asleepAt: ts
        });
      } catch {
        // Isolate callback error
      }
    }

    return emit();
  }

  function tick(deltaSec = 1) {
    if (state.phase !== 'active') return getSnapshot();
    const step = Math.max(1, Math.floor(Number(deltaSec) || 1));
    const nextRemaining = Math.max(0, state.remainingSec - step);

    if (nextRemaining <= 0) {
      return completeSleep({ reason: 'late_night_sleep_complete' });
    }

    const nextVol = state.enableRainFade
      ? computeSleepRainVolume(nextRemaining, state.totalSec)
      : 0;

    state = {
      ...state,
      remainingSec: nextRemaining,
      rainVolume: nextVol
    };

    if (state.enableRainFade) {
      try {
        onRainVolumeChange?.(nextVol);
      } catch {}
    }

    return emit();
  }

  function triggerSleepNow() {
    if (state.phase === 'idle') return getSnapshot();
    return completeSleep({ reason: 'user_sleep_now' });
  }

  function stop({ restoreTheme = false } = {}) {
    clearIntervalLoop();
    const prevTheme = state.previousNightTheme;
    const hadRain = state.enableRainFade && state.phase === 'active';

    state = {
      ...state,
      phase: 'idle',
      totalSec: state.durationMinutes * 60,
      remainingSec: state.durationMinutes * 60,
      rainVolume: 1,
      startedAt: null
    };

    if (hadRain) {
      try {
        onRainEnableChange?.(false);
        onRainVolumeChange?.(1);
      } catch {}
    }
    if (restoreTheme) {
      try {
        onThemeChange?.(prevTheme);
      } catch {}
    }

    return emit();
  }

  function consumeSleepHint() {
    if (!state.pendingSleepHint) return null;
    const hint = state.pendingSleepHint;
    state.pendingSleepHint = null;
    return hint;
  }

  function dispose() {
    clearIntervalLoop();
    listeners.clear();
  }

  return {
    getState: getSnapshot,
    subscribe,
    configure,
    start,
    tick,
    triggerSleepNow,
    stop,
    consumeSleepHint,
    dispose
  };
}

/**
 * Create the pluginRegistry definition for 深夜伴眠.
 */
export function createLateNightSleepPlugin(controller, { enabled = true } = {}) {
  return {
    id: LATE_NIGHT_SLEEP_PLUGIN_ID,
    name: '深夜伴眠',
    shortDesc: '自动切换暖灯夜色画布，窗外雨声定时渐弱淡出，入睡后自动触发 Dreaming 睡眠记忆巩固。',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: [PLUGIN_SLOTS.STAGE_TOOLBAR, PLUGIN_SLOTS.STAGE_OVERLAY, PLUGIN_SLOTS.DRAWER_TAB],
    version: '1.0.0',
    status: 'ready',
    enabled,
    priority: 30,
    phase: 'Sprint 2',
    permissions: ['theme_night', 'ambient_audio', 'sleep_hook'],
    hooks: {
      onContextBuild() {
        const st = controller.getState();
        if (st.phase !== 'active') return null;
        return {
          promptSegment: `【深夜伴眠模式进行中】画布已切至暖灯夜色，窗外雨声正在定时渐弱（当前音量 ${st.rainVolumePercent}%，预计 ${st.formattedRemaining} 后安静入睡）。请放轻语气温柔低声安抚，回复简短舒缓，不抛出让人清醒的复杂提问。`,
          stateFragment: {
            phase: st.phase,
            remainingSec: st.remainingSec,
            rainVolume: st.rainVolume
          }
        };
      },
      onBeforeSend() {
        const st = controller.getState();
        if (st.phase !== 'active') return null;
        return {
          meta: {
            sleepModeActive: true,
            remainingSec: st.remainingSec,
            rainVolume: st.rainVolume
          }
        };
      },
      onSleepConsolidate() {
        const hint = controller.consumeSleepHint();
        if (!hint) return null;
        return { dreamHint: hint };
      }
    }
  };
}
