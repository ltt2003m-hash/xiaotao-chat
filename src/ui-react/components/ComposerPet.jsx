import React, { useEffect, useMemo, useRef, useState } from 'react';
import { burstFromElement, haptic, popSound } from '../lib/feedback.js';

const POKE_LINES = ['(〃ω〃)', '嘿嘿～', '别戳啦 >_<', '在呢在呢', '♡ ♡ ♡', '(｡•ᴗ•｡)'];

function useImageAspect(url) {
  const [aspect, setAspect] = useState(1);
  useEffect(() => {
    if (!url) return undefined;
    let alive = true;
    const img = new Image();
    img.onload = () => {
      if (alive && img.naturalWidth > 0) setAspect(img.naturalHeight / img.naturalWidth);
    };
    img.src = url;
    return () => {
      alive = false;
    };
  }, [url]);
  return aspect;
}

/** Background crop that centres the character's face (from faceRig landmarks) inside a circle. */
function useFaceCrop(faceRig, aspect) {
  return useMemo(() => {
    const le = faceRig?.leftEye || { x: 0.43, y: 0.34 };
    const re = faceRig?.rightEye || { x: 0.57, y: 0.34 };
    const mouth = faceRig?.mouth || { x: 0.5, y: 0.47 };
    const iod = Math.max(0.05, Math.hypot(re.x - le.x, (re.y - le.y) * aspect));
    const cx = (le.x + re.x) / 2;
    const cy = ((le.y + re.y) / 2) * 0.55 + mouth.y * 0.45;
    const scale = Math.min(6, Math.max(1.15, 1 / (iod * 2.7)));
    const imgH = scale * aspect;
    const px = scale > 1 ? (cx * scale - 0.5) / (scale - 1) : 0.5;
    const py = imgH > 1 ? (cy * imgH - 0.5) / (imgH - 1) : 0.5;
    const clamp01 = (v) => Math.min(1, Math.max(0, v));
    return {
      backgroundSize: `${(scale * 100).toFixed(1)}% auto`,
      backgroundPosition: `${(clamp01(px) * 100).toFixed(1)}% ${(clamp01(py) * 100).toFixed(1)}%`
    };
  }, [faceRig, aspect]);
}

/**
 * Q-mini version of the current character perched on the composer edge.
 * Uses expressive SVG eyelid/squint overlays (never whole-circle scaleY squash)
 * and tilts gently toward typing caret progress.
 */
