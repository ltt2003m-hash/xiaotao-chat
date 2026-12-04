import React from 'react';
import { cn } from '../lib/cn.js';

/**
 * Lightweight FSM-synced circular live avatar (zero extra WebGL contexts).
 * Mirrors autonomous blink/wink, happy squint, sleepy droop, thinking tilt, and speaking pulse.
 */
export function LiveMiniAvatar({
  portraitUrl = './assets/xiaotao-idle.webp',
  alt = '',
  size = 46,
  telemetry = null,
  className = ''
}) {
  const fsmState = telemetry?.fsmState || 'idle';
  const blinkL = Number(telemetry?.blinkL) || 0;
  const blinkR = Number(telemetry?.blinkR) || 0;
  const happySquint = Number(telemetry?.happySquint) || 0;
  const sleepyDroop = Number(telemetry?.sleepyDroop) || 0;
  const headRollDeg = Number(telemetry?.headRoll)
    ? Math.max(-7, Math.min(7, Number(telemetry.headRoll) * 57.3 * 0.7))
    : fsmState === 'thinking'
      ? -4.5
      : fsmState === 'sleepy'
        ? -6
        : 0;
  const isThinking = fsmState === 'thinking';
  const isSpeaking = fsmState === 'speaking' || Number(telemetry?.mouthOpen) > 0.14;
  const isReacting = String(fsmState).startsWith('reacting:');

  const lidL = Math.max(blinkL, sleepyDroop * 0.75);
  const lidR = Math.max(blinkR, sleepyDroop * 0.75);

  return (
    <span
      data-live-mini-avatar="true"
      data-avatar-fsm-state={fsmState}
      data-fsm-state={fsmState}
      style={{ width: size, height: size }}
      className={cn(
        'relative inline-flex shrink-0 items-center justify-center overflow-hidden rounded-full bg-[var(--bg-stage)] select-none',
        isThinking && 'ring-2 ring-[var(--accent-fill)] ring-offset-1 ring-offset-[var(--bg-canvas)]',
        isSpeaking && 'ring-2 ring-[var(--accent-ring)]',
        className
      )}
    >
      <span
        className="tx-transform relative block h-full w-full"
        style={{
          transform: `rotate(${headRollDeg.toFixed(2)}deg) scale(${isReacting ? 1.05 : 1})`
        }}
      >
        <img
          src={portraitUrl || './assets/xiaotao-idle.webp'}
          alt={alt}
          className="h-full w-full rounded-full object-cover object-top"
        />

        {/* Expressive micro-eyelid & happy squint overlay aligned to upper-face eye band */}
        <svg
          viewBox="0 0 100 100"
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 h-full w-full"
        >
          {/* Left eyelid */}
          {lidL > 0.12 && happySquint < 0.3 && (
            <path
              d={`M 26 42 Q 36 ${42 + lidL * 9} 46 42`}
              fill="none"
              stroke="rgba(42,31,26,0.68)"
              strokeWidth={Math.max(2.2, lidL * 3.8)}
              strokeLinecap="round"
            />
          )}
          {/* Right eyelid */}
          {lidR > 0.12 && happySquint < 0.3 && (
            <path
              d={`M 54 42 Q 64 ${42 + lidR * 9} 74 42`}
              fill="none"
              stroke="rgba(42,31,26,0.68)"
              strokeWidth={Math.max(2.2, lidR * 3.8)}
              strokeLinecap="round"
            />
          )}
          {/* Happy ^ ^ crescent squint */}
          {happySquint >= 0.3 && (
            <>
              <path
                d="M 27 44 Q 36 35 45 44"
                fill="none"
                stroke="rgba(42,31,26,0.72)"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
              <path
                d="M 55 44 Q 64 35 73 44"
                fill="none"
                stroke="rgba(42,31,26,0.72)"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
            </>
          )}
        </svg>
      </span>
    </span>
  );
}
