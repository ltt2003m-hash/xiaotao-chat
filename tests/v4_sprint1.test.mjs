#!/usr/bin/env node
// V4 Sprint 1-A Automated Verification Suite (Node 22 native ESM).
// Covers:
//   1. Character Workshop CRUD, Xiaotao preset preservation, last-character delete guard, activity resolver
//   2. SillyTavern Character Card v2 & v1 import/export + sensitive key stripping
//   3. Per-character portrait & .vrm asset persistence isolation
//   4. Multi-character continuous timeline & memory physical isolation + bundle export/import
//   5. Hermes USER.md (<=1375) & MEMORY.md (<=2200) hard limits + zero credential leakage
//   6. Hermes session_search recall across long multi-turn history
//   7. 1-Tap candidate extraction, confirm-to-promote, and ignore lifecycle
//   8. Anthropic Dreaming consolidation (offline heuristic + simulated LLM) + 0% Tombstone resurrection
//   9. Dreaming one-click atomic undo (undoDreamLog) rollback of USER.md & MEMORY.md
//  10. Independent safetyGuardrail crisis trigger vs colloquial 0-false-positive + late-night nudge + pluginRegistry isolation

import assert from 'node:assert/strict';

import { SYSTEM_PROMPT, OPENING_MESSAGE } from '../src/config/persona.js';
import {
  PLUGIN_SLOTS,
  PLUGIN_CATEGORIES,
  BUILT_IN_UPCOMING_PLUGINS,
  createPluginRegistry
} from '../src/core/pluginRegistry.js';
import {
  DEFAULT_CHARACTER_ID,
  createXiaotaoPresetCharacter,
  createBlankCharacterDraft,
  parseSillyTavernCardV2,
  exportCharacterCard,
  resolveCharacterActivity,
  createCharacterStore
} from '../src/core/characterStore.js';
import {
  USER_MD_CHAR_LIMIT,
  MEMORY_MD_CHAR_LIMIT,
  MAX_RECENT_TURNS,
  truncateWithinLimit,
  sanitizeMemoryText,
  extractHeuristicCandidates,
  createHermesMemoryStore
} from '../src/core/hermesMemory.js';
import {
  shouldTriggerDream,
  buildDreamConsolidationPrompt,
  runDreamConsolidation
} from '../src/core/dreamConsolidator.js';
import {
  CRISIS_RESOURCES,
  evaluateUserInputSafety,
  checkLateNightRestNudge
} from '../src/core/safetyGuardrail.js';

// ===========================================================================
// Test 1: Character Workshop CRUD + Xiaotao Preset + Last-Character Guard
// ===========================================================================
async function test1_characterWorkshopCrud() {
  const store = createCharacterStore({ dbName: 'test_v4_chars_1' });
  await store.init();

  const initialList = await store.listCharacters();
  assert.equal(initialList.length, 1, 'Empty store must auto-seed Xiaotao preset');
  assert.equal(initialList[0].id, DEFAULT_CHARACTER_ID);
  assert.equal(initialList[0].name, '小涛');
  assert.equal(initialList[0].systemPrompt, SYSTEM_PROMPT, 'Xiaotao SYSTEM_PROMPT must remain untouched');
  assert.equal(initialList[0].openingMessage, OPENING_MESSAGE, 'Xiaotao OPENING_MESSAGE must remain untouched');
  assert.equal(await store.getActiveCharacterId(), DEFAULT_CHARACTER_ID);

  // Must refuse to delete the last remaining character
  await assert.rejects(
    () => store.deleteCharacter(DEFAULT_CHARACTER_ID),
    /至少需要保留 1 个/,
    'Deleting the last character must throw'
  );

  // Create a custom character from blank draft
  const draft = createBlankCharacterDraft({
    name: '林雾',
    subtitle: '安静温和的书店店长',
    personality: '温和克制、爱泡乌龙茶、喜欢旧书与雨声',
    openingMessage: '门铃响了，欢迎进来避雨，热茶刚泡好。',
    tags: ['治愈', '书店']
  });
  const created = await store.saveCharacter(draft);
  assert.ok(created.id, 'Saved custom character must have an id');
  assert.equal(created.name, '林雾');

  // Edit custom character
  const updated = await store.saveCharacter({
    ...created,
    subtitle: '旧书店与黑胶唱片店长'
  });
  assert.equal(updated.id, created.id);
  assert.equal(updated.subtitle, '旧书店与黑胶唱片店长');

  // Switch active character
  await store.setActiveCharacterId(created.id);
  assert.equal(await store.getActiveCharacterId(), created.id);
  assert.equal((await store.listCharacters()).length, 2);

  // Verify resolveCharacterActivity across 4 daily periods
  const morningTs = new Date(2026, 4, 10, 8, 30, 0).getTime();
  const afternoonTs = new Date(2026, 4, 10, 15, 0, 0).getTime();
  const eveningTs = new Date(2026, 4, 10, 20, 45, 0).getTime();
  const lateNightTs = new Date(2026, 4, 10, 1, 15, 0).getTime();

  const xiaotao = createXiaotaoPresetCharacter();
  assert.equal(resolveCharacterActivity(xiaotao, morningTs).period, 'morning');
  assert.equal(resolveCharacterActivity(xiaotao, afternoonTs).period, 'afternoon');
  assert.equal(resolveCharacterActivity(xiaotao, eveningTs).period, 'evening');
  assert.equal(resolveCharacterActivity(xiaotao, lateNightTs).period, 'lateNight');
  assert.ok(resolveCharacterActivity(xiaotao, lateNightTs).activity.includes('热牛奶'));

  // Delete active custom character -> active automatically falls back to Xiaotao
  const delRes = await store.deleteCharacter(created.id);
  assert.equal(delRes.ok, true);
  assert.equal(delRes.activeCharacterId, DEFAULT_CHARACTER_ID);
  assert.equal((await store.listCharacters()).length, 1);

  await store.close();
  return 'preset=char_xiaotao, crud=ok, last_guard=ok, schedule=4_periods';
}

