// Physical Scene Card Tool: compact NTAG213 URL builder, NDEF byte calculator,
// Android Chrome Web NFC writer, and zero-dependency offline QR Code SVG encoder.
// Pure ES Module — compatible with modern browsers and Node 22.

import { SCENE_ID, resolveSceneId } from '../config/scenes.js';

export const DEFAULT_PUBLIC_BASE_URL = 'https://ltt2003m-hash.github.io/xiaotao-chat/';
export const NTAG213_MAX_BYTES = 137;

const NDEF_URI_PREFIXES = [
  { prefix: 'https://www.', code: 0x02 },
  { prefix: 'http://www.', code: 0x01 },
  { prefix: 'https://', code: 0x04 },
  { prefix: 'http://', code: 0x03 }
];

function utf8ByteLength(str) {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(str).length;
  }
  return unescape(encodeURIComponent(str)).length;
}

function utf8Bytes(str) {
  if (typeof TextEncoder !== 'undefined') {
    return Array.from(new TextEncoder().encode(str));
  }
  const encoded = unescape(encodeURIComponent(str));
  const out = [];
  for (let i = 0; i < encoded.length; i += 1) {
    out.push(encoded.charCodeAt(i));
  }
  return out;
}

/**
 * Calculates the real NDEF TLV + Short URI Record byte length for NTAG213.
 * Layout:
 * - NDEF Message TLV header (0x03, len): 2 bytes
 * - Short Record Header (0xD1), Type Len (0x01), Payload Len (1 byte), Type 'U' (0x55), URI ID code (1 byte): 5 bytes
 * - URI body after NFC Forum prefix abbreviation: N bytes
 * - Terminator TLV (0xFE): 1 byte
 * Total = 8 + N bytes.
 */
export function measureNdefUriBytes(url) {
  const raw = typeof url === 'string' ? url.trim() : '';
  if (!raw) return 0;

  let body = raw;
  for (const entry of NDEF_URI_PREFIXES) {
    if (raw.startsWith(entry.prefix)) {
      body = raw.slice(entry.prefix.length);
      break;
    }
  }
  const bodyLen = utf8ByteLength(body);
  // TLV (2) + NDEF Short Record header/type/id (5) + body + Terminator TLV (1)
  return 8 + bodyLen;
}

function resolveCardBaseUrl(baseHref) {
  const explicit = typeof baseHref === 'string' ? baseHref.trim() : '';
  if (explicit) {
    try {
      const u = new URL(explicit);
      if (u.protocol === 'https:' || u.protocol === 'http:') {
        u.search = '';
        u.hash = '';
        return u.toString();
      }
    } catch {}
  }

  if (typeof window !== 'undefined' && window.location) {
    try {
      const u = new URL(window.location.href);
      const isLocal =
        u.hostname === 'localhost' ||
        u.hostname === '127.0.0.1' ||
        u.hostname === '0.0.0.0' ||
        u.hostname.endsWith('.local');
      if (u.protocol === 'https:' && !isLocal) {
        u.search = '';
        u.hash = '';
        return u.toString();
      }
    } catch {}
  }

  return DEFAULT_PUBLIC_BASE_URL;
}

export function buildSceneCardUrl(sceneId = SCENE_ID, source = 'nfc_card', baseHref = '') {
  const resolvedSceneId = resolveSceneId(sceneId);
  const cleanSource =
    typeof source === 'string' && source.trim()
      ? source.trim().toLowerCase().replace(/[^a-z0-9_-]/g, '').slice(0, 20) || 'nfc_card'
      : 'nfc_card';

  const base = resolveCardBaseUrl(baseHref);
  const u = new URL(base);
  u.search = `scene=${encodeURIComponent(resolvedSceneId)}&src=${encodeURIComponent(cleanSource)}`;
  u.hash = '';

  const url = u.toString();
  const ndefBytes = measureNdefUriBytes(url);

  return {
    sceneId: resolvedSceneId,
    source: cleanSource,
    url,
    ndefBytes,
    maxBytes: NTAG213_MAX_BYTES,
    fitsNtag213: ndefBytes <= NTAG213_MAX_BYTES
  };
}

