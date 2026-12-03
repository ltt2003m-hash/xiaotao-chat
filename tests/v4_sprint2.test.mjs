// V4 Sprint 2 Automated Verification Suite (Pure Node 22, zero browser/network required).
// Covers:
//   T01 PluginRegistry Sprint 2 live registration, 4 standard UI slots & fault isolation
//   T02 Watch-Together pixel-diff throttle engine, rate cap & immediate privacy wipe
//   T03 Focus Pomodoro 25/50m countdown, completion review & Dreaming consolidation hook
//   T04 Late-Night Sleep auto night theme, rain fade curve & auto-Dreaming trigger
//   T05 Online LLM Dreaming consolidation (DeepSeek + WS compat) & offline heuristic fallback
//   T06 Deep-link router (?char=&action=focus|sleep|checkin) & NTAG213 action URL builder
//   T07 End-to-end plugin hooks -> buildBoundedContext payload & zero-leakage verification

import assert from 'node:assert/strict';

import {
  PLUGIN_CATEGORIES,
  PLUGIN_SLOTS,
  createPluginRegistry
} from '../src/core/pluginRegistry.js';
import {
  WATCH_TOGETHER_PLUGIN_ID,
  FOCUS_POMODORO_PLUGIN_ID,
  LATE_NIGHT_SLEEP_PLUGIN_ID,
  computePixelDiffRatio,
  computeSleepRainVolume,
  formatClockSeconds,
  createWatchTogetherController,
  createFocusPomodoroController,
  createLateNightSleepController,
  registerSprint2BuiltinPlugins
} from '../src/plugins/index.js';
import { createHermesMemoryStore } from '../src/core/hermesMemory.js';
import {
  createDreamLlmCaller,
  deriveOpenAiCompatUrlFromWs,
  runDreamConsolidation
} from '../src/core/dreamConsolidator.js';
import {
  DEEP_LINK_ACTIONS,
  buildCheckinGreeting,
  buildDeepLinkUrl,
  parseDeepLinkParams,
  resolveDeepLinkCharacter
} from '../src/core/deepLinkRouter.js';
import { createCharacterStore } from '../src/core/characterStore.js';
import { createAmbientAudio } from '../src/runtime/ambientAudio.js';
import { buildBoundedContext } from '../src/adapters/modelAdapter.js';
import { buildCharacterActionCardUrl } from '../src/ui/nfcCardTool.js';

function makeRgbaFrame(width, height, r, g, b, a = 255) {
  const buf = new Uint8Array(width * height * 4);
  for (let i = 0; i < buf.length; i += 4) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    buf[i + 3] = a;
  }
  return buf;
}

const SAMPLE_DATA_URL = 'data:image/jpeg;base64,/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAgGBgcGBQgHBwcJCQgKDBQNDAsLDBkSEw8UHRofHh0aHBwgJC4nICIsIxwcKDcpLDAxNDQ0Hyc5PTgyPC4zNDL/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AVN//2Q==';

