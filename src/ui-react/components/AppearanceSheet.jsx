import React from 'react';
import { Check } from 'lucide-react';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { AVATAR_SIZES, COLOR_MODES, PALETTES } from '../lib/appearance.js';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

function Section({ title, right, children }) {
  return (
    <section className="space-y-2.5">
      <div className="flex items-center justify-between px-1">
        <h3 className="text-[12.5px] font-semibold text-[var(--text-muted)]">{title}</h3>
        {right && <span className="text-[12px] font-semibold text-[var(--accent-main)]">{right}</span>}
      </div>
      {children}
    </section>
  );
}

function Toggle({ label, hint, checked, onChange }) {
  return (
    <div className="flex items-center justify-between gap-3 px-4 py-3">
      <div className="min-w-0">
        <div className="text-[14px] font-medium text-[var(--text-ink)]">{label}</div>
        {hint && <div className="mt-0.5 text-[12px] text-[var(--text-muted)]">{hint}</div>}
      </div>
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label}
        onClick={() => {
          haptic('tap');
          onChange(!checked);
        }}
        className={cn(
          'press relative inline-flex h-7 w-12 shrink-0 items-center rounded-full p-0.5 cursor-pointer',
          checked ? 'bg-[var(--accent-main)] text-[var(--accent-ink)]' : 'bg-[var(--border-strong)] text-[var(--text-ink)]'
        )}
      >
        <span
          aria-hidden="true"
          className={cn(
            'tx-transform block size-6 rounded-full bg-[var(--bg-surface)] shadow-[0_2px_6px_rgba(0,0,0,0.18)]',
            checked ? 'translate-x-5' : 'translate-x-0'
          )}
        />
      </button>
    </div>
  );
}

const PREVIEW_STAGE_HEIGHT = {
  sm: 'h-[48px]',
  md: 'h-[82px]',
  lg: 'h-[116px]'
};

/** Vertical iPhone silhouette live preview reflecting palette, avatarSize, and Day/Night. */
function IphoneSilhouettePreview({ portraitUrl, name, avatarSize }) {
  return (
    <div className="flex justify-center py-1">
      <div
        data-appearance-preview="true"
        aria-label="外观实时预览"
        className="relative flex h-[256px] w-[164px] flex-col overflow-hidden rounded-[24px] border-[3px] border-[var(--border-strong)] bg-[var(--bg-canvas)] p-2 shadow-[var(--shadow-float)]"
      >
        {/* Dynamic Island pill */}
        <div className="mx-auto mb-1.5 h-[10px] w-[42px] shrink-0 rounded-full bg-[var(--text-ink)]/85" />

        {/* Live stage preview scaling with 小 / 中 / 大 */}
        <div
          className={cn(
            'tx-surface stage-wallpaper relative w-full shrink-0 overflow-hidden rounded-[16px] border border-[var(--border-hairline)]',
            PREVIEW_STAGE_HEIGHT[avatarSize] || PREVIEW_STAGE_HEIGHT.md
          )}
        >
          <img
            src={portraitUrl || './assets/xiaotao-idle.webp'}
            alt={name}
            className="h-full w-full object-cover object-top"
          />
          <span className="absolute bottom-1 left-1.5 rounded-full bg-[var(--bg-surface)]/85 px-1.5 py-0.5 text-[8.5px] font-bold text-[var(--text-ink)]">
            {name}
          </span>
        </div>

        {/* Mini live bubbles */}
        <div className="mt-2 flex flex-1 flex-col justify-end gap-1.5 overflow-hidden">
          <div className="w-fit max-w-[85%] rounded-[10px] rounded-bl-[6px] bg-[var(--bg-surface)] px-2 py-1 text-[9.5px] text-[var(--text-ink)] shadow-[var(--shadow-card)]">
            今天也想见你～
          </div>
          <div className="ml-auto w-fit max-w-[85%] rounded-[10px] rounded-br-[6px] bg-[var(--accent-fill)] px-2 py-1 text-[9.5px] font-semibold text-[var(--accent-fill-ink)]">
            我也是！
          </div>
        </div>

        {/* Mini pill composer */}
        <div className="mt-2 flex h-5 shrink-0 items-center justify-between rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-1.5">
          <span className="h-1.5 w-12 rounded-full bg-[var(--border-strong)]" />
          <span className="size-3 rounded-full bg-[var(--accent-fill)]" />
        </div>
      </div>
    </div>
  );
}

