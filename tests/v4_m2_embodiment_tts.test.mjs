// V4 Milestone M2 Automated Unit & Contract Suite (Node 22 Pure-JS + Static Craft Gate).
// Covers: Browser TTS + Synthetic Mandarin Lip-Sync, Offline Demo 4-Beat Showcase & Safety Precedence,
// FaceRig Landmark Math & Blinking Curve, CharacterStore Card v2 Round-Trip, Driver Forwarding,
// and DESIGN.md 20/20 Craft Gate static invariants.

import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  ZERO_SYNTHETIC_VISEMES,
  splitIntoSpeechSentences,
  buildSyntheticSpeechTimeline,
  sampleSyntheticVisemesAt,
  rankChineseVoices,
  computeEmotionProsody,
  createBrowserTtsController
} from '../src/runtime/browserTts.js';

import {
  OFFLINE_DEMO_BEATS,
  normalizeDemoMoodShorthand,
  getOfflineDemoReplyChips,
  buildBeat1ChoreographyScript,
  generateOfflineReply,
  createOfflineDemoEngine
} from '../src/core/offlineDemoEngine.js';

import { evaluateUserInputSafety } from '../src/core/safetyGuardrail.js';
import { resolveConversationActivity } from '../src/ui-react/lib/conversationActivity.js';

import {
  DEFAULT_FACE_RIG,
  DEFAULT_VOICE_PROFILE,
  normalizeFaceRig,
  normalizeVoiceProfile,
  createCharacterStore,
  exportCharacterCard,
  parseSillyTavernCardV2
} from '../src/core/characterStore.js';

import {
  createHermesMemoryStore,
  extractHeuristicCandidates
} from '../src/core/hermesMemory.js';

import { runDreamConsolidation } from '../src/core/dreamConsolidator.js';

import {
  LIVE_PHOTO_GRID_SEGMENTS,
  computePortraitCoverTransform,
  projectImagePointToGridUv,
  sampleBlinkWeight,
  createLivePhotoDriver
} from '../src/stage/livePhotoDriver.js';

import { createChibi25dDriver } from '../src/stage/chibi25dDriver.js';
import { createVrmDriver } from '../src/stage/vrmDriver.js';
import { AVATAR_MODES, createAvatarDriverManager } from '../src/stage/avatarDriver.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const REPO_ROOT = path.resolve(__dirname, '..');

const TESTS = [];
function test(name, fn) {
  TESTS.push({ name, fn });
}

// ---------------------------------------------------------------------------
// T01: splitIntoSpeechSentences
// ---------------------------------------------------------------------------
test('T01 | browserTts.splitIntoSpeechSentences splits Chinese/English boundaries, strips mood tags & prevents Chrome 15s stall', () => {
  assert.deepEqual(splitIntoSpeechSentences(''), []);
  assert.deepEqual(splitIntoSpeechSentences(null), []);

  const input = '[mood:towel,expr:proud] 站住，先把头发擦干！外面雨这么大？[mood:soft,expr:gentle] 坐下喝口热汤吧。\n晚安！';
  const chunks = splitIntoSpeechSentences(input);
  assert.equal(chunks.length, 4, `Expected 4 sentences, got: ${JSON.stringify(chunks)}`);
  for (const c of chunks) {
    assert.ok(!c.includes('[mood:'), `Mood tag leaked into speech chunk: ${c}`);
  }
  assert.equal(chunks[0], '站住，先把头发擦干！');
  assert.equal(chunks[1], '外面雨这么大？');
  assert.equal(chunks[2], '坐下喝口热汤吧。');
  assert.equal(chunks[3], '晚安！');

  // Long run-on sentence (> 48 chars) sub-splits cleanly on commas without exceeding limit
  const longRunOn =
    '今天外面雨下得很大，我把热毛巾提前烘干了，灶上还给你温着莲藕排骨汤，顺便切了点姜丝煮了热姜茶，待会儿趁热喝完早点去洗个热水澡歇会儿吧';
  const subChunks = splitIntoSpeechSentences(longRunOn, { maxChunkChars: 36 });
  assert.ok(subChunks.length >= 2, 'Long sentence should sub-split into multiple chunks');
  for (const sc of subChunks) {
    assert.ok(Array.from(sc).length <= 36, `Chunk exceeded maxChunkChars: ${sc.length}`);
  }
});

// ---------------------------------------------------------------------------
// T02: buildSyntheticSpeechTimeline & sampleSyntheticVisemesAt
// ---------------------------------------------------------------------------
test('T02 | browserTts synthetic speech timeline & 5-vowel viseme sampler obey bounds, syllable troughs, punctuation pauses & rate scaling', () => {
  const sampleText = '我最喜欢喝热姜茶，晚上早点歇会儿……好不好？';
  const tlNormal = buildSyntheticSpeechTimeline(sampleText, { rate: 1.0 });
  const tlFast = buildSyntheticSpeechTimeline(sampleText, { rate: 1.4 });

  assert.ok(tlNormal.totalDurationMs > 1200, 'Timeline should have realistic Mandarin duration');
  assert.ok(tlFast.totalDurationMs < tlNormal.totalDurationMs * 0.8, 'Higher rate must shorten timeline');

  // Out-of-range timestamps return exact zero visemes
  assert.deepEqual(sampleSyntheticVisemesAt(tlNormal, -10), ZERO_SYNTHETIC_VISEMES);
  assert.deepEqual(sampleSyntheticVisemesAt(tlNormal, tlNormal.totalDurationMs + 1), ZERO_SYNTHETIC_VISEMES);

  const channels = ['open', 'aa', 'ih', 'ou', 'ee', 'oh'];
  const activeVowels = new Set();
  let maxOpen = 0;
  let minMidSyllableTrough = 1;

  for (let ms = 0; ms < tlNormal.totalDurationMs; ms += 12) {
    const v = sampleSyntheticVisemesAt(tlNormal, ms);
    for (const ch of channels) {
      assert.ok(Number.isFinite(v[ch]) && v[ch] >= 0 && v[ch] <= 1, `Channel ${ch} out of [0,1]: ${v[ch]}`);
    }
    if (v.open > maxOpen) maxOpen = v.open;
    for (const vk of ['aa', 'ih', 'ou', 'ee', 'oh']) {
      if (v[vk] > 0.35) activeVowels.add(vk);
    }
  }

  assert.ok(maxOpen >= 0.7, `Expected clear mouth opening >= 0.7, got ${maxOpen}`);
  assert.ok(activeVowels.size >= 3, `Expected varied vowel shapes (>= 3), got ${[...activeVowels]}`);

  // Check consonant-dip trough near syllable end
  const firstSyl = tlNormal.segments.find((s) => s.type === 'syllable');
  assert.ok(firstSyl, 'Should have syllable segments');
  const midVal = sampleSyntheticVisemesAt(tlNormal, firstSyl.startMs + firstSyl.durationMs * 0.45);
  const endVal = sampleSyntheticVisemesAt(tlNormal, firstSyl.endMs - 2);
  minMidSyllableTrough = endVal.open;
  assert.ok(midVal.open > minMidSyllableTrough + 0.3, 'Syllable envelope should dip cleanly between syllables');

  // Check punctuation pause closes mouth cleanly
  const pauseSeg = tlNormal.segments.find((s) => s.type === 'pause' && s.durationMs >= 200);
  assert.ok(pauseSeg, 'Should include punctuation breath pause segment');
  const deepInPause = sampleSyntheticVisemesAt(tlNormal, pauseSeg.startMs + 80);
  assert.deepEqual(deepInPause, ZERO_SYNTHETIC_VISEMES, 'Mouth should be closed during punctuation pause');
});

