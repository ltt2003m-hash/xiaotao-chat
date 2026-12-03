#!/usr/bin/env node
// H1 Versioned Encrypted Archive Hardening & 10-Case Adversarial Stress Suite (Node 22 native ESM).
// Usage: node tests/archive.test.mjs

import assert from 'node:assert/strict';

import { PERSONA_VERSION } from '../src/config/persona.js';
import { SCENE_ID, cloneInitialSceneState } from '../src/config/scenes.js';
import {
  ARCHIVE_SCHEMA_VERSION,
  createMemoryStore
} from '../src/core/memoryStore.js';
import {
  ARCHIVE_CRYPTO_VERSION,
  ArchiveCryptoError,
  DEFAULT_PBKDF2_ITERATIONS,
  ENCRYPTED_ARCHIVE_MAGIC,
  base64ToBytes,
  bytesToBase64,
  createArchiveDecryptor,
  createArchiveEncryptor,
  decryptArchivePayload,
  encryptArchivePayload,
  isEncryptedArchive,
  parseArchiveForOfflinePreview,
  scanSensitiveLeak
} from '../src/core/archiveCrypto.js';
import {
  clearApiKey,
  getApiKey,
  setApiKey
} from '../src/adapters/modelAdapter.js';
import { createDiagnostics } from '../src/runtime/diagnostics.js';

const CJK_CHAR_RE = /[\u4e00-\u9fff]/;

function assertChineseErrorMessage(err, contextLabel = '') {
  assert.ok(err instanceof Error, `${contextLabel}: expected an Error instance`);
  assert.ok(
    typeof err.message === 'string' && err.message.trim().length > 0,
    `${contextLabel}: error message must be non-empty`
  );
  assert.ok(
    CJK_CHAR_RE.test(err.message),
    `${contextLabel}: expected Chinese error message, got "${err.message}"`
  );
}

async function seedGuardianTargetStore(channelName) {
  const diagnostics = createDiagnostics({ maxEvents: 200 });
  const store = createMemoryStore({ channelName, diagnostics });
  await store.init();

  const mem1 = await store.addConfirmedMemory({
    text: '原有本机记忆：胃寒不喝冰豆浆，早餐要热腾腾的小米粥',
    tags: ['本机基线', '早餐'],
    sourceTurnId: 1
  });
  const mem2 = await store.addConfirmedMemory({
    text: '原有本机记忆：雨天出门习惯带深色长柄伞',
    tags: ['本机基线', '出行'],
    sourceTurnId: 2
  });
  const jrn1 = await store.addJournalEntry({
    text: '原有本机手账：清晨六点半起床熬粥，怕吵醒她特意把厨房门掩上了。',
    turnId: 1
  });

  const baselineScene = {
    ...cloneInitialSceneState(),
    pose: 'idle',
    nightAmbience: true,
    draftWatchEnabled: true
  };
  const baselineHistory = [
    { id: 'base_u1', role: 'user', content: '今早有点降温了。', ts: 1733100001000 },
    { id: 'base_a1', role: 'assistant', content: '“小米粥温在锅里了，趁热喝完再出门。”', ts: 1733100002000 }
  ];
  const saveRes = await store.saveSession({
    sessionId: 'default',
    messages: baselineHistory,
    sceneSnapshot: baselineScene
  });
  assert.equal(saveRes.ok, true);

  const snapshotBefore = {
    session: await store.getSession('default'),
    memories: await store.listConfirmedMemories({ includeDeleted: true }),
    journal: await store.listJournalEntries(),
    recallPorridge: await store.queryRelevantMemories('小米粥'),
    recallUmbrella: await store.queryRelevantMemories('长柄伞')
  };

  async function assertStoreCompletelyIntact(stepLabel) {
    const sessionAfter = await store.getSession('default');
    const memoriesAfter = await store.listConfirmedMemories({ includeDeleted: true });
    const journalAfter = await store.listJournalEntries();
    const recallPorridgeAfter = await store.queryRelevantMemories('小米粥');
    const recallUmbrellaAfter = await store.queryRelevantMemories('长柄伞');

    assert.deepEqual(
      sessionAfter,
      snapshotBefore.session,
      `${stepLabel}: existing session & revision must remain 100% untouched`
    );
    assert.deepEqual(
      memoriesAfter,
      snapshotBefore.memories,
      `${stepLabel}: existing confirmedMemories must remain 100% untouched`
    );
    assert.deepEqual(
      journalAfter,
      snapshotBefore.journal,
      `${stepLabel}: existing storyJournal must remain 100% untouched`
    );
    assert.deepEqual(
      recallPorridgeAfter,
      snapshotBefore.recallPorridge,
      `${stepLabel}: derived_index recall (小米粥) must remain 100% untouched`
    );
    assert.deepEqual(
      recallUmbrellaAfter,
      snapshotBefore.recallUmbrella,
      `${stepLabel}: derived_index recall (长柄伞) must remain 100% untouched`
    );
    assert.equal(mem1.id, memoriesAfter.find((m) => m.id === mem1.id)?.id);
    assert.equal(mem2.id, memoriesAfter.find((m) => m.id === mem2.id)?.id);
    assert.equal(jrn1.id, journalAfter[0]?.id);
  }

  return { store, assertStoreCompletelyIntact };
}

