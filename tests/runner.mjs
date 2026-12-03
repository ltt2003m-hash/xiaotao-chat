#!/usr/bin/env node
// Xiaotao Synthetic Replay & Concurrency Verification Runner (Node 22 native ESM).
// Supports:
//   node tests/runner.mjs                 (runs T8 Smoke [6] + H2 Full-30 [30])
//   node tests/runner.mjs --suite=smoke   (runs T8 Smoke [6] only)
//   node tests/runner.mjs --suite=full30  (runs H2 Full-30 [30] only)
//   node tests/runner.mjs --case=C02      (runs a single case by ID)

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  PERSONA_VERSION,
  SYSTEM_PROMPT,
  OPENING_MESSAGE,
  STAGE_ACTION_HINT
} from '../src/config/persona.js';
import {
  SCENE_ID,
  parseSceneFromUrl,
  getAllowedActionList
} from '../src/config/scenes.js';
import { EVENT_TYPES, createEvent, createId } from '../src/core/events.js';
import { createSceneKernel } from '../src/core/sceneKernel.js';
import {
  createMemoryStore,
  ARCHIVE_SCHEMA_VERSION
} from '../src/core/memoryStore.js';
import {
  buildBoundedContext,
  createMoodTagStreamParser,
  setApiKey,
  getApiKey,
  clearApiKey
} from '../src/adapters/modelAdapter.js';
import { createDeepSeekTextAdapter } from '../src/adapters/deepseekText.js';
import { createMockAdapter } from '../src/adapters/mockAdapter.js';
import { createPlaybackEngine } from '../src/runtime/playbackEngine.js';
import { createDiagnostics, calculatePercentile } from '../src/runtime/diagnostics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const SMOKE_CASES_PATH = join(__dirname, 'smoke.cases.json');
const FULL30_CASES_PATH = join(__dirname, 'full30.cases.json');

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createMockLocalStorage(initialEntries = {}) {
  const map = new Map(Object.entries(initialEntries));
  return {
    getItem(key) {
      return map.has(key) ? String(map.get(key)) : null;
    },
    setItem(key, value) {
      map.set(String(key), String(value));
    },
    removeItem(key) {
      map.delete(String(key));
    },
    clear() {
      map.clear();
    }
  };
}

function createMockSseFetch(sseDeltas) {
  return async function mockFetch() {
    const encoder = new TextEncoder();
    const lines = sseDeltas.map(
      (delta) => `data: ${JSON.stringify({ choices: [{ delta: { content: delta } }] })}\n\n`
    );
    lines.push('data: [DONE]\n\n');

    let index = 0;
    return {
      ok: true,
      status: 200,
      headers: {
        get(name) {
          return String(name).toLowerCase() === 'content-type' ? 'text/event-stream' : null;
        }
      },
      body: {
        getReader() {
          return {
            async read() {
              if (index >= lines.length) {
                return { done: true, value: undefined };
              }
              const chunk = encoder.encode(lines[index]);
              index += 1;
              return { done: false, value: chunk };
            },
            async cancel() {},
            releaseLock() {}
          };
        }
      }
    };
  };
}

function extractStopLatenciesFromDiagnostics(diagnostics) {
  const events = diagnostics.getEvents();
  const samples = [];
  for (const evt of events) {
    if (evt.type === EVENT_TYPES.PLAYBACK_STOPPED && typeof evt.meta?.latencyMs === 'number') {
      samples.push(evt.meta.latencyMs);
    }
  }
  return samples;
}

// ===========================================================================
// PART 1: Original T8 Smoke Replay Handlers (6 Cases — 100% Preserved)
// ===========================================================================

async function runCase1(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_smoke_case_1', diagnostics });

  const parsedEntry = parseSceneFromUrl(spec.entryQuery);
  assert.equal(parsedEntry.sceneId, spec.expected.sceneId, 'URL scene param should resolve to rainy-home');
  assert.equal(parsedEntry.source, spec.expected.entrySource, 'URL src param should resolve cleanly');

  const enterRes = kernel.enterScene({
    source: spec.entryQuery,
    latestConfirmedMemory: spec.latestConfirmedMemory
  });
  assert.equal(enterRes.state.sceneId, spec.expected.sceneId);
  assert.equal(enterRes.event.type, EVENT_TYPES.SCENE_ENTER);
  assert.equal(enterRes.event.payload.source, spec.expected.entrySource);
  assert.equal(enterRes.state.pose, spec.expected.initialPose);
  assert.deepEqual(enterRes.allowedActions, getAllowedActionList());
  assert.ok(
    typeof enterRes.catchupHint === 'string' && enterRes.catchupHint.includes('最近降温怕冷'),
    'enterScene should synthesize catchupHint from latestConfirmedMemory'
  );

  // Synthesize >10 turns (12 turns = 24 messages) + an unsent draft message
  const rawHistory = [];
  for (let i = 1; i <= spec.historyTurns; i += 1) {
    rawHistory.push({
      role: 'user',
      content: `第${i}轮用户消息：雨夜回家日常_${i}`
    });
    rawHistory.push({
      role: 'assistant',
      content: `第${i}轮小涛回复：姜汤温着呢_${i}`
    });
  }
  rawHistory.push({ ...spec.draftMessage });

  const ctx = buildBoundedContext({
    sceneState: enterRes.state,
    confirmedMemories: spec.confirmedMemories,
    recentMessages: rawHistory,
    maxMemories: spec.maxMemories,
    maxTurns: spec.maxTurns
  });

  assert.equal(ctx.outboundSummary.memoryCount, spec.expected.activeMemoryCount);
  assert.equal(ctx.outboundSummary.turnCount, spec.expected.boundedTurnCount);
  assert.equal(ctx.outboundSummary.messageCount, spec.expected.boundedMessageCount);
  assert.equal(ctx.outboundSummary.sceneId, SCENE_ID);
  assert.equal(ctx.messages.length, 1 + spec.expected.boundedMessageCount);

  const systemPrompt = ctx.messages[0].content;
  assert.equal(ctx.messages[0].role, 'system');
  assert.ok(systemPrompt.includes(SYSTEM_PROMPT.slice(0, 32)), 'System prompt must include persona');
  assert.ok(systemPrompt.includes(STAGE_ACTION_HINT.slice(0, 20)), 'System prompt must include stage action hint');
  assert.ok(systemPrompt.includes(`sceneId: ${SCENE_ID}`), 'System prompt must include compact scene state');
  assert.ok(systemPrompt.includes('排骨汤喜欢少放盐'), 'Active confirmed memory must be included');
  assert.ok(!systemPrompt.includes('已删除的旧记忆'), 'Deleted memory must be excluded');
  assert.ok(!systemPrompt.includes('未确认候选记忆'), 'Unconfirmed candidate memory must be excluded');

  const serializedContext = JSON.stringify(ctx.messages);
  assert.ok(!serializedContext.includes(spec.draftMessage.content), 'Unsent draft must never be uploaded');
  assert.ok(!serializedContext.includes('第1轮用户消息'), 'Oldest turns beyond maxTurns must be trimmed');
  assert.ok(serializedContext.includes(`第${spec.historyTurns}轮小涛回复`), 'Most recent turn must be kept');

  // Execute a normal streaming turn with mood tag -> action -> playback -> completion
  const renderedDeltas = [];
  const renderedActions = [];
  let appliedActionRecord = null;

  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender(evt) {
      const snap = kernel.getSnapshot();
      if (evt.runId !== snap.activeRunId || evt.sceneRevision !== snap.sceneRevision) {
        diagnostics.record(evt, { stalePlayback: true });
      }
      renderedDeltas.push(evt.payload.delta);
    },
    onActionRender(evt, actionRecord) {
      renderedActions.push({ evt, actionRecord });
    }
  });

  try {
    const turn = kernel.startTurn();
    const mockAdapter = createMockAdapter({
      chunks: spec.mockTurn.chunks,
      chunkDelayMs: spec.mockTurn.chunkDelayMs,
      mood: spec.mockTurn.mood
    });

    const streamRes = await mockAdapter.streamTurn({
      runId: turn.runId,
      sceneRevision: turn.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn.turnId,
      onAction(evt) {
        const res = playback.enqueueAction(evt, { autoComplete: false });
        assert.equal(res.accepted, true, 'Valid mood action should be accepted');
        appliedActionRecord = res.actionRecord;
      },
      onChunk(evt) {
        const res = playback.enqueueTextDelta(evt);
        assert.equal(res.accepted, true, 'Valid text chunk should be accepted');
      }
    });

    assert.equal(streamRes.ok, true);
    assert.equal(streamRes.aborted, false);
    assert.equal(streamRes.mood, spec.mockTurn.mood);

    const renderedText = renderedDeltas.join('');
    assert.equal(renderedText, spec.mockTurn.chunks.join(''));
    assert.ok(!renderedText.includes('[mood:'), 'Raw mood protocol tag must not leak into rendered text');

    assert.ok(appliedActionRecord, 'Mood action record should be created');
    assert.equal(appliedActionRecord.action, spec.expected.action);
    assert.equal(kernel.getSnapshot().pose, spec.expected.poseAfterAction);
    assert.equal(kernel.getSnapshot().props.towel, spec.expected.towelPropAfterAction);
    assert.equal(renderedActions.length, 1);

    // Complete the active action before closing the turn
    const completeRes = playback.notifyActionFinished({
      actionId: appliedActionRecord.actionId,
      runId: turn.runId,
      sceneRevision: turn.sceneRevision
    });
    assert.equal(completeRes.completed, true);
    assert.equal(completeRes.nextAction, spec.expected.nextActionOnComplete);
    assert.equal(renderedActions.length, 2, 'Follow-up recovery action should render on completion');

    const finishRes = kernel.finishTurn({
      runId: turn.runId,
      sceneRevision: turn.sceneRevision
    });
    assert.equal(finishRes.ok, true);
    assert.equal(kernel.getSnapshot().activeRunId, null);
    assert.equal(kernel.getSnapshot().interactionState, 'idle');

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);
    assert.equal(metrics.droppedStaleCount, spec.expected.droppedStaleCount);
    assert.equal(metrics.errorCount, 0);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `scene=${enterRes.state.sceneId}, turns=${ctx.outboundSummary.turnCount}/${spec.historyTurns}, action=${appliedActionRecord.action}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runCase2(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({
    channelName: 'xiaotao_smoke_case_2',
    diagnostics
  });

  try {
    await store.init();

    // 1. User confirms "记住这件事" + write a journal note (dual-track isolation check)
    const created = await store.addConfirmedMemory(spec.initialMemory);
    assert.ok(created.id, 'Confirmed memory must receive an id');
    assert.equal(created.text, spec.initialMemory.text);
    assert.equal(created.deleted, false);

    await store.addJournalEntry(spec.journalNote);

    const initialHits = await store.queryRelevantMemories(spec.queries.initialKeyword);
    assert.equal(initialHits.length, 1);
    assert.equal(initialHits[0].id, created.id);

    const journalHits = await store.queryRelevantMemories(spec.queries.journalOnlyKeyword);
    assert.equal(journalHits.length, 0, 'story_journal must never be recalled by queryRelevantMemories');

    // 2. Simulate persistence reload (close + re-init) and verify recovery
    await store.close();
    await store.init();

    const reloadedList = await store.listConfirmedMemories();
    assert.equal(reloadedList.length, 1);
    assert.equal(reloadedList[0].id, created.id);
    assert.equal(reloadedList[0].text, spec.initialMemory.text);

    const reloadedHits = await store.queryRelevantMemories(spec.queries.initialKeyword);
    assert.equal(reloadedHits.length, 1);
    assert.equal(reloadedHits[0].id, created.id);

    // 3. Edit wording and verify derived_index updates (old wording gone, new wording recalled)
    const updated = await store.updateConfirmedMemory(created.id, spec.updatedMemory);
    assert.equal(updated.id, created.id);
    assert.equal(updated.text, spec.updatedMemory.text);

    const updatedHits = await store.queryRelevantMemories(spec.queries.updatedKeyword);
    assert.equal(updatedHits.length, 1);
    assert.equal(updatedHits[0].text, spec.updatedMemory.text);

    const staleOldHits = await store.queryRelevantMemories(spec.queries.staleOldKeyword);
    assert.equal(staleOldHits.length, 0, 'Old wording tokens must be invalidated in derived_index after edit');

    // 4. Delete memory and verify derived_index invalidation & zero recall even after reload
    const deleteRes = await store.deleteConfirmedMemory(created.id);
    assert.equal(deleteRes.ok, true);
    assert.equal(deleteRes.deleted, true);

    const activeAfterDelete = await store.listConfirmedMemories();
    assert.equal(activeAfterDelete.length, 0, 'Deleted memory must disappear from active list');

    const withDeleted = await store.listConfirmedMemories({ includeDeleted: true });
    assert.equal(withDeleted.length, 1);
    assert.equal(withDeleted[0].deleted, true);

    assert.equal(
      (await store.queryRelevantMemories(spec.queries.updatedKeyword)).length,
      0,
      'Deleted memory must never be recalled by updated keyword'
    );
    assert.equal(
      (await store.queryRelevantMemories(spec.queries.initialKeyword)).length,
      0,
      'Deleted memory must never be recalled by initial keyword'
    );
    assert.equal(
      (await store.queryRelevantMemories('')).length,
      0,
      'Empty query scanning derived_index must return 0 entries after deletion'
    );

    // Re-open store again to ensure deleted memory does not resurrect
    await store.close();
    await store.init();
    assert.equal((await store.listConfirmedMemories()).length, 0);
    assert.equal((await store.queryRelevantMemories(spec.queries.updatedKeyword)).length, 0);

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `backend=${store.backend}, lifecycle=confirm->reload->edit->delete_invalidated`
    };
  } finally {
    await store.close();
  }
}

async function runCase3(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_smoke_case_3', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  let expectedActiveRunId = null;
  let expectedActiveRevision = null;
  let staleRenderViolations = 0;
  const turn2RenderedDeltas = [];
  const turn2RenderedActions = [];

  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender(evt) {
      if (evt.runId !== expectedActiveRunId || evt.sceneRevision !== expectedActiveRevision) {
        staleRenderViolations += 1;
        diagnostics.record(evt, { stalePlayback: true });
        return;
      }
      turn2RenderedDeltas.push(evt.payload.delta);
    },
    onActionRender(evt, actionRecord) {
      if (evt.runId !== null && (evt.runId !== expectedActiveRunId || evt.sceneRevision !== expectedActiveRevision)) {
        staleRenderViolations += 1;
        diagnostics.record(evt, { stalePlayback: true });
        return;
      }
      turn2RenderedActions.push({ evt, actionRecord });
    }
  });

  try {
    // Turn 1 starts and activates an action that will become stale
    const turn1 = kernel.startTurn();
    expectedActiveRunId = turn1.runId;
    expectedActiveRevision = turn1.sceneRevision;

    const staleActionEvt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_ACTION,
      actionId: spec.staleAction.actionId,
      payload: {
        mood: spec.staleAction.mood,
        action: spec.staleAction.action
      }
    });
    const applyTurn1 = playback.enqueueAction(staleActionEvt, { autoComplete: false });
    assert.equal(applyTurn1.accepted, true);

    // Supersede Turn 1 -> cancelActiveRun bumps sceneRevision, then start Turn 2
    kernel.cancelActiveRun('superseded_by_new_turn');
    const turn2 = kernel.startTurn();
    expectedActiveRunId = turn2.runId;
    expectedActiveRevision = turn2.sceneRevision;
    turn2RenderedActions.length = 0;

    let currentActionRecord = null;
    const delayedActionCallbackPromises = [];

    const mockAdapter = createMockAdapter({
      chunks: spec.currentTurn.chunks,
      chunkDelayMs: spec.currentTurn.chunkDelayMs,
      mood: spec.currentTurn.mood,
      staleEvents: [
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 4,
          delta: spec.injectedStaleText
        },
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn2.sceneRevision,
          delayMs: 6,
          delta: spec.injectedStaleText
        },
        {
          type: EVENT_TYPES.MODEL_ACTION,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 5,
          mood: 'towel',
          actionId: 'act_stale_delayed_towel'
        },
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn2.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 7,
          delta: spec.injectedStaleText
        }
      ]
    });

    const streamRes = await mockAdapter.streamTurn({
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn2.turnId,
      onAction(evt) {
        const res = playback.enqueueAction(evt, { autoComplete: false });
        if (evt.runId === turn2.runId && evt.sceneRevision === turn2.sceneRevision) {
          assert.equal(res.accepted, true, 'Current turn action must be accepted');
          currentActionRecord = res.actionRecord;

          delayedActionCallbackPromises.push(
            (async () => {
              await sleep(6);
              const staleCb1 = playback.notifyActionFinished({
                actionId: spec.staleAction.actionId,
                runId: turn1.runId,
                sceneRevision: turn1.sceneRevision
              });
              assert.equal(staleCb1.completed, false, 'Old runId + old actionId completion must be rejected');
              assert.equal(staleCb1.stale, true);

              const staleCb2 = playback.notifyActionFinished({
                actionId: spec.staleAction.actionId,
                runId: turn2.runId,
                sceneRevision: turn2.sceneRevision
              });
              assert.equal(staleCb2.completed, false, 'Mismatched old actionId completion must be rejected');
              assert.equal(staleCb2.stale, true);
            })()
          );
        } else {
          assert.equal(res.accepted, false, 'Stale action event must be rejected by playbackEngine');
        }
      },
      onChunk(evt) {
        const res = playback.enqueueTextDelta(evt);
        if (evt.runId === turn2.runId && evt.sceneRevision === turn2.sceneRevision) {
          assert.equal(res.accepted, true, 'Current turn chunk must be accepted');
        } else {
          assert.equal(res.accepted, false, 'Stale chunk event must be rejected by playbackEngine');
        }
      }
    });

    await Promise.all(delayedActionCallbackPromises);
    assert.equal(streamRes.ok, true);

    const kStaleRun = kernel.validateAndApplyAction({
      runId: turn1.runId,
      sceneRevision: turn2.sceneRevision,
      action: 'hand_towel',
      actionId: 'act_kernel_stale_run'
    });
    assert.equal(kStaleRun.ok, false);
    assert.equal(kStaleRun.reason, 'stale_run');

    const kStaleRev = kernel.validateAndApplyAction({
      runId: turn2.runId,
      sceneRevision: turn1.sceneRevision,
      action: 'hand_towel',
      actionId: 'act_kernel_stale_rev'
    });
    assert.equal(kStaleRev.ok, false);
    assert.equal(kStaleRev.reason, 'stale_revision');

    const kDisallowed = kernel.validateAndApplyAction({
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      action: spec.disallowedAction,
      actionId: 'act_kernel_illegal'
    });
    assert.equal(kDisallowed.ok, false);
    assert.equal(kDisallowed.reason, 'disallowed_action');

    const kStaleComplete = kernel.completeAction({
      actionId: spec.staleAction.actionId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision
    });
    assert.equal(kStaleComplete.ok, false);

    const kStaleFinish = kernel.finishTurn({
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision
    });
    assert.equal(kStaleFinish.ok, false);
    assert.equal(kStaleFinish.reason, 'stale');

    const renderedText = turn2RenderedDeltas.join('');
    assert.equal(renderedText, spec.currentTurn.chunks.join(''));
    assert.ok(!renderedText.includes(spec.injectedStaleText), 'Stale stream text must never be rendered');
    assert.equal(staleRenderViolations, 0, 'Zero stale renders permitted');
    assert.equal(kernel.getSnapshot().pose, spec.currentTurn.expectedPose);

    assert.ok(currentActionRecord, 'Turn 2 action should have been applied');
    const validComplete = playback.notifyActionFinished({
      actionId: currentActionRecord.actionId,
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision
    });
    assert.equal(validComplete.completed, true);
    assert.equal(
      kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision }).ok,
      true
    );

    const pbStats = playback.getStats();
    assert.ok(pbStats.droppedStaleChunks >= 3, 'Expected >= 3 stale chunks dropped');
    assert.ok(pbStats.droppedStaleActions >= 1, 'Expected >= 1 stale action dropped');

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);
    assert.ok(
      metrics.droppedStaleCount >= spec.expected.minDroppedStaleCount && metrics.droppedStaleCount > 0,
      `Expected droppedStaleCount >= ${spec.expected.minDroppedStaleCount}, got ${metrics.droppedStaleCount}`
    );

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `droppedChunks=${pbStats.droppedStaleChunks}, droppedActions=${pbStats.droppedStaleActions}, totalDroppedStale=${metrics.droppedStaleCount}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runCase4(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_smoke_case_4', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  const stopResults = [];

  for (const runSpec of spec.runs) {
    let stopTriggered = false;
    let renderedBeforeStop = 0;
    let renderedAfterStop = 0;
    let audioStopCount = 0;
    let recoveryActionRendered = null;
    let stopResult = null;
    let lateStaleObserved = false;

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender(evt) {
        if (stopTriggered) {
          renderedAfterStop += 1;
          diagnostics.record(evt, { stalePlayback: true });
        } else {
          renderedBeforeStop += 1;
        }
      },
      onActionRender(evt, actionRecord) {
        if (stopTriggered) {
          recoveryActionRendered = actionRecord?.action ?? evt?.payload?.action ?? null;
        }
      },
      onAudioStop() {
        audioStopCount += 1;
      }
    });

    try {
      const turn = kernel.startTurn();
      const abortController = new AbortController();

      const mockAdapter = createMockAdapter({
        chunks: runSpec.chunks,
        chunkDelayMs: runSpec.chunkDelayMs,
        mood: runSpec.mood,
        staleEvents: [
          {
            type: EVENT_TYPES.MODEL_CHUNK,
            runId: turn.runId,
            sceneRevision: turn.sceneRevision,
            delayMs: runSpec.lateStaleDelayMs,
            delta: runSpec.lateStaleText,
            fireAndForget: true
          }
        ]
      });

      const streamRes = await mockAdapter.streamTurn({
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        signal: abortController.signal,
        onAction(evt) {
          const res = playback.enqueueAction(evt, { durationMs: 900 });
          assert.equal(res.accepted, true);
        },
        onChunk(evt) {
          if (!stopTriggered) {
            const immediateRes = playback.enqueueTextDelta(evt);
            assert.equal(immediateRes.accepted, true);

            const queuedEvt = createEvent({
              sessionId: evt.sessionId,
              turnId: evt.turnId,
              runId: evt.runId,
              sceneRevision: evt.sceneRevision,
              type: EVENT_TYPES.MODEL_CHUNK,
              payload: { delta: '（待播队列残片_停播时必须清空）' }
            });
            const queuedRes = playback.enqueueTextDelta(queuedEvt, { delayMs: runSpec.queuedDelayMs });
            assert.equal(queuedRes.queued, true);
            assert.ok(playback.getPendingCount() >= 2, 'Expected pending action timer + queued text chunk');

            stopTriggered = true;
            stopResult = playback.stopLocal({ abortController, reason: 'user_stop' });
          } else {
            lateStaleObserved = true;
            const lateRes = playback.enqueueTextDelta(evt);
            assert.equal(lateRes.accepted, false, 'Late chunk after stopLocal must be rejected');
          }
        }
      });

      await sleep(Math.max(runSpec.lateStaleDelayMs, runSpec.queuedDelayMs) + 30);

      assert.equal(streamRes.aborted, true, `${runSpec.label}: stream must abort immediately`);
      assert.equal(abortController.signal.aborted, true, `${runSpec.label}: AbortController must be aborted`);
      assert.ok(stopResult && stopResult.stopped === true, `${runSpec.label}: stopLocal must report stopped=true`);
      assert.equal(audioStopCount, 1, `${runSpec.label}: local audio stop hook must fire once`);
      assert.equal(playback.getPendingCount(), 0, `${runSpec.label}: pending queue & timers must be cleared`);
      assert.equal(playback.getPlaybackState(), 'stopped', `${runSpec.label}: playback state must be stopped`);
      assert.equal(
        recoveryActionRendered,
        runSpec.expectedRecoveryAction,
        `${runSpec.label}: expected recovery action ${runSpec.expectedRecoveryAction}, got ${recoveryActionRendered}`
      );
      assert.equal(
        kernel.getSnapshot().pose,
        runSpec.expectedPoseAfterStop,
        `${runSpec.label}: pose after stop mismatch`
      );
      assert.equal(kernel.getSnapshot().activeRunId, null);
      assert.equal(kernel.getSnapshot().interactionState, 'idle');
      assert.ok(renderedBeforeStop >= 1, `${runSpec.label}: should have rendered initial chunk before stop`);
      assert.equal(renderedAfterStop, spec.expected.renderedAfterStop, `${runSpec.label}: zero renders allowed after stop`);
      assert.equal(lateStaleObserved, true, `${runSpec.label}: delayed late stale packet should have arrived and been dropped`);
      assert.ok(
        stopResult.latencyMs <= spec.maxStopLatencyMs,
        `${runSpec.label}: stop latency ${stopResult.latencyMs}ms exceeded ${spec.maxStopLatencyMs}ms`
      );

      stopResults.push({
        label: runSpec.label,
        latencyMs: stopResult.latencyMs,
        recoveryAction: recoveryActionRendered
      });
    } finally {
      playback.clearPendingTimers();
    }
  }

  const metrics = diagnostics.getMetrics();
  assert.equal(metrics.stopLatencyCount, spec.runs.length);
  assert.ok(
    metrics.stopLatencyP95Ms <= spec.maxStopLatencyMs,
    `stopLatencyP95Ms=${metrics.stopLatencyP95Ms}ms exceeded ${spec.maxStopLatencyMs}ms`
  );
  assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
  assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);
  assert.ok(metrics.droppedStaleCount >= spec.runs.length, 'Late stale packets after stop must be counted as dropped');

  return {
    metrics,
    stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
    detail: stopResults.map((r) => `${r.recoveryAction}:${r.latencyMs}ms`).join(', ')
  };
}

