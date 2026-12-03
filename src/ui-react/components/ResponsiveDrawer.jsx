import React, { useEffect, useState } from 'react';
import { Drawer } from 'vaul';
import { X } from 'lucide-react';
import { cn } from '../lib/cn.js';

function useIsDesktop(breakpoint = 1024) {
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= breakpoint : true
  );

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const mq = window.matchMedia(`(min-width: ${breakpoint}px)`);
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener('change', update);
    return () => mq.removeEventListener('change', update);
  }, [breakpoint]);

  return isDesktop;
}

/**
 * Responsive secondary workspace container:
 * - Mobile (< 1024px): Vaul iOS-grade swipe-down bottom sheet
 * - Desktop (>= 1024px): Calm right-side sheet with hairline border & ambient elevation
 */
export function ResponsiveDrawer({
  open,
  onOpenChange,
  title,
  subtitle,
  children,
  footer,
  widthClass = 'lg:w-[500px]'
}) {
  const isDesktop = useIsDesktop(1024);

  return (
    <Drawer.Root
      open={open}
      onOpenChange={onOpenChange}
      direction={isDesktop ? 'right' : 'bottom'}
      shouldScaleBackground={false}
    >
      <Drawer.Portal>
        <Drawer.Overlay className="fixed inset-0 z-40 bg-black/32 backdrop-blur-[2px]" />
        <Drawer.Content
          aria-describedby={undefined}
          className={cn(
            'fixed z-50 flex flex-col bg-[var(--bg-surface)] text-[var(--text-ink)] border-[var(--border-hairline)] shadow-[var(--shadow-float)] outline-none',
            isDesktop
              ? cn('top-0 right-0 bottom-0 h-full w-[460px] max-w-[92vw] border-l rounded-l-[24px]', widthClass)
              : 'left-0 right-0 bottom-0 max-h-[88dvh] rounded-t-[24px] border-t'
          )}
        >
          {!isDesktop && (
            <div className="flex justify-center pt-3 pb-1 shrink-0">
              <div className="h-1 w-10 rounded-full bg-[var(--border-strong)]" />
            </div>
          )}

          <div className="flex items-start justify-between gap-3 px-5 pt-4 pb-3.5 border-b border-[var(--border-hairline)] shrink-0">
            <div className="min-w-0">
              <Drawer.Title className="text-[16px] font-semibold tracking-[-0.01em] text-[var(--text-ink)]">
                {title}
              </Drawer.Title>
              {subtitle && (
                <p className="mt-0.5 text-[12.5px] leading-relaxed text-[var(--text-muted)]">
                  {subtitle}
                </p>
              )}
            </div>
            <button
              type="button"
              onClick={() => onOpenChange(false)}
              aria-label="关闭面板"
              className="tx-surface shrink-0 inline-flex h-8 w-8 items-center justify-center rounded-[10px] text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-ink)] cursor-pointer"
            >
              <X className="h-4 w-4" strokeWidth={1.75} />
            </button>
          </div>

          <div className="clean-scroll flex-1 overflow-y-auto px-5 py-4">
            {children}
          </div>

          {footer && (
            <div className="shrink-0 border-t border-[var(--border-hairline)] px-5 py-3.5 bg-[var(--bg-surface)] safe-bottom">
              {footer}
            </div>
          )}
        </Drawer.Content>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
