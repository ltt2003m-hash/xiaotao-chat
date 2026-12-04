import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  LIVE_PHOTO_GRID_SEGMENTS,
  computePortraitCoverTransform,
  projectImagePointToGridUv,
  sampleBlinkWeight,
  createLivePhotoDriver
} from '../src/stage/livePhotoDriver.js';
import { AVATAR_MODES, createAvatarDriverManager } from '../src/stage/avatarDriver.js';
import { createChibi25dDriver } from '../src/stage/chibi25dDriver.js';
import { createVrmDriver } from '../src/stage/vrmDriver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TESTS = [];
function test(name, fn) {
  TESTS.push({ name, fn });
}

function assertAllFiniteNumbers(obj, pathPrefix = 'root') {
  if (typeof obj === 'number') {
    assert.ok(Number.isFinite(obj), `Expected finite number at ${pathPrefix}, got ${obj}`);
    return;
  }
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    for (let i = 0; i < obj.length; i += 1) {
      assertAllFiniteNumbers(obj[i], `${pathPrefix}[${i}]`);
    }
    return;
  }
  for (const [k, v] of Object.entries(obj)) {
    assertAllFiniteNumbers(v, `${pathPrefix}.${k}`);
  }
}

function extractTemplateLiteral(source, constName) {
  const marker = `const ${constName} = \``;
  const start = source.indexOf(marker);
  assert.ok(start >= 0, `Could not find ${constName} template literal`);
  const contentStart = start + marker.length;
  let i = contentStart;
  while (i < source.length) {
    if (source[i] === '\\') {
      i += 2;
      continue;
    }
    if (source[i] === '`') {
      return source.slice(contentStart, i);
    }
    i += 1;
  }
  throw new Error(`Unterminated template literal for ${constName}`);
}

function parseSmoothstepCalls(glslSource) {
  const calls = [];
  const token = 'smoothstep(';
  let idx = 0;
  while (idx < glslSource.length) {
    const found = glslSource.indexOf(token, idx);
    if (found < 0) break;
    let cursor = found + token.length;
    let depth = 1;
    let argStart = cursor;
    const args = [];
    while (cursor < glslSource.length && depth > 0) {
      const ch = glslSource[cursor];
      if (ch === '(') {
        depth += 1;
      } else if (ch === ')') {
        depth -= 1;
        if (depth === 0) {
          args.push(glslSource.slice(argStart, cursor).trim());
        }
      } else if (ch === ',' && depth === 1) {
        args.push(glslSource.slice(argStart, cursor).trim());
        argStart = cursor + 1;
      }
      cursor += 1;
    }
    assert.equal(depth, 0, `Unbalanced smoothstep( at index ${found}`);
    calls.push(args);
    idx = cursor;
  }
  return calls;
}

// ---------------------------------------------------------------------------
// Lightweight Mock DOM + Software Framebuffer Canvas2D + Mock WebGL2 Helpers
// ---------------------------------------------------------------------------

function createMockElement(tagName, ownerDoc) {
  const listeners = new Map();
  const attrs = new Map();
  const classes = new Set();
  const children = [];

  const el = {
    tagName: String(tagName || 'DIV').toUpperCase(),
    ownerDocument: ownerDoc,
    className: '',
    dataset: {},
    style: { cssText: '' },
    children,
    parentNode: null,
    width: 128,
    height: 128,
    clientWidth: 128,
    clientHeight: 128,
    muted: false,
    defaultMuted: false,
    playsInline: false,
    loop: false,
    preload: '',
    paused: true,
    readyState: 4,
    src: '',
    alt: '',
    classList: {
      toggle(name, force) {
        if (force === undefined) {
          if (classes.has(name)) {
            classes.delete(name);
            return false;
          }
          classes.add(name);
          return true;
        }
        if (force) classes.add(name);
        else classes.delete(name);
        return Boolean(force);
      },
      contains(name) {
        return classes.has(name);
      },
      add(name) {
        classes.add(name);
      },
      remove(name) {
        classes.delete(name);
      }
    },
    setAttribute(k, v) {
      attrs.set(k, String(v));
      if (k === 'alt') el.alt = String(v);
      if (k === 'src') el.src = String(v);
    },
    getAttribute(k) {
      if (k === 'src') return el.src || attrs.get('src') || null;
      if (k === 'alt') return el.alt || attrs.get('alt') || null;
      return attrs.has(k) ? attrs.get(k) : null;
    },
    removeAttribute(k) {
      attrs.delete(k);
      if (k === 'src') el.src = '';
    },
    appendChild(child) {
      if (child) {
        child.parentNode = el;
        children.push(child);
      }
      return child;
    },
    removeChild(child) {
      const i = children.indexOf(child);
      if (i >= 0) {
        children.splice(i, 1);
        child.parentNode = null;
      }
      return child;
    },
    remove() {
      if (el.parentNode) {
        el.parentNode.removeChild(el);
      }
    },
    getBoundingClientRect() {
      return { width: el.clientWidth, height: el.clientHeight, left: 0, top: 0 };
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      listeners.get(type)?.delete(fn);
    },
    dispatchEvent(type, ev = {}) {
      const set = listeners.get(type);
      if (!set) return;
      for (const fn of [...set]) {
        fn(ev);
      }
    },
    querySelectorAll(predicate) {
      const out = [];
      const visit = (node) => {
        for (const c of node.children || []) {
          if (predicate(c)) out.push(c);
          visit(c);
        }
      };
      visit(el);
      return out;
    },
    play() {
      el.paused = false;
      return Promise.resolve();
    },
    pause() {
      el.paused = true;
    },
    load() {},
    requestVideoFrameCallback(cb) {
      const id = setTimeout(() => cb(), 0);
      return id;
    },
    cancelVideoFrameCallback(id) {
      clearTimeout(id);
    }
  };

  Object.defineProperty(el, 'innerHTML', {
    get() {
      return '';
    },
    set(val) {
      if (val === '') {
        for (const c of children) c.parentNode = null;
        children.length = 0;
      }
    }
  });

  return el;
}

function parseRgbaColor(cssColor) {
  if (typeof cssColor !== 'string') return [0, 0, 0, 0];
  const s = cssColor.trim();
  if (s.startsWith('#')) {
    const hex = s.slice(1);
    if (hex.length === 6) {
      return [
        parseInt(hex.slice(0, 2), 16),
        parseInt(hex.slice(2, 4), 16),
        parseInt(hex.slice(4, 6), 16),
        1
      ];
    }
  }
  const m = s.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
  if (m) {
    return [
      Number(m[1]) || 0,
      Number(m[2]) || 0,
      Number(m[3]) || 0,
      m[4] !== undefined ? Number(m[4]) : 1
    ];
  }
  return [128, 128, 128, 1];
}