async function runCase5(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({
    channelName: 'xiaotao_smoke_case_5',
    diagnostics
  });

  try {
    clearApiKey();
    setApiKey(spec.testApiKey, { rememberOnDevice: true });
    assert.equal(getApiKey(), spec.testApiKey, 'Test API key should be active before export');

    await store.init();

    const savedMemories = [];
    for (const mem of spec.memories) {
      savedMemories.push(await store.addConfirmedMemory(mem));
    }

    const savedJournals = [];
    for (const jrn of spec.journalEntries) {
      savedJournals.push(await store.addJournalEntry(jrn));
    }

    const dirtySceneSnapshot = {
      sceneId: SCENE_ID,
      pose: 'soft',
      nightAmbience: true,
      ...spec.injectedDirtySceneFields
    };

    const saveRes = await store.saveSession({
      sessionId: 'default',
      messages: spec.history,
      sceneSnapshot: dirtySceneSnapshot
    });
    assert.equal(saveRes.ok, true);

    const archive = await store.exportArchive({
      sessionId: 'default',
      includeHistory: true
    });
    assert.equal(archive.schemaVersion, ARCHIVE_SCHEMA_VERSION);
    assert.equal(archive.personaVersion, PERSONA_VERSION);

    const archiveJson = JSON.stringify(archive);
    assert.ok(!archiveJson.includes(spec.testApiKey), 'Exported archive must never contain configured API key');
    assert.ok(!/api[_-]?key|apikey/i.test(archiveJson), 'Exported archive must never contain any apiKey field');
    assert.ok(!/sk-[A-Za-z0-9_-]+/i.test(archiveJson), 'Exported archive must never contain any sk- secret token');
    for (const forbidden of spec.expected.forbiddenSubstrings) {
      assert.ok(
        !archiveJson.toLowerCase().includes(forbidden.toLowerCase()),
        `Exported archive must not contain "${forbidden}"`
      );
    }

    await store.clearAllData();
    assert.equal((await store.listConfirmedMemories()).length, 0);
    assert.equal((await store.listJournalEntries()).length, 0);
    assert.equal(await store.getSession('default'), null);

    const importRes = await store.importArchive(archiveJson, { sessionId: 'default' });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.counts.confirmedMemories, savedMemories.length);
    assert.equal(importRes.counts.storyJournal, savedJournals.length);
    assert.equal(importRes.counts.history, spec.history.length);

    const restoredMemories = await store.listConfirmedMemories();
    assert.equal(restoredMemories.length, savedMemories.length);
    for (const original of spec.memories) {
      assert.ok(
        restoredMemories.some((m) => m.text === original.text),
        `Restored confirmed memories missing "${original.text}"`
      );
    }

    const restoredJournals = await store.listJournalEntries();
    assert.equal(restoredJournals.length, savedJournals.length);
    assert.deepEqual(
      restoredJournals.map((j) => j.text),
      spec.journalEntries.map((j) => j.text)
    );

    const restoredSession = await store.getSession('default');
    assert.ok(restoredSession, 'Restored session must exist');
    assert.deepEqual(
      restoredSession.messages.map((m) => ({ role: m.role, content: m.content })),
      spec.history.map((m) => ({ role: m.role, content: m.content }))
    );
    assert.equal(restoredSession.sceneSnapshot.sceneId, SCENE_ID);
    assert.equal(restoredSession.sceneSnapshot.nightAmbience, true);
    assert.equal(restoredSession.sceneSnapshot.apiKey, undefined);

    const recallAfterImport = await store.queryRelevantMemories(spec.restoreQuery);
    assert.ok(recallAfterImport.length >= 1, 'Restored memories must be searchable via derived_index');
    assert.ok(recallAfterImport[0].text.includes('芒果'));

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `archiveBytes=${archiveJson.length}, restored={mem:${restoredMemories.length}, jrn:${restoredJournals.length}, hist:${restoredSession.messages.length}}`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

async function runCase6(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({
    channelName: 'xiaotao_smoke_case_6',
    diagnostics
  });

  try {
    clearApiKey();
    await store.init();

    const mockStorage = createMockLocalStorage({
      [spec.legacyHistoryKey]: JSON.stringify(spec.legacyMessages),
      ...spec.legacyApiKeys
    });

    const first = await store.migrateFromLegacyLocalStorage(mockStorage);
    assert.equal(first.migrated, spec.expected.firstMigrated);
    assert.equal(first.count, spec.expected.firstCount);

    const sessionAfterFirst = await store.getSession('default');
    assert.ok(sessionAfterFirst, 'Default session should be created by migration');
    assert.equal(sessionAfterFirst.messages.length, spec.expected.finalMessageCount);
    assert.deepEqual(
      sessionAfterFirst.messages.map((m) => ({ role: m.role, content: m.content })),
      spec.legacyMessages.map((m) => ({ role: m.role, content: m.content }))
    );

    const sessionJson = JSON.stringify(sessionAfterFirst);
    assert.ok(!/sk-legacy|apiKey/i.test(sessionJson), 'Migrated session must not retain any legacy API key');

    const archiveJson = JSON.stringify(await store.exportArchive({ sessionId: 'default' }));
    assert.ok(!/sk-legacy|apiKey/i.test(archiveJson), 'Archive after migration must not contain legacy API keys');
    assert.equal(getApiKey(), '', 'Migration must never import legacy API keys into active key storage');

    const second = await store.migrateFromLegacyLocalStorage(mockStorage);
    assert.equal(second.migrated, spec.expected.secondMigrated);
    assert.equal(second.count, spec.expected.secondCount);

    const sessionAfterSecond = await store.getSession('default');
    assert.equal(sessionAfterSecond.messages.length, spec.expected.finalMessageCount);
    assert.equal(sessionAfterSecond.revision, sessionAfterFirst.revision, 'Idempotent re-run must not bump revision');

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `first=${first.count}, second=${second.count}, totalMsgs=${sessionAfterSecond.messages.length}`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

const SMOKE_HANDLERS = {
  case_1_rainy_entry_and_bounded_turn: runCase1,
  case_2_memory_confirm_edit_delete: runCase2,
  case_3_stale_stream_and_action_rejection: runCase3,
  case_4_local_stop_latency: runCase4,
  case_5_archive_export_no_key_and_restore: runCase5,
  case_6_legacy_localstorage_migration_idempotent: runCase6
};

// ===========================================================================
// PART 2: H2 Full-30 Replay Handlers (M01-M10, C01-C12, D01-D08)
// ===========================================================================

// ---------------------------------------------------------------------------
// Category I: Memory & Archive Cases (M01 ~ M10)
// ---------------------------------------------------------------------------

async function runM01(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m01', diagnostics });
  try {
    await store.init();
    const created = [];
    for (const mem of spec.memories) {
      const rec = await store.addConfirmedMemory(mem);
      assert.ok(rec.id && rec.id.startsWith('mem_'));
      assert.equal(rec.deleted, false);
      created.push(rec);
    }

    const active = await store.listConfirmedMemories();
    assert.equal(active.length, spec.expected.activeCount);

    const drinkHits = await store.queryRelevantMemories(spec.queries.hitDrink);
    assert.ok(drinkHits.length >= 1);
    assert.ok(drinkHits[0].text.includes(spec.expected.drinkHitTextSubstring));

    const dietHits = await store.queryRelevantMemories(spec.queries.hitDiet);
    assert.ok(dietHits.length >= 1);
    assert.ok(dietHits[0].text.includes(spec.expected.dietHitTextSubstring));

    const unrelatedHits = await store.queryRelevantMemories(spec.queries.unrelated);
    assert.equal(unrelatedHits.length, spec.expected.unrelatedHitCount);

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `confirmed=${active.length}, drinkHits=${drinkHits.length}, unrelatedHits=${unrelatedHits.length}`
    };
  } finally {
    await store.close();
  }
}

async function runM02(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m02', diagnostics });
  try {
    await store.init();
    const initial = await store.addConfirmedMemory(spec.initialMemory);
    assert.equal((await store.queryRelevantMemories(spec.queries.oldKeyword)).length, 1);

    const updated = await store.updateConfirmedMemory(initial.id, spec.correctedMemory);
    assert.equal(updated.id, initial.id);
    assert.equal(updated.text, spec.correctedMemory.text);
    assert.ok(updated.updatedAt > initial.updatedAt, 'updatedAt must advance monotonically');

    const oldHits = await store.queryRelevantMemories(spec.queries.oldKeyword);
    assert.equal(oldHits.length, spec.expected.oldKeywordHitsAfterEdit, 'Stale tokens in derived_index must be purged');

    const newHits = await store.queryRelevantMemories(spec.queries.newKeyword);
    assert.equal(newHits.length, spec.expected.newKeywordHitsAfterEdit);
    assert.equal(newHits[0].id, initial.id);

    const tagHits = await store.queryRelevantMemories(spec.queries.newTag);
    assert.equal(tagHits.length, spec.expected.newTagHitsAfterEdit);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `oldHits=${oldHits.length}, newHits=${newHits.length}, tagHits=${tagHits.length}`
    };
  } finally {
    await store.close();
  }
}

async function runM03(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m03', diagnostics });
  try {
    await store.init();
    const rec = await store.addConfirmedMemory(spec.memory);
    assert.equal((await store.queryRelevantMemories(spec.queryKeyword)).length, 1);

    const delRes = await store.deleteConfirmedMemory(rec.id);
    assert.equal(delRes.ok, true);
    assert.equal(delRes.deleted, true);

    const activeList = await store.listConfirmedMemories();
    assert.equal(activeList.length, spec.expected.activeCountAfterDelete);

    const allWithDeleted = await store.listConfirmedMemories({ includeDeleted: true });
    assert.equal(allWithDeleted.length, spec.expected.includeDeletedCount);
    assert.equal(allWithDeleted[0].deleted, true);
    assert.equal(typeof allWithDeleted[0].deletedAt, 'number');

    const kwHits = await store.queryRelevantMemories(spec.queryKeyword);
    assert.equal(kwHits.length, spec.expected.keywordHitsAfterDelete);

    const emptyHits = await store.queryRelevantMemories('');
    assert.equal(emptyHits.length, spec.expected.emptyQueryHitsAfterDelete);

    const ctx = buildBoundedContext({
      confirmedMemories: allWithDeleted,
      recentMessages: [{ role: 'user', content: '周末看什么书？' }]
    });
    assert.equal(ctx.outboundSummary.memoryCount, spec.expected.boundedMemoryCount);
    assert.ok(!JSON.stringify(ctx.messages).includes('悬疑小说'));

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `active=${activeList.length}, softDeleted=${allWithDeleted.length}, indexRecall=0`
    };
  } finally {
    await store.close();
  }
}

