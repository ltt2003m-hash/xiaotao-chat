// Local backend Image-to-Video (Muse Video I2V) proxy client.
// Security invariant: NEVER reads, stores, or transmits any video API key in the browser.
// All upstream credentials live strictly in the user's local `server/.env`.

import { getSavedWsUrl, normalizeWsUrl } from './wsBackend.js';

export const DEFAULT_LOCAL_VIDEO_HTTP_BASE = 'http://127.0.0.1:8000';

export function isHostedSameOriginServer() {
  if (typeof window === 'undefined' || !window.location?.origin) return false;
  const proto = String(window.location.protocol || '').toLowerCase();
  if (proto !== 'http:' && proto !== 'https:') return false;
  const host = String(window.location.hostname || '').toLowerCase();
  const port = String(window.location.port || '');
  if (!host || host.endsWith('.github.io')) return false;
  // Local Vite dev (5173) and Vite preview (4173) are frontend-only static servers.
  if ((host === '127.0.0.1' || host === 'localhost') && (port === '4173' || port === '5173')) {
    return false;
  }
  return true;
}

/**
 * Derive HTTP(S) backend origin from the saved WS backend URL (e.g. ws://127.0.0.1:8000/ws/chat -> http://127.0.0.1:8000).
 * When served directly by `server/app.py` (LAN IP or Cloudflare Tunnel), automatically uses `window.location.origin`.
 */
export function resolveVideoHttpBase(rawWsOrHttpUrl = '') {
  const input = String(rawWsOrHttpUrl || '').trim() || getSavedWsUrl() || '';
  if (!input) {
    if (isHostedSameOriginServer()) {
      return window.location.origin.replace(/\/+$/, '');
    }
    return DEFAULT_LOCAL_VIDEO_HTTP_BASE;
  }

  if (/^https?:\/\//i.test(input)) {
    try {
      const u = new URL(input);
      return `${u.protocol}//${u.host}`;
    } catch {
      return DEFAULT_LOCAL_VIDEO_HTTP_BASE;
    }
  }

  const normalizedWs = normalizeWsUrl(input);
  if (!normalizedWs) return DEFAULT_LOCAL_VIDEO_HTTP_BASE;
  try {
    const u = new URL(normalizedWs);
    const proto = u.protocol === 'wss:' ? 'https:' : 'http:';
    return `${proto}//${u.host}`;
  } catch {
    return DEFAULT_LOCAL_VIDEO_HTTP_BASE;
  }
}

/**
 * Convert a relative/same-origin portrait image URL into a JPEG data URL suitable for server-side I2V upload.
 */
export async function ensurePortraitDataUrl(imageUrlOrDataUrl) {
  const src = String(imageUrlOrDataUrl || '').trim();
  if (!src) throw new Error('当前角色还没有头像图片，请先上传一张清晰人像');
  if (/^data:image\//i.test(src)) return src;

  const res = await fetch(src);
  if (!res.ok) {
    throw new Error(`无法读取角色头像图片（HTTP ${res.status}）`);
  }
  const blob = await res.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string' && reader.result.startsWith('data:')) {
        resolve(reader.result);
      } else {
        reject(new Error('角色头像编码失败'));
      }
    };
    reader.onerror = () => reject(reader.error || new Error('读取角色头像失败'));
    reader.readAsDataURL(blob);
  });
}

/**
 * Check whether the local `server/` gateway is reachable and has Muse Video I2V configured.
 */
export async function fetchVideoCapabilities(wsUrl = '', { timeoutMs = 2800 } = {}) {
  const baseUrl = resolveVideoHttpBase(wsUrl);
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(`${baseUrl}/api/capabilities`, {
      method: 'GET',
      signal: ctrl.signal
    });
    if (!res.ok) {
      return { reachable: false, baseUrl, videoEnabled: false, videoProvider: 'none', videoModel: '' };
    }
    const data = await res.json();
    return {
      reachable: true,
      baseUrl,
      videoEnabled: Boolean(data?.videoEnabled),
      videoProvider: String(data?.videoProvider || 'none'),
      videoModel: String(data?.videoModel || ''),
      videoSlots: Array.isArray(data?.videoSlots) ? data.videoSlots : ['idle', 'thinking', 'speaking', 'happy']
    };
  } catch {
    return { reachable: false, baseUrl, videoEnabled: false, videoProvider: 'none', videoModel: '' };
  } finally {
    clearTimeout(timer);
  }
}

