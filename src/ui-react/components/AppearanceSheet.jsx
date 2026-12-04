import React from 'react';
import { Check, Sparkles } from 'lucide-react';
import { ResponsiveDrawer } from './ResponsiveDrawer.jsx';
import { AVATAR_SIZES, COLOR_MODES, PALETTES } from '../lib/appearance.js';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

function Section({ title, children }) {
  return (
    <section className="space-y-2.5">
      <h3 className="px-1 text-[12.5px] font-semibold text-[var(--text-muted)]">{title}</h3>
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

/** Live mini preview of the chat skin in the current palette. */
function SkinPreview({ portraitUrl, name }) {
  return (
    <div className="stage-wallpaper overflow-hidden rounded-[24px] border border-[var(--border-hairline)] p-4">
      <div className="flex items-center gap-2">
        <img src={portraitUrl || './assets/xiaotao-idle.webp'} alt="" className="size-8 rounded-full border-2 border-[var(--accent-fill)] object-cover" />
        <span className="text-[13px] font-bold text-[var(--text-ink)]">{name}</span>
      </div>
      <div className="mt-3 space-y-2">
        <div className="w-fit max-w-[80%] rounded-[24px] rounded-bl-[6px] bg-[var(--bg-surface)] px-3.5 py-2 text-[13px] text-[var(--text-ink)] shadow-[var(--shadow-card)]">
          今天也想见你～
        </div>
        <div className="ml-auto w-fit max-w-[80%] rounded-[24px] rounded-br-[6px] bg-[var(--accent-fill)] px-3.5 py-2 text-[13px] font-medium text-[var(--accent-fill-ink)]">
          我也是！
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
  return (
    <ResponsiveDrawer
      open={open}
      onOpenChange={onOpenChange}
      title="外观"
      subtitle="挑一个让你心情变好的颜色"
      widthClass="lg:w-[420px]"
    >
      <div className="space-y-6 pb-2">
        <SkinPreview portraitUrl={portraitUrl} name={characterName} />

        <Section title="主题色">
          <div className="grid grid-cols-4 gap-y-3 sm:grid-cols-7">
            {PALETTES.map((p) => {
              const selected = appearance.palette === p.id;
              const isAuto = p.id === 'auto';
              return (
                <button
                  key={p.id}
                  type="button"
                  aria-pressed={selected}
                  aria-label={`主题色：${p.name}`}
                  disabled={isAuto && !autoPaletteReady}
                  onClick={() => {
                    haptic('tap');
                    onChange({ palette: p.id });
                  }}
                  className="press flex flex-col items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)] disabled:opacity-40 cursor-pointer"
                >
                  <span
                    className={cn(
                      'relative inline-flex size-11 items-center justify-center rounded-full',
                      selected && 'ring-[3px] ring-[var(--accent-ring)] ring-offset-2 ring-offset-[var(--bg-surface)]'
                    )}
                    style={isAuto ? undefined : { backgroundColor: p.fill }}
                  >
                    {isAuto && (
                      <img src={portraitUrl || './assets/xiaotao-idle.webp'} alt="" className="size-11 rounded-full object-cover" />
                    )}
                    {isAuto && !selected && (
                      <span className="absolute -bottom-0.5 -right-0.5 inline-flex size-5 items-center justify-center rounded-full border-2 border-[var(--bg-surface)] bg-[var(--text-ink)] text-[var(--bg-surface)]">
                        <Sparkles className="size-2.5" strokeWidth={2.4} />
                      </span>
                    )}
                    {selected && (
                      <span className="absolute inset-0 inline-flex items-center justify-center rounded-full text-[var(--accent-fill-ink)]">
                        <span className="inline-flex size-6 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-ink)] shadow-[0_2px_6px_rgba(0,0,0,0.15)]">
                          <Check className="size-3.5" strokeWidth={3} />
                        </span>
                      </span>
                    )}
                  </span>
                  <span className={cn(selected && 'font-semibold text-[var(--text-ink)]')}>{p.name}</span>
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

        <Section title="头像大小">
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

        <Section title="陪伴小反馈">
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