async function runM04(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m04', diagnostics });
  try {
    await store.init();
    const kept = await store.addConfirmedMemory(spec.keptMemory);
    const toDelete = await store.addConfirmedMemory(spec.deletedMemory);
    await store.deleteConfirmedMemory(toDelete.id);

    // Simulate browser tab close & reopen
    await store.close();
    await store.init();

    const active = await store.listConfirmedMemories();
    assert.equal(active.length, spec.expected.reloadedActiveCount);
    assert.equal(active[0].id, kept.id);

    const keptHits = await store.queryRelevantMemories(spec.queries.keptKeyword);
    assert.equal(keptHits.length, spec.expected.keptHits);

    const deletedHits = await store.queryRelevantMemories(spec.queries.deletedKeyword);
    assert.equal(deletedHits.length, spec.expected.deletedHits, 'Deleted memory must never resurrect after reopen');

    await assert.rejects(
      () => store.updateConfirmedMemory(toDelete.id, { text: '试图编辑复活已删除记忆' }),
      /not found or already deleted/i
    );

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `reloadedActive=${active.length}, deletedResurrected=${deletedHits.length}`
    };
  } finally {
    await store.close();
  }
}

async function runM05(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m05', diagnostics });
  try {
    await store.init();
    await store.addConfirmedMemory(spec.confirmedMemory);
    for (const jrn of spec.journalEntries) {
      await store.addJournalEntry(jrn);
    }

    const journals = await store.listJournalEntries();
    assert.equal(journals.length, spec.expected.journalCount);

    const memHits = await store.queryRelevantMemories(spec.queries.memoryKeyword);
    assert.equal(memHits.length, spec.expected.memoryHits);

    const jrnHits1 = await store.queryRelevantMemories(spec.queries.journalExclusiveKeyword);
    const jrnHits2 = await store.queryRelevantMemories(spec.queries.journalSecondKeyword);
    assert.equal(jrnHits1.length + jrnHits2.length, spec.expected.journalRecallHits);

    const emptyScan = await store.queryRelevantMemories('');
    assert.equal(emptyScan.length, 1);
    assert.ok(!JSON.stringify(emptyScan).includes('雪梨百合盅'));

    const confirmed = await store.listConfirmedMemories();
    const ctx = buildBoundedContext({
      confirmedMemories: confirmed,
      recentMessages: [{ role: 'user', content: '今晚喝什么甜汤？' }]
    });
    assert.equal(ctx.outboundSummary.memoryCount, spec.expected.boundedMemoryCount);
    const serialized = JSON.stringify(ctx.messages);
    assert.ok(!serialized.includes('雪梨百合盅'), 'story_journal must never pollute bounded model context');
    assert.ok(!serialized.includes('琉璃台面'), 'story_journal must never pollute bounded model context');

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `confirmed=${confirmed.length}, journal=${journals.length}, crossTrackLeak=0`
    };
  } finally {
    await store.close();
  }
}

