// User-initiated multimodal visual capture module (photo upload, single-frame camera snapshot,
// single-frame screen snapshot).
// Privacy guarantees:
// - Strictly triggered on explicit user action; never records continuously in background.
// - Camera and screen tracks are ALWAYS stopped immediately in `finally` right after 1 frame is drawn.
// - Pure native ES Module with zero external dependencies; safe to statically import in Node 22.

export const VISION_SOURCES = Object.freeze({
  PHOTO: 'photo',
  CAMERA: 'camera',
  SCREEN: 'screen'
});

const VALID_VISION_SOURCES = new Set(Object.values(VISION_SOURCES));
const IMAGE_DATA_URL_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/;

const DEFAULT_LABELS = Object.freeze({
  photo: '照片',
  camera: '摄像头抓拍',
  screen: '屏幕截图'
});

/**
 * Validate whether a string is a base64-encoded image data URL.
 */
export function isValidImageDataUrl(value) {
  return typeof value === 'string' && IMAGE_DATA_URL_RE.test(value.trim());
}

/**
 * Estimate decoded byte size from a base64 data URL.
 */
export function estimateDataUrlBytes(dataUrl) {
  if (typeof dataUrl !== 'string') return 0;
  const commaIdx = dataUrl.indexOf(',');
  if (commaIdx === -1) return 0;
  const base64 = dataUrl.slice(commaIdx + 1).replace(/\s+/g, '');
  if (!base64) return 0;
  let padding = 0;
  if (base64.endsWith('==')) padding = 2;
  else if (base64.endsWith('=')) padding = 1;
  return Math.max(0, Math.floor((base64.length * 3) / 4) - padding);
}

function clampQuality(quality, fallback = 0.82) {
  const num = Number(quality);
  if (!Number.isFinite(num)) return fallback;
  return Math.min(0.98, Math.max(0.1, num));
}

function clampMaxEdge(maxEdge, fallback = 1024) {
  const num = Number(maxEdge);
  if (!Number.isFinite(num) || num <= 0) return fallback;
  return Math.max(64, Math.min(4096, Math.round(num)));
}

function computeTargetDimensions(srcWidth, srcHeight, maxEdge) {
  const w = Math.max(1, Math.round(Number(srcWidth) || 0));
  const h = Math.max(1, Math.round(Number(srcHeight) || 0));
  const longest = Math.max(w, h);
  if (longest <= maxEdge) {
    return { width: w, height: h };
  }
  const scale = maxEdge / longest;
  return {
    width: Math.max(1, Math.round(w * scale)),
    height: Math.max(1, Math.round(h * scale))
  };
}

function createCanvasElement(width, height) {
  const doc = globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('当前环境不支持 Canvas 图像处理，请在浏览器中重试。');
  }
  const canvas = doc.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

function encodeSourceToJpegDataUrl(drawable, srcWidth, srcHeight, { maxEdge, quality }) {
  const { width, height } = computeTargetDimensions(srcWidth, srcHeight, maxEdge);
  const canvas = createCanvasElement(width, height);
  const ctx = canvas.getContext('2d', { alpha: false });
  if (!ctx) {
    throw new Error('无法初始化图像画布，请刷新页面后重试。');
  }

  // Paint neutral white background so transparent PNGs do not turn black in JPEG encoding.
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(drawable, 0, 0, width, height);

  const dataUrl = canvas.toDataURL('image/jpeg', quality);
  if (!isValidImageDataUrl(dataUrl)) {
    throw new Error('图像压缩编码失败，请换一张图片重试。');
  }

  return {
    dataUrl,
    width,
    height,
    approxBytes: estimateDataUrlBytes(dataUrl)
  };
}

async function loadBlobDrawable(fileOrBlob) {
  if (typeof globalThis.createImageBitmap === 'function') {
    const bitmap = await globalThis.createImageBitmap(fileOrBlob);
    return {
      drawable: bitmap,
      width: bitmap.width,
      height: bitmap.height,
      cleanup() {
        try {
          bitmap.close?.();
        } catch {
          // Ignore close errors
        }
      }
    };
  }

  const URLApi = globalThis.URL || globalThis.webkitURL;
  const ImageCtor = globalThis.Image;
  if (!URLApi || typeof URLApi.createObjectURL !== 'function' || typeof ImageCtor !== 'function') {
    throw new Error('当前浏览器不支持读取本地图片，请更换现代浏览器重试。');
  }

  const objectUrl = URLApi.createObjectURL(fileOrBlob);
  try {
    const img = await new Promise((resolve, reject) => {
      const el = new ImageCtor();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('无法解析该图片文件，请确认它是有效的图片格式。'));
      el.src = objectUrl;
    });
    return {
      drawable: img,
      width: img.naturalWidth || img.width,
      height: img.naturalHeight || img.height,
      cleanup() {
        try {
          URLApi.revokeObjectURL(objectUrl);
        } catch {
          // Ignore revoke errors
        }
      }
    };
  } catch (err) {
    try {
      URLApi.revokeObjectURL(objectUrl);
    } catch {
      // Ignore revoke errors
    }
    throw err;
  }
}

