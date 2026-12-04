import React, { useEffect, useState } from 'react';
import { Blocks, CheckCircle2, Clock, SlidersHorizontal, Sparkles } from 'lucide-react';
import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../../core/pluginRegistry.js';
import { PluginSlotRenderer } from '../plugins/PluginSlot.jsx';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { cn } from '../lib/cn.js';

const CATEGORY_LABEL = {
  [PLUGIN_CATEGORIES.GAMEPLAY]: '互动玩法',
  [PLUGIN_CATEGORIES.RITUAL]: '生活仪式',
  [PLUGIN_CATEGORIES.SKILL]: '能力扩展',
  [PLUGIN_CATEGORIES.AVATAR]: '化身驱动',
  [PLUGIN_CATEGORIES.CHANNEL]: '外部通道'
};

const SLOT_LABEL = {
  [PLUGIN_SLOTS.STAGE_TOOLBAR]: '舞台工具栏',
  [PLUGIN_SLOTS.COMPOSER_DOCK]: '输入舱扩展',
  [PLUGIN_SLOTS.DRAWER_TAB]: '抽屉工作区',
  [PLUGIN_SLOTS.STAGE_OVERLAY]: '舞台悬浮层'
};

const SHORT_TAB_LABEL = {
  builtin_watch_together: '陪我看',
  builtin_focus_pomodoro: '番茄钟',
  builtin_late_night_sleep: '深夜伴眠'
};

