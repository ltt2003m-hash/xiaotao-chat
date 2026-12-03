import React from 'react';
import { Blocks, CheckCircle2, Clock, Sparkles } from 'lucide-react';
import { PLUGIN_CATEGORIES, PLUGIN_SLOTS } from '../../core/pluginRegistry.js';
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

export function PluginDockDrawer({
  open,
  onOpenChange,
  plugins = [],
  onTogglePlugin
}) {
  const readyPlugins = plugins.filter((p) => p.status !== 'planned');
  const plannedPlugins = plugins.filter((p) => p.status === 'planned');

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="玩法与插件扩展坞"
      subtitle="已预留 4 类标准 UI 插槽与 4 类全异常隔离生命周期钩子，后续陪伴玩法即插即用。"
      widthClass="lg:w-[500px]"
    >
      <div className="space-y-5">
        {/* Architecture slot indicator */}
        <div className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]/70 p-3.5">
          <div className="flex items-center gap-2 text-[13px] font-semibold text-[var(--text-ink)]">
            <Blocks className="h-4 w-4 text-[var(--accent-main)]" strokeWidth={1.7} />
            已开放的标准插件口子
          </div>
          <div className="mt-2.5 flex flex-wrap gap-1.5">
            {Object.entries(SLOT_LABEL).map(([slotKey, label]) => (
              <span
                key={slotKey}
                className="rounded-[6px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] text-[var(--text-muted)]"
              >
                {label}
              </span>
            ))}
          </div>
          <p className="mt-2 text-[12px] leading-relaxed text-[var(--text-muted)]">
            支持 <code>onContextBuild</code> · <code>onBeforeSend</code> · <code>onTurnFinished</code> · <code>onSleepConsolidate</code> 四个隔离钩子，单插件异常不会影响主对话。
          </p>
        </div>

        {/* Installed ready plugins */}
        {readyPlugins.length > 0 && (
          <section className="space-y-2.5">
            <h3 className="text-[12.5px] font-semibold text-[var(--text-muted)]">
              已就绪插件（{readyPlugins.length}）
            </h3>
            {readyPlugins.map((plugin) => (
              <div
                key={plugin.id}
                className="rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-surface)] p-3.5 flex items-start justify-between gap-3"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="h-4 w-4 text-[var(--accent-main)] shrink-0" strokeWidth={1.8} />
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
                      ? 'bg-[var(--accent-main)] text-white hover:bg-[var(--accent-hover)]'
                      : 'border border-[var(--border-hairline)] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)]'
                  )}
                >
                  {plugin.enabled ? '已启用' : '启用'}
                </button>
              </div>
            ))}
          </section>
        )}

        {/* Upcoming Sprint 2 & Sprint 3 gameplay plugins */}
        <section className="space-y-2.5">
          <div className="flex items-center justify-between">
            <h3 className="text-[12.5px] font-semibold text-[var(--text-muted)]">
              即将接入的陪伴玩法（Sprint 2 / 3）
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
      </div>
    </ResponsiveDrawer>
  );
}