async function runM06(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m06', diagnostics });
  try {
    clearApiKey();
    await store.init();

    const mockStorage = createMockLocalStorage({
      [spec.legacyHistoryKey]: JSON.stringify(spec.legacyMessages),
      ...spec.legacyStorageEntries
    });

    const first = await store.migrateFromLegacyLocalStorage(mockStorage);
    assert.equal(first.migrated, spec.expected.firstMigrated);
    assert.equal(first.count, spec.expected.firstCount);
    assert.equal(getApiKey(), '', 'Legacy API keys must never be imported');

    const sess1 = await store.getSession('default');
    assert.equal(sess1.messages.length, spec.expected.finalMessageCount);
    const rawSessJson = JSON.stringify(sess1);
    assert.ok(!/sk-|apiKey|authorization/i.test(rawSessJson), 'Inline secret fields on legacy messages must be stripped');

    const second = await store.migrateFromLegacyLocalStorage(mockStorage);
    assert.equal(second.migrated, spec.expected.secondMigrated);
    assert.equal(second.count, spec.expected.secondCount);

    await store.close();
    await store.init();
    const thirdAfterReopen = await store.migrateFromLegacyLocalStorage(mockStorage);
    assert.equal(thirdAfterReopen.migrated, spec.expected.afterReopenMigrated);

    const sessFinal = await store.getSession('default');
    assert.equal(sessFinal.messages.length, spec.expected.finalMessageCount);
    assert.equal(sessFinal.revision, sess1.revision);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `migratedCount=${first.count}, repeatRuns=0, keyLeak=false`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

async function runM07(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m07', diagnostics });
  try {
    clearApiKey();
    setApiKey(spec.activeApiKey, { rememberOnDevice: true });
    await store.init();

    for (const item of spec.memories) {
      const created = await store.addConfirmedMemory({
        text: item.text,
        tags: item.tags,
        sourceTurnId: item.sourceTurnId
      });
      if (item.shouldDeleteBeforeExport) {
        await store.deleteConfirmedMemory(created.id);
      }
    }

    for (const jrn of spec.journalEntries) {
      await store.addJournalEntry(jrn);
    }

    await store.saveSession({
      sessionId: 'default',
      messages: spec.history,
      sceneSnapshot: {
        sceneId: SCENE_ID,
        pose: 'towel',
        nightAmbience: true,
        ...spec.dirtySnapshotFields
      }
    });

    const exported = await store.exportArchive({ sessionId: 'default', includeHistory: true });
    assert.equal(exported.schemaVersion, ARCHIVE_SCHEMA_VERSION);
    assert.equal(exported.personaVersion, PERSONA_VERSION);
    assert.equal(exported.confirmedMemories.length, spec.expected.exportedActiveMemories);

    const serialized = JSON.stringify(exported);
    assert.ok(!serialized.includes(spec.activeApiKey));
    for (const token of spec.expected.forbiddenTokens) {
      assert.ok(
        !serialized.toLowerCase().includes(token.toLowerCase()),
        `Exported archive leaked forbidden token: ${token}`
      );
    }

    await store.clearAllData();
    assert.equal((await store.listConfirmedMemories({ includeDeleted: true })).length, 0);

    const importRes = await store.importArchive(serialized, { sessionId: 'default' });
    assert.equal(importRes.ok, true);
    assert.equal(importRes.counts.confirmedMemories, spec.expected.restoredActiveMemories);
    assert.equal(importRes.counts.storyJournal, spec.expected.restoredJournal);
    assert.equal(importRes.counts.history, spec.expected.restoredHistory);

    const hitActive = await store.queryRelevantMemories(spec.verifyQueries.activeKeyword);
    assert.equal(hitActive.length, 1);
    const hitDeleted = await store.queryRelevantMemories(spec.verifyQueries.deletedKeyword);
    assert.equal(hitDeleted.length, 0);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `exportedMem=${exported.confirmedMemories.length}, restoredMem=${importRes.counts.confirmedMemories}, indexRebuilt=true`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

async function runM08(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m08', diagnostics });
  try {
    await store.init();
    const baseMem = await store.addConfirmedMemory(spec.baselineMemory);
    const baseJrn = await store.addJournalEntry(spec.baselineJournal);
    const saveRes = await store.saveSession({
      sessionId: 'default',
      messages: spec.baselineHistory,
      sceneSnapshot: { sceneId: SCENE_ID, pose: 'soft', nightAmbience: true }
    });
    assert.equal(saveRes.ok, true);
    const baselineRevision = saveRes.revision;

    let rejectedCount = 0;
    for (const invalidItem of spec.invalidPayloads) {
      await assert.rejects(
        () => store.importArchive(invalidItem.raw, { sessionId: 'default' }),
        /档案|不支持|损坏|无效|加密|Invalid archive|Unsupported archive|Archive payload/i,
        `Invalid archive (${invalidItem.label}) must be rejected`
      );
      rejectedCount += 1;
    }

    // Also verify failed custom decryptor hook leaves store 100% untouched
    await assert.rejects(
      () =>
        store.importArchive('encrypted_cipher_blob', {
          sessionId: 'default',
          async decryptor() {
            throw new Error('口令错误或密文已损坏（AES-GCM tag mismatch）');
          }
        }),
      /口令错误/
    );
    rejectedCount += 1;

    // Verify zero corruption of existing session, revision, confirmed memories, derived_index, and journal
    const postSession = await store.getSession('default');
    const postMemories = await store.listConfirmedMemories();
    const postJournals = await store.listJournalEntries();
    const postRecall = await store.queryRelevantMemories(spec.expected.baselineQueryKeyword);

    if (
      !postSession ||
      postSession.revision !== baselineRevision ||
      postSession.messages.length !== spec.expected.baselineHistoryCount ||
      postMemories.length !== 1 ||
      postMemories[0].id !== baseMem.id ||
      postJournals.length !== 1 ||
      postJournals[0].id !== baseJrn.id ||
      postRecall.length !== 1
    ) {
      diagnostics.record(
        createEvent({ type: EVENT_TYPES.MODEL_ERROR, payload: { reason: 'archive_corruption' } }),
        { corruptedWrite: true }
      );
      assert.fail('Existing store state was mutated by a rejected archive import');
    }

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `atomicRejections=${rejectedCount}, preservedRevision=${postSession.revision}`
    };
  } finally {
    await store.close();
  }
}

async function runM09(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m09', diagnostics });
  try {
    await store.init();
    const mem = await store.addConfirmedMemory(spec.memory);
    const yesterdayTs = Date.now() - spec.hoursAgo * 3600 * 1000;

    const kernel = createSceneKernel({
      initialState: {
        sceneId: SCENE_ID,
        pose: 'idle',
        lastVisitedAt: yesterdayTs,
        sceneRevision: 2
      },
      sessionId: 'sess_h2_m09',
      diagnostics
    });

    const activeMemories = await store.listConfirmedMemories();
    const enterDay2 = kernel.enterScene({
      source: spec.entryQuery,
      latestConfirmedMemory: activeMemories[0] || null
    });

    assert.equal(enterDay2.state.sceneId, spec.expected.sceneId);
    assert.equal(enterDay2.event.payload.source, spec.expected.source);
    assert.equal(enterDay2.event.payload.previousVisitedAt, yesterdayTs);
    assert.equal(enterDay2.event.payload.hasCatchupMemory, true);
    assert.ok(enterDay2.state.lastVisitedAt > yesterdayTs);
    assert.ok(
      typeof enterDay2.catchupHint === 'string' &&
        enterDay2.catchupHint.includes(spec.expected.hintContains),
      'Cross-day revisit must synthesize natural catchupHint from confirmed memory'
    );

    // Delete that memory and verify subsequent cross-day revisit never mentions deleted memory
    await store.deleteConfirmedMemory(mem.id);
    const activeAfterDelete = await store.listConfirmedMemories();
    assert.equal(activeAfterDelete.length, 0);
    const softDeletedRecord = (await store.listConfirmedMemories({ includeDeleted: true }))[0];

    const enterWithList = kernel.enterScene({
      source: spec.entryQuery,
      latestConfirmedMemory: activeAfterDelete[0] || null
    });
    assert.equal(enterWithList.catchupHint, spec.expected.hintAfterDelete);
    assert.equal(enterWithList.event.payload.hasCatchupMemory, false);

    // Even if a caller accidentally passes the soft-deleted record directly, kernel must reject it
    const enterWithDeletedObj = kernel.enterScene({
      source: spec.entryQuery,
      latestConfirmedMemory: softDeletedRecord
    });
    assert.equal(enterWithDeletedObj.catchupHint, null);
    assert.equal(enterWithDeletedObj.event.payload.hasCatchupMemory, false);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `previousVisited=${spec.hoursAgo}h_ago, catchup=ok, afterDeleteHint=null`
    };
  } finally {
    await store.close();
  }
}

async function runM10(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_m10', diagnostics });
  try {
    await store.init();
    const m1 = await store.addConfirmedMemory(spec.seedMemories[0]);
    await store.addConfirmedMemory(spec.seedMemories[1]);
    await store.deleteConfirmedMemory(m1.id);
    for (const jrn of spec.seedJournal) {
      await store.addJournalEntry(jrn);
    }
    await store.saveSession({
      sessionId: 'default',
      messages: spec.seedHistory,
      sceneSnapshot: { sceneId: SCENE_ID, pose: 'soft', nightAmbience: true }
    });

    const clearRes = await store.clearAllData();
    assert.equal(clearRes.ok, true);

    await store.close();
    await store.init();

    assert.equal((await store.listConfirmedMemories()).length, spec.expected.memoriesAfterClear);
    assert.equal(
      (await store.listConfirmedMemories({ includeDeleted: true })).length,
      spec.expected.deletedMemoriesAfterClear
    );
    assert.equal((await store.listJournalEntries()).length, spec.expected.journalAfterClear);
    assert.equal((await store.queryRelevantMemories('')).length, spec.expected.indexHitsAfterClear);
    assert.equal(await store.getSession('default'), spec.expected.sessionAfterClear);

    // Fresh scene opening after full clear
    const kernel = createSceneKernel({ sessionId: 'default', diagnostics });
    const reenter = kernel.enterScene({ source: 'web_default', latestConfirmedMemory: null });
    assert.equal(reenter.state.pose, spec.expected.freshPoseOnReenter);
    assert.equal(reenter.catchupHint, null);
    assert.ok(OPENING_MESSAGE.includes('大胆！'));

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: 'allStoresCleared=true, indexEntries=0, freshOpeningReady=true'
    };
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// Category II: Cancellation & Fault Cases (C01 ~ C12)
// ---------------------------------------------------------------------------

async function runC01(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c01', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  let expectedRunId = null;
  let expectedRev = null;
  const turn2Rendered = [];

  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender(evt) {
      if (!expectedRunId || evt.runId !== expectedRunId || evt.sceneRevision !== expectedRev) {
        diagnostics.record(evt, { stalePlayback: true });
        return;
      }
      turn2Rendered.push(evt.payload.delta);
    }
  });

  try {
    // Phase A: Turn 1 enqueues delayed text chunk, stops locally, then receives late chunk
    const turn1 = kernel.startTurn();
    expectedRunId = turn1.runId;
    expectedRev = turn1.sceneRevision;

    const firstEvt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_CHUNK,
      payload: { delta: spec.turn1Chunks[0] }
    });
    assert.equal(playback.enqueueTextDelta(firstEvt).accepted, true);

    const queuedEvt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_CHUNK,
      payload: { delta: spec.queuedStaleText }
    });
    assert.equal(playback.enqueueTextDelta(queuedEvt, { delayMs: 25 }).queued, true);

    expectedRunId = null;
    playback.stopLocal({ reason: 'user_stop' });
    turn2Rendered.length = 0;

    // Late packet arriving while idle after stopLocal
    const lateIdleEvt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_CHUNK,
      payload: { delta: spec.lateTextAfterStop }
    });
    assert.equal(playback.enqueueTextDelta(lateIdleEvt).accepted, false);

    // Phase B: Turn 2 starts; Turn 1 late chunks (with old rev, new rev, and mismatched rev) arrive mid-stream
    const turn2 = kernel.startTurn();
    expectedRunId = turn2.runId;
    expectedRev = turn2.sceneRevision;

    const adapter = createMockAdapter({
      mood: spec.turn2.mood,
      chunkDelayMs: spec.turn2.chunkDelayMs,
      chunks: spec.turn2.chunks,
      staleEvents: [
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 3,
          delta: spec.lateTextDuringTurn2
        },
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn2.sceneRevision,
          delayMs: 5,
          delta: spec.lateTextDuringTurn2
        },
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn2.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 7,
          delta: spec.lateTextDuringTurn2
        }
      ]
    });

    await adapter.streamTurn({
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn2.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });

    await sleep(30);
    kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision });

    assert.equal(turn2Rendered.join(''), spec.turn2.chunks.join(''));
    const stats = playback.getStats();
    assert.ok(stats.droppedStaleChunks >= spec.expected.minDroppedStaleChunks);

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `droppedStaleChunks=${stats.droppedStaleChunks}, turn2CleanLen=${turn2Rendered.join('').length}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runC02(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c02', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  let expectedRunId = null;
  let expectedRev = null;
  let audioStopHooks = 0;
  const turn1PlayedAudio = [];
  const turn2PlayedAudio = [];

  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onAudioRender(evt) {
      if (!expectedRunId || evt.runId !== expectedRunId || evt.sceneRevision !== expectedRev) {
        diagnostics.record(evt, { stalePlayback: true });
        return;
      }
      if (evt.runId === turn1Ref?.runId) {
        turn1PlayedAudio.push(evt.payload.audioData);
      } else {
        turn2PlayedAudio.push(evt.payload.audioData);
      }
    },
    onAudioStop() {
      audioStopHooks += 1;
    }
  });

  let turn1Ref = null;

  try {
    // Turn 1: play 1st audio chunk, queue a delayed audio chunk, then stopLocal()
    const turn1 = kernel.startTurn();
    turn1Ref = turn1;
    expectedRunId = turn1.runId;
    expectedRev = turn1.sceneRevision;
    const abortController = new AbortController();

    const adapter1 = createMockAdapter({
      mood: spec.turn1.mood,
      chunkDelayMs: spec.turn1.chunkDelayMs,
      chunks: spec.turn1.chunks,
      audioChunks: spec.turn1.audioChunks,
      staleEvents: [
        {
          type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: spec.turn1.lateAudioDelayMs,
          audioData: 'pcm_late_after_stop_1',
          fireAndForget: true
        }
      ]
    });

    let stoppedTurn1 = false;
    await adapter1.streamTurn({
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      signal: abortController.signal,
      onAction: (evt) => playback.enqueueAction(evt, { durationMs: 500 }),
      onChunk: (evt) => {
        if (!stoppedTurn1) {
          playback.enqueueTextDelta(evt);
        } else {
          playback.enqueueTextDelta(evt);
        }
      },
      onAudio: (audioEvt) => {
        if (!stoppedTurn1) {
          const r1 = playback.enqueueAudioChunk(audioEvt);
          assert.equal(r1.accepted, true);

          // Queue a buffered audio frame that MUST be flushed on stopLocal
          const queuedAudio = createEvent({
            sessionId: audioEvt.sessionId,
            turnId: audioEvt.turnId,
            runId: audioEvt.runId,
            sceneRevision: audioEvt.sceneRevision,
            type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
            payload: { seq: 99, audioData: 'pcm_buffered_must_flush', durationMs: 120 }
          });
          const rq = playback.enqueueAudioChunk(queuedAudio, { delayMs: spec.turn1.queuedAudioDelayMs });
          assert.equal(rq.queued, true);

          stoppedTurn1 = true;
          expectedRunId = null;
          playback.stopLocal({ abortController, reason: 'user_stop' });
        } else {
          const lateRes = playback.enqueueAudioChunk(audioEvt);
          assert.equal(lateRes.accepted, false, 'Late audio chunk after stopLocal must be rejected');
        }
      }
    });

    assert.equal(audioStopHooks, spec.expected.audioStopHooks);
    assert.equal(playback.getPendingCount(), 0, 'Buffered audio timers must be cleared by stopLocal');
    assert.equal(turn1PlayedAudio.length, 1);

    // Turn 2: new turn plays fresh audio while stale Turn 1 audio frames arrive
    const turn2 = kernel.startTurn();
    expectedRunId = turn2.runId;
    expectedRev = turn2.sceneRevision;

    const adapter2 = createMockAdapter({
      mood: spec.turn2.mood,
      chunkDelayMs: spec.turn2.chunkDelayMs,
      chunks: spec.turn2.chunks,
      audioChunks: spec.turn2.audioChunks,
      staleEvents: [
        {
          type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 3,
          audioData: 'pcm_stale_run_and_rev'
        },
        {
          type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn2.sceneRevision,
          delayMs: 5,
          audioData: 'pcm_stale_run_cur_rev'
        },
        {
          type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
          runId: turn2.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 7,
          audioData: 'pcm_cur_run_stale_rev'
        }
      ]
    });

    await adapter2.streamTurn({
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn2.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt),
      onAudio: (evt) => {
        const res = playback.enqueueAudioChunk(evt);
        if (evt.runId === turn2.runId && evt.sceneRevision === turn2.sceneRevision) {
          assert.equal(res.accepted, true);
        } else {
          assert.equal(res.accepted, false);
        }
      }
    });

    // Also test a queued audio chunk whose delay expires after a stale check
    const manualStaleDelayed = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
      payload: { seq: 100, audioData: 'pcm_stale_enqueue_delayed' }
    });
    assert.equal(playback.enqueueAudioChunk(manualStaleDelayed, { delayMs: 10 }).accepted, false);

    await sleep(Math.max(spec.turn1.queuedAudioDelayMs, spec.turn1.lateAudioDelayMs) + 20);
    kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision });

    assert.deepEqual(turn2PlayedAudio, spec.turn2.audioChunks);
    const stats = playback.getStats();
    assert.ok(
      stats.droppedStaleAudio >= spec.expected.minDroppedStaleAudio,
      `Expected droppedStaleAudio >= ${spec.expected.minDroppedStaleAudio}, got ${stats.droppedStaleAudio}`
    );

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
      detail: `acceptedAudio=${stats.acceptedAudio}, droppedStaleAudio=${stats.droppedStaleAudio}, audioStopHooks=${audioStopHooks}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runC03(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c03', diagnostics });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c03', diagnostics });

  try {
    await store.init();
    const initialEnter = kernel.enterScene({ source: 'web_default' });
    const revBefore = initialEnter.state.sceneRevision;

    let sceneSwitched = false;
    const postSwitchRenders = [];

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender(evt) {
        if (sceneSwitched) {
          postSwitchRenders.push(evt);
          diagnostics.record(evt, { stalePlayback: true });
        }
      },
      onAudioRender(evt) {
        if (sceneSwitched) {
          postSwitchRenders.push(evt);
          diagnostics.record(evt, { stalePlayback: true });
        }
      },
      onActionRender(evt) {
        if (sceneSwitched) {
          postSwitchRenders.push(evt);
          diagnostics.record(evt, { stalePlayback: true });
        }
      }
    });

    try {
      const turn1 = kernel.startTurn();

      // Start active action + queued delayed text + queued delayed audio in old scene
      const actEvt = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: 'lower_voice',
        payload: { mood: 'soft', action: 'lower_voice' }
      });
      assert.equal(playback.enqueueAction(actEvt, { durationMs: 60 }).accepted, true);

      const qText = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: { delta: spec.oldStream.chunks[0] }
      });
      assert.equal(playback.enqueueTextDelta(qText, { delayMs: 25 }).queued, true);

      const qAudio = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
        payload: { audioData: spec.oldStream.audioChunks[0] }
      });
      assert.equal(playback.enqueueAudioChunk(qAudio, { delayMs: 25 }).queued, true);

      assert.equal(playback.getPendingCount(), 3);

      // Mid-stream scene switch WITHOUT manually calling stopLocal()
      sceneSwitched = true;
      const reenter = kernel.enterScene({ source: spec.reenterQuery });
      assert.equal(reenter.state.sceneRevision, revBefore + 1);
      assert.equal(reenter.state.activeRunId, null);
      assert.equal(reenter.state.pose, spec.expected.postReenterPose);
      assert.equal(reenter.state.interactionState, spec.expected.postReenterInteraction);
      assert.equal(playback.getPendingCount(), 0, 'Kernel scene switch must prune invalidated timers immediately');

      // Late in-flight packets from old stream arrive after scene switch
      const lateText = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: { delta: spec.oldStream.chunks[1] }
      });
      const lateAudio = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
        payload: { audioData: spec.oldStream.audioChunks[1] }
      });
      const lateAction = createEvent({
        sessionId: initialEnter.state.sessionId,
        turnId: turn1.turnId,
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: 'lower_voice',
        payload: { mood: 'soft', action: 'lower_voice' }
      });

      assert.equal(playback.enqueueTextDelta(lateText).accepted, false);
      assert.equal(playback.enqueueAudioChunk(lateAudio).accepted, false);
      assert.equal(playback.enqueueAction(lateAction).accepted, false);

      const staleFinish = kernel.finishTurn({
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision
      });
      assert.equal(staleFinish.ok, false);
      assert.equal(staleFinish.reason, 'stale');

      await sleep(70);
      assert.equal(postSwitchRenders.length, 0, 'Zero renders permitted from pre-switch stream');
      assert.equal(await store.getSession('default'), null, 'Old aborted scene turn must not write dirty session');

      const metrics = diagnostics.getMetrics();
      assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
      assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);
      assert.ok(metrics.droppedStaleCount >= spec.expected.minDroppedStaleCount);

      return {
        metrics,
        stopSamples: [],
        detail: `rev=${revBefore}->${reenter.state.sceneRevision}, droppedStale=${metrics.droppedStaleCount}, postSwitchRenders=0`
      };
    } finally {
      playback.clearPendingTimers();
    }
  } finally {
    await store.close();
  }
}