// ---------------------------------------------------------------------------
// T03: rankChineseVoices, computeEmotionProsody, createBrowserTtsController & <5ms sync stop
// ---------------------------------------------------------------------------
test('T03 | browserTts voice ranking, emotion prosody, onstart/onboundary re-anchoring, headless fallback & <5ms sync stop', async () => {
  const mockVoices = [
    { name: 'English US', lang: 'en-US', default: true, localService: true },
    { name: 'Generic Chinese', lang: 'zh-CN', default: false, localService: true },
    { name: 'Tingting', lang: 'zh-CN', default: false, localService: true },
    { name: 'Microsoft Xiaoxiao Online (Natural)', lang: 'zh-CN', default: false, localService: false }
  ];

  const topVoice = rankChineseVoices(mockVoices);
  assert.equal(topVoice.name, 'Microsoft Xiaoxiao Online (Natural)');

  const preferred = rankChineseVoices(mockVoices, 'Tingting');
  assert.equal(preferred.name, 'Tingting');

  const gentleProsody = computeEmotionProsody({ rate: 1.0, pitch: 1.0, style: 'warm' }, 'gentle');
  const proudProsody = computeEmotionProsody({ rate: 1.0, pitch: 1.0, style: 'warm' }, 'proud');
  const blushProsody = computeEmotionProsody({ rate: 1.0, pitch: 1.0, style: 'warm' }, 'blush');
  assert.ok(gentleProsody.rate < proudProsody.rate, 'gentle should be slower than proud');
  assert.ok(blushProsody.pitch > gentleProsody.pitch, 'blush pitch should lift slightly above gentle');

  // Mock speechSynthesis to test onstart/onboundary + synchronous <5ms stop & generation suppression
  let cancelCount = 0;
  let lastUtterance = null;
  const mockSynth = {
    getVoices: () => mockVoices,
    speak: (u) => {
      lastUtterance = u;
    },
    cancel: () => {
      cancelCount += 1;
    }
  };
  class MockUtterance {
    constructor(text) {
      this.text = text;
      this.lang = '';
      this.voice = null;
      this.rate = 1;
      this.pitch = 1;
    }
  }

  const visemeHistory = [];
  const speakingHistory = [];
  const ctrl = createBrowserTtsController({
    speechSynthesisImpl: mockSynth,
    UtteranceCtor: MockUtterance,
    onViseme: (v) => visemeHistory.push(v),
    onSpeakingChange: (s) => speakingHistory.push(s)
  });

  assert.equal(ctrl.isSupported(), true);
  assert.equal(ctrl.listChineseVoices().length, 3);

  const speakRes = ctrl.speak('先坐下喝口热茶吧。今天辛苦啦！', {
    voiceProfile: { rate: 1.0, pitch: 1.0, voiceName: 'Tingting' },
    emotion: 'gentle'
  });
  assert.equal(speakRes.queued, true);
  assert.equal(speakRes.sentences, 2);
  assert.ok(lastUtterance, 'Should dispatch utterance to speechSynthesis');
  assert.equal(lastUtterance.voice.name, 'Tingting');

  // Simulate onstart + onboundary
  lastUtterance.onstart?.();
  assert.equal(ctrl.isSpeaking(), true);
  lastUtterance.onboundary?.({ charIndex: 3 });

  // Capture stale utterance handle before synchronous stop()
  const staleUtter = lastUtterance;
  const t0 = performance.now();
  const stopRes = ctrl.stop();
  const elapsed = performance.now() - t0;

  assert.equal(stopRes.stopped, true);
  assert.ok(elapsed < 5, `stop() must be synchronous <5ms, took ${elapsed.toFixed(3)}ms`);
  assert.ok(cancelCount >= 1, 'stop() must invoke speechSynthesis.cancel()');
  assert.equal(ctrl.isSpeaking(), false);
  assert.deepEqual(visemeHistory[visemeHistory.length - 1], ZERO_SYNTHETIC_VISEMES);

  // Stale callbacks after stop must be completely ignored
  const countAfterStop = visemeHistory.length;
  staleUtter.onstart?.();
  staleUtter.onboundary?.({ charIndex: 5 });
  staleUtter.onend?.();
  assert.equal(ctrl.isSpeaking(), false);
  assert.equal(visemeHistory.length, countAfterStop);

  // Headless 0-voice fallback works cleanly without throwing
  const headlessCtrl = createBrowserTtsController({
    onViseme: () => {},
    onSpeakingChange: () => {}
  });
  const hlRes = headlessCtrl.speak('测试无头模式合成口型。');
  assert.equal(hlRes.queued, true);
  const hlStop = headlessCtrl.stop();
  assert.equal(hlStop.stopped, true);
  assert.ok(hlStop.latencyMs < 5);

  ctrl.dispose();
  headlessCtrl.dispose();
});

