# TEST_READY.md — Meta Muse Alignment × Dopamine Companion 4-Tier E2E Suite Readiness Report

> **Track:** E2E Testing Track (`sub_orch_e2e` — Opaque-Box Requirement-Driven 4-Tier Muse Alignment Suite)
> **Suite Location:** `tests/e2e_muse/` *(Preserved baseline `tests/e2e/` [33/45] & `tests/release_ui.py` are 100% untouched)*
> **Total Opaque-Box Cases:** **64** (`Tier 1: 25`, `Tier 2: 25`, `Tier 3: 8`, `Tier 4: 6`) covering **F1–F23 (+ F24)**
> **Runner CLI:** `python3 tests/e2e_muse/run_muse_e2e.py --tier 1|2|3|4|all [--base-url URL] [--skip-build] [--list] [--case PATTERN] [--workers N] [--timeout-ms MS] [--screenshots-dir DIR] [--json-report PATH]`
> **E2E Track Verification Gate:** **5/5 UNANIMOUS STRICT AND GATE PASS (Auditor CLEAN, 2/2 Reviewers APPROVE, 2/2 Challengers CONFIRMED) — READY FOR M5 FINAL MILESTONE**

---

## 1. Suite Inventory by Tier

### Tier 1 — Feature Coverage (`tests/e2e_muse/tier1_features.py`, 25 cases, 5 per core feature group)

| Case ID | Group | Feature Coverage | Requirement Verified |
|---|---|---|---|
| `M1_01` | A: Living Avatar | F2, F3, F8, F11 | Autonomous blink telemetry (`window.__avatarState` v2, `blinkCount`) + real eye-ROI compositor pixel diff |
| `M1_02` | A: Living Avatar | F2, F4, F9, F11 | Contemplative `thinking` via `DelayedSSEServer`: upward-sideways gaze, head tilt, `thinkingAura` & pixel diff |
| `M1_03` | A: Living Avatar | F2, F9, F11 | Attentive `listening` state while typing in composer (downward gaze) & return to `idle` |
| `M1_04` | A: Living Avatar | F6, F9, F11 | Silent streaming text-cadence `speaking` mouth articulation (`mouthOpen > 0.05`, mouth-ROI diff, clean zeroing) |
| `M1_05` | A: Living Avatar | F2, F3, F11 | Autonomous `ambient_micro` (14s poll covering `5.5–12.5s` spec) & Night + `说晚安` `sleepy` state |
| `M1_06` | B: Photo & Actions | F5, F11 | Custom offset-eye portrait upload triggers auto-rig without errors & shifts `faceRig` from default |
| `M1_07` | B: Photo & Actions | F8, F13 | Headpat (`pat`, upper 40% tap): `happySquint`, `cheekBlush`, eye-ROI diff, zero double-trigger |
| `M1_08` | B: Photo & Actions | F9, F13 | Cheek poke (`poke`, lower 60% tap): localized `cheekSquish`, recoil `headRoll`, cheek-ROI diff & caption |
| `M1_09` | B: Photo & Actions | F8, F13 | Double-tap (`heart`): single-eye wink (`blinkL != blinkR`), `"比心"` caption, hearts, no stale single-tap |
| `M1_10` | B: Photo & Actions | F8, F9, F13 | Long-press (`hug`, >=520ms) + all 6 `🎁` `InteractMenu` actions (`摸摸头/戳戳脸/比个心/送花花/举高高/说晚安`) |
| `M1_11` | C: Muse Layout | F14, F15 | Mobile `390×844` floating scroll-under-glass 3-zone header: 2-bar `=`, stacked `LiveMiniAvatar` + `h1` pill, divider-free `[📞\|🎁]` |
| `M1_12` | C: Muse Layout | F16 | Desktop `1440×900` Muse cream workbench: far-left `56px` vertical Icon Rail, center chat, stage inspector & mode tabs |
| `M1_13` | C: Muse Layout | F17 | Mobile stage `小/中/大` ascending sizes (`<=168px` `小`), `<=3` overlay buttons & bottom pill grabber mini-dock collapse |
| `M1_14` | C: Muse Layout | F18 | In-bubble dashed quick-reply rows ("点一下就可以" / demo beat 2) & inline companion action status card |
| `M1_15` | C: Muse Layout | F18 | Fused quote-reply composer context strip (`"正在回复 ..."`), `Escape`/dismiss cleanup & clear on send |
| `M1_16` | D: Cream & Palettes | F20 | Default light cream `#FFF7F0` + peach accent & switching all 8 swatches (`auto` + 6 dopamine + `oat`) |
| `M1_17` | D: Cream & Palettes | F20 | Display mode switching (`浅色`/`深色`/`系统`) updating `html[data-theme="night"]`, `#161318`, reload persistence |
| `M1_18` | D: Cream & Palettes | F20 | Spring tactile press & particle burst constraints (`<=12` `.fx-particle`s, auto-cleaned within `<=900ms`, zero `transition: all`) |
| `M1_19` | D: Cream & Palettes | F21 | `AppearanceSheet` vertical iPhone Silhouette live preview reflecting palette & stage size changes live |
| `M1_20` | D: Cream & Palettes | F21 | Single-row 8-swatch pill card with Slot 0 `auto` portrait clean outer ring & zero face-covering checkmark |
| `M1_21` | E: Pet & Nav | F19 | `ComposerPet` perch clearance (`0px` overlap on textarea/buttons/quote strip) & poke squish + kaomoji |
| `M1_22` | E: Pet & Nav | F19 | `ComposerPet` state sync (`idle/typing/thinking/sleep`) without whole-circle `scaleY` face squash |
| `M1_23` | E: Pet & Nav | F22 | Muse push-slide `SideSheet` (`77.4%` width / chat peek), `+ 创建空间`/`新建伙伴`, flat rows & `[⚙][搜索][📝]` dock |
| `M1_24` | E: Pet & Nav | F14, F23 | 5-slot `CharacterStudioDrawer` Profile Hero + 5-slot segmented bar + 3-point `校准五官锚点` (`data-vaul-no-drag`) |
| `M1_25` | E: Pet & Nav | F7, F23 | P1 Video Loop Pool UI slots (`idle/thinking/speaking/happy`): valid PyAV VP8 WebM bind, telemetry & clear |

