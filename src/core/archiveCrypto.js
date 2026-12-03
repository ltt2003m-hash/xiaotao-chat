// Versioned authenticated encryption & offline read-only parser for Xiaotao archives.
// Pure native ES Module compatible with modern browsers and Node 22 (globalThis.crypto.subtle).

import { PERSONA_VERSION } from '../config/persona.js';
import { createId } from './events.js';

export const ENCRYPTED_ARCHIVE_MAGIC = 'XIAOTAO_ENCRYPTED_ARCHIVE';
export const ARCHIVE_CRYPTO_VERSION = 1;
export const DEFAULT_ARCHIVE_SCHEMA_VERSION = 'xiaotao-archive-v1';
export const DEFAULT_PBKDF2_ITERATIONS = 210000;

const MIN_PBKDF2_ITERATIONS = 1000;
const MAX_PBKDF2_ITERATIONS = 5000000;
const SALT_BYTE_LENGTH = 16;
const IV_BYTE_LENGTH = 12;
const GCM_TAG_BITS = 128;
const GCM_TAG_BYTES = GCM_TAG_BITS / 8;

export const SENSITIVE_KEY_PATTERN =
  /(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|auth[_-]?token|id[_-]?token|bearer|token|secret|password|passwd|authorization|credential|private[_-]?key)/i;

export const SENSITIVE_VALUE_PATTERN =
  /(?:(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}|(?<![A-Za-z0-9])Bearer\s+[A-Za-z0-9._~+/=-]{6,}|(?<![A-Za-z0-9])Basic\s+[A-Za-z0-9+/=]{8,})/i;

const BASE64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const BASE64_LOOKUP = (() => {
  const table = new Int16Array(128).fill(-1);
  for (let i = 0; i < BASE64_ALPHABET.length; i += 1) {
    table[BASE64_ALPHABET.charCodeAt(i)] = i;
  }
  return table;
})();

const textEncoder = new TextEncoder();

export class ArchiveCryptoError extends Error {
  constructor(code, message, options = undefined) {
    super(message, options);
    this.name = 'ArchiveCryptoError';
    this.code = code;
  }
}

// ---------------------------------------------------------------------------
// Internal Pure Helpers
// ---------------------------------------------------------------------------

function isPlainObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function deepClone(value) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (typeof globalThis.structuredClone === 'function') {
    try {
      return globalThis.structuredClone(value);
    } catch {
      // Fallback below
    }
  }
  return JSON.parse(JSON.stringify(value));
}

function getWebCrypto() {
  const c = globalThis.crypto;
  if (!c || !c.subtle || typeof c.getRandomValues !== 'function') {
    throw new ArchiveCryptoError(
      'WEBCRYPTO_UNAVAILABLE',
      '当前运行环境不支持 Web Crypto API，无法执行档案加解密'
    );
  }
  return c;
}

export function bytesToBase64(bytes) {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  const len = view.byteLength;
  let out = '';
  let i = 0;

  while (i + 2 < len) {
    const n = (view[i] << 16) | (view[i + 1] << 8) | view[i + 2];
    out +=
      BASE64_ALPHABET[(n >>> 18) & 63] +
      BASE64_ALPHABET[(n >>> 12) & 63] +
      BASE64_ALPHABET[(n >>> 6) & 63] +
      BASE64_ALPHABET[n & 63];
    i += 3;
  }

  const rem = len - i;
  if (rem === 1) {
    const n = view[i] << 16;
    out += BASE64_ALPHABET[(n >>> 18) & 63] + BASE64_ALPHABET[(n >>> 12) & 63] + '==';
  } else if (rem === 2) {
    const n = (view[i] << 16) | (view[i + 1] << 8);
    out +=
      BASE64_ALPHABET[(n >>> 18) & 63] +
      BASE64_ALPHABET[(n >>> 12) & 63] +
      BASE64_ALPHABET[(n >>> 6) & 63] +
      '=';
  }

  return out;
}

