// Appearance preferences: palette, colour mode, avatar size, pet, haptics/sound.
// Palette ids map to [data-palette] blocks in app.css; "auto" writes inline vars from the portrait.

const APPEARANCE_KEY = 'companion_v5_appearance';

export const PALETTES = [
  { id: 'auto', name: '角色取色', fill: null, main: null },
  { id: 'peach', name: '蜜桃汽水', fill: '#FF7A59', main: '#D73730' },
  { id: 'berry', name: '莓果奶昔', fill: '#FF5C93', main: '#D92D69' },
  { id: 'sky', name: '晴空汽水', fill: '#4D9BFF', main: '#1D63F0' },
  { id: 'taro', name: '香芋波波', fill: '#A78BFA', main: '#7647F0' },
  { id: 'mint', name: '薄荷苏打', fill: '#2ED3B7', main: '#0E7A69' },
  { id: 'lemon', name: '柠檬气泡', fill: '#FFC83D', main: '#9A5800' },
  { id: 'oat', name: '燕麦奶昔', fill: '#C6B6A6', main: '#6E5D4F' }
];

export const AVATAR_SIZES = [
  { id: 'sm', label: '小' },
  { id: 'md', label: '中' },
  { id: 'lg', label: '大' }
];

export const COLOR_MODES = [
  { id: 'light', label: '浅色' },
  { id: 'dark', label: '深色' },
  { id: 'system', label: '跟随系统' }
];

const DEFAULT_APPEARANCE = {
  palette: 'peach',
  mode: 'light',
  avatarSize: 'md',
  pet: true
};

export function loadAppearance() {
  try {
    const raw = JSON.parse(localStorage.getItem(APPEARANCE_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      return {
        palette: PALETTES.some((p) => p.id === raw.palette) ? raw.palette : DEFAULT_APPEARANCE.palette,
        mode: COLOR_MODES.some((m) => m.id === raw.mode) ? raw.mode : DEFAULT_APPEARANCE.mode,
        avatarSize: AVATAR_SIZES.some((s) => s.id === raw.avatarSize) ? raw.avatarSize : DEFAULT_APPEARANCE.avatarSize,
        pet: raw.pet !== false
      };
    }
  } catch {}
  return { ...DEFAULT_APPEARANCE };
}

export function saveAppearance(next) {
  try {
    localStorage.setItem(APPEARANCE_KEY, JSON.stringify(next));
  } catch {}
}

const AUTO_VARS = [
  '--accent-fill',
  '--accent-fill-hi',
  '--accent-fill-ink',
  '--accent-main',
  '--accent-hover',
  '--accent-rgb',
  '--pop',
  '--bg-stage'
];

// Day-only variables: in night mode app.css derives these from the fill / dark stage.
const DAY_ONLY_VARS = new Set(['--accent-main', '--accent-hover', '--bg-stage']);
const AUTO_STYLE_ID = 'companion-auto-palette';

/** Apply palette id (and optional auto colours) to <html>. */
export function applyPalette(paletteId, autoVars = null) {
  const root = document.documentElement;
  root.setAttribute('data-palette', paletteId || 'peach');
  for (const name of AUTO_VARS) root.style.removeProperty(name);
  let styleEl = document.getElementById(AUTO_STYLE_ID);
  if (paletteId !== 'auto' || !autoVars) {
    styleEl?.remove();
    return;
  }
  if (!styleEl) {
    styleEl = document.createElement('style');
    styleEl.id = AUTO_STYLE_ID;
    document.head.appendChild(styleEl);
  }
  const shared = [];
  const dayOnly = [];
  for (const [name, value] of Object.entries(autoVars)) {
    if (!AUTO_VARS.includes(name)) continue;
    (DAY_ONLY_VARS.has(name) ? dayOnly : shared).push(`${name}: ${value};`);
  }
  styleEl.textContent =
    `:root[data-palette="auto"] { ${shared.join(' ')} }\n` +
    `:root[data-palette="auto"]:not([data-theme="night"]) { ${dayOnly.join(' ')} }`;
}

// ---------- colour helpers ----------
function hslToRgb(h, s, l) {
  const hue = ((h % 360) + 360) % 360;
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((hue / 60) % 2) - 1));
  const m = l - c / 2;
  let rgb = [0, 0, 0];
  if (hue < 60) rgb = [c, x, 0];
  else if (hue < 120) rgb = [x, c, 0];
  else if (hue < 180) rgb = [0, c, x];
  else if (hue < 240) rgb = [0, x, c];
  else if (hue < 300) rgb = [x, 0, c];
  else rgb = [c, 0, x];
  return rgb.map((v) => Math.round((v + m) * 255));
}