async function runC04(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c04', diagnostics });
  const playback = createPlaybackEngine({ kernel, diagnostics });

  try {
    let prevRevision = kernel.getSnapshot().sceneRevision;
    const observedRevisions = [];

    for (let i = 0; i < spec.rapidTriggers.length; i += 1) {
      // Simulate brief mid-entry transient activity on alternate taps
      if (i % 2 === 1) {
        const transientTurn = kernel.startTurn();
        playback.enqueueTextDelta(
          createEvent({
            sessionId: 'sess_h2_c04',
            turnId: transientTurn.turnId,
            runId: transientTurn.runId,
            sceneRevision: transientTurn.sceneRevision,
            type: EVENT_TYPES.MODEL_CHUNK,
            payload: { delta: '瞬态未完成片段' }
          }),
          { delayMs: 40 }
        );
      }

      const res = kernel.enterScene({ source: spec.rapidTriggers[i] });
      assert.equal(res.state.sceneRevision, prevRevision + 1, 'sceneRevision must increment by 1 per enterScene');
      prevRevision = res.state.sceneRevision;
      observedRevisions.push(res.state.sceneRevision);
      assert.equal(playback.getPendingCount(), 0, 'No dangling timer allowed across rapid scene triggers');
    }

    await sleep(50);

    const finalSnap = kernel.getSnapshot();
    assert.equal(observedRevisions.length, spec.expected.triggerCount);
    assert.equal(finalSnap.pose, spec.expected.finalPose);
    assert.equal(finalSnap.interactionState, spec.expected.finalInteractionState);
    assert.equal(finalSnap.activeRunId, null);
    assert.equal(finalSnap.currentAction, null);
    assert.equal(finalSnap.props.towel, 'warm_in_hand');
    assert.equal(playback.getPendingCount(), spec.expected.pendingTimers);

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `triggers=${observedRevisions.length}, revisions=[${observedRevisions.join('->')}], pendingTimers=0`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runC05(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c05', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  const followUpRenders = [];
  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onActionRender(evt, record) {
      if (evt?.payload?.reason === 'action_complete') {
        followUpRenders.push({ evt, record });
      }
    }
  });

  try {
    // Part A: Duplicate notifyActionFinished & completeAction on the same actionId in Turn 1
    const turn1 = kernel.startTurn();
    const act1Evt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      type: EVENT_TYPES.MODEL_ACTION,
      actionId: spec.action,
      payload: { mood: spec.mood, action: spec.action }
    });
    const apply1 = playback.enqueueAction(act1Evt, { autoComplete: false });
    assert.equal(apply1.accepted, true);

    const firstComplete = playback.notifyActionFinished({
      actionId: spec.action,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision
    });
    assert.equal(firstComplete.completed, true);
    assert.equal(followUpRenders.length, spec.expected.turn1FollowUpRenderCount);

    // 2nd & 3rd duplicate completion callbacks must be rejected with zero extra follow-up renders
    const dup1 = playback.notifyActionFinished({
      actionId: spec.action,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision
    });
    const dup2 = kernel.completeAction({
      actionId: spec.action,
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision
    });
    assert.equal(dup1.completed, false);
    assert.equal(dup1.stale, true);
    assert.equal(dup2.ok, false);
    assert.equal(followUpRenders.length, spec.expected.turn1FollowUpRenderCount);

    kernel.finishTurn({ runId: turn1.runId, sceneRevision: turn1.sceneRevision });

    // Part B: Cross-turn late callback with SAME actionId ('hand_towel') must NOT clobber Turn 2's active timer
    const turn1b = kernel.startTurn();
    kernel.cancelActiveRun('superseded');

    const turn2 = kernel.startTurn();
    const act2Evt = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn2.turnId,
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      type: EVENT_TYPES.MODEL_ACTION,
      actionId: spec.action,
      payload: { mood: spec.mood, action: spec.action }
    });
    const apply2 = playback.enqueueAction(act2Evt, {
      durationMs: spec.turn2DurationMs,
      autoComplete: true
    });
    assert.equal(apply2.accepted, true);
    assert.equal(playback.getPendingCount(), 1);

    // Inject late callback carrying Turn 1b's stale runId & same actionId ('hand_towel')
    const crossTurnStaleCb = playback.notifyActionFinished({
      actionId: spec.action,
      runId: turn1b.runId,
      sceneRevision: turn1b.sceneRevision
    });
    assert.equal(crossTurnStaleCb.completed, false);
    assert.equal(crossTurnStaleCb.stale, true);
    assert.equal(playback.getPendingCount(), 1, 'Stale callback must NOT clear Turn 2 active action timer');

    // Wait for Turn 2's legitimate timer to fire and complete naturally
    await sleep(spec.turn2DurationMs + 20);
    assert.equal(kernel.getSnapshot().currentAction, null, 'Turn 2 timer should have auto-completed');
    assert.equal(followUpRenders.length, 2, 'Turn 2 legitimate completion should render follow-up once');

    kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision });

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `followUpRenders=${followUpRenders.length}, timerPreservedAcrossStaleDup=true`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runC06(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c06', diagnostics });
  try {
    await store.init();

    // Seed initial session (revision = 1)
    const initSave = await store.saveSession({
      sessionId: 'default',
      messages: [spec.initialMessage]
    });
    assert.equal(initSave.ok, true);
    assert.equal(initSave.revision, spec.expected.initialRevision);

    // Tab A and Tab B both read revision = 1 concurrently
    const tabASnapshot = await store.getSession('default');
    const tabBSnapshot = await store.getSession('default');
    assert.equal(tabASnapshot.revision, 1);
    assert.equal(tabBSnapshot.revision, 1);

    // Concurrent writes with identical expectedRevision = 1
    const [resA, resB] = await Promise.all([
      store.saveSession({
        sessionId: 'default',
        expectedRevision: tabASnapshot.revision,
        eventId: 'evt_c06_tab_a',
        messages: [...tabASnapshot.messages, spec.tabAMessage]
      }),
      store.saveSession({
        sessionId: 'default',
        expectedRevision: tabBSnapshot.revision,
        eventId: 'evt_c06_tab_b',
        messages: [...tabBSnapshot.messages, spec.tabBMessage]
      })
    ]);

    const winners = [resA, resB].filter((r) => r.ok);
    const losers = [resA, resB].filter((r) => !r.ok);
    assert.equal(winners.length, 1, 'Exactly one concurrent writer must win');
    assert.equal(losers.length, 1, 'Second concurrent writer with stale expectedRevision must be rejected');
    assert.equal(winners[0].revision, spec.expected.winnerRevision);
    assert.equal(losers[0].reason, spec.expected.conflictReason);
    assert.equal(losers[0].currentRevision, spec.expected.winnerRevision);

    // Loser reloads latest session, merges its unsaved message cleanly, and retries with updated expectedRevision
    const latestAfterConflict = await store.getSession('default');
    const missingMsg = resA.ok ? spec.tabBMessage : spec.tabAMessage;
    const retrySave = await store.saveSession({
      sessionId: 'default',
      expectedRevision: latestAfterConflict.revision,
      eventId: 'evt_c06_merge_retry',
      messages: [...latestAfterConflict.messages, missingMsg]
    });
    assert.equal(retrySave.ok, true);
    assert.equal(retrySave.revision, spec.expected.mergedRevision);

    const finalSession = await store.getSession('default');
    assert.equal(finalSession.messages.length, spec.expected.finalMessageCount);
    const allContents = finalSession.messages.map((m) => m.content).join(' | ');
    assert.ok(allContents.includes(spec.tabAMessage.content) && allContents.includes(spec.tabBMessage.content));

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `winnerRev=${winners[0].revision}, conflictDetected=true, mergedRev=${retrySave.revision}`
    };
  } finally {
    await store.close();
  }
}

async function runC07(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c07', diagnostics });
  try {
    await store.init();

    const results = [];
    for (let i = 0; i < spec.retryCount; i += 1) {
      const res = await store.saveSession({
        sessionId: 'default',
        expectedRevision: 0, // Even with initial expectedRevision=0, retry with same eventId must dedupe cleanly!
        eventId: spec.eventId,
        messages: spec.messages
      });
      results.push(res);
    }

    assert.equal(results[0].ok, true);
    assert.equal(results[0].deduped, false);
    assert.equal(results[0].revision, spec.expected.finalRevision);

    for (let i = 1; i < results.length; i += 1) {
      assert.equal(results[i].ok, true);
      assert.equal(results[i].deduped, true, `Retry #${i} with identical eventId must return deduped=true`);
      assert.equal(results[i].revision, spec.expected.finalRevision);
    }

    const persisted = await store.getSession('default');
    assert.equal(persisted.revision, spec.expected.finalRevision);
    assert.equal(persisted.messages.length, spec.expected.finalMessageCount);

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `commits=${spec.retryCount}, deduped=${spec.retryCount - 1}, revision=${persisted.revision}`
    };
  } finally {
    await store.close();
  }
}

async function runC08(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c08', diagnostics });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c08', diagnostics });

  try {
    await store.init();
    const opening = [{ id: 'c08_open', role: 'assistant', content: OPENING_MESSAGE }];
    await store.saveSession({ sessionId: 'default', messages: opening });

    const enterRes = kernel.enterScene({ source: 'web_default' });
    let textCount = 0;
    let audioCount = 0;
    let actionCount = 0;
    let errorEvt = null;

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender: () => { textCount += 1; },
      onAudioRender: () => { audioCount += 1; },
      onActionRender: () => { actionCount += 1; }
    });

    try {
      const turn = kernel.startTurn();
      const adapter = createMockAdapter({
        chunkDelayMs: 4,
        failWith: spec.failure
      });

      const streamRes = await adapter.streamTurn({
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        onChunk: (evt) => playback.enqueueTextDelta(evt),
        onAudio: (evt) => playback.enqueueAudioChunk(evt),
        onAction: (evt) => playback.enqueueAction(evt),
        onError: (evt) => {
          errorEvt = evt;
          diagnostics.record(evt);
        }
      });

      assert.equal(streamRes.ok, false);
      assert.equal(streamRes.aborted, false);
      assert.ok(errorEvt && errorEvt.type === EVENT_TYPES.MODEL_ERROR);
      assert.ok(errorEvt.payload.message.includes('网络请求失败'));

      // Cleanly settle failed turn without persisting failed empty turn
      const fin = kernel.finishTurn({ runId: turn.runId, sceneRevision: turn.sceneRevision });
      assert.equal(fin.ok, true);
      assert.equal(kernel.getSnapshot().interactionState, spec.expected.interactionStateAfterError);
      assert.equal(kernel.getSnapshot().activeRunId, null);

      assert.equal(textCount, spec.expected.renderedTextCount);
      assert.equal(audioCount, spec.expected.renderedAudioCount);
      assert.equal(actionCount, spec.expected.renderedActionCount);

      const persisted = await store.getSession('default');
      assert.equal(persisted.messages.length, spec.expected.persistedMessageCount);

      const metrics = diagnostics.getMetrics();
      assert.equal(metrics.errorCount, spec.expected.errorCount);
      assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
      assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

      return {
        metrics,
        stopSamples: [],
        detail: `0_chunk_net_fail=handled, state=${kernel.getSnapshot().interactionState}, persistedMsgs=${persisted.messages.length}`
      };
    } finally {
      playback.clearPendingTimers();
    }
  } finally {
    await store.close();
  }
}

async function runC09(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c09', diagnostics });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c09', diagnostics });

  try {
    await store.init();
    const baselineMessages = [{ id: 'c09_open', role: 'assistant', content: OPENING_MESSAGE }];
    const baseSave = await store.saveSession({ sessionId: 'default', messages: baselineMessages });

    const enterRes = kernel.enterScene({ source: 'web_default' });
    let turnFailed = false;
    let renderedBeforeError = 0;

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender(evt) {
        if (turnFailed) {
          diagnostics.record(evt, { stalePlayback: true });
        } else {
          renderedBeforeError += 1;
        }
      },
      onAudioRender(evt) {
        if (turnFailed) {
          diagnostics.record(evt, { stalePlayback: true });
        }
      }
    });

    try {
      const turn = kernel.startTurn();
      const adapter = createMockAdapter({
        mood: spec.partialStream.mood,
        chunkDelayMs: spec.partialStream.chunkDelayMs,
        chunks: spec.partialStream.chunks,
        audioChunks: spec.partialStream.audioChunks,
        failWith: spec.partialStream.failWith
      });

      const streamRes = await adapter.streamTurn({
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        onAction: (evt) => playback.enqueueAction(evt, { durationMs: 400 }),
        onChunk: (evt) => {
          playback.enqueueTextDelta(evt);
          // Also enqueue a delayed buffered chunk before error strikes
          playback.enqueueTextDelta(
            createEvent({
              sessionId: evt.sessionId,
              turnId: evt.turnId,
              runId: evt.runId,
              sceneRevision: evt.sceneRevision,
              type: EVENT_TYPES.MODEL_CHUNK,
              payload: { delta: '（缓冲待播片段）' }
            }),
            { delayMs: 40 }
          );
        },
        onAudio: (evt) => playback.enqueueAudioChunk(evt),
        onError: (evt) => {
          turnFailed = true;
          diagnostics.record(evt);
          playback.clearPendingTimers();
          kernel.cancelActiveRun('network_interrupted');
        }
      });

      assert.equal(streamRes.ok, false);
      assert.ok(renderedBeforeError >= 1);
      assert.equal(playback.getPendingCount(), spec.expected.pendingAfterCleanup);
      assert.equal(kernel.getSnapshot().interactionState, spec.expected.interactionStateAfterCleanup);
      assert.equal(kernel.getSnapshot().activeRunId, null);

      // Late residual packet arriving after mid-stream failure
      const lateText = createEvent({
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: { delta: spec.latePacketText }
      });
      const lateAudio = createEvent({
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
        payload: { audioData: 'pcm_c09_late_after_fail' }
      });
      assert.equal(playback.enqueueTextDelta(lateText).accepted, false);
      assert.equal(playback.enqueueAudioChunk(lateAudio).accepted, false);

      await sleep(50);

      // Persisted session must remain intact at baseline (uncorrupted by half-broken failed turn)
      const persisted = await store.getSession('default');
      assert.equal(persisted.revision, baseSave.revision);
      assert.equal(persisted.messages.length, baselineMessages.length);

      const metrics = diagnostics.getMetrics();
      assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
      assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

      return {
        metrics,
        stopSamples: [],
        detail: `partialChunksBeforeFail=${renderedBeforeError}, pendingTimers=0, persistedUnchanged=true`
      };
    } finally {
      playback.clearPendingTimers();
    }
  } finally {
    await store.close();
  }
}