export function base64ToBytes(rawBase64, fieldLabel = '密文数据') {
  if (typeof rawBase64 !== 'string' || rawBase64.length === 0) {
    throw new ArchiveCryptoError(
      'CORRUPTED_BASE64',
      `档案${fieldLabel}缺失或为空，文件可能已损坏`
    );
  }
  if (rawBase64.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(rawBase64)) {
    throw new ArchiveCryptoError(
      'CORRUPTED_BASE64',
      `档案${fieldLabel} Base64 编码损坏或文件已被截断`
    );
  }

  const pad = rawBase64.endsWith('==') ? 2 : rawBase64.endsWith('=') ? 1 : 0;
  const outLen = (rawBase64.length / 4) * 3 - pad;
  const out = new Uint8Array(outLen);

  let outIdx = 0;
  for (let i = 0; i < rawBase64.length; i += 4) {
    const c0 = rawBase64.charCodeAt(i);
    const c1 = rawBase64.charCodeAt(i + 1);
    const c2 = rawBase64.charCodeAt(i + 2);
    const c3 = rawBase64.charCodeAt(i + 3);

    const v0 = c0 < 128 ? BASE64_LOOKUP[c0] : -1;
    const v1 = c1 < 128 ? BASE64_LOOKUP[c1] : -1;
    const v2 = c2 === 61 ? 0 : c2 < 128 ? BASE64_LOOKUP[c2] : -1;
    const v3 = c3 === 61 ? 0 : c3 < 128 ? BASE64_LOOKUP[c3] : -1;

    if (v0 < 0 || v1 < 0 || v2 < 0 || v3 < 0) {
      throw new ArchiveCryptoError(
        'CORRUPTED_BASE64',
        `档案${fieldLabel}包含非法 Base64 字符`
      );
    }

    // Reject non-canonical trailing bits in padded Base64 blocks
    if (i + 4 === rawBase64.length) {
      if (pad === 2 && (v1 & 0x0f) !== 0) {
        throw new ArchiveCryptoError(
          'CORRUPTED_BASE64',
          `档案${fieldLabel}末尾校验位异常，文件可能已被篡改`
        );
      }
      if (pad === 1 && (v2 & 0x03) !== 0) {
        throw new ArchiveCryptoError(
          'CORRUPTED_BASE64',
          `档案${fieldLabel}末尾校验位异常，文件可能已被篡改`
        );
      }
    }

    const triple = (v0 << 18) | (v1 << 12) | (v2 << 6) | v3;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 16) & 0xff;
    if (outIdx < outLen) out[outIdx++] = (triple >>> 8) & 0xff;
    if (outIdx < outLen) out[outIdx++] = triple & 0xff;
  }

  return out;
}

async function sha256Hex(bytes) {
  const webCrypto = getWebCrypto();
  const digestBuffer = await webCrypto.subtle.digest('SHA-256', bytes);
  const digestBytes = new Uint8Array(digestBuffer);
  let hex = '';
  for (let i = 0; i < digestBytes.length; i += 1) {
    hex += digestBytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function timingSafeHexEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

function buildAdditionalDataBytes({ magic, cryptoVersion, schemaVersion }) {
  const canonical = JSON.stringify({
    magic: String(magic),
    cryptoVersion: Number(cryptoVersion),
    schemaVersion: String(schemaVersion)
  });
  return textEncoder.encode(canonical);
}

async function deriveAesGcmKey(passphrase, saltBytes, iterations, usages) {
  const webCrypto = getWebCrypto();
  const baseKey = await webCrypto.subtle.importKey(
    'raw',
    textEncoder.encode(passphrase),
    'PBKDF2',
    false,
    ['deriveKey']
  );

  return webCrypto.subtle.deriveKey(
    {
      name: 'PBKDF2',
      salt: saltBytes,
      iterations,
      hash: 'SHA-256'
    },
    baseKey,
    {
      name: 'AES-GCM',
      length: 256
    },
    false,
    usages
  );
}

// ---------------------------------------------------------------------------
// Zero-Credential Sanitization & Deep Payload Leak Scanner
// ---------------------------------------------------------------------------

export function stripSensitiveData(value, { stripSensitiveValues = false } = {}) {
  if (value === null || value === undefined || typeof value !== 'object') {
    return value;
  }
  if (Array.isArray(value)) {
    const cleanArr = [];
    for (const item of value) {
      if (stripSensitiveValues && typeof item === 'string' && SENSITIVE_VALUE_PATTERN.test(item)) {
        continue;
      }
      cleanArr.push(stripSensitiveData(item, { stripSensitiveValues }));
    }
    return cleanArr;
  }
  if (!isPlainObject(value)) {
    return deepClone(value);
  }
  const cleanObj = {};
  for (const [key, val] of Object.entries(value)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      continue;
    }
    if (stripSensitiveValues && typeof val === 'string' && SENSITIVE_VALUE_PATTERN.test(val)) {
      continue;
    }
    cleanObj[key] = stripSensitiveData(val, { stripSensitiveValues });
  }
  return cleanObj;
}

export function scanSensitiveLeak(value, prefix = '') {
  if (value === null || value === undefined) {
    return null;
  }
  if (typeof value === 'string') {
    if (SENSITIVE_VALUE_PATTERN.test(value)) {
      return {
        reason: 'sensitive_value',
        path: prefix || '<root>'
      };
    }
    return null;
  }
  if (typeof value !== 'object') {
    return null;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const hit = scanSensitiveLeak(value[i], `${prefix}[${i}]`);
      if (hit) return hit;
    }
    return null;
  }
  for (const [key, val] of Object.entries(value)) {
    const path = prefix ? `${prefix}.${key}` : key;
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      return {
        reason: 'sensitive_key',
        path
      };
    }
    const nested = scanSensitiveLeak(val, path);
    if (nested) return nested;
  }
  return null;
}