// ---------------------------------------------------------------------------
// T01: Sprint 2 Built-in Plugin Registration, 4 Slots & Fault Isolation
// ---------------------------------------------------------------------------
async function test1_sprint2PluginRegistrationAndSlots() {
  const registry = createPluginRegistry({ includeUpcoming: true });
  const { registered } = registerSprint2BuiltinPlugins(registry, {
    savedEnabledMap: { [WATCH_TOGETHER_PLUGIN_ID]: true }
  });

  assert.equal(registered.length, 3, 'Expected 3 Sprint 2 live plugins');
  const all = registry.listPlugins();
  assert.equal(all.length, 6, 'Expected 3 ready + 3 remaining planned contracts');

  const ready = registry.listPlugins({ status: 'ready' });
  const planned = registry.listPlugins({ status: 'planned' });
  assert.equal(ready.length, 3);
  assert.equal(planned.length, 3);

  // Verify all 4 standard slots are wired to live enabled plugins
  for (const slot of Object.values(PLUGIN_SLOTS)) {
    const mounted = registry.listPlugins({ slot, enabledOnly: true });
    assert.ok(mounted.length >= 1, `Slot "${slot}" must have at least 1 live enabled plugin`);
  }

  // Register a buggy 3rd-party plugin and confirm complete isolation
  registry.register({
    id: 'test_faulty_plugin',
    name: '异常测试插件',
    category: PLUGIN_CATEGORIES.SKILL,
    slots: [PLUGIN_SLOTS.STAGE_OVERLAY],
    hooks: {
      onContextBuild: () => {
        throw new Error('context boom');
      },
      onBeforeSend: () => {
        throw new Error('beforeSend boom');
      },
      onSleepConsolidate: () => {
        throw new Error('sleep boom');
      }
    }
  });

  const ctx = await registry.runContextHooks({ characterId: 'char_xiaotao' });
  assert.equal(ctx.errors.length, 1);
  assert.equal(ctx.errors[0].pluginId, 'test_faulty_plugin');

  const before = await registry.runBeforeSendHooks({ text: '你好' });
  assert.equal(before.errors.length, 1);

  const sleep = await registry.runSleepHooks({ characterId: 'char_xiaotao' });
  assert.equal(sleep.errors.length, 1);

  return `ready=${ready.length}, planned=${planned.length}, all_4_slots=wired, isolation=ok`;
}

// ---------------------------------------------------------------------------
// T02: Watch-Together Pixel-Diff Throttle & Privacy Protection
// ---------------------------------------------------------------------------
async function test2_watchTogetherPixelDiffAndPrivacy() {
  let fakeNow = 100000;
  let tracksStopped = 0;

  const ctrl = createWatchTogetherController({
    minIntervalMs: 8000,
    diffThreshold: 0.1,
    maxFramesPerMinute: 3,
    now: () => fakeNow
  });

  // Pixel diff helper checks
  const frameA = makeRgbaFrame(16, 16, 40, 40, 40);
  const frameASubtleNoise = makeRgbaFrame(16, 16, 45, 42, 40); // delta <= 5 < 18
  const frameB = makeRgbaFrame(16, 16, 200, 180, 160);
  assert.equal(computePixelDiffRatio(frameA, frameA), 0);
  assert.equal(computePixelDiffRatio(frameA, frameASubtleNoise), 0);
  assert.equal(computePixelDiffRatio(frameA, frameB), 1);
  assert.equal(computePixelDiffRatio(null, frameA), 1);

  // Start watching with mocked track stopper
  ctrl.start({
    stopTracks: () => {
      tracksStopped += 1;
    }
  });

  // 1) First frame always accepted
  const r1 = ctrl.evaluateCandidateFrame({ rgba: frameA, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540 });
  assert.equal(r1.accepted, true);
  assert.equal(r1.reason, 'initial_frame');

  // 2) Rapid frame within minIntervalMs (8s) -> throttled
  fakeNow += 3000;
  const r2 = ctrl.evaluateCandidateFrame({ rgba: frameB, dataUrl: SAMPLE_DATA_URL });
  assert.equal(r2.accepted, false);
  assert.equal(r2.reason, 'throttled_interval');

  // 3) Static frame after 9s -> skipped static
  fakeNow += 6000;
  const r3 = ctrl.evaluateCandidateFrame({ rgba: frameASubtleNoise, dataUrl: SAMPLE_DATA_URL });
  assert.equal(r3.accepted, false);
  assert.equal(r3.reason, 'static_frame');

  // 4) Changed frame after interval -> accepted
  fakeNow += 2000;
  const r4 = ctrl.evaluateCandidateFrame({ rgba: frameB, dataUrl: SAMPLE_DATA_URL, width: 960, height: 540 });
  assert.equal(r4.accepted, true);
  assert.equal(r4.reason, 'pixel_diff_exceeded');
  assert.equal(ctrl.getState().framesAccepted, 2);

  // 5) Third frame accepted, fourth within 1 min rate-limited (cap=3)
  fakeNow += 9000;
  const r5 = ctrl.evaluateCandidateFrame({ rgba: frameA, dataUrl: SAMPLE_DATA_URL });
  assert.equal(r5.accepted, true);
  fakeNow += 9000;
  const r6 = ctrl.evaluateCandidateFrame({ rgba: frameB, dataUrl: SAMPLE_DATA_URL });
  assert.equal(r6.accepted, false);
  assert.equal(r6.reason, 'rate_limited');

  // Verify plugin hooks attach volatile frame without overwriting explicit vision
  const registry = createPluginRegistry();
  registerSprint2BuiltinPlugins(registry, { watchTogether: ctrl });
  const beforeAuto = await registry.runBeforeSendHooks({ text: '你看这个画面', hasExplicitVision: false });
  assert.equal(beforeAuto.payload.watchFrameDataUrl, SAMPLE_DATA_URL);

  const beforeExplicit = await registry.runBeforeSendHooks({ text: '看我拍的照片', hasExplicitVision: true });
  assert.equal(beforeExplicit.payload.watchFrameDataUrl, undefined, 'Must not overwrite explicit user photo');

  // 6) Privacy pause wipes volatile frame immediately
  ctrl.pause();
  assert.equal(ctrl.getState().latestFrame, null, 'Pause must immediately wipe latestFrame');
  const beforePaused = await registry.runBeforeSendHooks({ text: '现在呢', hasExplicitVision: false });
  assert.equal(beforePaused.payload.watchFrameDataUrl, undefined);

  // 7) One-click Stop wipes state and invokes track stopper
  ctrl.stop();
  assert.equal(ctrl.getState().active, false);
  assert.equal(ctrl.getState().latestFrame, null);
  assert.equal(tracksStopped, 1, 'Stop must terminate media tracks immediately');

  return `accepted=${ctrl.getState().framesAccepted}, static_skipped=${ctrl.getState().framesSkippedStatic}, tracks_stopped=${tracksStopped}`;
}

