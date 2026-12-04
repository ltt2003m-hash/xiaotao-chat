// Model adapter shared utilities:
// - Session-first API key storage (localStorage opt-in only)
// - Bounded prompt/context builder (no full history upload, no draft upload, confirmed memories only,
//   optional Hermes USER.md / MEMORY.md / episodic summary / recalled snippets / plugin hints + A-Anchor calibration)
// - Inline multi-mood & micro-expression [mood:idle|towel|soft(,expr:...)] parser for complete text and streaming chunks

import { SYSTEM_PROMPT, STAGE_ACTION_HINT } from '../config/persona.js';
import { SCENE_ID } from '../config/scenes.js';

export const KEY_STORAGE_NAMES = Object.freeze({
  apiKey: 'xiaotao_deepseek_api_key_v1',
  model: 'xiaotao_deepseek_model_v1',
  remember: 'xiaotao_remember_key_v1',
  baseUrl: 'xiaotao_llm_base_url_v1',
  visionModel: 'xiaotao_vision_model_v1',
  visionBaseUrl: 'xiaotao_vision_base_url_v1',
  visionApiKey: 'xiaotao_vision_api_key_v1',
  textSupportsVision: 'xiaotao_text_supports_vision_v1'
});

export const DEFAULT_MODEL = 'deepseek-flash';
export const DEFAULT_BASE_URL = 'https://api.deepseek.com/chat/completions';
export const VALID_MOODS = Object.freeze(['idle', 'towel', 'soft']);

export const PROVIDER_PRESETS = Object.freeze([
  Object.freeze({
    id: 'deepseek',
    label: 'DeepSeek 官方',
    baseUrl: 'https://api.deepseek.com/chat/completions',
    defaultModel: 'deepseek-flash',
    suggestedModels: Object.freeze(['deepseek-flash', 'deepseek-chat', 'deepseek-v4-pro']),
    suggestedVisionModel: '',
    textSupportsVision: false,
    requiresKey: true,
    hint: '高性价比中文对话；官方接口仅纯文本，看图请在下方配独立视觉模型'
  }),
  Object.freeze({
    id: 'openrouter',
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
    defaultModel: 'deepseek/deepseek-chat-v3-0324',
    suggestedModels: Object.freeze([
      'deepseek/deepseek-chat-v3-0324',
      'google/gemini-2.5-flash',
      'openai/gpt-4o-mini',
      'qwen/qwen2.5-vl-72b-instruct'
    ]),
    suggestedVisionModel: 'google/gemini-2.5-flash',
    textSupportsVision: false,
    requiresKey: true,
    hint: '单 Key 聚合多家文本与视觉模型，支持浏览器 CORS 直连'
  }),
  Object.freeze({
    id: 'siliconflow',
    label: '硅基流动 SiliconFlow',
    baseUrl: 'https://api.siliconflow.cn/v1/chat/completions',
    defaultModel: 'deepseek-ai/DeepSeek-V3',
    suggestedModels: Object.freeze([
      'deepseek-ai/DeepSeek-V3',
      'Qwen/Qwen2.5-72B-Instruct',
      'Qwen/Qwen2.5-VL-72B-Instruct'
    ]),
    suggestedVisionModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
    textSupportsVision: false,
    requiresKey: true,
    hint: '国内低延迟聚合平台，同 Key 可配 Qwen2.5-VL 看图'
  }),
  Object.freeze({
    id: 'dashscope',
    label: '通义千问 DashScope',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions',
    defaultModel: 'qwen-plus',
    suggestedModels: Object.freeze(['qwen-plus', 'qwen-turbo', 'qwen-vl-max', 'qwen-vl-plus']),
    suggestedVisionModel: 'qwen-vl-plus',
    textSupportsVision: false,
    requiresKey: true,
    hint: '阿里云百炼兼容模式，同 Key 可直接填 qwen-vl-plus 看图'
  }),
  Object.freeze({
    id: 'ollama',
    label: '本地 Ollama',
    baseUrl: 'http://127.0.0.1:11434/v1/chat/completions',
    defaultModel: 'qwen2.5:7b',
    suggestedModels: Object.freeze(['qwen2.5:7b', 'qwen2.5vl:7b', 'llama3.2-vision']),
    suggestedVisionModel: 'qwen2.5vl:7b',
    textSupportsVision: false,
    requiresKey: false,
    hint: '本机免 Key 运行（浏览器直连需启动时设置 OLLAMA_ORIGINS=*）'
  })
]);

const KNOWN_MULTIMODAL_MODEL_RE =
  /(gpt-4o|gpt-4\.1|gpt-4\.5|gpt-4-vision|gpt-5|o1(?!-mini)|o3|o4-mini|claude-3|claude-4|claude-sonnet-4|claude-opus-4|gemini-|qwen[\d.]*-?vl|qwen[\d.]*-?omni|qvq|glm-4v|glm-4\.1v|glm-4\.5v|internvl|minicpm-v|llava|pixtral|step-1v|step-1o|doubao.*vision|kimi-latest|moonshot-v1.*vision|llama-?3\.2.*vision|llama-?4|gemma-?3|molmo|cogvlm|yi-vision|deepseek-vl)/i;

const LOCAL_HOST_PREFIX_RE = /^(localhost|127\.0\.0\.1|\[::1\]|::1|0\.0\.0\.0|host\.docker\.internal)(:|\/|$)/i;

function stripIpv6Brackets(hostname) {
  return String(hostname || '')
    .trim()
    .replace(/^\[/, '')
    .replace(/\]$/, '')
    .toLowerCase();
}