async function buildSampleEncryptedArchive(passphrase = 'Xiaotao-RainyNight-2026!暖灯') {
  const sourceStore = createMemoryStore({ channelName: 'h1_sample_src' });
  await sourceStore.init();

  try {
    const m1 = await sourceStore.addConfirmedMemory({
      text: '对花生和芒果过敏，甜汤里只放红枣桂圆',
      tags: ['忌口', '甜汤'],
      sourceTurnId: 1
    });
    const m2 = await sourceStore.addConfirmedMemory({
      text: '加班超过十点回家，玄关要留暖黄夜灯并提前烘热棉拖鞋',
      tags: ['作息', '雨夜习惯'],
      sourceTurnId: 3
    });
    const j1 = await sourceStore.addJournalEntry({
      text: '听见楼道脚步声就抓起干毛巾冲到门边，嘴上逞威风心里软成一滩水。',
      turnId: 1
    });
    const j2 = await sourceStore.addJournalEntry({
      text: '看她喝完排骨汤连汤碗底都见了，偷偷在围裙上擦了擦手笑出声。',
      turnId: 3
    });

    const sceneSnapshot = {
      ...cloneInitialSceneState(),
      pose: 'soft',
      nightAmbience: true,
      draftWatchEnabled: false,
      turnCounter: 3
    };
    const history = [
      { id: 'h1', role: 'user', content: '雨太大了，公交晚点才到家。', ts: 1733200001000 },
      { id: 'h2', role: 'assistant', content: '“大胆！淋成这样也不让我去地铁口接，快把湿外套脱了擦干！”', ts: 1733200002000 },
      { id: 'h3', role: 'user', content: '今天开会受了点气，好累呀。', ts: 1733200003000 },
      { id: 'h4', role: 'assistant', content: '“别难过了，我是为你存在的。先喝口热排骨汤，天大的事有我顶着。”', ts: 1733200004000 }
    ];

    await sourceStore.saveSession({
      sessionId: 'default',
      messages: history,
      sceneSnapshot
    });

    const envelope = await sourceStore.exportArchive({
      sessionId: 'default',
      includeHistory: true,
      encryptor: createArchiveEncryptor(passphrase)
    });

    return {
      passphrase,
      envelope,
      encryptedJson: JSON.stringify(envelope, null, 2),
      expected: {
        memories: [m2, m1],
        journal: [j1, j2],
        history,
        sceneSnapshot
      }
    };
  } finally {
    await sourceStore.close();
  }
}

// ---------------------------------------------------------------------------
// 1. case_01_encrypted_export_and_valid_import
// ---------------------------------------------------------------------------
async function case_01_encrypted_export_and_valid_import() {
  const sample = await buildSampleEncryptedArchive('RainyHome#Passphrase#01');
  const { envelope, encryptedJson, passphrase, expected } = sample;

  // Verify cryptographic envelope format & security metadata
  assert.equal(isEncryptedArchive(envelope), true);
  assert.equal(isEncryptedArchive(encryptedJson), true);
  assert.equal(envelope.magic, ENCRYPTED_ARCHIVE_MAGIC);
  assert.equal(envelope.cryptoVersion, ARCHIVE_CRYPTO_VERSION);
  assert.equal(envelope.schemaVersion, ARCHIVE_SCHEMA_VERSION);
  assert.equal(envelope.kdf.algorithm, 'PBKDF2');
  assert.equal(envelope.kdf.hash, 'SHA-256');
  assert.equal(envelope.kdf.iterations, DEFAULT_PBKDF2_ITERATIONS);
  assert.equal(base64ToBytes(envelope.kdf.salt).byteLength, 16);
  assert.equal(envelope.cipher.algorithm, 'AES-256-GCM');
  assert.equal(envelope.cipher.tagLength, 128);
  assert.equal(base64ToBytes(envelope.cipher.iv).byteLength, 12);
  assert.match(envelope.payloadSha256, /^[0-9a-f]{64}$/);
  assert.ok(typeof envelope.exportedAt === 'string' && envelope.exportedAt.length >= 20);

  // Verify zero plaintext leakage in ciphertext envelope
  assert.ok(!encryptedJson.includes('花生和芒果过敏'), 'Encrypted JSON must not expose memory plaintext');
  assert.ok(!encryptedJson.includes('听见楼道脚步声'), 'Encrypted JSON must not expose journal plaintext');
  assert.ok(!encryptedJson.includes('公交晚点才到家'), 'Encrypted JSON must not expose chat history plaintext');

  // Import into brand-new store & verify 100% restoration
  const targetStore = createMemoryStore({ channelName: 'h1_case_01_target' });
  await targetStore.init();
  try {
    const importRes = await targetStore.importArchive(encryptedJson, {
      sessionId: 'default',
      decryptor: createArchiveDecryptor(passphrase)
    });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.schemaVersion, ARCHIVE_SCHEMA_VERSION);
    assert.equal(importRes.counts.confirmedMemories, 2);
    assert.equal(importRes.counts.storyJournal, 2);
    assert.equal(importRes.counts.history, 4);

    const restoredSession = await targetStore.getSession('default');
    assert.ok(restoredSession);
    assert.deepEqual(restoredSession.messages, expected.history);
    assert.equal(restoredSession.sceneSnapshot.sceneId, SCENE_ID);
    assert.equal(restoredSession.sceneSnapshot.pose, 'soft');
    assert.equal(restoredSession.sceneSnapshot.nightAmbience, true);
    assert.equal(restoredSession.sceneSnapshot.draftWatchEnabled, false);
    assert.equal(restoredSession.sceneSnapshot.turnCounter, 3);

    const restoredMemories = await targetStore.listConfirmedMemories();
    assert.equal(restoredMemories.length, 2);
    assert.deepEqual(
      restoredMemories.map((m) => m.text).sort(),
      expected.memories.map((m) => m.text).sort()
    );

    const restoredJournal = await targetStore.listJournalEntries();
    assert.equal(restoredJournal.length, 2);
    assert.deepEqual(
      restoredJournal.map((j) => j.text),
      expected.journal.map((j) => j.text)
    );

    // Derived search index 100% rebuilt & functional
    const hitAllergy = await targetStore.queryRelevantMemories('花生芒果');
    assert.equal(hitAllergy.length, 1);
    assert.ok(hitAllergy[0].text.includes('花生和芒果过敏'));

    const hitTag = await targetStore.queryRelevantMemories('雨夜习惯');
    assert.equal(hitTag.length, 1);
    assert.ok(hitTag[0].text.includes('烘热棉拖鞋'));

    const hitAll = await targetStore.queryRelevantMemories('');
    assert.equal(hitAll.length, 2);

    return `kdf=${envelope.kdf.iterations}, cipherBytes=${base64ToBytes(envelope.ciphertext).byteLength}, restored=4msgs/2mems/2jrns`;
  } finally {
    await targetStore.close();
  }
}