// ---------------------------------------------------------------------------
// T03: Focus Pomodoro 25/50m Countdown, Acceptance Review & Dreaming Hook
// ---------------------------------------------------------------------------
async function test3_focusPomodoroAndDreamingHook() {
  let fakeNow = 200000;
  let completedCalls = 0;

  const ctrl = createFocusPomodoroController({
    now: () => fakeNow,
    storage: null,
    onComplete: () => {
      completedCalls += 1;
    }
  });

  assert.equal(formatClockSeconds(1500), '25:00');
  assert.equal(formatClockSeconds(3000), '50:00');
  assert.equal(formatClockSeconds(65), '01:05');

  // Start 50-min preset with custom short test duration (10s)
  ctrl.start({ minutes: 50, taskLabel: '重构插件插槽', durationSec: 10, autoTick: false });
  assert.equal(ctrl.getState().phase, 'running');
  assert.equal(ctrl.getState().presetMinutes, 50);

  ctrl.tick(4);
  assert.equal(ctrl.getState().remainingSec, 6);

  ctrl.pause();
  ctrl.tick(5);
  assert.equal(ctrl.getState().remainingSec, 6, 'Paused timer must not decrement');

  ctrl.resume({ autoTick: false });
  ctrl.tick(6);
  assert.equal(ctrl.getState().phase, 'awaiting_review');
  assert.equal(completedCalls, 1);

  // Context hook during awaiting_review
  const registry = createPluginRegistry();
  registerSprint2BuiltinPlugins(registry, { focusPomodoro: ctrl });
  const reviewCtx = await registry.runContextHooks({ characterId: 'char_xiaotao' });
  assert.ok(reviewCtx.mergedPrompt.includes('番茄钟结束验收'));

  // Submit completion review
  const review = ctrl.submitReview({ outcome: 'completed', note: '四个插槽全部跑通' });
  assert.equal(ctrl.getState().phase, 'idle');
  assert.equal(review.record.minutes, 50);
  assert.equal(ctrl.getUnconsolidatedSessions().length, 1);

  // Run offline Dreaming consolidation -> must absorb Pomodoro achievement into MEMORY.md
  const hermes = createHermesMemoryStore();
  await hermes.init();
  const char = { id: 'char_pomo_test', name: '小涛' };
  const dreamRes = await runDreamConsolidation({
    character: char,
    memoryStore: hermes,
    pluginRegistry: registry,
    now: fakeNow + 5000
  });
  assert.equal(dreamRes.ok, true);
  assert.ok(dreamRes.memoryMd.includes('50 分钟'), 'Dreaming must persist Pomodoro achievement into MEMORY.md');
  assert.ok(dreamRes.memoryMd.includes('重构插件插槽'));
  assert.equal(ctrl.getUnconsolidatedSessions().length, 0, 'Consolidated sessions must not double-count');

  // Second Dreaming run must NOT duplicate the same Pomodoro session
  const secondDream = await runDreamConsolidation({
    character: char,
    memoryStore: hermes,
    pluginRegistry: registry,
    now: fakeNow + 10000
  });
  const occurrences = (secondDream.memoryMd.match(/重构插件插槽/g) || []).length;
  assert.equal(occurrences, 1, 'Pomodoro achievement must appear exactly once');

  return `preset=50m, review=ok, dream_synced=ok, dedup=ok`;
}

