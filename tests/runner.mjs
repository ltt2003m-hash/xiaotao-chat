#!/usr/bin/env node
// T8 Architectural Smoke Replay Runner for Xiaotao (Node 22 native ESM).
// Usage: node tests/runner.mjs

import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { PERSONA_VERSION, SYSTEM_PROMPT, STAGE_ACTION_HINT } from '../src/config/persona.js';
import {
  SCENE_ID,
  parseSceneFromUrl,
  getAllowedActionList
} from '../src/config/scenes.js';
import { EVENT_TYPES, createEvent } from '../src/core/events.js';
import { createSceneKernel } from '../src/core/sceneKernel.js';
import {
  createMemoryStore,
  ARCHIVE_SCHEMA_VERSION
} from '../src/core/memoryStore.js';
import {
  buildBoundedContext,
  setApiKey,
  getApiKey,
  clearApiKey
} from '../src/adapters/modelAdapter.js';
import { createMockAdapter } from '../src/adapters/mockAdapter.js';
import { createPlaybackEngine } from '../src/runtime/playbackEngine.js';
import { createDiagnostics, calculatePercentile } from '../src/runtime/diagnostics.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);
const CASES_PATH = join(__dirname, 'smoke.cases.json');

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

// ---------------------------------------------------------------------------
// Case 1: ?scene=rainy-home entry + >10 turns bounded context + stream & mood
// ---------------------------------------------------------------------------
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
      detail: `scene=${enterRes.state.sceneId}, turns=${ctx.outboundSummary.turnCount}/${spec.historyTurns}, action=${appliedActionRecord.action}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

// ---------------------------------------------------------------------------
// Case 2: Memory confirm -> persist & reload -> edit -> delete & index drop
// ---------------------------------------------------------------------------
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
      detail: `backend=${store.backend}, lifecycle=confirm->reload->edit->delete_invalidated`
    };
  } finally {
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// Case 3: Stale stream chunks & stale actionId completion callback rejection
// ---------------------------------------------------------------------------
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
        // Stale runId + stale sceneRevision chunk
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 4,
          delta: spec.injectedStaleText
        },
        // Stale runId with current sceneRevision chunk
        {
          type: EVENT_TYPES.MODEL_CHUNK,
          runId: turn1.runId,
          sceneRevision: turn2.sceneRevision,
          delayMs: 6,
          delta: spec.injectedStaleText
        },
        // Stale runId delayed action
        {
          type: EVENT_TYPES.MODEL_ACTION,
          runId: turn1.runId,
          sceneRevision: turn1.sceneRevision,
          delayMs: 5,
          mood: 'towel',
          actionId: 'act_stale_delayed_towel'
        },
        // Current runId with stale sceneRevision chunk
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

          // Schedule delayed stale actionId completion callbacks while turn2 action is active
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

    // Direct sceneKernel rejection assertions (stale run, stale revision, disallowed action, stale finish/complete)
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

    // Verify rendered output & kernel pose remain completely clean
    const renderedText = turn2RenderedDeltas.join('');
    assert.equal(renderedText, spec.currentTurn.chunks.join(''));
    assert.ok(!renderedText.includes(spec.injectedStaleText), 'Stale stream text must never be rendered');
    assert.equal(staleRenderViolations, 0, 'Zero stale renders permitted');
    assert.equal(kernel.getSnapshot().pose, spec.currentTurn.expectedPose);

    // Cleanly finish turn2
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
      detail: `droppedChunks=${pbStats.droppedStaleChunks}, droppedActions=${pbStats.droppedStaleActions}, totalDroppedStale=${metrics.droppedStaleCount}`
    };
  } finally {
    playback.clearPendingTimers();
  }
}

// ---------------------------------------------------------------------------
// Case 4: Mid-stream local stop latency, queue flush, recovery pose, 0 leaks
// ---------------------------------------------------------------------------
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
            // Render first chunk and queue a delayed chunk so pendingQueue + pendingTimers are non-empty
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
            // Any late in-flight chunk arriving after stopLocal must be dropped
            lateStaleObserved = true;
            const lateRes = playback.enqueueTextDelta(evt);
            assert.equal(lateRes.accepted, false, 'Late chunk after stopLocal must be rejected');
          }
        }
      });

      // Wait long enough for the delayed late stale packet AND the (now cancelled) queued chunk window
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
    detail: stopResults.map((r) => `${r.recoveryAction}:${r.latencyMs}ms`).join(', ')
  };
}

// ---------------------------------------------------------------------------
// Case 5: Archive export contains zero apiKey/sk- & full restore after clear
// ---------------------------------------------------------------------------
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

    // Export archive and strictly assert zero secret / apiKey / sk- leakage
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

    // Clear all persisted data and verify empty state
    await store.clearAllData();
    assert.equal((await store.listConfirmedMemories()).length, 0);
    assert.equal((await store.listJournalEntries()).length, 0);
    assert.equal(await store.getSession('default'), null);

    // Restore from exported JSON string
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

    // Verify derived_index was rebuilt on import
    const recallAfterImport = await store.queryRelevantMemories(spec.restoreQuery);
    assert.ok(recallAfterImport.length >= 1, 'Restored memories must be searchable via derived_index');
    assert.ok(recallAfterImport[0].text.includes('芒果'));

    const metrics = diagnostics.getMetrics();
    assert.equal(metrics.stalePlaybackCount, spec.expected.stalePlaybackCount);
    assert.equal(metrics.corruptedWriteCount, spec.expected.corruptedWriteCount);

    return {
      metrics,
      detail: `archiveBytes=${archiveJson.length}, restored={mem:${restoredMemories.length}, jrn:${restoredJournals.length}, hist:${restoredSession.messages.length}}`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

// ---------------------------------------------------------------------------
// Case 6: Legacy localStorage (xiaotao_chat_history_v2) idempotent migration
// ---------------------------------------------------------------------------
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

    // First migration: imports legacy messages only, never imports legacy API keys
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

    // Second migration: strictly idempotent, zero duplicate messages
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
      detail: `first=${first.count}, second=${second.count}, totalMsgs=${sessionAfterSecond.messages.length}`
    };
  } finally {
    clearApiKey();
    await store.close();
  }
}

const CASE_HANDLERS = {
  case_1_rainy_entry_and_bounded_turn: runCase1,
  case_2_memory_confirm_edit_delete: runCase2,
  case_3_stale_stream_and_action_rejection: runCase3,
  case_4_local_stop_latency: runCase4,
  case_5_archive_export_no_key_and_restore: runCase5,
  case_6_legacy_localstorage_migration_idempotent: runCase6
};

async function main() {
  const suite = JSON.parse(readFileSync(CASES_PATH, 'utf8'));
  assert.ok(Array.isArray(suite.cases) && suite.cases.length === 6, 'smoke.cases.json must define 6 cases');

  console.log(`=== Xiaotao T8 Smoke Replay Suite (${suite.schemaVersion}) ===`);
  console.log(`Cases file: ${CASES_PATH}\n`);

  let passed = 0;
  let failed = 0;
  let totalDroppedStale = 0;
  let totalStalePlayback = 0;
  let totalCorruptedWrite = 0;
  const collectedStopP95Samples = [];

  for (const spec of suite.cases) {
    const handler = CASE_HANDLERS[spec.id];
    const startedAt = Date.now();
    try {
      if (typeof handler !== 'function') {
        throw new Error(`No runner handler registered for case "${spec.id}"`);
      }
      const { metrics, detail } = await handler(spec);
      const durationMs = Date.now() - startedAt;

      totalDroppedStale += metrics.droppedStaleCount;
      totalStalePlayback += metrics.stalePlaybackCount;
      totalCorruptedWrite += metrics.corruptedWriteCount;
      if (metrics.stopLatencyCount > 0) {
        collectedStopP95Samples.push(metrics.stopLatencyP95Ms);
      }

      passed += 1;
      console.log(`[PASS] ${spec.id} (${durationMs}ms)`);
      console.log(
        `       metrics: droppedStaleCount=${metrics.droppedStaleCount} stalePlaybackCount=${metrics.stalePlaybackCount} corruptedWriteCount=${metrics.corruptedWriteCount} stopLatencyP95Ms=${metrics.stopLatencyP95Ms}ms`
      );
      if (detail) {
        console.log(`       detail : ${detail}`);
      }
    } catch (err) {
      const durationMs = Date.now() - startedAt;
      failed += 1;
      console.error(`[FAIL] ${spec.id} (${durationMs}ms)`);
      console.error(`       error  : ${err?.message || String(err)}`);
      if (err?.stack) {
        console.error(err.stack.split('\n').slice(1, 4).join('\n'));
      }
    }
  }

  const aggregateStopP95Ms = calculatePercentile(collectedStopP95Samples, 95);
  console.log('\n=== Summary ===');
  console.log(`Result              : ${passed}/${suite.cases.length} PASSED, ${failed} FAILED`);
  console.log(`droppedStaleCount   : ${totalDroppedStale}`);
  console.log(`stalePlaybackCount  : ${totalStalePlayback}`);
  console.log(`corruptedWriteCount : ${totalCorruptedWrite}`);
  console.log(`stopLatencyP95Ms    : ${aggregateStopP95Ms}ms`);

  process.exitCode = failed > 0 ? 1 : 0;
}

main().catch((err) => {
  console.error('Fatal runner error:', err);
  process.exitCode = 1;
});