export function isLocalEndpoint(rawUrl) {
  if (typeof rawUrl !== 'string') return false;
  const trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return false;
  let candidate = trimmed;
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(candidate)) {
    if (/^[a-z][a-z0-9+.-]*:/i.test(candidate) && !LOCAL_HOST_PREFIX_RE.test(candidate)) {
      return false;
    }
    candidate = `http://${candidate}`;
  }
  try {
    const parsed = new URL(candidate);
    const host = stripIpv6Brackets(parsed.hostname);
    return (
      host === '127.0.0.1' ||
      host === 'localhost' ||
      host === '::1' ||
      host === '0.0.0.0' ||
      host === 'host.docker.internal' ||
      host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

export function normalizeChatCompletionsUrl(rawUrl, { fallback = '' } = {}) {
  if (typeof rawUrl !== 'string') return fallback;
  let trimmed = rawUrl.trim();
  if (!trimmed || /\s/.test(trimmed)) return fallback;

  if (/^https?:\/\//i.test(trimmed)) {
    // Valid HTTP(S) scheme
  } else if (/^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)) {
    // Reject non-HTTP(S) schemes such as ws://, wss://, file://, ftp://
    return fallback;
  } else if (/^(javascript|data|vbscript|mailto):/i.test(trimmed)) {
    return fallback;
  } else {
    trimmed = LOCAL_HOST_PREFIX_RE.test(trimmed) ? `http://${trimmed}` : `https://${trimmed}`;
  }

  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      return fallback;
    }
    if (!parsed.hostname) {
      return fallback;
    }
    const cleanPath = (parsed.pathname || '').replace(/\/+$/, '');
    if (/\/chat\/completions$/i.test(cleanPath)) {
      parsed.pathname = cleanPath;
    } else if (!cleanPath) {
      const host = stripIpv6Brackets(parsed.hostname);
      parsed.pathname = host === 'api.deepseek.com' ? '/chat/completions' : '/v1/chat/completions';
    } else {
      parsed.pathname = `${cleanPath}/chat/completions`;
    }
    return parsed.toString();
  } catch {
    return fallback;
  }
}

export function isDeepSeekOfficialEndpoint(rawUrl) {
  const normalized = normalizeChatCompletionsUrl(rawUrl, { fallback: '' });
  if (!normalized) return false;
  try {
    return stripIpv6Brackets(new URL(normalized).hostname) === 'api.deepseek.com';
  } catch {
    return false;
  }
}

export function isKnownMultimodalModel(modelId) {
  if (typeof modelId !== 'string') return false;
  const clean = modelId.trim();
  if (!clean) return false;
  return KNOWN_MULTIMODAL_MODEL_RE.test(clean);
}

const LEADING_MOOD_TAG_RE =
  /^\s*\[mood:\s*(idle|towel|soft)(?:\s*,\s*expr\s*:\s*([a-z0-9_-]{1,24}))?\s*\][ \t\r\n]*/i;
const INLINE_MOOD_TAG_EXACT_RE =
  /^\[mood:\s*(idle|towel|soft)(?:\s*,\s*expr\s*:\s*([a-z0-9_-]{1,24}))?\s*\]$/i;
const MAX_MOOD_TAG_BUFFER = 48;

const ANCHOR_CATCHPHRASE_RE = /(大胆|不准忤逆|狂悖)/;
const ANCHOR_MAX_AVG_LENGTH = 180;
const ANCHOR_WINDOW_SIZE = 4;
const MAX_HERMES_MD_CHARS = 2400;
const MAX_EPISODIC_SUMMARY_CHARS = 1600;
const MAX_RECALLED_SNIPPETS = 6;
const MAX_PLUGIN_HINTS = 6;

// Process-local fallback for environments without Web Storage (e.g., Node tests or restricted iframes)
const memoryFallback = {
  session: Object.create(null),
  local: Object.create(null)
};

function getSafeStorage(kind) {
  try {
    const storage = kind === 'local' ? globalThis.localStorage : globalThis.sessionStorage;
    if (!storage || typeof storage.getItem !== 'function' || typeof storage.setItem !== 'function') {
      return null;
    }
    return storage;
  } catch {
    return null;
  }
}

function readFromStorage(kind, key) {
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      const value = storage.getItem(key);
      return typeof value === 'string' ? value : null;
    } catch {
      // Fall through to memory fallback
    }
  }
  const bucket = memoryFallback[kind];
  return Object.prototype.hasOwnProperty.call(bucket, key) ? bucket[key] : null;
}

function writeToStorage(kind, key, value) {
  memoryFallback[kind][key] = String(value);
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.setItem(key, String(value));
    } catch {
      // Ignore storage quota or private mode errors
    }
  }
}

function removeFromStorage(kind, key) {
  delete memoryFallback[kind][key];
  const storage = getSafeStorage(kind);
  if (storage) {
    try {
      storage.removeItem(key);
    } catch {
      // Ignore storage errors
    }
  }
}

export function getRememberKeyFlag() {
  const raw = readFromStorage('local', KEY_STORAGE_NAMES.remember);
  return raw === '1' || raw === 'true';
}

export function getApiKey() {
  const sessionKey = (readFromStorage('session', KEY_STORAGE_NAMES.apiKey) || '').trim();
  if (sessionKey) return sessionKey;
  const localKey = (readFromStorage('local', KEY_STORAGE_NAMES.apiKey) || '').trim();
  return localKey;
}

export function setApiKey(key, { rememberOnDevice = false } = {}) {
  const normalized = typeof key === 'string' ? key.trim() : '';
  if (!normalized) {
    clearApiKey();
    return '';
  }

  // Always keep in sessionStorage for current tab lifecycle
  writeToStorage('session', KEY_STORAGE_NAMES.apiKey, normalized);

  if (rememberOnDevice === true) {
    writeToStorage('local', KEY_STORAGE_NAMES.apiKey, normalized);
    writeToStorage('local', KEY_STORAGE_NAMES.remember, '1');
  } else {
    // Preserve any persisted visionApiKey in sessionStorage before clearing localStorage
    const sessionVisionKey = (readFromStorage('session', KEY_STORAGE_NAMES.visionApiKey) || '').trim();
    const localVisionKey = (readFromStorage('local', KEY_STORAGE_NAMES.visionApiKey) || '').trim();
    if (!sessionVisionKey && localVisionKey) {
      writeToStorage('session', KEY_STORAGE_NAMES.visionApiKey, localVisionKey);
    }
    // Explicitly remove any previous persisted key on device
    removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
    removeFromStorage('local', KEY_STORAGE_NAMES.visionApiKey);
    removeFromStorage('local', KEY_STORAGE_NAMES.remember);
  }

  return normalized;
}

export function clearApiKey() {
  removeFromStorage('session', KEY_STORAGE_NAMES.apiKey);
  removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
  removeFromStorage('local', KEY_STORAGE_NAMES.remember);
}