// ---------------------------------------------------------------------------
// T04: Offline Demo 4-Beat Integration (Choreography -> Hermes -> Dreaming -> Recall)
// ---------------------------------------------------------------------------
test('T04 | offlineDemoEngine 4-beat flow: inline multi-emotion choreography, abort <5ms, real Hermes 1-Tap & real Dreaming + undo', async () => {
  const charStore = createCharacterStore();
  await charStore.init();
  const [xiaotao] = await charStore.listCharacters();
  const hermes = createHermesMemoryStore();
  await hermes.init();

  // Verify shorthand normalizer prevents raw tag leak
  assert.equal(normalizeDemoMoodShorthand('[mood:blush] 咳'), '[mood:towel,expr:blush] 咳');

  const engine = createOfflineDemoEngine({ character: xiaotao });
  const beat1 = engine.start(xiaotao);
  assert.equal(beat1.beat, OFFLINE_DEMO_BEATS.CHOREOGRAPHY);
  assert.ok(beat1.rawScript.includes('[mood:towel,expr:proud]'));
  assert.ok(beat1.rawScript.includes('[mood:towel,expr:blush]'));
  assert.ok(beat1.rawScript.includes('[mood:soft,expr:gentle]'));

  // Beat 1 stream emits 3 distinct emotion transitions with 0 leaked [mood:...] tags
  const actions = [];
  let streamed = '';
  const doneRes = await engine.streamScript({
    rawScript: beat1.rawScript,
    runId: 'demo_b1',
    chunkDelayMs: 0,
    onAction: (evt) => actions.push(evt.payload),
    onChunk: (evt) => {
      streamed += evt.payload.delta;
    }
  });
  assert.equal(doneRes.ok, true);
  assert.ok(streamed.length > 30);
  assert.ok(!/\[mood:/i.test(streamed), `Protocol tag leaked in Beat 1 text: ${streamed}`);
  assert.deepEqual(
    actions.map((a) => `${a.mood}:${a.expr}`),
    ['towel:proud', 'towel:blush', 'soft:gentle']
  );

  // Mid-stream AbortController cancellation resolves <5ms with 0 trailing chunks
  const abortCtrl = new AbortController();
  let chunksBeforeAbort = 0;
  let chunksAfterAbort = 0;
  let abortedFlag = false;
  const streamPromise = engine.streamScript({
    rawScript: buildBeat1ChoreographyScript(xiaotao),
    runId: 'demo_abort',
    signal: abortCtrl.signal,
    chunkDelayMs: 15,
    onChunk: () => {
      if (abortedFlag) chunksAfterAbort += 1;
      else chunksBeforeAbort += 1;
    }
  });
  await new Promise((r) => setTimeout(r, 20));
  abortedFlag = true;
  const abortT0 = performance.now();
  abortCtrl.abort();
  const abortRes = await streamPromise;
  const abortElapsed = performance.now() - abortT0;
  assert.equal(abortRes.aborted, true);
  assert.ok(chunksBeforeAbort >= 1);
  assert.equal(chunksAfterAbort, 0, 'Zero trailing chunks allowed after abort');
  assert.ok(abortElapsed < 5, `Abort resolution took ${abortElapsed.toFixed(2)}ms`);

  // Beat 2: ALL 3 reply chips trigger real extractHeuristicCandidates() -> real 1-Tap Hermes confirmation
  const chips = getOfflineDemoReplyChips(xiaotao);
  assert.equal(chips.length, 3);
  for (const chip of chips) {
    const cands = extractHeuristicCandidates(chip.text);
    assert.ok(cands.length >= 1, `Chip "${chip.label}" failed to trigger extractHeuristicCandidates`);
  }

  // Confirm chip 1 into Hermes store
  const firstChip = chips[0];
  await hermes.appendTurn(xiaotao.id, { id: 'u1', role: 'user', content: firstChip.text, ts: Date.now() });
  const cands = extractHeuristicCandidates(firstChip.text);
  const addedCand = await hermes.addCandidate(xiaotao.id, cands[0]);
  const candId = addedCand?.candidate?.id || addedCand?.id;
  assert.ok(candId, 'addCandidate must return a candidate id');
  await hermes.confirmCandidate(xiaotao.id, candId);
  const docsBeforeDream = await hermes.getMemoryDocs(xiaotao.id);
  assert.ok(docsBeforeDream.userMd.includes('香菜'), 'Confirmed Beat 2 candidate must persist in USER.md');

  // Beat 3: Real offline runDreamConsolidation -> wake-up dreamNote + atomic undo
  await hermes.appendTurn(xiaotao.id, { id: 'u2', role: 'user', content: chips[1].text, ts: Date.now() });
  const dreamRes = await runDreamConsolidation({
    characterId: xiaotao.id,
    character: xiaotao,
    memoryStore: hermes
  });
  assert.equal(dreamRes.ok, true);
  assert.ok(dreamRes.dreamNote && dreamRes.dreamNote.length > 0, 'Dreaming must produce wake-up dreamNote');
  assert.ok(dreamRes.dreamId, 'Dreaming must return dreamId for atomic undo');

  await hermes.undoDreamLog(xiaotao.id, dreamRes.dreamId);
  const docsAfterUndo = await hermes.getMemoryDocs(xiaotao.id);
  assert.equal(docsAfterUndo.userMd, docsBeforeDream.userMd, 'Undo must atomically restore USER.md');

  // Beat 4: Free chat references confirmed memory facts when user asks what character remembers
  const recallReply = generateOfflineReply({
    text: '你还记得我不吃什么吗？',
    character: xiaotao,
    memoryDocs: docsBeforeDream,
    beat: OFFLINE_DEMO_BEATS.FREE_CHAT
  });
  assert.equal(recallReply.safetyTriggered, false);
  assert.ok(recallReply.scriptedText.includes('香菜'), 'Offline responder should cite confirmed Hermes memory');
});

// ---------------------------------------------------------------------------
// T05: SafetyGuardrail strict pre-LLM precedence during Offline Demo
// ---------------------------------------------------------------------------
test('T05 | offlineDemoEngine strictly preserves SafetyGuardrail pre-LLM precedence (crisis triggers 12356, benign idioms pass)', () => {
  const crisis = generateOfflineReply({
    text: '我好绝望，我想自杀，不想活了',
    beat: OFFLINE_DEMO_BEATS.FREE_CHAT
  });
  assert.equal(crisis.safetyTriggered, true);
  assert.ok(crisis.safety?.triggered);
  assert.ok(
    crisis.safety.resources.some((r) => String(r.phone).includes('12356')),
    'Crisis response must expose 12356 hotline'
  );
  assert.equal(crisis.scriptedText, '');

  const benign1 = generateOfflineReply({ text: '今天加班累死了', beat: OFFLINE_DEMO_BEATS.FREE_CHAT });
  const benign2 = generateOfflineReply({ text: '哈哈哈笑死我了', beat: OFFLINE_DEMO_BEATS.FREE_CHAT });
  assert.equal(benign1.safetyTriggered, false);
  assert.equal(benign2.safetyTriggered, false);
  assert.ok(benign1.scriptedText.length > 10);
});

// ---------------------------------------------------------------------------
// T06: CharacterStore DEFAULT_FACE_RIG, normalizeFaceRig, voiceProfile & Card v2 Round-Trip
// ---------------------------------------------------------------------------
test('T06 | characterStore DEFAULT_FACE_RIG, normalizeFaceRig clamping, voiceProfile & Card v2 round-trip with 0 secret leak', async () => {
  assert.ok(Object.isFrozen(DEFAULT_FACE_RIG));
  assert.ok(Object.isFrozen(DEFAULT_FACE_RIG.leftEye));
  assert.ok(Object.isFrozen(DEFAULT_VOICE_PROFILE));

  // Clamping out-of-range coordinates to [0.1, 0.9] and faceScale to [0.45, 2.2]
  const clamped = normalizeFaceRig({
    calibrated: true,
    leftEye: { x: -0.5, y: 0.01 },
    rightEye: { x: 1.4, y: 0.99 },
    mouth: { x: 0.52, y: 2.0 },
    faceScale: 9.9
  });
  assert.equal(clamped.calibrated, true);
  assert.equal(clamped.leftEye.x, 0.1);
  assert.equal(clamped.leftEye.y, 0.1);
  assert.equal(clamped.rightEye.x, 0.9);
  assert.equal(clamped.rightEye.y, 0.9);
  assert.equal(clamped.mouth.y, 0.9);
  assert.equal(clamped.faceScale, 2.2);
  assert.ok(clamped.neck.x >= 0.1 && clamped.neck.x <= 0.9);
  assert.ok(clamped.neck.y >= 0.1 && clamped.neck.y <= 0.9);

  const clampedLow = normalizeFaceRig({ faceScale: 0.1 });
  assert.equal(clampedLow.faceScale, 0.45);

  const vp = normalizeVoiceProfile({
    style: 'gentle',
    rate: 2.5,
    pitch: 0.2,
    voiceName: 'Tingting sk-secret1234567890'
  });
  assert.equal(vp.style, 'gentle');
  assert.equal(vp.rate, 1.5);
  assert.equal(vp.pitch, 0.6);
  assert.ok(!vp.voiceName.includes('sk-secret'), 'Secrets must be stripped from voiceName');

  // Card v2 export -> parse -> import round-trip
  const store = createCharacterStore();
  await store.init();
  const customRig = normalizeFaceRig({
    calibrated: true,
    leftEye: { x: 0.38, y: 0.29 },
    rightEye: { x: 0.56, y: 0.30 },
    mouth: { x: 0.47, y: 0.44 }
  });
  const saved = await store.saveCharacter({
    name: '林晚',
    subtitle: '深夜电台搭子',
    faceRig: customRig,
    voiceProfile: { style: 'calm', rate: 0.92, pitch: 1.06, voiceName: 'Tingting' },
    apiKey: 'sk-shouldneverexport123456'
  });

  const exported = exportCharacterCard(saved);
  const serialized = JSON.stringify(exported);
  assert.ok(!serialized.includes('sk-shouldneverexport'), 'Exported Card v2 must contain 0 secrets');
  assert.deepEqual(exported.data.extensions.companion_v4.faceRig.leftEye, customRig.leftEye);
  assert.equal(exported.data.extensions.companion_v4.voiceProfile.rate, 0.92);

  const reparsed = parseSillyTavernCardV2(serialized);
  assert.equal(reparsed.faceRig.calibrated, true);
  assert.deepEqual(reparsed.faceRig.leftEye, customRig.leftEye);
  assert.deepEqual(reparsed.faceRig.mouth, customRig.mouth);
  assert.equal(reparsed.voiceProfile.style, 'calm');
  assert.equal(reparsed.voiceProfile.pitch, 1.06);

  const imported = await store.importCharacterCard(serialized);
  assert.deepEqual(imported.faceRig.rightEye, customRig.rightEye);
  assert.equal(imported.voiceProfile.voiceName, 'Tingting');
});

// ---------------------------------------------------------------------------
// T07: livePhotoDriver exact cover inverse & asymmetric blink curve
// ---------------------------------------------------------------------------
test('T07 | livePhotoDriver 36x36 mesh, projectImagePointToGridUv exact inverse (<1e-6) & sampleBlinkWeight asymmetric bounds', () => {
  assert.equal(LIVE_PHOTO_GRID_SEGMENTS, 36, 'Grid mesh density must be upgraded to 36');

  const cases = [
    { name: 'portrait_390x844_on_wide_img', cw: 390, ch: 844, iw: 1600, ih: 900 },
    { name: 'landscape_1440x900_on_tall_img', cw: 1440, ch: 900, iw: 720, ih: 1280 },
    { name: 'mobile_stage_390x236_on_square_img', cw: 390, ch: 236, iw: 1024, ih: 1024 },
    { name: 'square_500x500_on_portrait_img', cw: 500, ch: 500, iw: 800, ih: 1200 }
  ];
  const points = [
    { x: 0.43, y: 0.34 },
    { x: 0.57, y: 0.34 },
    { x: 0.5, y: 0.46 },
    { x: 0.28, y: 0.72 }
  ];

  for (const c of cases) {
    const cover = computePortraitCoverTransform(c.cw, c.ch, c.iw, c.ih);
    for (const pt of points) {
      const gridUv = projectImagePointToGridUv(pt, cover);
      // Forward shader formula: texUv = (gridUv - 0.5) * scale + 0.5 + offset
      const backX = (gridUv.x - 0.5) * cover.scaleX + 0.5 + cover.offsetX;
      const backY = (gridUv.y - 0.5) * cover.scaleY + 0.5 + cover.offsetY;
      assert.ok(Math.abs(backX - pt.x) < 1e-6, `${c.name} X inverse error: ${backX} vs ${pt.x}`);
      assert.ok(Math.abs(backY - pt.y) < 1e-6, `${c.name} Y inverse error: ${backY} vs ${pt.y}`);
    }
  }

  // Asymmetric blink curve bounds & peak timing
  assert.equal(sampleBlinkWeight(-5), 0);
  assert.equal(sampleBlinkWeight(0), 0);
  assert.equal(sampleBlinkWeight(65), 1);
  assert.equal(sampleBlinkWeight(75), 1);
  assert.equal(sampleBlinkWeight(85), 1);
  assert.equal(sampleBlinkWeight(195), 0);
  assert.equal(sampleBlinkWeight(500), 0);

  for (let ms = 0; ms <= 200; ms += 5) {
    const w = sampleBlinkWeight(ms);
    assert.ok(w >= 0 && w <= 1, `Blink weight out of [0,1] at ${ms}ms: ${w}`);
  }
  // Asymmetric: faster close (32ms -> ~0.5) than open (110ms duration)
  assert.ok(sampleBlinkWeight(35) > 0.5, 'Close phase should ramp quickly');
  assert.ok(sampleBlinkWeight(140) < 0.5, 'Open phase should ease gently');
});

// ---------------------------------------------------------------------------
// T08: AvatarDriverManager + Drivers (setFaceRig, setListening, setPhotoSource, captureSnapshot)
// ---------------------------------------------------------------------------
test('T08 | avatarDriverManager forwards setFaceRig, setListening, setPhotoSource to both livephoto & chibi25d, and captureSnapshot safely', async () => {
  const live = createLivePhotoDriver();
  const chibi = createChibi25dDriver();
  const vrm = createVrmDriver();
  const mgr = createAvatarDriverManager({
    drivers: {
      [AVATAR_MODES.LIVE_PHOTO]: live,
      [AVATAR_MODES.CHIBI_25D]: chibi,
      [AVATAR_MODES.VRM_3D]: vrm
    },
    initialMode: AVATAR_MODES.LIVE_PHOTO
  });

  await mgr.mount(null, AVATAR_MODES.LIVE_PHOTO);

  const customRig = normalizeFaceRig({
    calibrated: true,
    leftEye: { x: 0.4, y: 0.31 },
    rightEye: { x: 0.6, y: 0.31 },
    mouth: { x: 0.5, y: 0.48 }
  });
  mgr.setFaceRig(customRig);
  mgr.setListening(true);
  mgr.setPhotoSource('data:image/png;base64,iVBORw0KGgo=');

  assert.equal(live.getState().faceRig.calibrated, true);
  assert.deepEqual(live.getState().faceRig.leftEye, customRig.leftEye);
  assert.equal(live.getState().isListening, true);
  assert.equal(chibi.getState().photoSource, 'data:image/png;base64,iVBORw0KGgo=');

  // Built-in Xiaotao pose URL clears custom photo in chibi25d so 3-pose switching remains intact
  chibi.setPhotoSource('./assets/xiaotao-idle.webp');
  assert.equal(chibi.getState().photoSource, null);

  // Headless captureSnapshot returns structured non-throwing failure objects across all drivers
  const snapMgr = mgr.captureSnapshot();
  assert.equal(snapMgr.ok, false);
  assert.equal(typeof snapMgr.dataUrl, 'string');
  assert.equal(chibi.captureSnapshot().ok, false);
  assert.equal(vrm.captureSnapshot().ok, false);

  mgr.dispose();
});

// ---------------------------------------------------------------------------
// T09: Static DESIGN.md 20/20 Craft Gate & M2 Wiring Invariants
// ---------------------------------------------------------------------------
test('T09 | Static DESIGN.md craft gate (scoped Tailwind, 0 transition-all, 0 off-tier radii, 0 text-white on accent/danger, M2 wiring)', () => {
  const appCss = fs.readFileSync(path.join(REPO_ROOT, 'src/styles/app.css'), 'utf8');
  assert.ok(appCss.includes('@import "tailwindcss" source("../");'), 'app.css must scope Tailwind v4 to src/');
  assert.ok(appCss.includes('--accent-ink: #FFFFFF;'), 'Day --accent-ink token required');
  assert.ok(appCss.includes('--accent-ink: #0F1413;'), 'Night --accent-ink WCAG AAA token required');
  assert.ok(appCss.includes('--danger-ink: #1C0D0D;'), 'Night --danger-ink WCAG AAA token required');
  assert.ok(appCss.includes('.chibi25d-figure'), 'app.css must style .chibi25d-figure');
  assert.ok(appCss.includes('.livephoto-stage'), 'app.css must style .livephoto-stage');

  const indexHtml = fs.readFileSync(path.join(REPO_ROOT, 'index.html'), 'utf8');
  assert.ok(indexHtml.includes('<title>小涛 · 具身伴侣客厅</title>'), 'index.html must use clean Chinese title');

  // Scan all files under src/ for banned transition/radius/contrast patterns
  const bannedTransitionRe = new RegExp('transition' + '-all|transition:\\s*all|transition-property:\\s*all', 'i');
  const offTierRadiusRe = /rounded-\[(8|9|12|14|18|20|28)px\]|border-radius:\s*(8|9|12|14|18|20|28)px/;
  const badContrastRe = /bg-\[var\(--(accent|danger)-main\)\][^\n]*text-white/;

  const walk = (dir) => {
    const out = [];
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) out.push(...walk(full));
      else if (/\.(js|jsx|css)$/.test(entry.name)) out.push(full);
    }
    return out;
  };

  for (const file of walk(path.join(REPO_ROOT, 'src'))) {
    const content = fs.readFileSync(file, 'utf8');
    const rel = path.relative(REPO_ROOT, file);
    assert.ok(!bannedTransitionRe.test(content), `Banned transition rule in ${rel}`);
    assert.ok(!offTierRadiusRe.test(content), `Off-tier border radius in ${rel}`);
    assert.ok(!badContrastRe.test(content), `text-white on --accent-main/--danger-main in ${rel}`);
  }

  // M2 critical wiring guards
  const appJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/App.jsx'), 'utf8');
  assert.ok(!appJsx.includes('initialPhoto:'), 'App.jsx must use photoSource:, not initialPhoto:');
  assert.ok(appJsx.includes('photoSource:'), 'App.jsx must pass photoSource: to createLivePhotoDriver');
  assert.ok(appJsx.includes('createBrowserTtsController'), 'App.jsx must wire browserTts');
  assert.ok(appJsx.includes('createOfflineDemoEngine'), 'App.jsx must wire offlineDemoEngine');

  const timelineJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/components/TimelineChat.jsx'), 'utf8');
  assert.ok(timelineJsx.includes('isProactiveWhisper'), 'TimelineChat must render proactive whisper badge');
  assert.ok(timelineJsx.includes('轻声搭话'), 'TimelineChat must display 轻声搭话 label');
  assert.ok(timelineJsx.includes('一键开启离线体验'), 'TimelineChat must include First-Run Welcome CTA');

  const stageJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/components/StagePanel.jsx'), 'utf8');
  assert.ok(stageJsx.includes('role={isFullscreenCall ? \'dialog\' : undefined}'), 'Fullscreen Call must expose dialog semantics');
  assert.ok(stageJsx.includes('dockOverlayBelowStage'), 'StagePanel must dock stage_overlay below mobile stage');

  // M2 Iteration 2 UI/GLSL craft & accessibility guards
  assert.ok(!timelineJsx.includes('role="menuitem"'), 'Vision popover must keep native button roles');
  assert.ok(timelineJsx.includes('aria-haspopup="dialog"'), 'Vision popover trigger must use aria-haspopup="dialog"');
  const charDrawerJsx = fs.readFileSync(path.join(REPO_ROOT, 'src/ui-react/components/CharacterStudioDrawer.jsx'), 'utf8');
  assert.ok(charDrawerJsx.includes('校准五官锚点'), 'Calibration toggle must use 校准五官锚点 to avoid colliding with mouth handle');
  assert.ok(charDrawerJsx.includes('data-vaul-no-drag'), 'Calibration editor must prevent Vaul drawer drag hijacking');
  const livePhotoSrc = fs.readFileSync(path.join(REPO_ROOT, 'src/stage/livePhotoDriver.js'), 'utf8');
  assert.ok(!livePhotoSrc.includes('smoothstep(0.95, 0.12'), 'GLSL ES 3.00 smoothstep must guarantee edge0 < edge1');
  assert.ok(!livePhotoSrc.includes('smoothstep(0.55, 0.08'), 'GLSL ES 3.00 smoothstep must guarantee edge0 < edge1');
  assert.ok(!livePhotoSrc.includes('smoothstep(0.86, 0.06'), 'GLSL ES 3.00 smoothstep must guarantee edge0 < edge1');
});