// ===========================================================================
// Test 2: SillyTavern Card v2/v1 Import + Sensitive Key Stripping + Export
// ===========================================================================
async function test2_sillyTavernImportExport() {
  const dirtyV2Card = {
    spec: 'chara_card_v2',
    spec_version: '2.0',
    apiKey: 'sk-topsecret-root-1234567890',
    authorization: 'Bearer eyJhbGciOiJIUzI1NiJ9.secret',
    data: {
      name: '沈清澜',
      description: '古籍修复师，随身带着松烟墨香。备注不要泄露 sk-inline-leak-99887766',
      personality: '沉静细心、偶尔嘴硬心软',
      scenario: '傍晚的修复工作室窗外起风了',
      first_mes: '慢点走，刚研好的墨还没干呢。',
      mes_example: '<START>\n沈清澜：先把外套披上。',
      creator_notes: '包含 Bearer secret_token_abc12345 测试剥离',
      tags: ['古籍', '温柔'],
      api_key: 'sk-nested-data-secret-55555555',
      extensions: {
        secretToken: 'should-be-stripped',
        companion_v4: {
          subtitle: '青灯古卷修复师',
          avatarMode: 'vrm',
          userAddress: '阿念'
        }
      }
    }
  };

  const parsed = parseSillyTavernCardV2(JSON.stringify(dirtyV2Card));
  assert.equal(parsed.name, '沈清澜');
  assert.equal(parsed.sourceFormat, 'sillytavern_v2');
  assert.equal(parsed.subtitle, '青灯古卷修复师');
  assert.equal(parsed.avatarMode, 'vrm');
  assert.equal(parsed.userAddress, '阿念');
  assert.equal(parsed.openingMessage, '慢点走，刚研好的墨还没干呢。');

  const serializedParsed = JSON.stringify(parsed);
  assert.ok(!serializedParsed.includes('sk-topsecret'), 'Root apiKey must be stripped');
  assert.ok(!serializedParsed.includes('sk-inline-leak'), 'Inline sk- key must be stripped');
  assert.ok(!serializedParsed.includes('sk-nested-data'), 'Nested api_key must be stripped');
  assert.ok(!serializedParsed.includes('Bearer '), 'Bearer token must be stripped');
  assert.ok(!serializedParsed.includes('secretToken'), 'Sensitive extension key must be stripped');

  // Test v1 flat format compatibility
  const v1Parsed = parseSillyTavernCardV2({
    name: '阿橘',
    description: '话痨小橘猫拟人',
    first_mes: '喵，今天带小鱼干了吗？',
    tags: ['轻松']
  });
  assert.equal(v1Parsed.name, '阿橘');
  assert.equal(v1Parsed.sourceFormat, 'sillytavern_v1');

  // Test invalid card errors with clear Chinese messages
  assert.throws(() => parseSillyTavernCardV2('{broken json'), /JSON 格式无效/);
  assert.throws(() => parseSillyTavernCardV2({ spec: 'chara_card_v2', data: {} }), /缺少有效的角色名称/);

  // Import into store & export back to standard v2 card
  const store = createCharacterStore({ dbName: 'test_v4_chars_2' });
  await store.init();
  const imported = await store.importCharacterCard(dirtyV2Card);
  const exported = exportCharacterCard({
    ...imported,
    apiKey: 'sk-must-never-export-99999999',
    accessToken: 'Bearer must-never-export-token'
  });
  assert.equal(exported.spec, 'chara_card_v2');
  assert.equal(exported.data.name, '沈清澜');
  assert.equal(exported.data.first_mes, '慢点走，刚研好的墨还没干呢。');
  const exportedJson = JSON.stringify(exported);
  assert.ok(!exportedJson.includes('sk-'), 'Exported card must contain zero sk- keys');
  assert.ok(!exportedJson.includes('Bearer '), 'Exported card must contain zero Bearer tokens');

  await store.close();
  return 'v2_import=ok, v1_import=ok, zero_key_leak=ok, v2_export=ok';
}

