/**
 * Lazy-loadable 3-tier Human + Anime face landmark detector.
 * Tier 0: Browser native FaceDetector API (when available).
 * Tier 1: Pure-JS multi-cue YCbCr skin / anime peach + bilateral symmetry +
 *         2D integral-image eye-pair / catchlight / lip detector (Node 22 safe).
 * Tier 2: Confidence-gated fallback to DEFAULT_FACE_RIG.
 */

import { DEFAULT_FACE_RIG, normalizeFaceRig } from '../core/characterStore.js';

const MAX_WORK_DIM = 128;
const MIN_WORK_DIM = 16;

function clamp(v, min, max) {
  if (!Number.isFinite(v)) return min;
  if (v < min) return min;
  if (v > max) return max;
  return v;
}

function round4(v) {
  return Math.round(v * 10000) / 10000;
}

function parseStrictFinite(val) {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : NaN;
  }
  if (typeof val === 'string') {
    const trimmed = val.trim();
    if (!trimmed) return NaN;
    const parsed = Number(trimmed);
    return Number.isFinite(parsed) ? parsed : NaN;
  }
  return NaN;
}

function parseStrictInt(val) {
  const n = parseStrictFinite(val);
  if (!Number.isFinite(n) || Math.floor(n) !== n) return NaN;
  return n;
}

function makeFallbackResult(source = 'fallback_prior', confidence = 0) {
  return {
    rig: normalizeFaceRig({ ...DEFAULT_FACE_RIG, calibrated: false }),
    confidence: round4(clamp(confidence, 0, 1)),
    eyeAspect: 0.62,
    eyeOpennessHint: 'unknown',
    source
  };
}

function downsampleRgba(rgba, srcW, srcH) {
  if (srcW <= MAX_WORK_DIM && srcH <= MAX_WORK_DIM) {
    return { data: rgba, width: srcW, height: srcH };
  }
  const scale = MAX_WORK_DIM / Math.max(srcW, srcH);
  const dstW = Math.max(MIN_WORK_DIM, Math.round(srcW * scale));
  const dstH = Math.max(MIN_WORK_DIM, Math.round(srcH * scale));
  const out = new Uint8ClampedArray(dstW * dstH * 4);
  const xRatio = srcW / dstW;
  const yRatio = srcH / dstH;

  for (let y = 0; y < dstH; y += 1) {
    const sy0 = Math.floor(y * yRatio);
    const sy1 = Math.min(srcH - 1, Math.max(sy0, Math.floor((y + 1) * yRatio) - 1));
    for (let x = 0; x < dstW; x += 1) {
      const sx0 = Math.floor(x * xRatio);
      const sx1 = Math.min(srcW - 1, Math.max(sx0, Math.floor((x + 1) * xRatio) - 1));
      let rSum = 0;
      let gSum = 0;
      let bSum = 0;
      let aSum = 0;
      let count = 0;
      for (let sy = sy0; sy <= sy1; sy += 1) {
        const rowOff = sy * srcW * 4;
        for (let sx = sx0; sx <= sx1; sx += 1) {
          const idx = rowOff + sx * 4;
          rSum += rgba[idx];
          gSum += rgba[idx + 1];
          bSum += rgba[idx + 2];
          aSum += rgba[idx + 3];
          count += 1;
        }
      }
      const dIdx = (y * dstW + x) * 4;
      const inv = count > 0 ? 1 / count : 1;
      out[dIdx] = Math.round(rSum * inv);
      out[dIdx + 1] = Math.round(gSum * inv);
      out[dIdx + 2] = Math.round(bSum * inv);
      out[dIdx + 3] = Math.round(aSum * inv);
    }
  }
  return { data: out, width: dstW, height: dstH };
}

function buildSat(arr, w, h) {
  const stride = w + 1;
  const sat = new Float64Array(stride * (h + 1));
  for (let y = 0; y < h; y += 1) {
    let rowSum = 0;
    const rowOff = y * w;
    const curSatRow = (y + 1) * stride;
    const prevSatRow = y * stride;
    for (let x = 0; x < w; x += 1) {
      rowSum += arr[rowOff + x];
      sat[curSatRow + x + 1] = sat[prevSatRow + x + 1] + rowSum;
    }
  }
  return sat;
}

function boxMean(sat, w, h, x0, y0, x1, y1) {
  const cx0 = clamp(Math.floor(x0), 0, w - 1);
  const cy0 = clamp(Math.floor(y0), 0, h - 1);
  const cx1 = clamp(Math.floor(x1), cx0, w - 1);
  const cy1 = clamp(Math.floor(y1), cy0, h - 1);
  const stride = w + 1;
  const sum =
    sat[(cy1 + 1) * stride + (cx1 + 1)] -
    sat[cy0 * stride + (cx1 + 1)] -
    sat[(cy1 + 1) * stride + cx0] +
    sat[cy0 * stride + cx0];
  const area = (cx1 - cx0 + 1) * (cy1 - cy0 + 1);
  return area > 0 ? sum / area : 0;
}

function smooth1D(arr, radius) {
  const n = arr.length;
  const out = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    const a = Math.max(0, i - radius);
    const b = Math.min(n - 1, i + radius);
    let s = 0;
    for (let j = a; j <= b; j += 1) s += arr[j];
    out[i] = s / (b - a + 1);
  }
  return out;
}

function extractSpanFromProjection(proj, minFrac, maxFrac, fallbackStart, fallbackEnd) {
  const n = proj.length;
  const sm = smooth1D(proj, 2);
  let peakIdx = Math.floor(n * 0.5);
  let peakVal = -1;
  for (let i = 0; i < n; i += 1) {
    if (sm[i] > peakVal) {
      peakVal = sm[i];
      peakIdx = i;
    }
  }
  if (peakVal <= 1e-6) {
    return [fallbackStart, fallbackEnd];
  }
  const thresh = peakVal * 0.28;
  let lo = peakIdx;
  while (lo > 0 && sm[lo - 1] >= thresh) lo -= 1;
  let hi = peakIdx;
  while (hi < n - 1 && sm[hi + 1] >= thresh) hi += 1;

  let start = lo / n;
  let end = (hi + 1) / n;
  let span = end - start;
  const mid = 0.5 * (start + end);
  if (span < minFrac) {
    span = minFrac;
    start = clamp(mid - span * 0.5, 0.04, 1 - span - 0.04);
    end = start + span;
  } else if (span > maxFrac) {
    span = maxFrac;
    start = clamp(mid - span * 0.5, 0.04, 1 - span - 0.04);
    end = start + span;
  }
  return [start, end];
}

