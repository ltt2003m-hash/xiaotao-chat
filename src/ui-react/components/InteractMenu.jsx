import React, { useEffect, useRef } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { ArrowUpFromLine, Flower2, Hand, Heart, Moon, Pointer } from 'lucide-react';

export const INTERACT_ACTIONS = [
  { id: 'pat', label: '摸摸头', icon: Hand },
  { id: 'poke', label: '戳戳脸', icon: Pointer },
  { id: 'heart', label: '比个心', icon: Heart },
  { id: 'flower', label: '送花花', icon: Flower2 },
  { id: 'lift', label: '举高高', icon: ArrowUpFromLine },
  { id: 'night', label: '说晚安', icon: Moon }
];

/** Floating 3×2 interaction menu anchored under the header gift button. */
export function InteractMenu({ open, onClose, onAction, triggerRef }) {
  const menuRef = useRef(null);

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        onClose?.();
        triggerRef?.current?.focus?.();
      }
    };
    const onPointerDown = (e) => {
      if (!menuRef.current?.contains(e.target) && !triggerRef?.current?.contains(e.target)) {
        onClose?.();
      }
    };
    document.addEventListener('keydown', onKeyDown);
    document.addEventListener('pointerdown', onPointerDown);
    const first = menuRef.current?.querySelector('button');
    first?.focus?.({ preventScroll: true });
    return () => {
      document.removeEventListener('keydown', onKeyDown);
      document.removeEventListener('pointerdown', onPointerDown);
    };
  }, [open, onClose, triggerRef]);

  return (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={menuRef}
          role="menu"
          aria-label="互动小动作"
          initial={{ opacity: 0, y: -8, scale: 0.94 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -6, scale: 0.96 }}
          transition={{ type: 'spring', stiffness: 520, damping: 32 }}
          style={{ transformOrigin: 'top right' }}
          className="glass absolute right-3 top-[66px] z-40 grid w-[264px] grid-cols-3 gap-1.5 rounded-[24px] border border-[var(--border-hairline)] p-2 shadow-[var(--shadow-float)] sm:right-5"
        >
          {INTERACT_ACTIONS.map(({ id, label, icon: Icon }) => (
            <button
              key={id}
              type="button"
              role="menuitem"
              onClick={(e) => onAction?.(id, e.currentTarget)}
              className="press flex flex-col items-center gap-1.5 rounded-[16px] px-1 py-2.5 text-[12px] font-semibold text-[var(--text-ink)] hover:bg-[var(--accent-soft)] cursor-pointer"
            >
              <span className="inline-flex size-10 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[var(--accent-main)]">
                <Icon className="size-[18px]" strokeWidth={2.2} />
              </span>
              {label}
            </button>
          ))}
        </motion.div>
      )}
    </AnimatePresence>
  );
}