function rgbToHex([r, g, b]) {
  return `#${[r, g, b].map((v) => v.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

function relLum([r, g, b]) {
  const f = (c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

function contrast(a, b) {
  const [x, y] = [relLum(a), relLum(b)].sort((m, n) => n - m);
  return (x + 0.05) / (y + 0.05);
}

function rgbToHsl(r, g, b) {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const l = (max + min) / 2;
  if (max === min) return [0, 0, l];
  const d = max - min;
  const s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
  let h;
  if (max === rn) h = (gn - bn) / d + (gn < bn ? 6 : 0);
  else if (max === gn) h = (bn - rn) / d + 2;
  else h = (rn - gn) / d + 4;
  return [h * 60, s, l];
}

/** Build a full palette from a single hue; both Day main (white ink) & Night fill (#0F1413 ink) >= 4.75:1. */
export function paletteFromHue(hue) {
  let fillL = 0.65;
  let fill = hslToRgb(hue, 0.84, fillL);
  while (contrast(fill, [15, 20, 19]) < 5.0 && fillL < 0.84) {
    fillL += 0.02;
    fill = hslToRgb(hue, 0.84, fillL);
  }
  const hi = hslToRgb(hue, 0.86, Math.min(0.88, fillL + 0.07));
  const ink = hslToRgb(hue, 0.72, 0.11);
  let lightness = 0.45;
  let main = hslToRgb(hue, 0.72, lightness);
  while (contrast(main, [255, 255, 255]) < 4.75 && lightness > 0.16) {
    lightness -= 0.02;
    main = hslToRgb(hue, 0.72, lightness);
  }
  const hover = hslToRgb(hue, 0.72, Math.max(0.12, lightness - 0.06));
  return {
    '--accent-fill': rgbToHex(fill),
    '--accent-fill-hi': rgbToHex(hi),
    '--accent-fill-ink': rgbToHex(ink),
    '--accent-main': rgbToHex(main),
    '--accent-hover': rgbToHex(hover),
    '--accent-rgb': fill.join(' '),
    '--pop': rgbToHex(hslToRgb(hue + 48, 0.9, 0.66)),
    '--bg-stage': rgbToHex(hslToRgb(hue, 0.88, 0.93))
  };
}

/** Sample the most vivid hue from a portrait URL (works even on pastel portraits). */
export function extractPaletteFromImage(url) {
  return new Promise((resolve) => {
    if (!url || typeof Image === 'undefined') {
      resolve(paletteFromHue(14));
      return;
    }
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => {
      try {
        const size = 28;
        const canvas = document.createElement('canvas');
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, size, size);
        const { data } = ctx.getImageData(0, 0, size, size);
        const bins = new Array(18).fill(0).map(() => ({ w: 0, x: 0, y: 0 }));
        for (let i = 0; i < data.length; i += 4) {
          if (data[i + 3] < 200) continue;
          const [h, s, l] = rgbToHsl(data[i], data[i + 1], data[i + 2]);
          const weight = (s * s + s * 0.12) * Math.max(0.18, 1 - Math.abs(l - 0.54) * 1.15);
          if (weight <= 0.01) continue;
          const bin = bins[Math.floor(h / 20) % 18];
          const rad = (h * Math.PI) / 180;
          bin.w += weight;
          bin.x += Math.cos(rad) * weight;
          bin.y += Math.sin(rad) * weight;
        }
        const best = bins.reduce((a, b) => (b.w > a.w ? b : a));
        if (best.w < 0.05) {
          resolve(paletteFromHue(14));
          return;
        }
        const hue = (Math.atan2(best.y, best.x) * 180) / Math.PI;
        resolve(paletteFromHue((hue + 360) % 360));
      } catch {
        resolve(paletteFromHue(14));
      }
    };
    img.onerror = () => resolve(paletteFromHue(14));
    img.src = url;
  });
}