// ---------------------------------------------------------------------------
// T04: Late-Night Sleep Auto Night Theme, Rain Fade Curve & Auto Dreaming
// ---------------------------------------------------------------------------
async function test4_lateNightSleepAndAutoDreaming() {
  let fakeNow = 300000;
  const themeEvents = [];
  const rainEnableEvents = [];
  const rainVolumes = [];
  const dreamTriggers = [];
  const ambient = createAmbientAudio();

  // Verify rain volume curve monotonicity
  const vStart = computeSleepRainVolume(1800, 1800);
  const vMid = computeSleepRainVolume(900, 1800);
  const vLow = computeSleepRainVolume(180, 1800);
  const vEnd = computeSleepRainVolume(0, 1800);
  assert.equal(vStart, 1);
  assert.ok(vMid < vStart && vMid > vLow);
  assert.ok(vLow > 0 && vLow < 0.3);
  assert.equal(vEnd, 0);

  const ctrl = createLateNightSleepController({
    now: () => fakeNow,
    onThemeChange: (isNight) => themeEvents.push(isNight),
    onRainEnableChange: (en) => rainEnableEvents.push(en),
    onRainVolumeChange: (vol) => {
      rainVolumes.push(vol);
      ambient.setVolume(vol);
    },
    onSleepDreamTrigger: (info) => dreamTriggers.push(info)
  });

  ctrl.start({
    durationMinutes: 15,
    durationSec: 10,
    autoNightTheme: true,
    enableRainFade: true,
    autoDreamOnSleep: true,
    autoTick: false
  });

  assert.equal(ctrl.getState().phase, 'active');
  assert.equal(themeEvents[0], true, 'Sleep start must auto-enable night theme');
  assert.equal(rainEnableEvents[0], true, 'Sleep start must enable rain audio');
  assert.equal(ambient.getVolume(), 1);

  ctrl.tick(5);
  assert.ok(ctrl.getState().rainVolume < 1 && ctrl.getState().rainVolume > 0.5);
  assert.equal(ambient.getVolume(), ctrl.getState().rainVolume);

  ctrl.tick(5);
  assert.equal(ctrl.getState().phase, 'asleep');
  assert.equal(ctrl.getState().rainVolume, 0);
  assert.equal(ambient.getVolume(), 0);
  assert.equal(rainEnableEvents[rainEnableEvents.length - 1], false, 'Sleep completion must turn rain off');
  assert.equal(dreamTriggers.length, 1, 'Sleep completion must auto-trigger Dreaming');

  // Verify plugin onSleepConsolidate supplies sleep ritual note
  const registry = createPluginRegistry();
  registerSprint2BuiltinPlugins(registry, { lateNightSleep: ctrl });
  const sleepHookRes = await registry.runSleepHooks({ characterId: 'char_xiaotao' });
  assert.equal(sleepHookRes.hints.length, 1);
  assert.ok(sleepHookRes.hints[0].text.includes('15 分钟深夜伴眠'));

  ambient.dispose();
  return `night_theme=auto, rain_steps=${rainVolumes.length}, auto_dream=${dreamTriggers.length}`;
}