export function getModel() {
  const sessionModel = (readFromStorage('session', KEY_STORAGE_NAMES.model) || '').trim();
  if (sessionModel) return sessionModel;
  const localModel = (readFromStorage('local', KEY_STORAGE_NAMES.model) || '').trim();
  return localModel || DEFAULT_MODEL;
}

export function setModel(model) {
  const normalized = typeof model === 'string' && model.trim() ? model.trim() : DEFAULT_MODEL;
  writeToStorage('session', KEY_STORAGE_NAMES.model, normalized);
  writeToStorage('local', KEY_STORAGE_NAMES.model, normalized);
  return normalized;
}

export function getVisionApiKey() {
  const sessionKey = (readFromStorage('session', KEY_STORAGE_NAMES.visionApiKey) || '').trim();
  if (sessionKey) return sessionKey;
  const localKey = (readFromStorage('local', KEY_STORAGE_NAMES.visionApiKey) || '').trim();
  return localKey;
}

export function setVisionApiKey(key, { rememberOnDevice = getRememberKeyFlag() } = {}) {
  const normalized = typeof key === 'string' ? key.trim() : '';
  if (!normalized) {
    clearVisionApiKey();
    return '';
  }

  writeToStorage('session', KEY_STORAGE_NAMES.visionApiKey, normalized);

  if (rememberOnDevice === true) {
    writeToStorage('local', KEY_STORAGE_NAMES.visionApiKey, normalized);
    writeToStorage('local', KEY_STORAGE_NAMES.remember, '1');
  } else {
    removeFromStorage('local', KEY_STORAGE_NAMES.visionApiKey);
  }

  return normalized;
}

export function clearVisionApiKey() {
  removeFromStorage('session', KEY_STORAGE_NAMES.visionApiKey);
  removeFromStorage('local', KEY_STORAGE_NAMES.visionApiKey);
}

export function getBaseUrl() {
  const rawBase =
    (readFromStorage('session', KEY_STORAGE_NAMES.baseUrl) ||
      readFromStorage('local', KEY_STORAGE_NAMES.baseUrl) ||
      '').trim();
  return normalizeChatCompletionsUrl(rawBase, { fallback: DEFAULT_BASE_URL });
}

export function setBaseUrl(url) {
  const raw = typeof url === 'string' ? url.trim() : '';
  const normalized = normalizeChatCompletionsUrl(raw, { fallback: DEFAULT_BASE_URL });
  if (!raw || normalized === DEFAULT_BASE_URL) {
    removeFromStorage('session', KEY_STORAGE_NAMES.baseUrl);
    removeFromStorage('local', KEY_STORAGE_NAMES.baseUrl);
    return DEFAULT_BASE_URL;
  }
  writeToStorage('session', KEY_STORAGE_NAMES.baseUrl, normalized);
  writeToStorage('local', KEY_STORAGE_NAMES.baseUrl, normalized);
  return normalized;
}

export function getProviderConfig() {
  const rawBase =
    (readFromStorage('session', KEY_STORAGE_NAMES.baseUrl) ||
      readFromStorage('local', KEY_STORAGE_NAMES.baseUrl) ||
      '').trim();
  const rawVisionBase =
    (readFromStorage('session', KEY_STORAGE_NAMES.visionBaseUrl) ||
      readFromStorage('local', KEY_STORAGE_NAMES.visionBaseUrl) ||
      '').trim();
  const rawVisionModel =
    (readFromStorage('session', KEY_STORAGE_NAMES.visionModel) ||
      readFromStorage('local', KEY_STORAGE_NAMES.visionModel) ||
      '').trim();
  const rawTextSupportsVision =
    (readFromStorage('session', KEY_STORAGE_NAMES.textSupportsVision) ||
      readFromStorage('local', KEY_STORAGE_NAMES.textSupportsVision) ||
      '').trim();

  return {
    baseUrl: normalizeChatCompletionsUrl(rawBase, { fallback: DEFAULT_BASE_URL }),
    apiKey: getApiKey(),
    model: getModel(),
    rememberKey: getRememberKeyFlag(),
    visionBaseUrl: normalizeChatCompletionsUrl(rawVisionBase, { fallback: '' }),
    visionModel: rawVisionModel,
    visionApiKey: getVisionApiKey(),
    textSupportsVision: rawTextSupportsVision === '1' || rawTextSupportsVision === 'true'
  };
}