export function assertNoSensitiveLeak(payload, stageLabel = '导出') {
  const hit = scanSensitiveLeak(payload);
  if (hit) {
    const detail = hit.reason === 'sensitive_key' ? `敏感字段 "${hit.path}"` : `疑似密钥令牌值 "${hit.path}"`;
    throw new ArchiveCryptoError(
      'SENSITIVE_DATA_DETECTED',
      `档案${stageLabel}已阻断：检测到残留的${detail}（严禁包含 API Key 或凭据）`
    );
  }
}

// ---------------------------------------------------------------------------
// Schema Normalization for Plain Archive Payloads
// ---------------------------------------------------------------------------

function normalizeTags(tags) {
  if (!Array.isArray(tags)) return [];
  const seen = new Set();
  const result = [];
  for (const raw of tags) {
    if (typeof raw !== 'string') continue;
    const cleaned = raw.trim();
    if (!cleaned || seen.has(cleaned)) continue;
    seen.add(cleaned);
    result.push(cleaned);
  }
  return result;
}

function validatePlainArchiveStructure(
  parsed,
  { supportedSchemaVersions = [DEFAULT_ARCHIVE_SCHEMA_VERSION] } = {}
) {
  if (!isPlainObject(parsed)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案格式无效：档案主体必须是 JSON 对象'
    );
  }

  if (parsed.magic !== undefined) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案格式冲突：未解密的信封不能直接作为明文档案解析'
    );
  }

  if (
    typeof parsed.schemaVersion !== 'string' ||
    !supportedSchemaVersions.includes(parsed.schemaVersion)
  ) {
    throw new ArchiveCryptoError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `不支持的档案版本（期望 "${supportedSchemaVersions.join(', ')}"，实际为 "${String(parsed.schemaVersion ?? '')}"）`
    );
  }

  if (!Array.isArray(parsed.confirmedMemories)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案结构损坏：缺少有效的已确认记忆列表（confirmedMemories）'
    );
  }

  if (!Array.isArray(parsed.storyJournal)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案结构损坏：缺少有效的剧情手账列表（storyJournal）'
    );
  }

  if (parsed.history !== undefined && !Array.isArray(parsed.history)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案结构损坏：历史对话字段（history）必须是数组'
    );
  }

  if (
    parsed.sceneSnapshot !== undefined &&
    parsed.sceneSnapshot !== null &&
    !isPlainObject(parsed.sceneSnapshot)
  ) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案结构损坏：场景快照字段（sceneSnapshot）必须是对象或 null'
    );
  }

  const now = Date.now();
  const seenMemIds = new Set();
  const confirmedMemories = [];
  for (let i = 0; i < parsed.confirmedMemories.length; i += 1) {
    const item = parsed.confirmedMemories[i];
    if (!isPlainObject(item) || typeof item.text !== 'string' || !item.text.trim()) {
      throw new ArchiveCryptoError(
        'MALFORMED_ARCHIVE',
        `档案结构损坏：confirmedMemories[${i}] 缺少非空文本`
      );
    }
    if (item.tags !== undefined && !Array.isArray(item.tags)) {
      throw new ArchiveCryptoError(
        'MALFORMED_ARCHIVE',
        `档案结构损坏：confirmedMemories[${i}].tags 必须是数组`
      );
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId('mem');
    if (seenMemIds.has(id)) id = createId('mem');
    seenMemIds.add(id);

    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now;
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : createdAt;
    const deleted = Boolean(item.deleted);

    confirmedMemories.push({
      id,
      text: item.text.trim(),
      tags: normalizeTags(item.tags || []),
      sourceTurnId: item.sourceTurnId ?? null,
      deleted,
      deletedAt: deleted
        ? (typeof item.deletedAt === 'number' && Number.isFinite(item.deletedAt) ? item.deletedAt : updatedAt)
        : null,
      createdAt,
      updatedAt
    });
  }

  const seenJournalIds = new Set();
  const storyJournal = [];
  for (let i = 0; i < parsed.storyJournal.length; i += 1) {
    const item = parsed.storyJournal[i];
    if (!isPlainObject(item) || typeof item.text !== 'string' || !item.text.trim()) {
      throw new ArchiveCryptoError(
        'MALFORMED_ARCHIVE',
        `档案结构损坏：storyJournal[${i}] 缺少非空文本`
      );
    }
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : createId('jrn');
    if (seenJournalIds.has(id)) id = createId('jrn');
    seenJournalIds.add(id);

    const createdAt =
      typeof item.createdAt === 'number' && Number.isFinite(item.createdAt) ? item.createdAt : now;
    const updatedAt =
      typeof item.updatedAt === 'number' && Number.isFinite(item.updatedAt)
        ? item.updatedAt
        : createdAt;

    storyJournal.push({
      id,
      text: item.text.trim(),
      turnId: item.turnId ?? null,
      createdAt,
      updatedAt
    });
  }

  const history = [];
  if (Array.isArray(parsed.history)) {
    for (let i = 0; i < parsed.history.length; i += 1) {
      const msg = parsed.history[i];
      if (
        !isPlainObject(msg) ||
        (msg.role !== 'user' && msg.role !== 'assistant') ||
        typeof msg.content !== 'string'
      ) {
        throw new ArchiveCryptoError(
          'MALFORMED_ARCHIVE',
          `档案结构损坏：history[${i}] 必须包含合法 role 与字符串 content`
        );
      }
      const cleanMsg = {
        role: msg.role,
        content: msg.content
      };
      if (typeof msg.id === 'string' && msg.id.trim()) {
        cleanMsg.id = msg.id.trim();
      }
      if (typeof msg.ts === 'number' && Number.isFinite(msg.ts)) {
        cleanMsg.ts = msg.ts;
      }
      history.push(cleanMsg);
    }
  }

  const sceneSnapshot =
    parsed.sceneSnapshot === undefined || parsed.sceneSnapshot === null
      ? null
      : stripSensitiveData(parsed.sceneSnapshot, { stripSensitiveValues: true });

  return {
    schemaVersion: parsed.schemaVersion,
    personaVersion: typeof parsed.personaVersion === 'string' ? parsed.personaVersion : PERSONA_VERSION,
    exportedAt: typeof parsed.exportedAt === 'string' ? parsed.exportedAt : new Date().toISOString(),
    confirmedMemories,
    storyJournal,
    history,
    sceneSnapshot
  };
}