function stopMediaStream(stream) {
  if (!stream || typeof stream.getTracks !== 'function') return;
  for (const track of stream.getTracks()) {
    try {
      track.stop();
    } catch {
      // Ignore stop errors
    }
  }
}

async function waitForVideoFrame(videoEl, timeoutMs = 6000) {
  if (videoEl.readyState >= 2 && videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
    return;
  }

  await new Promise((resolve, reject) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('等待画面超时，请重试。'));
    }, timeoutMs);

    function onReady() {
      if (settled) return;
      if (videoEl.videoWidth > 0 && videoEl.videoHeight > 0) {
        settled = true;
        cleanup();
        resolve();
      }
    }

    function onError() {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('视频画面加载失败，请重试。'));
    }

    function cleanup() {
      clearTimeout(timer);
      videoEl.removeEventListener('loadedmetadata', onReady);
      videoEl.removeEventListener('loadeddata', onReady);
      videoEl.removeEventListener('canplay', onReady);
      videoEl.removeEventListener('error', onError);
    }

    videoEl.addEventListener('loadedmetadata', onReady);
    videoEl.addEventListener('loadeddata', onReady);
    videoEl.addEventListener('canplay', onReady);
    videoEl.addEventListener('error', onError);
  });

  // Give browser one paint tick after play() so the first frame is non-black.
  if (typeof globalThis.requestAnimationFrame === 'function') {
    await new Promise((resolve) => globalThis.requestAnimationFrame(() => resolve()));
  }
}

async function captureSingleFrameFromStream(stream, { maxEdge, quality, label, source }) {
  const doc = globalThis.document;
  if (!doc || typeof doc.createElement !== 'function') {
    throw new Error('当前环境不支持画面捕获，请在浏览器中操作。');
  }

  const video = doc.createElement('video');
  video.muted = true;
  video.playsInline = true;
  video.autoplay = true;
  video.srcObject = stream;

  try {
    try {
      await video.play();
    } catch {
      // Some browsers resolve metadata before play() or allow drawing once loadeddata fires
    }
    await waitForVideoFrame(video);

    const srcWidth = video.videoWidth;
    const srcHeight = video.videoHeight;
    if (!srcWidth || !srcHeight) {
      throw new Error('未能获取到有效画面尺寸，请稍后重试。');
    }

    const encoded = encodeSourceToJpegDataUrl(video, srcWidth, srcHeight, { maxEdge, quality });
    return {
      ...encoded,
      source,
      label
    };
  } finally {
    try {
      video.pause?.();
    } catch {
      // Ignore pause errors
    }
    try {
      video.srcObject = null;
    } catch {
      // Ignore detach errors
    }
  }
}

function formatCameraError(err) {
  const name = err && typeof err.name === 'string' ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError') {
    return '摄像头权限被拒绝，请在浏览器地址栏允许摄像头权限后再试。';
  }
  if (name === 'NotFoundError' || name === 'DevicesNotFoundError') {
    return '未检测到可用的摄像头设备。';
  }
  if (name === 'NotReadableError' || name === 'TrackStartError') {
    return '摄像头正被其他应用占用，请关闭占用后重试。';
  }
  if (name === 'OverconstrainedError') {
    return '当前摄像头不支持请求的画面参数，请重试。';
  }
  if (name === 'SecurityError') {
    return '当前页面环境不允许调用摄像头（需在 HTTPS 或 localhost 下使用）。';
  }
  return (err && typeof err.message === 'string' && err.message.trim())
    ? err.message.trim()
    : '无法启动摄像头抓拍，请稍后重试。';
}

function formatScreenError(err) {
  const name = err && typeof err.name === 'string' ? err.name : '';
  if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'AbortError') {
    return '已取消屏幕截图或未授予屏幕共享权限。';
  }
  if (name === 'NotSupportedError' || name === 'TypeError') {
    return '当前浏览器或设备不支持屏幕共享截图（移动端浏览器通常不支持）。';
  }
  if (name === 'SecurityError') {
    return '当前页面环境不允许屏幕共享（需在 HTTPS 或 localhost 下使用）。';
  }
  return (err && typeof err.message === 'string' && err.message.trim())
    ? err.message.trim()
    : '无法截取屏幕画面，请稍后重试。';
}

/**
 * Resize and compress a File/Blob into a lightweight JPEG data URL.
 * Returns { dataUrl, width, height, approxBytes, label }.
 */
