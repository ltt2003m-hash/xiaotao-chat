// V4 Milestone M1 Automated Verification Suite (Pure Node 22, zero browser/network required).
// Covers:
//   T01 Dual-channel modelAdapter (normalizeChatCompletionsUrl, isLocalEndpoint, providerConfig, resolveModelRoute, getVisionReadiness)
//   T02 deepseekText per-call apiUrl override, keyless local Ollama, HTTP 400 vision & CORS diagnostics
//   T03 dreamConsolidator custom apiUrl & keyless local Ollama alignment
//   T04 archiveCrypto zero-leakage regression for visionApiKey & sk-* secrets
//   T05 Watch-Together dHash64, quadrant luma, 1-tick settle window, [SKIP] parser & privacy wipe
//   T06 Watch-Together evaluateProactiveTrigger exhaustive interruptibility, cooldown & 10-min cap matrix
//   T07 wsBackend diagnoseWsUrl mixed-content matrix, checkHealth fast-fail, onWebhookTrigger & H-6 multi-mood/expr
//   T08 voiceRecorder unified start/stop facade, legacy methods & handsFreeCall/lipSync contracts
//   T09 Static runtime wiring & DESIGN.md compliance guards

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  DEFAULT_BASE_URL,
  KEY_STORAGE_NAMES,
  PROVIDER_PRESETS,
  clearApiKey,
  clearVisionApiKey,
  getApiKey,
  getProviderConfig,
  getVisionApiKey,
  getVisionReadiness,
  isDeepSeekOfficialEndpoint,
  isKnownMultimodalModel,
  isLocalEndpoint,
  normalizeChatCompletionsUrl,
  resolveModelRoute,
  setApiKey,
  setProviderConfig
} from '../src/adapters/modelAdapter.js';
import {
  createDeepSeekTextAdapter,
  formatDeepSeekHttpError,
  formatDeepSeekNetworkError
} from '../src/adapters/deepseekText.js';
import { createDreamLlmCaller, deriveOpenAiCompatUrlFromWs } from '../src/core/dreamConsolidator.js';
import {
  decryptArchivePayload,
  encryptArchivePayload,
  scanSensitiveLeak,
  stripSensitiveData
} from '../src/core/archiveCrypto.js';
import {
  computeDHash64,
  computeHammingDistance,
  computeMajorChangeScore,
  computeQuadrantLumaDelta,
  createBrowserScreenSampler,
  createWatchTogetherController,
  parseProactiveWhisperResult
} from '../src/plugins/watchTogetherPlugin.js';
import {
  createWsBackendAdapter,
  diagnoseWsUrl,
  normalizeWsUrl
} from '../src/adapters/wsBackend.js';
import { createVoiceRecorder } from '../src/runtime/voiceRecorder.js';
import { createHandsFreeCallController } from '../src/runtime/handsFreeCall.js';
import { createLipSyncController } from '../src/stage/lipSync.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const SAMPLE_DATA_URL =
  'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

function makeMemoryStorage() {
  const map = new Map();
  return {
    getItem(k) {
      return map.has(k) ? map.get(k) : null;
    },
    setItem(k, v) {
      map.set(k, String(v));
    },
    removeItem(k) {
      map.delete(k);
    },
    clear() {
      map.clear();
    }
  };
}

function makeSolidFrame(width, height, r, g, b, a = 255) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

function makeHorizontalGradientFrame(width, height, reversed = false) {
  const buf = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const ratio = width > 1 ? x / (width - 1) : 0;
      const v = Math.round((reversed ? 1 - ratio : ratio) * 255);
      const idx = (y * width + x) * 4;
      buf[idx] = v;
      buf[idx + 1] = v;
      buf[idx + 2] = v;
      buf[idx + 3] = 255;
    }
  }
  return buf;
}

function makeSingleQuadrantBrightFrame(width, height) {
  const buf = makeSolidFrame(width, height, 0, 0, 0);
  const midX = Math.floor(width / 2);
  const midY = Math.floor(height / 2);
  for (let y = 0; y < midY; y += 1) {
    for (let x = 0; x < midX; x += 1) {
      const idx = (y * width + x) * 4;
      buf[idx] = 255;
      buf[idx + 1] = 255;
      buf[idx + 2] = 255;
    }
  }
  return buf;
}

async function testT01ModelAdapterRouting() {
  // URL normalizer
  assert.equal(
    normalizeChatCompletionsUrl('https://api.deepseek.com'),
    'https://api.deepseek.com/chat/completions'
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://openrouter.ai/api/v1/'),
    'https://openrouter.ai/api/v1/chat/completions'
  );
  assert.equal(
    normalizeChatCompletionsUrl('http://127.0.0.1:11434'),
    'http://127.0.0.1:11434/v1/chat/completions'
  );
  assert.equal(
    normalizeChatCompletionsUrl('http://[::1]:11434/v1'),
    'http://[::1]:11434/v1/chat/completions'
  );
  assert.equal(
    normalizeChatCompletionsUrl('https://api.siliconflow.cn/v1/chat/completions'),
    'https://api.siliconflow.cn/v1/chat/completions'
  );
  assert.equal(normalizeChatCompletionsUrl('javascript:alert(1)'), '');
  assert.equal(normalizeChatCompletionsUrl('ws://127.0.0.1:8000/ws/chat'), '');
  assert.equal(normalizeChatCompletionsUrl('not a url'), '');

  // Local endpoint & DeepSeek official & known VLM matchers
  assert.equal(isLocalEndpoint('http://127.0.0.1:11434/v1'), true);
  assert.equal(isLocalEndpoint('http://localhost:11434/v1'), true);
  assert.equal(isLocalEndpoint('http://[::1]:11434/v1'), true);
  assert.equal(isLocalEndpoint('https://api.deepseek.com/chat/completions'), false);
  assert.equal(isLocalEndpoint('http://192.168.1.50:11434/v1'), false);
  assert.equal(isDeepSeekOfficialEndpoint('https://api.deepseek.com/chat/completions'), true);
  assert.equal(isDeepSeekOfficialEndpoint('https://openrouter.ai/api/v1'), false);
  assert.equal(isKnownMultimodalModel('gpt-4o-mini'), true);
  assert.equal(isKnownMultimodalModel('Qwen/Qwen2.5-VL-72B-Instruct'), true);
  assert.equal(isKnownMultimodalModel('deepseek-flash'), false);
  assert.ok(PROVIDER_PRESETS.length >= 5);

  // Storage & legacy key compatibility
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const mockLocal = makeMemoryStorage();
  const mockSession = makeMemoryStorage();
  globalThis.localStorage = mockLocal;
  globalThis.sessionStorage = mockSession;

  try {
    setApiKey('sk-legacy-key-1234', { rememberOnDevice: true });
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.apiKey), 'sk-legacy-key-1234');
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.remember), '1');
    assert.equal(getApiKey(), 'sk-legacy-key-1234');

    const saved = setProviderConfig({
      baseUrl: 'https://openrouter.ai/api/v1',
      model: 'deepseek/deepseek-chat-v3-0324',
      visionModel: 'google/gemini-2.5-flash',
      visionApiKey: 'sk-vision-key-5678',
      rememberOnDevice: true
    });
    assert.equal(saved.baseUrl, 'https://openrouter.ai/api/v1/chat/completions');
    assert.equal(saved.visionModel, 'google/gemini-2.5-flash');
    assert.equal(getVisionApiKey(), 'sk-vision-key-5678');
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.visionApiKey), 'sk-vision-key-5678');

    // Downgrade rememberOnDevice true -> false must clear BOTH keys from localStorage while keeping sessionStorage
    setProviderConfig({ rememberOnDevice: false });
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.apiKey), null);
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.visionApiKey), null);
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.apiKey), 'sk-legacy-key-1234');
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.visionApiKey), 'sk-vision-key-5678');

    clearVisionApiKey();
    assert.equal(getVisionApiKey(), '');
    clearApiKey();
    assert.equal(getApiKey(), '');
    assert.equal(getProviderConfig().baseUrl, 'https://openrouter.ai/api/v1/chat/completions');
    setProviderConfig({ baseUrl: '', visionModel: '', visionBaseUrl: '', textSupportsVision: false });
    assert.equal(getProviderConfig().baseUrl, DEFAULT_BASE_URL);

    // Reopened tab regression: keys exist ONLY in localStorage (fresh empty sessionStorage)
    // Toggling rememberOnDevice: false MUST preserve BOTH apiKey and visionApiKey in sessionStorage
    mockLocal.clear();
    mockSession.clear();
    mockLocal.setItem(KEY_STORAGE_NAMES.apiKey, 'sk-reopen-primary-1111');
    mockLocal.setItem(KEY_STORAGE_NAMES.visionApiKey, 'sk-reopen-vision-2222');
    mockLocal.setItem(KEY_STORAGE_NAMES.remember, '1');
    const afterReopenDowngrade = setProviderConfig({ rememberOnDevice: false });
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.apiKey), null);
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.visionApiKey), null);
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.apiKey), 'sk-reopen-primary-1111');
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.visionApiKey), 'sk-reopen-vision-2222');
    assert.equal(afterReopenDowngrade.apiKey, 'sk-reopen-primary-1111');
    assert.equal(afterReopenDowngrade.visionApiKey, 'sk-reopen-vision-2222');

    // Standalone legacy setApiKey(..., { rememberOnDevice: false }) MUST also preserve visionApiKey
    mockLocal.clear();
    mockSession.clear();
    mockLocal.setItem(KEY_STORAGE_NAMES.apiKey, 'sk-standalone-old-1111');
    mockLocal.setItem(KEY_STORAGE_NAMES.visionApiKey, 'sk-standalone-vision-2222');
    mockLocal.setItem(KEY_STORAGE_NAMES.remember, '1');
    setApiKey('sk-standalone-new-3333', { rememberOnDevice: false });
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.apiKey), null);
    assert.equal(mockLocal.getItem(KEY_STORAGE_NAMES.visionApiKey), null);
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.apiKey), 'sk-standalone-new-3333');
    assert.equal(mockSession.getItem(KEY_STORAGE_NAMES.visionApiKey), 'sk-standalone-vision-2222');
    assert.equal(getVisionApiKey(), 'sk-standalone-vision-2222');
  } finally {
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
  }

  // resolveModelRoute full matrix
  const wsRoute = resolveModelRoute({ hasImage: true, config: {}, wsReady: true });
  assert.equal(wsRoute.ok, true);
  assert.equal(wsRoute.channel, 'ws');

  const textOk = resolveModelRoute({
    hasImage: false,
    config: { baseUrl: DEFAULT_BASE_URL, apiKey: 'sk-abc123456', model: 'deepseek-flash' }
  });
  assert.equal(textOk.ok, true);
  assert.equal(textOk.channel, 'text');
  assert.equal(textOk.requiresKey, true);

  const ollamaText = resolveModelRoute({
    hasImage: false,
    config: { baseUrl: 'http://127.0.0.1:11434/v1', apiKey: '', model: 'qwen2.5:7b' }
  });
  assert.equal(ollamaText.ok, true);
  assert.equal(ollamaText.channel, 'text');
  assert.equal(ollamaText.requiresKey, false);

  const missingKey = resolveModelRoute({
    hasImage: false,
    config: { baseUrl: DEFAULT_BASE_URL, apiKey: '', model: 'deepseek-flash' }
  });
  assert.equal(missingKey.ok, false);
  assert.equal(missingKey.code, 'api_key_missing');

  const dedicatedVision = resolveModelRoute({
    hasImage: true,
    config: {
      baseUrl: DEFAULT_BASE_URL,
      apiKey: 'sk-text-11111111',
      model: 'deepseek-flash',
      visionBaseUrl: 'https://openrouter.ai/api/v1',
      visionModel: 'google/gemini-2.5-flash',
      visionApiKey: 'sk-vis-22222222'
    }
  });
  assert.equal(dedicatedVision.ok, true);
  assert.equal(dedicatedVision.channel, 'vision');
  assert.equal(dedicatedVision.apiUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(dedicatedVision.apiKey, 'sk-vis-22222222');

  const inheritedVision = resolveModelRoute({
    hasImage: true,
    config: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: 'sk-sf-12345678',
      model: 'deepseek-ai/DeepSeek-V3',
      visionModel: 'Qwen/Qwen2.5-VL-72B-Instruct'
    }
  });
  assert.equal(inheritedVision.ok, true);
  assert.equal(inheritedVision.channel, 'vision');
  assert.equal(inheritedVision.apiUrl, 'https://api.siliconflow.cn/v1/chat/completions');
  assert.equal(inheritedVision.apiKey, 'sk-sf-12345678');

  const multimodalPrimary = resolveModelRoute({
    hasImage: true,
    config: {
      baseUrl: 'https://openrouter.ai/api/v1',
      apiKey: 'sk-or-12345678',
      model: 'openai/gpt-4o-mini'
    }
  });
  assert.equal(multimodalPrimary.ok, true);
  assert.equal(multimodalPrimary.channel, 'text_multimodal');

  const deepSeekTextOnly = resolveModelRoute({
    hasImage: true,
    config: {
      baseUrl: DEFAULT_BASE_URL,
      apiKey: 'sk-ds-12345678',
      model: 'deepseek-flash',
      textSupportsVision: true // Must still be guarded on official DeepSeek non-VL model
    }
  });
  assert.equal(deepSeekTextOnly.ok, false);
  assert.equal(deepSeekTextOnly.code, 'vision_model_unconfigured');
  assert.equal(deepSeekTextOnly.canStripImage, true);

  const readinessOff = getVisionReadiness({ baseUrl: DEFAULT_BASE_URL, apiKey: 'sk-ds-12345678', model: 'deepseek-flash' });
  assert.equal(readinessOff.ready, false);
  assert.equal(readinessOff.badgeText, '未配置视觉模型 · 仅纯文本');

  const readinessOn = getVisionReadiness({
    baseUrl: 'https://api.siliconflow.cn/v1',
    apiKey: 'sk-sf-12345678',
    model: 'deepseek-ai/DeepSeek-V3',
    visionModel: 'Qwen/Qwen2.5-VL-72B-Instruct'
  });
  assert.equal(readinessOn.ready, true);
  assert.equal(readinessOn.badgeText, '视觉通道已就绪');

  // Cross-origin vision key isolation:
  // 1) Different remote origin with blank visionApiKey MUST NOT inherit primary key
  const crossOriginRemoteCfg = {
    baseUrl: DEFAULT_BASE_URL,
    apiKey: 'sk-deepseek-PRIMARY-SECRET',
    model: 'deepseek-flash',
    visionBaseUrl: 'https://openrouter.ai/api/v1',
    visionModel: 'google/gemini-2.5-flash',
    visionApiKey: ''
  };
  const crossRemoteRoute = resolveModelRoute({ hasImage: true, config: crossOriginRemoteCfg });
  assert.equal(crossRemoteRoute.ok, false);
  assert.equal(crossRemoteRoute.code, 'api_key_missing');
  assert.equal(crossRemoteRoute.canStripImage, true);
  const crossRemoteReadiness = getVisionReadiness(crossOriginRemoteCfg);
  assert.equal(crossRemoteReadiness.ready, false);
  assert.equal(crossRemoteReadiness.badgeText, '视觉模型待填 Key');

  // 2) Cross-origin local Ollama vision with blank visionApiKey MUST run keyless (apiKey === '')
  const crossOriginLocalCfg = {
    baseUrl: DEFAULT_BASE_URL,
    apiKey: 'sk-deepseek-PRIMARY-SECRET',
    model: 'deepseek-flash',
    visionBaseUrl: 'http://127.0.0.1:11434/v1',
    visionModel: 'qwen2.5vl:7b',
    visionApiKey: ''
  };
  const crossLocalRoute = resolveModelRoute({ hasImage: true, config: crossOriginLocalCfg });
  assert.equal(crossLocalRoute.ok, true);
  assert.equal(crossLocalRoute.channel, 'vision');
  assert.equal(crossLocalRoute.apiKey, '');
  assert.equal(crossLocalRoute.requiresKey, false);
  assert.equal(crossLocalRoute.isLocal, true);

  // 3) Same-origin explicit visionBaseUrl still inherits primary key cleanly
  const sameOriginVision = resolveModelRoute({
    hasImage: true,
    config: {
      baseUrl: 'https://api.siliconflow.cn/v1',
      apiKey: 'sk-sf-same-origin',
      model: 'deepseek-ai/DeepSeek-V3',
      visionBaseUrl: 'https://api.siliconflow.cn/v1/chat/completions',
      visionModel: 'Qwen/Qwen2.5-VL-72B-Instruct',
      visionApiKey: ''
    }
  });
  assert.equal(sameOriginVision.ok, true);
  assert.equal(sameOriginVision.apiKey, 'sk-sf-same-origin');

  return 'url_normalizer + storage_hygiene + cross-origin key isolation + 6-branch route_matrix verified';
}