// ---------------------------------------------------------------------------
// Envelope Inspection & Public Crypto APIs
// ---------------------------------------------------------------------------

function parseRawJsonOrObject(rawInput) {
  if (rawInput === null || rawInput === undefined) {
    throw new ArchiveCryptoError('EMPTY_ARCHIVE', '档案内容为空，请选择有效的档案文件');
  }

  if (typeof rawInput === 'string') {
    if (!rawInput.trim()) {
      throw new ArchiveCryptoError('EMPTY_ARCHIVE', '档案文件为空白内容，无法解析');
    }
    let parsed;
    try {
      parsed = JSON.parse(rawInput);
    } catch {
      throw new ArchiveCryptoError(
        'INVALID_JSON',
        '档案 JSON 格式损坏或文件已被截断，无法解析'
      );
    }
    if (!isPlainObject(parsed)) {
      throw new ArchiveCryptoError(
        'MALFORMED_ARCHIVE',
        '档案内容格式无效：根节点必须是 JSON 对象'
      );
    }
    return parsed;
  }

  if (!isPlainObject(rawInput)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '档案内容格式无效：根节点必须是 JSON 对象'
    );
  }

  return rawInput;
}

export function isEncryptedArchive(rawInput) {
  if (rawInput === null || rawInput === undefined) return false;
  if (typeof rawInput === 'string') {
    const trimmed = rawInput.trim();
    if (!trimmed.startsWith('{')) return false;
    try {
      const parsed = JSON.parse(trimmed);
      return isPlainObject(parsed) && parsed.magic === ENCRYPTED_ARCHIVE_MAGIC;
    } catch {
      return false;
    }
  }
  return isPlainObject(rawInput) && rawInput.magic === ENCRYPTED_ARCHIVE_MAGIC;
}