function sleepAbortable(ms, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('Aborted', 'AbortError'));
      return;
    }
    const timer = setTimeout(() => {
      signal?.removeEventListener?.('abort', onAbort);
      resolve();
    }, ms);
    function onAbort() {
      clearTimeout(timer);
      reject(new DOMException('Aborted', 'AbortError'));
    }
    signal?.addEventListener?.('abort', onAbort, { once: true });
  });
}

/**
 * Submit an async I2V generation task via local `server/`, poll until done, and download the MP4 Blob.
 */
export async function generateAvatarVideoSlot({
  wsUrl = '',
  slot = 'idle',
  imageUrl = '',
  characterName = '',
  prompt = '',
  duration = null,
  aspectRatio = '',
  pollIntervalMs = 4500,
  maxWaitMs = 480000,
  signal = null,
  onStatus = null
} = {}) {
  const baseUrl = resolveVideoHttpBase(wsUrl);
  onStatus?.({ stage: 'preparing', label: '准备图片…', progress: 5 });

  const imageDataUrl = await ensurePortraitDataUrl(imageUrl);
  if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');

  onStatus?.({ stage: 'submitting', label: '提交生成任务…', progress: 12 });
  let submitRes;
  try {
    submitRes = await fetch(`${baseUrl}/api/video/generate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        slot,
        imageDataUrl,
        characterName: characterName || undefined,
        prompt: prompt || undefined,
        duration: Number.isFinite(Number(duration)) && Number(duration) > 0 ? Number(duration) : undefined,
        aspectRatio: aspectRatio || undefined
      }),
      signal
    });
  } catch (err) {
    if (err?.name === 'AbortError') throw err;
    throw new Error(`无法连接本机后端 ${baseUrl}，请先运行 uvicorn server.app:app --port 8000`);
  }

  const submitJson = await submitRes.json().catch(() => ({}));
  if (!submitRes.ok || !submitJson?.ok || !submitJson?.taskId) {
    const msg = submitJson?.error?.message || `提交视频生成失败（HTTP ${submitRes.status}）`;
    throw new Error(msg);
  }

  const taskId = submitJson.taskId;
  let status = submitJson.status || 'queued';
  let downloadPath = submitJson.downloadUrl || '';
  const deadline = Date.now() + maxWaitMs;

  while (status !== 'completed') {
    if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
    if (Date.now() > deadline) {
      throw new Error(`视频生成等待超时（taskId=${taskId}），稍后可在上游后台查看结果`);
    }

    onStatus?.({
      stage: status,
      label: status === 'processing' ? 'AI 渲染中…' : '排队生成中…',
      progress: status === 'processing' ? 55 : 22,
      taskId
    });

    await sleepAbortable(pollIntervalMs, signal);

    const pollRes = await fetch(`${baseUrl}/api/video/tasks/${encodeURIComponent(taskId)}`, {
      method: 'GET',
      signal
    });
    const pollJson = await pollRes.json().catch(() => ({}));
    if (!pollRes.ok || !pollJson?.ok) {
      const msg = pollJson?.error?.message || `查询视频任务失败（HTTP ${pollRes.status}）`;
      throw new Error(msg);
    }

    status = pollJson.status || 'processing';
    if (status === 'failed') {
      throw new Error(pollJson.error || '视频生成失败（上游未扣费，可重试）');
    }
    if (status === 'completed') {
      downloadPath = pollJson.downloadUrl || `/api/video/tasks/${encodeURIComponent(taskId)}/download`;
      break;
    }
    onStatus?.({
      stage: status,
      label: status === 'processing' ? `AI 渲染中 ${pollJson.progress || 50}%…` : '排队生成中…',
      progress: Number(pollJson.progress) || 45,
      taskId
    });
  }

  onStatus?.({ stage: 'downloading', label: '下载并离线保存…', progress: 92, taskId });
  const dlUrl = downloadPath.startsWith('http') ? downloadPath : `${baseUrl}${downloadPath}`;
  const dlRes = await fetch(dlUrl, { method: 'GET', signal });
  if (!dlRes.ok) {
    const errJson = await dlRes.json().catch(() => ({}));
    throw new Error(errJson?.error?.message || `下载视频失败（HTTP ${dlRes.status}）`);
  }
  const blob = await dlRes.blob();
  if (!blob || blob.size === 0) {
    throw new Error('下载到的视频文件为空');
  }

  onStatus?.({ stage: 'done', label: '已绑定', progress: 100, taskId });
  return {
    blob,
    taskId,
    slot,
    provider: submitJson.provider || '',
    model: submitJson.model || ''
  };
}