export function buildCharacterActionCardUrl({
  charId = 'char_xiaotao',
  action = 'checkin',
  minutes = null,
  baseHref = ''
} = {}) {
  const cleanChar = typeof charId === 'string' && charId.trim() ? charId.trim() : 'char_xiaotao';
  const cleanAction = typeof action === 'string' ? action.trim().toLowerCase() : '';
  const validAction = ['focus', 'sleep', 'checkin'].includes(cleanAction) ? cleanAction : '';

  const base = resolveCardBaseUrl(baseHref);
  const u = new URL(base);
  u.search = '';
  u.hash = '';
  u.searchParams.set('char', cleanChar);
  if (validAction) {
    u.searchParams.set('action', validAction);
  }
  if (Number.isFinite(Number(minutes)) && Number(minutes) > 0) {
    u.searchParams.set('minutes', String(Math.round(Number(minutes))));
  }

  const url = u.toString();
  const ndefBytes = measureNdefUriBytes(url);

  return {
    charId: cleanChar,
    action: validAction || null,
    url,
    ndefBytes,
    maxBytes: NTAG213_MAX_BYTES,
    fitsNtag213: ndefBytes <= NTAG213_MAX_BYTES
  };
}

export function isWebNfcSupported() {
  return typeof window !== 'undefined' && 'NDEFReader' in window;
}

export async function writeSceneToNfcTag(url, { onStatus } = {}) {
  const targetUrl = typeof url === 'string' ? url.trim() : '';
  if (!targetUrl) {
    return {
      ok: false,
      supported: isWebNfcSupported(),
      message: '未生成有效场景链接，无法写入 NFC 贴纸。'
    };
  }

  if (!isWebNfcSupported()) {
    return {
      ok: false,
      supported: false,
      message:
        '当前浏览器不支持 Web NFC（需安卓版 Chrome）。请先点「复制链接」，用 NFC Tools App 写入 URL 记录，或打印背面二维码。'
    };
  }

  const bytes = measureNdefUriBytes(targetUrl);
  if (bytes > NTAG213_MAX_BYTES) {
    return {
      ok: false,
      supported: true,
      message: `链接 NDEF 长度 ${bytes} B 超出 NTAG213 容量（${NTAG213_MAX_BYTES} B），请缩短域名后再写卡。`
    };
  }

  try {
    if (typeof onStatus === 'function') {
      onStatus('请将空白 NTAG213 贴纸贴近手机背面 NFC 感应区...');
    }
    const ndef = new window.NDEFReader();
    await ndef.write({
      records: [{ recordType: 'url', data: targetUrl }]
    });
    const okMsg = '写入成功！现在用手机轻碰贴纸即可直达该场景。';
    if (typeof onStatus === 'function') {
      onStatus(okMsg);
    }
    return {
      ok: true,
      supported: true,
      message: okMsg
    };
  } catch (err) {
    const name = err?.name || '';
    let message = '写入 NFC 贴纸失败，请确认手机已开启 NFC 并重新贴近重试。';
    if (name === 'NotAllowedError') {
      message = 'NFC 权限被拒绝或未由点击触发，请允许 NFC 权限后重试。';
    } else if (name === 'AbortError') {
      message = '已取消本次 NFC 写卡操作。';
    } else if (name === 'NotSupportedError') {
      message = '该设备暂不支持写入此类型 NFC 标签，建议使用 NTAG213 贴纸或 NFC Tools App。';
    } else if (name === 'NetworkError') {
      message = 'NFC 贴纸移开太快或写入中断，请稳住贴紧手机背面 1～2 秒重试。';
    } else if (err?.message) {
      message = `NFC 写入失败：${err.message}`;
    }
    if (typeof onStatus === 'function') {
      onStatus(message);
    }
    return {
      ok: false,
      supported: true,
      message
    };
  }
}

// ============================================================================
// Pure Native Offline QR Code Encoder (ISO/IEC 18004, Byte Mode, Versions 1-6)
// Zero external dependencies — renders scannable SVG even completely offline.
// ============================================================================

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);
(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEc(data, ecCount) {
  const gen = rsGeneratorPoly(ecCount);
  const rem = new Uint8Array(ecCount);
  for (let i = 0; i < data.length; i += 1) {
    const factor = data[i] ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecCount - 1] = 0;
    if (factor !== 0) {
      for (let j = 0; j < ecCount; j += 1) {
        rem[j] ^= gfMul(gen[j + 1], factor);
      }
    }
  }
  return Array.from(rem);
}