function sampleMirrorCorrelation(Y, w, h, lxPx, lyPx, rxPx, ryPx, halfW, halfH) {
  const cols = 5;
  const rows = 3;
  const k = cols * rows;
  let sumL = 0;
  let sumR = 0;
  let sumLL = 0;
  let sumRR = 0;
  let sumLR = 0;

  for (let r = 0; r < rows; r += 1) {
    const ty = r - 1; // -1, 0, +1
    let pyL = Math.round(lyPx + ty * halfH);
    if (pyL < 0) pyL = 0;
    else if (pyL >= h) pyL = h - 1;
    let pyR = Math.round(ryPx + ty * halfH);
    if (pyR < 0) pyR = 0;
    else if (pyR >= h) pyR = h - 1;
    const rowOffL = pyL * w;
    const rowOffR = pyR * w;
    for (let c = 0; c < cols; c += 1) {
      const tx = (c - 2) * 0.5; // -1, -0.5, 0, 0.5, 1
      let pxL = Math.round(lxPx + tx * halfW);
      if (pxL < 0) pxL = 0;
      else if (pxL >= w) pxL = w - 1;
      let pxR = Math.round(rxPx - tx * halfW);
      if (pxR < 0) pxR = 0;
      else if (pxR >= w) pxR = w - 1;
      const vL = Y[rowOffL + pxL];
      const vR = Y[rowOffR + pxR];
      sumL += vL;
      sumR += vR;
      sumLL += vL * vL;
      sumRR += vR * vR;
      sumLR += vL * vR;
    }
  }

  const num = k * sumLR - sumL * sumR;
  const denL = k * sumLL - sumL * sumL;
  const denR = k * sumRR - sumR * sumR;
  if (denL <= 1e-6 || denR <= 1e-6) return 0;
  const denom = Math.sqrt(denL * denR);
  if (denom < 1e-6) return 0;
  return clamp(num / denom, -1, 1);
}

function measureEyeGeometry(D, Y, S, w, h, exPx, eyPx, erxPx) {
  const scanHalfH = Math.max(3, Math.round(0.95 * erxPx));
  const colHalfW = Math.max(2, Math.round(0.60 * erxPx));
  const yStart = clamp(eyPx - scanHalfH, 0, h - 1);
  const yEnd = clamp(eyPx + scanHalfH, 0, h - 1);
  const xStart = clamp(exPx - colHalfW, 0, w - 1);
  const xEnd = clamp(exPx + colHalfW, 0, w - 1);

  let strokeSum = 0;
  let strokeCols = 0;
  let catchlightSum = 0;
  let catchlightCount = 0;
  let peakDarkY = 255;
  let aboveYSum = 0;
  let aboveCount = 0;
  let belowYSum = 0;
  let belowCount = 0;

  const surrOffset = Math.max(2, Math.round(0.55 * erxPx));

  for (let x = xStart; x <= xEnd; x += 1) {
    let colPeakD = 0;
    let colPeakRow = eyPx;
    for (let y = yStart; y <= yEnd; y += 1) {
      const idx = y * w + x;
      const dv = D[idx];
      if (dv > colPeakD) {
        colPeakD = dv;
        colPeakRow = y;
      }
      catchlightSum += S[idx];
      catchlightCount += 1;
    }

    if (colPeakD >= 0.04) {
      const thr = colPeakD * 0.35;
      let up = colPeakRow;
      while (up > yStart && D[(up - 1) * w + x] >= thr) up -= 1;
      let dn = colPeakRow;
      while (dn < yEnd && D[(dn + 1) * w + x] >= thr) dn += 1;
      strokeSum += (dn - up + 1);
      strokeCols += 1;

      const pyVal = Y[colPeakRow * w + x];
      if (pyVal < peakDarkY) peakDarkY = pyVal;

      const yAbove = clamp(colPeakRow - surrOffset, 0, h - 1);
      const yBelow = clamp(colPeakRow + surrOffset, 0, h - 1);
      aboveYSum += Y[yAbove * w + x];
      aboveCount += 1;
      belowYSum += Y[yBelow * w + x];
      belowCount += 1;
    }
  }

  const avgStrokePx = strokeCols > 0 ? strokeSum / strokeCols : 0;
  const meanCatchlight = catchlightCount > 0 ? catchlightSum / catchlightCount : 0;
  const meanAboveY = aboveCount > 0 ? aboveYSum / aboveCount : 0;
  const meanBelowY = belowCount > 0 ? belowYSum / belowCount : 0;
  const brightSurround =
    aboveCount > 0 &&
    belowCount > 0 &&
    meanAboveY > peakDarkY + 24 &&
    meanBelowY > peakDarkY + 24;

  return {
    strokeRatio: avgStrokePx / Math.max(1, 2 * erxPx),
    meanCatchlight,
    brightSurround
  };
}

/**
 * Pure-JS face landmark detection directly from RGBA pixel buffer.
 * 100% Node 22 safe and never throws.
 */