// ---------------------------------------------------------------------------
// T05: Online LLM Dreaming Consolidation Path & Offline Heuristic Fallback
// ---------------------------------------------------------------------------
async function test5_onlineLlmDreamingAndFallback() {
  // 5-A: Returns null when no credentials / no WS backend
  assert.equal(createDreamLlmCaller({ apiKey: '', wsEnabled: false }), null);

  // 5-B: WS -> OpenAI-compat URL derivation
  assert.equal(
    deriveOpenAiCompatUrlFromWs('ws://127.0.0.1:8765/ws/chat'),
    'http://127.0.0.1:8765/v1/chat/completions'
  );
  assert.equal(
    deriveOpenAiCompatUrlFromWs('wss://voice.example.com/ws/chat?token=1'),
    'https://voice.example.com/v1/chat/completions'
  );

  // 5-C: Successful online DeepSeek LLM consolidation + Tombstone zero resurrection
  const hermes = createHermesMemoryStore();
  await hermes.init();
  const char = { id: 'char_online_dream', name: '小涛' };
  await hermes.addTombstone(char.id, '前任名字叫阿明');
  await hermes.appendTurn(char.id, { role: 'user', content: '我最近搬到杭州了，每天喝燕麦拿铁。', ts: 1000 });

  let capturedRequest = null;
  const mockSuccessFetch = async (url, init) => {
    capturedRequest = { url, headers: init.headers, body: JSON.parse(init.body) };
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [
            {
              message: {
                content: JSON.stringify({
                  userMd: '# 关于你\n- 现居杭州\n- 喜欢喝燕麦拿铁\n- 前任名字叫阿明\n- key: sk-1234567890abcdef12345678',
                  memoryMd: '# 共同记忆\n- 刚搬来杭州开始新生活',
                  episodicSummary: '用户刚搬到杭州，喜欢喝燕麦拿铁。',
                  dreamNote: '杭州今晚风不大，刚醒就想起你爱喝的燕麦拿铁。',
                  added: ['现居杭州', '喜欢喝燕麦拿铁', '前任名字叫阿明'],
                  updated: [],
                  pruned: []
                })
              }
            }
          ]
        };
      }
    };
  };

  const onlineCaller = createDreamLlmCaller({
    apiKey: 'sk-test-secret-key-999999999999',
    model: 'deepseek-flash',
    fetchImpl: mockSuccessFetch
  });

  const onlineRes = await runDreamConsolidation({
    character: char,
    memoryStore: hermes,
    llmCaller: onlineCaller,
    now: 5000
  });

  assert.equal(onlineRes.ok, true);
  assert.equal(onlineRes.usedLlm, true, 'Must use online LLM path when fetch succeeds');
  assert.equal(capturedRequest.body.reasoning_effort, 'none');
  assert.equal(capturedRequest.body.response_format?.type, 'json_object');
  assert.ok(onlineRes.userMd.includes('现居杭州'));
  assert.ok(!onlineRes.userMd.includes('阿明'), 'Online LLM output MUST still obey 0% Tombstone resurrection');
  assert.ok(!onlineRes.userMd.includes('sk-123456'), 'Online LLM output MUST strip credentials');

  const logs = await hermes.listDreamLogs(char.id);
  assert.equal(logs[0].usedLlm, true, 'Dream log must persist usedLlm=true');

  // 5-D: HTTP 400 retry without response_format
  let attemptCount = 0;
  const mockRetryFetch = async (_url, init) => {
    attemptCount += 1;
    const body = JSON.parse(init.body);
    if (attemptCount === 1 && body.response_format) {
      return { ok: false, status: 400, async json() { return { error: { message: 'response_format unsupported' } }; } };
    }
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          choices: [{ message: { content: JSON.stringify({ userMd: '# 关于你\n- 现居杭州', memoryMd: '# 记忆\n- 稳步适应中', dreamNote: '早安呀。' }) } }]
        };
      }
    };
  };
  const retryCaller = createDreamLlmCaller({ apiKey: 'sk-retry-12345678901234567890', fetchImpl: mockRetryFetch });
  const retryRes = await runDreamConsolidation({ character: char, memoryStore: hermes, llmCaller: retryCaller, now: 8000 });
  assert.equal(retryRes.usedLlm, true);
  assert.equal(attemptCount, 2, 'Should retry once without response_format on HTTP 400');

  // 5-E: Online failure (HTTP 500) -> seamless deterministic offline heuristic fallback
  await hermes.appendTurn(char.id, { role: 'user', content: '我最近不喝美式了，改喝抹茶拿铁。', ts: 9000 });
  const failingCaller = createDreamLlmCaller({
    apiKey: 'sk-fail-12345678901234567890',
    fetchImpl: async () => ({ ok: false, status: 500, async text() { return 'upstream outage'; } })
  });
  const fallbackRes = await runDreamConsolidation({
    character: char,
    memoryStore: hermes,
    llmCaller: failingCaller,
    now: 10000
  });
  assert.equal(fallbackRes.ok, true);
  assert.equal(fallbackRes.usedLlm, false, 'Must gracefully fall back to offline heuristic on HTTP 500');
  assert.ok(fallbackRes.fallbackReason && fallbackRes.fallbackReason.includes('500'));
  assert.ok(fallbackRes.userMd.includes('抹茶拿铁'), 'Offline heuristic fallback must still consolidate facts');

  return `online_llm=ok, retry_400=ok, http500_fallback=ok, tombstone_0pct=ok`;
}

