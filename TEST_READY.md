# TEST_READY.md — `xiaotao-chat` E2E Test Suite Readiness Report

> **Track**: E2E Testing Track (Parallel Opaque-Box 4-Tier Suite)
> **Total Opaque-Box Tests**: **45** (`Tier 1: 19`, `Tier 2: 15`, `Tier 3: 6`, `Tier 4: 5`)
> **Runner**: `python3 tests/e2e/run_e2e.py --tier 1|2|3|4|all [--skip-build] [--screenshots-dir DIR] [--json-out PATH]`
> **Implementation Readiness Gate**: **VERIFIED 5/5 GATE PASS — READY FOR M6 FINAL MILESTONE**

---

## 1. Test Inventory by Tier

### Tier 1 — Feature Coverage (`tests/e2e/tier1_features.py`, 19 tests)
| Test ID | Scope & Requirement Verified | Target Milestone |
|---|---|---|
| `T1_01` | Desktop `1440×900` & Mobile `390×844` boot, Quiet Alabaster Day/Night toggle & reload persistence, 0 errors, 0px overflow | Baseline |
| `T1_02` | Settings Modal: provider presets, Custom OpenAI-Compat Base URL & independent Vision model routing UI | M1 |
| `T1_03` | Settings Modal: genuine `https://` origin `ws://` mixed-content auto-diagnostics & `wss://` pairing guide | M1 |
| `T1_04` | First-run zero-key Offline Experience Mode (`启动离线体验`), multi-emotion, Browser TTS toggle, 1-Tap memory & Dreaming | M2 |
| `T1_05` | Character Studio: create/edit/switch character & SillyTavern Card v2 export/import (zero secret leak) | Baseline |
| `T1_06` | Character Studio: visual eye/mouth landmark calibration drag/nudge editor, live readout, reset & persistence | M2 |
| `T1_07` | Avatar Stage modes: LivePhoto canvas, styled `2.5D` (`>=120px`, `24px` radius), rain toggle & fullscreen `role="dialog"` + Escape | M2 |
| `T1_08` | Memory & Dreaming Drawer (Core): `USER.md`/`MEMORY.md` edit, Tombstone permanent forget, Dreaming + 0% resurrection + Undo, historical search | Baseline |
| `T1_09` | Memory & Dreaming Drawer (Frontier): Ebbinghaus vitality/Pin inspector (M3) & Living Chronicle `共同生活手账` tab (M5) | M3 / M5 |
| `T1_10` | Encrypted `.xiaotao.json` AES-256-GCM archive export & round-trip restore with zero `apiKey`/`visionApiKey` leakage | M3 |
| `T1_11` | Sprint 2 Plugins (Core): Watch-Together drawer, Focus Pomodoro start/review, Late-Night Sleep + Night theme | Baseline |
| `T1_12` | Watch-Together proactive commentary toggle & vision-model requirement gate | M1 |
| `T1_13` | Sprint 3 Plugin A: 2-Minute Micro-Games (`猜词`/`海龟汤`/`轻文字冒险`) 100% offline playable | M4 |
| `T1_14` | Sprint 3 Plugin B: Memorial Polaroid (`纪念拍立得`) shutter capture, gallery wall & crisp PNG export | M4 |
| `T1_15` | Sprint 3 Plugin C: Dual-Character Living Room (`双角色小客厅`) 1-click Guest & dual banter turns | M4 |
| `T1_16` | Deep-link URL routing (`?action=checkin`, `?action=focus`, `?action=sleep`) | Baseline |
| `T1_17` | Commitment-aware Reopen Situation greeting card & quick-reply chips (Diff #5) | M5 |
| `T1_18` | Ephemeral FastAPI gateway opaque-box HTTP/SSE contract (`/health`, `/api/capabilities`, `/v1/chat/completions`, safety) | Baseline |
| `T1_19` | Browser-direct mocked SSE `[mood,expr]` strip, HTTP 401 error surfacing & mic voice input zero-crash (`H-1`/`H-3`) | M1 |

### Tier 2 — Boundaries, Corner Cases & Design Craft Gates (`tests/e2e/tier2_boundaries_design.py`, 15 tests)
| Test ID | Scope & Requirement Verified | Target Milestone |
|---|---|---|
| `T2_01` | Zero `transition: all` across all loaded CSS stylesheets & computed interactive styles | Baseline / Craft |
| `T2_02` | WCAG 2.1 AA contrast (`>= 4.5:1`) on Day & Night primary and danger CTA buttons | M2 |
| `T2_03` | Strict 4-tier semantic border-radius compliance (`0/6/10/16/24px` + `999px`/circle pill/dot only) | M2 |
| `T2_04` | Mobile `390×844` zero bounding-box collision between stage controls and active plugin overlays | M2 |
| `T2_05` | `prefers-reduced-motion: reduce` safety & Vision attach popover Escape/outside-click accessibility | M2 |
| `T2_06` | Crisis Safety Guardrail (Core): 0 false positives on benign idioms (`累死了`/`笑死我了`) + pre-LLM `12356` interception (0 LLM calls) | Baseline |
| `T2_07` | Crisis Safety Guardrail precedence during Offline Demo & Micro-Games | M2 / M4 |
| `T2_08` | Multimodal graceful degradation when only a text-only model is configured | M1 |
| `T2_09` | Last-character delete guard & Character Studio empty-name validation | Baseline |
| `T2_10` | Invalid JSON, tampered ciphertext & wrong-passphrase `.xiaotao.json` atomic rejection | M3 |
| `T2_11` | Production build gate: `dist/sw.js` build-version non-placeholder check, `deploy.yml` CI guard & `< 500 KiB` bundle chunk-splitting | M3 |
| `T2_12` | Malformed deep links & empty/whitespace message resilience | Baseline |
| `T2_13` | Rapid character switching concurrency guard (`A -> B -> A`, zero state bleed) | M1 |
| `T2_14` | Synchronous local Stop / barge-in responsiveness on slow SSE stream (`<= 250ms` DOM idle, 0 trailing chunks) | Baseline |
| `T2_15` | Clean `index.html` title & anti-AI-slop / stage caption sanity | M2 |

### Tier 3 — Cross-Feature Pairwise Combinations (`tests/e2e/tier3_combinations.py`, 6 tests)
| Test ID | Combination Verified | Target Milestone |
|---|---|---|
| `T3_01` | Offline Demo + 1-Tap Memory Confirm + Dreaming Consolidation + Atomic Undo | M2 |
| `T3_02` | Watch-Together active (mandatory toolbar/dock activation) + Mobile `390×844` + Night theme + Focus Pomodoro active (0 control/pairwise-overlay collision, 0px overflow, non-vacuous WCAG AA) | M2 |
| `T3_03` | Character Studio custom photo + FaceRig calibration save + Memorial Polaroid non-blank shutter + PNG export | M4 |
| `T3_04` | Dual-Character Living Room + Secret in Character A's `MEMORY.md` -> deterministic poll & `page.route` proves 0% leak in Character B's API payload | M4 |
| `T3_05` | Micro-Game completion + Dreaming consolidation + Living Chronicle entry items visibility (non-empty-state check) | M5 |
| `T3_06` | Custom OpenAI-Compat Text Base URL + independent Vision Base URL/Model -> `page.route` dual-channel split proof | M1 |

### Tier 4 — Real-World End-to-End Scenarios (`tests/e2e/tier4_scenarios.py`, 5 tests)
| Test ID | Scenario | Target Milestone |
|---|---|---|
| `T4_01` | Scenario A: Desktop `1440×900` zero-key visitor -> Offline Demo -> confirm memory -> offline 猜词 -> Polaroid PNG -> Night (non-vacuous WCAG AA) -> Dreaming -> Living Chronicle (`初遇纪念拍立得`) | M5 |
| `T4_02` | Scenario B: Mobile `390×844` commuter evening -> `?action=focus&minutes=25` -> finish Pomodoro -> Late-Night Sleep -> non-vacuous Night contrast & 0 collision | M2 |
| `T4_03` | Scenario C: Multi-character studio -> import SillyTavern v2 -> FaceRig calibration -> non-vacuous Dual Living Room isolation -> encrypted `.xiaotao.json` zero key leak | M4 |
| `T4_04` | Scenario D: Power user multimodal -> dual routing -> 12+ turn chat incremental episodic compression verification -> Recall Provenance Pill quote expansion (`早期约定_桂花拿铁`) | M3 |
| `T4_05` | Scenario E: Local backend pairing -> HTTPS `ws://` diagnostic + live Python FastAPI gateway `/health`, `/api/capabilities`, `/v1/chat/completions` & strict WS `连通测试` (`已连通` / `连通成功`, zero failure wording) | M1 |

---

## 2. Parallel-Track Verification Snapshot (Against Isolated `dist/` Snapshot After M2 Implementation)

Independently verified by `reviewer_3_1` (full 45-test suite) and the complete 5-agent Iteration-3 Verification Wave (`e2e_orchestrator_r3`) after closing `T4_03`/`T3_03` `close_drawer(page)` after `保存并启用`, removing positive-path hardcoded `timeout_ms=4000`/`5000` caps across `tests/e2e/tier*.py` so waits inherit `session.timeout_ms` (and upgrading higher floors to `max(N, session.timeout_ms)`), stabilizing `T2_12` hydrated assistant-bubble + bubble-count assertions, and stabilizing `T1_08` negative historical-search empty-state wait:

| Tier | Total | PASS | FAIL (Strictly Unlanded M3–M5 Features / Tracked `H-11`) | ERROR (Harness Bug) |
|---|---:|---:|---:|---:|
| Tier 1 | 19 | 13 | 6 (`T1_09`, `T1_10`, `T1_13`, `T1_14`, `T1_15`, `T1_17`) | **0** |
| Tier 2 | 15 | 12 | 3 (`T2_07`, `T2_10`, `T2_11`) | **0** |
| Tier 3 | 6 | 3 | 3 (`T3_03`, `T3_04`, `T3_05`) | **0** |
| Tier 4 | 5 | 2 | 3 (`T4_01`, `T4_03`, `T4_04`) | **0** |
| **ALL** | **45** | **30** | **15** | **0** |

*(Independent Primary Reviewer full-suite run on isolated M2 `dist/` snapshot at `--timeout-ms 8000`: **`30 PASS / 15 FAIL / 0 ERROR`** in `415.7s`, valid JSON report schema, `14/14` valid failure PNG screenshots + `T2_11` filesystem-only. All Baseline, M1, and M2 tests — including all 11 M2 feature & craft gates `T1_04`, `T1_06`, `T1_07`, `T2_02`, `T2_03`, `T2_04`, `T2_05`, `T2_15`, `T3_01`, `T3_02`, `T4_02` — pass cleanly.)*

### Verification Wave Sign-Off Summary — **5/5 STRICT AND GATE PASS (`2026-12-04T12:14Z`)**

| Verifier | Role | Verdict | Key Independent Evidence |
|---|---|---|---|
| `auditor_3_1` | Forensic Integrity Auditor *(Evaluated FIRST — Intermediate Track Audit: `tests/e2e/**`, `TEST_INFRA.md`, `TEST_READY.md`)* | **CLEAN** | 9/9 SHA-256 bit-for-bit match; `0` `src/**`/`server/**` imports (100% opaque-box); `0` skips, vacuous asserts, or swallowed failures; live PASS (`T1_08`, `T2_12`, `T3_01`, `T3_02`, `T4_02`, `T1_04`) & genuine M4 FAIL (`T3_03`, `T4_01`, `T4_03`, `0 ERROR`). |
| `reviewer_3_1` | Primary E2E Suite Reviewer | **APPROVE** | Full 45-test parallel run (`--skip-build --base-url ... --timeout-ms 8000`): **`30 PASS / 15 FAIL / 0 ERROR`** (`415.7s`), valid JSON report, `14/14` valid non-empty PNGs (`269–505 KB`), all 15 FAILs verified strictly unlanded M3–M5 / tracked `H-11`. |
| `reviewer_3_2` | Secondary Code, Traceability & Docs Reviewer | **APPROVE** | Line-by-line audit of all Iteration-3 fixes (all 7 `保存并启用` sites, AST scan of all `wait_for_visible` calls with 0 low caps, `T2_12`, `T1_08`), `45 == 45` exact docs sync, live `T1_08`/`T2_12`/`T3_01`/`T1_18` PASS & `T3_03`/`T4_01`/`T4_03` strict M4 FAIL. |
| `challenger_3_1` | Harness, Timeout Inheritance & Teardown Challenger | **APPROVE** | AST (`82` calls: `75` inherit, `7` `max(N, session.timeout_ms)`, `0` low caps) + live uncapped timing (`1.506s`/`6.016s`/`6.516s`/`9.020s`); live `保存并启用` -> `close_drawer` interactivity proof (`T4_03`/`T3_03`); CLI/`--base-url` (`0` `vite preview`); mid-flight `SIGTERM` (`rc=143` in `1.606s`, `0` surviving PIDs). |
| `challenger_3_2` | Mutation & Anti-False-Positive Challenger | **APPROVE** | **19/19** adversarial probes verified (`T2_12` whitespace-Enter mutations, `T1_08` stale/missing negative-search mutations, Night Memory Drawer WCAG `2.48:1` & alpha-guard, `T1_15` empty SSE / `正在回应...` rejection, `T1_13` `"揭晓"` button-only rejection, `T2_04` `overlay-vs-control` & pairwise `overlay-vs-overlay` mutations) + live `T2_12`/`T1_08`/`T2_02`/`T2_04` PASS. |

### Remaining Unlanded Gates Tracked for Implementation Track (M3/M4/M5/M6)
1. **M2 Craft & Feature Gates Verified Live (`30/30` Baseline + M1 + M2 PASS)**: All 11 M2 gates (`T1_04`, `T1_06`, `T1_07`, `T2_02`, `T2_03`, `T2_04`, `T2_05`, `T2_15`, `T3_01`, `T3_02`, `T4_02`) and all Baseline/M1 gates pass end-to-end on the isolated M2 `dist/` snapshot.
2. **`H-11` Archive Export Defect & M3 Gates (`T1_09`, `T1_10`, `T2_10`, `T2_11`, `T4_04`)**: `App.jsx` archive schema mismatch (`H-11`), Ebbinghaus vitality/Pin inspector & Recall Provenance Pill (Diff #1), and build-versioned `dist/sw.js` + chunk splitting (`< 500 KiB`).
3. **M4 & M5 Sprint 3 / Frontier Gates (`T1_13`–`T1_15`, `T1_17`, `T2_07`, `T3_03`–`T3_05`, `T4_01`, `T4_03`)**: Cleanly fail with actionable requirement assertions (Micro-Games, Memorial Polaroid, Dual-Character Living Room, Living Chronicle, Reopen Situation Card) until M4–M5 land.

---

## 3. Handoff Contract for Final Milestone (M6)

At M6 (after M1–M5 have all landed), execute tier-by-tier until **45/45 PASS (0 FAIL, 0 ERROR)**:
```bash
npm run build
python3 tests/e2e/run_e2e.py --tier 1 --skip-build
python3 tests/e2e/run_e2e.py --tier 2 --skip-build
python3 tests/e2e/run_e2e.py --tier 3 --skip-build
python3 tests/e2e/run_e2e.py --tier 4 --skip-build
python3 tests/e2e/run_e2e.py --tier all --skip-build --screenshots-dir /tmp/m6_e2e_shots
```