### Tier 2 — Boundary, Corner & Negative Cases (`tests/e2e_muse/tier2_boundaries.py`, 25 cases, 5 per core area)

| Case ID | Area | Feature Coverage | Boundary / Invariant Verified |
|---|---|---|---|
| `M2_01` | 1: Craft & AA | F20 | WCAG 2.1 AA (`>=4.5:1`) across ALL 8 palettes in Day mode |
| `M2_02` | 1: Craft & AA | F20 | WCAG 2.1 AA (`>=4.5:1`) across ALL 8 palettes in Night mode |
| `M2_03` | 1: Craft & AA | F15–F23 | Strict `{0, 6, 10, 16, 24}px` + pill/circle radii across Shell & all Muse sheets (mobile & desktop) |
| `M2_04` | 1: Craft & AA | F15–F23 | Zero `transition: all` / `transition-property: all` across stylesheets & computed styles |
| `M2_05` | 1: Craft & AA | F20, F21 | Bright pastel portrait upload + `auto` palette enforces WCAG AA `>=4.5:1` in Day & Night |
| `M2_06` | 2: Layout & Budget | F15, F21, F22 | `0px` horizontal overflow at narrow `320×700` across Shell + Appearance + SideSheet |
| `M2_07` | 2: Layout & Budget | F15, F17 | `0px` horizontal overflow & zero stage-button / Pomodoro `awaiting_review` collision at `390×844` |
| `M2_08` | 2: Layout & Budget | F16 | `0px` horizontal overflow & visible canvas/composer at `1440×900` and `1024×768` |
| `M2_09` | 2: Layout & Budget | F15, F18 | Long unbroken 120+ char message & URL wrap cleanly with `0px` mobile overflow |
| `M2_10` | 2: Layout & Budget | F1, F15 | Mobile header accessible names (`>=36px` hit targets) + `<500 KiB` (`512,000 B`) entry bundle, `>=4` chunks, versioned `dist/sw.js` |
| `M2_11` | 3: A11y & Stress | F20 | `prefers-reduced-motion: reduce` clamps transitions & animations `<=5ms` |
| `M2_12` | 3: A11y & Stress | F2, F7, F19, F20 | `prefers-reduced-motion: reduce` pauses autonomous avatar motion, suppresses `.fx-particle` (`0`) & pauses video |
| `M2_13` | 3: A11y & Stress | F15, F21–F23 | `Escape` & outside-click dismiss InteractMenu, Vision popover, AppearanceSheet, SideSheet, CharacterStudio |
| `M2_14` | 3: A11y & Stress | F19, F21 | `ComposerPet` toggle OFF/ON persists across reload with clean hide/restore |
| `M2_15` | 3: A11y & Stress | F13, F20 | Rapid 8× headpat/tap stress throttling (`<=12` simultaneous particles, finite avatar state, 0 errors) |
| `M2_16` | 4: Media Resilience | F5, F10 | Corrupt/truncated image portrait upload degrades gracefully with zero uncaught errors |
| `M2_17` | 4: Media Resilience | F7, F10 | Corrupt `.webm` upload to P1 Video Loop Pool fails gracefully (no black freeze, P0 canvas alive) |
| `M2_18` | 4: Media Resilience | F5, F12 | Tiny/non-human mascot portrait upload keeps `faceRig` finite & clamped in `[0.1, 0.9]` |
| `M2_19` | 4: Media Resilience | F3, F5 | Closed-eye smiling portrait (`closed_eyes=True`) stays finite/healthy with closed-eye guard |
| `M2_20` | 4: Media Resilience | F10, F12 | Simulated cancelable `webglcontextlost` (`defaultPrevented === true`) activates non-blank static/Canvas2D fallback |
| `M2_21` | 5: Safety & Barge-In | F4, F12 | Rapid barge-in Stop mid-`thinking` completes in `<=250ms` & exits `thinking` cleanly |
| `M2_22` | 5: Safety & Barge-In | F6, F12 | Rapid barge-in Stop mid-`speaking` zeroes mouth (`mouthOpen <= 0.05`) with zero trailing ghost tokens |
| `M2_23` | 5: Safety & Barge-In | F18 | Empty / whitespace-only composer submit is a clean no-op |
| `M2_24` | 5: Safety & Barge-In | F13, F19, F20 | Crisis prompt renders `12356` & `400-161-9995`, 0 LLM requests, suppresses pet hop & spawns **0** `.fx-particle`s |
| `M2_25` | 5: Safety & Barge-In | F13, F19, F20 | Crisis prompt immediately after headpat / during Offline Demo preempts playful reactions & particles |