async function testT02DeepSeekTextCustomEndpointAndDiagnostics() {
  const requests = [];
  const mockFetch = async (url, init) => {
    requests.push({ url, headers: init.headers, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      headers: { get: () => 'application/json' },
      async json() {
        return {
          choices: [{ message: { content: '[mood:soft,expr:gentle] 收到啦，我在听。' } }]
        };
      }
    };
  };

  const adapter = createDeepSeekTextAdapter({ fetchImpl: mockFetch });

  // 1) Custom remote apiUrl override
  const r1 = await adapter.streamTurn({
    apiUrl: 'https://openrouter.ai/api/v1',
    apiKey: 'sk-or-custom-1234',
    model: 'google/gemini-2.5-flash',
    messages: [{ role: 'user', content: '你好' }]
  });
  assert.equal(r1.ok, true);
  assert.equal(requests[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(requests[0].headers.Authorization, 'Bearer sk-or-custom-1234');
  assert.equal(requests[0].body.reasoning_effort, undefined);

  // 2) Keyless local Ollama omits Authorization header
  const r2 = await adapter.streamTurn({
    apiUrl: 'http://127.0.0.1:11434/v1',
    apiKey: '',
    model: 'qwen2.5:7b',
    messages: [{ role: 'user', content: '本地测试' }]
  });
  assert.equal(r2.ok, true);
  assert.equal(requests[1].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(requests[1].headers.Authorization, undefined);

  // 3) Remote endpoint with empty API key emits MODEL_ERROR with payload.message
  let emittedErr = null;
  const r3 = await adapter.streamTurn({
    apiUrl: 'https://api.deepseek.com/chat/completions',
    apiKey: '',
    model: 'deepseek-flash',
    messages: [{ role: 'user', content: '测试' }],
    onError: (evt) => {
      emittedErr = evt;
    }
  });
  assert.equal(r3.ok, false);
  assert.ok(emittedErr?.payload?.message?.includes('API Key'));

  // 4) Actionable Chinese error diagnostics
  const err400 = formatDeepSeekHttpError(400, 'unknown variant `image_url`, expected string', { hasImage: true });
  assert.ok(err400.includes('视觉模型'));
  const errLocalNet = formatDeepSeekNetworkError(new TypeError('Failed to fetch'), {
    apiUrl: 'http://127.0.0.1:11434/v1/chat/completions'
  });
  assert.ok(errLocalNet.includes('OLLAMA_ORIGINS=*'));
  const errRemoteNet = formatDeepSeekNetworkError(new TypeError('Failed to fetch'), {
    apiUrl: 'https://openrouter.ai/api/v1/chat/completions'
  });
  assert.ok(errRemoteNet.includes('CORS'));

  // 5) Upstream secret redaction in HTTP & network error formatters (including uppercase SK-*)
  const redactedHttp = formatDeepSeekHttpError(
    400,
    'Bad auth sk-secret12345678, SK-UPPERLEAK123456 and Bearer tok_abcdef987654 rejected'
  );
  assert.ok(redactedHttp.includes('[REDACTED]'));
  assert.equal(redactedHttp.includes('sk-secret12345678'), false);
  assert.equal(redactedHttp.includes('SK-UPPERLEAK123456'), false);
  assert.equal(redactedHttp.includes('tok_abcdef987654'), false);
  const redactedNet = formatDeepSeekNetworkError(
    new Error('Upstream failed for sk-netsecret9999 / SK-UPPERLEAK123456 / Bearer myTokenValue9999')
  );
  assert.ok(redactedNet.includes('[REDACTED]'));
  assert.equal(redactedNet.includes('sk-netsecret9999'), false);
  assert.equal(redactedNet.includes('SK-UPPERLEAK123456'), false);
  assert.equal(redactedNet.includes('myTokenValue9999'), false);

  // 6) DS-02: Malformed explicit apiUrl/baseUrl MUST fail fast with invalid_api_url and 0 fetch calls
  const requestsBeforeMalformed = requests.length;
  let malformedErrEvt = null;
  const rMalformedUrl = await adapter.streamTurn({
    apiUrl: 'ws://127.0.0.1:8000/ws/chat',
    apiKey: 'sk-openrouter-private-key-9999',
    model: 'google/gemini-2.5-flash',
    messages: [{ role: 'user', content: '不应泄露给 DeepSeek' }],
    onError: (evt) => {
      malformedErrEvt = evt;
    }
  });
  assert.equal(rMalformedUrl.ok, false);
  assert.equal(malformedErrEvt?.payload?.code, 'invalid_api_url');
  assert.equal(malformedErrEvt?.payload?.reason, 'invalid_api_url');
  assert.equal(requests.length, requestsBeforeMalformed, 'malformed explicit apiUrl must NOT invoke fetch');

  let malformedBaseEvt = null;
  const rMalformedBase = await adapter.streamTurn({
    baseUrl: 'javascript:alert(1)',
    apiKey: 'sk-openrouter-private-key-9999',
    model: 'google/gemini-2.5-flash',
    messages: [{ role: 'user', content: '非法 scheme' }],
    onError: (evt) => {
      malformedBaseEvt = evt;
    }
  });
  assert.equal(rMalformedBase.ok, false);
  assert.equal(malformedBaseEvt?.payload?.code, 'invalid_api_url');
  assert.equal(requests.length, requestsBeforeMalformed, 'malformed explicit baseUrl must NOT invoke fetch');

  return 'per-call apiUrl + malformed URL guard + keyless Ollama + 400/CORS diagnostics + case-insensitive secret redaction verified';
}

async function testT03DreamConsolidatorEndpoints() {
  const calls = [];
  const mockFetch = async (url, init) => {
    calls.push({ url, headers: init.headers });
    return {
      ok: true,
      status: 200,
      async json() {
        return { choices: [{ message: { content: '{"userMd":"ok","memoryMd":"ok"}' } }] };
      }
    };
  };

  // Remote custom apiUrl normalized
  const customCaller = createDreamLlmCaller({
    apiKey: 'sk-dream-123456',
    apiUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat-v3-0324',
    fetchImpl: mockFetch
  });
  assert.equal(typeof customCaller, 'function');
  await customCaller({ prompt: { messages: [{ role: 'user', content: 'dream' }] } });
  assert.equal(calls[0].url, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(calls[0].headers.Authorization, 'Bearer sk-dream-123456');

  // Local keyless Ollama returns valid caller and omits Authorization
  const ollamaCaller = createDreamLlmCaller({
    apiKey: '',
    apiUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    fetchImpl: mockFetch
  });
  assert.equal(typeof ollamaCaller, 'function');
  await ollamaCaller({ prompt: { messages: [{ role: 'user', content: 'dream' }] } });
  assert.equal(calls[1].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(calls[1].headers.Authorization, undefined);

  // Local keyless Ollama via baseUrl-only option (without apiUrl) must NOT be shadowed
  const ollamaBaseUrlCaller = createDreamLlmCaller({
    apiKey: '',
    baseUrl: 'http://127.0.0.1:11434/v1',
    model: 'qwen2.5:7b',
    fetchImpl: mockFetch
  });
  assert.equal(typeof ollamaBaseUrlCaller, 'function');
  await ollamaBaseUrlCaller({ prompt: { messages: [{ role: 'user', content: 'dream-base' }] } });
  assert.equal(calls[2].url, 'http://127.0.0.1:11434/v1/chat/completions');
  assert.equal(calls[2].headers.Authorization, undefined);

  // Default remote endpoint with empty key MUST still return null
  const nullCaller = createDreamLlmCaller({ apiKey: '', wsEnabled: false, fetchImpl: mockFetch });
  assert.equal(nullCaller, null);

  // DS-02: Malformed explicit baseUrl/apiUrl MUST return null (never redirect foreign key to DeepSeek)
  assert.equal(
    createDreamLlmCaller({
      apiKey: 'sk-foreign',
      baseUrl: 'ws://127.0.0.1:8000/ws/chat',
      fetchImpl: mockFetch
    }),
    null
  );
  assert.equal(
    createDreamLlmCaller({
      apiKey: 'sk-foreign',
      apiUrl: 'javascript:alert(1)',
      fetchImpl: mockFetch
    }),
    null
  );

  // Protocol guard in deriveOpenAiCompatUrlFromWs: accept ws/wss/http/https only, reject ftp/javascript/file
  assert.equal(
    deriveOpenAiCompatUrlFromWs('ws://127.0.0.1:8000/ws/chat'),
    'http://127.0.0.1:8000/v1/chat/completions'
  );
  assert.equal(
    deriveOpenAiCompatUrlFromWs('wss://tunnel.trycloudflare.com/ws/chat?token=1'),
    'https://tunnel.trycloudflare.com/v1/chat/completions'
  );
  assert.equal(deriveOpenAiCompatUrlFromWs('ftp://192.168.1.10:8000/ws/chat'), '');
  assert.equal(deriveOpenAiCompatUrlFromWs('javascript:alert(1)'), '');
  assert.equal(deriveOpenAiCompatUrlFromWs('file:///etc/passwd'), '');

  // Upstream error detail MUST redact Bearer * and sk-* tokens before throwing
  const errCaller = createDreamLlmCaller({
    apiKey: 'sk-dream-err-key-1234',
    apiUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat-v3-0324',
    fetchImpl: async () => ({
      ok: false,
      status: 500,
      async json() {
        return {
          error: {
            message: 'Upstream rejected Bearer dreamTok_987654 and sk-dreamLeak123456'
          }
        };
      }
    })
  });
  await assert.rejects(
    () => errCaller({ prompt: { messages: [{ role: 'user', content: 'dream-err' }] } }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('[REDACTED]'));
      assert.equal(err.message.includes('dreamTok_987654'), false);
      assert.equal(err.message.includes('sk-dreamLeak123456'), false);
      return true;
    }
  );

  // Direct fetchImpl network error thrown inside callDreamLlm MUST redact secrets while preserving AbortError
  const netErrCaller = createDreamLlmCaller({
    apiKey: 'sk-dream-net-key-1234',
    apiUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat-v3-0324',
    fetchImpl: async () => {
      throw new Error('Proxy rejected Bearer dreamNetTok_777 and sk-dreamNetLeak888');
    }
  });
  await assert.rejects(
    () => netErrCaller({ prompt: { messages: [{ role: 'user', content: 'dream-net-err' }] } }),
    (err) => {
      assert.ok(err instanceof Error);
      assert.ok(err.message.includes('[REDACTED]'));
      assert.equal(err.message.includes('dreamNetTok_777'), false);
      assert.equal(err.message.includes('sk-dreamNetLeak888'), false);
      return true;
    }
  );

  const abortErrCaller = createDreamLlmCaller({
    apiKey: 'sk-dream-abort-key-1234',
    apiUrl: 'https://openrouter.ai/api/v1',
    model: 'deepseek/deepseek-chat-v3-0324',
    fetchImpl: async () => {
      const abortErr = new Error('The operation was aborted.');
      abortErr.name = 'AbortError';
      throw abortErr;
    }
  });
  await assert.rejects(
    () => abortErrCaller({ prompt: { messages: [{ role: 'user', content: 'dream-abort' }] } }),
    (err) => err?.name === 'AbortError'
  );

  return 'dreamConsolidator custom apiUrl/baseUrl + keyless Ollama + HTTP/network secret redaction verified';
}

async function testT04ArchiveCryptoZeroVisionKeyLeak() {
  const sample = {
    schemaVersion: 'xiaotao-archive-v1',
    confirmedMemories: [],
    storyJournal: [],
    history: [],
    character: { name: '小涛' },
    providerConfig: {
      baseUrl: 'https://openrouter.ai/api/v1/chat/completions',
      apiKey: 'sk-primary-secret-11111111',
      visionApiKey: 'sk-vision-secret-22222222',
      vision_api_key: 'sk-vision-secret-33333333',
      xiaotao_vision_api_key_v1: 'sk-vision-secret-44444444',
      note: 'contains Bearer abcdef123456 and sk-inline-99999999'
    }
  };

  assert.equal(scanSensitiveLeak(sample)?.reason, 'sensitive_key');
  assert.equal(scanSensitiveLeak({ nested: { visionApiKey: 'x' } })?.reason, 'sensitive_key');
  assert.equal(scanSensitiveLeak({ text: 'sk-vision-secret-22222222' })?.reason, 'sensitive_value');

  const stripped = stripSensitiveData(sample, { stripSensitiveValues: true });
  assert.equal(stripped.providerConfig.apiKey, undefined);
  assert.equal(stripped.providerConfig.visionApiKey, undefined);
  assert.equal(stripped.providerConfig.vision_api_key, undefined);
  assert.equal(stripped.providerConfig.xiaotao_vision_api_key_v1, undefined);
  assert.equal(stripped.providerConfig.baseUrl, 'https://openrouter.ai/api/v1/chat/completions');
  assert.equal(scanSensitiveLeak(stripped), null);

  await assert.rejects(
    () => encryptArchivePayload(sample, 'passphrase-m1-2026'),
    (err) => err?.code === 'SENSITIVE_DATA_DETECTED'
  );
  await assert.rejects(
    () =>
      encryptArchivePayload(
        {
          schemaVersion: 'xiaotao-archive-v1',
          confirmedMemories: [],
          storyJournal: [],
          visionApiKey: 'sk-vision-only-99999999'
        },
        'passphrase-m1-2026'
      ),
    (err) => err?.code === 'SENSITIVE_DATA_DETECTED'
  );

  const envelope = await encryptArchivePayload(stripped, 'passphrase-m1-2026');
  const decrypted = await decryptArchivePayload(envelope, 'passphrase-m1-2026');
  const decryptedPayload = decrypted?.payload || decrypted;
  assert.equal(scanSensitiveLeak(decryptedPayload), null);
  assert.equal(decryptedPayload.providerConfig?.visionApiKey, undefined);

  return 'visionApiKey & sk-* blocked on raw encrypt and stripped cleanly with 0% leak';
}

async function testT05WatchTogetherVisualChangeAndSettle() {
  // dHash64 & Hamming
  const gradL = makeHorizontalGradientFrame(32, 18, false);
  const gradR = makeHorizontalGradientFrame(32, 18, true);
  const hashL = computeDHash64(gradL, 32, 18);
  const hashR = computeDHash64(gradR, 32, 18);
  assert.equal(computeHammingDistance(hashL, hashL), 0);
  assert.ok(computeHammingDistance(hashL, hashR) >= 32, `expected high Hamming, got ${computeHammingDistance(hashL, hashR)}`);
  assert.deepEqual(computeDHash64(null, 0, 0), [0, 0]);

  // Quadrant luma delta
  const black = makeSolidFrame(16, 16, 0, 0, 0);
  const white = makeSolidFrame(16, 16, 255, 255, 255);
  const oneQuad = makeSingleQuadrantBrightFrame(16, 16);
  assert.equal(computeQuadrantLumaDelta(black, black, 16, 16), 0);
  assert.equal(computeQuadrantLumaDelta(black, white, 16, 16), 1);
  assert.ok(Math.abs(computeQuadrantLumaDelta(black, oneQuad, 16, 16) - 0.25) < 0.01);
  assert.ok(computeMajorChangeScore({ pixelDiffRatio: 0.1, dHashHamming: 40, quadrantLumaDelta: 0.3 }) >= 0.42);

  // parseProactiveWhisperResult
  assert.deepEqual(parseProactiveWhisperResult('[SKIP]'), { skip: true, text: '' });
  assert.deepEqual(parseProactiveWhisperResult(' [skip] '), { skip: true, text: '' });
  assert.deepEqual(parseProactiveWhisperResult('[mood:soft,expr:gentle] [SKIP]'), { skip: true, text: '' });
  assert.deepEqual(parseProactiveWhisperResult('[mood:towel] 这个配色好清爽呀，看着挺舒服的。'), {
    skip: false,
    text: '这个配色好清爽呀，看着挺舒服的。'
  });

  // 1-tick settle window inside minIntervalMs=8000 without mutating passive counters
  let clock = 100000;
  let settledCount = 0;
  const ctrl = createWatchTogetherController({
    minIntervalMs: 8000,
    diffThreshold: 0.08,
    proactiveEnabled: true,
    proactiveCooldownMs: 60000,
    proactiveMinUserIdleMs: 12000,
    now: () => clock,
    onProactiveCandidateReady: () => {
      settledCount += 1;
    }
  });

  ctrl.start();
  const f0 = makeSolidFrame(16, 16, 10, 10, 10);
  const f1 = makeSolidFrame(16, 16, 240, 240, 240);
  const f2 = makeSolidFrame(16, 16, 40, 180, 90);
  const f1Quiet = makeSolidFrame(16, 16, 238, 238, 238);

  // Initial frame
  assert.equal(ctrl.evaluateCandidateFrame({ rgba: f0, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock }).accepted, true);

  // Rapid scrolling: f0 -> f1 at +10s (candidate awaiting settle), then f2 at +12s (still changing -> discarded!)
  clock += 10000;
  assert.equal(ctrl.evaluateCandidateFrame({ rgba: f1, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock }).accepted, true);
  assert.equal(
    ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason,
    'awaiting_settle'
  );
  clock += 2000;
  const rScroll = ctrl.evaluateCandidateFrame({ rgba: f2, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock });
  assert.equal(rScroll.reason, 'throttled_interval');
  assert.equal(
    ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason,
    'no_major_change'
  );

  // Stabilized scene switch: f1 -> f2 at +10s, then stable f2_quiet at +12s (inside 8s minIntervalMs!)
  clock += 10000;
  assert.equal(ctrl.evaluateCandidateFrame({ rgba: f2, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock }).accepted, true);
  clock += 2000;
  const rSettle = ctrl.evaluateCandidateFrame({ rgba: f2, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock });
  assert.equal(rSettle.reason, 'throttled_interval');
  assert.equal(settledCount, 1);
  const readyDecision = ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true });
  assert.equal(readyDecision.shouldTrigger, true);
  assert.equal(readyDecision.reason, 'major_scene_change');

  // Candidate expiry after > 30s
  assert.equal(
    ctrl.evaluateProactiveTrigger({ now: clock + 35000, visionReady: true }).reason,
    'candidate_expired'
  );

  // Pause & Stop wipe pending/settled candidate immediately
  clock += 10000;
  ctrl.evaluateCandidateFrame({ rgba: f1, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock });
  clock += 2000;
  ctrl.evaluateCandidateFrame({ rgba: f1Quiet, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: clock });
  assert.equal(ctrl.getState().hasSettledProactiveCandidate, true);
  ctrl.pause();
  assert.equal(ctrl.getState().hasSettledProactiveCandidate, false);
  ctrl.resume();
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock + 1000, visionReady: true }).reason, 'no_major_change');
  ctrl.stop();
  assert.equal(ctrl.getState().active, false);

  // Unsettled candidate expiry: MUST expire after maxAge in both evaluateProactiveTrigger and evaluateCandidateFrame
  let staleSettledCount = 0;
  let staleClock = 300000;
  const staleCtrl = createWatchTogetherController({
    minIntervalMs: 8000,
    proactiveEnabled: true,
    proactiveCandidateMaxAgeMs: 10000,
    proactiveMinUserIdleMs: 'invalid-nan-input', // Must fall back to default 12000, NOT NaN
    now: () => staleClock,
    onProactiveCandidateReady: () => {
      staleSettledCount += 1;
    }
  });
  assert.equal(staleCtrl.getState().proactiveMinUserIdleMs, 12000);
  staleCtrl.start();
  staleCtrl.evaluateCandidateFrame({ rgba: f0, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  staleClock += 10000;
  staleCtrl.evaluateCandidateFrame({ rgba: f1, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  assert.equal(staleCtrl.getState().hasPendingProactiveCandidate, true);
  assert.equal(staleCtrl.getState().hasSettledProactiveCandidate, false);
  // 1) After 60s without settling, evaluateProactiveTrigger MUST return candidate_expired (NOT awaiting_settle)
  assert.equal(
    staleCtrl.evaluateProactiveTrigger({ now: staleClock + 60000, visionReady: true }).reason,
    'candidate_expired'
  );
  assert.equal(staleCtrl.getState().hasPendingProactiveCandidate, false);
  // 2) Directly feeding a matching frame 60s later MUST discard expired unsettled candidate instead of settling it
  staleClock += 10000;
  staleCtrl.evaluateCandidateFrame({ rgba: f2, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  assert.equal(staleCtrl.getState().hasPendingProactiveCandidate, true);
  staleClock += 60000;
  staleCtrl.evaluateCandidateFrame({ rgba: f2, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  assert.equal(staleSettledCount, 0);
  assert.equal(staleCtrl.getState().hasSettledProactiveCandidate, false);
  // 3) Confirm fallback idle gate blocks recent user activity (1ms ago)
  staleClock += 10000;
  staleCtrl.evaluateCandidateFrame({ rgba: f0, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  staleClock += 2000;
  staleCtrl.evaluateCandidateFrame({ rgba: f0, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540, ts: staleClock });
  assert.equal(
    staleCtrl.evaluateProactiveTrigger({ now: staleClock, visionReady: true, lastUserActivityAt: staleClock - 1 }).reason,
    'recent_user_activity'
  );
  // Explicit 0 must still be respected; whitespace/boolean/array must fall back to 12000
  const zeroIdleCtrl = createWatchTogetherController({ proactiveMinUserIdleMs: 0 });
  assert.equal(zeroIdleCtrl.getState().proactiveMinUserIdleMs, 0);
  for (const badIdle of ['   ', false, true, [], null, '']) {
    const guardedIdleCtrl = createWatchTogetherController({ proactiveMinUserIdleMs: badIdle });
    assert.equal(
      guardedIdleCtrl.getState().proactiveMinUserIdleMs,
      12000,
      `Expected fallback 12000 for proactiveMinUserIdleMs=${JSON.stringify(badIdle)}`
    );
  }

  // createBrowserScreenSampler lifecycle races:
  // 1) stopSharing() while getDisplayMedia() pending
  // 2) re-calling startSharing() while already active keeps stream2 alive & sampling
  // 3) track.onended during pending videoEl.play() cancels cleanly
  const prevNav = globalThis.navigator;
  const prevDoc = globalThis.document;
  let drawCount = 0;
  let nextPlayPromiseFactory = () => Promise.resolve();
  const fakeDoc = {
    createElement(tag) {
      if (tag === 'video') {
        return {
          muted: false,
          playsInline: false,
          autoplay: false,
          srcObject: null,
          videoWidth: 640,
          videoHeight: 360,
          pause() {},
          play() {
            return nextPlayPromiseFactory();
          }
        };
      }
      return {
        width: 0,
        height: 0,
        getContext() {
          return {
            drawImage() {
              drawCount += 1;
            },
            getImageData: (_x, _y, w, h) => ({
              data: makeSolidFrame(w, h, 200, 180, 160)
            }),
            fillRect() {},
            fillStyle: ''
          };
        },
        toDataURL: () => SAMPLE_DATA_URL
      };
    }
  };
  let resolveDisplayMedia = null;
  let trackStoppedCount = 0;
  const fakeStream = {
    getTracks: () => [
      {
        onended: null,
        stop() {
          trackStoppedCount += 1;
        }
      }
    ]
  };
  let displayMediaImpl = () =>
    new Promise((resolve) => {
      resolveDisplayMedia = resolve;
    });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        getDisplayMedia: (...args) => displayMediaImpl(...args)
      }
    }
  });
  Object.defineProperty(globalThis, 'document', {
    configurable: true,
    writable: true,
    value: fakeDoc
  });
  try {
    // 1) stopSharing() while getDisplayMedia() is pending
    const raceCtrl = createWatchTogetherController();
    const sampler = createBrowserScreenSampler({ controller: raceCtrl, pollMs: 60000 });
    const startPromise = sampler.startSharing();
    sampler.stopSharing();
    resolveDisplayMedia(fakeStream);
    const startRes = await startPromise;
    assert.equal(startRes.ok, false);
    assert.equal(startRes.cancelled, true);
    assert.equal(trackStoppedCount, 1);
    assert.equal(raceCtrl.getState().active, false);

    // 2) Re-calling startSharing() while already active MUST stop stream1 and keep stream2 alive & sampling
    let s1Stopped = false;
    let s2Stopped = false;
    const stream1 = {
      getTracks: () => [
        {
          onended: null,
          stop() {
            s1Stopped = true;
          }
        }
      ]
    };
    const stream2 = {
      getTracks: () => [
        {
          onended: null,
          stop() {
            s2Stopped = true;
          }
        }
      ]
    };
    const streamQueue = [stream1, stream2];
    displayMediaImpl = async () => streamQueue.shift();
    nextPlayPromiseFactory = () => Promise.resolve();

    const replaceCtrl = createWatchTogetherController();
    const replaceSampler = createBrowserScreenSampler({ controller: replaceCtrl, pollMs: 60000 });
    const r1 = await replaceSampler.startSharing();
    assert.equal(r1.ok, true);
    assert.equal(replaceCtrl.getState().active, true);
    assert.equal(s1Stopped, false);

    const r2 = await replaceSampler.startSharing();
    assert.equal(r2.ok, true);
    assert.equal(s1Stopped, true);
    assert.equal(s2Stopped, false);
    assert.equal(replaceCtrl.getState().active, true);

    drawCount = 0;
    replaceSampler.sampleOnce();
    assert.ok(drawCount >= 1, `expected drawImage calls on stream2, got ${drawCount}`);
    assert.equal(replaceCtrl.getState().framesAccepted, 1);
    replaceSampler.stopSharing();
    assert.equal(s2Stopped, true);
    assert.equal(replaceCtrl.getState().active, false);

    // 3) track.onended during pending videoEl.play() MUST cancel cleanly and leave active === false
    let resolvePlay = null;
    let endedTrackStopped = false;
    const endingTrack = {
      onended: null,
      stop() {
        endedTrackStopped = true;
      }
    };
    displayMediaImpl = async () => ({ getTracks: () => [endingTrack] });
    nextPlayPromiseFactory = () =>
      new Promise((resolve) => {
        resolvePlay = resolve;
      });

    const endCtrl = createWatchTogetherController();
    const endSampler = createBrowserScreenSampler({ controller: endCtrl, pollMs: 60000 });
    const endStartPromise = endSampler.startSharing();
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(typeof endingTrack.onended, 'function');
    endingTrack.onended();
    resolvePlay();
    const endRes = await endStartPromise;
    assert.equal(endRes.ok, false);
    assert.equal(endRes.cancelled, true);
    assert.equal(endedTrackStopped, true);
    assert.equal(endCtrl.getState().active, false);

    // 4) Superseded getDisplayMedia() late rejection MUST NOT invoke onError while newer session is active
    let rejectFirstDisplayMedia = null;
    let displayMediaCallIdx = 0;
    let newerStreamStopped = false;
    const newerStream = {
      getTracks: () => [
        {
          onended: null,
          stop() {
            newerStreamStopped = true;
          }
        }
      ]
    };
    displayMediaImpl = () => {
      displayMediaCallIdx += 1;
      if (displayMediaCallIdx === 1) {
        return new Promise((_, reject) => {
          rejectFirstDisplayMedia = reject;
        });
      }
      return Promise.resolve(newerStream);
    };
    nextPlayPromiseFactory = () => Promise.resolve();
    const staleRejectErrors = [];
    const staleRejectCtrl = createWatchTogetherController();
    const staleRejectSampler = createBrowserScreenSampler({
      controller: staleRejectCtrl,
      pollMs: 60000,
      onError: (err) => staleRejectErrors.push(err)
    });
    const firstStartP = staleRejectSampler.startSharing();
    const secondStartRes = await staleRejectSampler.startSharing();
    assert.equal(secondStartRes.ok, true);
    assert.equal(staleRejectCtrl.getState().active, true);
    rejectFirstDisplayMedia(Object.assign(new Error('Permission dismissed'), { name: 'NotAllowedError' }));
    const firstStartRes = await firstStartP;
    assert.equal(firstStartRes.ok, false);
    assert.equal(firstStartRes.cancelled, true);
    assert.equal(staleRejectErrors.length, 0, 'superseded getDisplayMedia rejection must not fire onError');
    assert.equal(staleRejectCtrl.getState().active, true);
    assert.equal(newerStreamStopped, false);
    staleRejectSampler.stopSharing();
    assert.equal(newerStreamStopped, true);
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: prevNav
    });
    Object.defineProperty(globalThis, 'document', {
      configurable: true,
      writable: true,
      value: prevDoc
    });
  }

  return 'dHash64 + quadrant luma + 1-tick settle + unsettled expiry + strict idle + sampler races + [SKIP] verified';
}

async function testT06WatchTogetherProactiveGateMatrix() {
  let clock = 200000;
  const ctrl = createWatchTogetherController({
    minIntervalMs: 5000,
    proactiveCooldownMs: 60000,
    proactiveMaxPer10Min: 4,
    proactiveMinUserIdleMs: 12000,
    now: () => clock
  });

  // Default opt-in MUST be false
  assert.equal(ctrl.getState().proactiveEnabled, false);

  const fA = makeSolidFrame(16, 16, 0, 0, 0);
  const fB = makeSolidFrame(16, 16, 250, 250, 250);
  const primeSettledCandidate = (baseFrame, nextFrame) => {
    clock += 6000;
    ctrl.evaluateCandidateFrame({ rgba: baseFrame, dataUrl: SAMPLE_DATA_URL, width: 640, height: 360, ts: clock });
    clock += 6000;
    ctrl.evaluateCandidateFrame({ rgba: nextFrame, dataUrl: SAMPLE_DATA_URL, width: 640, height: 360, ts: clock });
    clock += 2000;
    ctrl.evaluateCandidateFrame({ rgba: nextFrame, dataUrl: SAMPLE_DATA_URL, width: 640, height: 360, ts: clock });
  };

  ctrl.start();
  primeSettledCandidate(fA, fB);

  // 1) Opt-in disabled
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason, 'proactive_disabled');

  // 2) Enable proactive, test vision_not_ready, muted, tab_hidden, streaming, typing, speaking, recent activity
  ctrl.setProactiveEnabled(true);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: false }).reason, 'vision_not_ready');
  ctrl.setProactiveMuted(true);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason, 'proactive_muted');
  ctrl.setProactiveMuted(false);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, isTabHidden: true }).reason, 'tab_hidden');
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, isStreaming: true }).reason, 'model_streaming');
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, isUserTyping: true }).reason, 'user_typing');
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, isSpeaking: true }).reason, 'avatar_speaking');
  assert.equal(
    ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, lastUserActivityAt: clock - 5000 }).reason,
    'recent_user_activity'
  );

  // 3) Passes when all gates clear
  const ok1 = ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true, lastUserActivityAt: clock - 15000 });
  assert.equal(ok1.shouldTrigger, true);
  ctrl.recordProactiveTriggered(clock);

  // 4) Cooldown presets 30s / 60s / 120s
  ctrl.setProactiveCooldownMs(30000);
  assert.equal(ctrl.getProactiveCooldownRemainingMs(clock + 10000), 20000);
  primeSettledCandidate(fB, fA);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason, 'cooldown_active');

  clock += 30000;
  primeSettledCandidate(fA, fB);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).shouldTrigger, true);
  ctrl.recordProactiveTriggered(clock);

  ctrl.setProactiveCooldownMs(120000);
  assert.equal(ctrl.getProactiveCooldownRemainingMs(clock + 60000), 60000);

  // 5) 10-minute sliding cap (max 4 -> 5th blocked, unblocks after >10 min)
  ctrl.setProactiveCooldownMs(30000);
  clock += 35000;
  ctrl.recordProactiveTriggered(clock); // #3
  clock += 35000;
  ctrl.recordProactiveTriggered(clock); // #4
  clock += 35000;
  primeSettledCandidate(fB, fA);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).reason, 'rate_cap_10min');

  clock += 610000;
  primeSettledCandidate(fA, fB);
  assert.equal(ctrl.evaluateProactiveTrigger({ now: clock, visionReady: true }).shouldTrigger, true);

  return 'proactive gate matrix (all 12 guards + 30/60/120s cooldown + 10-min cap) verified';
}