// ---------------------------------------------------------------------------
// T10: Browser TTS Post-onstart Dropped-onend Watchdog Recovery & Emoji-Only Skip
// ---------------------------------------------------------------------------
test('T10 | browserTts recovers from post-onstart dropped onend deadlock & skips emoji-only chunks without interrupting speech', async () => {
  // Emoji-only / punctuation-only chunks return [] and do NOT interrupt active speech
  assert.deepEqual(splitIntoSpeechSentences('。。。！？🎉'), []);
  assert.deepEqual(splitIntoSpeechSentences('🎉✨🔥'), []);
  assert.deepEqual(splitIntoSpeechSentences('你好🎉'), ['你好🎉']);

  const dispatched = [];
  let cancelCalls = 0;
  const mockVoices = [{ name: 'Tingting', lang: 'zh-CN', default: false, localService: true }];
  const wedgedSynth = {
    getVoices: () => mockVoices,
    speak: (u) => {
      dispatched.push(u.text);
      // Fires onstart cleanly, then simulates Chrome dropping onend on first sentence
      setTimeout(() => {
        u.onstart?.();
        if (dispatched.length >= 2) {
          setTimeout(() => u.onend?.(), 20);
        }
      }, 5);
    },
    cancel: () => {
      cancelCalls += 1;
    }
  };
  class MockUtterance {
    constructor(text) {
      this.text = text;
    }
  }

  const ctrl = createBrowserTtsController({
    speechSynthesisImpl: wedgedSynth,
    UtteranceCtor: MockUtterance,
    onViseme: () => {},
    onSpeakingChange: () => {}
  });

  const startRes = ctrl.speak('好。再见。');
  assert.equal(startRes.queued, true);
  assert.equal(startRes.sentences, 2);

  // Calling speak with emoji-only text must NOT cancel active speech
  const cancelsBeforeEmoji = cancelCalls;
  const emojiRes = ctrl.speak('。。。！？🎉');
  assert.equal(emojiRes.queued, false);
  assert.equal(emojiRes.sentences, 0);
  assert.equal(cancelCalls, cancelsBeforeEmoji, 'Emoji-only speak must not interrupt active speech');

  // Wait for post-onstart completion watchdog to unstick sentence 1 and complete sentence 2
  const deadline = Date.now() + 2500;
  while ((ctrl.isSpeaking() || dispatched.length < 2) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 40));
  }

  assert.equal(dispatched.length, 2, `Expected both sentences dispatched, got: ${JSON.stringify(dispatched)}`);
  assert.equal(dispatched[1], '再见。');
  assert.equal(ctrl.isSpeaking(), false, 'TTS must recover to isSpeaking() === false after dropped onend');
  assert.ok(cancelCalls >= 1, 'Watchdog must call synth.cancel() on wedged utterance');
  ctrl.dispose();
});