export function inspectArchiveEnvelope(
  rawInput,
  {
    supportedCryptoVersions = [ARCHIVE_CRYPTO_VERSION],
    supportedSchemaVersions = [DEFAULT_ARCHIVE_SCHEMA_VERSION]
  } = {}
) {
  const envelope = parseRawJsonOrObject(rawInput);

  if (envelope.magic !== ENCRYPTED_ARCHIVE_MAGIC) {
    throw new ArchiveCryptoError(
      'BAD_MAGIC',
      `档案标识不匹配：不是有效的小涛加密档案（magic="${String(envelope.magic ?? '')}"）`
    );
  }

  if (
    typeof envelope.cryptoVersion !== 'number' ||
    !Number.isInteger(envelope.cryptoVersion) ||
    !supportedCryptoVersions.includes(envelope.cryptoVersion)
  ) {
    throw new ArchiveCryptoError(
      'UNSUPPORTED_CRYPTO_VERSION',
      `不支持的加密信封版本（cryptoVersion=${String(envelope.cryptoVersion)}），请更新应用版本后再试`
    );
  }

  if (
    typeof envelope.schemaVersion !== 'string' ||
    !supportedSchemaVersions.includes(envelope.schemaVersion)
  ) {
    throw new ArchiveCryptoError(
      'UNSUPPORTED_SCHEMA_VERSION',
      `不支持的数据档案版本（schemaVersion="${String(envelope.schemaVersion ?? '')}"）`
    );
  }

  if (!isPlainObject(envelope.kdf)) {
    throw new ArchiveCryptoError('INVALID_ENVELOPE', '加密档案缺少密钥派生参数（kdf）');
  }
  if (envelope.kdf.algorithm !== 'PBKDF2' || envelope.kdf.hash !== 'SHA-256') {
    throw new ArchiveCryptoError(
      'INVALID_KDF_PARAMS',
      `不支持的密钥派生算法（${String(envelope.kdf.algorithm)} / ${String(envelope.kdf.hash)}）`
    );
  }
  const iterations = envelope.kdf.iterations;
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new ArchiveCryptoError(
      'INVALID_KDF_PARAMS',
      `密钥派生迭代次数异常（iterations=${String(iterations)}）`
    );
  }
  const saltBytes = base64ToBytes(envelope.kdf.salt, '盐值(salt)');
  if (saltBytes.byteLength !== SALT_BYTE_LENGTH) {
    throw new ArchiveCryptoError(
      'CORRUPTED_BASE64',
      `档案盐值（salt）长度损坏或被截断（期望 ${SALT_BYTE_LENGTH} 字节，实际 ${saltBytes.byteLength} 字节）`
    );
  }

  if (!isPlainObject(envelope.cipher)) {
    throw new ArchiveCryptoError('INVALID_ENVELOPE', '加密档案缺少加密算法参数（cipher）');
  }
  if (envelope.cipher.algorithm !== 'AES-256-GCM' && envelope.cipher.algorithm !== 'AES-GCM') {
    throw new ArchiveCryptoError(
      'INVALID_ENVELOPE',
      `不支持的对称加密算法（${String(envelope.cipher.algorithm)}）`
    );
  }
  if (envelope.cipher.tagLength !== GCM_TAG_BITS) {
    throw new ArchiveCryptoError(
      'INVALID_ENVELOPE',
      `不支持的认证标签长度（tagLength=${String(envelope.cipher.tagLength)}）`
    );
  }
  const ivBytes = base64ToBytes(envelope.cipher.iv, '初始向量(iv)');
  if (ivBytes.byteLength !== IV_BYTE_LENGTH) {
    throw new ArchiveCryptoError(
      'CORRUPTED_BASE64',
      `档案初始向量（iv）长度损坏或被截断（期望 ${IV_BYTE_LENGTH} 字节，实际 ${ivBytes.byteLength} 字节）`
    );
  }

  if (
    typeof envelope.payloadSha256 !== 'string' ||
    !/^[0-9a-fA-F]{64}$/.test(envelope.payloadSha256)
  ) {
    throw new ArchiveCryptoError(
      'INVALID_ENVELOPE',
      '加密档案缺少有效的明文完整性摘要（payloadSha256）'
    );
  }

  const ciphertextBytes = base64ToBytes(envelope.ciphertext, '密文(ciphertext)');
  if (ciphertextBytes.byteLength < GCM_TAG_BYTES + 2) {
    throw new ArchiveCryptoError(
      'CORRUPTED_BASE64',
      '档案密文长度过短或已被截断，无法解密恢复'
    );
  }

  return {
    envelope,
    saltBytes,
    ivBytes,
    ciphertextBytes,
    iterations
  };
}