function createSoftwareCanvas2D(width = 128, height = 128) {
  const buf = new Uint8ClampedArray(width * height * 4);
  const stack = [];
  let state = {
    tx: 0,
    ty: 0,
    sx: 1,
    sy: 1,
    rot: 0,
    alpha: 1,
    clip: null // { cx, cy, rx, ry } in canvas pixels
  };
  let pathOps = [];
  let fillStyle = '#000000';
  let strokeStyle = '#000000';
  let lineWidth = 2;

  function toWorld(x, y) {
    const c = Math.cos(state.rot);
    const s = Math.sin(state.rot);
    const sx = x * state.sx;
    const sy = y * state.sy;
    return [state.tx + sx * c - sy * s, state.ty + sx * s + sy * c];
  }

  function inClip(px, py) {
    if (!state.clip) return true;
    const dx = (px - state.clip.cx) / Math.max(0.5, state.clip.rx);
    const dy = (py - state.clip.cy) / Math.max(0.5, state.clip.ry);
    return dx * dx + dy * dy <= 1.05;
  }

  function blendPixel(px, py, r, g, b, a) {
    const ix = Math.round(px);
    const iy = Math.round(py);
    if (ix < 0 || ix >= width || iy < 0 || iy >= height) return;
    if (!inClip(ix, iy)) return;
    const effA = Math.max(0, Math.min(1, a * state.alpha));
    if (effA <= 0) return;
    const idx = (iy * width + ix) * 4;
    const inv = 1 - effA;
    buf[idx] = Math.round(buf[idx] * inv + r * effA);
    buf[idx + 1] = Math.round(buf[idx + 1] * inv + g * effA);
    buf[idx + 2] = Math.round(buf[idx + 2] * inv + b * effA);
    buf[idx + 3] = Math.min(255, Math.round(buf[idx + 3] + 255 * effA));
  }

  function resolveStyleColor(style, px, py) {
    if (typeof style === 'string') return parseRgbaColor(style);
    if (style && style.__kind === 'radial') {
      const dist = Math.hypot(px - style.cx, py - style.cy);
      const t = Math.max(0, Math.min(1, dist / Math.max(1, style.r1)));
      const c0 = style.stops[0] || [0, 0, 0, 0];
      const c1 = style.stops[style.stops.length - 1] || [0, 0, 0, 0];
      return [
        c0[0] + (c1[0] - c0[0]) * t,
        c0[1] + (c1[1] - c0[1]) * t,
        c0[2] + (c1[2] - c0[2]) * t,
        c0[3] + (c1[3] - c0[3]) * t
      ];
    }
    if (style && style.__kind === 'linear') {
      return style.stops[0] || [235, 206, 184, 1];
    }
    return [128, 128, 128, 1];
  }

  function sampleSource(img, u, v) {
    const sx = Math.max(0, Math.min(img.width - 1, Math.floor(u)));
    const sy = Math.max(0, Math.min(img.height - 1, Math.floor(v)));
    const idx = (sy * img.width + sx) * 4;
    return [img.rgba[idx], img.rgba[idx + 1], img.rgba[idx + 2], img.rgba[idx + 3] / 255];
  }

  function computePathBounds() {
    let minX = Infinity;
    let minY = Infinity;
    let maxX = -Infinity;
    let maxY = -Infinity;
    for (const op of pathOps) {
      if (op.type === 'ellipse') {
        const [cx, cy] = toWorld(op.cx, op.cy);
        const rx = Math.abs(op.rx * state.sx);
        const ry = Math.abs(op.ry * state.sy);
        minX = Math.min(minX, cx - rx);
        maxX = Math.max(maxX, cx + rx);
        minY = Math.min(minY, cy - ry);
        maxY = Math.max(maxY, cy + ry);
      } else if (op.pts) {
        for (const [x, y] of op.pts) {
          const [wx, wy] = toWorld(x, y);
          minX = Math.min(minX, wx);
          maxX = Math.max(maxX, wx);
          minY = Math.min(minY, wy);
          maxY = Math.max(maxY, wy);
        }
      }
    }
    return { minX, minY, maxX, maxY };
  }

  const ctx = {
    get fillStyle() {
      return fillStyle;
    },
    set fillStyle(v) {
      fillStyle = v;
    },
    get strokeStyle() {
      return strokeStyle;
    },
    set strokeStyle(v) {
      strokeStyle = v;
    },
    get lineWidth() {
      return lineWidth;
    },
    set lineWidth(v) {
      lineWidth = Number(v) || 1;
    },
    lineCap: 'butt',
    get globalAlpha() {
      return state.alpha;
    },
    set globalAlpha(v) {
      state.alpha = Number.isFinite(v) ? v : 1;
    },
    save() {
      stack.push({
        tx: state.tx,
        ty: state.ty,
        sx: state.sx,
        sy: state.sy,
        rot: state.rot,
        alpha: state.alpha,
        clip: state.clip ? { ...state.clip } : null
      });
    },
    restore() {
      if (stack.length > 0) {
        state = stack.pop();
      }
    },
    translate(x, y) {
      const c = Math.cos(state.rot);
      const s = Math.sin(state.rot);
      const dx = x * state.sx;
      const dy = y * state.sy;
      state.tx += dx * c - dy * s;
      state.ty += dx * s + dy * c;
    },
    scale(x, y) {
      state.sx *= x;
      state.sy *= y;
    },
    rotate(rad) {
      state.rot += rad;
    },
    clearRect(x, y, w, h) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const idx = (py * width + px) * 4;
          buf[idx] = 0;
          buf[idx + 1] = 0;
          buf[idx + 2] = 0;
          buf[idx + 3] = 0;
        }
      }
    },
    fillRect(x, y, w, h) {
      const x0 = Math.max(0, Math.floor(x));
      const y0 = Math.max(0, Math.floor(y));
      const x1 = Math.min(width, Math.ceil(x + w));
      const y1 = Math.min(height, Math.ceil(y + h));
      for (let py = y0; py < y1; py += 1) {
        for (let px = x0; px < x1; px += 1) {
          const [r, g, b, a] = resolveStyleColor(fillStyle, px, py);
          blendPixel(px, py, r, g, b, a);
        }
      }
    },
    drawImage(img, ...args) {
      if (!img || !img.rgba) return;
      let sx = 0;
      let sy = 0;
      let sw = img.width;
      let sh = img.height;
      let dx = 0;
      let dy = 0;
      let dw = width;
      let dh = height;
      if (args.length === 4) {
        [dx, dy, dw, dh] = args;
      } else if (args.length === 8) {
        [sx, sy, sw, sh, dx, dy, dw, dh] = args;
      }
      const corners = [
        toWorld(dx, dy),
        toWorld(dx + dw, dy),
        toWorld(dx, dy + dh),
        toWorld(dx + dw, dy + dh)
      ];
      const x0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[0]))));
      const x1 = Math.min(width - 1, Math.ceil(Math.max(...corners.map((p) => p[0]))));
      const y0 = Math.max(0, Math.floor(Math.min(...corners.map((p) => p[1]))));
      const y1 = Math.min(height - 1, Math.ceil(Math.max(...corners.map((p) => p[1]))));
      const c = Math.cos(-state.rot);
      const s = Math.sin(-state.rot);

      for (let py = y0; py <= y1; py += 1) {
        for (let px = x0; px <= x1; px += 1) {
          const rx = px - state.tx;
          const ry = py - state.ty;
          const lx = (rx * c - ry * s) / (state.sx || 1);
          const ly = (rx * s + ry * c) / (state.sy || 1);
          const u = (lx - dx) / (dw || 1);
          const v = (ly - dy) / (dh || 1);
          if (u < 0 || u > 1 || v < 0 || v > 1) continue;
          const [r, g, b, a] = sampleSource(img, sx + u * sw, sy + v * sh);
          blendPixel(px, py, r, g, b, a);
        }
      }
    },
    beginPath() {
      pathOps = [];
    },
    moveTo(x, y) {
      pathOps.push({ type: 'move', pts: [[x, y]] });
    },
    lineTo(x, y) {
      pathOps.push({ type: 'line', pts: [[x, y]] });
    },
    quadraticCurveTo(cx, cy, x, y) {
      pathOps.push({ type: 'quad', pts: [[cx, cy], [x, y]] });
    },
    ellipse(cx, cy, rx, ry) {
      pathOps.push({ type: 'ellipse', cx, cy, rx, ry });
    },
    arc(cx, cy, r) {
      pathOps.push({ type: 'ellipse', cx, cy, rx: r, ry: r });
    },
    closePath() {},
    clip() {
      const ell = pathOps.find((op) => op.type === 'ellipse');
      if (ell) {
        const [cx, cy] = toWorld(ell.cx, ell.cy);
        state.clip = {
          cx,
          cy,
          rx: Math.abs(ell.rx * state.sx),
          ry: Math.abs(ell.ry * state.sy)
        };
      }
    },
    fill() {
      const ell = pathOps.find((op) => op.type === 'ellipse');
      if (ell) {
        const [cx, cy] = toWorld(ell.cx, ell.cy);
        const rx = Math.max(0.5, Math.abs(ell.rx * state.sx));
        const ry = Math.max(0.5, Math.abs(ell.ry * state.sy));
        const x0 = Math.max(0, Math.floor(cx - rx));
        const x1 = Math.min(width - 1, Math.ceil(cx + rx));
        const y0 = Math.max(0, Math.floor(cy - ry));
        const y1 = Math.min(height - 1, Math.ceil(cy + ry));
        for (let py = y0; py <= y1; py += 1) {
          for (let px = x0; px <= x1; px += 1) {
            const nx = (px - cx) / rx;
            const ny = (py - cy) / ry;
            if (nx * nx + ny * ny <= 1) {
              const [r, g, b, a] = resolveStyleColor(fillStyle, px, py);
              blendPixel(px, py, r, g, b, a);
            }
          }
        }
        return;
      }

      // Polygon fill (scanline bbox inside current clip, used for upper/lower eyelid polygons)
      const bounds = computePathBounds();
      if (!Number.isFinite(bounds.minX)) return;
      const x0 = Math.max(0, Math.floor(bounds.minX));
      const x1 = Math.min(width - 1, Math.ceil(bounds.maxX));
      const y0 = Math.max(0, Math.floor(bounds.minY));
      const y1 = Math.min(height - 1, Math.ceil(bounds.maxY));
      for (let py = y0; py <= y1; py += 1) {
        for (let px = x0; px <= x1; px += 1) {
          const [r, g, b, a] = resolveStyleColor(fillStyle, px, py);
          blendPixel(px, py, r, g, b, a);
        }
      }
    },
    stroke() {
      const [r, g, b, a] = resolveStyleColor(strokeStyle, 0, 0);
      let prev = null;
      for (const op of pathOps) {
        if (op.type === 'move') {
          prev = op.pts[0];
        } else if (op.type === 'quad' && prev) {
          const [x0, y0] = prev;
          const [cx, cy] = op.pts[0];
          const [x1, y1] = op.pts[1];
          const steps = 24;
          for (let i = 0; i <= steps; i += 1) {
            const t = i / steps;
            const mt = 1 - t;
            const lx = mt * mt * x0 + 2 * mt * t * cx + t * t * x1;
            const ly = mt * mt * y0 + 2 * mt * t * cy + t * t * y1;
            const [wx, wy] = toWorld(lx, ly);
            const rad = Math.max(0.5, lineWidth * 0.5);
            for (let oy = -Math.ceil(rad); oy <= Math.ceil(rad); oy += 1) {
              for (let ox = -Math.ceil(rad); ox <= Math.ceil(rad); ox += 1) {
                if (ox * ox + oy * oy <= rad * rad + 0.5) {
                  blendPixel(wx + ox, wy + oy, r, g, b, a);
                }
              }
            }
          }
          prev = [x1, y1];
        }
      }
    },
    createLinearGradient() {
      const grad = { __kind: 'linear', stops: [] };
      grad.addColorStop = (_t, c) => grad.stops.push(parseRgbaColor(c));
      return grad;
    },
    createRadialGradient(x0, y0, _r0, x1, y1, r1) {
      const [cx, cy] = toWorld(x1, y1);
      const grad = {
        __kind: 'radial',
        cx,
        cy,
        r1: Math.abs(r1 * Math.max(Math.abs(state.sx), Math.abs(state.sy))),
        stops: []
      };
      grad.addColorStop = (_t, c) => grad.stops.push(parseRgbaColor(c));
      return grad;
    },
    getImageData() {
      return { width, height, data: new Uint8ClampedArray(buf) };
    },
    getBufferCopy() {
      return new Uint8ClampedArray(buf);
    }
  };
  return ctx;
}