// ---------------------------------------------------------------------------
// 2. case_02_wrong_password_atomic_reject
// ---------------------------------------------------------------------------
async function case_02_wrong_password_atomic_reject() {
  const { encryptedJson } = await buildSampleEncryptedArchive('Correct-Passphrase-8899');
  const { store, assertStoreCompletelyIntact } = await seedGuardianTargetStore('h1_case_02');

  try {
    // 2a. Wrong password
    let wrongPassErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(encryptedJson, {
          decryptor: createArchiveDecryptor('Wrong-Passphrase-0000')
        });
      },
      (err) => {
        wrongPassErr = err;
        return true;
      }
    );
    assert.ok(wrongPassErr instanceof ArchiveCryptoError);
    assert.equal(wrongPassErr.code, 'DECRYPT_AUTH_FAILED');
    assertChineseErrorMessage(wrongPassErr, 'wrong passphrase');
    await assertStoreCompletelyIntact('after wrong passphrase');

    // 2b. Empty password
    let emptyPassErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(encryptedJson, {
          decryptor: createArchiveDecryptor('   ')
        });
      },
      (err) => {
        emptyPassErr = err;
        return true;
      }
    );
    assert.ok(emptyPassErr instanceof ArchiveCryptoError);
    assert.equal(emptyPassErr.code, 'PASSPHRASE_REQUIRED');
    assertChineseErrorMessage(emptyPassErr, 'empty passphrase');
    await assertStoreCompletelyIntact('after empty passphrase');

    // 2c. Encrypted envelope passed to importArchive without decryptor
    let missingDecryptorErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(encryptedJson);
      },
      (err) => {
        missingDecryptorErr = err;
        return true;
      }
    );
    assertChineseErrorMessage(missingDecryptorErr, 'missing decryptor');
    assert.match(missingDecryptorErr.message, /加密|口令/);
    await assertStoreCompletelyIntact('after missing decryptor');

    return `rejected=[${wrongPassErr.code}, ${emptyPassErr.code}, NO_DECRYPTOR], store=100% intact`;
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 3. case_03_truncated_file_atomic_reject
// ---------------------------------------------------------------------------
async function case_03_truncated_file_atomic_reject() {
  const { envelope, encryptedJson, passphrase } = await buildSampleEncryptedArchive('Truncate-Guard-2026');
  const { store, assertStoreCompletelyIntact } = await seedGuardianTargetStore('h1_case_03');

  try {
    // 3a. Half-truncated JSON string
    const halfTruncatedJson = encryptedJson.slice(0, Math.floor(encryptedJson.length / 2));
    let jsonTruncErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(halfTruncatedJson, {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        jsonTruncErr = err;
        return true;
      }
    );
    assert.ok(jsonTruncErr instanceof ArchiveCryptoError);
    assert.equal(jsonTruncErr.code, 'INVALID_JSON');
    assertChineseErrorMessage(jsonTruncErr, 'half-truncated JSON');
    await assertStoreCompletelyIntact('after half-truncated JSON');

    // 3b. Ciphertext Base64 non-4-multiple truncation (broken Base64 framing)
    const brokenB64Envelope = {
      ...envelope,
      ciphertext: envelope.ciphertext.slice(0, 37)
    };
    let b64TruncErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(brokenB64Envelope), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        b64TruncErr = err;
        return true;
      }
    );
    assert.ok(b64TruncErr instanceof ArchiveCryptoError);
    assert.equal(b64TruncErr.code, 'CORRUPTED_BASE64');
    assertChineseErrorMessage(b64TruncErr, 'broken Base64 truncation');
    await assertStoreCompletelyIntact('after broken Base64 truncation');

    // 3c. Ciphertext Base64 4-char-aligned byte truncation (truncated GCM stream/tag)
    const alignedShortEnvelope = {
      ...envelope,
      ciphertext: envelope.ciphertext.slice(0, 40)
    };
    let byteTruncErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(alignedShortEnvelope), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        byteTruncErr = err;
        return true;
      }
    );
    assert.ok(byteTruncErr instanceof ArchiveCryptoError);
    assertChineseErrorMessage(byteTruncErr, 'aligned ciphertext truncation');
    await assertStoreCompletelyIntact('after aligned ciphertext truncation');

    return `rejected=[${jsonTruncErr.code}, ${b64TruncErr.code}, ${byteTruncErr.code}], store=100% intact`;
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 4. case_04_tampered_ciphertext_and_aad_reject
// ---------------------------------------------------------------------------
async function case_04_tampered_ciphertext_and_aad_reject() {
  const { envelope, passphrase } = await buildSampleEncryptedArchive('AAD-And-BitFlip-2026');
  const { store, assertStoreCompletelyIntact } = await seedGuardianTargetStore('h1_case_04');

  try {
    // 4a. Flip single bit in ciphertext body
    const rawCipherBytes = base64ToBytes(envelope.ciphertext);
    const bodyTamperedBytes = rawCipherBytes.slice();
    bodyTamperedBytes[3] ^= 0x01;
    const bodyTamperedEnv = {
      ...envelope,
      ciphertext: bytesToBase64(bodyTamperedBytes)
    };

    let cipherFlipErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(bodyTamperedEnv), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        cipherFlipErr = err;
        return true;
      }
    );
    assert.ok(cipherFlipErr instanceof ArchiveCryptoError);
    assert.equal(cipherFlipErr.code, 'DECRYPT_AUTH_FAILED');
    assertChineseErrorMessage(cipherFlipErr, 'ciphertext body bit flip');
    await assertStoreCompletelyIntact('after ciphertext body bit flip');

    // 4b. Flip single bit in 128-bit GCM auth tag (last byte)
    const tagTamperedBytes = rawCipherBytes.slice();
    tagTamperedBytes[tagTamperedBytes.length - 1] ^= 0x80;
    const tagTamperedEnv = {
      ...envelope,
      ciphertext: bytesToBase64(tagTamperedBytes)
    };

    let tagFlipErr = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(tagTamperedEnv), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        tagFlipErr = err;
        return true;
      }
    );
    assert.ok(tagFlipErr instanceof ArchiveCryptoError);
    assert.equal(tagFlipErr.code, 'DECRYPT_AUTH_FAILED');
    assertChineseErrorMessage(tagFlipErr, 'GCM auth tag bit flip');
    await assertStoreCompletelyIntact('after GCM auth tag bit flip');

    // 4c. Tamper outer schemaVersion & cryptoVersion -> rejected by importArchive AND cryptographically by AES-GCM AAD
    const tamperedSchemaEnv = {
      ...envelope,
      schemaVersion: 'xiaotao-archive-v2'
    };
    const tamperedCryptoEnv = {
      ...envelope,
      cryptoVersion: 2
    };

    await assert.rejects(async () => {
      await store.importArchive(JSON.stringify(tamperedSchemaEnv), {
        decryptor: createArchiveDecryptor(passphrase)
      });
    });
    await assert.rejects(async () => {
      await store.importArchive(JSON.stringify(tamperedCryptoEnv), {
        decryptor: createArchiveDecryptor(passphrase)
      });
    });

    // Directly prove AES-GCM AAD authentication fails even if outer version whitelist allows v2
    let aadSchemaErr = null;
    await assert.rejects(
      async () => {
        await decryptArchivePayload(tamperedSchemaEnv, passphrase, {
          supportedSchemaVersions: [ARCHIVE_SCHEMA_VERSION, 'xiaotao-archive-v2']
        });
      },
      (err) => {
        aadSchemaErr = err;
        return true;
      }
    );
    assert.equal(aadSchemaErr.code, 'DECRYPT_AUTH_FAILED', 'Tampered outer schemaVersion must fail AES-GCM AAD authentication');

    let aadCryptoErr = null;
    await assert.rejects(
      async () => {
        await decryptArchivePayload(tamperedCryptoEnv, passphrase, {
          supportedCryptoVersions: [ARCHIVE_CRYPTO_VERSION, 2]
        });
      },
      (err) => {
        aadCryptoErr = err;
        return true;
      }
    );
    assert.equal(aadCryptoErr.code, 'DECRYPT_AUTH_FAILED', 'Tampered outer cryptoVersion must fail AES-GCM AAD authentication');

    await assertStoreCompletelyIntact('after AAD tampering checks');

    return `gcmReject=[bodyFlip:${cipherFlipErr.code}, tagFlip:${tagFlipErr.code}, aadSchema:${aadSchemaErr.code}, aadCrypto:${aadCryptoErr.code}]`;
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 5. case_05_empty_and_malformed_file_reject
// ---------------------------------------------------------------------------
async function case_05_empty_and_malformed_file_reject() {
  const { store, assertStoreCompletelyIntact } = await seedGuardianTargetStore('h1_case_05');

  const malformedInputs = [
    { label: 'empty_string', value: '' },
    { label: 'whitespace_only', value: '   \n\t  ' },
    { label: 'null_value', value: null },
    { label: 'json_null', value: 'null' },
    { label: 'json_array', value: '[1, 2, 3]' },
    { label: 'raw_array', value: [{ role: 'user' }] },
    { label: 'json_number', value: '42' },
    { label: 'empty_object', value: '{}' }
  ];

  try {
    for (const item of malformedInputs) {
      // With decryptor
      let errWithDec = null;
      await assert.rejects(
        async () => {
          await store.importArchive(item.value, {
            decryptor: createArchiveDecryptor('any-pass')
          });
        },
        (err) => {
          errWithDec = err;
          return true;
        }
      );
      assertChineseErrorMessage(errWithDec, `withDecryptor(${item.label})`);

      // Without decryptor
      let errPlain = null;
      await assert.rejects(
        async () => {
          await store.importArchive(item.value);
        },
        (err) => {
          errPlain = err;
          return true;
        }
      );
      assertChineseErrorMessage(errPlain, `withoutDecryptor(${item.label})`);

      // Offline read-only parser
      let errPreview = null;
      await assert.rejects(
        async () => {
          await parseArchiveForOfflinePreview(item.value, { passphrase: 'any-pass' });
        },
        (err) => {
          errPreview = err;
          return true;
        }
      );
      assertChineseErrorMessage(errPreview, `offlinePreview(${item.label})`);
    }

    await assertStoreCompletelyIntact('after all 8 malformed inputs x 3 entrypoints');
    return `checked=${malformedInputs.length * 3} malformed calls, store=100% intact`;
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 6. case_06_unsupported_version_and_bad_magic_reject
// ---------------------------------------------------------------------------
async function case_06_unsupported_version_and_bad_magic_reject() {
  const { envelope, passphrase } = await buildSampleEncryptedArchive('Version-Guard-2026');
  const { store, assertStoreCompletelyIntact } = await seedGuardianTargetStore('h1_case_06');

  try {
    const badMagicEnv = { ...envelope, magic: 'OTHER_APP_ARCHIVE' };
    const futureCryptoEnv = { ...envelope, cryptoVersion: 99 };
    const futureSchemaEnv = { ...envelope, schemaVersion: 'xiaotao-archive-v99' };
    const plainBadSchema = {
      schemaVersion: 'xiaotao-archive-v99',
      confirmedMemories: [],
      storyJournal: [],
      history: []
    };

    let errMagic = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(badMagicEnv), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        errMagic = err;
        return true;
      }
    );
    assert.equal(errMagic.code, 'BAD_MAGIC');
    assertChineseErrorMessage(errMagic, 'bad magic');

    let errCryptoVer = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(futureCryptoEnv), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        errCryptoVer = err;
        return true;
      }
    );
    assert.equal(errCryptoVer.code, 'UNSUPPORTED_CRYPTO_VERSION');
    assertChineseErrorMessage(errCryptoVer, 'unsupported cryptoVersion 99');

    let errSchemaVer = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(futureSchemaEnv), {
          decryptor: createArchiveDecryptor(passphrase)
        });
      },
      (err) => {
        errSchemaVer = err;
        return true;
      }
    );
    assert.equal(errSchemaVer.code, 'UNSUPPORTED_SCHEMA_VERSION');
    assertChineseErrorMessage(errSchemaVer, 'unsupported encrypted schemaVersion');

    let errPlainVer = null;
    await assert.rejects(
      async () => {
        await store.importArchive(JSON.stringify(plainBadSchema));
      },
      (err) => {
        errPlainVer = err;
        return true;
      }
    );
    assertChineseErrorMessage(errPlainVer, 'unsupported plain schemaVersion');

    await assertStoreCompletelyIntact('after bad magic and unsupported versions');
    return `rejected=[${errMagic.code}, ${errCryptoVer.code}, ${errSchemaVer.code}, PLAIN_BAD_SCHEMA], store=100% intact`;
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 7. case_07_cross_device_migration_simulation
// ---------------------------------------------------------------------------
async function case_07_cross_device_migration_simulation() {
  const migrationPassphrase = 'CrossDevice#Migration#2026';
  const deviceA = createMemoryStore({ channelName: 'h1_case_07_device_a' });
  const deviceB = createMemoryStore({ channelName: 'h1_case_07_device_b' });

  try {
    await deviceA.init();
    await deviceB.init();

    // Device A: confirm memories + write story_journal (with unique journal-only keywords) + multi-turn chat
    await deviceA.addConfirmedMemory({
      text: '生理期前两天手脚冰凉，睡前需要备好暖水袋和红糖姜枣茶',
      tags: ['贴心照顾', '作息'],
      sourceTurnId: 2
    });
    await deviceA.addConfirmedMemory({
      text: '排骨莲藕汤偏爱粉糯洪湖藕，不放味精',
      tags: ['饮食偏好', '煲汤'],
      sourceTurnId: 4
    });

    await deviceA.addJournalEntry({
      text: '彩蛋独有词_藏在围裙口袋里的桂花香囊：打算等雨停了给她一个惊喜。',
      turnId: 4
    });

    const multiTurnHistory = [
      { id: 'da_1', role: 'user', content: '外面雨好急，鞋尖都湿了。', ts: 1733300001000 },
      { id: 'da_2', role: 'assistant', content: '“大胆！快坐玄关凳上别动，烘热的拖鞋给你拿过来了。”', ts: 1733300002000 },
      { id: 'da_3', role: 'user', content: '闻到排骨莲藕汤的香味啦！', ts: 1733300003000 },
      { id: 'da_4', role: 'assistant', content: '“算你鼻子灵，特意挑的粉藕煨了两个钟头，擦干头发就开饭。”', ts: 1733300004000 },
      { id: 'da_5', role: 'user', content: '有你在家真好。', ts: 1733300005000 },
      { id: 'da_6', role: 'assistant', content: '“此乃分内之事，何足挂齿……快去洗手吃饭，不准忤逆。”', ts: 1733300006000 }
    ];
    await deviceA.saveSession({
      sessionId: 'default',
      messages: multiTurnHistory,
      sceneSnapshot: {
        ...cloneInitialSceneState(),
        pose: 'towel',
        nightAmbience: true,
        turnCounter: 6
      }
    });

    const dotXiaotaoObj = await deviceA.exportArchive({
      sessionId: 'default',
      includeHistory: true,
      encryptor: createArchiveEncryptor(migrationPassphrase)
    });
    const dotXiaotaoFileText = JSON.stringify(dotXiaotaoObj, null, 2);

    // Ensure zero API key on Device B (offline environment without API key)
    clearApiKey();
    assert.equal(getApiKey(), '', 'Device B starts with zero API Key');

    // Step 1 on Device B: Offline Read-Only Decrypt Preview BEFORE restoring
    const offlinePreview = await parseArchiveForOfflinePreview(dotXiaotaoFileText, {
      passphrase: migrationPassphrase
    });
    assert.equal(offlinePreview.encrypted, true);
    assert.equal(offlinePreview.schemaVersion, ARCHIVE_SCHEMA_VERSION);
    assert.equal(offlinePreview.personaVersion, PERSONA_VERSION);
    assert.equal(offlinePreview.history.length, 6);
    assert.equal(offlinePreview.confirmedMemories.length, 2);
    assert.equal(offlinePreview.storyJournal.length, 1);
    assert.equal(offlinePreview.sceneSnapshot.nightAmbience, true);

    // Verify offline preview NEVER wrote or polluted Device B's local storage
    assert.equal(await deviceB.getSession('default'), null, 'Offline preview must not touch Device B sessions');
    assert.equal((await deviceB.listConfirmedMemories()).length, 0, 'Offline preview must not touch Device B memories');
    assert.equal((await deviceB.listJournalEntries()).length, 0, 'Offline preview must not touch Device B journal');

    // Step 2 on Device B: Full Encrypted Import & Restore
    const restoreRes = await deviceB.importArchive(dotXiaotaoFileText, {
      sessionId: 'default',
      decryptor: createArchiveDecryptor(migrationPassphrase)
    });
    assert.equal(restoreRes.ok, true);

    // Verify confirmed_memories recall works on Device B
    const recallLotus = await deviceB.queryRelevantMemories('洪湖藕');
    assert.equal(recallLotus.length, 1);
    assert.ok(recallLotus[0].text.includes('粉糯洪湖藕'));

    const recallWarmBag = await deviceB.queryRelevantMemories('暖水袋');
    assert.equal(recallWarmBag.length, 1);
    assert.ok(recallWarmBag[0].text.includes('红糖姜枣茶'));

    // Verify story_journal remains physically isolated from queryRelevantMemories on Device B
    const journalLeakHits = await deviceB.queryRelevantMemories('桂花香囊');
    assert.equal(journalLeakHits.length, 0, 'story_journal must never mix into fact retrieval after migration');
    assert.equal((await deviceB.listJournalEntries()).length, 1, 'story_journal entry itself is preserved in journal store');

    return 'deviceA->encrypted(.xiaotao.json)->deviceB(offlinePreview clean + fullRestore + dualTrackIsolated)';
  } finally {
    clearApiKey();
    await deviceA.close();
    await deviceB.close();
  }
}