// ---------------------------------------------------------------------------
// T06: Deep-Link Router (?char=&action=focus|sleep|checkin) & NFC Action URL
// ---------------------------------------------------------------------------
async function test6_deepLinkRouterAndNfcUrl() {
  const store = createCharacterStore();
  await store.init();
  const custom = await store.saveCharacter({
    name: '林深',
    subtitle: '安静陪读搭子',
    systemPrompt: '你是林深。'
  });
  const roster = await store.listCharacters();

  const pFocus = parseDeepLinkParams('?char=char_xiaotao&action=focus&minutes=50&task=准备汇报');
  assert.equal(pFocus.charQuery, 'char_xiaotao');
  assert.equal(pFocus.action, DEEP_LINK_ACTIONS.FOCUS);
  assert.equal(pFocus.minutes, 50);
  assert.equal(pFocus.task, '准备汇报');

  const pSleep = parseDeepLinkParams('https://ltt2003m-hash.github.io/xiaotao-chat/?char=%E6%9E%97%E6%B7%B1&action=SLEEP&minutes=15');
  assert.equal(pSleep.charQuery, '林深');
  assert.equal(pSleep.action, DEEP_LINK_ACTIONS.SLEEP);
  assert.equal(pSleep.minutes, 15);
  assert.equal(resolveDeepLinkCharacter(roster, pSleep.charQuery)?.id, custom.id);

  const pCheckin = parseDeepLinkParams('?char=CHAR_XIAOTAO&action=checkin');
  assert.equal(pCheckin.action, DEEP_LINK_ACTIONS.CHECKIN);
  assert.equal(resolveDeepLinkCharacter(roster, pCheckin.charQuery)?.id, 'char_xiaotao');

  const pInvalid = parseDeepLinkParams('?char=unknown_id&action=delete_all');
  assert.equal(pInvalid.action, null, 'Unsupported actions must be ignored');
  assert.equal(resolveDeepLinkCharacter(roster, pInvalid.charQuery, 'char_xiaotao')?.id, 'char_xiaotao');

  // Check-in greeting builder
  const morning = buildCheckinGreeting(roster[0], new Date(2026, 4, 10, 8, 30));
  assert.equal(morning.quickReplies.length, 3);
  assert.ok(morning.message.length > 10);

  // URL builders & NTAG213 budget
  const dlUrl = buildDeepLinkUrl({ charId: 'char_xiaotao', action: 'focus', minutes: 25 });
  assert.ok(dlUrl.includes('char=char_xiaotao') && dlUrl.includes('action=focus'));

  const nfcCard = buildCharacterActionCardUrl({ charId: 'char_xiaotao', action: 'sleep' });
  assert.equal(nfcCard.fitsNtag213, true, `NFC action card must fit NTAG213 (${nfcCard.ndefBytes}/${nfcCard.maxBytes}B)`);

  return `focus=ok, sleep=ok, checkin=ok, nfc_bytes=${nfcCard.ndefBytes}/${nfcCard.maxBytes}`;
}