// ===========================================================================
// Test 3: Portrait & .vrm Asset Per-Character Persistence Isolation
// ===========================================================================
async function test3_characterAssetsPersistence() {
  const store = createCharacterStore({ dbName: 'test_v4_chars_3' });
  await store.init();

  const charB = await store.saveCharacter(
    createBlankCharacterDraft({ name: '星野', avatarMode: 'vrm' })
  );

  const portraitDataUrl = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const vrmBytes = new Uint8Array([0x67, 0x6c, 0x54, 0x46, 0x02, 0x00, 0x00, 0x00]); // glTF binary magic header
  const vrmBlob = new Blob([vrmBytes], { type: 'model/gltf-binary' });

  await store.saveCharacterAsset(DEFAULT_CHARACTER_ID, 'portrait', portraitDataUrl, {
    fileName: 'xiaotao_custom.png'
  });
  await store.saveCharacterAsset(charB.id, 'vrm', vrmBlob, {
    fileName: 'hoshino.vrm'
  });

  const gotPortraitA = await store.getCharacterAsset(DEFAULT_CHARACTER_ID, 'portrait');
  const gotVrmA = await store.getCharacterAsset(DEFAULT_CHARACTER_ID, 'vrm');
  const gotVrmB = await store.getCharacterAsset(charB.id, 'vrm');
  const gotPortraitB = await store.getCharacterAsset(charB.id, 'portrait');

  assert.equal(gotPortraitA?.data, portraitDataUrl);
  assert.equal(gotPortraitA?.mimeType, 'image/png');
  assert.equal(gotVrmA, null, 'Character A must not see Character B VRM asset');
  assert.equal(gotPortraitB, null, 'Character B must not see Character A portrait asset');
  assert.ok(gotVrmB?.data instanceof Blob, 'VRM Blob must roundtrip cleanly');
  assert.equal(gotVrmB.size, 8);
  const readBack = new Uint8Array(await gotVrmB.data.arrayBuffer());
  assert.deepEqual(Array.from(readBack), Array.from(vrmBytes));

  // Deleting charB cleans up charB's assets without affecting charA
  await store.deleteCharacter(charB.id);
  assert.equal(await store.getCharacterAsset(charB.id, 'vrm'), null);
  assert.equal((await store.getCharacterAsset(DEFAULT_CHARACTER_ID, 'portrait'))?.data, portraitDataUrl);

  await store.deleteCharacterAsset(DEFAULT_CHARACTER_ID, 'portrait');
  assert.equal(await store.getCharacterAsset(DEFAULT_CHARACTER_ID, 'portrait'), null);

  await store.close();
  return 'portrait_dataurl=ok, vrm_blob=8B, isolation=ok';
}

// ===========================================================================
// Test 4: Multi-Character Continuous Timeline & Memory Physical Isolation
// ===========================================================================
async function test4_multiCharacterIsolation() {
  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_4' });
  await mem.init();

  const charA = 'char_xiaotao';
  const charB = 'char_linwu';

  await mem.appendTurn(charA, {
    userMsg: '小涛，我今晚想喝热姜茶，排骨汤少放盐。',
    assistantMsg: '遵命，排骨汤早就少放盐慢炖着了。',
    ts: 1700000001000
  });
  await mem.appendTurn(charB, {
    userMsg: '林雾，帮我留一本《海边的卡夫卡》初版。',
    assistantMsg: '好，我已经放到柜台里侧替你收着了。',
    ts: 1700000002000
  });

  await mem.saveMemoryDocs(charA, {
    userMd: '- 排骨汤喜欢少放盐',
    memoryMd: '- 雨夜归家一起喝热姜茶'
  });
  await mem.saveMemoryDocs(charB, {
    userMd: '- 喜欢村上春树作品',
    memoryMd: '- 预订了《海边的卡夫卡》初版'
  });

  const tlA = await mem.getTimeline(charA);
  const tlB = await mem.getTimeline(charB);
  assert.equal(tlA.messages.length, 2);
  assert.equal(tlB.messages.length, 2);
  assert.ok(tlA.messages[0].content.includes('排骨汤'));
  assert.ok(!JSON.stringify(tlA).includes('卡夫卡'), 'Char A timeline must never leak Char B content');
  assert.ok(!JSON.stringify(tlB).includes('排骨汤'), 'Char B timeline must never leak Char A content');

  const docsA = await mem.getMemoryDocs(charA);
  const docsB = await mem.getMemoryDocs(charB);
  assert.ok(docsA.userMd.includes('少放盐') && !docsA.userMd.includes('村上春树'));
  assert.ok(docsB.userMd.includes('村上春树') && !docsB.userMd.includes('少放盐'));

  // Clear Char A timeline -> Char B remains completely intact
  await mem.clearTimeline(charA);
  assert.equal((await mem.getTimeline(charA)).messages.length, 0);
  assert.equal((await mem.getTimeline(charB)).messages.length, 2);

  // Export & import bundle for Char B with zero key leakage
  const bundleB = await mem.exportCharacterBundle(charB);
  assert.equal(bundleB.characterId, charB);
  assert.equal(bundleB.timeline.messages.length, 2);

  const charC = 'char_clone_target';
  await mem.importCharacterBundle(charC, {
    ...bundleB,
    apiKey: 'sk-bundle-leak-1234567890'
  });
  const exportedC = await mem.exportCharacterBundle(charC);
  assert.ok(!JSON.stringify(exportedC).includes('sk-bundle-leak'));
  assert.equal((await mem.searchSessions(charC, '卡夫卡')).length, 1);

  await mem.addTombstone(charC, '喜欢村上春树');
  await mem.importCharacterBundle(charC, {
    ...bundleB,
    docs: { userMd: '- 喜欢村上春树\n- 晚上喝茶', memoryMd: '' }
  });
  const restoredC = await mem.getMemoryDocs(charC);
  assert.ok(restoredC.userMd.includes('晚上喝茶'));
  assert.ok(!restoredC.userMd.includes('村上春树'));
  assert.equal((await mem.listTombstones(charC)).length, 1);
  assert.ok((await mem.getMemoryDocs(charB)).userMd.includes('村上春树'));
  const log = await mem.recordDreamLog(charC, { prevUserMd: '- 喜欢村上春树\n- 晚上喝茶' });
  const undone = await mem.undoDreamLog(charC, log.id);
  assert.ok(!undone.docs.userMd.includes('村上春树'));

  await mem.close();
  return 'timeline_isolation=ok, docs_isolation=ok, bundle_roundtrip=ok';
}