// ---------------------------------------------------------------------------
// 8. case_08_deleted_memory_never_resurrects
// ---------------------------------------------------------------------------
async function case_08_deleted_memory_never_resurrects() {
  const passphrase = 'Delete-Never-Resurrects-08';
  const storeA = createMemoryStore({ channelName: 'h1_case_08_a' });
  const storeB = createMemoryStore({ channelName: 'h1_case_08_b' });

  try {
    await storeA.init();
    await storeB.init();

    const doomed = await storeA.addConfirmedMemory({
      text: '睡前绝不喝浓美式咖啡，只喝温热的无乳糖牛奶',
      tags: ['咖啡忌口', '睡前']
    });
    assert.equal((await storeA.queryRelevantMemories('美式咖啡')).length, 1);
    assert.equal((await storeA.queryRelevantMemories('')).length, 1);

    // Delete the confirmed memory
    const delRes = await storeA.deleteConfirmedMemory(doomed.id);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.deleted, true);

    // Verify immediate deletion & index drop
    assert.equal((await storeA.listConfirmedMemories()).length, 0);
    assert.equal((await storeA.queryRelevantMemories('美式咖啡')).length, 0);
    assert.equal((await storeA.queryRelevantMemories('')).length, 0);

    // Local reopen (close + init) -> never resurrects
    await storeA.close();
    await storeA.init();
    assert.equal((await storeA.listConfirmedMemories()).length, 0, 'Deleted memory must not resurrect after close+init');
    assert.equal((await storeA.queryRelevantMemories('美式咖啡')).length, 0);
    assert.equal((await storeA.queryRelevantMemories('')).length, 0);

    // Encrypted export -> decrypt & restore into new storeB -> still 0 everywhere
    const encrypted = await storeA.exportArchive({
      encryptor: createArchiveEncryptor(passphrase)
    });
    const encryptedStr = JSON.stringify(encrypted);
    const decryptedObj = await decryptArchivePayload(encryptedStr, passphrase);
    assert.ok(
      !JSON.stringify(decryptedObj).includes('美式咖啡'),
      'Deleted memory text must not even be exported into archive payload'
    );

    await storeB.importArchive(encryptedStr, {
      decryptor: createArchiveDecryptor(passphrase)
    });
    assert.equal((await storeB.listConfirmedMemories()).length, 0);
    assert.equal((await storeB.listConfirmedMemories({ includeDeleted: true })).length, 0);
    assert.equal((await storeB.queryRelevantMemories('美式咖啡')).length, 0);
    assert.equal((await storeB.queryRelevantMemories('')).length, 0);

    return 'deleted->localReopen(0)->encryptedExport->newInstanceRestore(list=0, keywordRecall=0, emptyQueryRecall=0)';
  } finally {
    await storeA.close();
    await storeB.close();
  }
}