async function testT07WsBackendDiagnosticsWebhooksAndH6() {
  // normalizeWsUrl hardening
  assert.equal(normalizeWsUrl('ftp://192.168.1.10:8000'), '');
  assert.equal(normalizeWsUrl('not a valid url'), '');
  assert.equal(normalizeWsUrl('https://tunnel.trycloudflare.com'), 'wss://tunnel.trycloudflare.com/ws/chat');

  // diagnoseWsUrl 6-case matrix
  const httpsLoc = { protocol: 'https:' };
  const httpLoc = { protocol: 'http:' };

  assert.equal(diagnoseWsUrl('wss://tunnel.trycloudflare.com/ws/chat', httpsLoc).severity, 'ok');
  const lan = diagnoseWsUrl('ws://192.168.1.10:8000/ws/chat', httpsLoc);
  assert.equal(lan.severity, 'blocked');
  assert.equal(lan.code, 'mixed_content_lan');
  assert.equal(lan.suggestions.length, 3);

  assert.equal(diagnoseWsUrl('ws://10.0.0.5:8000/ws/chat', httpsLoc).code, 'mixed_content_lan');
  assert.equal(diagnoseWsUrl('ws://172.16.0.2:8000/ws/chat', httpsLoc).code, 'mixed_content_lan');
  assert.equal(diagnoseWsUrl('ws://my-pc.local:8000/ws/chat', httpsLoc).code, 'mixed_content_lan');
  assert.equal(diagnoseWsUrl('ws://[fd12::1]:8000/ws/chat', httpsLoc).code, 'mixed_content_lan');

  const remote = diagnoseWsUrl('ws://example.com:8000/ws/chat', httpsLoc);
  assert.equal(remote.severity, 'blocked');
  assert.equal(remote.code, 'mixed_content_remote');

  const loopback = diagnoseWsUrl('ws://127.0.0.1:8000/ws/chat', httpsLoc);
  assert.equal(loopback.severity, 'warning');
  assert.equal(loopback.code, 'loopback_on_https_mobile_hint');
  assert.equal(diagnoseWsUrl('ws://[::1]:8000/ws/chat', httpsLoc).code, 'loopback_on_https_mobile_hint');

  assert.equal(diagnoseWsUrl('ws://192.168.1.10:8000/ws/chat', httpLoc).severity, 'ok');
  assert.equal(diagnoseWsUrl('ftp://192.168.1.10:8000', httpsLoc).code, 'invalid_url');

  // Mock WebSocket for checkHealth fast-fail, webhook_trigger, H-6 expr/multi-mood, sendInterrupt, sendAudioInput
  let latestSocket = null;
  class FakeWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      latestSocket = this;
      queueMicrotask(() => {
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.readyState = 3;
    }
  }

  const webhookEvents = [];
  const adapter = createWsBackendAdapter({
    wsUrl: 'ws://127.0.0.1:8000/ws/chat',
    WebSocketImpl: FakeWebSocket,
    onWebhookTrigger: (evt) => webhookEvents.push(evt)
  });

  // Fast-fail mixed-content checkHealth on HTTPS page
  const blockedHealth = await adapter.checkHealth('ws://192.168.1.10:8000/ws/chat', {
    pageLocation: httpsLoc
  });
  assert.equal(blockedHealth.ok, false);
  assert.equal(blockedHealth.blocked, true);
  assert.equal(blockedHealth.code, 'mixed_content_lan');

  // Connect & receive out-of-band webhook_trigger while activeTurn === null
  const conn = await adapter.connect();
  assert.equal(conn.ok, true);
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'webhook_trigger',
      sessionId: 'char_xiaotao',
      runId: null,
      payload: { event: 'nfc_tap', source: 'ios_shortcut', message: '玄关打卡触发' }
    })
  });
  assert.equal(webhookEvents.length, 1);
  assert.equal(webhookEvents[0].payload.message, '玄关打卡触发');

  // H-6: MODEL_ACTION preserves expr + multiple inline mood pivots in MODEL_CHUNK
  const actions = [];
  let doneEvt = null;
  const turnPromise = adapter.streamTurn({
    messages: [{ role: 'user', content: '你好' }],
    runId: 'run_h6',
    onAction: (evt) => actions.push(evt),
    onDone: (evt) => {
      doneEvt = evt;
    }
  });
  await new Promise((r) => setTimeout(r, 5));

  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'run_h6',
      payload: { delta: '[mood:towel,expr:proud] 先擦擦头发！[mood:soft,expr:gentle] 别委屈啦。' }
    })
  });
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_done',
      runId: 'run_h6',
      payload: {}
    })
  });

  const turnRes = await turnPromise;
  assert.equal(turnRes.ok, true);
  assert.equal(actions.length, 2);
  assert.equal(actions[0].payload.mood, 'towel');
  assert.equal(actions[0].payload.expr, 'proud');
  assert.equal(actions[1].payload.mood, 'soft');
  assert.equal(actions[1].payload.expr, 'gentle');
  assert.equal(doneEvt.payload.expr, 'gentle');

  // sendInterrupt & sendAudioInput
  assert.equal(adapter.sendInterrupt({ runId: 'run_x', reason: 'user_stop' }), true);
  assert.equal(latestSocket.sent.at(-1).type, 'interrupt');

  const asrPromise = adapter.sendAudioInput({
    audioBase64: 'UklGRg==',
    mimeType: 'audio/webm',
    runId: 'asr_1'
  });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(latestSocket.sent.at(-1).type, 'audio_input');
  // Stale numeric runId: 0 MUST be rejected and NOT hijack active pendingAsr ('asr_1')
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'asr_result',
      runId: 0,
      payload: { ok: true, text: 'STALE_ASR_ZERO' }
    })
  });
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'asr_result',
      runId: 'asr_1',
      payload: { ok: true, text: '测试语音识别' }
    })
  });
  const asrRes = await asrPromise;
  assert.equal(asrRes.ok, true);
  assert.equal(asrRes.text, '测试语音识别');

  // Stale runId fencing: late packet from aborted proactive_1 MUST NOT corrupt active user turn run_2
  const run2Chunks = [];
  let run2DoneText = null;
  const run2Promise = adapter.streamTurn({
    messages: [{ role: 'user', content: '新问题' }],
    runId: 'run_2',
    onChunk: (evt) => run2Chunks.push(evt),
    onDone: (evt) => {
      run2DoneText = evt.payload.text;
    }
  });
  await new Promise((r) => setTimeout(r, 5));
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'proactive_1',
      payload: { delta: '[SKIP]' }
    })
  });
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_done',
      runId: 'proactive_1',
      payload: { text: '[SKIP]' }
    })
  });
  assert.equal(run2Chunks.length, 0);
  assert.equal(run2DoneText, null);
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'run_2',
      payload: { delta: '正常回复内容' }
    })
  });
  latestSocket.onmessage({
    data: JSON.stringify({
      type: 'model_done',
      runId: 'run_2',
      payload: { text: '正常回复内容' }
    })
  });
  const run2Res = await run2Promise;
  assert.equal(run2Res.ok, true);
  assert.equal(run2Res.text, '正常回复内容');
  assert.equal(run2DoneText, '正常回复内容');

  // disconnect() mid-stream MUST settle in-flight streamTurn & pendingAsr without hanging
  let disconnectErrEvt = null;
  const inFlightTurn = adapter.streamTurn({
    messages: [{ role: 'user', content: '断线测试' }],
    runId: 'run_disc',
    onError: (evt) => {
      disconnectErrEvt = evt;
    }
  });
  const inFlightAsr = adapter.sendAudioInput({
    audioBase64: 'UklGRg==',
    mimeType: 'audio/webm',
    runId: 'asr_disc'
  });
  await new Promise((r) => setTimeout(r, 5));
  adapter.disconnect('manual_test_disconnect');
  const [discTurnRes, discAsrRes] = await Promise.all([inFlightTurn, inFlightAsr]);
  assert.equal(discTurnRes.ok, false);
  assert.equal(discTurnRes.disconnected, true);
  assert.ok(disconnectErrEvt?.payload?.message);
  assert.equal(discAsrRes.ok, false);

  adapter.dispose();

  // Pending-handshake cancel tests: disconnect()/setUrl()/dispose() while connect() is pending
  // MUST immediately settle callers (no hang) AND prevent delayed stale ws1.onopen zombie hijacking
  const pendingSockets = [];
  class PendingWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      this.onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      pendingSockets.push(this);
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }

  const pendingAdapter = createWsBackendAdapter({
    wsUrl: 'ws://127.0.0.1:8000/ws/chat',
    WebSocketImpl: PendingWebSocket,
    connectTimeoutMs: 5000
  });
  const pendingTurn = pendingAdapter.streamTurn({
    messages: [{ role: 'user', content: '握手取消测试' }],
    runId: 'run_pending_cancel'
  });
  const pendingAsrCall = pendingAdapter.sendAudioInput({
    audioBase64: 'UklGRg==',
    runId: 'asr_pending_cancel'
  });
  const ws1 = pendingSockets[0];
  assert.ok(ws1, 'expected pending socket ws1');
  const savedWs1Onopen = ws1.onopen;

  pendingAdapter.setUrl('ws://127.0.0.1:9000/ws/chat');
  const [pendingTurnRes, pendingAsrRes] = await Promise.race([
    Promise.all([pendingTurn, pendingAsrCall]),
    new Promise((_, reject) => setTimeout(() => reject(new Error('pending connect cancel hung')), 300))
  ]);
  assert.equal(pendingTurnRes.ok, false);
  assert.equal(pendingTurnRes.disconnected, true);
  assert.equal(pendingAsrRes.ok, false);
  assert.equal(pendingAsrRes.fallbackToBrowserAsr, true);
  assert.equal(ws1.closed, true);
  assert.equal(ws1.onopen, null);

  // Even if stale ws1.onopen fires late via saved callback, adapter MUST NOT become open
  ws1.readyState = 1;
  savedWs1Onopen?.();
  assert.equal(pendingAdapter.isOpen(), false);
  assert.equal(pendingAdapter.getUrl(), 'ws://127.0.0.1:9000/ws/chat');

  // Also verify dispose() while connect() handshake is pending settles immediately
  const pendingConn2 = pendingAdapter.connect();
  pendingAdapter.dispose();
  const pendingConn2Res = await Promise.race([
    pendingConn2,
    new Promise((_, reject) => setTimeout(() => reject(new Error('dispose during connect hung')), 300))
  ]);
  assert.equal(pendingConn2Res.ok, false);
  assert.equal(pendingConn2Res.disconnected, true);

  // M1-3-WS-CONSTRUCT-THROW-STUCK regression:
  // Synchronous WebSocket constructor throw (e.g. HTTPS -> ws:// SecurityError) MUST NOT wedge connectPromise,
  // and connect(differentUrl) while already open MUST disconnect the old socket and open the new URL cleanly.
  let throwRetryAttempt = 0;
  const retrySockets = [];
  class ThrowThenOpenWebSocket {
    static OPEN = 1;
    constructor(url) {
      throwRetryAttempt += 1;
      this.attempt = throwRetryAttempt;
      this.url = url;
      this.readyState = 0;
      this.closed = false;
      this.sent = [];
      if (this.attempt === 1) {
        const err = new Error(
          "Failed to construct 'WebSocket': An insecure WebSocket connection may not be initiated from a page loaded over HTTPS."
        );
        err.name = 'SecurityError';
        throw err;
      }
      retrySockets.push(this);
      queueMicrotask(() => {
        if (this.closed) return;
        this.readyState = 1;
        this.onopen?.();
      });
    }
    send(data) {
      this.sent.push(JSON.parse(data));
    }
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }

  const retryAdapter = createWsBackendAdapter({
    wsUrl: 'ws://192.168.1.10:8000/ws/chat',
    WebSocketImpl: ThrowThenOpenWebSocket
  });

  // Attempt 1 throws synchronously -> returns failure without wedging connectPromise
  const firstAttemptRes = await retryAdapter.connect();
  assert.equal(firstAttemptRes.ok, false);
  assert.equal(firstAttemptRes.disconnected, true);
  assert.equal(throwRetryAttempt, 1);
  assert.equal(retryAdapter.isOpen(), false);

  // Attempt 2 with wss:// constructs a fresh WebSocket and opens cleanly
  const secondAttemptRes = await retryAdapter.connect('wss://my-tunnel.trycloudflare.com/ws/chat');
  assert.equal(secondAttemptRes.ok, true);
  assert.equal(throwRetryAttempt, 2);
  assert.equal(retryAdapter.isOpen(), true);
  assert.equal(retryAdapter.getUrl(), 'wss://my-tunnel.trycloudflare.com/ws/chat');

  // Subsequent streamTurn works cleanly on the recovered socket
  const recoveredTurnPromise = retryAdapter.streamTurn({
    messages: [{ role: 'user', content: '恢复后对话测试' }],
    runId: 'run_recovered_1'
  });
  await new Promise((r) => setTimeout(r, 5));
  const wsAttempt2 = retrySockets[0];
  assert.ok(wsAttempt2, 'expected attempt 2 socket');
  wsAttempt2.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'run_recovered_1',
      payload: { delta: '已经连上啦！' }
    })
  });
  wsAttempt2.onmessage({
    data: JSON.stringify({
      type: 'model_done',
      runId: 'run_recovered_1',
      payload: { text: '已经连上啦！' }
    })
  });
  const recoveredTurnRes = await recoveredTurnPromise;
  assert.equal(recoveredTurnRes.ok, true);
  assert.equal(recoveredTurnRes.text, '已经连上啦！');

  // Calling connect(differentUrl) while already open MUST disconnect old socket and connect to new URL
  const switchUrlRes = await retryAdapter.connect('wss://second-tunnel.trycloudflare.com/ws/chat');
  assert.equal(switchUrlRes.ok, true);
  assert.equal(throwRetryAttempt, 3);
  assert.equal(wsAttempt2.closed, true);
  assert.equal(retryAdapter.isOpen(), true);
  assert.equal(retryAdapter.getUrl(), 'wss://second-tunnel.trycloudflare.com/ws/chat');
  assert.equal(retrySockets[1]?.url, 'wss://second-tunnel.trycloudflare.com/ws/chat');
  // WS-05: Overlapping streamTurn() MUST settle turn1 (aborted: true, MODEL_ABORTED superseded) while turn2 completes cleanly
  const overlapSocket = retrySockets[1];
  assert.ok(overlapSocket, 'expected active socket for WS-05 overlap test');
  let turn1AbortedEvt = null;
  let turn1AbortController = new AbortController();
  const turn1Promise = retryAdapter.streamTurn({
    messages: [{ role: 'user', content: '第一轮问题' }],
    runId: 'run_overlap_1',
    signal: turn1AbortController.signal,
    onAborted: (evt) => {
      turn1AbortedEvt = evt;
    }
  });
  await new Promise((r) => setTimeout(r, 5));
  overlapSocket.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'run_overlap_1',
      payload: { delta: '说到一半' }
    })
  });

  const turn2Promise = retryAdapter.streamTurn({
    messages: [{ role: 'user', content: '第二轮插话' }],
    runId: 'run_overlap_2'
  });
  const turn1Res = await Promise.race([
    turn1Promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error('overlapping turn1 hung')), 300))
  ]);
  assert.equal(turn1Res.ok, false);
  assert.equal(turn1Res.aborted, true);
  assert.equal(turn1Res.text, '说到一半');
  assert.equal(turn1AbortedEvt?.type, 'model_aborted');
  assert.equal(turn1AbortedEvt?.payload?.reason, 'superseded');
  // Aborting turn1's old controller after supersession MUST NOT send another interrupt or affect turn2
  const sentCountBeforeOldAbort = overlapSocket.sent.length;
  turn1AbortController.abort('late_abort_after_superseded');
  assert.equal(overlapSocket.sent.length, sentCountBeforeOldAbort);

  overlapSocket.onmessage({
    data: JSON.stringify({
      type: 'model_chunk',
      runId: 'run_overlap_2',
      payload: { delta: '第二轮完整回复' }
    })
  });
  overlapSocket.onmessage({
    data: JSON.stringify({
      type: 'model_done',
      runId: 'run_overlap_2',
      payload: { text: '第二轮完整回复' }
    })
  });
  const turn2Res = await turn2Promise;
  assert.equal(turn2Res.ok, true);
  assert.equal(turn2Res.text, '第二轮完整回复');
  retryAdapter.dispose();

  // Sync-onopen + re-entrant disconnect() advisory: attaching onmessage/onerror/onclose before onopen
  // ensures all 4 handlers remain null when a synchronous onopen listener calls disconnect()
  let syncReentWs = null;
  class SyncOnopenWebSocket {
    static OPEN = 1;
    constructor(url) {
      this.url = url;
      this.readyState = 1;
      this._onopen = null;
      this.onmessage = null;
      this.onerror = null;
      this.onclose = null;
      this.closed = false;
      syncReentWs = this;
    }
    get onopen() {
      return this._onopen;
    }
    set onopen(fn) {
      this._onopen = fn;
      if (typeof fn === 'function') {
        fn();
      }
    }
    send() {}
    close() {
      this.closed = true;
      this.readyState = 3;
    }
  }
  let syncReentAdapter = null;
  syncReentAdapter = createWsBackendAdapter({
    wsUrl: 'ws://127.0.0.1:8000/ws/chat',
    WebSocketImpl: SyncOnopenWebSocket,
    onConnectionChange: ({ state }) => {
      if (state === 'connected') {
        syncReentAdapter.disconnect('reentrant_sync_disconnect');
      }
    }
  });
  await syncReentAdapter.connect();
  assert.equal(syncReentWs.closed, true);
  assert.equal(syncReentWs.onopen, null);
  assert.equal(syncReentWs.onmessage, null);
  assert.equal(syncReentWs.onerror, null);
  assert.equal(syncReentWs.onclose, null);
  syncReentAdapter.dispose();

  return 'diagnoseWsUrl + checkHealth + webhook + H-6 + runId:0 fencing + pending-connect cancel + sync-throw retry + WS-05 overlap verified';
}