export function AppearanceSheet({
  open,
  onOpenChange,
  appearance,
  onChange,
  feedbackSettings,
  onFeedbackChange,
  portraitUrl,
  characterName = '小涛',
  autoPaletteReady = true
}) {
  const activePaletteMeta = PALETTES.find((p) => p.id === appearance.palette) || PALETTES[1];

  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="外观"
      subtitle="挑一个让你心情变好的颜色"
      widthClass="lg:w-[420px]"
    >
      <div className="space-y-5 pb-2">
        <IphoneSilhouettePreview
          portraitUrl={portraitUrl}
          name={characterName}
          avatarSize={appearance.avatarSize}
        />

        <Section title="主题色" right={activePaletteMeta?.name}>
          <div
            data-swatch-bar="true"
            className="flex items-center justify-between gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] px-2 py-2"
          >
            {PALETTES.map((p) => {
              const selected = appearance.palette === p.id;
              const isAuto = p.id === 'auto';
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`主题色：${p.name}`}
                  title={p.name}
                  disabled={isAuto && !autoPaletteReady}
                  onClick={() => {
                    haptic('tap');
                    onChange({ palette: p.id });
                  }}
                  style={isAuto ? undefined : { backgroundColor: p.fill }}
                  className={cn(
                    'press relative inline-flex size-8 sm:size-9 shrink-0 items-center justify-center rounded-full disabled:opacity-40 cursor-pointer',
                    selected
                      ? 'border-2 border-[var(--text-ink)] ring-2 ring-[var(--accent-ring)] ring-offset-2 ring-offset-[var(--bg-canvas)]'
                      : 'border border-[var(--border-hairline)]'
                  )}
                >
                  {isAuto && (
                    <img
                      src={portraitUrl || './assets/xiaotao-idle.webp'}
                      alt=""
                      className="h-full w-full rounded-full object-cover object-top"
                    />
                  )}
                </button>
              );
            })}
          </div>
        </Section>

        <Section title="虚拟形象大小">
          <div className="grid grid-cols-3 gap-1 rounded-full border border-[var(--border-hairline)] bg-[var(--bg-canvas)] p-1">
            {AVATAR_SIZES.map((s) => {
              const selected = appearance.avatarSize === s.id;
              return (
                <button
                  key={s.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    haptic('tap');
                    onChange({ avatarSize: s.id });
                  }}
                  className={cn(
                    'press h-10 rounded-full text-[14px] font-semibold cursor-pointer',
                    selected
                      ? 'bg-[var(--accent-fill)] text-[var(--accent-fill-ink)] shadow-[0_6px_14px_-8px_rgb(var(--accent-rgb)/0.9)]'
                      : 'text-[var(--text-muted)] hover:text-[var(--text-ink)]'
                  )}
                >
                  {s.label}
                </button>
              );
            })}
          </div>
        </Section>

        <Section title="显示模式">
          <div className="overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
            {COLOR_MODES.map((m, idx) => {
              const selected = appearance.mode === m.id;
              return (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => {
                    haptic('tap');
                    onChange({ mode: m.id });
                  }}
                  className={cn(
                    'press flex w-full items-center justify-between px-4 py-3.5 text-left text-[14px] font-medium text-[var(--text-ink)] hover:bg-[var(--bg-subtle)] cursor-pointer',
                    idx > 0 && 'border-t border-[var(--border-hairline)]'
                  )}
                >
                  {m.label}
                  {selected && <Check className="size-4 text-[var(--accent-main)]" strokeWidth={2.8} />}
                </button>
              );
            })}
          </div>
        </Section>

        <Section title="陪伴触感与小宠">
          <div className="divide-y divide-[var(--border-hairline)] overflow-hidden rounded-[16px] border border-[var(--border-hairline)] bg-[var(--bg-canvas)]">
            <Toggle
              label="输入框小分身"
              hint={`${characterName}的 Q 版会趴在输入框上陪你`}
              checked={appearance.pet}
              onChange={(v) => onChange({ pet: v })}
            />
            <Toggle
              label="触感震动"
              hint="点按、发送、互动时轻轻震一下"
              checked={feedbackSettings.haptics}
              onChange={(v) => onFeedbackChange({ haptics: v })}
            />
            <Toggle
              label="轻提示音"
              hint="很小声的“啵”"
              checked={feedbackSettings.sound}
              onChange={(v) => onFeedbackChange({ sound: v })}
            />
          </div>
        </Section>
      </div>
    </ResponsiveDrawer>
  );
}