// ---------------------------------------------------------------------------
// 9. case_09_clear_all_then_reopen_clean
// ---------------------------------------------------------------------------
async function case_09_clear_all_then_reopen_clean() {
  const store = createMemoryStore({ channelName: 'h1_case_09' });

  try {
    await store.init();

    await store.addConfirmedMemory({
      text: '旧记忆残留探针：周日晚固定换洗四件套',
      tags: ['家务', '探针']
    });
    await store.addConfirmedMemory({
      text: '旧记忆残留探针：吃饺子喜欢配陈醋和少许香油',
      tags: ['饮食', '探针']
    });
    await store.addJournalEntry({
      text: '旧手账残留探针：把洗好的床单晾在阳台暖风口烘干。',
      turnId: 2
    });
    await store.saveSession({
      sessionId: 'default',
      messages: [
        { id: 'c9_1', role: 'user', content: '今晚吃饺子好不好？', ts: 1733400001000 },
        { id: 'c9_2', role: 'assistant', content: '“陈醋和香油碟都给你调好了！”', ts: 1733400002000 }
      ],
      sceneSnapshot: cloneInitialSceneState()
    });

    assert.equal((await store.queryRelevantMemories('四件套')).length, 1);
    assert.equal((await store.queryRelevantMemories('')).length, 2);

    // Clear all persisted data, close connection, and re-open cleanly
    const clearRes = await store.clearAllData();
    assert.equal(clearRes.ok, true);

    await store.close();
    await store.init();

    assert.equal(await store.getSession('default'), null, 'Session must be null after clearAllData + reopen');
    assert.equal(
      (await store.listConfirmedMemories({ includeDeleted: true })).length,
      0,
      'confirmed_memories (including soft-deleted) must be 0 after clearAllData + reopen'
    );
    assert.equal(
      (await store.listJournalEntries()).length,
      0,
      'story_journal must be 0 after clearAllData + reopen'
    );
    assert.equal(
      (await store.queryRelevantMemories('')).length,
      0,
      'derived_index empty scan must return 0 after clearAllData + reopen'
    );
    assert.equal(
      (await store.queryRelevantMemories('四件套')).length,
      0,
      'keyword recall must return 0 after clearAllData + reopen'
    );
    assert.equal(
      (await store.queryRelevantMemories('陈醋')).length,
      0,
      'second keyword recall must return 0 after clearAllData + reopen'
    );

    const freshPlainExport = await store.exportArchive({ sessionId: 'default' });
    assert.ok(!JSON.stringify(freshPlainExport).includes('残留探针'));

    return 'clearAllData()->close()->init(): session=null, memories=0, journal=0, derivedIndex=0';
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// 10. case_10_zero_api_key_leak_scan
// ---------------------------------------------------------------------------
async function case_10_zero_api_key_leak_scan() {
  const activeSecretKey = 'sk-live-secret-key-99887766';
  const passphrase = 'ZeroLeak#SecurityScan#10';
  const store = createMemoryStore({ channelName: 'h1_case_10' });

  try {
    clearApiKey();
    setApiKey(activeSecretKey, { rememberOnDevice: true });
    assert.equal(getApiKey(), activeSecretKey);

    await store.init();
    await store.addConfirmedMemory({
      text: '喜欢喝清甜的玉米排骨汤，汤里加一小段胡萝卜',
      tags: ['饮食']
    });
    await store.addJournalEntry({
      text: '熬汤时特意撇了三次浮沫，汤色清亮。',
      turnId: 1
    });

    // Inject multi-layered dirty sensitive keys AND innocent-keyed sensitive values
    const dirtySceneSnapshot = {
      ...cloneInitialSceneState(),
      pose: 'towel',
      apiKey: activeSecretKey,
      api_key: 'sk-dirty-snake-key-1122334455',
      access_token: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.dirty',
      refreshToken: 'rt_dirty_refresh_99887766',
      authorization: `Bearer ${activeSecretKey}`,
      clientSecret: 'sec_dirty_client_secret_445566',
      password: 'plain_password_should_be_stripped',
      // Innocent field names carrying secret value patterns:
      debugNote: `cached=${activeSecretKey}`,
      upstreamHeader: 'Bearer sk-bearer-header-leak-12345678',
      nestedMeta: {
        safeLabel: 'rainy-home-stage',
        traceDump: 'token: sk-nested-trace-leak-87654321',
        authHeader: 'Bearer eyJ0eXAiOiJKV1QiLCJhbGciOiJIUzI1NiJ9',
        mixedArray: ['sk-array-item-leak-11112222', 'warm_towel_prop']
      }
    };

    const dirtyHistory = [
      {
        id: 'sec_u1',
        role: 'user',
        content: '我回来啦，外面雨还在下。',
        ts: 1733500001000,
        apiKey: activeSecretKey,
        authorization: `Bearer ${activeSecretKey}`
      },
      {
        id: 'sec_a1',
        role: 'assistant',
        content: '“快擦擦头发，玉米排骨汤正热着呢。”',
        ts: 1733500002000,
        secret: 'sk-msg-secret-leak-33334444'
      }
    ];

    await store.saveSession({
      sessionId: 'default',
      messages: dirtyHistory,
      sceneSnapshot: dirtySceneSnapshot
    });

    const encryptedEnvelope = await store.exportArchive({
      sessionId: 'default',
      includeHistory: true,
      encryptor: createArchiveEncryptor(passphrase)
    });
    const encryptedJson = JSON.stringify(encryptedEnvelope);

    const decryptedPlain = await decryptArchivePayload(encryptedJson, passphrase);
    const plainJson = JSON.stringify(decryptedPlain);

    // Strictly scan BOTH encrypted JSON and decrypted plaintext JSON
    for (const [label, rawJson, obj] of [
      ['encryptedJson', encryptedJson, encryptedEnvelope],
      ['decryptedPlainJson', plainJson, decryptedPlain]
    ]) {
      assert.ok(!rawJson.includes(activeSecretKey), `${label}: must contain 0 occurrences of active API key`);
      assert.ok(!/(?<![A-Za-z0-9])sk-[A-Za-z0-9_-]{8,}/i.test(rawJson), `${label}: must contain 0 sk- tokens`);
      assert.ok(!/Bearer\s+[A-Za-z0-9._~+/=-]{6,}/i.test(rawJson), `${label}: must contain 0 Bearer tokens`);
      assert.ok(
        !/(api[_-]?key|apikey|access[_-]?token|refresh[_-]?token|authorization|clientSecret|password)/i.test(rawJson),
        `${label}: must contain 0 sensitive credential field names`
      );
      assert.equal(scanSensitiveLeak(obj), null, `${label}: deep object leak scan must be clean`);
    }

    // Verify safe non-sensitive nested fields were preserved
    assert.equal(decryptedPlain.sceneSnapshot.nestedMeta.safeLabel, 'rainy-home-stage');
    assert.deepEqual(decryptedPlain.sceneSnapshot.nestedMeta.mixedArray, ['warm_towel_prop']);

    // Verify direct encryptArchivePayload blocks unstripped residual secrets if memoryStore were bypassed
    let blockedErr = null;
    await assert.rejects(
      async () => {
        await encryptArchivePayload(
          {
            ...decryptedPlain,
            confirmedMemories: [
              {
                id: 'mem_bad',
                text: `意外粘贴的密钥 ${activeSecretKey}`,
                tags: []
              }
            ]
          },
          passphrase
        );
      },
      (err) => {
        blockedErr = err;
        return true;
      }
    );
    assert.ok(blockedErr instanceof ArchiveCryptoError);
    assert.equal(blockedErr.code, 'SENSITIVE_DATA_DETECTED');
    assertChineseErrorMessage(blockedErr, 'direct encrypt leak block');

    return `scanned=[encrypted:${encryptedJson.length}B, plain:${plainJson.length}B], skLeaks=0, credFields=0, directBlock=${blockedErr.code}`;
  } finally {
    clearApiKey();
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
const CASES = [
  ['case_01_encrypted_export_and_valid_import', case_01_encrypted_export_and_valid_import],
  ['case_02_wrong_password_atomic_reject', case_02_wrong_password_atomic_reject],
  ['case_03_truncated_file_atomic_reject', case_03_truncated_file_atomic_reject],
  ['case_04_tampered_ciphertext_and_aad_reject', case_04_tampered_ciphertext_and_aad_reject],
  ['case_05_empty_and_malformed_file_reject', case_05_empty_and_malformed_file_reject],
  ['case_06_unsupported_version_and_bad_magic_reject', case_06_unsupported_version_and_bad_magic_reject],
  ['case_07_cross_device_migration_simulation', case_07_cross_device_migration_simulation],
  ['case_08_deleted_memory_never_resurrects', case_08_deleted_memory_never_resurrects],
  ['case_09_clear_all_then_reopen_clean', case_09_clear_all_then_reopen_clean],
  ['case_10_zero_api_key_leak_scan', case_10_zero_api_key_leak_scan]
];

async function main() {
  console.log('=== Xiaotao H1 Encrypted Archive & Adversarial Stress Suite (10 Cases) ===\n');

  let passed = 0;
  let failed = 0;
  const suiteStart = Date.now();

  for (const [id, fn] of CASES) {
    const start = Date.now();
    try {
      const detail = await fn();
      const elapsed = Date.now() - start;
      passed += 1;
      console.log(`[PASS] ${id} (${elapsed}ms)`);
      if (detail) {
        console.log(`       detail: ${detail}`);
      }
    } catch (err) {
      const elapsed = Date.now() - start;
      failed += 1;
      console.error(`[FAIL] ${id} (${elapsed}ms)`);
      console.error(`       error : ${err?.message || String(err)}`);
      if (err?.stack) {
        console.error(err.stack.split('\n').slice(1, 5).join('\n'));
      }
    }
  }

  const totalElapsed = Date.now() - suiteStart;
  console.log('\n=== Archive Stress Summary ===');
  console.log(`Result   : ${passed}/${CASES.length} PASSED, ${failed} FAILED`);
  console.log(`Duration : ${totalElapsed}ms`);

  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('Fatal archive stress suite error:', err);
  process.exitCode = 1;
});