async function testT08VoiceRecorderAndRuntimeContracts() {
  const prevSR = globalThis.SpeechRecognition;
  const states = [];
  const interims = [];
  const delivered = [];
  let activeMockRec = null;

  class MockSpeechRecognition {
    constructor() {
      activeMockRec = this;
    }
    start() {}
    stop() {
      this.onend?.();
    }
    abort() {
      this.onend?.();
    }
  }

  globalThis.SpeechRecognition = MockSpeechRecognition;
  try {
    const rec = createVoiceRecorder({
      onStateChange: (st) => states.push(st),
      onInterimTranscript: (t) => interims.push(t),
      onTranscript: (t) => delivered.push(t)
    });

    // Verify all 8 legacy methods + unified start/stop
    for (const fn of [
      'start',
      'stop',
      'startBackendRecording',
      'stopBackendRecording',
      'cancelBackendRecording',
      'startBrowserRecognition',
      'stopBrowserRecognition',
      'getMode',
      'isRecording',
      'dispose'
    ]) {
      assert.equal(typeof rec[fn], 'function', `voiceRecorder.${fn} must be a function`);
    }

    // Scenario A: manual stop resolves with transcript
    const s1 = await rec.start({ preferredChannel: 'browser' });
    assert.equal(s1.ok, true);
    assert.equal(s1.channel, 'browser');
    assert.equal(states.at(-1).recording, true);

    activeMockRec.onresult({
      results: [{ 0: { transcript: '你好小涛' }, isFinal: false }]
    });
    assert.equal(interims.at(-1), '你好小涛');

    const stopRes = await rec.stop();
    assert.equal(stopRes.ok, true);
    assert.equal(stopRes.transcript, '你好小涛');
    assert.equal(states.at(-1).recording, false);

    // Scenario B: auto-finish delivers once via onTranscript without duplicate
    const s2 = await rec.start({ preferredChannel: 'browser' });
    assert.equal(s2.ok, true);
    activeMockRec.onresult({
      results: [{ 0: { transcript: '今天辛苦啦' }, isFinal: true }]
    });
    activeMockRec.onend();
    assert.deepEqual(delivered, ['今天辛苦啦']);

    // Scenario C: dispose() mid-browser-recognition MUST NOT spuriously invoke onTranscript
    const deliveredCountBeforeDispose = delivered.length;
    const s3 = await rec.start({ preferredChannel: 'browser' });
    assert.equal(s3.ok, true);
    activeMockRec.onresult({
      results: [{ 0: { transcript: '说到一半组件卸载了' }, isFinal: false }]
    });
    rec.dispose();
    assert.equal(delivered.length, deliveredCountBeforeDispose);
  } finally {
    globalThis.SpeechRecognition = prevSR;
  }

  // Scenario D + E + F:
  // D) dispose() while backend stop() is pending MUST settle stop() Promise without hanging
  // E) VR-03: dispose() during pending getUserMedia() cancels start, stops leaked mic tracks, stays 'idle'
  // F) VR-02: delayed async rec1.onstop after dispose() + re-start() MUST NOT clobber active rec2
  const prevNav = globalThis.navigator;
  const prevMR = globalThis.MediaRecorder;
  const prevBlob = globalThis.Blob;
  const createdRecorders = [];
  class HangingMediaRecorder {
    static isTypeSupported() {
      return true;
    }
    constructor() {
      this.state = 'inactive';
      this.mimeType = 'audio/webm';
      createdRecorders.push(this);
    }
    start() {
      this.state = 'recording';
    }
    stop() {
      // Intentionally do NOT invoke onstop immediately to simulate async browser flush
      this.state = 'inactive';
    }
  }
  let getUserMediaImpl = async () => ({
    getTracks: () => [{ stop() {} }]
  });
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    writable: true,
    value: {
      mediaDevices: {
        getUserMedia: (...args) => getUserMediaImpl(...args)
      }
    }
  });
  globalThis.MediaRecorder = HangingMediaRecorder;
  try {
    // Scenario D
    const backendRec = createVoiceRecorder();
    const startBackend = await backendRec.start({ preferredChannel: 'backend' });
    assert.equal(startBackend.ok, true);
    const pendingStop = backendRec.stop();
    backendRec.dispose();
    const stopRes = await pendingStop;
    assert.equal(stopRes.ok, false);
    assert.equal(stopRes.cancelled, true);
    assert.equal(stopRes.audioBase64, '');

    // Scenario E (VR-03): dispose() while getUserMedia() is pending
    let resolvePendingMic = null;
    let leakedMicTracksStopped = 0;
    const recordersBeforeVR03 = createdRecorders.length;
    getUserMediaImpl = () =>
      new Promise((resolve) => {
        resolvePendingMic = resolve;
      });
    const vr03Rec = createVoiceRecorder({ maxDurationMs: 25000 });
    const vr03StartPromise = vr03Rec.start({ preferredChannel: 'backend' });
    vr03Rec.dispose();
    resolvePendingMic({
      getTracks: () => [
        {
          stop() {
            leakedMicTracksStopped += 1;
          }
        }
      ]
    });
    const vr03StartRes = await vr03StartPromise;
    assert.equal(vr03StartRes.ok, false);
    assert.equal(vr03StartRes.cancelled, true);
    assert.equal(vr03StartRes.reason, 'cancelled');
    assert.equal(leakedMicTracksStopped, 1);
    assert.equal(vr03Rec.getMode(), 'idle');
    assert.equal(createdRecorders.length, recordersBeforeVR03, 'must not construct MediaRecorder after dispose()');

    // Scenario F (VR-02): delayed async rec1.onstop after dispose() + re-start() MUST NOT clobber active rec2
    let rec1TracksStopped = 0;
    let rec2TracksStopped = 0;
    let gumSession = 0;
    getUserMediaImpl = async () => {
      gumSession += 1;
      const isFirst = gumSession === 1;
      return {
        getTracks: () => [
          {
            stop() {
              if (isFirst) rec1TracksStopped += 1;
              else rec2TracksStopped += 1;
            }
          }
        ]
      };
    };
    const vr02Rec = createVoiceRecorder();
    const vr02Start1 = await vr02Rec.start({ preferredChannel: 'backend' });
    assert.equal(vr02Start1.ok, true);
    const rec1Instance = createdRecorders.at(-1);
    const savedRec1Onstop = rec1Instance.onstop;
    const savedRec1Onerror = rec1Instance.onerror;
    assert.equal(typeof savedRec1Onstop, 'function');

    vr02Rec.dispose();
    assert.equal(rec1TracksStopped, 1);
    assert.equal(rec1Instance.onstop, null, 'cleanupBackendRefs must detach rec1.onstop');
    assert.equal(rec1Instance.onerror, null, 'cleanupBackendRefs must detach rec1.onerror');
    assert.equal(rec1Instance.ondataavailable, null, 'cleanupBackendRefs must detach rec1.ondataavailable');

    const vr02Start2 = await vr02Rec.start({ preferredChannel: 'backend' });
    assert.equal(vr02Start2.ok, true);
    const rec2Instance = createdRecorders.at(-1);
    assert.notEqual(rec2Instance, rec1Instance);
    assert.equal(vr02Rec.getMode(), 'recording_backend');

    // Simulate delayed async browser callbacks from stale rec1 firing while rec2 is active
    await savedRec1Onstop();
    savedRec1Onerror();
    assert.equal(vr02Rec.getMode(), 'recording_backend', 'stale rec1 callbacks must NOT clobber active rec2 mode');
    assert.equal(rec2TracksStopped, 0, 'stale rec1 callbacks must NOT stop active rec2 tracks');

    // Cleanly dispose rec2 so its maxDurationTimer is cleared
    vr02Rec.dispose();
    assert.equal(rec2TracksStopped, 1);
    assert.equal(vr02Rec.getMode(), 'idle');

    // Scenario G (VR-04): synchronous settlement (already_inactive / stop_throws / sync_onstop)
    // MUST NOT wedge pendingStopPromise for subsequent rec2 recordings
    for (const edgeCase of ['already_inactive', 'stop_throws', 'sync_onstop']) {
      const tracks = [];
      let recIdx = 0;
      const edgeRecorders = [];
      class EdgeMediaRecorder {
        static isTypeSupported() {
          return true;
        }
        constructor() {
          recIdx += 1;
          this.idx = recIdx;
          this.state = 'inactive';
          this.mimeType = 'audio/webm';
          edgeRecorders.push(this);
        }
        start() {
          this.state = 'recording';
        }
        stop() {
          if (this.idx === 1 && edgeCase === 'stop_throws') {
            throw new Error('simulated stop failure');
          }
          this.state = 'inactive';
          if (this.idx === 1 && edgeCase === 'sync_onstop') {
            this.onstop?.();
            return;
          }
          queueMicrotask(() => {
            this.onstop?.();
          });
        }
      }
      globalThis.MediaRecorder = EdgeMediaRecorder;
      getUserMediaImpl = async () => {
        const track = {
          stopped: false,
          stop() {
            this.stopped = true;
          }
        };
        tracks.push(track);
        return { getTracks: () => [track] };
      };

      const vr04Rec = createVoiceRecorder({ maxDurationMs: 25000 });
      const s1 = await vr04Rec.start({ preferredChannel: 'backend' });
      assert.equal(s1.ok, true);
      const r1 = edgeRecorders[0];
      if (edgeCase === 'already_inactive') {
        r1.state = 'inactive';
      } else if (edgeCase === 'sync_onstop') {
        r1.ondataavailable?.({ data: new Blob(['sync-rec1'], { type: 'audio/webm' }) });
      }
      const stop1 = await vr04Rec.stop();
      if (edgeCase === 'already_inactive') {
        assert.equal(stop1.ok, false);
        assert.equal(stop1.reason, 'already_inactive');
      } else if (edgeCase === 'stop_throws') {
        assert.equal(stop1.ok, false);
        assert.equal(stop1.reason, 'stop_failed');
      } else {
        assert.equal(stop1.ok, true);
        assert.equal(Buffer.from(stop1.audioBase64, 'base64').toString('utf8'), 'sync-rec1');
      }
      assert.equal(tracks[0].stopped, true, `VR-04 (${edgeCase}): rec1 track must be stopped`);
      assert.equal(vr04Rec.getMode(), 'idle', `VR-04 (${edgeCase}): mode must reset to idle`);

      // Immediately start rec2 and verify rec2.stop() returns rec2 audio and stops rec2 tracks
      const s2 = await vr04Rec.start({ preferredChannel: 'backend' });
      assert.equal(s2.ok, true);
      assert.equal(vr04Rec.getMode(), 'recording_backend');
      const r2 = edgeRecorders[1];
      const expectedPayload = `rec2-${edgeCase}`;
      r2.ondataavailable?.({ data: new Blob([expectedPayload], { type: 'audio/webm' }) });
      const stop2 = await vr04Rec.stop();
      assert.equal(stop2.ok, true, `VR-04 (${edgeCase}): rec2.stop() must succeed`);
      assert.equal(
        Buffer.from(stop2.audioBase64, 'base64').toString('utf8'),
        expectedPayload,
        `VR-04 (${edgeCase}): rec2.stop() must return rec2 audio, not stale rec1 promise`
      );
      assert.equal(tracks[1].stopped, true, `VR-04 (${edgeCase}): rec2 track must be stopped`);
      assert.equal(vr04Rec.getMode(), 'idle', `VR-04 (${edgeCase}): mode must return to idle`);
      vr04Rec.dispose();
    }

    // Scenario H (VR-05): delayed async sr1.onend / sr1.onerror / sr1.onresult after dispose() + re-start()
    // MUST NOT clobber active sr2 mode or leak onError / stale transcripts
    const asyncSrInstances = [];
    class AsyncSpeechRecognition {
      constructor() {
        this.aborted = false;
        this.stopped = false;
        asyncSrInstances.push(this);
      }
      start() {}
      stop() {
        this.stopped = true;
      }
      abort() {
        this.aborted = true;
      }
    }
    globalThis.SpeechRecognition = AsyncSpeechRecognition;
    const vr05Errors = [];
    const vr05Delivered = [];
    const vr05Rec = createVoiceRecorder({
      onError: (err) => vr05Errors.push(err),
      onTranscript: (t) => vr05Delivered.push(t)
    });
    const vr05s1 = await vr05Rec.start({ preferredChannel: 'browser' });
    assert.equal(vr05s1.ok, true);
    const sr1 = asyncSrInstances[0];
    const savedSr1Onend = sr1.onend;
    const savedSr1Onerror = sr1.onerror;
    const savedSr1Onresult = sr1.onresult;
    assert.equal(typeof savedSr1Onend, 'function');
    assert.equal(typeof savedSr1Onerror, 'function');

    vr05Rec.dispose();
    assert.equal(sr1.onend, null, 'dispose must detach sr1.onend');
    assert.equal(sr1.onerror, null, 'dispose must detach sr1.onerror');
    assert.equal(sr1.onresult, null, 'dispose must detach sr1.onresult');
    assert.equal(sr1.aborted, true, 'dispose must abort sr1');
    assert.equal(vr05Rec.getMode(), 'idle');

    const vr05s2 = await vr05Rec.start({ preferredChannel: 'browser' });
    assert.equal(vr05s2.ok, true);
    const sr2 = asyncSrInstances[1];
    assert.equal(vr05Rec.getMode(), 'recognizing_browser');

    // Simulate delayed async browser callbacks from stale sr1 while sr2 is active
    savedSr1Onresult({ results: [{ 0: { transcript: 'STALE_SR1' }, isFinal: true }] });
    savedSr1Onerror({ error: 'network' });
    savedSr1Onend();
    assert.equal(vr05Rec.getMode(), 'recognizing_browser', 'stale sr1.onend must NOT clobber active sr2 mode');
    assert.equal(vr05Errors.length, 0, 'stale sr1.onerror must NOT leak to onError');
    assert.deepEqual(vr05Delivered, [], 'stale sr1.onresult must NOT deliver transcript');

    // Now finish sr2 cleanly via stop() + async sr2.onend()
    sr2.onresult({ results: [{ 0: { transcript: '第二轮语音正常' }, isFinal: false }] });
    const vr05StopP = vr05Rec.stop();
    sr2.onend();
    const vr05StopRes = await vr05StopP;
    assert.equal(vr05StopRes.ok, true);
    assert.equal(vr05StopRes.transcript, '第二轮语音正常');
    assert.equal(vr05Rec.getMode(), 'idle');
    vr05Rec.dispose();

    // Scenario I (VR-06): browser -> pending backend getUserMedia() -> stop()
    // MUST cancel pending getUserMedia(), stop late mic tracks, and stay 'idle'
    globalThis.MediaRecorder = HangingMediaRecorder;
    let resolveVr06Mic = null;
    let vr06LateTrackStopped = 0;
    const recordersBeforeVr06 = createdRecorders.length;
    getUserMediaImpl = () =>
      new Promise((resolve) => {
        resolveVr06Mic = resolve;
      });
    const vr06Rec = createVoiceRecorder({ maxDurationMs: 25000 });
    const vr06BrowserStart = await vr06Rec.start({ preferredChannel: 'browser' });
    assert.equal(vr06BrowserStart.ok, true);
    assert.equal(vr06Rec.getMode(), 'recognizing_browser');

    const vr06BackendStartP = vr06Rec.start({ preferredChannel: 'backend' });
    const vr06StopRes = await vr06Rec.stop();
    assert.equal(vr06StopRes.ok, false);
    assert.equal(vr06Rec.getMode(), 'idle');

    resolveVr06Mic({
      getTracks: () => [
        {
          stop() {
            vr06LateTrackStopped += 1;
          }
        }
      ]
    });
    const vr06BackendRes = await vr06BackendStartP;
    assert.equal(vr06BackendRes.ok, false, 'pending backend start after browser->backend->stop() must cancel');
    assert.equal(vr06BackendRes.cancelled, true);
    assert.equal(vr06LateTrackStopped, 1, 'late getUserMedia tracks must be stopped immediately');
    assert.equal(vr06Rec.getMode(), 'idle', 'mode must remain idle after cancelled channel switch');
    assert.equal(createdRecorders.length, recordersBeforeVr06, 'must not construct MediaRecorder after stop()');
    vr06Rec.dispose();
  } finally {
    Object.defineProperty(globalThis, 'navigator', {
      configurable: true,
      writable: true,
      value: prevNav
    });
    globalThis.SpeechRecognition = prevSR;
    globalThis.MediaRecorder = prevMR;
    globalThis.Blob = prevBlob;
  }

  // Contract verification on handsFreeCall & lipSync (read-only modules wired by App.jsx)
  const hf = createHandsFreeCallController({});
  assert.equal(typeof hf.notifyPlaybackStart, 'function');
  assert.equal(typeof hf.notifyPlaybackEnd, 'function');
  assert.equal(typeof hf.dispose, 'function');
  hf.dispose();

  const ls = createLipSyncController({ onViseme: () => {} });
  assert.equal(typeof ls.isSpeaking, 'function');
  assert.equal(typeof ls.enqueueAudio, 'function');
  assert.equal(typeof ls.dispose, 'function');
  ls.dispose();

  return 'voiceRecorder unified facade + legacy methods + handsFreeCall/lipSync contracts verified';
}