function createSyntheticPortrait(width = 128, height = 128) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  const setPx = (x, y, r, g, b) => {
    const idx = (y * width + x) * 4;
    rgba[idx] = r;
    rgba[idx + 1] = g;
    rgba[idx + 2] = b;
    rgba[idx + 3] = 255;
  };
  const leftEye = { x: 0.39 * width, y: 0.42 * height };
  const rightEye = { x: 0.61 * width, y: 0.42 * height };
  const mouth = { x: 0.50 * width, y: 0.62 * height };

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      // Bright peach skin face
      setPx(x, y, 245, 208, 182);

      // Bilateral white sclera + crisp dark irises
      for (const eye of [leftEye, rightEye]) {
        const dx = (x - eye.x) / (0.068 * width);
        const dy = (y - eye.y) / (0.042 * height);
        const d2 = dx * dx + dy * dy;
        if (d2 <= 1.0) {
          setPx(x, y, 252, 252, 255);
          const idx = (x - eye.x) / (0.028 * width);
          const idy = (y - eye.y) / (0.032 * height);
          if (idx * idx + idy * idy <= 1.0) {
            setPx(x, y, 24, 28, 42);
          }
        }
      }

      // Rosy lips
      const mx = (x - mouth.x) / (0.075 * width);
      const my = (y - mouth.y) / (0.024 * height);
      if (mx * mx + my * my <= 1.0) {
        setPx(x, y, 218, 118, 128);
      }
    }
  }
  return { width, height, naturalWidth: width, naturalHeight: height, rgba };
}

function meanAbsRgbDiffInRoi(bufA, bufB, width, height, roi) {
  const x0 = Math.max(0, Math.floor(roi.x0 * width));
  const x1 = Math.min(width - 1, Math.ceil(roi.x1 * width));
  const y0 = Math.max(0, Math.floor(roi.y0 * height));
  const y1 = Math.min(height - 1, Math.ceil(roi.y1 * height));
  let sum = 0;
  let count = 0;
  for (let y = y0; y <= y1; y += 1) {
    for (let x = x0; x <= x1; x += 1) {
      const idx = (y * width + x) * 4;
      sum +=
        (Math.abs(bufA[idx] - bufB[idx]) +
          Math.abs(bufA[idx + 1] - bufB[idx + 1]) +
          Math.abs(bufA[idx + 2] - bufB[idx + 2])) /
        3;
      count += 1;
    }
  }
  return count > 0 ? sum / count : 0;
}

function createMockWebGL2Context() {
  const uniforms = new Map();
  const calls = {
    drawElements: [],
    deletedTextures: 0,
    deletedBuffers: 0,
    deletedVaos: 0,
    deletedPrograms: 0
  };
  let nextId = 1;
  let contextLost = false;

  const gl = {
    VERTEX_SHADER: 0x8b31,
    FRAGMENT_SHADER: 0x8b30,
    COMPILE_STATUS: 0x8b81,
    LINK_STATUS: 0x8b82,
    ARRAY_BUFFER: 0x8892,
    ELEMENT_ARRAY_BUFFER: 0x8893,
    STATIC_DRAW: 0x88e4,
    FLOAT: 0x1406,
    TEXTURE_2D: 0x0de1,
    TEXTURE0: 0x84c0,
    TEXTURE_WRAP_S: 0x2802,
    TEXTURE_WRAP_T: 0x2803,
    TEXTURE_MIN_FILTER: 0x2801,
    TEXTURE_MAG_FILTER: 0x2800,
    CLAMP_TO_EDGE: 0x812f,
    LINEAR: 0x2601,
    RGBA: 0x1908,
    UNSIGNED_BYTE: 0x1401,
    UNPACK_FLIP_Y_WEBGL: 0x9240,
    COLOR_BUFFER_BIT: 0x4000,
    TRIANGLES: 0x0004,
    UNSIGNED_SHORT: 0x1403,
    isContextLost: () => contextLost,
    setContextLost: (v) => {
      contextLost = Boolean(v);
    },
    createShader: () => ({ id: nextId++ }),
    shaderSource: () => {},
    compileShader: () => {},
    getShaderParameter: () => true,
    deleteShader: () => {},
    createProgram: () => ({ id: nextId++ }),
    attachShader: () => {},
    linkProgram: () => {},
    getProgramParameter: () => true,
    deleteProgram: () => {
      calls.deletedPrograms += 1;
    },
    createVertexArray: () => ({ id: nextId++ }),
    bindVertexArray: () => {},
    deleteVertexArray: () => {
      calls.deletedVaos += 1;
    },
    createBuffer: () => ({ id: nextId++ }),
    bindBuffer: () => {},
    bufferData: () => {},
    deleteBuffer: () => {
      calls.deletedBuffers += 1;
    },
    getAttribLocation: () => 0,
    enableVertexAttribArray: () => {},
    vertexAttribPointer: () => {},
    createTexture: () => ({ id: nextId++ }),
    bindTexture: () => {},
    texParameteri: () => {},
    texImage2D: () => {},
    pixelStorei: () => {},
    deleteTexture: () => {
      calls.deletedTextures += 1;
    },
    activeTexture: () => {},
    viewport: () => {},
    clearColor: () => {},
    clear: () => {},
    useProgram: () => {},
    finish: () => {},
    getUniformLocation: (_prog, name) => ({ name }),
    uniform1i: (loc, v) => {
      if (loc?.name) uniforms.set(loc.name, [v]);
    },
    uniform1f: (loc, v) => {
      if (loc?.name) uniforms.set(loc.name, [v]);
    },
    uniform2f: (loc, x, y) => {
      if (loc?.name) uniforms.set(loc.name, [x, y]);
    },
    uniform3f: (loc, x, y, z) => {
      if (loc?.name) uniforms.set(loc.name, [x, y, z]);
    },
    uniform4f: (loc, x, y, z, w) => {
      if (loc?.name) uniforms.set(loc.name, [x, y, z, w]);
    },
    drawElements: (mode, count, type, offset) => {
      calls.drawElements.push({ mode, count, type, offset });
    },
    __uniforms: uniforms,
    __calls: calls
  };
  return gl;
}

