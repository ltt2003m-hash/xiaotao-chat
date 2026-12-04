// Micro-feedback layer: haptics, optional soft "pop" sound and tiny particle bursts.
// Everything is opt-out from the 外观 sheet and silent under prefers-reduced-motion.

const FEEDBACK_KEY = 'companion_v5_feedback';

const DEFAULTS = { haptics: true, sound: false };

let settings = loadFeedbackSettings();
let audioCtx = null;

export function loadFeedbackSettings() {
  try {
    const raw = JSON.parse(localStorage.getItem(FEEDBACK_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return { haptics: raw.haptics !== false, sound: raw.sound === true };
    }
  } catch {}
  return { ...DEFAULTS };
}

export function getFeedbackSettings() {
  return { ...settings };
}

export function setFeedbackSettings(patch = {}) {
  settings = { ...settings, ...patch };
  try {
    localStorage.setItem(FEEDBACK_KEY, JSON.stringify(settings));
  } catch {}
  return getFeedbackSettings();
}

export function prefersReducedMotion() {
  try {
    return window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches === true;
  } catch {
    return false;
  }
}

const HAPTIC_PATTERNS = {
  tap: 8,
  soft: 5,
  success: [10, 40, 14],
  warn: [20, 60, 20],
  heart: [6, 30, 6, 30, 10]
};

export function haptic(kind = 'tap') {
  if (!settings.haptics) return;
  try {
    navigator.vibrate?.(HAPTIC_PATTERNS[kind] ?? HAPTIC_PATTERNS.tap);
  } catch {}
}

const SOUND_TONES = {
  tap: [660, 0.05],
  pop: [880, 0.07],
  success: [740, 0.12],
  heart: [990, 0.1]
};

export function popSound(kind = 'pop') {
  if (!settings.sound) return;
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    audioCtx = audioCtx || new Ctx();
    const [freq, len] = SOUND_TONES[kind] || SOUND_TONES.pop;
    const now = audioCtx.currentTime;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(freq, now);
    osc.frequency.exponentialRampToValueAtTime(freq * 1.5, now + len);
    gain.gain.setValueAtTime(0.0001, now);
    gain.gain.exponentialRampToValueAtTime(0.08, now + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, now + len + 0.06);
    osc.connect(gain).connect(audioCtx.destination);
    osc.start(now);
    osc.stop(now + len + 0.08);
  } catch {}
}

const PARTICLE_SETS = {
  heart: ['♥', '♥', '♡'],
  star: ['★', '✦', '✧'],
  sparkle: ['✦', '✧', '·'],
  flower: ['✿', '❀', '✿'],
  note: ['♪', '♫', '♪']
};

let fxLayer = null;

function ensureLayer() {
  if (fxLayer && document.body.contains(fxLayer)) return fxLayer;
  fxLayer = document.createElement('div');
  fxLayer.className = 'fx-layer';
  fxLayer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(fxLayer);
  return fxLayer;
}

/**
 * Burst a handful of glyph particles at a viewport point.
 * @param {number} x viewport x
 * @param {number} y viewport y
 * @param {{kind?: string, count?: number, spread?: number}} opts
 */
const MAX_ACTIVE_PARTICLES = 12;

export function burstParticles(x, y, { kind = 'heart', count = 8, spread = 70 } = {}) {
  if (typeof document === 'undefined' || prefersReducedMotion()) return;
  const layer = ensureLayer();
  const glyphs = PARTICLE_SETS[kind] || PARTICLE_SETS.heart;
  const total = Math.min(MAX_ACTIVE_PARTICLES, Math.max(1, count));
  while (layer.childElementCount + total > MAX_ACTIVE_PARTICLES && layer.firstElementChild) {
    layer.firstElementChild.remove();
  }
  for (let i = 0; i < total; i += 1) {
    if (layer.childElementCount >= MAX_ACTIVE_PARTICLES && layer.firstElementChild) {
      layer.firstElementChild.remove();
    }
    const el = document.createElement('span');
    el.className = 'fx-particle';
    el.textContent = glyphs[i % glyphs.length];
    const angle = (-Math.PI / 2) + ((i / total) - 0.5) * Math.PI * 1.25 + (Math.random() - 0.5) * 0.4;
    const dist = spread * (0.6 + Math.random() * 0.6);
    el.style.left = `${x}px`;
    el.style.top = `${y}px`;
    el.style.setProperty('--fx-dx', `${Math.cos(angle) * dist}px`);
    el.style.setProperty('--fx-dy', `${Math.sin(angle) * dist - 12}px`);
    el.style.setProperty('--fx-rot', `${(Math.random() - 0.5) * 60}deg`);
    el.style.setProperty('--fx-scale', `${0.9 + Math.random() * 0.5}`);
    el.style.setProperty('--fx-size', `${14 + Math.round(Math.random() * 10)}px`);
    const dur = 580 + Math.round(Math.random() * 180);
    el.style.setProperty('--fx-dur', `${dur}ms`);
    el.style.setProperty('--fx-color', i % 3 === 2 ? 'var(--pop)' : 'var(--accent-fill)');
    layer.appendChild(el);
    setTimeout(() => el.remove(), dur + 50);
  }
}

/** Burst from the centre of an element (or a fallback point). */
export function burstFromElement(el, opts) {
  const rect = el?.getBoundingClientRect?.();
  if (!rect) return;
  burstParticles(rect.left + rect.width / 2, rect.top + rect.height / 2, opts);
}

/** One-call helper: haptic + sound + optional particles. */
export function feedback(kind = 'tap', { x, y, el, particles } = {}) {
  haptic(kind);
  popSound(kind === 'success' ? 'success' : kind === 'heart' ? 'heart' : 'tap');
  if (!particles) return;
  if (el) {
    burstFromElement(el, particles);
  } else if (Number.isFinite(x) && Number.isFinite(y)) {
    burstParticles(x, y, particles);
  }
}