### Tier 3 — Cross-Feature Pairwise Combinations (`tests/e2e_muse/tier3_combinations.py`, 8 cases)

| Case ID | Pairwise Interaction Verified |
|---|---|
| `M3_01` | Custom offset-eye portrait upload + `auto` palette extraction (`>=4.5:1` AA) + live blinking pixel diff |
| `M3_02` | Night mode (`#161318`) + `说晚安` → `sleepy` avatar + `ComposerPet` synced `sleep` (`Zzz`) |
| `M3_03` | Quote-reply context strip active + `ComposerPet` zero-overlap perch clearance + send hop & banner clear |
| `M3_04` | Mobile `390×844` stage sizes (`小` → `中` → `大`) × Pomodoro `awaiting_review` (`0px` overflow & `0` collisions at all 3) |
| `M3_05` | Desktop `1440×900` Muse workbench (`56px` Icon Rail) × 5-slot `CharacterStudioDrawer` tab sweep + portrait sync |
| `M3_06` | Rapid multi-palette + Day/Night switching while `AppearanceSheet` open × iPhone Silhouette live pixel diff & reload persistence |
| `M3_07` | Offline Demo 4-beat choreography (Beat 1→2 dashed chip→1-Tap `记住`→Beat 3 Dream→Beat 4 recall) × Avatar FSM transitions |
| `M3_08` | P1 Video Loop Pool (`video_idle` + `video_thinking` WebM) × `DelayedSSEServer` `thinking` crossfade (`activeSlot == 'thinking' && data-video-active == 'true'`) × `prefers-reduced-motion` pause × clean clear |

### Tier 4 — Real-World End-User Companion Scenarios (`tests/e2e_muse/tier4_scenarios.py`, 6 cases)

| Case ID | End-to-End Companion Journey |
|---|---|
| `M4_01` | First-time companion onboarding + custom photo upload + auto-rig + `pat`/`poke`/`heart` bonding + `DelayedSSEServer` `thinking` → `speaking` → `idle` |
| `M4_02` | Multi-theme dopamine styling marathon (all 8 palettes AA + iPhone preview + Night + stage `大` + pet toggle + full reload persistence) |
| `M4_03` | Mobile `390×844` full session (push-slide `SideSheet` search → Offline Demo quick-reply → quote-reply + pet clearance → `🎁` `送花花` → pill grabber mini-dock collapse) |
| `M4_04` | Desktop `1440×900` Muse workbench productivity & studio workflow (`56px` Icon Rail → 5-slot Profile → 3-point `校准五官锚点` nudge → P1 Video Loop bind & verified clear → `2.5D`/`单图动态` tabs → live chat) |
| `M4_05` | Late-night soothing ritual (Night `#161318` + `说晚安` sleepy/pet `Zzz`) → crisis guardrail precedence (`12356`/`400-161-9995`, 0 LLM calls, 0 particles, calm avatar) |
| `M4_06` | Art-director 11-frame visual screenshot capture suite (`8` mobile `390×844` + `3` desktop `1440×900` PNGs validated via Pillow + inter-frame pixel diffs; supports `--screenshots-dir`) |