export function PluginDockDrawer({
  open,
  onOpenChange,
  initialTab = 'overview',
  plugins = [],
  pluginSlotContext = {},
  onTogglePlugin
}) {
  const [activeTab, setActiveTab] = useState(initialTab);

  const readyPlugins = plugins.filter((p) => p.status !== 'planned');
  const plannedPlugins = plugins.filter((p) => p.status === 'planned');
  const drawerTabPlugins = readyPlugins.filter(
    (p) => p.enabled && Array.isArray(p.slots) && p.slots.includes(PLUGIN_SLOTS.DRAWER_TAB)
  );

  useEffect(() => {
    if (open) {
      setActiveTab(initialTab || 'overview');
    }
  }, [open, initialTab]);

  // If the currently open plugin tab gets disabled, fall back gracefully to overview
  useEffect(() => {
    if (activeTab !== 'overview' && !drawerTabPlugins.some((p) => p.id === activeTab)) {
      setActiveTab('overview');
    }
  }, [activeTab, drawerTabPlugins]);

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="玩法与插件扩展坞"
      subtitle="4 类标准 UI 插槽与 4 类全异常隔离生命周期钩子已全部打通，单个插件异常绝不影响主对话。"
      widthClass="lg:w-[520px]"
    >
      <div className="space-y-4">
        {/* Dynamic drawer_tab selector bar */}
        <div
          role="tablist"
          aria-label="插件扩展工作区"
          data-slot-host="drawer_tab"
          className="flex items-center gap-1 overflow-x-auto rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1"
        >
          <button
            type="button"
            role="tab"
            aria-selected={activeTab === 'overview'}
            onClick={() => setActiveTab('overview')}
            className={cn(
              'tx-surface shrink-0 h-8 px-3 rounded-[10px] text-[12.5px] font-medium cursor-pointer',
              activeTab === 'overview'
                ? 'bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-[var(--shadow-card)]'
                : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
            )}
          >
            插件总览
          </button>

          {drawerTabPlugins.map((plugin) => {
            const selected = activeTab === plugin.id;
            return (
              <button
                key={plugin.id}
                type="button"
                role="tab"
                aria-selected={selected}
                onClick={() => setActiveTab(plugin.id)}
                className={cn(
                  'tx-surface shrink-0 h-8 px-3 rounded-[10px] text-[12.5px] font-medium cursor-pointer',
                  selected
                    ? 'bg-[var(--bg-surface)] text-[var(--accent-main)] shadow-[var(--shadow-card)]'
                    : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                )}
              >
                {SHORT_TAB_LABEL[plugin.id] || plugin.name}
              </button>
            );
          })}
        </div>

        {/* Dynamic drawer_tab workspace */}
        {activeTab !== 'overview' ? (
          <PluginSlotRenderer
            slot={PLUGIN_SLOTS.DRAWER_TAB}
            plugins={plugins}
            pluginId={activeTab}
            context={pluginSlotContext}
          />
        ) : (
          <div className="space-y-5">
            {/* Architecture slot indicator */}
            <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5">
              <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-ink)]">
                <Blocks className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
                已打通的 4 类标准 UI 插槽
              </div>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {Object.entries(SLOT_LABEL).map(([slotKey, label]) => {
                  const count = readyPlugins.filter(
                    (p) => p.enabled && Array.isArray(p.slots) && p.slots.includes(slotKey)
                  ).length;
                  return (
                    <span
                      key={slotKey}
                      className="inline-flex items-center gap-1 rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--text-muted)]"
                    >
                      <span>{label}</span>
                      <span className="tabular-nums font-semibold text-[var(--accent-main)]">{count}</span>
                    </span>
                  );
                })}
              </div>
              <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
                支持 <code>onContextBuild</code>、<code>onBeforeSend</code>、<code>onTurnFinished</code>、<code>onSleepConsolidate</code> 四个隔离钩子。
              </p>
            </div>

            {/* Live Ready Plugins */}
            {readyPlugins.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold text-[var(--text-muted)]">
                    已就绪陪伴插件（{readyPlugins.length}）
                  </h3>
                  <span className="tabular-nums text-[11.5px] text-[var(--accent-main)]">
                    已启用 {readyPlugins.filter((p) => p.enabled).length} 项
                  </span>
                </div>
                {readyPlugins.map((plugin) => {
                  const hasTab =
                    plugin.enabled &&
                    Array.isArray(plugin.slots) &&
                    plugin.slots.includes(PLUGIN_SLOTS.DRAWER_TAB);
                  return (
                    <div
                      key={plugin.id}
                      className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <CheckCircle2
                              className={cn(
                                'h-4 w-4 shrink-0',
                                plugin.enabled ? 'text-[var(--accent-main)]' : 'text-[var(--text-muted)]'
                              )}
                              strokeWidth={1.8}
                            />
                            <span className="text-[14px] font-semibold text-[var(--text-ink)]">
                              {plugin.name}
                            </span>
                            <span className="rounded-[6px] bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]">
                              {CATEGORY_LABEL[plugin.category] || '插件'}
                            </span>
                          </div>
                          <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                            {plugin.shortDesc}
                          </p>
                        </div>

                        <button
                          type="button"
                          onClick={() => onTogglePlugin?.(plugin.id, !plugin.enabled)}
                          className={cn(
                            'tx-surface shrink-0 h-8 px-3 rounded-[10px] text-[12.5px] font-medium cursor-pointer',
                            plugin.enabled
                              ? 'bg-[var(--accent-main)] text-[var(--accent-ink)] hover:bg-[var(--accent-hover)]'
                              : 'border border-[var(--border-hairline)] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
                          )}
                        >
                          {plugin.enabled ? '已启用' : '启用'}
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 pt-0.5">
                        <div className="flex flex-wrap gap-1.5">
                          {(plugin.slots || []).map((slot) => (
                            <span
                              key={slot}
                              className="rounded-[6px] bg-[var(--bg-canvas)] border border-[var(--border-hairline)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                            >
                              {SLOT_LABEL[slot] || slot}
                            </span>
                          ))}
                        </div>
                        {hasTab && (
                          <button
                            type="button"
                            onClick={() => setActiveTab(plugin.id)}
                            className="tx-surface shrink-0 inline-flex items-center gap-1 h-7 px-2.5 rounded-[10px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)] text-[11.5px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer"
                          >
                            <SlidersHorizontal className="h-3 w-3 text-[var(--accent-main)]" />
                            打开面板
                          </button>
                        )}
                      </div>
                    </div>
                  );
                })}
              </section>
            )}

            {/* Upcoming planned gameplay plugins */}
            {plannedPlugins.length > 0 && (
              <section className="space-y-2.5">
                <div className="flex items-center justify-between">
                  <h3 className="text-[12.5px] font-semibold text-[var(--text-muted)]">
                    后续规划中的陪伴玩法
                  </h3>
                  <span className="tabular-nums text-[11.5px] text-[var(--text-muted)]">
                    {plannedPlugins.length} 项预留契约
                  </span>
                </div>

                <div className="space-y-2.5">
                  {plannedPlugins.map((plugin) => (
                    <div
                      key={plugin.id}
                      className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/55 p-3.5"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-2 min-w-0">
                          <Sparkles className="h-3.5 w-3.5 text-[var(--accent-main)] shrink-0" strokeWidth={1.7} />
                          <span className="truncate text-[14px] font-semibold text-[var(--text-ink)]">
                            {plugin.name}
                          </span>
                        </div>
                        <span className="inline-flex items-center gap-1 shrink-0 rounded-[6px] bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-muted)]">
                          <Clock className="h-3 w-3" strokeWidth={1.7} />
                          {plugin.phase || '规划中'}
                        </span>
                      </div>
                      <p className="mt-1.5 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                        {plugin.shortDesc}
                      </p>
                      {plugin.slots?.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5">
                          {plugin.slots.map((slot) => (
                            <span
                              key={slot}
                              className="rounded-[6px] bg-[var(--bg-surface)] border border-[var(--border-hairline)] px-1.5 py-0.5 text-[11px] text-[var(--text-muted)]"
                            >
                              {SLOT_LABEL[slot] || slot}
                            </span>
                          ))}
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              </section>
            )}
          </div>
        )}
      </div>
    </ResponsiveDrawer>
  );
}
