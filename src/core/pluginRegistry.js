// First-class plugin registry and lifecycle hook orchestrator for Companion Engine V4.
// Pure native ES Module compatible with modern browsers and Node 22.
// Provides isolated hook execution so a misbehaving plugin can never crash the main flow.

export const PLUGIN_SLOTS = Object.freeze({
  STAGE_TOOLBAR: 'stage_toolbar',
  COMPOSER_DOCK: 'composer_dock',
  DRAWER_TAB: 'drawer_tab',
  STAGE_OVERLAY: 'stage_overlay'
});

export const PLUGIN_CATEGORIES = Object.freeze({
  GAMEPLAY: 'gameplay',
  RITUAL: 'ritual',
  SKILL: 'skill',
  AVATAR: 'avatar',
  CHANNEL: 'channel'
});

const VALID_SLOT_SET = new Set(Object.values(PLUGIN_SLOTS));
const VALID_CATEGORY_SET = new Set(Object.values(PLUGIN_CATEGORIES));

export const BUILT_IN_UPCOMING_PLUGINS = Object.freeze([
  Object.freeze({
    id: 'builtin_watch_together',
    name: '陪我看屏幕共感',
    shortDesc: '共享画面切片与实时共感吐槽，像坐在同一张沙发上看剧、逛网页或打游戏。',
    category: PLUGIN_CATEGORIES.GAMEPLAY,
    slots: Object.freeze([PLUGIN_SLOTS.STAGE_TOOLBAR, PLUGIN_SLOTS.STAGE_OVERLAY]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 2',
    permissions: Object.freeze(['screen_frame_opt_in', 'context_hint'])
  }),
  Object.freeze({
    id: 'builtin_focus_pomodoro',
    name: '专注番茄钟搭子',
    shortDesc: '25/50 分钟静音陪伴专注，结束时温柔验收进度并记录今日小成就。',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: Object.freeze([PLUGIN_SLOTS.COMPOSER_DOCK, PLUGIN_SLOTS.STAGE_OVERLAY]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 2',
    permissions: Object.freeze(['timer_state', 'context_hint', 'turn_observer'])
  }),
  Object.freeze({
    id: 'builtin_late_night_sleep',
    name: '深夜伴眠',
    shortDesc: '自动切换暖灯伴眠画布，配合雨声白噪、轻声念诗与呼吸节拍陪你入睡。',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: Object.freeze([PLUGIN_SLOTS.STAGE_TOOLBAR, PLUGIN_SLOTS.STAGE_OVERLAY]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 2',
    permissions: Object.freeze(['theme_night', 'ambient_audio', 'sleep_hook'])
  }),
  Object.freeze({
    id: 'builtin_mini_games',
    name: '2 分钟轻小游戏',
    shortDesc: '猜词、海龟汤、你画我猜与轻文字冒险，随时来一局两分钟的轻松互动。',
    category: PLUGIN_CATEGORIES.GAMEPLAY,
    slots: Object.freeze([PLUGIN_SLOTS.COMPOSER_DOCK, PLUGIN_SLOTS.DRAWER_TAB]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 2',
    permissions: Object.freeze(['context_hint', 'before_send', 'turn_observer'])
  }),
  Object.freeze({
    id: 'builtin_memory_polaroid',
    name: '纪念拍立得',
    shortDesc: '将珍贵对话瞬间与角色神态定格为带手写批注的本地拍立得相片墙。',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: Object.freeze([PLUGIN_SLOTS.STAGE_TOOLBAR, PLUGIN_SLOTS.DRAWER_TAB]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 3',
    permissions: Object.freeze(['stage_snapshot', 'sleep_hook'])
  }),
  Object.freeze({
    id: 'builtin_duo_living_room',
    name: '双角色小客厅',
    shortDesc: '邀请两位角色同处一室自然接梗互动，各自保持独立记忆与性格边界。',
    category: PLUGIN_CATEGORIES.GAMEPLAY,
    slots: Object.freeze([PLUGIN_SLOTS.DRAWER_TAB, PLUGIN_SLOTS.STAGE_OVERLAY]),
    version: '0.1.0-planned',
    status: 'planned',
    enabled: false,
    phase: 'Sprint 3',
    permissions: Object.freeze(['multi_character_turn', 'context_hint'])
  })
]);

function cloneValue(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof globalThis.structuredClone === 'function') {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fallback below
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function normalizeSlots(rawSlots) {
  const list = Array.isArray(rawSlots) ? rawSlots : rawSlots ? [rawSlots] : [];
  const seen = new Set();
  const result = [];
  for (const slot of list) {
    if (typeof slot !== 'string') continue;
    const cleaned = slot.trim();
    if (!VALID_SLOT_SET.has(cleaned) || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function toPublicDescriptor(entry) {
  if (!entry) return null;
  return {
    id: entry.id,
    name: entry.name,
    shortDesc: entry.shortDesc,
    category: entry.category,
    slots: entry.slots.slice(),
    version: entry.version,
    status: entry.status,
    enabled: entry.enabled,
    priority: entry.priority,
    phase: entry.phase || null,
    permissions: entry.permissions.slice(),
    meta: cloneValue(entry.meta || {}),
    hookNames: Object.keys(entry.hooks || {})
  };
}

function normalizePluginDefinition(plugin, registrationOrder) {
  if (!plugin || typeof plugin !== 'object') {
    throw new Error('插件注册失败：plugin 必须是对象');
  }
  const id = typeof plugin.id === 'string' ? plugin.id.trim() : '';
  if (!id) {
    throw new Error('插件注册失败：缺少有效的字符串 id');
  }
  const name = typeof plugin.name === 'string' ? plugin.name.trim() : '';
  if (!name) {
    throw new Error(`插件 "${id}" 注册失败：缺少有效的字符串 name`);
  }

  const category = VALID_CATEGORY_SET.has(plugin.category)
    ? plugin.category
    : PLUGIN_CATEGORIES.SKILL;
  const slots = normalizeSlots(plugin.slots);
  const status = typeof plugin.status === 'string' && plugin.status.trim()
    ? plugin.status.trim()
    : 'ready';
  const defaultEnabled = status === 'planned' ? false : true;
  const enabled = typeof plugin.enabled === 'boolean' ? plugin.enabled : defaultEnabled;
  const priority = typeof plugin.priority === 'number' && Number.isFinite(plugin.priority)
    ? plugin.priority
    : 100;

  const rawHooks = plugin.hooks && typeof plugin.hooks === 'object' ? plugin.hooks : {};
  const hooks = {};
  for (const hookName of [
    'onContextBuild',
    'onBeforeSend',
    'onTurnFinished',
    'onSleepConsolidate',
    'onSleep'
  ]) {
    if (typeof rawHooks[hookName] === 'function') {
      hooks[hookName] = rawHooks[hookName];
    }
  }

  return {
    id,
    name,
    shortDesc: typeof plugin.shortDesc === 'string' ? plugin.shortDesc.trim() : '',
    category,
    slots,
    version: typeof plugin.version === 'string' && plugin.version.trim() ? plugin.version.trim() : '1.0.0',
    status,
    enabled,
    priority,
    phase: typeof plugin.phase === 'string' ? plugin.phase : null,
    permissions: Array.isArray(plugin.permissions)
      ? plugin.permissions.filter((p) => typeof p === 'string' && p.trim()).map((p) => p.trim())
      : [],
    meta: plugin.meta && typeof plugin.meta === 'object' ? cloneValue(plugin.meta) : {},
    hooks,
    order: registrationOrder
  };
}

export function createPluginRegistry({ includeUpcoming = false } = {}) {
  const plugins = new Map();
  const listeners = new Set();
  let orderCounter = 0;

  function notify(changeType, pluginId = null) {
    const snapshot = {
      type: changeType,
      pluginId,
      plugins: listPlugins(),
      ts: Date.now()
    };
    for (const listener of Array.from(listeners)) {
      try {
        listener(snapshot);
      } catch {
        // Isolate UI subscriber errors
      }
    }
  }

  function getOrderedEntries() {
    return Array.from(plugins.values()).sort((a, b) => {
      if (a.priority !== b.priority) return a.priority - b.priority;
      return a.order - b.order;
    });
  }

  function register(plugin) {
    const existing = plugin && typeof plugin.id === 'string' ? plugins.get(plugin.id.trim()) : null;
    const order = existing ? existing.order : (orderCounter += 1);
    const normalized = normalizePluginDefinition(plugin, order);
    plugins.set(normalized.id, normalized);
    notify(existing ? 'updated' : 'registered', normalized.id);
    return toPublicDescriptor(normalized);
  }

  function unregister(pluginId) {
    const id = typeof pluginId === 'string' ? pluginId.trim() : '';
    if (!id || !plugins.has(id)) {
      return { ok: false, removed: false };
    }
    plugins.delete(id);
    notify('unregistered', id);
    return { ok: true, removed: true };
  }

  function setEnabled(pluginId, enabled) {
    const id = typeof pluginId === 'string' ? pluginId.trim() : '';
    const entry = plugins.get(id);
    if (!entry) {
      return { ok: false, plugin: null };
    }
    const nextEnabled = Boolean(enabled);
    if (entry.enabled !== nextEnabled) {
      entry.enabled = nextEnabled;
      notify('toggled', id);
    }
    return { ok: true, plugin: toPublicDescriptor(entry) };
  }

  function getPlugin(pluginId) {
    const id = typeof pluginId === 'string' ? pluginId.trim() : '';
    const entry = plugins.get(id);
    return toPublicDescriptor(entry);
  }

  function listPlugins({ category = null, slot = null, enabledOnly = false, status = null } = {}) {
    const ordered = getOrderedEntries();
    const result = [];
    for (const entry of ordered) {
      if (category && entry.category !== category) continue;
      if (slot && !entry.slots.includes(slot)) continue;
      if (enabledOnly && !entry.enabled) continue;
      if (status && entry.status !== status) continue;
      result.push(toPublicDescriptor(entry));
    }
    return result;
  }

  function subscribe(listener) {
    if (typeof listener !== 'function') {
      throw new TypeError('pluginRegistry.subscribe expects a function listener');
    }
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  }

  async function runContextHooks(context = {}) {
    const segments = [];
    const stateFragments = [];
    const errors = [];
    const ordered = getOrderedEntries();

    for (const entry of ordered) {
      if (!entry.enabled || typeof entry.hooks.onContextBuild !== 'function') continue;
      try {
        const res = await entry.hooks.onContextBuild(cloneValue(context));
        if (!res) continue;
        if (typeof res === 'string') {
          const text = res.trim();
          if (text) {
            segments.push({ pluginId: entry.id, text });
          }
        } else if (typeof res === 'object') {
          const promptText =
            typeof res.promptSegment === 'string'
              ? res.promptSegment.trim()
              : typeof res.text === 'string'
                ? res.text.trim()
                : '';
          if (promptText) {
            segments.push({ pluginId: entry.id, text: promptText });
          }
          if (res.stateFragment !== undefined && res.stateFragment !== null) {
            stateFragments.push({
              pluginId: entry.id,
              state: cloneValue(res.stateFragment)
            });
          }
        }
      } catch (err) {
        errors.push({
          pluginId: entry.id,
          hook: 'onContextBuild',
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }

    const mergedPrompt = segments.map((s) => s.text).join('\n');
    return {
      segments,
      stateFragments,
      mergedPrompt,
      errors
    };
  }

  async function runBeforeSendHooks(payload = {}) {
    const current = payload && typeof payload === 'object' ? cloneValue(payload) : { text: String(payload ?? '') };
    if (!current.pluginMeta || typeof current.pluginMeta !== 'object') {
      current.pluginMeta = {};
    }
    const metadata = {};
    const errors = [];
    const ordered = getOrderedEntries();

    for (const entry of ordered) {
      if (!entry.enabled || typeof entry.hooks.onBeforeSend !== 'function') continue;
      try {
        const res = await entry.hooks.onBeforeSend(cloneValue(current));
        if (!res || typeof res !== 'object') continue;

        if (res.meta && typeof res.meta === 'object') {
          const clonedMeta = cloneValue(res.meta);
          current.pluginMeta[entry.id] = clonedMeta;
          metadata[entry.id] = clonedMeta;
        }
        if (Array.isArray(res.contextHints) && res.contextHints.length > 0) {
          const existingHints = Array.isArray(current.contextHints) ? current.contextHints : [];
          const cleanHints = res.contextHints
            .filter((h) => typeof h === 'string' && h.trim())
            .map((h) => h.trim());
          current.contextHints = existingHints.concat(cleanHints);
        }
        if (res.patch && typeof res.patch === 'object') {
          for (const [key, val] of Object.entries(res.patch)) {
            if (key === 'pluginMeta' || key === 'text') continue;
            current[key] = cloneValue(val);
          }
        }
      } catch (err) {
        errors.push({
          pluginId: entry.id,
          hook: 'onBeforeSend',
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }

    return {
      payload: current,
      metadata,
      errors
    };
  }

  async function runTurnFinishedHooks(turnInfo = {}) {
    const results = [];
    const errors = [];
    const ordered = getOrderedEntries();

    for (const entry of ordered) {
      if (!entry.enabled || typeof entry.hooks.onTurnFinished !== 'function') continue;
      try {
        const res = await entry.hooks.onTurnFinished(cloneValue(turnInfo));
        results.push({
          pluginId: entry.id,
          result: res === undefined ? null : cloneValue(res)
        });
      } catch (err) {
        errors.push({
          pluginId: entry.id,
          hook: 'onTurnFinished',
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }

    return { results, errors };
  }

  async function runSleepHooks(dreamCtx = {}) {
    const results = [];
    const hints = [];
    const errors = [];
    const ordered = getOrderedEntries();

    for (const entry of ordered) {
      const hookFn = entry.hooks.onSleepConsolidate || entry.hooks.onSleep;
      if (!entry.enabled || typeof hookFn !== 'function') continue;
      try {
        const res = await hookFn(cloneValue(dreamCtx));
        results.push({
          pluginId: entry.id,
          result: res === undefined ? null : cloneValue(res)
        });
        if (typeof res === 'string' && res.trim()) {
          hints.push({ pluginId: entry.id, text: res.trim() });
        } else if (res && typeof res === 'object') {
          const note =
            typeof res.hint === 'string'
              ? res.hint.trim()
              : typeof res.dreamHint === 'string'
                ? res.dreamHint.trim()
                : typeof res.note === 'string'
                  ? res.note.trim()
                  : '';
          if (note) {
            hints.push({ pluginId: entry.id, text: note });
          }
        }
      } catch (err) {
        errors.push({
          pluginId: entry.id,
          hook: 'onSleepConsolidate',
          message: err instanceof Error ? err.message : String(err)
        });
      }
    }

    return { results, hints, errors };
  }

  if (includeUpcoming) {
    for (const upcoming of BUILT_IN_UPCOMING_PLUGINS) {
      register(upcoming);
    }
  }

  return {
    register,
    unregister,
    setEnabled,
    getPlugin,
    listPlugins,
    subscribe,
    runContextHooks,
    runBeforeSendHooks,
    runTurnFinishedHooks,
    runSleepHooks
  };
}