async function testT09StaticWiringAndDesignGuards() {
  const appSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/App.jsx'), 'utf8');
  const settingsSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/components/SettingsModal.jsx'), 'utf8');
  const pluginSlotSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/plugins/PluginSlot.jsx'), 'utf8');
  const watchSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/plugins/watchTogetherPlugin.js'), 'utf8');

  // Zero broken wiring patterns in App.jsx
  for (const forbidden of [
    'onVisemes',
    'recognizeAudio(',
    'wsAdapterRef.current?.interrupt',
    'onStatusChange:',
    'url: getSavedWsUrl()',
    "st === 'recording'",
    'readFileAsDataUrl'
  ]) {
    if (forbidden === 'onStatusChange:') {
      // Allow onStatusChange on createAvatarDriverManager, forbid inside createWsBackendAdapter
      const wsBlockMatch = appSrc.match(/createWsBackendAdapter\(\{[\s\S]*?\}\);/);
      assert.ok(wsBlockMatch, 'createWsBackendAdapter block must exist');
      assert.equal(wsBlockMatch[0].includes('onStatusChange:'), false, 'wsAdapter must not pass onStatusChange');
    } else {
      assert.equal(appSrc.includes(forbidden), false, `App.jsx must not contain broken pattern: ${forbidden}`);
    }
  }

  // Required repaired & new wiring symbols in App.jsx
  for (const required of [
    'onViseme:',
    'wsUrl:',
    'onConnectionChange:',
    'sendInterrupt',
    'sendAudioInput',
    'proactiveAbortRef',
    'evaluateProactiveTrigger',
    'resolveModelRoute',
    'workspaceLoadSeqRef'
  ]) {
    assert.ok(appSrc.includes(required), `App.jsx must include ${required}`);
  }
  assert.ok(watchSrc.includes('initialSampleTimer'), 'watchTogetherPlugin.js must track initialSampleTimer');

  // DESIGN.md zero transition-all / transition: all across modified UI files
  for (const [label, content] of [
    ['App.jsx', appSrc],
    ['SettingsModal.jsx', settingsSrc],
    ['PluginSlot.jsx', pluginSlotSrc]
  ]) {
    assert.equal(
      /transition-all|transition\s*:\s*all/i.test(content),
      false,
      `${label} must not use transition-all / transition: all`
    );
  }

  // Strict 4-tier radii in SettingsModal.jsx (no off-tier 8/9/12/14/18/20/28px)
  assert.equal(
    /rounded-\[(8|9|12|14|18|20|28)px\]/.test(settingsSrc),
    false,
    'SettingsModal.jsx must only use 6/10/16/24px semantic radii'
  );

  return 'static runtime wiring & DESIGN.md compliance guards verified';
}