export function detectFaceRigFromImageData(rgba, width, height) {
  try {
    const rawW = parseStrictInt(width);
    const rawH = parseStrictInt(height);
    if (
      !rgba ||
      typeof rgba.length !== 'number' ||
      !Number.isFinite(rawW) ||
      !Number.isFinite(rawH) ||
      rawW < MIN_WORK_DIM ||
      rawH < MIN_WORK_DIM ||
      rgba.length < rawW * rawH * 4
    ) {
      return makeFallbackResult('fallback_prior', 0);
    }

    const sampled = downsampleRgba(rgba, rawW, rawH);
    const data = sampled.data;
    const w = sampled.width;
    const h = sampled.height;
    const N = w * h;

    const Y = new Float32Array(N);
    const C = new Float32Array(N);
    const rawRed = new Float32Array(N);
    const skinMask = new Float32Array(N);
    const alphaMask = new Uint8Array(N);

    let opaqueCount = 0;
    let lumaSum = 0;
    let lumaSqSum = 0;
    let skinCount = 0;

    for (let i = 0; i < N; i += 1) {
      const p = i * 4;
      const R = data[p];
      const G = data[p + 1];
      const B = data[p + 2];
      const A = data[p + 3];
      const lum = 0.299 * R + 0.587 * G + 0.114 * B;
      Y[i] = lum;

      const maxC = R >= G ? (R >= B ? R : B) : (G >= B ? G : B);
      const minC = R <= G ? (R <= B ? R : B) : (G <= B ? G : B);
      C[i] = (maxC - minC) / 255;
      rawRed[i] = Math.max(0, R - 0.5 * (G + B)) / 255;

      if (A >= 16) {
        alphaMask[i] = 1;
        opaqueCount += 1;
        lumaSum += lum;
        lumaSqSum += lum * lum;
      }

      if (A >= 128) {
        const Cb = 128 - 0.168736 * R - 0.331264 * G + 0.5 * B;
        const Cr = 128 + 0.5 * R - 0.418688 * G - 0.081312 * B;
        const isHumanSkin = lum > 45 && Cb >= 77 && Cb <= 127 && Cr >= 133 && Cr <= 173;
        const isAnimeSkin =
          R > 165 &&
          G > 125 &&
          B > 105 &&
          R >= G &&
          G >= B * 0.88 &&
          (R - B) >= 8 &&
          (R - B) <= 95;
        if (isHumanSkin || isAnimeSkin) {
          skinMask[i] = 1;
          skinCount += 1;
        }
      }
    }

    if (opaqueCount < 0.08 * N) {
      return makeFallbackResult('fallback_prior', 0);
    }
    const lumaMean = lumaSum / opaqueCount;
    const lumaVar = Math.max(0, lumaSqSum / opaqueCount - lumaMean * lumaMean);
    const lumaStd = Math.sqrt(lumaVar);
    if (lumaStd < 3.0) {
      return makeFallbackResult('fallback_prior', 0);
    }

    // Step 1: Face candidate bounding box via skin mask or border-contrast saliency fallback
    const skinCoverage = skinCount / opaqueCount;
    let usedSkinMask = skinCoverage >= 0.04 && skinCoverage <= 0.86;
    const regionMask = new Float32Array(N);
    let fx0 = 0.20;
    let fx1 = 0.80;
    let fy0 = 0.12;
    let fy1 = 0.78;

    if (usedSkinMask) {
      const colProj = new Float64Array(w);
      const rowProj = new Float64Array(h);
      const xMin = Math.floor(0.06 * w);
      const xMax = Math.ceil(0.94 * w);
      const yMin = Math.floor(0.04 * h);
      const yMax = Math.ceil(0.88 * h);

      for (let y = yMin; y < yMax; y += 1) {
        const yn = y / h;
        const gy = (yn - 0.40) / 0.34;
        const rowOff = y * w;
        for (let x = xMin; x < xMax; x += 1) {
          const idx = rowOff + x;
          if (skinMask[idx] > 0) {
            regionMask[idx] = 1;
            const xn = x / w;
            const gx = (xn - 0.50) / 0.34;
            const wPrior = Math.exp(-0.5 * (gx * gx + gy * gy));
            colProj[x] += wPrior;
            rowProj[y] += wPrior;
          }
        }
      }
      [fx0, fx1] = extractSpanFromProjection(colProj, 0.24, 0.80, 0.20, 0.80);
      [fy0, fy1] = extractSpanFromProjection(rowProj, 0.24, 0.82, 0.12, 0.78);
    } else {
      // Border-contrast saliency fallback for mascots / animals / skin-toned backdrops
      const bx = Math.max(1, Math.round(0.04 * w));
      const by = Math.max(1, Math.round(0.04 * h));
      let bR = 0;
      let bG = 0;
      let bB = 0;
      let bCount = 0;
      for (let y = 0; y < h; y += 1) {
        const isBorderY = y < by || y >= h - by;
        for (let x = 0; x < w; x += 1) {
          if (!isBorderY && x >= bx && x < w - bx) continue;
          const idx = y * w + x;
          if (!alphaMask[idx]) continue;
          const p = idx * 4;
          bR += data[p];
          bG += data[p + 1];
          bB += data[p + 2];
          bCount += 1;
        }
      }
      if (bCount > 0) {
        bR /= bCount;
        bG /= bCount;
        bB /= bCount;
      }

      const colProj = new Float64Array(w);
      const rowProj = new Float64Array(h);
      const xMin = Math.floor(0.10 * w);
      const xMax = Math.ceil(0.90 * w);
      const yMin = Math.floor(0.05 * h);
      const yMax = Math.ceil(0.85 * h);
      let fgCount = 0;
      let winCount = 0;

      for (let y = yMin; y < yMax; y += 1) {
        const yn = y / h;
        const gy = (yn - 0.42) / 0.34;
        const rowOff = y * w;
        for (let x = xMin; x < xMax; x += 1) {
          const idx = rowOff + x;
          if (!alphaMask[idx]) continue;
          winCount += 1;
          const p = idx * 4;
          const diff =
            Math.abs(data[p] - bR) +
            Math.abs(data[p + 1] - bG) +
            Math.abs(data[p + 2] - bB);
          if (diff > 32) {
            regionMask[idx] = 1;
            fgCount += 1;
            const xn = x / w;
            const gx = (xn - 0.50) / 0.34;
            const wPrior = Math.exp(-0.5 * (gx * gx + gy * gy));
            colProj[x] += wPrior;
            rowProj[y] += wPrior;
          }
        }
      }

      const fgCov = winCount > 0 ? fgCount / winCount : 0;
      if (fgCov >= 0.06 && fgCov <= 0.78) {
        [fx0, fx1] = extractSpanFromProjection(colProj, 0.24, 0.80, 0.20, 0.80);
        [fy0, fy1] = extractSpanFromProjection(rowProj, 0.24, 0.82, 0.12, 0.78);
      }
    }

    const fw = Math.max(0.24, fx1 - fx0);
    const fh = Math.max(0.24, fy1 - fy0);
    const fxMid = 0.5 * (fx0 + fx1);

    // Step 2: 2D Integral Images & Feature Maps
    const satY = buildSat(Y, w, h);
    const satC = buildSat(C, w, h);
    const satRawRed = buildSat(rawRed, w, h);

    const rL = Math.max(4, Math.round(0.08 * Math.min(w, h)));
    const D = new Float32Array(N);
    const Ey = new Float32Array(N);
    const S = new Float32Array(N);
    const LipR = new Float32Array(N);
    const localMeanArr = new Float32Array(N);

    for (let y = 0; y < h; y += 1) {
      const rowOff = y * w;
      for (let x = 0; x < w; x += 1) {
        const idx = rowOff + x;
        const lm = boxMean(satY, w, h, x - rL, y - rL, x + rL, y + rL);
        localMeanArr[idx] = lm;
        D[idx] = Math.max(0, lm - Y[idx]) / 255;

        const lRed = boxMean(satRawRed, w, h, x - rL, y - rL, x + rL, y + rL);
        LipR[idx] = Math.max(0, rawRed[idx] - lRed);
      }
    }

    // Sobel-Y vertical edge energy
    for (let y = 1; y < h - 1; y += 1) {
      const rowAbove = (y - 1) * w;
      const rowCur = y * w;
      const rowBelow = (y + 1) * w;
      for (let x = 1; x < w - 1; x += 1) {
        const gy =
          -Y[rowAbove + x - 1] - 2 * Y[rowAbove + x] - Y[rowAbove + x + 1] +
          Y[rowBelow + x - 1] + 2 * Y[rowBelow + x] + Y[rowBelow + x + 1];
        Ey[rowCur + x] = Math.min(1, Math.abs(gy) / (4 * 255));
      }
    }

    // Specular catchlight + local chroma contrast
    for (let y = 0; y < h; y += 1) {
      const rowOff = y * w;
      for (let x = 0; x < w; x += 1) {
        const idx = rowOff + x;
        const localChroma = boxMean(satC, w, h, x - rL, y - rL, x + rL, y + rL);
        let isCatchlight = false;
        if (Y[idx] > localMeanArr[idx] + 20 && Y[idx] > 195) {
          const y0 = Math.max(0, y - 2);
          const y1 = Math.min(h - 1, y + 2);
          const x0 = Math.max(0, x - 2);
          const x1 = Math.min(w - 1, x + 2);
          outer: for (let ny = y0; ny <= y1; ny += 1) {
            const nRow = ny * w;
            for (let nx = x0; nx <= x1; nx += 1) {
              if (D[nRow + nx] > 0.08) {
                isCatchlight = true;
                break outer;
              }
            }
          }
        }
        S[idx] = clamp((isCatchlight ? 0.65 : 0) + 0.35 * Math.abs(C[idx] - localChroma), 0, 1);
      }
    }

    const satD = buildSat(D, w, h);
    const satEy = buildSat(Ey, w, h);
    const satS = buildSat(S, w, h);
    const satLipR = buildSat(LipR, w, h);
    const satMask = buildSat(regionMask, w, h);

    // Step 3: Bilateral symmetry axis x_sym in [0.30, 0.70]
    const cxMin = clamp(Math.round(Math.max(0.30, fx0 + 0.25 * fw) * w), 2, w - 3);
    const cxMax = clamp(Math.round(Math.min(0.70, fx1 - 0.25 * fw) * w), cxMin, w - 3);
    const symY0 = clamp(Math.round((fy0 + 0.15 * fh) * h), 1, h - 2);
    const symY1 = clamp(Math.round((fy0 + 0.65 * fh) * h), symY0 + 1, h - 2);
    const maxDx = Math.max(4, Math.floor(0.36 * fw * w));
    const dxStep = maxDx > 24 ? 2 : 1;
    const yStepSym = (symY1 - symY0) > 48 ? 2 : 1;

    // Upper-face region centroid anchors symmetry search near the eye band (robust to head tilt)
    let upperMaskXSum = 0;
    let upperMaskCount = 0;
    const fx0PxSym = clamp(Math.round(fx0 * w), 0, w - 1);
    const fx1PxSym = clamp(Math.round(fx1 * w), fx0PxSym, w - 1);
    for (let y = symY0; y <= symY1; y += yStepSym) {
      const rowOff = y * w;
      for (let x = fx0PxSym; x <= fx1PxSym; x += 1) {
        if (regionMask[rowOff + x] > 0) {
          upperMaskXSum += x;
          upperMaskCount += 1;
        }
      }
    }
    const upperMidNorm = upperMaskCount > 8 ? clamp(upperMaskXSum / (upperMaskCount * w), 0.30, 0.70) : fxMid;

    let bestCx = Math.round(clamp(upperMidNorm, 0.30, 0.70) * w);
    let bestAsym = Infinity;

    for (let cx = cxMin; cx <= cxMax; cx += 1) {
      let diffSum = 0;
      let pairs = 0;
      for (let y = symY0; y <= symY1; y += yStepSym) {
        const rowOff = y * w;
        for (let dx = 1; dx <= maxDx; dx += dxStep) {
          const lx = cx - dx;
          const rx = cx + dx;
          if (lx < 0 || rx >= w) break;
          const mL = regionMask[rowOff + lx];
          const mR = regionMask[rowOff + rx];
          diffSum +=
            Math.abs(Y[rowOff + lx] - Y[rowOff + rx]) / 255 +
            0.45 * Math.abs(Ey[rowOff + lx] - Ey[rowOff + rx]) +
            0.40 * Math.abs(mL - mR);
          pairs += 1;
        }
      }
      if (pairs === 0) continue;
      const meanAsym = diffSum / pairs;
      const deltaMid = (cx / w - upperMidNorm) / Math.max(0.12, fw);
      const weightedAsym = meanAsym * (1 + 0.45 * deltaMid * deltaMid);
      if (weightedAsym < bestAsym) {
        bestAsym = weightedAsym;
        bestCx = cx;
      }
    }

    const xSym = clamp(bestCx / w, 0.30, 0.70);

    // Step 4: Dual-cue bilateral eye-pair search + nose-bridge suppression
    const eyeYMinPx = clamp(Math.round(Math.max(0.18, fy0 + 0.15 * fh) * h), 3, h - 4);
    const eyeYMaxPx = clamp(Math.round(Math.min(0.66, fy0 + 0.65 * fh) * h), eyeYMinPx, h - 4);
    const yStep = h <= 96 ? 1 : 2;

    const halfIodMin = Math.max(0.055, 0.13 * fw);
    const halfIodMax = Math.min(0.23, 0.42 * fw);
    const halfIodStep = Math.max(1 / w, 0.012);

    let bestScore = -1;
    let bestLx = clamp(xSym - 0.08, 0.10, 0.85);
    let bestRx = clamp(xSym + 0.08, 0.15, 0.90);
    let bestLyNorm = clamp(fy0 + 0.36 * fh, 0.18, 0.66);
    let bestRyNorm = bestLyNorm;
    let bestBiEnergy = 0;
    let bestBridgeContrast = 0;
    let bestSymCorr = 0;

    function boxFeatureEnergy(x0, y0, x1, y1) {
      const mD = boxMean(satD, w, h, x0, y0, x1, y1);
      const mEy = boxMean(satEy, w, h, x0, y0, x1, y1);
      const mS = boxMean(satS, w, h, x0, y0, x1, y1);
      return 0.52 * mD + 0.33 * mEy + 0.15 * mS;
    }

    for (let yPx = eyeYMinPx; yPx <= eyeYMaxPx; yPx += yStep) {
      const yNorm = yPx / h;
      const vDelta = (yNorm - (fy0 + 0.38 * fh)) / Math.max(0.14, 0.34 * fh);
      const vPrior = Math.exp(-0.5 * vDelta * vDelta);

      for (let halfIod = halfIodMin; halfIod <= halfIodMax + 1e-6; halfIod += halfIodStep) {
        const lx = xSym - halfIod;
        const rx = xSym + halfIod;
        if (lx < 0.10 || rx > 0.90) continue;

        const iod = 2 * halfIod;
        const iodPxHoriz = iod * w;
        const rxPx = Math.max(2, Math.round(0.26 * iodPxHoriz));
        const ryPx = Math.max(2, Math.round(0.18 * iodPxHoriz));
        const lxPx = Math.round(lx * w);
        const rxCenterPx = Math.round(rx * w);
        const bxCenterPx = Math.round(xSym * w);
        const bridgeHalfW = Math.max(1, Math.round(0.22 * halfIod * w));
        const tiltPx = clamp(Math.round(halfIod * w * 0.22), 2, 5);
        const aboveYOff = Math.round(2.1 * ryPx);

        const eBridge = boxFeatureEnergy(bxCenterPx - bridgeHalfW, yPx - ryPx, bxCenterPx + bridgeHalfW, yPx + ryPx);
        const yBridge = boxMean(satY, w, h, bxCenterPx - bridgeHalfW, yPx - ryPx, bxCenterPx + bridgeHalfW, yPx + ryPx);

        for (let tIdx = 0; tIdx < 3; tIdx += 1) {
          const dyTilt = tIdx === 0 ? 0 : (tIdx === 1 ? -tiltPx : tiltPx);
          const lyPx = clamp(yPx - dyTilt, 2, h - 3);
          const ryCenterPx = clamp(yPx + dyTilt, 2, h - 3);

          const eL = boxFeatureEnergy(lxPx - rxPx, lyPx - ryPx, lxPx + rxPx, lyPx + ryPx);
          const eR = boxFeatureEnergy(rxCenterPx - rxPx, ryCenterPx - ryPx, rxCenterPx + rxPx, ryCenterPx + ryPx);
          const eMin = Math.min(eL, eR);
          const eMax = Math.max(1e-5, Math.max(eL, eR));
          const biEnergy = eMin * (0.55 + 0.45 * (eMin / eMax));

          if (biEnergy < 0.012) continue;

          const bridgeContrast = Math.max(0, 0.5 * (eL + eR) - 1.15 * eBridge);

          const yL = boxMean(satY, w, h, lxPx - rxPx, lyPx - ryPx, lxPx + rxPx, lyPx + ryPx);
          const yR = boxMean(satY, w, h, rxCenterPx - rxPx, ryCenterPx - ryPx, rxCenterPx + rxPx, ryCenterPx + ryPx);
          const yEyesMean = 0.5 * (yL + yR);

          const isDarkBarDistractor = eBridge >= 0.85 * eMin && yBridge <= yEyesMean + 10;
          const barPenalty = isDarkBarDistractor ? 0.15 : 1.0;

          const bridgeLumaBonus = clamp((yBridge - yEyesMean) / 80, -0.25, 0.45);
          const symCorr = sampleMirrorCorrelation(Y, w, h, lxPx, lyPx, rxCenterPx, ryCenterPx, rxPx, ryPx);
          const symFactor = 0.35 + 0.65 * clamp((symCorr + 0.15) / 1.15, 0, 1);

          const yAboveL = boxMean(satY, w, h, lxPx - rxPx, lyPx - aboveYOff - ryPx, lxPx + rxPx, lyPx - aboveYOff + ryPx);
          const yAboveR = boxMean(satY, w, h, rxCenterPx - rxPx, ryCenterPx - aboveYOff - ryPx, rxCenterPx + rxPx, ryCenterPx - aboveYOff + ryPx);
          const yBelowL = boxMean(satY, w, h, lxPx - rxPx, lyPx + aboveYOff - ryPx, lxPx + rxPx, lyPx + aboveYOff + ryPx);
          const yBelowR = boxMean(satY, w, h, rxCenterPx - rxPx, ryCenterPx + aboveYOff - ryPx, rxCenterPx + rxPx, ryCenterPx + aboveYOff + ryPx);
          const meanYAbove = 0.5 * (yAboveL + yAboveR);
          const meanSurroundY = 0.25 * (yAboveL + yAboveR + yBelowL + yBelowR);
          let surroundContrast = clamp((meanSurroundY - yEyesMean) / 120, -0.2, 0.5);

          let hairAbovePenalty = 1.0;
          if (usedSkinMask) {
            const skinBelowL = boxMean(satMask, w, h, lxPx - rxPx, lyPx + aboveYOff - ryPx, lxPx + rxPx, lyPx + aboveYOff + ryPx);
            const skinBelowR = boxMean(satMask, w, h, rxCenterPx - rxPx, ryCenterPx + aboveYOff - ryPx, rxCenterPx + rxPx, ryCenterPx + aboveYOff + ryPx);
            const skinAboveL = boxMean(satMask, w, h, lxPx - rxPx, lyPx - aboveYOff - ryPx, lxPx + rxPx, lyPx - aboveYOff + ryPx);
            const skinAboveR = boxMean(satMask, w, h, rxCenterPx - rxPx, ryCenterPx - aboveYOff - ryPx, rxCenterPx + rxPx, ryCenterPx - aboveYOff + ryPx);
            const skinAbove = 0.5 * (skinAboveL + skinAboveR);
            const skinBelow = 0.5 * (skinBelowL + skinBelowR);
            surroundContrast += 0.22 * (0.5 * (skinBelow + skinAbove));
            // Penalize temple/hairline corners where dark non-skin hair sits directly above
            if (meanYAbove < yEyesMean + 5 && skinAbove < 0.30) {
              hairAbovePenalty = 0.35;
            } else if (skinBelow < 0.22 && skinAbove < 0.22) {
              hairAbovePenalty = 0.45;
            }
          } else if (meanYAbove < yEyesMean - 15) {
            hairAbovePenalty = 0.65;
          }

          const tiltTieBreak = dyTilt === 0 ? 1.0 : 0.985;
          const score =
            (biEnergy * 1.35 + bridgeContrast * 1.25) *
            symFactor *
            (1 + 0.35 * surroundContrast + 0.25 * bridgeLumaBonus) *
            (0.75 + 0.25 * vPrior) *
            barPenalty *
            hairAbovePenalty *
            tiltTieBreak;

          if (score > bestScore) {
            bestScore = score;
            bestLx = lx;
            bestRx = rx;
            bestLyNorm = lyPx / h;
            bestRyNorm = ryCenterPx / h;
            bestBiEnergy = biEnergy;
            bestBridgeContrast = bridgeContrast;
            bestSymCorr = symCorr;
          }
        }
      }
    }

    // Local sub-pixel & tilt refinement
    const coarseIodPx = Math.max(0.08 * w, Math.hypot((bestRx - bestLx) * w, (bestRyNorm - bestLyNorm) * h));
    const refRxPx = Math.max(2, Math.round(0.24 * coarseIodPx));
    const refRyPx = Math.max(2, Math.round(0.17 * coarseIodPx));

    function refineEyeCenter(cxNorm, cyNorm) {
      const baseX = Math.round(cxNorm * w);
      const baseY = Math.round(cyNorm * h);
      let topE = -1;
      let winX = baseX;
      let winY = baseY;
      for (let dy = -3; dy <= 3; dy += 1) {
        const py = clamp(baseY + dy, 2, h - 3);
        for (let dx = -3; dx <= 3; dx += 1) {
          const px = clamp(baseX + dx, 2, w - 3);
          const e = boxFeatureEnergy(px - refRxPx, py - refRyPx, px + refRxPx, py + refRyPx);
          // Slight center tie-breaker keeps level eyes horizontal when energy ties
          const weighted = e * (1 - 0.015 * (dx * dx + dy * dy));
          if (weighted > topE) {
            topE = weighted;
            winX = px;
            winY = py;
          }
        }
      }
      return {
        x: clamp(winX / w, 0.1, 0.9),
        y: clamp(winY / h, 0.1, 0.9)
      };
    }

    let leftEye = refineEyeCenter(bestLx, bestLyNorm);
    let rightEye = refineEyeCenter(bestRx, bestRyNorm);

    // Clamp vertical tilt delta to <= 0.08
    if (Math.abs(leftEye.y - rightEye.y) > 0.08) {
      const midY = 0.5 * (leftEye.y + rightEye.y);
      const sign = leftEye.y > rightEye.y ? 1 : -1;
      leftEye.y = clamp(midY + sign * 0.04, 0.1, 0.9);
      rightEye.y = clamp(midY - sign * 0.04, 0.1, 0.9);
    }

    if (leftEye.x > rightEye.x) {
      const tmp = leftEye;
      leftEye = rightEye;
      rightEye = tmp;
    }

    let iod = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
    if (iod < 0.08) {
      const midX = clamp(0.5 * (leftEye.x + rightEye.x), 0.16, 0.84);
      leftEye.x = clamp(midX - 0.04, 0.1, 0.86);
      rightEye.x = clamp(midX + 0.04, 0.14, 0.9);
      iod = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
    }

    const eyeMidX = 0.5 * (leftEye.x + rightEye.x);
    const eyeMidY = 0.5 * (leftEye.y + rightEye.y);
    const iodPx = Math.hypot((rightEye.x - leftEye.x) * w, (rightEye.y - leftEye.y) * h);
    const eyeMidXPx = eyeMidX * w;
    const eyeMidYPx = eyeMidY * h;

    // Step 5: Mouth localization (aspect-ratio-aware in pixel coordinates)
    const mxMinPx = clamp(Math.round(eyeMidXPx - 0.15 * iodPx), 2, w - 3);
    const mxMaxPx = clamp(Math.round(eyeMidXPx + 0.15 * iodPx), mxMinPx, w - 3);
    const myMinPx = clamp(Math.round(eyeMidYPx + 0.50 * iodPx), 2, h - 3);
    const myMaxPx = clamp(Math.round(Math.min(0.86 * h, eyeMidYPx + 1.38 * iodPx)), myMinPx, h - 3);
    const mrxPx = Math.max(2, Math.round(0.24 * iodPx));
    const mryPx = Math.max(1, Math.round(0.11 * iodPx));
    const priorMouthYPx = clamp(eyeMidYPx + 0.86 * iodPx, 0.1 * h, 0.9 * h);
    const priorMouthY = clamp(priorMouthYPx / h, 0.1, 0.9);
    const mouthSigmaPx = Math.max(4, 0.28 * iodPx);

    let bestMouthScore = -1;
    let bestMouthX = eyeMidX;
    let bestMouthY = priorMouthY;

    for (let myPx = myMinPx; myPx <= myMaxPx; myPx += 1) {
      const dyPx = (myPx - priorMouthYPx) / mouthSigmaPx;
      const yPrior = Math.exp(-0.5 * dyPx * dyPx);
      for (let mxPx = mxMinPx; mxPx <= mxMaxPx; mxPx += 1) {
        const mLip = boxMean(satLipR, w, h, mxPx - mrxPx, myPx - mryPx, mxPx + mrxPx, myPx + mryPx);
        const mEy = boxMean(satEy, w, h, mxPx - mrxPx, myPx - mryPx, mxPx + mrxPx, myPx + mryPx);
        const mD = boxMean(satD, w, h, mxPx - mrxPx, myPx - mryPx, mxPx + mrxPx, myPx + mryPx);
        const mScore = (0.48 * mLip + 0.37 * mEy + 0.15 * mD) * yPrior;
        if (mScore > bestMouthScore) {
          bestMouthScore = mScore;
          bestMouthX = mxPx / w;
          bestMouthY = myPx / h;
        }
      }
    }

    const mouth = bestMouthScore < 0.025
      ? { x: clamp(eyeMidX, 0.1, 0.9), y: priorMouthY }
      : { x: clamp(bestMouthX, 0.1, 0.9), y: clamp(bestMouthY, 0.1, 0.9) };

    // Step 6: Confidence scoring with uniform static-noise spatial selectivity hygiene
    const eyeSignal = clamp((bestBiEnergy + bestBridgeContrast - 0.04) / 0.26, 0, 1);
    const symSignal = clamp((bestSymCorr + 0.10) / 0.85, 0, 1);
    const mouthSignal = clamp(Math.max(0, bestMouthScore) / 0.14, 0, 1);
    const mouthDropPx = (mouth.y - eyeMidY) * h;
    const geomOk = (iod >= 0.08 && iod <= 0.44 && mouthDropPx > 0.35 * iodPx) ? 1 : 0.35;

    const faceX0Px = Math.round(fx0 * w);
    const faceY0Px = Math.round(fy0 * h);
    const faceX1Px = Math.round(fx1 * w);
    const faceY1Px = Math.round(fy1 * h);
    const faceMeanEy = boxMean(satEy, w, h, faceX0Px, faceY0Px, faceX1Px, faceY1Px);
    const faceMeanD = boxMean(satD, w, h, faceX0Px, faceY0Px, faceX1Px, faceY1Px);
    const eyeMeanEy = 0.5 * (
      boxMean(satEy, w, h, Math.round(leftEye.x * w) - refRxPx, Math.round(leftEye.y * h) - refRyPx, Math.round(leftEye.x * w) + refRxPx, Math.round(leftEye.y * h) + refRyPx) +
      boxMean(satEy, w, h, Math.round(rightEye.x * w) - refRxPx, Math.round(rightEye.y * h) - refRyPx, Math.round(rightEye.x * w) + refRxPx, Math.round(rightEye.y * h) + refRyPx)
    );
    const eySelectivity = eyeMeanEy / Math.max(0.008, faceMeanEy);
    const isUniformNoise = faceMeanEy > 0.095 && faceMeanD > 0.075 && eySelectivity < 1.35;
    const noiseFactor = isUniformNoise
      ? clamp((eySelectivity - 0.85) / 0.50, 0.25, 1.0) * clamp(1 - (faceMeanEy - 0.095) * 3.0, 0.35, 1.0)
      : 1.0;

    const confidence = round4(
      clamp(
        (0.46 * eyeSignal + 0.24 * symSignal + 0.18 * mouthSignal + 0.12 * (usedSkinMask ? 1 : 0.55)) *
          geomOk *
          noiseFactor,
        0,
        0.95
      )
    );

    if (confidence < 0.18) {
      return makeFallbackResult('fallback_prior', confidence);
    }

    // Step 7: eyeAspect & eyeOpennessHint
    const erxPx = Math.max(3, Math.round(0.26 * iodPx));
    const geomL = measureEyeGeometry(D, Y, S, w, h, Math.round(leftEye.x * w), Math.round(leftEye.y * h), erxPx);
    const geomR = measureEyeGeometry(D, Y, S, w, h, Math.round(rightEye.x * w), Math.round(rightEye.y * h), erxPx);
    const meanStrokeRatio = 0.5 * (geomL.strokeRatio + geomR.strokeRatio);
    const meanCatchlight = 0.5 * (geomL.meanCatchlight + geomR.meanCatchlight);
    const brightSurround = geomL.brightSurround && geomR.brightSurround;

    const eyeAspect = round4(clamp(meanStrokeRatio * 1.38, 0.45, 0.88));
    let eyeOpennessHint = 'open';
    if (confidence < 0.30) {
      eyeOpennessHint = 'unknown';
    } else if (meanStrokeRatio < 0.24 && meanCatchlight < 0.14 && brightSurround) {
      eyeOpennessHint = 'closed';
    }

    const rig = normalizeFaceRig({
      calibrated: confidence >= 0.55,
      leftEye,
      rightEye,
      mouth,
      neck: {
        x: clamp(eyeMidX, 0.1, 0.9),
        y: clamp((mouth.y * h + Math.max(0.08 * Math.min(w, h), iodPx * 0.85)) / h, 0.1, 0.9)
      },
      faceScale: clamp(iod / 0.14, 0.45, 2.2)
    });

    return {
      rig,
      confidence,
      eyeAspect,
      eyeOpennessHint,
      source: 'canvas_heuristic'
    };
  } catch {
    return makeFallbackResult('fallback_prior', 0);
  }
}