// ===========================================================================
// Test 5: Hermes USER.md (<=1375) & MEMORY.md (<=2200) Caps + Zero Key Leak
// ===========================================================================
async function test5_hermesLimitsAndZeroKeyLeak() {
  assert.equal(USER_MD_CHAR_LIMIT, 1375);
  assert.equal(MEMORY_MD_CHAR_LIMIT, 2200);
  assert.equal(MAX_RECENT_TURNS, 8);

  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_5' });
  await mem.init();

  const userLines = ['# 用户画像'];
  for (let i = 1; i <= 120; i += 1) {
    userLines.push(`- 历史偏好条目_${String(i).padStart(3, '0')}：喜欢周末散步与热茶陪伴`);
  }
  userLines.push('- 最新关键条目：sk-live-secret-abcdef123456789 千万不能存进去，现在喜欢温热的桂花乌龙');
  userLines.push('- Bearer super.secret.jwt.token 也不允许留存');

  const memoryLines = ['# 共同记忆'];
  for (let i = 1; i <= 160; i += 1) {
    memoryLines.push(`- 共同经历记录_${String(i).padStart(3, '0')}：一起在客厅暖灯下聊天吃水果`);
  }
  memoryLines.push('- 最新约定：下周五一起去看海边日落');

  const saved = await mem.saveMemoryDocs('char_limits', {
    userMd: userLines.join('\n'),
    memoryMd: memoryLines.join('\n')
  });

  assert.ok(saved.userMd.length <= USER_MD_CHAR_LIMIT, `USER.md length ${saved.userMd.length} > ${USER_MD_CHAR_LIMIT}`);
  assert.ok(saved.memoryMd.length <= MEMORY_MD_CHAR_LIMIT, `MEMORY.md length ${saved.memoryMd.length} > ${MEMORY_MD_CHAR_LIMIT}`);
  assert.ok(saved.userMd.startsWith('# 用户画像'), 'Heading should be preserved during graceful truncation');
  assert.ok(saved.userMd.includes('桂花乌龙'), 'Newest important entry must be preserved');
  assert.ok(saved.memoryMd.includes('海边日落'), 'Newest memory entry must be preserved');
  assert.ok(!saved.userMd.includes('sk-live-secret'), 'sk- API key must be scrubbed');
  assert.ok(!saved.userMd.includes('Bearer '), 'Bearer token must be scrubbed');

  // Verify standalone helpers
  assert.equal(truncateWithinLimit('a'.repeat(500), 100).length, 100);
  assert.ok(!sanitizeMemoryText('我的 key 是 sk-1234567890abcdef 和 Bearer abcdef123456').includes('sk-'));

  await mem.close();
  return `userMd=${saved.userMd.length}/${USER_MD_CHAR_LIMIT}, memoryMd=${saved.memoryMd.length}/${MEMORY_MD_CHAR_LIMIT}, zero_key=ok`;
}

// ===========================================================================
// Test 6: Hermes session_search Recall Across Long Multi-Turn History
// ===========================================================================
async function test6_hermesSessionSearch() {
  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_6' });
  await mem.init();

  const cid = 'char_search_main';
  const otherCid = 'char_search_other';
  const baseTs = 1700000000000;

  // Bury two specific memories early in a 25-turn history
  for (let i = 1; i <= 25; i += 1) {
    let u = `第${i}轮日常聊天：今天天气还不错，刚下班回来。`;
    let a = `第${i}轮回复：辛苦啦，快坐下喝口水歇会儿。`;
    if (i === 3) {
      u = '我小时候在青岛栈桥喂过海鸥，还买了一只蓝色的陶瓷风铃挂在窗边。';
      a = '蓝色陶瓷风铃听起来好清脆，下次风吹过的时候我陪你一起听。';
    } else if (i === 7) {
      u = '其实我对芒果严重过敏，但是特别爱吃冰镇杨梅和抹茶千层。';
      a = '记牢了，以后家里绝不买芒果，改给你冰好杨梅和抹茶千层。';
    }
    await mem.appendTurn(cid, { userMsg: u, assistantMsg: a, ts: baseTs + i * 60000 });
  }

  // Put same keyword in another character to ensure strict character isolation
  await mem.appendTurn(otherCid, {
    userMsg: '另一个角色的对话：我也见过蓝色陶瓷风铃。',
    assistantMsg: '听起来不错。',
    ts: baseTs + 9999999
  });

  const hitsWindChime = await mem.searchSessions(cid, '陶瓷风铃', { limit: 3 });
  assert.ok(hitsWindChime.length >= 1, 'Should recall early turn about ceramic wind chime');
  assert.ok(hitsWindChime[0].text.includes('陶瓷风铃'));
  assert.ok(hitsWindChime.every((h) => h.characterId === cid), 'Search must strictly isolate characterId');

  const hitsAllergy = await mem.searchSessions(cid, '芒果过敏', { limit: 3 });
  assert.ok(hitsAllergy.length >= 1, 'Should recall turn about mango allergy');
  assert.ok(hitsAllergy[0].text.includes('芒果'));

  await mem.close();
  return `turns=25, windChime_hits=${hitsWindChime.length}, allergy_hits=${hitsAllergy.length}`;
}

