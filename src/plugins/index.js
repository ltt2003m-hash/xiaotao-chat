// Sprint 2 Built-in Plugin Registration Hub.
// Upgrades the 3 Sprint 2 plugin contracts (Watch-Together, Focus Pomodoro, Late-Night Sleep)
// from planned placeholders to live, hook-wired, slot-mounted plugins on pluginRegistry.

import {
  WATCH_TOGETHER_PLUGIN_ID,
  computePixelDiffRatio,
  createBrowserScreenSampler,
  createWatchTogetherController,
  createWatchTogetherPlugin
} from './watchTogetherPlugin.js';
import {
  FOCUS_POMODORO_PLUGIN_ID,
  POMODORO_PRESETS,
  formatClockSeconds,
  createFocusPomodoroController,
  createFocusPomodoroPlugin
} from './focusPomodoroPlugin.js';
import {
  LATE_NIGHT_SLEEP_PLUGIN_ID,
  SLEEP_PRESETS,
  computeSleepRainVolume,
  createLateNightSleepController,
  createLateNightSleepPlugin
} from './lateNightSleepPlugin.js';

export {
  WATCH_TOGETHER_PLUGIN_ID,
  FOCUS_POMODORO_PLUGIN_ID,
  LATE_NIGHT_SLEEP_PLUGIN_ID,
  POMODORO_PRESETS,
  SLEEP_PRESETS,
  computePixelDiffRatio,
  computeSleepRainVolume,
  formatClockSeconds,
  createWatchTogetherController,
  createBrowserScreenSampler,
  createWatchTogetherPlugin,
  createFocusPomodoroController,
  createFocusPomodoroPlugin,
  createLateNightSleepController,
  createLateNightSleepPlugin
};

export const SPRINT2_PLUGIN_IDS = Object.freeze([
  WATCH_TOGETHER_PLUGIN_ID,
  FOCUS_POMODORO_PLUGIN_ID,
  LATE_NIGHT_SLEEP_PLUGIN_ID
]);

/**
 * Register all 3 live Sprint 2 built-in plugins onto a pluginRegistry instance.
 * Preserves any user-persisted enabled/disabled flags in `savedEnabledMap`.
 */
export function registerSprint2BuiltinPlugins(
  registry,
  {
    watchTogether,
    focusPomodoro,
    lateNightSleep,
    savedEnabledMap = {}
  } = {}
) {
  if (!registry || typeof registry.register !== 'function') {
    throw new Error('registerSprint2BuiltinPlugins requires a valid pluginRegistry instance');
  }

  const wtCtrl = watchTogether || createWatchTogetherController();
  const pomoCtrl = focusPomodoro || createFocusPomodoroController();
  const sleepCtrl = lateNightSleep || createLateNightSleepController();

  const resolveEnabled = (id) =>
    typeof savedEnabledMap?.[id] === 'boolean' ? savedEnabledMap[id] : true;

  const registered = [
    registry.register(createWatchTogetherPlugin(wtCtrl, { enabled: resolveEnabled(WATCH_TOGETHER_PLUGIN_ID) })),
    registry.register(createFocusPomodoroPlugin(pomoCtrl, { enabled: resolveEnabled(FOCUS_POMODORO_PLUGIN_ID) })),
    registry.register(createLateNightSleepPlugin(sleepCtrl, { enabled: resolveEnabled(LATE_NIGHT_SLEEP_PLUGIN_ID) }))
  ];

  return {
    registered,
    controllers: {
      watchTogether: wtCtrl,
      focusPomodoro: pomoCtrl,
      lateNightSleep: sleepCtrl
    }
  };
}