function withMockDom({
  enableWebGL2 = false,
  canvasWidth = 128,
  canvasHeight = 128,
  reducedMotion = false,
  portraitImg = null
} = {}, fn) {
  const prevWindow = globalThis.window;
  const prevDocument = globalThis.document;
  const prevImage = globalThis.Image;
  const prevRaf = globalThis.requestAnimationFrame;
  const prevCancelRaf = globalThis.cancelAnimationFrame;

  const mqlListeners = new Set();
  const mql = {
    matches: Boolean(reducedMotion),
    addEventListener(type, cb) {
      if (type === 'change') mqlListeners.add(cb);
    },
    removeEventListener(type, cb) {
      if (type === 'change') mqlListeners.delete(cb);
    },
    triggerChange(nextMatches) {
      mql.matches = Boolean(nextMatches);
      for (const cb of [...mqlListeners]) {
        cb({ matches: mql.matches });
      }
    }
  };

  let lastWebGL2 = null;
  let lastCanvas2D = null;
  let rafCount = 0;

  const mockDoc = {
    createElement(tag) {
      const el = createMockElement(tag, mockDoc);
      if (el.tagName === 'CANVAS') {
        el.width = canvasWidth;
        el.height = canvasHeight;
        el.clientWidth = canvasWidth;
        el.clientHeight = canvasHeight;
        el.getContext = (kind) => {
          if (kind === 'webgl2') {
            if (!enableWebGL2) return null;
            lastWebGL2 = createMockWebGL2Context();
            return lastWebGL2;
          }
          if (kind === '2d') {
            const c2d = createSoftwareCanvas2D(el.width || canvasWidth, el.height || canvasHeight);
            if (el.width === canvasWidth && el.height === canvasHeight) {
              lastCanvas2D = c2d;
            }
            return c2d;
          }
          return null;
        };
      }
      return el;
    }
  };

  const mockWindow = {
    devicePixelRatio: 1,
    location: { origin: 'http://localhost', href: 'http://localhost/' },
    addEventListener() {},
    removeEventListener() {},
    matchMedia(query) {
      if (String(query).includes('prefers-reduced-motion')) return mql;
      return { matches: false, addEventListener() {}, removeEventListener() {} };
    }
  };

  class MockImage {
    constructor() {
      this.decoding = 'auto';
      this.crossOrigin = '';
      this.onload = null;
      this.onerror = null;
      this.width = portraitImg?.width || 128;
      this.height = portraitImg?.height || 128;
      this.naturalWidth = this.width;
      this.naturalHeight = this.height;
      this.rgba = portraitImg?.rgba || null;
      this._src = '';
    }
    get src() {
      return this._src;
    }
    set src(url) {
      this._src = url;
      queueMicrotask(() => {
        if (typeof this.onload === 'function') this.onload();
      });
    }
  }

  globalThis.window = mockWindow;
  globalThis.document = mockDoc;
  globalThis.Image = MockImage;
  globalThis.requestAnimationFrame = () => {
    rafCount += 1;
    return rafCount;
  };
  globalThis.cancelAnimationFrame = () => {};

  const restore = () => {
    if (prevWindow === undefined) delete globalThis.window;
    else globalThis.window = prevWindow;
    if (prevDocument === undefined) delete globalThis.document;
    else globalThis.document = prevDocument;
    if (prevImage === undefined) delete globalThis.Image;
    else globalThis.Image = prevImage;
    if (prevRaf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = prevRaf;
    if (prevCancelRaf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = prevCancelRaf;
  };

  const container = createMockElement('div', mockDoc);
  container.clientWidth = canvasWidth;
  container.clientHeight = canvasHeight;

  const env = {
    window: mockWindow,
    document: mockDoc,
    container,
    mql,
    getLastWebGL2: () => lastWebGL2,
    getLastCanvas2D: () => lastCanvas2D
  };

  return Promise.resolve()
    .then(() => fn(env))
    .finally(restore);
}

// ===========================================================================
// T01: GLSL ES 3.00 Shader Source Invariants & Static Craft Gate
// ===========================================================================
test('T01: GLSL ES 3.00 shader invariants, paren-balanced smoothstep, static craft & lazy videoLoopPool hygiene', () => {
  const livePhotoSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/stage/livePhotoDriver.js'), 'utf8');
  const avatarDriverSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/stage/avatarDriver.js'), 'utf8');

  const vs = extractTemplateLiteral(livePhotoSrc, 'VERTEX_SHADER_SOURCE');
  const fsSrc = extractTemplateLiteral(livePhotoSrc, 'FRAGMENT_SHADER_SOURCE');

  assert.ok(vs.includes('#version 300 es'), 'Vertex shader must declare #version 300 es');
  assert.ok(fsSrc.includes('#version 300 es'), 'Fragment shader must declare #version 300 es');

  const requiredFragmentUniforms = [
    'uBlinkL', 'uBlinkR', 'uHappySquint', 'uSleepyDroop', 'uEyeWide', 'uEyeGaze',
    'uEyeAspect', 'uBrowLift', 'uMouthOpen', 'uVisemes', 'uVisemeOh', 'uSmile',
    'uCheekBlush', 'uCheekSquish', 'uThinkingAura', 'uImageScale', 'uImageOffset',
    'uCanvasAspect', 'uFaceRadius', 'uLeftEye', 'uRightEye', 'uMouthCenter', 'uEyeRadius'
  ];
  for (const u of requiredFragmentUniforms) {
    assert.ok(fsSrc.includes(u), `Fragment shader missing required v2 uniform: ${u}`);
  }

  // Feature markers in fragment shader
  assert.ok(fsSrc.includes('atan('), 'Fragment shader must compute rotated eye-line via atan(');
  assert.ok(fsSrc.includes('upperCover') && fsSrc.includes('upperUv'), 'Fragment shader must implement upper-lid skin UV remap');
  assert.ok(fsSrc.includes('lashMask'), 'Fragment shader must draw tapered lash arc');
  assert.ok(fsSrc.includes('irisMask'), 'Fragment shader must implement fragment-space iris gaze shift');
  assert.ok(fsSrc.includes('cavMask'), 'Fragment shader must shade warm inner mouth cavity');
  assert.ok(fsSrc.includes('uCheekBlush') && fsSrc.includes('uCheekSquish'), 'Fragment shader must implement cheek blush & squish');

  // Paren-balanced smoothstep(edge0, edge1, x) validation across BOTH shaders
  const numericLiteralRe = /^[+-]?(?:\d+\.?\d*|\.\d+)$/;
  let totalSmoothsteps = 0;
  for (const [label, shader] of [['vertex', vs], ['fragment', fsSrc]]) {
    const calls = parseSmoothstepCalls(shader);
    totalSmoothsteps += calls.length;
    for (const args of calls) {
      assert.equal(args.length, 3, `Malformed smoothstep in ${label} shader: (${args.join(', ')})`);
      const [e0, e1] = args;
      assert.notEqual(e0, e1, `Degenerate equal smoothstep edges in ${label}: (${e0}, ${e1})`);
      if (numericLiteralRe.test(e0) && numericLiteralRe.test(e1)) {
        assert.ok(
          Number(e0) < Number(e1),
          `GLSL ES 3.00 smoothstep edge0 >= edge1 in ${label}: smoothstep(${e0}, ${e1}, ...)`
        );
      }
    }
  }
  assert.ok(totalSmoothsteps >= 15, `Expected >= 15 smoothstep calls parsed, got ${totalSmoothsteps}`);

  // Static craft gate (mirroring v4_m2_embodiment_tts T09)
  const bannedTransitionRe = new RegExp('transition' + '-all|transition:\\s*all|transition-property:\\s*all', 'i');
  const offTierRadiusRe = /rounded-\[(8|9|12|14|18|20|28)px\]|border-radius:\s*(8|9|12|14|18|20|28)px/;
  const badContrastRe = /bg-\[var\(--(accent|danger)-main\)\][^\n]*text-white/;

  for (const [file, content] of [
    ['livePhotoDriver.js', livePhotoSrc],
    ['avatarDriver.js', avatarDriverSrc]
  ]) {
    assert.ok(!bannedTransitionRe.test(content), `${file} contains banned transition pattern`);
    assert.ok(!offTierRadiusRe.test(content), `${file} contains off-tier border-radius`);
    assert.ok(!badContrastRe.test(content), `${file} contains bad contrast utility`);
  }

  // Lazy videoLoopPool hygiene + zero-import avatarDriver DAG invariant
  assert.equal(/^\s*import\s+[^;]*videoLoopPool\.js/m.test(livePhotoSrc), false, 'livePhotoDriver must NOT statically import videoLoopPool.js');
  assert.equal(/import\(\s*['"]\.\/videoLoopPool\.js['"]\s*\)/.test(livePhotoSrc), true, 'livePhotoDriver must dynamically import ./videoLoopPool.js');
  assert.equal(/^\s*import\s+/m.test(avatarDriverSrc), false, 'avatarDriver.js must remain a 100% zero-import pure ESM leaf');
});

// ===========================================================================
// T02: Preserved V4 Math Exports & Edge Hardening
// ===========================================================================
test('T02: Preserved V4 math exports, exact <1e-6 cover inverse & degenerate input hardening', () => {
  assert.equal(LIVE_PHOTO_GRID_SEGMENTS, 36);

  const cases = [
    [390, 844, 1600, 900],
    [1440, 900, 720, 1280],
    [390, 236, 1024, 1024],
    [500, 500, 800, 1200]
  ];
  const points = [
    { x: 0.43, y: 0.34 },
    { x: 0.57, y: 0.34 },
    { x: 0.5, y: 0.46 },
    { x: 0.28, y: 0.72 }
  ];
  for (const [cw, ch, iw, ih] of cases) {
    const cover = computePortraitCoverTransform(cw, ch, iw, ih);
    assert.ok(Number.isFinite(cover.scaleX) && cover.scaleX > 0);
    assert.ok(Number.isFinite(cover.scaleY) && cover.scaleY > 0);
    for (const pt of points) {
      const g = projectImagePointToGridUv(pt, cover);
      const reconX = (g.x - 0.5) * cover.scaleX + 0.5 + cover.offsetX;
      const reconY = (g.y - 0.5) * cover.scaleY + 0.5 + cover.offsetY;
      assert.ok(Math.abs(reconX - pt.x) < 1e-6);
      assert.ok(Math.abs(reconY - pt.y) < 1e-6);
    }
  }

  assert.equal(sampleBlinkWeight(-5), 0);
  assert.equal(sampleBlinkWeight(0), 0);
  assert.equal(sampleBlinkWeight(65), 1);
  assert.equal(sampleBlinkWeight(75), 1);
  assert.equal(sampleBlinkWeight(85), 1);
  assert.equal(sampleBlinkWeight(195), 0);
  assert.equal(sampleBlinkWeight(500), 0);
  assert.ok(sampleBlinkWeight(35) > 0.5);
  assert.ok(sampleBlinkWeight(140) < 0.5);
  assert.equal(sampleBlinkWeight([]), 0);
  assert.equal(sampleBlinkWeight([75]), 0);
  assert.equal(sampleBlinkWeight({}), 0);
  assert.deepEqual(
    projectImagePointToGridUv({ x: [], y: [1] }, { scaleX: [], scaleY: {}, offsetX: [], offsetY: [0.2] }),
    { x: 0.5, y: 0.5 }
  );
});

// ===========================================================================
// T03: Headless Lifecycle & Deterministic stepFrameForTest(dtSec)
// ===========================================================================
test('T03: Headless mount, monotonic stepFrameForTest, NaN/Infinity hardening & clean dispose', () => {
  const driver = createLivePhotoDriver({ seed: 42 });
  const res = driver.mount(null);
  assert.equal(res.ok, true);
  assert.equal(res.headless, true);
  assert.equal(res.renderer, 'headless');

  let prevFrames = driver.getTelemetry().frameCount;
  for (let i = 0; i < 6; i += 1) {
    const snap = driver.stepFrameForTest(0.05);
    assert.ok(snap.frameCount > prevFrames, 'frameCount must increment monotonically');
    assertAllFiniteNumbers(snap, `step[${i}]`);
    prevFrames = snap.frameCount;
  }

  // Degenerate dtSec values must never produce NaN or throw
  for (const badDt of [NaN, Infinity, -Infinity, -1, 0, null, {}, []]) {
    const snap = driver.stepFrameForTest(badDt);
    assertAllFiniteNumbers(snap, `badDt(${String(badDt)})`);
  }

  assert.deepEqual(driver.captureSnapshot().ok, false);
  driver.dispose();
  assert.equal(driver.getState().disposed, true);
  assert.equal(driver.getState().mounted, false);
});

// ===========================================================================
// T04: FSM Wiring Inside livePhotoDriver.js
// ===========================================================================
test('T04: FSM wiring for thinking, listening, activities, all 7 reactions, wink, visemes & closed-eye suppression', () => {
  const driver = createLivePhotoDriver({ seed: 42 });
  driver.mount(null);

  // Thinking choreography
  const blinkBefore = driver.getTelemetry().blinkCount;
  driver.setThinking(true);
  assert.equal(driver.getTelemetry().fsmState, 'thinking');
  assert.equal(driver.getTelemetry().blinkCount, blinkBefore + 1, 'setThinking(true) must trigger entry blink');
  const thinkSnap = driver.stepFrameForTest(0.55);
  assert.ok(Math.abs(thinkSnap.eyeGaze.x) >= 0.45, `Expected thinking eyeGaze.x >= 0.45, got ${thinkSnap.eyeGaze.x}`);
  assert.ok(thinkSnap.eyeGaze.y <= -0.35, `Expected upward thinking eyeGaze.y <= -0.35, got ${thinkSnap.eyeGaze.y}`);
  assert.ok(Math.abs(thinkSnap.headRoll) >= 0.06, `Expected thinking headRoll >= 0.06, got ${thinkSnap.headRoll}`);
  assert.ok(thinkSnap.thinkingAura > 0.5, `Expected thinkingAura > 0.5, got ${thinkSnap.thinkingAura}`);
  driver.setThinking(false);
  assert.notEqual(driver.getTelemetry().fsmState, 'thinking', 'setThinking(false) must exit thinking immediately');

  // Listening / typing
  driver.setUserTyping(true, 0.9);
  assert.equal(driver.getState().isListening, true);
  const listenSnap = driver.stepFrameForTest(0.35);
  assert.equal(listenSnap.fsmState, 'listening');
  assert.ok(listenSnap.eyeGaze.y > 0.2, `Expected downward listening gaze > 0.2, got ${listenSnap.eyeGaze.y}`);
  driver.setUserTyping(false);

  // Activity mapping
  driver.setActivity('preparing');
  assert.equal(driver.getTelemetry().fsmState, 'thinking');
  driver.setActivity('replying');
  assert.equal(driver.getTelemetry().fsmState, 'speaking');
  driver.setActivity('dreaming');
  assert.equal(driver.getTelemetry().fsmState, 'sleepy');
  driver.setActivity('idle');
  assert.equal(driver.getTelemetry().fsmState, 'idle');

  // All 7 companion reactions
  driver.triggerReaction('pat');
  const patSnap = driver.stepFrameForTest(0.45);
  assert.equal(patSnap.fsmState, 'reacting:pat');
  assert.ok(patSnap.happySquint > 0.6, `Expected pat happySquint > 0.6, got ${patSnap.happySquint}`);
  assert.ok(patSnap.cheekBlush > 0.4, `Expected pat cheekBlush > 0.4, got ${patSnap.cheekBlush}`);

  driver.triggerReaction('poke', { side: -1 });
  const pokeSnap = driver.stepFrameForTest(0.25);
  assert.equal(pokeSnap.fsmState, 'reacting:poke');
  assert.equal(pokeSnap.cheekSquish.side, -1);
  assert.ok(pokeSnap.cheekSquish.amount > 0.4, `Expected poke cheekSquish.amount > 0.4, got ${pokeSnap.cheekSquish.amount}`);

  driver.triggerReaction('hug');
  const hugSnap = driver.stepFrameForTest(0.4);
  assert.equal(hugSnap.fsmState, 'reacting:hug');
  assert.ok(hugSnap.cheekBlush > 0.3);

  driver.triggerReaction('heart');
  const heartSnap = driver.stepFrameForTest(0.4);
  assert.equal(heartSnap.fsmState, 'reacting:heart');
  assert.ok(Math.abs(heartSnap.blinkL - heartSnap.blinkR) > 0.5, 'heart reaction must produce single-eye wink');

  driver.triggerReaction('flower');
  assert.equal(driver.stepFrameForTest(0.3).fsmState, 'reacting:flower');

  driver.triggerReaction('lift');
  assert.equal(driver.stepFrameForTest(0.3).fsmState, 'reacting:lift');

  driver.triggerReaction('night');
  const nightSnap = driver.stepFrameForTest(0.6);
  assert.equal(nightSnap.fsmState, 'reacting:night');
  assert.ok(nightSnap.sleepyDroop > 0.4, `Expected night sleepyDroop > 0.4, got ${nightSnap.sleepyDroop}`);

  // Let reaction finish, then test single-eye triggerBlink
  driver.stepFrameForTest(3.0);
  driver.setActivity('idle');
  driver.stepFrameForTest(0.3);
  driver.triggerBlink({ winkSide: -1 });
  const winkSnap = driver.stepFrameForTest(0.075);
  assert.ok(winkSnap.blinkL > 0.5 && winkSnap.blinkR < 0.05, `Expected left wink only, got L=${winkSnap.blinkL} R=${winkSnap.blinkR}`);
  driver.stepFrameForTest(0.25);

  // Visemes -> mouthOpen
  driver.setVisemes({ open: 0.65, aa: 0.6, oh: 0.3 });
  const speakSnap = driver.stepFrameForTest(0.1);
  assert.ok(speakSnap.mouthOpen > 0.2, `Expected mouthOpen > 0.2, got ${speakSnap.mouthOpen}`);
  driver.setVisemes({ open: 0, aa: 0, oh: 0 });
  driver.setSpeaking(false);

  // Closed-eye hint suppression while preserving normalized faceRig coordinates
  driver.setFaceRig({
    leftEye: { x: 0.38, y: 0.41 },
    rightEye: { x: 0.62, y: 0.41 },
    mouth: { x: 0.5, y: 0.64 },
    neck: { x: 0.5, y: 0.8 },
    calibrated: true,
    eyeAspect: 0.78,
    eyeOpennessHint: 'closed'
  });
  assert.deepEqual(driver.getState().faceRig.leftEye, { x: 0.38, y: 0.41 });
  assert.equal(driver.getTelemetry().faceRig.eyeAspect, 0.78);
  assert.equal(driver.getTelemetry().faceRig.eyeOpennessHint, 'closed');
  driver.triggerBlink();
  const closedSnap = driver.stepFrameForTest(0.075);
  assert.ok(closedSnap.blinkL <= 0.2 && closedSnap.blinkR <= 0.2, `Expected closed-eye blink <= 0.2, got ${closedSnap.blinkL}`);

  driver.dispose();
});

// ===========================================================================
// T05: window.__avatarState, .livephoto-stage Datasets & subscribeTelemetry
// ===========================================================================
test('T05: window.__avatarState schema, legacy + v2 datasets, subscribeTelemetry isolation & cleanup', async () => {
  await withMockDom({ enableWebGL2: false }, (env) => {
    const driver = createLivePhotoDriver({ seed: 42 });
    const res = driver.mount(env.container);
    assert.equal(res.ok, true);
    assert.equal(res.renderer, 'canvas2d');

    const stage = env.container.children[0];
    assert.equal(stage.dataset.role, 'livephoto-stage');
    assert.equal(stage.dataset.pose, 'idle');
    assert.equal(stage.dataset.expression, 'neutral');
    assert.equal(stage.dataset.renderer, 'canvas2d');
    assert.equal(stage.dataset.fsmState, 'idle');
    assert.equal(stage.dataset.blinkActive, 'false');
    assert.equal(stage.dataset.videoActive, 'false');
    assert.ok(typeof stage.dataset.ambientMicro === 'string');

    const st = env.window.__avatarState;
    assert.ok(st && st.version === 2, 'window.__avatarState must exist with version === 2');
    for (const key of [
      'renderer', 'fsmState', 'ambientMicro', 'emotion', 'frameCount', 'blinkCount',
      'blinkL', 'blinkR', 'happySquint', 'sleepyDroop', 'eyeGaze', 'headRoll',
      'headPitch', 'headNod', 'mouthOpen', 'cheekBlush', 'cheekSquish',
      'thinkingAura', 'faceRig', 'videoPool'
    ]) {
      assert.ok(key in st, `window.__avatarState missing key: ${key}`);
    }
    assertAllFiniteNumbers(st, 'window.__avatarState');

    // Blink active dataset flip: false -> true -> false
    assert.equal(stage.dataset.blinkActive, 'false');
    driver.triggerBlink();
    driver.stepFrameForTest(0.075);
    assert.equal(stage.dataset.blinkActive, 'true');
    driver.stepFrameForTest(0.25);
    assert.equal(stage.dataset.blinkActive, 'false');

    // FSM state dataset updates
    driver.setThinking(true);
    driver.stepFrameForTest(0.05);
    assert.equal(stage.dataset.fsmState, 'thinking');
    driver.triggerReaction('pat');
    driver.stepFrameForTest(0.05);
    assert.equal(stage.dataset.fsmState, 'reacting:pat');

    // subscribeTelemetry isolation & unsubscribe
    const received = [];
    const unsubBad = driver.subscribeTelemetry(() => {
      throw new Error('subscriber crash');
    });
    const unsubGood = driver.subscribeTelemetry((snap) => received.push(snap.frameCount));

    driver.stepFrameForTest(0.05);
    assert.equal(received.length, 1);
    unsubGood();
    driver.stepFrameForTest(0.05);
    assert.equal(received.length, 1, 'Unsubscribed listener must not receive further frames');
    unsubBad();

    driver.dispose();
    assert.equal(env.window.__avatarState, undefined, 'dispose() must clean up owned window.__avatarState');
  });
});

// ===========================================================================
// T06: Mock Canvas2D Software Pixel-Buffer Rendering Diff Proof
// ===========================================================================
test('T06: Software Canvas2D RGBA framebuffer proves pixel-level RGB diff for blink, thinking, pat & mouth visemes', async () => {
  const portrait = createSyntheticPortrait(128, 128);
  await withMockDom({ enableWebGL2: false, canvasWidth: 128, canvasHeight: 128, portraitImg: portrait }, async (env) => {
    const driver = createLivePhotoDriver({
      seed: 42,
      photoSource: 'data:image/png;base64,synthetic',
      faceRig: {
        leftEye: { x: 0.39, y: 0.42 },
        rightEye: { x: 0.61, y: 0.42 },
        mouth: { x: 0.50, y: 0.62 },
        neck: { x: 0.50, y: 0.80 },
        calibrated: true
      }
    });
    driver.mount(env.container);
    // Allow MockImage microtask onload to fire
    await new Promise((r) => setTimeout(r, 0));

    // Settle fade to 1.0 in calm idle with eyes open
    driver.stepFrameForTest(0.8);
    const c2d = env.getLastCanvas2D();
    assert.ok(c2d, 'Expected Canvas2D software context');

    const idleSnap = driver.getTelemetry();
    assert.equal(idleSnap.blinkL, 0);
    assert.equal(idleSnap.blinkR, 0);
    const bufIdle = c2d.getBufferCopy();

    const eyeRoi = { x0: 0.30, x1: 0.70, y0: 0.35, y1: 0.49 };
    const cheekRoi = { x0: 0.28, x1: 0.72, y0: 0.48, y1: 0.60 };
    const mouthRoi = { x0: 0.40, x1: 0.60, y0: 0.57, y1: 0.68 };

    // 1. Mid-blink peak (t = 75ms)
    driver.triggerBlink();
    driver.stepFrameForTest(0.075);
    const bufMidBlink = c2d.getBufferCopy();
    const blinkDiff = meanAbsRgbDiffInRoi(bufIdle, bufMidBlink, 128, 128, eyeRoi);
    assert.ok(blinkDiff > 8.0, `Expected Eye ROI blink RGB diff > 8.0, got ${blinkDiff.toFixed(2)}`);

    // Finish blink & settle back
    driver.stepFrameForTest(0.35);
    const bufIdle2 = c2d.getBufferCopy();

    // 2. Thinking choreography (t = 550ms -> iris gaze up-right + head tilt)
    driver.setThinking(true);
    driver.stepFrameForTest(0.55);
    const bufThinking = c2d.getBufferCopy();
    const thinkDiff = meanAbsRgbDiffInRoi(bufIdle2, bufThinking, 128, 128, eyeRoi);
    assert.ok(thinkDiff > 4.0, `Expected Eye ROI thinking RGB diff > 4.0, got ${thinkDiff.toFixed(2)}`);
    driver.setThinking(false);
    driver.stepFrameForTest(0.6);

    // 3. Pat reaction (happy crescent squint + bilateral cheek blush)
    const bufBeforePat = c2d.getBufferCopy();
    driver.triggerReaction('pat');
    driver.stepFrameForTest(0.4);
    const bufPat = c2d.getBufferCopy();
    const patEyeDiff = meanAbsRgbDiffInRoi(bufBeforePat, bufPat, 128, 128, eyeRoi);
    const patCheekDiff = meanAbsRgbDiffInRoi(bufBeforePat, bufPat, 128, 128, cheekRoi);
    assert.ok(patEyeDiff > 4.0, `Expected pat Eye ROI diff > 4.0, got ${patEyeDiff.toFixed(2)}`);
    assert.ok(patCheekDiff > 0.5, `Expected pat Cheek ROI diff > 0.5, got ${patCheekDiff.toFixed(2)}`);

    // 4. Mouth visemes -> feathered inner oral cavity
    driver.stepFrameForTest(2.0);
    const bufBeforeSpeak = c2d.getBufferCopy();
    driver.setVisemes({ open: 0.85, aa: 0.8 });
    driver.stepFrameForTest(0.12);
    const bufSpeak = c2d.getBufferCopy();
    const mouthDiff = meanAbsRgbDiffInRoi(bufBeforeSpeak, bufSpeak, 128, 128, mouthRoi);
    assert.ok(mouthDiff > 2.0, `Expected Mouth ROI viseme diff > 2.0, got ${mouthDiff.toFixed(2)}`);

    driver.dispose();
  });
});

// ===========================================================================
// T07: webglcontextlost & webglcontextrestored Static Fallback
// ===========================================================================
test('T07: webglcontextlost inserts static fallback <img alt="角色静态头像"> & webglcontextrestored recovers', async () => {
  await withMockDom({ enableWebGL2: true }, (env) => {
    const driver = createLivePhotoDriver({
      seed: 42,
      photoSource: 'data:image/png;base64,fallbacktest'
    });
    const res = driver.mount(env.container);
    assert.equal(res.renderer, 'webgl2');

    const stage = env.container.children[0];
    const canvas = stage.children[0];
    let prevented = false;

    canvas.dispatchEvent('webglcontextlost', {
      preventDefault() {
        prevented = true;
      }
    });
    assert.equal(prevented, true, 'webglcontextlost must call event.preventDefault()');

    const imgs = stage.querySelectorAll((el) => el.tagName === 'IMG' && el.alt === '角色静态头像');
    assert.equal(imgs.length, 1, 'Static fallback <img alt="角色静态头像"> must be inserted on context loss');
    assert.ok(imgs[0].src.length > 0, 'Fallback <img> must have non-empty src');

    canvas.dispatchEvent('webglcontextrestored', {});
    const imgsAfter = stage.querySelectorAll((el) => el.tagName === 'IMG' && el.alt === '角色静态头像');
    assert.equal(imgsAfter.length, 0, 'Static fallback <img> must be removed on webglcontextrestored');

    driver.dispose();
  });
});

// ===========================================================================
// T08: externalTapGestures Double-Trigger Guard
// ===========================================================================
test('T08: externalTapGestures & click dedupe prevent StagePanel pointerup + canvas click double-trigger', async () => {
  await withMockDom({ enableWebGL2: false }, async (env) => {
    // 1. Default behavior: clicking canvas triggers onClickPortrait and tap reaction
    let clicks = 0;
    const dDefault = createLivePhotoDriver({
      seed: 42,
      onClickPortrait: () => {
        clicks += 1;
      }
    });
    dDefault.mount(env.container);
    const canvas1 = env.container.children[0].children[0];
    canvas1.dispatchEvent('click', {});
    assert.equal(clicks, 1);
    assert.equal(dDefault.getTelemetry().fsmState, 'reacting:tap');

    // Trailing synthetic click right after triggerReaction('pat') must NOT clobber pat
    dDefault.triggerReaction('pat');
    canvas1.dispatchEvent('click', {});
    assert.equal(clicks, 1, 'Trailing canvas click within 150ms of triggerReaction must be deduped');
    assert.equal(dDefault.getTelemetry().fsmState, 'reacting:pat');
    dDefault.dispose();

    // 2. externalTapGestures: true suppresses built-in click completely
    let extClicks = 0;
    const dExt = createLivePhotoDriver({
      seed: 42,
      externalTapGestures: true,
      onClickPortrait: () => {
        extClicks += 1;
      }
    });
    dExt.mount(env.container);
    const canvas2 = env.container.children[0].children[0];
    canvas2.dispatchEvent('click', {});
    assert.equal(extClicks, 0);
    assert.equal(dExt.getTelemetry().fsmState, 'idle');

    // Explicit triggerReaction and triggerTapReaction still work cleanly
    dExt.triggerReaction('pat');
    assert.equal(dExt.getTelemetry().fsmState, 'reacting:pat');
    dExt.triggerTapReaction();
    assert.equal(dExt.getTelemetry().fsmState, 'reacting:tap');

    // After dedupe window expires, runtime toggle back to false re-enables click
    await new Promise((r) => setTimeout(r, 165));
    dExt.setExternalTapGestures(false);
    canvas2.dispatchEvent('click', {});
    assert.equal(extClicks, 1);

    dExt.dispose();
  });
});

// ===========================================================================
// T09: setVideoLoops Lazy Dynamic Import & Video Pool Wiring
// ===========================================================================
test('T09: setVideoLoops lazily imports videoLoopPool.js only on non-empty clips, tracks states, respects reducedMotion & disposes', async () => {
  await withMockDom({ enableWebGL2: false }, async (env) => {
    const driver = createLivePhotoDriver({ seed: 42 });
    driver.mount(env.container);
    const stage = env.container.children[0];

    // 1. Empty / null must NOT instantiate video pool DOM wrapper
    const rNull = await driver.setVideoLoops(null);
    assert.equal(rNull.ok, true);
    assert.deepEqual(rNull.boundSlots, []);
    assert.equal(stage.dataset.videoActive, 'false');
    assert.equal(
      stage.querySelectorAll((el) => el.className === 'livephoto-video-pool').length,
      0,
      'setVideoLoops(null) must not mount video pool'
    );

    const rEmpty = await driver.setVideoLoops({});
    assert.equal(rEmpty.ok, true);
    assert.equal(
      stage.querySelectorAll((el) => el.className === 'livephoto-video-pool').length,
      0,
      'setVideoLoops({}) must not mount video pool'
    );

    // 2. Non-empty clips lazily import videoLoopPool.js and mount dual <video>
    const rBound = await driver.setVideoLoops({
      idle: 'https://example.com/idle.mp4',
      thinking: 'https://example.com/thinking.mp4'
    });
    assert.equal(rBound.ok, true);
    assert.deepEqual(rBound.boundSlots, ['idle', 'thinking']);
    assert.equal(rBound.activeSlot, 'idle');
    assert.equal(stage.dataset.videoActive, 'true');
    assert.deepEqual(env.window.__avatarState.videoPool.boundSlots, ['idle', 'thinking']);
    assert.equal(env.window.__avatarState.videoPool.activeSlot, 'idle');
    assert.equal(stage.querySelectorAll((el) => el.tagName === 'VIDEO').length, 2);

    // 3. State transition to thinking switches active slot to 'thinking'
    driver.setThinking(true);
    await new Promise((r) => setTimeout(r, 30));
    assert.equal(driver.getTelemetry().videoPool.activeSlot, 'thinking');
    assert.equal(stage.dataset.videoActive, 'true');

    // 4. reducedMotion pauses video pool and drops data-video-active to false
    driver.setReducedMotion(true);
    assert.equal(stage.dataset.videoActive, 'false');
    assert.equal(driver.getTelemetry().videoPool.activeSlot, null);

    // 5. Clearing clips resets cleanly
    driver.setReducedMotion(false);
    await driver.setVideoLoops(null);
    assert.equal(stage.dataset.videoActive, 'false');
    assert.deepEqual(driver.getTelemetry().videoPool.boundSlots, []);

    driver.dispose();
  });
});

// ===========================================================================
// T10: prefers-reduced-motion: reduce Strict Compliance
// ===========================================================================
test('T10: prefers-reduced-motion clamps all autonomous motion initially and on dynamic matchMedia change', async () => {
  // Initial matches: true
  await withMockDom({ enableWebGL2: false, reducedMotion: true }, (env) => {
    const driver = createLivePhotoDriver({ seed: 42 });
    driver.mount(env.container);
    const stage = env.container.children[0];
    assert.equal(stage.classList.contains('is-reduced-motion'), true);

    driver.setThinking(true);
    driver.triggerBlink();
    driver.triggerReaction('poke', { side: 1 });
    const snap = driver.stepFrameForTest(1.0);
    assert.equal(snap.blinkL, 0);
    assert.equal(snap.blinkR, 0);
    assert.equal(snap.eyeGaze.x, 0);
    assert.equal(snap.eyeGaze.y, 0);
    assert.equal(snap.headRoll, 0);
    assert.equal(snap.thinkingAura, 0);
    assert.equal(snap.cheekSquish.amount, 0);
    driver.dispose();
  });

  // Dynamic toggle false -> true via matchMedia change event
  await withMockDom({ enableWebGL2: false, reducedMotion: false }, (env) => {
    const driver = createLivePhotoDriver({ seed: 42 });
    driver.mount(env.container);
    const stage = env.container.children[0];

    driver.setThinking(true);
    const activeSnap = driver.stepFrameForTest(0.55);
    assert.ok(activeSnap.thinkingAura > 0.5);

    env.mql.triggerChange(true);
    assert.equal(stage.classList.contains('is-reduced-motion'), true);
    const clampedSnap = driver.stepFrameForTest(0.1);
    assert.equal(clampedSnap.thinkingAura, 0);
    assert.equal(clampedSnap.headRoll, 0);
    assert.equal(clampedSnap.eyeGaze.x, 0);
    assert.equal(clampedSnap.blinkL, 0);
    driver.dispose();
  });
});

// ===========================================================================
// T11: avatarDriver.js v2 Forwarding, State Caching, Mode Switching & Telemetry Hub
// ===========================================================================
test('T11: avatarDriver v2 forwarding, state caching across chibi25d <-> livephoto <-> vrm, telemetry hub & cleanup', async () => {
  const live = createLivePhotoDriver({ seed: 42 });
  const chibi = createChibi25dDriver();
  const vrm = createVrmDriver();

  const mgr = createAvatarDriverManager({
    drivers: {
      [AVATAR_MODES.LIVE_PHOTO]: live,
      [AVATAR_MODES.CHIBI_25D]: chibi,
      [AVATAR_MODES.VRM_3D]: vrm
    },
    initialMode: AVATAR_MODES.CHIBI_25D,
    fallbackMode: AVATAR_MODES.CHIBI_25D
  });

  // 1. Mount in chibi25d (lacks v2 methods) -> 0 throws & expression preserved
  await mgr.mount(null, AVATAR_MODES.CHIBI_25D);
  mgr.setExpression('gentle');
  mgr.setNightAmbience(true);
  mgr.setFaceRig({ leftEye: { x: 0.4, y: 0.4 }, rightEye: { x: 0.6, y: 0.4 }, calibrated: true });
  mgr.setFaceRigMeta({ eyeAspect: 0.72, eyeOpennessHint: 'open', confidence: 0.91, source: 'canvas_heuristic' });
  mgr.setUserTyping(true, 0.8);
  mgr.setActivity('preparing');
  mgr.setThinking(true);
  mgr.triggerReaction('pat');
  mgr.triggerBlink();
  mgr.setVideoLoops({ idle: 'https://example.com/idle.mp4' });

  // Cached expression must NOT be clobbered by chibi25d graceful degradation
  assert.equal(mgr.getState().expression, 'gentle');

  // Fallback telemetry must be schema-complete & finite
  const chibiTel = mgr.getTelemetry();
  assert.equal(chibiTel.version, 2);
  assert.equal(chibiTel.mode, AVATAR_MODES.CHIBI_25D);
  assert.equal(chibiTel.fsmState, 'thinking');
  assertAllFiniteNumbers(chibiTel, 'chibiFallbackTelemetry');

  // 2. Subscribe before switching modes
  const received = [];
  const unsub = mgr.subscribeTelemetry((snap) => received.push(snap));

  // 3. Switch to livephoto -> cached state must replay cleanly
  const swLive = await mgr.setMode(AVATAR_MODES.LIVE_PHOTO);
  assert.equal(swLive.ok, true);
  assert.equal(live.getTelemetry().fsmState, 'thinking');
  assert.equal(live.getState().nightAmbience, true);
  assert.equal(live.getTelemetry().faceRig.eyeAspect, 0.72);
  assert.deepEqual(live.getTelemetry().videoPool.boundSlots, ['idle']);

  // 4. Stepping live emits telemetry through manager hub
  const beforeCount = received.length;
  live.stepFrameForTest(0.15);
  assert.ok(received.length > beforeCount, 'Manager subscriber must receive livePhotoDriver telemetry');
  const latest = received[received.length - 1];
  assert.equal(latest.mode, AVATAR_MODES.LIVE_PHOTO);
  assert.equal(mgr.getTelemetry().frameCount, latest.frameCount);

  // Also test mgr.stepFrameForTest forwarding
  const stepped = mgr.stepFrameForTest(0.1);
  assert.ok(stepped.frameCount > latest.frameCount);

  // 5. Switch back to chibi25d -> live disposed & old telemetry detached (no leaks)
  const swChibi = await mgr.setMode(AVATAR_MODES.CHIBI_25D);
  assert.equal(swChibi.ok, true);
  assert.equal(live.getState().disposed, true);
  const countAfterSwitch = received.length;
  // Stepping disposed live driver must not leak into manager subscribers
  live.stepFrameForTest(0.1);
  assert.equal(received.length, countAfterSwitch, 'Disposed driver must not emit to manager subscribers');

  // Round-trip back to livephoto in headless mode must re-mount live cleanly
  const swLive2 = await mgr.setMode(AVATAR_MODES.LIVE_PHOTO);
  assert.equal(swLive2.ok, true);
  assert.equal(live.getState().disposed, false);

  // Verify window.__avatarDriver & window.__avatarState cleanup in mock browser mode
  await withMockDom({ enableWebGL2: false }, async (env) => {
    const m2 = createAvatarDriverManager({
      drivers: {
        [AVATAR_MODES.LIVE_PHOTO]: createLivePhotoDriver({ seed: 7 }),
        [AVATAR_MODES.CHIBI_25D]: createChibi25dDriver()
      },
      initialMode: AVATAR_MODES.LIVE_PHOTO
    });
    await m2.mount(env.container, AVATAR_MODES.LIVE_PHOTO);
    assert.equal(env.window.__avatarDriver, m2);
    assert.ok(env.window.__avatarState && env.window.__avatarState.version === 2);
    m2.dispose();
    assert.equal(env.window.__avatarDriver, undefined);
    assert.equal(env.window.__avatarState, undefined);
  });

  unsub();
  mgr.dispose();
});

// ===========================================================================
// T12: Mock WebGL2 Uniform Upload & Resource Cleanup Smoke
// ===========================================================================
test('T12: Mock WebGL2 uniform upload (finite, 7776 indices, blink/squint/squish/thinking) & resource disposal', async () => {
  await withMockDom({ enableWebGL2: true, canvasWidth: 320, canvasHeight: 240 }, (env) => {
    const driver = createLivePhotoDriver({ seed: 42 });
    const res = driver.mount(env.container);
    assert.equal(res.renderer, 'webgl2');

    const gl = env.getLastWebGL2();
    assert.ok(gl, 'Expected mock WebGL2 context');

    const checkAllUniformsFinite = (label) => {
      assert.ok(gl.__uniforms.size >= 25, `Expected >= 25 uniforms uploaded at ${label}, got ${gl.__uniforms.size}`);
      for (const [name, vals] of gl.__uniforms.entries()) {
        for (const v of vals) {
          assert.ok(Number.isFinite(v), `Non-finite uniform ${name} at ${label}: ${v}`);
        }
      }
    };

    // Initial draw
    assert.ok(gl.__calls.drawElements.length >= 1);
    assert.equal(gl.__calls.drawElements[0].count, 36 * 36 * 6);
    checkAllUniformsFinite('mount');

    // Blink peak
    driver.triggerBlink();
    driver.stepFrameForTest(0.075);
    checkAllUniformsFinite('blink');
    assert.ok(gl.__uniforms.get('uBlinkL')[0] > 0.8, `Expected uBlinkL > 0.8, got ${gl.__uniforms.get('uBlinkL')[0]}`);
    assert.ok(gl.__uniforms.get('uBlinkR')[0] > 0.8, `Expected uBlinkR > 0.8, got ${gl.__uniforms.get('uBlinkR')[0]}`);
    driver.stepFrameForTest(0.25);

    // Thinking
    driver.setThinking(true);
    driver.stepFrameForTest(0.55);
    checkAllUniformsFinite('thinking');
    assert.ok(gl.__uniforms.get('uThinkingAura')[0] > 0.5);
    assert.ok(Math.abs(gl.__uniforms.get('uEyeGaze')[0]) > 0.45);
    driver.setThinking(false);

    // Pat (happy squint + blush)
    driver.triggerReaction('pat');
    driver.stepFrameForTest(0.45);
    checkAllUniformsFinite('pat');
    assert.ok(gl.__uniforms.get('uHappySquint')[0] > 0.5);
    assert.ok(gl.__uniforms.get('uCheekBlush')[0] > 0.3);

    // Poke (cheek squish)
    driver.triggerReaction('poke', { side: 1 });
    driver.stepFrameForTest(0.25);
    checkAllUniformsFinite('poke');
    assert.equal(gl.__uniforms.get('uCheekSquish')[0], 1);
    assert.ok(gl.__uniforms.get('uCheekSquish')[1] > 0.4);

    // Visemes
    driver.setVisemes({ open: 0.7, aa: 0.5, ih: 0.2, ou: 0.1, ee: 0.3, oh: 0.4 });
    driver.stepFrameForTest(0.12);
    checkAllUniformsFinite('visemes');
    assert.ok(gl.__uniforms.get('uMouthOpen')[0] > 0.3);

    // Dispose releases all WebGL2 GPU resources
    driver.dispose();
    assert.equal(gl.__calls.deletedTextures, 1);
    assert.equal(gl.__calls.deletedBuffers, 2);
    assert.equal(gl.__calls.deletedVaos, 1);
    assert.equal(gl.__calls.deletedPrograms, 1);
  });
});

// ===========================================================================
// Runner
// ===========================================================================
let passed = 0;
for (const t of TESTS) {
  try {
    await t.fn();
    passed += 1;
    console.log(`PASS | ${t.name}`);
  } catch (err) {
    console.error(`FAIL | ${t.name}`);
    console.error(err?.stack || err);
    process.exit(1);
  }
}

console.log(`\nLivePhoto v2 & AvatarDriver Hub Suite: ${passed}/${TESTS.length} PASS`);