function loadImageElementFromUrl(url) {
  return new Promise((resolve) => {
    if (typeof Image === 'undefined') {
      resolve(null);
      return;
    }
    const trimmed = url.trim();
    if (!trimmed) {
      resolve(null);
      return;
    }
    const img = new Image();
    if (/^https?:\/\//i.test(trimmed)) {
      img.crossOrigin = 'anonymous';
    }
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(val);
    };
    const timer = setTimeout(() => finish(null), 4000);
    img.onload = () => finish(img);
    img.onerror = () => finish(null);
    img.src = trimmed;
  });
}

async function resolveImageSource(imgOrSource) {
  if (!imgOrSource) return null;
  if (typeof imgOrSource === 'string') {
    return loadImageElementFromUrl(imgOrSource);
  }
  if (typeof imgOrSource === 'object') {
    if ('complete' in imgOrSource && !imgOrSource.complete && typeof imgOrSource.addEventListener === 'function') {
      await new Promise((resolve) => {
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          clearTimeout(timer);
          resolve();
        };
        const timer = setTimeout(finish, 4000);
        imgOrSource.addEventListener('load', finish, { once: true });
        imgOrSource.addEventListener('error', finish, { once: true });
      });
    }
    return imgOrSource;
  }
  return null;
}

function extractImageDataFromCanvas(sourceEl, srcW, srcH) {
  const scale = Math.min(1, MAX_WORK_DIM / Math.max(srcW, srcH));
  const tw = Math.max(MIN_WORK_DIM, Math.round(srcW * scale));
  const th = Math.max(MIN_WORK_DIM, Math.round(srcH * scale));
  let canvas = null;
  if (typeof OffscreenCanvas !== 'undefined') {
    canvas = new OffscreenCanvas(tw, th);
  } else if (typeof document !== 'undefined' && typeof document.createElement === 'function') {
    canvas = document.createElement('canvas');
    canvas.width = tw;
    canvas.height = th;
  }
  if (!canvas || typeof canvas.getContext !== 'function') return null;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;
  ctx.drawImage(sourceEl, 0, 0, tw, th);
  const imgData = ctx.getImageData(0, 0, tw, th);
  return { data: imgData.data, width: tw, height: th };
}