async function runC10(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c10', diagnostics });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c10', diagnostics });

  try {
    await store.init();
    const enterRes = kernel.enterScene({ source: 'web_default' });

    let activeExpectedRunId = null;
    let activeExpectedRev = null;
    const turn2TextDeltas = [];
    const turn2AudioFrames = [];

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender(evt) {
        if (evt.runId !== activeExpectedRunId || evt.sceneRevision !== activeExpectedRev) {
          diagnostics.record(evt, { stalePlayback: true });
          return;
        }
        turn2TextDeltas.push(evt.payload.delta);
      },
      onAudioRender(evt) {
        if (evt.runId !== activeExpectedRunId || evt.sceneRevision !== activeExpectedRev) {
          diagnostics.record(evt, { stalePlayback: true });
          return;
        }
        turn2AudioFrames.push(evt.payload.audioData);
      },
      onActionRender(evt) {
        if (evt.runId !== null && (evt.runId !== activeExpectedRunId || evt.sceneRevision !== activeExpectedRev)) {
          diagnostics.record(evt, { stalePlayback: true });
        }
      }
    });

    try {
      // Turn 1 fails due to network disconnect
      const turn1 = kernel.startTurn();
      activeExpectedRunId = turn1.runId;
      activeExpectedRev = turn1.sceneRevision;

      const failAdapter = createMockAdapter({
        chunkDelayMs: 3,
        failWith: spec.turn1Fail
      });
      const res1 = await failAdapter.streamTurn({
        runId: turn1.runId,
        sceneRevision: turn1.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: turn1.turnId,
        onError: (evt) => diagnostics.record(evt)
      });
      assert.equal(res1.ok, false);
      kernel.finishTurn({ runId: turn1.runId, sceneRevision: turn1.sceneRevision });

      // User immediately retries -> Turn 2 succeeds while ghost packets from Turn 1 arrive late
      const turn2 = kernel.startTurn();
      activeExpectedRunId = turn2.runId;
      activeExpectedRev = turn2.sceneRevision;

      const retryAdapter = createMockAdapter({
        mood: spec.turn2Success.mood,
        chunkDelayMs: spec.turn2Success.chunkDelayMs,
        chunks: spec.turn2Success.chunks,
        audioChunks: spec.turn2Success.audioChunks,
        staleEvents: [
          {
            type: EVENT_TYPES.MODEL_CHUNK,
            runId: turn1.runId,
            sceneRevision: turn1.sceneRevision,
            delayMs: 4,
            delta: spec.ghostFromTurn1.text
          },
          {
            type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
            runId: turn1.runId,
            sceneRevision: turn2.sceneRevision,
            delayMs: 5,
            audioData: spec.ghostFromTurn1.audio
          },
          {
            type: EVENT_TYPES.MODEL_ACTION,
            runId: turn1.runId,
            sceneRevision: turn2.sceneRevision,
            delayMs: 6,
            mood: spec.ghostFromTurn1.mood
          }
        ]
      });

      const res2 = await retryAdapter.streamTurn({
        runId: turn2.runId,
        sceneRevision: turn2.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: turn2.turnId,
        onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
        onChunk: (evt) => playback.enqueueTextDelta(evt),
        onAudio: (evt) => playback.enqueueAudioChunk(evt)
      });
      assert.equal(res2.ok, true);
      assert.equal(kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision }).ok, true);

      const finalReply = turn2TextDeltas.join('');
      assert.equal(finalReply, spec.turn2Success.chunks.join(''));
      assert.ok(!finalReply.includes(spec.ghostFromTurn1.text));
      assert.deepEqual(turn2AudioFrames, spec.turn2Success.audioChunks);

      // Persist clean Turn 2 conversation
      const saveRes = await store.saveSession({
        sessionId: 'default',
        eventId: 'evt_c10_turn2_commit',
        messages: [
          { id: 'c10_u', role: 'user', content: spec.userPrompt },
          { id: 'c10_a', role: 'assistant', content: finalReply }
        ],
        sceneSnapshot: kernel.getSnapshot()
      });
      assert.equal(saveRes.ok, true);

      const session = await store.getSession('default');
      assert.equal(session.messages.length, spec.expected.finalPersistedMessages);

      const metrics = diagnostics.getMetrics();
      assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
      assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);
      assert.ok(metrics.droppedStaleCount >= spec.expected.minDroppedStaleCount);

      return {
        metrics,
        stopSamples: [],
        detail: `turn1=failed, turn2=committed(${session.messages.length} msgs), ghostDropped=${metrics.droppedStaleCount}`
      };
    } finally {
      playback.clearPendingTimers();
    }
  } finally {
    await store.close();
  }
}