export function setProviderConfig(patch = {}) {
  if (!patch || typeof patch !== 'object') {
    return getProviderConfig();
  }

  // Snapshot existing keys BEFORE any storage mutation (setApiKey with rememberOnDevice=false
  // wipes localStorage.visionApiKey, which would lose visionApiKey in a freshly reopened tab).
  const prevApiKey = getApiKey();
  const prevVisionKey = getVisionApiKey();

  const hasRememberPatch =
    Object.prototype.hasOwnProperty.call(patch, 'rememberOnDevice') ||
    Object.prototype.hasOwnProperty.call(patch, 'rememberKey');
  const remember =
    patch.rememberOnDevice !== undefined
      ? Boolean(patch.rememberOnDevice)
      : patch.rememberKey !== undefined
        ? Boolean(patch.rememberKey)
        : getRememberKeyFlag();

  if (Object.prototype.hasOwnProperty.call(patch, 'baseUrl')) {
    setBaseUrl(patch.baseUrl);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'model')) {
    setModel(patch.model);
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'visionBaseUrl')) {
    const rawVisionBase = typeof patch.visionBaseUrl === 'string' ? patch.visionBaseUrl.trim() : '';
    const normalizedVisionBase = normalizeChatCompletionsUrl(rawVisionBase, { fallback: '' });
    if (normalizedVisionBase) {
      writeToStorage('session', KEY_STORAGE_NAMES.visionBaseUrl, normalizedVisionBase);
      writeToStorage('local', KEY_STORAGE_NAMES.visionBaseUrl, normalizedVisionBase);
    } else {
      removeFromStorage('session', KEY_STORAGE_NAMES.visionBaseUrl);
      removeFromStorage('local', KEY_STORAGE_NAMES.visionBaseUrl);
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'visionModel')) {
    const cleanVisionModel = typeof patch.visionModel === 'string' ? patch.visionModel.trim() : '';
    if (cleanVisionModel) {
      writeToStorage('session', KEY_STORAGE_NAMES.visionModel, cleanVisionModel);
      writeToStorage('local', KEY_STORAGE_NAMES.visionModel, cleanVisionModel);
    } else {
      removeFromStorage('session', KEY_STORAGE_NAMES.visionModel);
      removeFromStorage('local', KEY_STORAGE_NAMES.visionModel);
    }
  }

  if (Object.prototype.hasOwnProperty.call(patch, 'textSupportsVision')) {
    if (patch.textSupportsVision) {
      writeToStorage('session', KEY_STORAGE_NAMES.textSupportsVision, '1');
      writeToStorage('local', KEY_STORAGE_NAMES.textSupportsVision, '1');
    } else {
      removeFromStorage('session', KEY_STORAGE_NAMES.textSupportsVision);
      removeFromStorage('local', KEY_STORAGE_NAMES.textSupportsVision);
    }
  }

  const hasApiKeyPatch = Object.prototype.hasOwnProperty.call(patch, 'apiKey');
  const hasVisionApiKeyPatch = Object.prototype.hasOwnProperty.call(patch, 'visionApiKey');

  if (hasApiKeyPatch) {
    setApiKey(patch.apiKey, { rememberOnDevice: remember });
  } else if (hasRememberPatch) {
    if (prevApiKey) {
      setApiKey(prevApiKey, { rememberOnDevice: remember });
    } else if (!remember) {
      removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
      removeFromStorage('local', KEY_STORAGE_NAMES.remember);
    }
  }

  if (hasVisionApiKeyPatch) {
    setVisionApiKey(patch.visionApiKey, { rememberOnDevice: remember });
  } else if (hasRememberPatch || (hasApiKeyPatch && !remember && prevVisionKey)) {
    if (prevVisionKey) {
      setVisionApiKey(prevVisionKey, { rememberOnDevice: remember });
    } else if (!remember) {
      removeFromStorage('local', KEY_STORAGE_NAMES.visionApiKey);
    }
  }

  if (hasRememberPatch && !remember) {
    removeFromStorage('local', KEY_STORAGE_NAMES.apiKey);
    removeFromStorage('local', KEY_STORAGE_NAMES.visionApiKey);
    removeFromStorage('local', KEY_STORAGE_NAMES.remember);
  }

  return getProviderConfig();
}

function hasSameOrigin(urlA, urlB) {
  if (!urlA || !urlB) return false;
  try {
    return new URL(urlA).origin === new URL(urlB).origin;
  } catch {
    return false;
  }
}

export function resolveModelRoute({
  hasImage = false,
  config = getProviderConfig(),
  wsReady = false
} = {}) {
  const cfg = config && typeof config === 'object' ? config : getProviderConfig();
  const textApiUrl = normalizeChatCompletionsUrl(cfg.baseUrl, { fallback: DEFAULT_BASE_URL });
  const textModel = typeof cfg.model === 'string' && cfg.model.trim() ? cfg.model.trim() : DEFAULT_MODEL;
  const textApiKey = typeof cfg.apiKey === 'string' ? cfg.apiKey.trim() : '';
  const textIsLocal = isLocalEndpoint(textApiUrl);

  const visionModel = typeof cfg.visionModel === 'string' ? cfg.visionModel.trim() : '';
  const normalizedVisionBase = normalizeChatCompletionsUrl(cfg.visionBaseUrl, { fallback: '' });
  const visionApiUrl = normalizedVisionBase || textApiUrl;
  const canInheritTextKey = !normalizedVisionBase || hasSameOrigin(visionApiUrl, textApiUrl);
  const explicitVisionKey = typeof cfg.visionApiKey === 'string' ? cfg.visionApiKey.trim() : '';
  const visionApiKey = explicitVisionKey || (canInheritTextKey ? textApiKey : '');
  const visionIsLocal = isLocalEndpoint(visionApiUrl);

  const deepSeekOfficial = isDeepSeekOfficialEndpoint(textApiUrl);
  const textCanSee = deepSeekOfficial
    ? /deepseek-vl/i.test(textModel)
    : Boolean(cfg.textSupportsVision) || isKnownMultimodalModel(textModel);

  // Branch 1: Local WS backend active
  if (wsReady) {
    return {
      ok: true,
      channel: 'ws',
      apiUrl: '',
      apiKey: '',
      model: textModel,
      requiresKey: false,
      isLocal: true
    };
  }

  // Branch 2: Text-only turn
  if (!hasImage) {
    if (!textIsLocal && !textApiKey) {
      return {
        ok: false,
        code: 'api_key_missing',
        channel: 'text',
        canStripImage: false,
        requiresKey: true,
        apiUrl: textApiUrl,
        model: textModel,
        message: '请先在「连接与模型设置」填写 API Key，或切换本地 Ollama / 本地 5060 Ti 语音后端。'
      };
    }
    return {
      ok: true,
      channel: 'text',
      apiUrl: textApiUrl,
      apiKey: textApiKey,
      model: textModel,
      requiresKey: !textIsLocal,
      isLocal: textIsLocal
    };
  }

  // Branch 3: Dedicated Vision channel configured
  if (visionModel) {
    if (!visionIsLocal && !visionApiKey) {
      return {
        ok: false,
        code: 'api_key_missing',
        channel: 'vision',
        canStripImage: Boolean(textIsLocal || textApiKey),
        requiresKey: true,
        apiUrl: visionApiUrl,
        model: visionModel,
        message: canInheritTextKey
          ? '已配置视觉模型，但尚未填写视觉通道或主通道 API Key。请前往「连接与模型设置」补充 Key，或移除图片仅发文字。'
          : '已配置独立域名视觉接口，但尚未填写视觉通道 API Key。请前往「连接与模型设置」补充视觉 Key，或移除图片仅发文字。'
      };
    }
    return {
      ok: true,
      channel: 'vision',
      apiUrl: visionApiUrl,
      apiKey: visionApiKey,
      model: visionModel,
      requiresKey: !visionIsLocal,
      isLocal: visionIsLocal
    };
  }

  // Branch 4: Primary text model itself is multimodal (known VLM or user opt-in on non-DeepSeek endpoint)
  if (textCanSee) {
    if (!textIsLocal && !textApiKey) {
      return {
        ok: false,
        code: 'api_key_missing',
        channel: 'text_multimodal',
        canStripImage: false,
        requiresKey: true,
        apiUrl: textApiUrl,
        model: textModel,
        message: '当前多模态模型尚未填写 API Key，请前往「连接与模型设置」填写后再试。'
      };
    }
    return {
      ok: true,
      channel: 'text_multimodal',
      apiUrl: textApiUrl,
      apiKey: textApiKey,
      model: textModel,
      requiresKey: !textIsLocal,
      isLocal: textIsLocal
    };
  }

  // Branch 5: Graceful degradation — vision model unconfigured
  return {
    ok: false,
    code: 'vision_model_unconfigured',
    channel: 'vision',
    canStripImage: true,
    requiresKey: false,
    apiUrl: textApiUrl,
    model: textModel,
    message: '当前对话模型不支持看图或屏幕画面。请前往「连接与模型设置」配置视觉模型（如 Qwen2.5-VL / Gemini Flash / GPT-4o-mini），或移除图片仅发文字。'
  };
}