export async function encryptArchivePayload(plainArchive, passphrase, options = {}) {
  if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
    throw new ArchiveCryptoError('PASSPHRASE_REQUIRED', '请设置非空的档案加密口令');
  }

  if (!isPlainObject(plainArchive)) {
    throw new ArchiveCryptoError('MALFORMED_ARCHIVE', '待加密的档案数据必须是对象');
  }

  // Scan before any serialization/encryption: block immediately if any credential leaked through
  assertNoSensitiveLeak(plainArchive, '加密导出');

  const validated = validatePlainArchiveStructure(plainArchive, {
    supportedSchemaVersions: options.supportedSchemaVersions || [DEFAULT_ARCHIVE_SCHEMA_VERSION]
  });
  assertNoSensitiveLeak(validated, '加密导出');

  const iterations = options.iterations ?? DEFAULT_PBKDF2_ITERATIONS;
  if (
    !Number.isSafeInteger(iterations) ||
    iterations < MIN_PBKDF2_ITERATIONS ||
    iterations > MAX_PBKDF2_ITERATIONS
  ) {
    throw new ArchiveCryptoError(
      'INVALID_KDF_PARAMS',
      `加密迭代次数必须在 ${MIN_PBKDF2_ITERATIONS} 到 ${MAX_PBKDF2_ITERATIONS} 之间`
    );
  }

  const webCrypto = getWebCrypto();
  const saltBytes = webCrypto.getRandomValues(new Uint8Array(SALT_BYTE_LENGTH));
  const ivBytes = webCrypto.getRandomValues(new Uint8Array(IV_BYTE_LENGTH));

  const plainJson = JSON.stringify(validated);
  const plainBytes = textEncoder.encode(plainJson);
  const payloadSha256 = await sha256Hex(plainBytes);

  const schemaVersion = validated.schemaVersion;
  const additionalData = buildAdditionalDataBytes({
    magic: ENCRYPTED_ARCHIVE_MAGIC,
    cryptoVersion: ARCHIVE_CRYPTO_VERSION,
    schemaVersion
  });

  const aesKey = await deriveAesGcmKey(passphrase, saltBytes, iterations, ['encrypt']);
  const cipherBuffer = await webCrypto.subtle.encrypt(
    {
      name: 'AES-GCM',
      iv: ivBytes,
      additionalData,
      tagLength: GCM_TAG_BITS
    },
    aesKey,
    plainBytes
  );

  const envelope = {
    magic: ENCRYPTED_ARCHIVE_MAGIC,
    cryptoVersion: ARCHIVE_CRYPTO_VERSION,
    schemaVersion,
    exportedAt: validated.exportedAt || new Date().toISOString(),
    kdf: {
      algorithm: 'PBKDF2',
      hash: 'SHA-256',
      iterations,
      salt: bytesToBase64(saltBytes)
    },
    cipher: {
      algorithm: 'AES-256-GCM',
      iv: bytesToBase64(ivBytes),
      tagLength: GCM_TAG_BITS
    },
    payloadSha256,
    ciphertext: bytesToBase64(new Uint8Array(cipherBuffer))
  };

  assertNoSensitiveLeak(envelope, '加密信封生成');
  return envelope;
}