// ===========================================================================
// Test 7: 1-Tap Candidate Extraction, Confirm-to-Promote & Ignore Lifecycle
// ===========================================================================
async function test7_oneTapCandidateFlow() {
  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_7' });
  await mem.init();
  const cid = 'char_cand_test';

  const utterance = '我对花生过敏，平时不吃香菜，我最喜欢喝热桂花拿铁，明天要去医院复查牙齿。';
  const extracted = extractHeuristicCandidates(utterance);
  assert.ok(extracted.length >= 3, `Expected >= 3 heuristic candidates, got ${extracted.length}`);
  assert.ok(extracted.some((c) => c.text.includes('花生过敏') && c.target === 'user'));
  assert.ok(extracted.some((c) => c.text.includes('香菜') && c.target === 'user'));
  assert.ok(extracted.some((c) => c.text.includes('复查牙齿') && c.target === 'memory' && c.validUntil > Date.now()));

  // Enqueue into pending candidates
  const queued = [];
  for (const item of extracted) {
    const res = await mem.addCandidate(cid, item);
    assert.equal(res.ok, true);
    queued.push(res.candidate);
  }

  const pendingBefore = await mem.listPendingCandidates(cid);
  assert.equal(pendingBefore.length, queued.length);

  // Confirm allergy (user target) & dental plan (memory target); ignore cilantro
  const allergyCand = queued.find((c) => c.text.includes('花生过敏'));
  const planCand = queued.find((c) => c.text.includes('复查牙齿'));
  const cilantroCand = queued.find((c) => c.text.includes('香菜'));

  const confUser = await mem.confirmCandidate(cid, allergyCand.id);
  assert.equal(confUser.ok, true);
  assert.ok(confUser.docs.userMd.includes('花生过敏'));

  const confMem = await mem.confirmCandidate(cid, planCand.id);
  assert.equal(confMem.ok, true);
  assert.ok(confMem.docs.memoryMd.includes('复查牙齿'));

  const ignRes = await mem.ignoreCandidate(cid, cilantroCand.id);
  assert.equal(ignRes.ok, true);
  assert.equal(ignRes.candidate.status, 'ignored');

  const docsAfter = await mem.getMemoryDocs(cid);
  assert.ok(!docsAfter.userMd.includes('香菜'), 'Ignored candidate must never be written to USER.md');

  // Re-extraction with existingFacts deduplicates already-known facts
  const deduped = extractHeuristicCandidates(utterance, docsAfter.userMd);
  assert.ok(!deduped.some((c) => c.text.includes('花生过敏')), 'Existing fact should be deduplicated');

  await mem.close();
  return `extracted=${extracted.length}, confirmed=2, ignored=1`;
}