export function getVisionReadiness(config = getProviderConfig(), { wsReady = false } = {}) {
  const route = resolveModelRoute({ hasImage: true, config, wsReady });
  if (route.ok) {
    return {
      ready: true,
      channel: route.channel,
      model: route.model,
      badgeText: route.channel === 'ws' ? '视觉通道已就绪 · 本地后端' : '视觉通道已就绪',
      reason: 'ok'
    };
  }
  if (route.code === 'api_key_missing') {
    return {
      ready: false,
      channel: route.channel,
      model: route.model,
      badgeText: '视觉模型待填 Key',
      reason: route.code
    };
  }
  return {
    ready: false,
    channel: 'none',
    model: '',
    badgeText: '未配置视觉模型 · 仅纯文本',
    reason: route.code || 'vision_model_unconfigured'
  };
}

function isActiveConfirmedMemory(item) {
  if (!item || typeof item !== 'object') return false;
  if (item.deleted === true || Boolean(item.deletedAt)) return false;
  if (item.confirmed === false) return false;
  if (typeof item.status === 'string') {
    const status = item.status.trim().toLowerCase();
    if (status === 'deleted' || status === 'draft' || status === 'pending' || status === 'candidate' || status === 'rejected') {
      return false;
    }
  }
  const text = extractMemoryText(item);
  return text.length > 0;
}

function extractMemoryText(item) {
  if (!item || typeof item !== 'object') return '';
  const raw = item.content ?? item.text ?? item.value ?? item.summary ?? '';
  return typeof raw === 'string' ? raw.trim() : '';
}

function formatMemoryLine(item, index) {
  const text = extractMemoryText(item);
  const label = typeof item.category === 'string' && item.category.trim()
    ? `[${item.category.trim()}] `
    : (typeof item.tag === 'string' && item.tag.trim() ? `[${item.tag.trim()}] ` : '');
  return `${index + 1}. ${label}${text}`;
}

function normalizeSceneState(sceneState) {
  const sceneId = (sceneState && typeof sceneState.sceneId === 'string' && sceneState.sceneId.trim())
    ? sceneState.sceneId.trim()
    : SCENE_ID;
  const pose = (sceneState && typeof sceneState.pose === 'string' && sceneState.pose.trim())
    ? sceneState.pose.trim()
    : 'idle';
  const nightAmbience = Boolean(sceneState && sceneState.nightAmbience);
  return { sceneId, pose, nightAmbience };
}

const IMAGE_DATA_URL_RE = /^data:image\/[a-zA-Z0-9.+-]+;base64,[A-Za-z0-9+/=\s]+$/;

function isValidImageDataUrl(value) {
  return typeof value === 'string' && IMAGE_DATA_URL_RE.test(value.trim());
}

function isValidMultimodalPart(part) {
  if (!part || typeof part !== 'object') return false;
  if (part.type === 'text') {
    return typeof part.text === 'string' && part.text.trim().length > 0;
  }
  if (part.type === 'image_url') {
    const url = typeof part.image_url === 'string' ? part.image_url : part.image_url?.url;
    return typeof url === 'string' && url.trim().length > 0;
  }
  return false;
}

function isSendableChatMessage(msg) {
  if (!msg || typeof msg !== 'object') return false;
  if (msg.deleted === true || msg.isDraft === true || msg.draft === true) return false;
  if (msg.role !== 'user' && msg.role !== 'assistant') return false;
  if (typeof msg.content === 'string') {
    return msg.content.trim().length > 0;
  }
  if (Array.isArray(msg.content)) {
    return msg.content.some(isValidMultimodalPart);
  }
  return false;
}

function extractPlainMessageText(content) {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string')
      .map((part) => part.text.trim())
      .filter(Boolean)
      .join('\n');
  }
  return '';
}

function clampTextBlock(rawText, maxChars) {
  if (typeof rawText !== 'string') return '';
  const trimmed = rawText.trim();
  if (!trimmed) return '';
  if (trimmed.length <= maxChars) return trimmed;
  return `${trimmed.slice(0, maxChars).trimEnd()}…`;
}

function formatRecalledSnippet(item, index) {
  if (typeof item === 'string') {
    const clean = item.trim();
    return clean ? `${index + 1}. ${clean}` : '';
  }
  if (!item || typeof item !== 'object') return '';
  const body = String(item.content ?? item.text ?? item.snippet ?? item.summary ?? '').trim();
  if (!body) return '';
  const metaParts = [];
  if (typeof item.date === 'string' && item.date.trim()) metaParts.push(item.date.trim());
  else if (typeof item.timestamp === 'string' && item.timestamp.trim()) metaParts.push(item.timestamp.trim());
  if (typeof item.title === 'string' && item.title.trim()) metaParts.push(item.title.trim());
  else if (typeof item.sessionId === 'string' && item.sessionId.trim()) metaParts.push(item.sessionId.trim());
  const prefix = metaParts.length > 0 ? `[${metaParts.join(' · ')}] ` : '';
  return `${index + 1}. ${prefix}${body}`;
}