const TESTS = [
  ['T01 Dual-Channel modelAdapter Routing & Storage Hygiene', testT01ModelAdapterRouting],
  ['T02 deepseekText Custom apiUrl, Keyless Ollama & Error Diagnostics', testT02DeepSeekTextCustomEndpointAndDiagnostics],
  ['T03 dreamConsolidator Custom apiUrl & Keyless Ollama Alignment', testT03DreamConsolidatorEndpoints],
  ['T04 archiveCrypto Zero Vision Key Leakage Regression', testT04ArchiveCryptoZeroVisionKeyLeak],
  ['T05 Watch-Together dHash64, Quadrant Luma, 1-Tick Settle & [SKIP]', testT05WatchTogetherVisualChangeAndSettle],
  ['T06 Watch-Together Proactive Gate Matrix & 10-Min Cap', testT06WatchTogetherProactiveGateMatrix],
  ['T07 wsBackend diagnoseWsUrl, checkHealth Fast-Fail, Webhook & H-6', testT07WsBackendDiagnosticsWebhooksAndH6],
  ['T08 voiceRecorder Unified Facade & Runtime Contracts', testT08VoiceRecorderAndRuntimeContracts],
  ['T09 Static Runtime Wiring & DESIGN.md Compliance Guards', testT09StaticWiringAndDesignGuards]
];

let passed = 0;
for (const [name, fn] of TESTS) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    passed += 1;
    console.log(`PASS | ${name} (${Date.now() - t0}ms) -> ${detail}`);
  } catch (err) {
    console.error(`FAIL | ${name} (${Date.now() - t0}ms)`);
    console.error(err);
    process.exit(1);
  }
}

console.log(`\nV4 M1 Routing & Proactive Suite: ${passed}/${TESTS.length} PASSED`);