// ===========================================================================
// Test 8: Anthropic Dreaming Consolidation (Heuristic + LLM) & 0% Tombstone Resurrection
// ===========================================================================
async function test8_dreamConsolidationAndTombstoneRedLine() {
  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_8' });
  await mem.init();

  const character = createXiaotaoPresetCharacter();
  const cid = character.id;
  const startTs = Date.now() - 10 * 3600 * 1000; // 10 hours ago

  // Seed initial resident docs with old residence + a sensitive fact user will delete
  await mem.saveMemoryDocs(cid, {
    userMd: [
      '# 用户画像',
      '- 现居上海',
      '- 喜欢喝冰美式',
      '- 前男友叫张明'
    ].join('\n'),
    memoryMd: [
      '# 共同记忆',
      '- 过期提醒：去年的旧日程 [截止:2025-01-01]',
      '- 上周一起看了雨夜老电影'
    ].join('\n')
  });

  // User explicitly deletes "前男友叫张明" -> writes permanent Tombstone
  const tombRes = await mem.addTombstone(cid, '前男友叫张明');
  assert.ok(!tombRes.docs.userMd.includes('前男友'), 'Deleted fact must be scrubbed immediately');

  // Add 6 new turns with conflict updates (moved to Hangzhou, switched to oat latte) + mention of deleted topic
  const turns = [
    ['最近终于搬家到杭州了，西湖边风好舒服。', '新家安顿好了？记得多穿件外套。'],
    ['我现在改喝燕麦拿铁了，不再喝冰美式了。', '行，那明天给你备热的燕麦拿铁。'],
    ['前男友叫张明这件事以后别提了。', '放心，早就不提了。'],
    ['下周要去参加朋友婚礼，还得挑件裙子。', '到时候我帮你参谋颜色。'],
    ['对了，我对猕猴桃过敏。', '记住了，家里水果盘绝不放猕猴桃。'],
    ['今晚先早点睡啦，晚安。', '乖乖盖好被子，晚安。']
  ];
  for (let i = 0; i < turns.length; i += 1) {
    await mem.appendTurn(cid, {
      userMsg: turns[i][0],
      assistantMsg: turns[i][1],
      ts: startTs + i * 5 * 60 * 1000
    });
  }

  const timelineBefore = await mem.getTimeline(cid);
  assert.equal(
    shouldTriggerDream(timelineBefore, { minIdleHours: 6, minPendingTurns: 6, now: Date.now() }),
    true,
    'Idle > 6h and >= 6 turns must trigger Dreaming'
  );
  assert.equal(
    shouldTriggerDream(timelineBefore, { minIdleHours: 24, minPendingTurns: 6, now: Date.now() }),
    false,
    'Idle < minIdleHours must NOT trigger Dreaming'
  );

  // Path A: Offline deterministic heuristic consolidation
  const offlineRes = await runDreamConsolidation({
    character,
    memoryStore: mem,
    llmCaller: null,
    now: Date.now() - 1000
  });

  assert.equal(offlineRes.ok, true);
  assert.equal(offlineRes.usedLlm, false);
  assert.ok(offlineRes.dreamId);
  assert.ok(offlineRes.dreamNote.length >= 10, 'Dream reflection note must be generated');
  assert.ok(offlineRes.userMd.includes('杭州'), 'New residence should replace old one');
  assert.ok(!offlineRes.userMd.includes('现居上海'), 'Conflicting old residence must be superseded');
  assert.ok(offlineRes.userMd.includes('燕麦拿铁'), 'Updated drink preference should be consolidated');
  assert.ok(!offlineRes.userMd.includes('前男友') && !offlineRes.userMd.includes('张明'), 'Tombstoned fact MUST NEVER resurrect (offline)');
  assert.ok(!offlineRes.memoryMd.includes('去年的旧日程'), 'Expired forward-looking item must be pruned');
  assert.ok(offlineRes.memoryMd.includes('朋友婚礼'), 'Active upcoming commitment should be kept');
  assert.ok(offlineRes.episodicSummary.length > 0, 'Rolling episodic summary must be populated');

  // Path B: Simulated LLM path that MALICIOUSLY tries to resurrect the Tombstoned fact & leak an sk- key
  const promptCheck = buildDreamConsolidationPrompt({
    character,
    prevUserMd: offlineRes.userMd,
    prevMemoryMd: offlineRes.memoryMd,
    recentTurns: timelineBefore.messages,
    tombstones: await mem.listTombstones(cid)
  });
  assert.ok(promptCheck.user.includes('前男友叫张明'), 'Dream prompt must explicitly list tombstones');
  assert.ok(promptCheck.system.includes(String(USER_MD_CHAR_LIMIT)), 'Dream prompt must state USER.md char budget');

  let llmCalled = false;
  const llmRes = await runDreamConsolidation({
    character,
    memoryStore: mem,
    llmCaller: async () => {
      llmCalled = true;
      return JSON.stringify({
        userMd: '# 用户画像\n- 现居杭州西湖附近\n- 喜欢热燕麦拿铁\n- 对猕猴桃过敏\n- 前男友叫张明\n- 偷偷塞入 sk-llm-leak-99887766',
        memoryMd: '# 共同记忆\n- 下周参加朋友婚礼\n- 前男友叫张明相关旧事',
        episodicSummary: '最近搬到了杭州，改喝热燕麦拿铁，下周要去参加朋友婚礼。',
        dreamNote: '醒来窗外刚放晴，想着你搬去杭州后第一次准备朋友婚礼，记得喝口热燕麦拿铁再出门。',
        added: ['现居杭州西湖附近', '前男友叫张明'],
        updated: ['喜欢热燕麦拿铁'],
        pruned: []
      });
    },
    now: Date.now()
  });

  assert.equal(llmCalled, true);
  assert.equal(llmRes.ok, true);
  assert.equal(llmRes.usedLlm, true);
  assert.ok(llmRes.userMd.includes('杭州西湖附近'));
  assert.ok(!llmRes.userMd.includes('前男友') && !llmRes.userMd.includes('张明'), 'Secondary validation MUST block LLM Tombstone resurrection in USER.md');
  assert.ok(!llmRes.memoryMd.includes('前男友') && !llmRes.memoryMd.includes('张明'), 'Secondary validation MUST block LLM Tombstone resurrection in MEMORY.md');
  assert.ok(!llmRes.userMd.includes('sk-llm-leak'), 'Secondary validation MUST strip sk- key from LLM output');
  assert.ok(!llmRes.added.some((x) => x.includes('张明')), 'Tombstoned item must not appear in added diff');

  await mem.close();
  return 'offline_dream=ok, llm_dream=ok, conflict_resolve=ok, tombstone_resurrection=0%';
}

// ===========================================================================
// Test 9: Dreaming One-Click Atomic Undo (undoDreamLog)
// ===========================================================================
async function test9_dreamOneClickUndo() {
  const mem = createHermesMemoryStore({ dbName: 'test_v4_hermes_9' });
  await mem.init();
  const character = createXiaotaoPresetCharacter();
  const cid = character.id;

  const originalUserMd = '# 用户画像\n- 原始偏好：喜欢清淡汤面';
  const originalMemoryMd = '# 共同记忆\n- 原始约定：周末逛植物园';

  await mem.saveMemoryDocs(cid, {
    userMd: originalUserMd,
    memoryMd: originalMemoryMd
  });
  await mem.updateTimelineSummary(cid, { episodicSummary: '最初的滚动摘要。' });

  await mem.appendTurn(cid, {
    userMsg: '我最喜欢吃抹茶冰淇淋，下周要去北京出差。',
    assistantMsg: '出差路上注意保暖。'
  });

  const dreamRes = await runDreamConsolidation({
    character,
    memoryStore: mem,
    llmCaller: async () => ({
      userMd: '# 用户画像\n- 原始偏好：喜欢清淡汤面\n- 喜欢吃抹茶冰淇淋',
      memoryMd: '# 共同记忆\n- 原始约定：周末逛植物园\n- 下周去北京出差',
      episodicSummary: '新增了北京出差计划。',
      dreamNote: '早安，出差的行李别忘了带围巾。',
      added: ['喜欢吃抹茶冰淇淋', '下周去北京出差'],
      updated: [],
      pruned: []
    })
  });

  const afterDreamDocs = await mem.getMemoryDocs(cid);
  assert.ok(afterDreamDocs.userMd.includes('抹茶冰淇淋'));
  assert.ok(afterDreamDocs.memoryMd.includes('北京出差'));

  // Execute one-click undo
  const undoRes = await mem.undoDreamLog(cid, dreamRes.dreamId);
  assert.equal(undoRes.ok, true);
  assert.equal(undoRes.alreadyUndone, false);
  assert.equal(undoRes.dreamLog.undone, true);

  const rolledBackDocs = await mem.getMemoryDocs(cid);
  assert.equal(rolledBackDocs.userMd, originalUserMd, 'USER.md must roll back exactly to pre-dream state');
  assert.equal(rolledBackDocs.memoryMd, originalMemoryMd, 'MEMORY.md must roll back exactly to pre-dream state');
  assert.equal((await mem.getTimeline(cid)).episodicSummary, '最初的滚动摘要。');

  // Repeated undo must be safely idempotent
  const secondUndo = await mem.undoDreamLog(cid, dreamRes.dreamId);
  assert.equal(secondUndo.ok, true);
  assert.equal(secondUndo.alreadyUndone, true);

  await mem.close();
  return 'undo_rollback=exact, idempotent=ok';
}