export async function decryptArchivePayload(rawInput, passphrase, options = {}) {
  const {
    envelope,
    saltBytes,
    ivBytes,
    ciphertextBytes,
    iterations
  } = inspectArchiveEnvelope(rawInput, options);

  if (typeof passphrase !== 'string' || passphrase.trim().length === 0) {
    throw new ArchiveCryptoError('PASSPHRASE_REQUIRED', '该档案已加密，请输入解密口令');
  }

  const webCrypto = getWebCrypto();
  const aesKey = await deriveAesGcmKey(passphrase, saltBytes, iterations, ['decrypt']);
  const additionalData = buildAdditionalDataBytes({
    magic: envelope.magic,
    cryptoVersion: envelope.cryptoVersion,
    schemaVersion: envelope.schemaVersion
  });

  let plainBuffer;
  try {
    plainBuffer = await webCrypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: ivBytes,
        additionalData,
        tagLength: GCM_TAG_BITS
      },
      aesKey,
      ciphertextBytes
    );
  } catch (err) {
    throw new ArchiveCryptoError(
      'DECRYPT_AUTH_FAILED',
      '解密失败：口令不正确，或档案密文与头部校验信息已被截断、篡改',
      { cause: err }
    );
  }

  const plainBytes = new Uint8Array(plainBuffer);
  const computedSha256 = await sha256Hex(plainBytes);
  if (!timingSafeHexEqual(computedSha256, envelope.payloadSha256.toLowerCase())) {
    throw new ArchiveCryptoError(
      'INTEGRITY_MISMATCH',
      '档案完整性校验失败：解密后的内容摘要与头部记录不一致'
    );
  }

  let plainText;
  try {
    plainText = new TextDecoder('utf-8', { fatal: true }).decode(plainBytes);
  } catch (err) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '解密后的档案文本不是有效的 UTF-8 编码',
      { cause: err }
    );
  }

  let decodedObj;
  try {
    decodedObj = JSON.parse(plainText);
  } catch (err) {
    throw new ArchiveCryptoError(
      'INVALID_JSON',
      '解密后的档案内部 JSON 已损坏',
      { cause: err }
    );
  }

  if (!isPlainObject(decodedObj)) {
    throw new ArchiveCryptoError(
      'MALFORMED_ARCHIVE',
      '解密后的档案内部载荷必须是 JSON 对象'
    );
  }

  if (decodedObj.schemaVersion !== envelope.schemaVersion) {
    throw new ArchiveCryptoError(
      'INTEGRITY_MISMATCH',
      '档案完整性异常：内层与外层 schemaVersion 不一致'
    );
  }

  // Scan decrypted payload BEFORE cleaning/accepting so embedded secrets are caught
  assertNoSensitiveLeak(decodedObj, '解密导入');

  return validatePlainArchiveStructure(decodedObj, {
    supportedSchemaVersions: options.supportedSchemaVersions || [DEFAULT_ARCHIVE_SCHEMA_VERSION]
  });
}

export function createArchiveEncryptor(passphrase, options = {}) {
  return async function archiveEncryptor(plainArchive) {
    return encryptArchivePayload(plainArchive, passphrase, options);
  };
}

export function createArchiveDecryptor(passphrase, options = {}) {
  return async function archiveDecryptor(rawInput) {
    return decryptArchivePayload(rawInput, passphrase, options);
  };
}

export async function parseArchiveForOfflinePreview(rawInput, { passphrase = '' } = {}) {
  const parsed = parseRawJsonOrObject(rawInput);

  if (parsed.magic !== undefined) {
    const decrypted = await decryptArchivePayload(parsed, passphrase);
    return {
      encrypted: true,
      schemaVersion: decrypted.schemaVersion,
      personaVersion: decrypted.personaVersion,
      history: decrypted.history,
      confirmedMemories: decrypted.confirmedMemories.filter((m) => !m.deleted),
      storyJournal: decrypted.storyJournal,
      sceneSnapshot: decrypted.sceneSnapshot
    };
  }

  const validated = validatePlainArchiveStructure(parsed);
  assertNoSensitiveLeak(validated, '离线预览');

  return {
    encrypted: false,
    schemaVersion: validated.schemaVersion,
    personaVersion: validated.personaVersion,
    history: validated.history,
    confirmedMemories: validated.confirmedMemories.filter((m) => !m.deleted),
    storyJournal: validated.storyJournal,
    sceneSnapshot: validated.sceneSnapshot
  };
}