// Versions 1-6 (no version-info bit block needed), EC Level M (00) + V6 Level L (01) fallback
const QR_SPECS = [
  { version: 1, ecBits: 0b00, totalData: 16, blocks: 1, ecPerBlock: 10, maxBytes: 14, align: [] },
  { version: 2, ecBits: 0b00, totalData: 28, blocks: 1, ecPerBlock: 16, maxBytes: 26, align: [6, 18] },
  { version: 3, ecBits: 0b00, totalData: 44, blocks: 1, ecPerBlock: 26, maxBytes: 42, align: [6, 22] },
  { version: 4, ecBits: 0b00, totalData: 64, blocks: 2, ecPerBlock: 18, maxBytes: 62, align: [6, 26] },
  { version: 5, ecBits: 0b00, totalData: 86, blocks: 2, ecPerBlock: 24, maxBytes: 84, align: [6, 30] },
  { version: 6, ecBits: 0b00, totalData: 108, blocks: 4, ecPerBlock: 16, maxBytes: 106, align: [6, 34] },
  { version: 6, ecBits: 0b01, totalData: 136, blocks: 2, ecPerBlock: 18, maxBytes: 134, align: [6, 34] }
];

function buildCodewords(bytes, spec) {
  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Byte mode indicator (0100) + 8-bit char count (versions 1-9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) {
    pushBits(b, 8);
  }

  const maxDataBits = spec.totalData * 8;
  // Terminator up to 4 zero bits
  const termLen = Math.min(4, maxDataBits - bits.length);
  pushBits(0, termLen);
  // Pad to byte boundary
  while (bits.length % 8 !== 0) {
    bits.push(0);
  }

  const dataCodewords = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j += 1) {
      val = (val << 1) | bits[i + j];
    }
    dataCodewords.push(val);
  }

  const padBytes = [0xec, 0x11];
  let padIdx = 0;
  while (dataCodewords.length < spec.totalData) {
    dataCodewords.push(padBytes[padIdx % 2]);
    padIdx += 1;
  }

  // Split into equal blocks (all specs above divide evenly)
  const blockSize = spec.totalData / spec.blocks;
  const dataBlocks = [];
  const ecBlocks = [];
  for (let b = 0; b < spec.blocks; b += 1) {
    const slice = dataCodewords.slice(b * blockSize, (b + 1) * blockSize);
    dataBlocks.push(slice);
    ecBlocks.push(rsComputeEc(slice, spec.ecPerBlock));
  }

  // Interleave data codewords, then EC codewords
  const interleaved = [];
  for (let i = 0; i < blockSize; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      interleaved.push(dataBlocks[b][i]);
    }
  }
  for (let i = 0; i < spec.ecPerBlock; i += 1) {
    for (let b = 0; b < spec.blocks; b += 1) {
      interleaved.push(ecBlocks[b][i]);
    }
  }
  return interleaved;
}

function computeFormatBits(ecBits, mask) {
  const data = (ecBits << 3) | mask;
  let rem = data << 10;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) {
      rem ^= 0x537 << (i - 10);
    }
  }
  return ((data << 10) | rem) ^ 0x5412;
}

