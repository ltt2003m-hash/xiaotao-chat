import React from 'react';
import { motion } from 'motion/react';
import { BookHeart, Gamepad2, MessageCircleHeart, Palette, Settings2 } from 'lucide-react';
import { cn } from '../lib/cn.js';
import { haptic } from '../lib/feedback.js';

const TABS = [
  { id: 'chat', label: '聊天', ariaLabel: '回到聊天', icon: MessageCircleHeart },
  { id: 'memory', label: '记忆', ariaLabel: '记忆与梦境', icon: BookHeart },
  { id: 'play', label: '玩法', ariaLabel: '打开玩法与插件扩展坞', icon: Gamepad2 },
  { id: 'look', label: '外观', ariaLabel: '外观与主题', icon: Palette },
  { id: 'settings', label: '设置', ariaLabel: '连接与模型设置', icon: Settings2 }
];

/**
 * Dual-form Muse navigation:
 *   Mobile (<1024px): Frosted 5-slot floating pill tab bar at the bottom.
 *   Desktop (>=1024px): Far-left 56px vertical Icon Rail.
 */
export function TabBar({ active = 'chat', onSelect, inert = false, badges = {} }) {
  return (
    <nav
      inert={inert}
      aria-label="主导航"
      className={cn(
        'order-last shrink-0 px-3 pb-[max(10px,env(safe-area-inset-bottom))] pt-1 sm:px-6',
        'lg:order-first lg:flex lg:h-full lg:w-[56px] lg:flex-col lg:items-center lg:border-r lg:border-[var(--border-hairline)] lg:bg-[var(--bg-surface)]/75 lg:px-0 lg:py-4'
      )}
    >
      <div
        className={cn(
          'glass mx-auto grid h-[60px] max-w-[440px] grid-cols-5 rounded-full border border-[var(--border-hairline)] p-1 shadow-[var(--shadow-float)]',
          'lg:mx-0 lg:flex lg:h-auto lg:w-full lg:max-w-none lg:flex-col lg:items-center lg:gap-2 lg:rounded-none lg:border-0 lg:bg-transparent lg:p-0 lg:shadow-none lg:backdrop-blur-none'
        )}
      >
        {TABS.map(({ id, label, ariaLabel, icon: Icon }) => {
          const isActive = active === id;
          return (
            <button
              key={id}
              type="button"
              aria-label={ariaLabel}
              aria-current={isActive ? 'page' : undefined}
              title={ariaLabel}
              onClick={() => {
                haptic('soft');
                onSelect?.(id);
              }}
              className={cn(
                'press relative flex flex-col items-center justify-center gap-0.5 rounded-full text-[10.5px] font-semibold cursor-pointer',
                'lg:size-10 lg:gap-0',
                isActive ? 'text-[var(--accent-fill-ink)]' : 'text-[var(--text-muted)] hover:text-[var(--text-ink)] lg:hover:bg-[var(--bg-subtle)]'
              )}
            >
              {isActive && (
                <motion.span
                  layoutId="tabbar-blob"
                  aria-hidden="true"
                  transition={{ type: 'spring', stiffness: 520, damping: 34 }}
                  className="absolute inset-0 rounded-full bg-[var(--accent-fill)] shadow-[0_8px_18px_-8px_rgb(var(--accent-rgb)/0.9)]"
                />
              )}
              <span className="relative">
                <Icon className="size-[19px]" strokeWidth={isActive ? 2.4 : 2} />
                {badges[id] && (
                  <span
                    aria-hidden="true"
                    className="absolute -right-1 -top-0.5 size-2 rounded-full border-[1.5px] border-[var(--bg-surface)] bg-[var(--pop)]"
                  />
                )}
              </span>
              <span className="relative lg:sr-only">{label}</span>
            </button>
          );
        })}
      </div>
    </nav>
  );
}