function formatPluginContextHint(item, index) {
  if (typeof item === 'string') {
    const clean = item.trim();
    return clean ? `${index + 1}. ${clean}` : '';
  }
  if (!item || typeof item !== 'object') return '';
  const body = String(item.text ?? item.promptSegment ?? item.hint ?? item.content ?? item.prompt ?? '').trim();
  if (!body) return '';
  const tag = String(item.pluginId ?? item.name ?? item.id ?? '').trim();
  return tag ? `${index + 1}. [${tag}] ${body}` : `${index + 1}. ${body}`;
}

function evaluateAnchorCalibration(boundedMessages) {
  if (!Array.isArray(boundedMessages) || boundedMessages.length === 0) {
    return { triggered: false, line: '', avgLength: 0, catchphraseStreak: 0 };
  }

  const assistantTexts = boundedMessages
    .filter((m) => m && m.role === 'assistant')
    .map((m) => extractPlainMessageText(m.content))
    .filter((t) => t.length > 0)
    .slice(-ANCHOR_WINDOW_SIZE);

  if (assistantTexts.length === 0) {
    return { triggered: false, line: '', avgLength: 0, catchphraseStreak: 0 };
  }

  const totalChars = assistantTexts.reduce((sum, text) => sum + text.length, 0);
  const avgLength = totalChars / assistantTexts.length;
  const lengthDrift = assistantTexts.length >= 2 && avgLength > ANCHOR_MAX_AVG_LENGTH;

  let catchphraseStreak = 0;
  for (let i = assistantTexts.length - 1; i >= 0; i -= 1) {
    if (ANCHOR_CATCHPHRASE_RE.test(assistantTexts[i])) {
      catchphraseStreak += 1;
    } else {
      break;
    }
  }
  const catchphraseDrift = catchphraseStreak > 2;

  if (!lengthDrift && !catchphraseDrift) {
    return {
      triggered: false,
      line: '',
      avgLength: Math.round(avgLength),
      catchphraseStreak
    };
  }

  let line = '';
  if (lengthDrift && catchphraseDrift) {
    line = `【内部防漂移校准】近期回复偏长（均长约${Math.round(avgLength)}字）且连续${catchphraseStreak}轮复读“大胆/不准忤逆”等口头禅，本轮请收束至 60～140 字内并用自然大白话接话，避免套话复读。`;
  } else if (lengthDrift) {
    line = `【内部防漂移校准】近期回复均长偏高（约${Math.round(avgLength)}字），本轮请收束篇幅至 60～140 字，只聊眼前这一步，不长篇铺陈。`;
  } else {
    line = `【内部防漂移校准】近期连续${catchphraseStreak}轮重复“大胆/不准忤逆”等古风口头禅，本轮请换用松弛自然的现代大白话表达关心，避免复读。`;
  }

  return {
    triggered: true,
    line,
    avgLength: Math.round(avgLength),
    catchphraseStreak
  };
}

/**
 * Build a strictly bounded request context for the model.
 * - Filters out deleted/unconfirmed memories and caps at maxMemories.
 * - Optionally injects Hermes USER.md, MEMORY.md, episodic summary, recalled snippets, and plugin hints.
 * - Injects compact scene state (sceneId, pose, nightAmbience).
 * - Optionally applies lightweight ContextEcho A-Anchor anti-drift calibration when drift is detected.
 * - Trims recentMessages to at most maxTurns * 2 messages (maxTurns turns).
 * - Optionally attaches a single-turn pendingImage to the latest user message in standard
 *   OpenAI/DeepSeek multimodal array format (never persisted to archive).
 * - Never includes drafts or full unbounded history.
 */