function maskCondition(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function scoreMatrix(mat, n) {
  let penalty = 0;
  // Rule 1: adjacent modules in row/col
  for (let r = 0; r < n; r += 1) {
    let runLen = 1;
    for (let c = 1; c < n; c += 1) {
      if (mat[r][c] === mat[r][c - 1]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  for (let c = 0; c < n; c += 1) {
    let runLen = 1;
    for (let r = 1; r < n; r += 1) {
      if (mat[r][c] === mat[r - 1][c]) {
        runLen += 1;
        if (runLen === 5) penalty += 3;
        else if (runLen > 5) penalty += 1;
      } else {
        runLen = 1;
      }
    }
  }
  // Rule 2: 2x2 blocks
  for (let r = 0; r < n - 1; r += 1) {
    for (let c = 0; c < n - 1; c += 1) {
      const v = mat[r][c];
      if (v === mat[r][c + 1] && v === mat[r + 1][c] && v === mat[r + 1][c + 1]) {
        penalty += 3;
      }
    }
  }
  return penalty;
}

export function encodeQrMatrix(text) {
  const bytes = utf8Bytes(String(text || ''));
  const spec = QR_SPECS.find((s) => bytes.length <= s.maxBytes);
  if (!spec) {
    return null;
  }

  const size = spec.version * 4 + 17;
  const isFunc = Array.from({ length: size }, () => new Uint8Array(size));
  const baseMat = Array.from({ length: size }, () => new Uint8Array(size));

  const setFunc = (r, c, dark) => {
    if (r < 0 || c < 0 || r >= size || c >= size) return;
    isFunc[r][c] = 1;
    baseMat[r][c] = dark ? 1 : 0;
  };

  // Finder patterns + separators
  const drawFinder = (top, left) => {
    for (let dr = -1; dr <= 7; dr += 1) {
      for (let dc = -1; dc <= 7; dc += 1) {
        const r = top + dr;
        const c = left + dc;
        if (r < 0 || c < 0 || r >= size || c >= size) continue;
        const inOuter = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const onBorder = dr === 0 || dr === 6 || dc === 0 || dc === 6;
        const inCore = dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4;
        setFunc(r, c, inOuter && (onBorder || inCore));
      }
    }
  };
  drawFinder(0, 0);
  drawFinder(0, size - 7);
  drawFinder(size - 7, 0);

  // Timing patterns
  for (let i = 8; i < size - 8; i += 1) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Alignment patterns
  const align = spec.align;
  for (let i = 0; i < align.length; i += 1) {
    for (let j = 0; j < align.length; j += 1) {
      if ((i === 0 && j === 0) || (i === 0 && j === align.length - 1) || (i === align.length - 1 && j === 0)) {
        continue;
      }
      const cr = align[i];
      const cc = align[j];
      for (let dr = -2; dr <= 2; dr += 1) {
        for (let dc = -2; dc <= 2; dc += 1) {
          const dist = Math.max(Math.abs(dr), Math.abs(dc));
          setFunc(cr + dr, cc + dc, dist === 2 || dist === 0);
        }
      }
    }
  }

  // Reserve format info areas & dark module
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      isFunc[8][i] = 1;
      isFunc[i][8] = 1;
    }
  }
  for (let i = 0; i < 8; i += 1) {
    isFunc[8][size - 1 - i] = 1;
  }
  for (let i = 0; i < 7; i += 1) {
    isFunc[size - 1 - i][8] = 1;
  }
  setFunc(size - 8, 8, true); // Dark module

  // Place data bits in zigzag columns
  const codewords = buildCodewords(bytes, spec);
  const bitStream = [];
  for (const cw of codewords) {
    for (let b = 7; b >= 0; b -= 1) {
      bitStream.push((cw >>> b) & 1);
    }
  }

  let bitIdx = 0;
  let upward = true;
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert += 1) {
      const r = upward ? size - 1 - vert : vert;
      for (let dx = 0; dx < 2; dx += 1) {
        const c = right - dx;
        if (!isFunc[r][c]) {
          baseMat[r][c] = bitIdx < bitStream.length ? bitStream[bitIdx] : 0;
          bitIdx += 1;
        }
      }
    }
    upward = !upward;
  }

  // Evaluate all 8 masks and choose the lowest penalty
  let bestMask = 0;
  let bestScore = Infinity;
  let bestMat = null;

  for (let mask = 0; mask < 8; mask += 1) {
    const mat = baseMat.map((row) => new Uint8Array(row));
    for (let r = 0; r < size; r += 1) {
      for (let c = 0; c < size; c += 1) {
        if (!isFunc[r][c] && maskCondition(mask, r, c)) {
          mat[r][c] ^= 1;
        }
      }
    }

    const fmt = computeFormatBits(spec.ecBits, mask);
    // Write format bits around top-left finder
    const coordsA = [
      [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8],
      [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]
    ];
    for (let i = 0; i < 15; i += 1) {
      const bit = (fmt >>> (14 - i)) & 1;
      const [r, c] = coordsA[i];
      mat[r][c] = bit;
    }
    // Write format bits on bottom-left & top-right
    for (let i = 0; i < 7; i += 1) {
      mat[size - 1 - i][8] = (fmt >>> (14 - i)) & 1;
    }
    for (let i = 0; i < 8; i += 1) {
      mat[8][size - 8 + i] = (fmt >>> (7 - i)) & 1;
    }

    const score = scoreMatrix(mat, size);
    if (score < bestScore) {
      bestScore = score;
      bestMask = mask;
      bestMat = mat;
    }
  }

  return {
    version: spec.version,
    mask: bestMask,
    size,
    matrix: bestMat
  };
}

export function renderQrSvg(text, { size = 188, margin = 3, fg = '#1f1e1b', bg = '#ffffff' } = {}) {
  const qr = encodeQrMatrix(text);
  if (!qr) return null;

  const totalModules = qr.size + margin * 2;
  const parts = [];
  for (let r = 0; r < qr.size; r += 1) {
    for (let c = 0; c < qr.size; c += 1) {
      if (qr.matrix[r][c]) {
        parts.push(`M${c + margin},${r + margin}h1v1h-1z`);
      }
    }
  }

  return (
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${totalModules} ${totalModules}" ` +
    `width="${size}" height="${size}" role="img" aria-label="场景二维码" shape-rendering="crispEdges">` +
    `<rect width="${totalModules}" height="${totalModules}" fill="${bg}"/>` +
    `<path d="${parts.join('')}" fill="${fg}"/>` +
    `</svg>`
  );
}