export function ComposerPet({
  name = '小涛',
  portraitUrl,
  faceRig,
  mood = 'idle',
  caretProgress = 0,
  telemetry = null,
  hopSignal = 0
}) {
  const btnRef = useRef(null);
  const aspect = useImageAspect(portraitUrl);
  const crop = useFaceCrop(faceRig, aspect);
  const [transient, setTransient] = useState(null);
  const [line, setLine] = useState('');
  const timerRef = useRef(null);
  const lineTimerRef = useRef(null);
  const lastHopRef = useRef(hopSignal);

  useEffect(() => {
    if (hopSignal === lastHopRef.current) return;
    lastHopRef.current = hopSignal;
    setTransient('hop');
    clearTimeout(timerRef.current);
    timerRef.current = setTimeout(() => setTransient(null), 640);
    burstFromElement(btnRef.current, { kind: 'heart', count: 5, spread: 46 });
  }, [hopSignal]);

  useEffect(() => () => {
    clearTimeout(timerRef.current);
    clearTimeout(lineTimerRef.current);
  }, []);

  const state = transient || mood;
  const bubble = line || (mood === 'thinking' ? 'dots' : mood === 'sleep' ? 'zzz' : '');
  const isHappy = state === 'hop' || state === 'squish' || Number(telemetry?.happySquint) >= 0.35;
  const typingTiltDeg = state === 'typing' ? -5 + Math.min(1, Math.max(0, caretProgress)) * 10 : 0;

  return (
    <button
      ref={btnRef}
      type="button"
      data-state={state}
      aria-label={`戳戳${name}的小分身`}
      title={`戳戳${name}`}
      onClick={() => {
        haptic('soft');
        popSound('pop');
        setTransient('squish');
        clearTimeout(timerRef.current);
        timerRef.current = setTimeout(() => setTransient(null), 540);
        setLine(POKE_LINES[Math.floor(Math.random() * POKE_LINES.length)]);
        clearTimeout(lineTimerRef.current);
        lineTimerRef.current = setTimeout(() => setLine(''), 1500);
        burstFromElement(btnRef.current, { kind: 'heart', count: 6, spread: 52 });
      }}
      className="pet absolute -top-[36px] left-5 z-10 block size-[42px] cursor-pointer select-none"
    >
      <span
        className="pet-body relative block size-full"
        style={typingTiltDeg ? { transform: `rotate(${typingTiltDeg.toFixed(1)}deg)` } : undefined}
      >
        <span
          aria-hidden="true"
          className="pet-face relative block size-full overflow-hidden rounded-full border-[3px] border-[var(--bg-surface)] bg-[var(--bg-stage)] bg-no-repeat shadow-[0_8px_16px_-8px_rgb(var(--accent-rgb)/0.8)]"
          style={portraitUrl ? { backgroundImage: `url("${portraitUrl}")`, ...crop } : undefined}
        >
          {/* Expressive eyelid / happy squint micro-overlay (replaces scaleY circle squash) */}
          <svg
            data-pet-eyelid="true"
            viewBox="0 0 100 100"
            aria-hidden="true"
            className="pet-eyelid pointer-events-none absolute inset-0 h-full w-full"
          >
            {isHappy ? (
              <>
                <path d="M 24 46 Q 34 36 44 46" fill="none" stroke="rgba(42,31,26,0.75)" strokeWidth="4.5" strokeLinecap="round" />
                <path d="M 56 46 Q 66 36 76 46" fill="none" stroke="rgba(42,31,26,0.75)" strokeWidth="4.5" strokeLinecap="round" />
              </>
            ) : (
              <>
                <path d="M 25 44 Q 34 50 43 44" fill="none" stroke="rgba(42,31,26,0.68)" strokeWidth="4" strokeLinecap="round" />
                <path d="M 57 44 Q 66 50 75 44" fill="none" stroke="rgba(42,31,26,0.68)" strokeWidth="4" strokeLinecap="round" />
              </>
            )}
          </svg>
        </span>

        {/* rosy blush */}
        <span aria-hidden="true" className="absolute left-[5px] top-[24px] h-[4.5px] w-[7.5px] rounded-full bg-[#FF7A9A] opacity-55" />
        <span aria-hidden="true" className="absolute right-[5px] top-[24px] h-[4.5px] w-[7.5px] rounded-full bg-[#FF7A9A] opacity-55" />
        {/* paws gripping the composer edge */}
        <span aria-hidden="true" className="absolute -bottom-[3px] left-[7px] h-[9px] w-[11px] rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-fill)]" />
        <span aria-hidden="true" className="absolute -bottom-[3px] right-[7px] h-[9px] w-[11px] rounded-full border-2 border-[var(--bg-surface)] bg-[var(--accent-fill)]" />
      </span>

      {bubble === 'zzz' ? (
        <span
          aria-hidden="true"
          className="pet-zzz pointer-events-none absolute bottom-[30px] left-[36px] whitespace-nowrap text-[11px] font-bold tracking-wider text-[var(--accent-main)]"
        >
          Zzz
        </span>
      ) : bubble ? (
        <span
          aria-hidden="true"
          className="absolute bottom-[28px] left-[34px] inline-flex h-6 items-center whitespace-nowrap rounded-full border border-[var(--border-hairline)] bg-[var(--bg-surface)] px-2 text-[11px] font-semibold text-[var(--text-ink)] shadow-[var(--shadow-card)]"
        >
          {bubble === 'dots' ? (
            <span className="inline-flex gap-[3px]">
              <span className="pet-dot size-[5px] rounded-full bg-[var(--accent-fill)]" />
              <span className="pet-dot size-[5px] rounded-full bg-[var(--accent-fill)]" />
              <span className="pet-dot size-[5px] rounded-full bg-[var(--accent-fill)]" />
            </span>
          ) : (
            bubble
          )}
        </span>
      ) : null}
    </button>
  );
}