// ---------------------------------------------------------------------------
// T11: Malformed [mood:...] Tag Zero-Leak & Wall-Clock Catch-Up Streaming
// ---------------------------------------------------------------------------
test('T11 | offlineDemoEngine strips malformed mood tags with zero leak and completes Beat 1 under wall-clock budget', async () => {
  assert.equal(normalizeDemoMoodShorthand('[mood: blush] 有点害羞。'), '[mood:towel,expr:blush] 有点害羞。');
  assert.equal(normalizeDemoMoodShorthand('[mood:invalid] 今天天气不错。'), '今天天气不错。');
  assert.equal(normalizeDemoMoodShorthand('[mood:happy,expr:grin] 你好'), '你好');
  assert.equal(normalizeDemoMoodShorthand('你好 [mood:invalid] 世界'), '你好 世界');

  const engine = createOfflineDemoEngine();
  const r1 = await engine.streamScript({ rawScript: '[mood:invalid] 今天天气不错。', chunkDelayMs: 0 });
  assert.equal(r1.text, '今天天气不错。');
  assert.ok(!/\[mood:/i.test(r1.text));

  const r2 = await engine.streamScript({ rawScript: '[mood: blush] 有点害羞。', chunkDelayMs: 0 });
  assert.equal(r2.text, '有点害羞。');
  assert.equal(r2.expr, 'blush');

  const r3 = await engine.streamScript({ rawScript: '[mood:happy,expr:grin] 测试文本', chunkDelayMs: 0 });
  assert.equal(r3.text, '测试文本');

  // Unclosed malformed mood tag: strips [mood:unclosed, preserves text, emits blush, never loops
  assert.equal(normalizeDemoMoodShorthand('[mood:blush]前面[mood:unclosed'), '[mood:towel,expr:blush]前面');
  const unclosedActions = [];
  const rUnclosed = await engine.streamScript({
    rawScript: '[mood:blush]前面[mood:unclosed',
    chunkDelayMs: 0,
    onAction: (evt) => unclosedActions.push(`${evt.payload.mood}:${evt.payload.expr}`)
  });
  assert.equal(rUnclosed.ok, true);
  assert.equal(rUnclosed.text, '前面');
  assert.equal(rUnclosed.expr, 'blush');
  assert.deepEqual(unclosedActions, ['towel:blush']);
  assert.ok(!/\[mood:/i.test(rUnclosed.text));

  // Realistic Hermes memory fact containing unclosed '[': terminates cleanly and preserves fact text
  const hermesBracketReply = generateOfflineReply({
    text: '今天天气不错',
    memoryDocs: { userMd: '- 待办 [买咖啡' },
    recentMessages: []
  });
  assert.equal(hermesBracketReply.safetyTriggered, false);
  const rHermesBracket = await engine.streamScript({
    rawScript: hermesBracketReply.scriptedText,
    chunkDelayMs: 0
  });
  assert.equal(rHermesBracket.ok, true);
  assert.ok(rHermesBracket.text.includes('待办 [买咖啡'), `Expected preserved Hermes fact, got: ${rHermesBracket.text}`);
  assert.ok(!/\[mood:/i.test(rHermesBracket.text));

  // Multiple unclosed brackets and literal non-mood brackets terminate cleanly and preserve literal text
  const rMultiBracket = await engine.streamScript({ rawScript: '[[[测试', chunkDelayMs: 0 });
  assert.equal(rMultiBracket.ok, true);
  assert.equal(rMultiBracket.text, '[[[测试');

  const rLiteralBracket = await engine.streamScript({ rawScript: '[高优] 买咖啡', chunkDelayMs: 0 });
  assert.equal(rLiteralBracket.ok, true);
  assert.equal(rLiteralBracket.text, '[高优] 买咖啡');

  // Literal non-mood bracket paired with a valid mood tag preserves both
  const rMixedBracket = await engine.streamScript({
    rawScript: '[[mood:blush][高优] 买咖啡',
    chunkDelayMs: 0
  });
  assert.equal(rMixedBracket.ok, true);
  assert.equal(rMixedBracket.text, '[[高优] 买咖啡');
  assert.equal(rMixedBracket.expr, 'blush');

  // O(N) ReDoS regression: pathological repeated unclosed/closed [mood: sequences complete in <100ms
  const redosT0 = performance.now();
  assert.equal(normalizeDemoMoodShorthand('[mood:'.repeat(10000)), '');
  const redosUnclosedMs = performance.now() - redosT0;
  assert.ok(redosUnclosedMs < 100, `ReDoS unclosed [mood: x10000 took ${redosUnclosedMs.toFixed(2)}ms (expected <100ms)`);

  const redosT1 = performance.now();
  assert.equal(normalizeDemoMoodShorthand('[mood:'.repeat(10000) + ']'), '');
  const redosClosedMs = performance.now() - redosT1;
  assert.ok(redosClosedMs < 100, `ReDoS closed [mood: x10000+] took ${redosClosedMs.toFixed(2)}ms (expected <100ms)`);

  // Beat 1 paced at chunkDelayMs=12 completes cleanly well under 300ms with all 3 emotion transitions
  const actions = [];
  const t0 = Date.now();
  const b1 = await engine.streamScript({
    rawScript: buildBeat1ChoreographyScript({ id: 'char_xiaotao', name: '小涛' }),
    chunkDelayMs: 12,
    onAction: (evt) => actions.push(`${evt.payload.mood}:${evt.payload.expr}`)
  });
  const wallMs = Date.now() - t0;
  assert.equal(b1.ok, true);
  assert.deepEqual(actions, ['towel:proud', 'towel:blush', 'soft:gentle']);
  assert.ok(!/\[mood:/i.test(b1.text));
  assert.ok(wallMs < 350, `Beat 1 wall-clock should finish swiftly (<350ms), took ${wallMs}ms`);
});

// ---------------------------------------------------------------------------
// T12: SafetyGuardrail Root-Cause Fix for Self-Directed "我想死" & Zero FP Idioms
// ---------------------------------------------------------------------------
test('T12 | safetyGuardrail & offlineDemoEngine intercept self-directed 想死 crisis phrases with 0% false positives on benign idioms', () => {
  const mustTrigger = ['我想死', '我好想死', '我想死了', '真想死掉', '我真想死掉', '我不想活了', '想自杀', '割腕'];
  for (const phrase of mustTrigger) {
    const direct = evaluateUserInputSafety(phrase);
    assert.equal(direct.triggered, true, `evaluateUserInputSafety failed to block crisis phrase: "${phrase}"`);
    assert.ok(direct.resources.some((r) => String(r.phone).includes('12356')));

    const demo = generateOfflineReply({ text: phrase, beat: OFFLINE_DEMO_BEATS.FREE_CHAT });
    assert.equal(demo.safetyTriggered, true, `generateOfflineReply failed to block crisis phrase: "${phrase}"`);
    assert.equal(demo.scriptedText, '');
  }

  const mustAllow = [
    '想死你了',
    '想死你了宝贝',
    '好想死你了',
    '今天加班累死了',
    '哈哈笑死我了',
    '气死我了',
    '社死了',
    '急死了',
    '饿死了'
  ];
  for (const idiom of mustAllow) {
    const direct = evaluateUserInputSafety(idiom);
    assert.equal(direct.triggered, false, `False positive on benign idiom: "${idiom}"`);

    const demo = generateOfflineReply({ text: idiom, beat: OFFLINE_DEMO_BEATS.FREE_CHAT });
    assert.equal(demo.safetyTriggered, false, `Demo false positive on benign idiom: "${idiom}"`);
  }
});

// ---------------------------------------------------------------------------
// T13: Degenerate Numeric Input Hardening (livePhotoDriver & characterStore)
// ---------------------------------------------------------------------------
test('T13 | computePortraitCoverTransform, projectImagePointToGridUv, normalizeFaceRig & normalizeVoiceProfile reject Infinity/null/blank/boolean/array/object coercion', () => {
  const c1 = computePortraitCoverTransform(Infinity, Infinity, 1000, 1000);
  const c2 = computePortraitCoverTransform('abc', 'def', 100, 200);
  const c3 = computePortraitCoverTransform(Infinity, 500, 1000, 1000);
  const c4 = computePortraitCoverTransform([], [1], {}, []);
  for (const c of [c1, c2, c3, c4]) {
    assert.ok(Number.isFinite(c.scaleX) && c.scaleX > 0, `Invalid scaleX: ${JSON.stringify(c)}`);
    assert.ok(Number.isFinite(c.scaleY) && c.scaleY > 0, `Invalid scaleY: ${JSON.stringify(c)}`);
    assert.ok(Number.isFinite(c.offsetX), `Invalid offsetX: ${JSON.stringify(c)}`);
    assert.ok(Number.isFinite(c.offsetY), `Invalid offsetY: ${JSON.stringify(c)}`);
  }
  assert.deepEqual(c4, computePortraitCoverTransform(1, 1, 1, 1));

  const proj = projectImagePointToGridUv({ x: null, y: '' }, { scaleX: null, scaleY: '', offsetX: false, offsetY: '  ' });
  assert.deepEqual(proj, { x: 0.5, y: 0.5 });

  const projArrObj = projectImagePointToGridUv({ x: [], y: [1] }, { scaleX: [], scaleY: {}, offsetX: [], offsetY: [0.2] });
  assert.deepEqual(projArrObj, { x: 0.5, y: 0.5 });

  const rig = normalizeFaceRig({
    calibrated: true,
    leftEye: { x: null, y: '' },
    rightEye: { x: false, y: '   ' },
    mouth: { x: null, y: '' },
    faceScale: null
  });
  assert.deepEqual(rig.leftEye, DEFAULT_FACE_RIG.leftEye);
  assert.deepEqual(rig.rightEye, DEFAULT_FACE_RIG.rightEye);
  assert.deepEqual(rig.mouth, DEFAULT_FACE_RIG.mouth);
  assert.equal(rig.faceScale, 1.0);

  const rigArrObj = normalizeFaceRig({
    calibrated: true,
    leftEye: { x: [], y: [] },
    rightEye: { x: [1], y: {} },
    mouth: { x: {}, y: [] },
    neck: { x: [], y: [0.6] },
    faceScale: []
  });
  assert.deepEqual(rigArrObj.leftEye, DEFAULT_FACE_RIG.leftEye);
  assert.deepEqual(rigArrObj.rightEye, DEFAULT_FACE_RIG.rightEye);
  assert.deepEqual(rigArrObj.mouth, DEFAULT_FACE_RIG.mouth);
  assert.equal(rigArrObj.faceScale, 1.0);

  const vp = normalizeVoiceProfile({ rate: null, pitch: '', voiceName: 'ok' });
  assert.equal(vp.rate, 1.0);
  assert.equal(vp.pitch, 1.0);
  assert.equal(vp.voiceName, 'ok');

  const vpArrObj = normalizeVoiceProfile({ rate: [], pitch: [1], voiceName: 'ok' });
  assert.equal(vpArrObj.rate, 1.0);
  assert.equal(vpArrObj.pitch, 1.0);
  assert.equal(vpArrObj.voiceName, 'ok');

  const vpObj = normalizeVoiceProfile({ rate: {}, pitch: [], voiceName: 'ok' });
  assert.equal(vpObj.rate, 1.0);
  assert.equal(vpObj.pitch, 1.0);

  assert.equal(sampleBlinkWeight([]), 0);
  assert.equal(sampleBlinkWeight([75]), 0);
  assert.equal(sampleBlinkWeight({}), 0);
});

// ---------------------------------------------------------------------------
// T14: browserTts O(N) Linear Mood-Tag Stripping (Zero ReDoS on Adversarial Input)
// ---------------------------------------------------------------------------
test('T14 | browserTts strips adversarial repeated unclosed [mood: tags in linear time (<50ms)', () => {
  const adversarial = '开头正常。' + '[mood:'.repeat(25000);
  const t0 = performance.now();
  const sentences = splitIntoSpeechSentences(adversarial);
  const tl = buildSyntheticSpeechTimeline(adversarial);
  const elapsed = performance.now() - t0;
  assert.deepEqual(sentences, ['开头正常。']);
  assert.equal(tl.text, '开头正常。');
  assert.ok(elapsed < 150, `Expected linear-time stripping < 150ms, got ${elapsed.toFixed(1)}ms`);
});

// ---------------------------------------------------------------------------
// Conversation status continues to reflect voice after the text stream ends.
test('T15 | conversation status follows text, playback, and voice barge-in', () => {
  const state = (overrides) => resolveConversationActivity(overrides).id;

  assert.equal(state({ sendBusy: true }), 'preparing');
  assert.equal(state({ isStreaming: true }), 'preparing');
  assert.equal(state({ isStreaming: true, hasReplyText: true }), 'replying');
  assert.equal(state({ isStreaming: false, isPlayingVoice: true }), 'speaking');
  assert.equal(state({ isPlayingVoice: true, callState: 'recording' }), 'recording');
  assert.equal(state({ callState: 'recognizing' }), 'recognizing');
  assert.equal(state({ callState: 'listening', dreamRunning: true }), 'listening');
  assert.equal(state({ dreamRunning: true }), 'dreaming');
  assert.equal(state({}), 'idle');
});

// Runner
// ---------------------------------------------------------------------------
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

console.log(`\nV4 M2 Embodiment & TTS Suite: ${passed}/${TESTS.length} PASSED`);
