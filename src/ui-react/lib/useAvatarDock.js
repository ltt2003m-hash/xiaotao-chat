import { useRef, useState } from 'react';

const placementKey = 'companion_v4_avatar_dock';
const defaultPlacement = { side: 'right', edge: 'bottom' };
// Keep in sync with .avatar-dock bottom offset in app.css (clears composer + tab bar).
const DOCK_BOTTOM_PX = 184;

function getPlacement() {
  try {
    const saved = JSON.parse(localStorage.getItem(placementKey));
    if (['left', 'right'].includes(saved?.side) && ['top', 'bottom'].includes(saved?.edge)) {
      return saved;
    }
  } catch {}
  return defaultPlacement;
}

function clamp(value, min, max) {
  return Math.max(min, Math.min(Math.max(min, max), value));
}

export function useAvatarDock() {
  const [placement, setPlacement] = useState(getPlacement);
  const [dragPosition, setDragPosition] = useState(null);
  const dragRef = useRef(null);
  const panelRef = useRef(null);

  function savePlacement(next) {
    setPlacement(next);
    try { localStorage.setItem(placementKey, JSON.stringify(next)); } catch {}
  }

  function getDragPosition(event) {
    const { x, y, rect } = dragRef.current;
    const bottom = Math.max(12, window.innerHeight - DOCK_BOTTOM_PX - rect.height);
    return {
      left: clamp(rect.left + event.clientX - x, 12, window.innerWidth - 12 - rect.width),
      top: clamp(rect.top + event.clientY - y, Math.min(120, bottom), bottom)
    };
  }

  function finishDrag(event, snap = false) {
    const gesture = dragRef.current;
    if (!gesture || event.pointerId !== gesture.id) return;
    if (snap && gesture.moved) {
      const { left, top } = getDragPosition(event);
      savePlacement({
        side: left + gesture.rect.width / 2 < window.innerWidth / 2 ? 'left' : 'right',
        edge: top + gesture.rect.height / 2 < (120 + window.innerHeight - DOCK_BOTTOM_PX) / 2 ? 'top' : 'bottom'
      });
    }
    dragRef.current = null;
    setDragPosition(null);
  }

  const handleProps = {
    onPointerDown(event) {
      if (event.button !== 0 || !event.isPrimary || !panelRef.current) return;
      dragRef.current = {
        id: event.pointerId, x: event.clientX, y: event.clientY,
        rect: panelRef.current.getBoundingClientRect(), moved: false
      };
      event.currentTarget.setPointerCapture(event.pointerId);
    },
    onPointerMove(event) {
      const gesture = dragRef.current;
      if (!gesture || event.pointerId !== gesture.id) return;
      if (!gesture.moved && Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) < 5) return;
      gesture.moved = true;
      setDragPosition(getDragPosition(event));
    },
    onPointerUp(event) { finishDrag(event, true); },
    onPointerCancel(event) { finishDrag(event); },
    onLostPointerCapture(event) { finishDrag(event); },
    onKeyDown(event) {
      const keys = {
        ArrowLeft: { side: 'left' }, ArrowRight: { side: 'right' },
        ArrowUp: { edge: 'top' }, ArrowDown: { edge: 'bottom' }
      };
      const next = keys[event.key];
      if (!next) return;
      event.preventDefault();
      savePlacement({ ...placement, ...next });
    }
  };

  return { panelRef, placement, dragPosition, handleProps };
}