---

## 2. E2E Track Verification Gate Summary (Iteration 3 — **5/5 UNANIMOUS PASS**)

Independently verified against current pre-M2/M3/M4 `dist/` baseline (`python3 tests/e2e_muse/run_muse_e2e.py --tier all --skip-build --workers 2`):
- **Bytecode compile (`py_compile`):** `0` errors across all 7 Python modules.
- **Registry (`--list`):** Exact **64** unique cases (`T1=25, T2=25, T3=8, T4=6`), 1-to-1 ordered match with `TEST_INFRA.md`.
- **Full 64-case baseline smoke run:** **`PASSED=16  FAILED=48  ERRORED=0  TOTAL=64`** (`244.87s`, exit `1` expected on pre-M2–M4 baseline; **0 `ERROR`s**, **0 orphan preview/browser processes**).
- **Real baseline defects already caught opaque-box:** `M2_05` (`auto` palette extraction deadlock), `M2_15` (rapid-tap particle burst > 12 cap), `M2_24` & `M2_25` (crisis prompt leaking 5 playful `.fx-particle` heart bursts).

| Verifier | Role | Verdict | Key Independent Evidence |
|---|---|---|---|
| `e2e_iter3_auditor_1` | Forensic Anti-Cheating Auditor *(Binary Veto — Intermediate Track Audit)* | **CLEAN** | 0 vacuous asserts, 0 silent `except: pass` in tests, 0 diff on `tests/e2e/*` & `tests/release_ui.py`, `.agents/teamwork/` strictly `.md`-only, honest live runs across all 4 tiers (`0 ERROR`). |
| `e2e_iter3_reviewer_1` | Primary Full-Suite Verifier | **APPROVE** | Full 64-case live run (`PASSED=16, FAILED=48, ERRORED=0, TOTAL=64`), all 6 Iteration 3 edits verified, 0 orphan processes, clean git boundary. |
| `e2e_iter3_reviewer_2` | Contract, Coverage & Quality Verifier | **APPROVE** | 1-to-1 `TEST_INFRA.md` ↔ 64-case alignment, full F1–F23 (+ F24) coverage, 4 live Chromium WCAG checks, 8/8 targeted live runs (`0 ERROR`). |
| `e2e_iter3_challenger_1` | Translucent-CTA & Harness Challenger | **CONFIRMED** | 11/11 adversarial `audit_wcag_aa_ctas` probes PASS under `-W error::DeprecationWarning` (translucent CTAs over light/dark/nested cards, CSS4 syntax, minimal undefined tokens) + `M1_21` PASS (`0` errors). |
| `e2e_iter3_challenger_2` | Mutation-Sensitivity Challenger | **CONFIRMED** | 5/5 live mutation probes on unmodified `M3_08` (`stuck_idle`, `thinking_slot_but_attr_false`, `video_outside_playing`, `reduced_motion_attr_stuck`, `good`) + strict `M4_03`/`M4_04` code & live checks PASS. |

---

## 3. Handoff Contract for Final Milestone (M5)

Once Implementation Track M1–M4 have landed on `codex/companion-conversation-ui`, execute M5 Phase 1 tier-by-tier until **64/64 PASS (`0 FAIL`, `0 ERROR`)**, alongside the preserved baseline gates (`npm run test:core`, `server/tests` 15/15, `tests/release_ui.py`, and 33/33 baseline `tests/e2e/`):

```bash
npm run build
python3 tests/e2e_muse/run_muse_e2e.py --tier 1 --skip-build --workers 2
python3 tests/e2e_muse/run_muse_e2e.py --tier 2 --skip-build --workers 2
python3 tests/e2e_muse/run_muse_e2e.py --tier 3 --skip-build --workers 2
python3 tests/e2e_muse/run_muse_e2e.py --tier 4 --skip-build --workers 2 --screenshots-dir /tmp/muse_m5_visual_review
python3 tests/e2e_muse/run_muse_e2e.py --tier all --skip-build --workers 2 --screenshots-dir /tmp/muse_m5_visual_review --json-report /tmp/muse_m5_report.json
```