function extractLandmarkCenter(landmark) {
  if (!landmark || typeof landmark !== 'object') return null;
  const locs = Array.isArray(landmark.locations)
    ? landmark.locations
    : (landmark.location ? [landmark.location] : []);
  let sx = 0;
  let sy = 0;
  let count = 0;
  for (const pt of locs) {
    const x = parseStrictFinite(pt?.x);
    const y = parseStrictFinite(pt?.y);
    if (Number.isFinite(x) && Number.isFinite(y)) {
      sx += x;
      sy += y;
      count += 1;
    }
  }
  return count > 0 ? { x: sx / count, y: sy / count } : null;
}

/**
 * Browser-safe async face rig detector with Tier 0 native FaceDetector fast path
 * and Tier 1 offscreen 128x128 canvas fallback. Never throws.
 */
export async function detectFaceRigFromImage(imgOrSource) {
  try {
    const sourceEl = await resolveImageSource(imgOrSource);
    if (!sourceEl) {
      return makeFallbackResult('fallback_prior', 0);
    }

    const srcW = parseStrictFinite(sourceEl.naturalWidth || sourceEl.width);
    const srcH = parseStrictFinite(sourceEl.naturalHeight || sourceEl.height);
    if (!Number.isFinite(srcW) || !Number.isFinite(srcH) || srcW < MIN_WORK_DIM || srcH < MIN_WORK_DIM) {
      return makeFallbackResult('fallback_prior', 0);
    }

    // Tier 0: Native browser FaceDetector API fast path
    if (typeof globalThis.FaceDetector === 'function') {
      try {
        const detector = new globalThis.FaceDetector({ fastMode: true, maxDetectedFaces: 1 });
        const faces = await detector.detect(sourceEl);
        if (Array.isArray(faces) && faces.length > 0) {
          const landmarks = Array.isArray(faces[0]?.landmarks) ? faces[0].landmarks : [];
          const eyes = [];
          let mouthPt = null;
          for (const lm of landmarks) {
            const type = typeof lm?.type === 'string' ? lm.type.toLowerCase() : '';
            const pt = extractLandmarkCenter(lm);
            if (!pt) continue;
            if (type === 'eye') {
              eyes.push({ x: pt.x / srcW, y: pt.y / srcH });
            } else if (type === 'mouth' && !mouthPt) {
              mouthPt = { x: pt.x / srcW, y: pt.y / srcH };
            }
          }

          if (eyes.length >= 2) {
            eyes.sort((a, b) => a.x - b.x);
            const leftEye = eyes[0];
            const rightEye = eyes[eyes.length - 1];
            const iod = Math.hypot(rightEye.x - leftEye.x, rightEye.y - leftEye.y);
            const eyeMidX = 0.5 * (leftEye.x + rightEye.x);
            const eyeMidY = 0.5 * (leftEye.y + rightEye.y);
            const mouth = mouthPt || { x: eyeMidX, y: clamp(eyeMidY + 0.86 * iod, 0.1, 0.9) };

            const inBounds = (p) =>
              Number.isFinite(p.x) &&
              Number.isFinite(p.y) &&
              p.x >= 0.05 &&
              p.x <= 0.95 &&
              p.y >= 0.05 &&
              p.y <= 0.95;

            if (
              inBounds(leftEye) &&
              inBounds(rightEye) &&
              inBounds(mouth) &&
              iod >= 0.06 &&
              iod <= 0.48 &&
              mouth.y > eyeMidY + 0.35 * iod
            ) {
              let eyeAspect = 0.56;
              let eyeOpennessHint = 'open';
              try {
                const probe = extractImageDataFromCanvas(sourceEl, srcW, srcH);
                if (probe) {
                  const res = detectFaceRigFromImageData(probe.data, probe.width, probe.height);
                  if (res.source === 'canvas_heuristic') {
                    eyeAspect = res.eyeAspect;
                    eyeOpennessHint = res.eyeOpennessHint;
                  }
                }
              } catch {
                // Ignore tainted canvas when native FaceDetector already succeeded
              }
              return {
                rig: normalizeFaceRig({
                  calibrated: true,
                  leftEye,
                  rightEye,
                  mouth
                }),
                confidence: 0.92,
                eyeAspect,
                eyeOpennessHint,
                source: 'native_face_detector'
              };
            }
          }
        }
      } catch {
        // Fall through cleanly to Tier 1 canvas heuristic
      }
    }

    // Tier 1: Offscreen 128x128 canvas pixel extraction (absorbs CORS SecurityError)
    let extracted = null;
    try {
      extracted = extractImageDataFromCanvas(sourceEl, srcW, srcH);
    } catch {
      return makeFallbackResult('fallback_prior', 0);
    }
    if (!extracted) {
      return makeFallbackResult('fallback_prior', 0);
    }

    return detectFaceRigFromImageData(extracted.data, extracted.width, extracted.height);
  } catch {
    return makeFallbackResult('fallback_prior', 0);
  }
}