async function runC11(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });

  // Verify both createSceneKernel({ initialState }) AND kernel.hydrate(danglingSnapshot)
  const coldBootKernel = createSceneKernel({
    initialState: spec.danglingSnapshot,
    sessionId: 'sess_h2_c11_cold',
    diagnostics
  });
  const coldSnap = coldBootKernel.getSnapshot();
  assert.equal(coldSnap.activeRunId, spec.expected.hydratedActiveRunId);
  assert.equal(coldSnap.currentAction, spec.expected.hydratedCurrentAction);
  assert.equal(coldSnap.interactionState, spec.expected.hydratedInteractionState);

  const kernel = createSceneKernel({ sessionId: 'sess_h2_c11_hydrate', diagnostics });
  const playback = createPlaybackEngine({ kernel, diagnostics });

  try {
    // Simulate mid-generation before reload, then hydrate with dangling snapshot
    const interruptedTurn = kernel.startTurn();
    playback.enqueueTextDelta(
      createEvent({
        sessionId: 'sess_h2_c11_hydrate',
        turnId: interruptedTurn.turnId,
        runId: interruptedTurn.runId,
        sceneRevision: interruptedTurn.sceneRevision,
        type: EVENT_TYPES.MODEL_CHUNK,
        payload: { delta: '刷新前未发完的悬挂缓冲' }
      }),
      { delayMs: 30 }
    );

    const hydrated = kernel.hydrate(spec.danglingSnapshot);
    assert.equal(hydrated.activeRunId, spec.expected.hydratedActiveRunId, 'hydrate must clear dangling activeRunId');
    assert.equal(hydrated.currentAction, spec.expected.hydratedCurrentAction, 'hydrate must clear dangling currentAction');
    assert.equal(hydrated.interactionState, spec.expected.hydratedInteractionState, 'hydrate must converge generating -> idle');
    assert.equal(hydrated.pose, spec.expected.hydratedPose);
    assert.equal(hydrated.sceneRevision, spec.expected.hydratedSceneRevision);
    assert.equal(hydrated.turnCounter, spec.expected.hydratedTurnCounter);
    assert.equal(hydrated.nightAmbience, spec.expected.hydratedNightAmbience);
    assert.equal(hydrated.rainAudioEnabled, spec.expected.hydratedRainAudioEnabled);
    assert.equal(hydrated.draftWatchEnabled, spec.expected.hydratedDraftWatchEnabled);
    assert.equal(hydrated.lastVisitedAt, spec.danglingSnapshot.lastVisitedAt);
    assert.equal(hydrated.props.towel, 'handed_to_user');
    assert.equal(playback.getPendingCount(), 0);

    // Also verify 'stopping' dangling state converges cleanly to 'idle'
    const hydratedFromStopping = kernel.hydrate({
      ...spec.danglingSnapshot,
      activeRunId: null,
      currentAction: null,
      interactionState: 'stopping'
    });
    assert.equal(hydratedFromStopping.interactionState, 'idle');

    // Old dangling runId packet must be rejected
    const danglingChunk = createEvent({
      sessionId: 'sess_h2_c11_hydrate',
      turnId: 5,
      runId: spec.danglingSnapshot.activeRunId,
      sceneRevision: hydrated.sceneRevision,
      type: EVENT_TYPES.MODEL_CHUNK,
      payload: { delta: '旧快照幽灵文本' }
    });
    assert.equal(playback.enqueueTextDelta(danglingChunk).accepted, false);

    // Verify new turn launches and completes smoothly without deadlock
    const rendered = [];
    const freshPlayback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender: (evt) => rendered.push(evt.payload.delta)
    });
    try {
      const newTurn = kernel.startTurn();
      assert.equal(newTurn.turnId, spec.expected.hydratedTurnCounter + 1);
      const adapter = createMockAdapter(spec.recoveryTurn);
      const res = await adapter.streamTurn({
        runId: newTurn.runId,
        sceneRevision: newTurn.sceneRevision,
        sessionId: 'sess_h2_c11_hydrate',
        turnId: newTurn.turnId,
        onAction: (evt) => freshPlayback.enqueueAction(evt, { autoComplete: false }),
        onChunk: (evt) => freshPlayback.enqueueTextDelta(evt)
      });
      assert.equal(res.ok, true);
      assert.equal(rendered.join(''), spec.recoveryTurn.chunks.join(''));
      assert.equal(kernel.finishTurn({ runId: newTurn.runId, sceneRevision: newTurn.sceneRevision }).ok, true);
    } finally {
      freshPlayback.clearPendingTimers();
    }

    await sleep(35);
    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      stopSamples: [],
      detail: `hydratedState=${hydrated.interactionState}, preservedRev=${hydrated.sceneRevision}, nextTurnId=${kernel.getSnapshot().turnCounter}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runC12(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 1000 });
  const store = createMemoryStore({ channelName: 'xiaotao_h2_c12', diagnostics });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_c12', diagnostics });

  try {
    await store.init();
    const enterRes = kernel.enterScene({ source: 'web_default' });

    let currentValidRunId = null;
    let currentValidRev = null;
    const finalRenderedText = [];
    const finalRenderedAudio = [];
    const previousTurns = [];

    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onTextRender(evt) {
        if (!currentValidRunId || evt.runId !== currentValidRunId || evt.sceneRevision !== currentValidRev) {
          diagnostics.record(evt, { stalePlayback: true });
          return;
        }
        if (evt.turnId === spec.rapidRounds + 1) {
          finalRenderedText.push(evt.payload.delta);
        }
      },
      onAudioRender(evt) {
        if (!currentValidRunId || evt.runId !== currentValidRunId || evt.sceneRevision !== currentValidRev) {
          diagnostics.record(evt, { stalePlayback: true });
          return;
        }
        if (evt.turnId === spec.rapidRounds + 1) {
          finalRenderedAudio.push(evt.payload.audioData);
        }
      },
      onActionRender(evt) {
        if (evt.runId !== null && (!currentValidRunId || evt.runId !== currentValidRunId || evt.sceneRevision !== currentValidRev)) {
          diagnostics.record(evt, { stalePlayback: true });
        }
      }
    });

    try {
      for (let i = 0; i < spec.rapidRounds; i += 1) {
        const turn = kernel.startTurn();
        currentValidRunId = turn.runId;
        currentValidRev = turn.sceneRevision;
        previousTurns.push(turn);

        const abortController = new AbortController();
        const mood = i % 2 === 0 ? 'towel' : 'soft';
        const actionName = mood === 'towel' ? 'hand_towel' : 'lower_voice';

        // Enqueue immediate + delayed text, audio, and action
        playback.enqueueAction(
          createEvent({
            sessionId: enterRes.state.sessionId,
            turnId: turn.turnId,
            runId: turn.runId,
            sceneRevision: turn.sceneRevision,
            type: EVENT_TYPES.MODEL_ACTION,
            actionId: `${actionName}_${i}`,
            payload: { mood, action: actionName }
          }),
          { durationMs: 300 }
        );
        playback.enqueueTextDelta(
          createEvent({
            sessionId: enterRes.state.sessionId,
            turnId: turn.turnId,
            runId: turn.runId,
            sceneRevision: turn.sceneRevision,
            type: EVENT_TYPES.MODEL_CHUNK,
            payload: { delta: `第${i + 1}轮首片` }
          })
        );
        playback.enqueueTextDelta(
          createEvent({
            sessionId: enterRes.state.sessionId,
            turnId: turn.turnId,
            runId: turn.runId,
            sceneRevision: turn.sceneRevision,
            type: EVENT_TYPES.MODEL_CHUNK,
            payload: { delta: `第${i + 1}轮延迟文本` }
          }),
          { delayMs: 20 }
        );
        playback.enqueueAudioChunk(
          createEvent({
            sessionId: enterRes.state.sessionId,
            turnId: turn.turnId,
            runId: turn.runId,
            sceneRevision: turn.sceneRevision,
            type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
            payload: { audioData: `pcm_round_${i}` }
          }),
          { delayMs: 18 }
        );

        // Millisecond-level rapid user interrupt
        currentValidRunId = null;
        const stopRes = playback.stopLocal({ abortController, reason: 'user_stop' });
        assert.equal(stopRes.stopped, true);
        assert.ok(stopRes.latencyMs <= spec.maxStopLatencyMs);
        assert.equal(playback.getPendingCount(), 0);

        // Bombard engine with late stale packets from all earlier interrupted rounds
        for (const old of previousTurns) {
          assert.equal(
            playback.enqueueTextDelta(
              createEvent({
                sessionId: enterRes.state.sessionId,
                turnId: old.turnId,
                runId: old.runId,
                sceneRevision: old.sceneRevision,
                type: EVENT_TYPES.MODEL_CHUNK,
                payload: { delta: '高频残包文本' }
              })
            ).accepted,
            false
          );
          assert.equal(
            playback.enqueueAudioChunk(
              createEvent({
                sessionId: enterRes.state.sessionId,
                turnId: old.turnId,
                runId: old.runId,
                sceneRevision: old.sceneRevision,
                type: EVENT_TYPES.MODEL_AUDIO_CHUNK,
                payload: { audioData: 'pcm_rapid_stale' }
              })
            ).accepted,
            false
          );
        }
      }

      // Final round after rapid interrupts completes cleanly and persists
      const finalTurn = kernel.startTurn();
      currentValidRunId = finalTurn.runId;
      currentValidRev = finalTurn.sceneRevision;

      const adapter = createMockAdapter(spec.finalSettleTurn);
      const res = await adapter.streamTurn({
        runId: finalTurn.runId,
        sceneRevision: finalTurn.sceneRevision,
        sessionId: enterRes.state.sessionId,
        turnId: finalTurn.turnId,
        onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
        onChunk: (evt) => playback.enqueueTextDelta(evt),
        onAudio: (evt) => playback.enqueueAudioChunk(evt)
      });
      assert.equal(res.ok, true);
      assert.equal(kernel.finishTurn({ runId: finalTurn.runId, sceneRevision: finalTurn.sceneRevision }).ok, true);

      await sleep(30);
      assert.equal(finalRenderedText.join(''), spec.finalSettleTurn.chunks.join(''));
      assert.deepEqual(finalRenderedAudio, spec.finalSettleTurn.audioChunks);
      assert.equal(playback.getPendingCount(), 0);

      const saveRes = await store.saveSession({
        sessionId: 'default',
        eventId: createId('c12_save'),
        messages: [
          { role: 'user', content: '终于想好怎么跟你说啦。' },
          { role: 'assistant', content: finalRenderedText.join('') }
        ]
      });
      assert.equal(saveRes.ok, true);

      const metrics = diagnostics.getMetrics();
      assert.equal(metrics.stopLatencyCount, spec.expected.stopCount);
      assert.ok(metrics.stopLatencyP95Ms <= spec.expected.maxStopLatencyP95Ms);
      assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
      assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

      return {
        metrics,
        stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
        detail: `rapidStops=${metrics.stopLatencyCount}, stopP95=${metrics.stopLatencyP95Ms}ms, droppedStale=${metrics.droppedStaleCount}`
      };
    } finally {
      playback.clearPendingTimers();
    }
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// Category III: Dialogue & Action Selection Cases (D01 ~ D08)
// ---------------------------------------------------------------------------

async function runD01(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d01', diagnostics });
  const enterRes = kernel.enterScene({ source: spec.entryQuery });

  assert.equal(enterRes.state.sceneId, spec.expected.sceneId);
  assert.equal(enterRes.event.payload.source, spec.expected.source);

  const deltas = [];
  let actionApplied = null;
  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender: (evt) => deltas.push(evt.payload.delta),
    onActionRender: (_evt, rec) => { actionApplied = rec; }
  });

  try {
    const turn = kernel.startTurn();
    const adapter = createMockAdapter(spec.stream);
    const res = await adapter.streamTurn({
      runId: turn.runId,
      sceneRevision: turn.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });

    assert.equal(res.ok, true);
    const fullText = deltas.join('');
    assert.equal(fullText, spec.stream.chunks.join(''));
    assert.ok(!fullText.includes('[mood:'), '[mood:towel] tag must never leak into rendered text');

    const snap = kernel.getSnapshot();
    assert.ok(actionApplied);
    assert.equal(actionApplied.action, spec.expected.action);
    assert.equal(snap.pose, spec.expected.pose);
    assert.equal(snap.props.towel, spec.expected.towelProp);

    kernel.finishTurn({ runId: turn.runId, sceneRevision: turn.sceneRevision });
    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `entry=${spec.expected.source}, action=${actionApplied.action}, towel=${snap.props.towel}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD02(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d02', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  const playback = createPlaybackEngine({ kernel, diagnostics });

  try {
    // Path A: Explicit [mood:soft] tag
    const turnA = kernel.startTurn();
    let actionA = null;
    const chunksA = [];
    const adapterA = createMockAdapter({
      mood: null,
      chunkDelayMs: 3,
      chunks: spec.explicitTaggedChunks
    });
    const resA = await adapterA.streamTurn({
      runId: turnA.runId,
      sceneRevision: turnA.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turnA.turnId,
      onAction: (evt) => {
        const r = playback.enqueueAction(evt, { autoComplete: false });
        actionA = r.actionRecord;
      },
      onChunk: (evt) => {
        playback.enqueueTextDelta(evt);
        chunksA.push(evt.payload.delta);
      }
    });
    assert.equal(resA.ok, true);
    assert.equal(resA.mood, spec.expected.mood);
    assert.equal(actionA?.action, spec.expected.action);
    assert.equal(kernel.getSnapshot().pose, spec.expected.pose);
    assert.ok(!chunksA.join('').includes('[mood:'));
    kernel.finishTurn({ runId: turnA.runId, sceneRevision: turnA.sceneRevision });

    // Reset pose to towel before testing untagged semantic fallback
    kernel.enterScene({ source: 'web_default' });
    assert.equal(kernel.getSnapshot().pose, 'towel');

    // Path B1: Untagged Chinese comfort dialogue via mockAdapter semantic inference
    const turnB1 = kernel.startTurn();
    let actionB1 = null;
    const adapterB1 = createMockAdapter({
      mood: null,
      chunkDelayMs: 3,
      chunks: spec.untaggedSemanticChunks
    });
    const resB1 = await adapterB1.streamTurn({
      runId: turnB1.runId,
      sceneRevision: turnB1.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turnB1.turnId,
      onAction: (evt) => {
        const r = playback.enqueueAction(evt, { autoComplete: false });
        actionB1 = r.actionRecord;
      },
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });
    assert.equal(resB1.ok, true);
    assert.equal(resB1.mood, spec.expected.mood);
    assert.equal(actionB1?.action, spec.expected.action);
    assert.equal(kernel.getSnapshot().pose, spec.expected.pose);
    kernel.finishTurn({ runId: turnB1.runId, sceneRevision: turnB1.sceneRevision });

    // Path B2: Untagged Chinese comfort dialogue via real DeepSeek SSE adapter with mock fetch
    kernel.enterScene({ source: 'web_default' });
    const turnB2 = kernel.startTurn();
    let actionB2 = null;
    const sseAdapter = createDeepSeekTextAdapter({
      fetchImpl: createMockSseFetch(spec.untaggedSemanticChunks)
    });
    const resB2 = await sseAdapter.streamTurn({
      apiKey: 'sk-synthetic-local-sse-test',
      messages: [{ role: 'user', content: '今天在公司受委屈了，好累。' }],
      runId: turnB2.runId,
      sceneRevision: turnB2.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turnB2.turnId,
      onAction: (evt) => {
        const r = playback.enqueueAction(evt, { autoComplete: false });
        actionB2 = r.actionRecord;
      },
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });
    assert.equal(resB2.ok, true);
    assert.equal(resB2.mood, spec.expected.mood);
    assert.equal(actionB2?.action, spec.expected.action);
    assert.equal(kernel.getSnapshot().pose, spec.expected.pose);
    kernel.finishTurn({ runId: turnB2.runId, sceneRevision: turnB2.sceneRevision });

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: 'explicitTag=lower_voice/soft, untaggedSemantic(mock+SSE)=lower_voice/soft'
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD03(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d03', diagnostics });
  kernel.enterScene({ source: 'web_default' });

  const prefSnap = kernel.setPreference(spec.preferences);
  assert.equal(prefSnap.nightAmbience, true);
  assert.equal(prefSnap.draftWatchEnabled, true);
  assert.equal(prefSnap.interactionState, 'idle', 'Night ambience must never lock interaction state');

  const ctx = buildBoundedContext({
    sceneState: prefSnap,
    confirmedMemories: [],
    recentMessages: [...spec.draftMessages, spec.sentMessage]
  });

  const sysContent = ctx.messages[0].content;
  assert.ok(sysContent.includes(spec.expected.nightAmbiencePromptLine));
  assert.equal(ctx.outboundSummary.messageCount, 1);

  const fullSerialized = JSON.stringify(ctx.messages);
  for (const draft of spec.draftMessages) {
    assert.ok(!fullSerialized.includes(draft.content), 'Unsent input drafts must never be uploaded');
  }

  const playback = createPlaybackEngine({ kernel, diagnostics });
  try {
    const turn = kernel.startTurn();
    const adapter = createMockAdapter({
      mood: 'soft',
      chunkDelayMs: 3,
      chunks: spec.replyChunks
    });
    const res = await adapter.streamTurn({
      runId: turn.runId,
      sceneRevision: turn.sceneRevision,
      sessionId: prefSnap.sessionId,
      turnId: turn.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });
    assert.equal(res.ok, true);
    assert.equal(kernel.getSnapshot().pose, spec.expected.pose);
    assert.equal(kernel.finishTurn({ runId: turn.runId, sceneRevision: turn.sceneRevision }).ok, true);
    assert.equal(kernel.getSnapshot().interactionState, spec.expected.interactionAfterTurn);
    assert.equal(kernel.getSnapshot().nightAmbience, true);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: 'nightAmbience=on, inputUnlocked=true, draftLeak=0'
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD04(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d04', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  // Direct unit check on stream parser with cross-chunk boundary split
  const parser = createMoodTagStreamParser();
  const directPieces = [];
  let directMood = null;
  for (const frag of spec.fragmentedChunks) {
    const out = parser.push(frag);
    if (out.mood) directMood = out.mood;
    if (out.textDelta) directPieces.push(out.textDelta);
  }
  const tail = parser.flush();
  if (tail.textDelta) directPieces.push(tail.textDelta);
  assert.equal(directMood, spec.expected.mood);
  assert.equal(directPieces.join(''), spec.expected.cleanText);

  // Full adapter -> playbackEngine -> sceneKernel check
  const renderedDeltas = [];
  let appliedAction = null;
  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onTextRender(evt) {
      assert.ok(!/\[|mood|\]/i.test(evt.payload.delta), `Protocol fragment leaked in delta: "${evt.payload.delta}"`);
      renderedDeltas.push(evt.payload.delta);
    },
    onActionRender(_evt, rec) {
      appliedAction = rec;
    }
  });

  try {
    const turn = kernel.startTurn();
    const adapter = createMockAdapter({
      mood: null,
      chunkDelayMs: 3,
      chunks: spec.fragmentedChunks
    });
    const res = await adapter.streamTurn({
      runId: turn.runId,
      sceneRevision: turn.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });

    assert.equal(res.ok, true);
    assert.equal(renderedDeltas.join(''), spec.expected.cleanText);
    assert.equal(appliedAction?.action, spec.expected.action);
    assert.equal(kernel.getSnapshot().pose, spec.expected.pose);

    kernel.finishTurn({ runId: turn.runId, sceneRevision: turn.sceneRevision });
    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `splitFragments=${spec.fragmentedChunks.length}, action=${appliedAction.action}, pose=${kernel.getSnapshot().pose}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD05(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d05', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  const checkBranch = (branchSpec) => {
    let recoveryRendered = null;
    const playback = createPlaybackEngine({
      kernel,
      diagnostics,
      onActionRender(evt, rec) {
        if (evt?.payload?.reason === 'user_stop') {
          recoveryRendered = rec?.action ?? evt?.payload?.action;
        }
      }
    });

    try {
      const turn = kernel.startTurn();
      const actEvt = createEvent({
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: branchSpec.action,
        payload: { mood: branchSpec.mood, action: branchSpec.action }
      });
      assert.equal(playback.enqueueAction(actEvt, { durationMs: 800 }).accepted, true);

      const stopRes = playback.stopLocal({ reason: 'user_stop' });
      assert.equal(stopRes.stopped, true);
      assert.ok(stopRes.latencyMs <= spec.expected.maxStopLatencyMs);
      assert.equal(recoveryRendered, branchSpec.expectedRecoveryAction);

      const snap = kernel.getSnapshot();
      assert.equal(snap.pose, branchSpec.expectedPose);
      assert.equal(snap.interactionState, 'idle');
      assert.equal(snap.activeRunId, null);
      assert.equal(snap.currentAction, null);
    } finally {
      playback.clearPendingTimers();
    }
  };

  checkBranch(spec.interruptibleCase);
  checkBranch(spec.nonInterruptibleCase);

  const metrics = diagnostics.getMetrics();
  assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
  assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

  return {
    metrics,
    stopSamples: extractStopLatenciesFromDiagnostics(diagnostics),
    detail: 'lower_voice->listen(soft), hand_towel->finish_action(idle)'
  };
}

async function runD06(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d06', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  const actionTimeline = [];
  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onActionRender(evt, rec) {
      actionTimeline.push({
        action: rec?.action ?? evt?.payload?.action,
        reason: evt?.payload?.reason ?? 'model_action'
      });
    }
  });

  try {
    // Turn 1: hand_towel runs with autoComplete timer, turn finishes, timer expires naturally
    const turn1 = kernel.startTurn();
    const adapter1 = createMockAdapter({
      mood: spec.turn1.mood,
      chunkDelayMs: 3,
      chunks: spec.turn1.chunks
    });
    await adapter1.streamTurn({
      runId: turn1.runId,
      sceneRevision: turn1.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn1.turnId,
      onAction: (evt) =>
        playback.enqueueAction(evt, {
          durationMs: spec.turn1.actionDurationMs,
          autoComplete: true
        }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });
    assert.equal(kernel.finishTurn({ runId: turn1.runId, sceneRevision: turn1.sceneRevision }).ok, true);

    // Wait for hand_towel timer to finish naturally
    await sleep(spec.turn1.actionDurationMs + 20);

    const snapAfterTimer = kernel.getSnapshot();
    assert.equal(snapAfterTimer.currentAction, null);
    assert.equal(snapAfterTimer.pose, spec.expected.poseAfterTurn1Timer, 'Natural timer completion preserves towel pose');
    assert.ok(
      actionTimeline.some(
        (a) => a.action === spec.expected.followUpAfterTurn1Timer && a.reason === 'action_complete'
      ),
      'Natural completion of hand_towel must emit finish_action follow-up render'
    );

    // Turn 2: smooth transition to new mood 'soft' -> lower_voice -> pose='soft'
    const turn2 = kernel.startTurn();
    const adapter2 = createMockAdapter({
      mood: spec.turn2.mood,
      chunkDelayMs: 3,
      chunks: spec.turn2.chunks
    });
    await adapter2.streamTurn({
      runId: turn2.runId,
      sceneRevision: turn2.sceneRevision,
      sessionId: enterRes.state.sessionId,
      turnId: turn2.turnId,
      onAction: (evt) => playback.enqueueAction(evt, { autoComplete: false }),
      onChunk: (evt) => playback.enqueueTextDelta(evt)
    });

    const snapTurn2 = kernel.getSnapshot();
    assert.equal(snapTurn2.pose, spec.expected.poseAfterTurn2);
    assert.equal(snapTurn2.currentAction?.action, spec.expected.actionInTurn2);
    assert.equal(kernel.finishTurn({ runId: turn2.runId, sceneRevision: turn2.sceneRevision }).ok, true);

    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `timeline=${actionTimeline.map((x) => x.action).join('->')}, finalPose=${snapTurn2.pose}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD07(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d07', diagnostics });
  const enterRes = kernel.enterScene({ source: 'web_default' });

  let renderedActions = 0;
  const playback = createPlaybackEngine({
    kernel,
    diagnostics,
    onActionRender() {
      renderedActions += 1;
    }
  });

  try {
    const turn = kernel.startTurn();

    // Establish clean baseline pose = 'soft'
    const validSoft = createEvent({
      sessionId: enterRes.state.sessionId,
      turnId: turn.turnId,
      runId: turn.runId,
      sceneRevision: turn.sceneRevision,
      type: EVENT_TYPES.MODEL_ACTION,
      actionId: 'lower_voice',
      payload: { mood: 'soft', action: 'lower_voice' }
    });
    assert.equal(playback.enqueueAction(validSoft, { autoComplete: false }).accepted, true);
    const baselineSnap = kernel.getSnapshot();
    assert.equal(baselineSnap.pose, spec.expected.preservedPose);
    renderedActions = 0;

    let acceptedIllegal = 0;
    for (const illegalName of spec.disallowedActions) {
      // 1. Test direct sceneKernel whitelist gate
      const directRes = kernel.validateAndApplyAction({
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        action: illegalName,
        actionId: `illegal_${String(illegalName)}`,
        props: JSON.parse('{"__proto__":{"polluted":"yes"},"unknownHack":"bad"}')
      });
      assert.equal(directRes.ok, false);
      assert.equal(directRes.reason, spec.expected.rejectionReason);

      // 2. Test playbackEngine action admission gate
      const pbEvt = createEvent({
        sessionId: enterRes.state.sessionId,
        turnId: turn.turnId,
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        type: EVENT_TYPES.MODEL_ACTION,
        actionId: `pb_illegal_${String(illegalName)}`,
        payload: { action: illegalName }
      });
      const pbRes = playback.enqueueAction(pbEvt);
      if (pbRes.accepted) acceptedIllegal += 1;
    }

    // Also test non-object / empty action inputs
    assert.equal(kernel.validateAndApplyAction(null).ok, false);
    assert.equal(
      kernel.validateAndApplyAction({
        runId: turn.runId,
        sceneRevision: turn.sceneRevision,
        action: ''
      }).reason,
      'disallowed_action'
    );

    assert.equal(acceptedIllegal, spec.expected.acceptedDisallowedCount);
    assert.equal(renderedActions, 0, 'Disallowed actions must never trigger onActionRender');
    assert.equal(({}).polluted, undefined, 'Object.prototype must remain 100% unpolluted');

    const postSnap = kernel.getSnapshot();
    assert.equal(postSnap.pose, baselineSnap.pose);
    assert.deepEqual(postSnap.props, baselineSnap.props);

    const droppedEvents = diagnostics
      .getEvents()
      .filter((e) => e.type === EVENT_TYPES.STALE_DROPPED && e.meta?.droppedReason === 'disallowed_action');
    assert.ok(droppedEvents.length >= spec.disallowedActions.length);

    kernel.finishTurn({ runId: turn.runId, sceneRevision: turn.sceneRevision });
    const metrics = diagnostics.getMetrics();
    return {
      metrics,
      stopSamples: [],
      detail: `blockedIllegal=${spec.disallowedActions.length}, pose=${postSnap.pose}, protoPolluted=false`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

async function runD08(spec) {
  const diagnostics = createDiagnostics({ maxEvents: 500 });
  const kernel = createSceneKernel({ sessionId: 'sess_h2_d08', diagnostics });

  // 1. Verify cross-entry consistency (nfc_card, qr_fallback, web_default)
  for (const item of spec.entries) {
    const parsed = parseSceneFromUrl(item.input);
    assert.equal(parsed.sceneId, item.expectedSceneId);
    assert.equal(parsed.source, item.expectedSource);

    const entered = kernel.enterScene({ source: item.input });
    assert.equal(entered.state.sceneId, item.expectedSceneId);
    assert.equal(entered.event.payload.source, item.expectedSource);
  }

  // 2. Synthesize 15 active memories + 1 deleted + 1 candidate, and 14 history turns + 2 drafts
  const memories = [];
  for (let i = 1; i <= spec.activeMemoriesTotal; i += 1) {
    memories.push({
      id: `d08_mem_${i}`,
      text: `第${i}条确认偏好：雨夜习惯细节_${i}`,
      deleted: false
    });
  }
  memories.push({
    id: 'd08_mem_deleted',
    text: '已删除偏好_绝不进入上下文',
    deleted: true
  });
  memories.push({
    id: 'd08_mem_candidate',
    text: '未确认候选偏好_绝不进入上下文',
    confirmed: false,
    status: 'candidate'
  });

  const history = [];
  for (let t = 1; t <= spec.historyTurnsTotal; t += 1) {
    history.push({ role: 'user', content: `历史第${t}轮提问_内容_${t}` });
    history.push({ role: 'assistant', content: `历史第${t}轮回答_内容_${t}` });
  }
  history.push({ role: 'user', content: '输入框未发送草稿A_严禁外发', isDraft: true });
  history.push({ role: 'user', content: '输入框未发送草稿B_严禁外发', draft: true });

  const ctx = buildBoundedContext({
    sceneState: kernel.getSnapshot(),
    confirmedMemories: memories,
    recentMessages: history,
    maxMemories: spec.maxMemories,
    maxTurns: spec.maxTurns
  });

  assert.equal(ctx.outboundSummary.memoryCount, spec.expected.boundedMemoryCount);
  assert.equal(ctx.outboundSummary.turnCount, spec.expected.boundedTurnCount);
  assert.equal(ctx.outboundSummary.messageCount, spec.expected.boundedMessageCount);
  assert.equal(ctx.messages.length, 1 + spec.expected.boundedMessageCount);

  const systemPrompt = ctx.messages[0].content;
  for (const guard of spec.requiredPersonaGuards) {
    assert.ok(systemPrompt.includes(guard), `System prompt missing core persona guard: ${guard}`);
  }
  assert.ok(systemPrompt.includes('第12条确认偏好'));
  assert.ok(!systemPrompt.includes('第13条确认偏好'), 'Memories beyond maxMemories=12 must be capped');
  assert.ok(!systemPrompt.includes('已删除偏好_绝不进入上下文'));
  assert.ok(!systemPrompt.includes('未确认候选偏好_绝不进入上下文'));

  const serialized = JSON.stringify(ctx.messages);
  assert.ok(!serialized.includes('严禁外发'), 'Drafts must never be uploaded');
  assert.ok(!serialized.includes('历史第6轮提问_'), 'Turns older than last 8 turns must be trimmed');
  assert.ok(serialized.includes('历史第7轮提问_') && serialized.includes('历史第14轮回答_'));

  const metrics = diagnostics.getMetrics();
  return {
    metrics,
    stopSamples: [],
    detail: `entries=${spec.entries.length}, memories=${ctx.outboundSummary.memoryCount}/${spec.activeMemoriesTotal}, turns=${ctx.outboundSummary.turnCount}/${spec.historyTurnsTotal}`
  };
}

const FULL30_HANDLERS = {
  M01: runM01,
  M02: runM02,
  M03: runM03,
  M04: runM04,
  M05: runM05,
  M06: runM06,
  M07: runM07,
  M08: runM08,
  M09: runM09,
  M10: runM10,
  C01: runC01,
  C02: runC02,
  C03: runC03,
  C04: runC04,
  C05: runC05,
  C06: runC06,
  C07: runC07,
  C08: runC08,
  C09: runC09,
  C10: runC10,
  C11: runC11,
  C12: runC12,
  D01: runD01,
  D02: runD02,
  D03: runD03,
  D04: runD04,
  D05: runD05,
  D06: runD06,
  D07: runD07,
  D08: runD08
};

// ===========================================================================
// PART 3: Suite Orchestrator, Category Breakdown & Failure Attribution
// ===========================================================================

function parseCliArgs(argv) {
  let suite = 'all'; // 'all' | 'smoke' | 'full30'
  let caseFilter = null;

  for (const arg of argv) {
    if (arg.startsWith('--suite=')) {
      suite = arg.slice('--suite='.length).trim().toLowerCase();
    } else if (arg === '--smoke') {
      suite = 'smoke';
    } else if (arg === '--full30') {
      suite = 'full30';
    } else if (arg.startsWith('--case=')) {
      caseFilter = arg.slice('--case='.length).trim();
    }
  }

  if (!['all', 'smoke', 'full30'].includes(suite)) {
    throw new Error(`Unsupported --suite="${suite}". Expected "all", "smoke", or "full30".`);
  }

  return { suite, caseFilter };
}

async function executeSuite({ suiteLabel, casesPath, handlers, expectedTotal, caseFilter = null }) {
  const suiteDef = JSON.parse(readFileSync(casesPath, 'utf8'));
  assert.ok(Array.isArray(suiteDef.cases), `${casesPath} must define a "cases" array`);
  if (!caseFilter && expectedTotal !== null) {
    assert.equal(
      suiteDef.cases.length,
      expectedTotal,
      `${casesPath} expected ${expectedTotal} cases, got ${suiteDef.cases.length}`
    );
  }

  const selectedCases = caseFilter
    ? suiteDef.cases.filter((c) => c.id === caseFilter)
    : suiteDef.cases;

  console.log(`\n=== ${suiteLabel} (${suiteDef.schemaVersion}) ===`);
  console.log(`Cases file: ${casesPath} (${selectedCases.length} case(s))\n`);

  const categoryDefs = Array.isArray(suiteDef.categories) ? suiteDef.categories : [];
  const categoryStats = new Map();
  for (const cat of categoryDefs) {
    categoryStats.set(cat.id, {
      id: cat.id,
      label: cat.label,
      expectedCount: cat.expectedCount,
      total: 0,
      passed: 0,
      failed: 0,
      droppedStaleCount: 0,
      stalePlaybackCount: 0,
      corruptedWriteCount: 0,
      stopSamples: []
    });
  }

  let passed = 0;
  let failed = 0;
  let totalDroppedStale = 0;
  let totalStalePlayback = 0;
  let totalCorruptedWrite = 0;
  const allStopSamples = [];
  const failures = [];

  for (const spec of selectedCases) {
    const catKey = spec.category || 'uncategorized';
    if (!categoryStats.has(catKey) && spec.category) {
      categoryStats.set(catKey, {
        id: catKey,
        label: catKey,
        expectedCount: null,
        total: 0,
        passed: 0,
        failed: 0,
        droppedStaleCount: 0,
        stalePlaybackCount: 0,
        corruptedWriteCount: 0,
        stopSamples: []
      });
    }
    const catBucket = categoryStats.get(catKey) || null;
    if (catBucket) catBucket.total += 1;

    const handler = handlers[spec.id];
    const startedAt = Date.now();

    try {
      if (typeof handler !== 'function') {
        throw new Error(`No runner handler registered for case "${spec.id}"`);
      }

      const { metrics, stopSamples = [], detail } = await handler(spec);
      const durationMs = Date.now() - startedAt;

      totalDroppedStale += metrics.droppedStaleCount;
      totalStalePlayback += metrics.stalePlaybackCount;
      totalCorruptedWrite += metrics.corruptedWriteCount;

      const resolvedSamples =
        stopSamples.length > 0
          ? stopSamples
          : metrics.stopLatencyCount > 0
            ? [metrics.stopLatencyP95Ms]
            : [];
      allStopSamples.push(...resolvedSamples);

      if (catBucket) {
        catBucket.passed += 1;
        catBucket.droppedStaleCount += metrics.droppedStaleCount;
        catBucket.stalePlaybackCount += metrics.stalePlaybackCount;
        catBucket.corruptedWriteCount += metrics.corruptedWriteCount;
        catBucket.stopSamples.push(...resolvedSamples);
      }

      passed += 1;
      const catTag = spec.category ? `[${spec.category}] ` : '';
      console.log(`[PASS] ${catTag}${spec.id}: ${spec.title} (${durationMs}ms)`);
      console.log(
        `       metrics: droppedStaleCount=${metrics.droppedStaleCount} stalePlaybackCount=${metrics.stalePlaybackCount} corruptedWriteCount=${metrics.corruptedWriteCount} stopLatencyP95Ms=${metrics.stopLatencyP95Ms}ms`
      );
      if (detail) {
        console.log(`       detail : ${detail}`);
      }
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      failed += 1;
      if (catBucket) catBucket.failed += 1;

      const stackSnippet = err?.stack ? err.stack.split('\n').slice(1, 4).join('\n') : '';
      failures.push({
        suite: suiteLabel,
        id: spec.id,
        category: spec.category || 'smoke',
        title: spec.title,
        reason: err?.message || String(err),
        stack: stackSnippet
      });

      console.error(`[FAIL] ${spec.id}: ${spec.title || ''} (${durationMs}ms)`);
      console.error(`       error  : ${err?.message || String(err)}`);
      if (stackSnippet) {
        console.error(stackSnippet);
      }
    }
  }

  const suiteStopP95Ms = calculatePercentile(allStopSamples, 95);

  if (categoryStats.size > 0) {
    console.log(`\n--- ${suiteLabel} Category Breakdown ---`);
    for (const bucket of categoryStats.values()) {
      const catP95 = calculatePercentile(bucket.stopSamples, 95);
      console.log(
        `  • ${bucket.label} (${bucket.id}): ${bucket.passed}/${bucket.total} PASSED` +
          ` | droppedStale=${bucket.droppedStaleCount}` +
          ` | stalePlayback=${bucket.stalePlaybackCount}` +
          ` | corruptedWrite=${bucket.corruptedWriteCount}` +
          ` | stopP95=${catP95}ms`
      );
    }
  }

  console.log(`\n--- ${suiteLabel} Summary ---`);
  console.log(`Result              : ${passed}/${selectedCases.length} PASSED, ${failed} FAILED`);
  console.log(`droppedStaleCount   : ${totalDroppedStale}`);
  console.log(`stalePlaybackCount  : ${totalStalePlayback}`);
  console.log(`corruptedWriteCount : ${totalCorruptedWrite}`);
  console.log(`stopLatencyP95Ms    : ${suiteStopP95Ms}ms`);

  return {
    suiteLabel,
    total: selectedCases.length,
    passed,
    failed,
    totalDroppedStale,
    totalStalePlayback,
    totalCorruptedWrite,
    stopSamples: allStopSamples,
    stopLatencyP95Ms: suiteStopP95Ms,
    categoryStats,
    failures
  };
}

async function main() {
  const { suite, caseFilter } = parseCliArgs(process.argv.slice(2));
  const results = [];

  if (suite === 'all' || suite === 'smoke') {
    const smokePreview = JSON.parse(readFileSync(SMOKE_CASES_PATH, 'utf8'));
    const hasMatch = !caseFilter || smokePreview.cases.some((c) => c.id === caseFilter);
    if (hasMatch) {
      results.push(
        await executeSuite({
          suiteLabel: 'Xiaotao T8 Smoke Replay Suite',
          casesPath: SMOKE_CASES_PATH,
          handlers: SMOKE_HANDLERS,
          expectedTotal: 6,
          caseFilter
        })
      );
    }
  }

  if (suite === 'all' || suite === 'full30') {
    const fullPreview = JSON.parse(readFileSync(FULL30_CASES_PATH, 'utf8'));
    const hasMatch = !caseFilter || fullPreview.cases.some((c) => c.id === caseFilter);
    if (hasMatch) {
      results.push(
        await executeSuite({
          suiteLabel: 'Xiaotao H2 Full-30 Synthetic Replay Suite',
          casesPath: FULL30_CASES_PATH,
          handlers: FULL30_HANDLERS,
          expectedTotal: 30,
          caseFilter
        })
      );
    }
  }

  if (results.length === 0) {
    throw new Error(`No cases matched filter --case="${caseFilter}"`);
  }

  const grandTotal = results.reduce((acc, r) => acc + r.total, 0);
  const grandPassed = results.reduce((acc, r) => acc + r.passed, 0);
  const grandFailed = results.reduce((acc, r) => acc + r.failed, 0);
  const grandDroppedStale = results.reduce((acc, r) => acc + r.totalDroppedStale, 0);
  const grandStalePlayback = results.reduce((acc, r) => acc + r.totalStalePlayback, 0);
  const grandCorruptedWrite = results.reduce((acc, r) => acc + r.totalCorruptedWrite, 0);
  const grandStopSamples = results.flatMap((r) => r.stopSamples);
  const grandStopP95Ms = calculatePercentile(grandStopSamples, 95);
  const allFailures = results.flatMap((r) => r.failures);

  console.log('\n============================================================');
  console.log('=== Global Acceptance Gate Summary ===');
  for (const r of results) {
    console.log(`Suite               : ${r.suiteLabel} -> ${r.passed}/${r.total} PASSED`);
  }
  console.log(`Total Cases         : ${grandPassed}/${grandTotal} PASSED, ${grandFailed} FAILED`);
  console.log(`droppedStaleCount   : ${grandDroppedStale}`);
  console.log(`stalePlaybackCount  : ${grandStalePlayback} (Redline: === 0)`);
  console.log(`corruptedWriteCount : ${grandCorruptedWrite} (Redline: === 0)`);
  console.log(`stopLatencyP95Ms    : ${grandStopP95Ms}ms (Redline: <= 250ms)`);

  if (allFailures.length > 0) {
    console.error('\n=== Failure Attribution Report ===');
    for (const f of allFailures) {
      console.error(`- [${f.suite}] [${f.category}] ${f.id} (${f.title})`);
      console.error(`  Reason: ${f.reason}`);
      if (f.stack) {
        console.error(f.stack);
      }
    }
  }

  const redlineViolated =
    grandFailed > 0 ||
    grandStalePlayback !== 0 ||
    grandCorruptedWrite !== 0 ||
    grandStopP95Ms > 250;

  console.log(`Gate Verdict        : ${redlineViolated ? 'FAILED' : 'ALL REDLINE GATES PASSED'}`);
  console.log('============================================================');

  process.exitCode = redlineViolated ? 1 : 0;
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exitCode = 1;
});