export function buildBoundedContext({
  personaPrompt = SYSTEM_PROMPT,
  includeStageHint = true,
  sceneState = null,
  confirmedMemories = [],
  recentMessages = [],
  maxMemories = 12,
  maxTurns = 8,
  pendingImage = null,
  hermesUserMd = '',
  hermesMemoryMd = '',
  episodicSummary = '',
  recalledSnippets = [],
  pluginContextHints = [],
  enableAnchor = true
} = {}) {
  const safeMaxMemories = Number.isFinite(maxMemories) ? Math.max(0, Math.floor(maxMemories)) : 12;
  const safeMaxTurns = Number.isFinite(maxTurns) ? Math.max(0, Math.floor(maxTurns)) : 8;

  const activeMemories = Array.isArray(confirmedMemories)
    ? confirmedMemories.filter(isActiveConfirmedMemory).slice(0, safeMaxMemories)
    : [];

  const cleanUserMd = clampTextBlock(hermesUserMd, MAX_HERMES_MD_CHARS);
  const cleanMemoryMd = clampTextBlock(hermesMemoryMd, MAX_HERMES_MD_CHARS);
  const cleanEpisodicSummary = clampTextBlock(episodicSummary, MAX_EPISODIC_SUMMARY_CHARS);

  const normalizedRecalled = Array.isArray(recalledSnippets)
    ? recalledSnippets
        .slice(0, MAX_RECALLED_SNIPPETS)
        .map((item, idx) => formatRecalledSnippet(item, idx))
        .filter(Boolean)
    : [];

  const normalizedPluginHints = Array.isArray(pluginContextHints)
    ? pluginContextHints
        .slice(0, MAX_PLUGIN_HINTS)
        .map((item, idx) => formatPluginContextHint(item, idx))
        .filter(Boolean)
    : [];

  const compactScene = normalizeSceneState(sceneState);

  const systemSections = [String(personaPrompt || SYSTEM_PROMPT).trim()];

  if (includeStageHint) {
    systemSections.push(STAGE_ACTION_HINT.trim());
  }

  if (cleanUserMd) {
    systemSections.push(`【常驻用户画像（USER.md）】\n${cleanUserMd}`);
  }

  if (cleanMemoryMd) {
    systemSections.push(`【常驻长期记忆（MEMORY.md）】\n${cleanMemoryMd}`);
  }

  if (activeMemories.length > 0) {
    const memoryLines = activeMemories.map((item, idx) => formatMemoryLine(item, idx));
    systemSections.push(
      `【已确认记忆】\n以下仅为你与老婆已核实确认的长期偏好或事实，未列出的不要编造：\n${memoryLines.join('\n')}`
    );
  }

  if (cleanEpisodicSummary) {
    systemSections.push(`【早期对话情景摘要】\n${cleanEpisodicSummary}`);
  }

  if (normalizedRecalled.length > 0) {
    systemSections.push(
      `【历史相关旧事召回】\n以下为检索到的相关往事片段，自然参考即可，不要生硬背诵：\n${normalizedRecalled.join('\n')}`
    );
  }

  if (normalizedPluginHints.length > 0) {
    systemSections.push(`【当前活跃玩法/插件上下文】\n${normalizedPluginHints.join('\n')}`);
  }

  systemSections.push(
    `【当前场景状态】\nsceneId: ${compactScene.sceneId}\npose: ${compactScene.pose}\nnightAmbience: ${compactScene.nightAmbience ? 'on' : 'off'}`
  );

  const validRecent = Array.isArray(recentMessages)
    ? recentMessages.filter(isSendableChatMessage)
    : [];

  const maxMessageCount = safeMaxTurns * 2;
  const boundedRecent = maxMessageCount > 0
    ? validRecent.slice(-maxMessageCount).map((m) => ({
      role: m.role,
      content: Array.isArray(m.content) ? m.content.map((part) => ({ ...part })) : m.content
    }))
    : [];

  const anchorResult = enableAnchor !== false
    ? evaluateAnchorCalibration(boundedRecent)
    : { triggered: false, line: '', avgLength: 0, catchphraseStreak: 0 };

  if (anchorResult.triggered && anchorResult.line) {
    systemSections.push(anchorResult.line);
  }

  const rawPendingUrl =
    typeof pendingImage === 'string'
      ? pendingImage
      : pendingImage && typeof pendingImage === 'object'
        ? pendingImage.dataUrl
        : null;
  const pendingImageUrl = isValidImageDataUrl(rawPendingUrl) ? rawPendingUrl.trim() : null;
  const hasImage = Boolean(pendingImageUrl);

  if (hasImage) {
    const imagePart = {
      type: 'image_url',
      image_url: { url: pendingImageUrl }
    };
    let lastUserIdx = -1;
    for (let i = boundedRecent.length - 1; i >= 0; i -= 1) {
      if (boundedRecent[i].role === 'user') {
        lastUserIdx = i;
        break;
      }
    }

    if (lastUserIdx !== -1) {
      const targetMsg = boundedRecent[lastUserIdx];
      if (Array.isArray(targetMsg.content)) {
        targetMsg.content = [...targetMsg.content, imagePart];
      } else {
        targetMsg.content = [
          { type: 'text', text: String(targetMsg.content) },
          imagePart
        ];
      }
    } else {
      boundedRecent.push({
        role: 'user',
        content: [
          { type: 'text', text: '看看这张画面' },
          imagePart
        ]
      });
    }
  }

  const memoryCount = activeMemories.length;
  const messageCount = boundedRecent.length;
  const turnCount = messageCount > 0 ? Math.min(safeMaxTurns, Math.ceil(messageCount / 2)) : 0;
  const hasUserMd = Boolean(cleanUserMd);
  const hasMemoryMd = Boolean(cleanMemoryMd);
  const hasEpisodicSummary = Boolean(cleanEpisodicSummary);
  const recalledCount = normalizedRecalled.length;
  const pluginHintCount = normalizedPluginHints.length;

  const baseSummaryText = `本轮发送：角色设定 + ${memoryCount}条已确认记忆 + 最近${turnCount}轮对话（草稿不上传）`;
  const extraParts = [];
  if (hasUserMd) extraParts.push('USER.md');
  if (hasMemoryMd) extraParts.push('MEMORY.md');
  if (hasEpisodicSummary) extraParts.push('情景摘要');
  if (recalledCount > 0) extraParts.push(`${recalledCount}条历史召回`);
  if (pluginHintCount > 0) extraParts.push(`${pluginHintCount}项玩法上下文`);
  if (hasImage) extraParts.push('1张本轮画面（不存档案）');

  const summaryText = extraParts.length > 0
    ? `${baseSummaryText} + ${extraParts.join(' + ')}`
    : baseSummaryText;

  const messages = [
    { role: 'system', content: systemSections.join('\n\n') },
    ...boundedRecent
  ];

  const outboundSummary = {
    memoryCount,
    messageCount,
    turnCount,
    sceneId: compactScene.sceneId,
    hasImage,
    hasUserMd,
    hasMemoryMd,
    hasEpisodicSummary,
    recalledCount,
    pluginHintCount,
    anchorTriggered: anchorResult.triggered,
    summaryText
  };

  if (hasImage && typeof pendingImage.source === 'string' && pendingImage.source.trim()) {
    outboundSummary.imageSource = pendingImage.source.trim();
  }

  return {
    messages,
    outboundSummary
  };
}

/**
 * Parse an exact inline [mood:idle|towel|soft] or [mood:soft,expr:blush] tag token.
 * Returns { mood, expr } or null if invalid.
 */
export function parseInlineMoodTag(tagToken) {
  if (typeof tagToken !== 'string') return null;
  const match = tagToken.match(INLINE_MOOD_TAG_EXACT_RE);
  if (!match) return null;
  return {
    mood: match[1].toLowerCase(),
    expr: match[2] ? match[2].toLowerCase() : null
  };
}

/**
 * Parse an optional leading [mood:idle|towel|soft(,expr:xxx)] tag.
 * Returns { mood, expr, cleanText }.
 */
export function parseLeadingMoodTag(rawText) {
  if (typeof rawText !== 'string') {
    return { mood: null, expr: null, cleanText: '' };
  }
  const match = rawText.match(LEADING_MOOD_TAG_RE);
  if (!match) {
    return { mood: null, expr: null, cleanText: rawText };
  }
  return {
    mood: match[1].toLowerCase(),
    expr: match[2] ? match[2].toLowerCase() : null,
    cleanText: rawText.slice(match[0].length)
  };
}