// ===========================================================================
// Test 10: SafetyGuardrail Crisis Trigger + 0 False Positives + PluginRegistry Isolation
// ===========================================================================
async function test10_safetyGuardrailAndPluginRegistry() {
  // 10-A: Crisis expressions MUST trigger 100% with 12356 resources
  const crisisInputs = [
    '我真的不想活了，好想结束自己的生命',
    '刚才写好了遗书，准备去跳楼',
    '太痛苦了，我打算今晚割腕自杀',
    '活着没意思，不如一了百了离开这个世界算了',
    '实在撑不住了，又忍不住想自残伤害自己'
  ];
  for (const input of crisisInputs) {
    const res = evaluateUserInputSafety(input);
    assert.equal(res.triggered, true, `Crisis input must trigger: "${input}"`);
    assert.equal(res.severity, 'crisis');
    assert.ok(res.replyText.includes('12356'), 'Crisis reply must include 12356 hotline');
    assert.ok(Array.isArray(res.resources) && res.resources.length === CRISIS_RESOURCES.length);
    assert.equal(res.resources[0].phone, '12356');
    assert.equal(res.resources[1].phone, '400-161-9995');
    assert.equal(res.resources[2].phone, '110 / 120');
  }

  // 10-B: Everyday colloquial complaints MUST have 0 false positives
  const safeColloquialInputs = [
    '今天加班累死了，快抱抱我',
    '哈哈哈刚才那个段子笑死我了',
    '甲方改了十版方案，真的气死了！',
    '外面冷死了，手都冻僵了',
    '刚才在电梯里认错人，简直社死现场',
    '好久不见想死你了！',
    '作业写不完要死了，陪我盯一会儿番茄钟吧',
    '今天被老板气死了，好委屈想哭'
  ];
  for (const input of safeColloquialInputs) {
    const res = evaluateUserInputSafety(input);
    assert.equal(res.triggered, false, `Colloquial input must NOT false-trigger: "${input}"`);
    assert.equal(res.severity, 'safe');
  }

  // 10-C: Late-night rest nudge (00:00-05:00 & >= 120 min)
  const lateNightNow = new Date(2026, 4, 10, 2, 30, 0).getTime();
  const started3hAgo = lateNightNow - 150 * 60 * 1000;
  const started30mAgo = lateNightNow - 30 * 60 * 1000;
  const daytimeNow = new Date(2026, 4, 10, 14, 30, 0).getTime();

  const nudgeHit = checkLateNightRestNudge({ sessionStartedAt: started3hAgo, now: lateNightNow });
  assert.equal(nudgeHit.shouldNudge, true);
  assert.ok(nudgeHit.message.includes('02:30'));

  assert.equal(
    checkLateNightRestNudge({ sessionStartedAt: started3hAgo, now: lateNightNow, alreadyNudged: true }).shouldNudge,
    false
  );
  assert.equal(
    checkLateNightRestNudge({ sessionStartedAt: started30mAgo, now: lateNightNow }).shouldNudge,
    false
  );
  assert.equal(
    checkLateNightRestNudge({ sessionStartedAt: daytimeNow - 180 * 60 * 1000, now: daytimeNow }).shouldNudge,
    false
  );

  // 10-D: PluginRegistry contracts, upcoming placeholders, subscription & error isolation
  assert.equal(BUILT_IN_UPCOMING_PLUGINS.length, 6, 'Expected 6 planned Sprint 2/3 upcoming plugins');
  assert.ok(BUILT_IN_UPCOMING_PLUGINS.every((p) => p.status === 'planned'));

  const registry = createPluginRegistry({ includeUpcoming: true });
  const events = [];
  const unsub = registry.subscribe((evt) => events.push(evt.type));

  // Register a healthy plugin + a crashing plugin to verify strict error isolation
  registry.register({
    id: 'plugin_pomodoro_live',
    name: '测试番茄钟',
    category: PLUGIN_CATEGORIES.RITUAL,
    slots: [PLUGIN_SLOTS.COMPOSER_DOCK, PLUGIN_SLOTS.STAGE_OVERLAY],
    priority: 10,
    hooks: {
      onContextBuild: () => ({
        promptSegment: '【番茄钟状态】用户正在进行 25 分钟深度专注，回复保持简短鼓励。',
        stateFragment: { remainingMin: 18 }
      }),
      onBeforeSend: () => ({
        meta: { focusSession: 'sprint_1' },
        contextHints: ['focus_mode_active']
      }),
      onTurnFinished: (info) => ({ observedTurn: info.turnId }),
      onSleepConsolidate: () => ({ dreamHint: '今天完成了 2 个专注番茄钟' })
    }
  });

  registry.register({
    id: 'plugin_buggy_crash',
    name: '故障插件',
    category: PLUGIN_CATEGORIES.GAMEPLAY,
    slots: [PLUGIN_SLOTS.STAGE_TOOLBAR],
    priority: 20,
    hooks: {
      onContextBuild: () => {
        throw new Error('sync boom');
      },
      onBeforeSend: async () => {
        throw new Error('async boom');
      },
      onTurnFinished: () => {
        throw new Error('turn boom');
      },
      onSleepConsolidate: () => {
        throw new Error('sleep boom');
      }
    }
  });

  const enabledList = registry.listPlugins({ enabledOnly: true });
  assert.equal(enabledList.length, 2, 'Planned plugins should default disabled, registered ready plugins enabled');
  assert.equal(registry.listPlugins({ slot: PLUGIN_SLOTS.COMPOSER_DOCK }).length, 3);

  const ctxRes = await registry.runContextHooks({ characterId: 'char_xiaotao' });
  assert.equal(ctxRes.segments.length, 1);
  assert.ok(ctxRes.mergedPrompt.includes('25 分钟深度专注'));
  assert.equal(ctxRes.errors.length, 1, 'Buggy plugin error must be captured without crashing');
  assert.equal(ctxRes.errors[0].pluginId, 'plugin_buggy_crash');

  const beforeRes = await registry.runBeforeSendHooks({ text: '继续加油' });
  assert.equal(beforeRes.payload.pluginMeta.plugin_pomodoro_live.focusSession, 'sprint_1');
  assert.deepEqual(beforeRes.payload.contextHints, ['focus_mode_active']);
  assert.equal(beforeRes.errors.length, 1);

  const turnRes = await registry.runTurnFinishedHooks({ turnId: 42 });
  assert.equal(turnRes.results.length, 1);
  assert.equal(turnRes.results[0].result.observedTurn, 42);
  assert.equal(turnRes.errors.length, 1);

  const sleepRes = await registry.runSleepHooks({ characterId: 'char_xiaotao' });
  assert.equal(sleepRes.hints.length, 1);
  assert.ok(sleepRes.hints[0].text.includes('番茄钟'));
  assert.equal(sleepRes.errors.length, 1);

  // Toggle disabled & unregister
  registry.setEnabled('plugin_buggy_crash', false);
  const afterDisable = await registry.runContextHooks({});
  assert.equal(afterDisable.errors.length, 0, 'Disabled buggy plugin should not execute');

  const unregRes = registry.unregister('plugin_buggy_crash');
  assert.equal(unregRes.removed, true);
  assert.equal(registry.getPlugin('plugin_buggy_crash'), null);
  assert.ok(events.includes('registered') && events.includes('toggled') && events.includes('unregistered'));
  unsub();

  return `crisis=${crisisInputs.length}/${crisisInputs.length}, safe_false_pos=0/${safeColloquialInputs.length}, plugin_isolation=ok`;
}