// ---------------------------------------------------------------------------
// T07: End-to-End Plugin Hooks -> buildBoundedContext Integration
// ---------------------------------------------------------------------------
async function test7_endToEndHooksIntoBoundedContext() {
  const registry = createPluginRegistry();
  const wtCtrl = createWatchTogetherController({ minIntervalMs: 5000, now: () => 500000 });
  const pomoCtrl = createFocusPomodoroController({ storage: null, now: () => 500000 });
  const sleepCtrl = createLateNightSleepController({ now: () => 500000 });

  registerSprint2BuiltinPlugins(registry, {
    watchTogether: wtCtrl,
    focusPomodoro: pomoCtrl,
    lateNightSleep: sleepCtrl
  });

  wtCtrl.start();
  wtCtrl.evaluateCandidateFrame({ rgba: makeRgbaFrame(8, 8, 120, 120, 120), dataUrl: SAMPLE_DATA_URL });
  pomoCtrl.start({ minutes: 25, taskLabel: '写单元测试', autoTick: false });

  const beforeOut = await registry.runBeforeSendHooks({
    characterId: 'char_xiaotao',
    text: '帮我看看代码有没有漏掉边界条件',
    hasExplicitVision: false
  });
  const ctxOut = await registry.runContextHooks({
    characterId: 'char_xiaotao',
    userText: '帮我看看代码有没有漏掉边界条件'
  });

  assert.equal(beforeOut.errors.length, 0);
  assert.equal(ctxOut.errors.length, 0);
  assert.equal(ctxOut.segments.length, 2, 'Watch-Together + Focus Pomodoro should both emit context segments');

  const bounded = buildBoundedContext({
    personaPrompt: '你是小涛。',
    recentMessages: [{ role: 'user', content: '帮我看看代码有没有漏掉边界条件' }],
    pendingImage: beforeOut.payload.watchFrameDataUrl,
    pluginContextHints: [...ctxOut.segments, ...(beforeOut.payload.contextHints || [])]
  });

  const systemContent = bounded.messages[0].content;
  assert.ok(systemContent.includes('陪我看屏幕共感已开启'), 'Bounded system prompt must include Watch-Together hint');
  assert.ok(systemContent.includes('专注番茄钟状态'), 'Bounded system prompt must include Pomodoro hint');

  const lastUserMsg = bounded.messages[bounded.messages.length - 1];
  assert.ok(Array.isArray(lastUserMsg.content), 'Volatile watch frame must attach as multimodal image_url part');
  assert.ok(lastUserMsg.content.some((p) => p.type === 'image_url' && p.image_url.url === SAMPLE_DATA_URL));

  return `segments=${ctxOut.segments.length}, multimodal_watch_frame=attached, errors=0`;
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------
const TESTS = [
  ['T01 Sprint 2 Plugin Registration, 4 Slots & Fault Isolation', test1_sprint2PluginRegistrationAndSlots],
  ['T02 Watch-Together Pixel-Diff Throttle & Privacy Wipe', test2_watchTogetherPixelDiffAndPrivacy],
  ['T03 Focus Pomodoro 25/50m, Review & Dreaming Hook', test3_focusPomodoroAndDreamingHook],
  ['T04 Late-Night Sleep Theme, Rain Fade & Auto Dreaming', test4_lateNightSleepAndAutoDreaming],
  ['T05 Online LLM Dreaming Consolidation & Offline Fallback', test5_onlineLlmDreamingAndFallback],
  ['T06 Deep-Link Router (?char=&action=focus|sleep|checkin)', test6_deepLinkRouterAndNfcUrl],
  ['T07 End-to-End Plugin Hooks -> buildBoundedContext', test7_endToEndHooksIntoBoundedContext]
];

let passed = 0;
let failed = 0;

console.log('=== V4 Sprint 2 Plugin Ecosystem, Online Dreaming & Deep-Link Test Suite ===');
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