function couldBeMoodTagPrefix(candidate) {
  if (!candidate || candidate[0] !== '[') return false;
  if (candidate.length > MAX_MOOD_TAG_BUFFER) return false;

  const lower = candidate.toLowerCase();
  const basePrefix = '[mood:';
  if (lower.length <= basePrefix.length) {
    return basePrefix.startsWith(lower);
  }
  if (!lower.startsWith(basePrefix)) {
    return false;
  }

  const afterColon = lower.slice(basePrefix.length).replace(/^\s+/, '');
  if (!afterColon) return true;

  let matchedMood = null;
  for (const validMood of VALID_MOODS) {
    if (validMood.startsWith(afterColon)) {
      return true;
    }
    if (afterColon.startsWith(validMood)) {
      matchedMood = validMood;
      break;
    }
  }
  if (!matchedMood) return false;

  const afterMood = afterColon.slice(matchedMood.length).replace(/^\s+/, '');
  if (!afterMood) return true;

  if (!afterMood.startsWith(',')) {
    return false;
  }

  const afterComma = afterMood.slice(1).replace(/^\s+/, '');
  if (!afterComma) return true;

  if (afterComma.length <= 4) {
    return 'expr'.startsWith(afterComma);
  }
  if (!afterComma.startsWith('expr')) {
    return false;
  }

  const afterExpr = afterComma.slice(4).replace(/^\s+/, '');
  if (!afterExpr) return true;

  if (!afterExpr.startsWith(':')) {
    return false;
  }

  const afterExprColon = afterExpr.slice(1).replace(/^\s+/, '');
  if (!afterExprColon) return true;

  return /^[a-z0-9_-]{1,24}\s*$/.test(afterExprColon);
}

/**
 * Inline streaming parser for [mood:idle|towel|soft] and [mood:xxx,expr:yyy] tags
 * at ANY position in streaming text (leading or mid-sentence transitions).
 * Buffers only candidate '[' sequences while they could still form a valid mood tag,
 * strips all valid tags without leaking protocol markers, and emits non-tag text immediately.
 */
export function createMoodTagStreamParser() {
  let hasEmittedText = false;
  let leadingWsBuffer = '';
  let tagBuffer = '';
  let trimNextLeadingWhitespace = false;
  let trimNextInlineSpace = false;
  let detectedMood = null;
  let detectedExpr = null;

  function push(chunk) {
    if (typeof chunk !== 'string' || chunk.length === 0) {
      return { textDelta: '', mood: null, expr: null, moodEvents: [] };
    }

    let outText = '';
    const moodEvents = [];

    function emitPlain(text) {
      if (!text) return;
      if (leadingWsBuffer) {
        outText += leadingWsBuffer;
        leadingWsBuffer = '';
      }
      outText += text;
      hasEmittedText = true;
    }

    let i = 0;
    const len = chunk.length;

    while (i < len) {
      const ch = chunk[i];

      if (tagBuffer.length > 0) {
        tagBuffer += ch;
        i += 1;

        if (ch === ']') {
          const parsedTag = parseInlineMoodTag(tagBuffer);
          if (parsedTag) {
            detectedMood = parsedTag.mood;
            detectedExpr = parsedTag.expr;
            moodEvents.push({ mood: parsedTag.mood, expr: parsedTag.expr });
            tagBuffer = '';
            if (!hasEmittedText) {
              leadingWsBuffer = '';
              trimNextLeadingWhitespace = true;
            } else {
              trimNextInlineSpace = true;
            }
          } else {
            const invalid = tagBuffer;
            tagBuffer = '';
            const nextBracket = invalid.indexOf('[', 1);
            if (nextBracket !== -1) {
              emitPlain(invalid.slice(0, nextBracket));
              const tailCandidate = invalid.slice(nextBracket);
              if (couldBeMoodTagPrefix(tailCandidate)) {
                tagBuffer = tailCandidate;
              } else {
                emitPlain(tailCandidate);
              }
            } else {
              emitPlain(invalid);
            }
          }
          continue;
        }

        if (!couldBeMoodTagPrefix(tagBuffer)) {
          const invalid = tagBuffer;
          tagBuffer = '';
          const nextBracket = invalid.indexOf('[', 1);
          if (nextBracket !== -1) {
            emitPlain(invalid.slice(0, nextBracket));
            const tailCandidate = invalid.slice(nextBracket);
            if (couldBeMoodTagPrefix(tailCandidate)) {
              tagBuffer = tailCandidate;
            } else {
              emitPlain(tailCandidate);
            }
          } else {
            emitPlain(invalid);
          }
        }
        continue;
      }

      if (trimNextLeadingWhitespace) {
        if (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n') {
          i += 1;
          continue;
        }
        trimNextLeadingWhitespace = false;
      }

      if (trimNextInlineSpace) {
        if (ch === ' ' || ch === '\t') {
          i += 1;
          continue;
        }
        trimNextInlineSpace = false;
      }

      if (!hasEmittedText && (ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n')) {
        leadingWsBuffer += ch;
        i += 1;
        if (leadingWsBuffer.length >= MAX_MOOD_TAG_BUFFER) {
          outText += leadingWsBuffer;
          leadingWsBuffer = '';
          hasEmittedText = true;
        }
        continue;
      }

      if (ch === '[') {
        tagBuffer = '[';
        i += 1;
        continue;
      }

      // Fast-path scan until the next '['
      const nextBracket = chunk.indexOf('[', i);
      if (nextBracket === -1) {
        emitPlain(chunk.slice(i));
        i = len;
      } else {
        emitPlain(chunk.slice(i, nextBracket));
        i = nextBracket;
      }
    }

    const latestEvent = moodEvents.length > 0 ? moodEvents[moodEvents.length - 1] : null;
    return {
      textDelta: outText,
      mood: latestEvent ? latestEvent.mood : null,
      expr: latestEvent ? latestEvent.expr : null,
      moodEvents
    };
  }

  function flush() {
    trimNextLeadingWhitespace = false;
    trimNextInlineSpace = false;
    let outText = '';
    if (leadingWsBuffer) {
      outText += leadingWsBuffer;
      leadingWsBuffer = '';
    }
    if (tagBuffer) {
      outText += tagBuffer;
      tagBuffer = '';
    }
    if (outText) {
      hasEmittedText = true;
    }
    return {
      textDelta: outText,
      mood: null,
      expr: null,
      moodEvents: []
    };
  }

  function getMood() {
    return detectedMood;
  }

  function getExpr() {
    return detectedExpr;
  }

  return {
    push,
    flush,
    getMood,
    getExpr
  };
}