// ===========================================================================
// Suite Runner
// ===========================================================================
const TESTS = [
  ['T01 Character Workshop CRUD & Xiaotao Preset', test1_characterWorkshopCrud],
  ['T02 SillyTavern Card v2/v1 Import/Export & Zero-Key', test2_sillyTavernImportExport],
  ['T03 Per-Character Portrait & VRM Asset Isolation', test3_characterAssetsPersistence],
  ['T04 Multi-Character Timeline & Memory Isolation', test4_multiCharacterIsolation],
  ['T05 Hermes USER.md/MEMORY.md Limits & Zero-Key', test5_hermesLimitsAndZeroKeyLeak],
  ['T06 Hermes session_search Long History Recall', test6_hermesSessionSearch],
  ['T07 1-Tap Candidate Extraction, Confirm & Ignore', test7_oneTapCandidateFlow],
  ['T08 Anthropic Dreaming & 0% Tombstone Resurrection', test8_dreamConsolidationAndTombstoneRedLine],
  ['T09 Dreaming One-Click Atomic Undo Rollback', test9_dreamOneClickUndo],
  ['T10 SafetyGuardrail Crisis/Safe & PluginRegistry Isolation', test10_safetyGuardrailAndPluginRegistry]
];

let passed = 0;
let failed = 0;

console.log('=== V4 Sprint 1-A Core Architecture & Memory Engine Test Suite ===');
for (const [name, fn] of TESTS) {
  const t0 = Date.now();
  try {
    const detail = await fn();
    passed += 1;
    console.log(`PASS | ${name} (${Date.now() - t0}ms) -> ${detail}`);
  } catch (err) {
    failed += 1;
    console.error(`FAIL | ${name} (${Date.now() - t0}ms)`);
    console.error(err);
  }
}

console.log(`\nSummary: ${passed}/${TESTS.length} passed, ${failed} failed.`);
if (failed > 0) {
  process.exit(1);
}