export async function compressImageBlobToDataUrl(
  fileOrBlob,
  { maxEdge = 1024, quality = 0.82 } = {}
) {
  if (!fileOrBlob || typeof fileOrBlob !== 'object') {
    throw new Error('请选择有效的图片文件。');
  }

  if (typeof fileOrBlob.type === 'string' && fileOrBlob.type && !fileOrBlob.type.startsWith('image/')) {
    throw new Error('仅支持图片格式（如 JPG、PNG、WebP）。');
  }

  const safeMaxEdge = clampMaxEdge(maxEdge, 1024);
  const safeQuality = clampQuality(quality, 0.82);
  const label = (typeof fileOrBlob.name === 'string' && fileOrBlob.name.trim())
    ? fileOrBlob.name.trim()
    : DEFAULT_LABELS.photo;

  const loaded = await loadBlobDrawable(fileOrBlob);
  try {
    const encoded = encodeSourceToJpegDataUrl(loaded.drawable, loaded.width, loaded.height, {
      maxEdge: safeMaxEdge,
      quality: safeQuality
    });
    return {
      ...encoded,
      label
    };
  } finally {
    loaded.cleanup();
  }
}

/**
 * Capture a single frame from the user-facing camera on explicit user click.
 * Immediately stops all camera tracks in `finally` — never keeps camera open.
 */
export async function captureCameraSnapshot({ maxEdge = 1024, quality = 0.82 } = {}) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getUserMedia !== 'function') {
    throw new Error('当前浏览器不支持摄像头拍照（请确认使用 HTTPS 或 localhost 访问）。');
  }

  const safeMaxEdge = clampMaxEdge(maxEdge, 1024);
  const safeQuality = clampQuality(quality, 0.82);

  let stream = null;
  try {
    stream = await mediaDevices.getUserMedia({
      video: { facingMode: 'user' },
      audio: false
    });
    return await captureSingleFrameFromStream(stream, {
      maxEdge: safeMaxEdge,
      quality: safeQuality,
      label: DEFAULT_LABELS.camera,
      source: VISION_SOURCES.CAMERA
    });
  } catch (err) {
    throw new Error(formatCameraError(err));
  } finally {
    stopMediaStream(stream);
  }
}

/**
 * Capture a single frame from screen share on explicit user click.
 * Immediately stops all screen tracks in `finally` — never records continuously.
 */
export async function captureScreenSnapshot({ maxEdge = 1280, quality = 0.80 } = {}) {
  const mediaDevices = globalThis.navigator?.mediaDevices;
  if (!mediaDevices || typeof mediaDevices.getDisplayMedia !== 'function') {
    throw new Error('当前浏览器不支持共享屏幕截图（请在桌面端 HTTPS 或 localhost 浏览器中使用）。');
  }

  const safeMaxEdge = clampMaxEdge(maxEdge, 1280);
  const safeQuality = clampQuality(quality, 0.80);

  let stream = null;
  try {
    stream = await mediaDevices.getDisplayMedia({
      video: true,
      audio: false
    });
    return await captureSingleFrameFromStream(stream, {
      maxEdge: safeMaxEdge,
      quality: safeQuality,
      label: DEFAULT_LABELS.screen,
      source: VISION_SOURCES.SCREEN
    });
  } catch (err) {
    throw new Error(formatScreenError(err));
  } finally {
    stopMediaStream(stream);
  }
}

/**
 * Normalize a single-turn pending image attachment object.
 * `source` must be one of 'photo' | 'camera' | 'screen'.
 */
export function createVisionAttachment({
  dataUrl,
  source = VISION_SOURCES.PHOTO,
  label,
  width = null,
  height = null,
  approxBytes = null
} = {}) {
  const normalizedDataUrl = typeof dataUrl === 'string' ? dataUrl.trim() : '';
  if (!isValidImageDataUrl(normalizedDataUrl)) {
    throw new Error('无效的图片数据格式，需为 data:image/...;base64,...');
  }

  const normalizedSource = VALID_VISION_SOURCES.has(source) ? source : VISION_SOURCES.PHOTO;
  const normalizedLabel = (typeof label === 'string' && label.trim())
    ? label.trim()
    : DEFAULT_LABELS[normalizedSource];

  const computedBytes = Number.isFinite(Number(approxBytes)) && Number(approxBytes) > 0
    ? Math.round(Number(approxBytes))
    : estimateDataUrlBytes(normalizedDataUrl);

  const attachment = {
    dataUrl: normalizedDataUrl,
    source: normalizedSource,
    label: normalizedLabel,
    approxBytes: computedBytes,
    createdAt: Date.now()
  };

  if (Number.isFinite(Number(width)) && Number(width) > 0) {
    attachment.width = Math.round(Number(width));
  }
  if (Number.isFinite(Number(height)) && Number(height) > 0) {
    attachment.height = Math.round(Number(height));
  }

  return attachment;
}
