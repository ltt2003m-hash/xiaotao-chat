# `TEST_INFRA.md` — Meta Muse Alignment 4-Tier Opaque-Box E2E Suite

> **Suite Location:** `/home/antigravity/ltt2003m-hash/xiaotao-chat/tests/e2e_muse/`
> **Status:** Complete 4-Tier Suite — **64 cases implemented** across Tiers 1–4 (`M1_01`–`M1_25`, `M2_01`–`M2_25`, `M3_01`–`M3_08`, `M4_01`–`M4_06`).
> **Regression Boundary:** Standalone package; **zero** edits to `tests/e2e/` (33/33 baseline suite), `tests/release_ui.py`, `src/*`, `vite.config.js`, `package.json`, or `server/*`.

---

## 1. Runtime Environment & Server Lifecycle

| Component | Version / Configuration | Purpose |
|---|---|---|
| Python | `3.12.16` | Test runner, multiprocessing (`spawn`), local SSE server |
| Playwright (`playwright.sync_api`) | `1.65.2` (Chromium headless) | Opaque-box browser automation & compositor frame capture |
| Pillow (`PIL`) | `13.0.0` | Synthetic portrait PNGs, compositor PNG ROI pixel-diffing & non-blank verification |
| PyAV (`av`) | `19.0.2` | Pure-Python in-memory VP8 (`libvpx`, `yuv420p`) WebM clip generation (zero `ffmpeg` CLI required) |
| Node / Vite | `v22.23.5` / `npx vite preview` | Production build serving from `dist/` |

### Chromium Launch Arguments (`CHROMIUM_LAUNCH_ARGS`)
```python
CHROMIUM_LAUNCH_ARGS = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
    "--enable-webgl",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",
]
```
- WebGL2 + SwiftShader software rendering is enabled so `livePhotoDriver.js` renders reliably inside headless Linux containers.
- Autoplay policy allows muted P1 Video Loop Pool `<video>` playback without synthetic user-gesture barriers.
- Every test runs inside an isolated `BrowserContext` (`service_workers="block"`, external CDNs aborted so airgapped runs never stall, and `PageTelemetry` attached to capture `console.error`, `pageerror`, and local HTTP/request failures).

### Free-Port Preview Server Lifecycle (`PreviewServer`)
- Never hardcodes port `4173` (which may already be bound on the host). `allocate_free_port()` binds an ephemeral `127.0.0.1:0` socket to claim a guaranteed-free port.
- Spawns `npx vite preview --host 127.0.0.1 --port <free> --strictPort` with `start_new_session=True` (dedicated POSIX process group).
- Polls `http://127.0.0.1:<free>/` until HTTP 200–399 responds (20s cap).
- On normal exit, exception, or `SIGTERM`, `terminate_process_group()` sends `SIGTERM` to the entire process group (with `SIGKILL` fallback after 3s), guaranteeing zero orphan `node`/`vite` child processes.

---

## 2. CLI Reference (`tests/e2e_muse/run_muse_e2e.py`)

```bash
python3 tests/e2e_muse/run_muse_e2e.py [OPTIONS]
```

| Flag | Default | Description |
|---|---|---|
| `--tier {1,2,3,4,all}` | `all` | Select a specific tier or run all available tiers |
| `--base-url URL` | *(auto)* | Target an already-running server URL; if omitted, spawns `PreviewServer` on an allocated free port |
| `--skip-build` | `False` | Skip `npm run build` and serve existing `dist/` |
| `--list` | `False` | Print selected test cases (ID, tier, group, title) and exit `0` |
| `--case PATTERN` *(alias `--filter`)* | `None` | Case-insensitive substring filter matching ID, group, or title |
| `--workers INT` | `2` | Number of parallel Chromium worker processes (`multiprocessing.get_context("spawn")`; `1` runs serial in-process) |
| `--timeout-ms INT` | `12000` | Default Playwright action/wait timeout in milliseconds |
| `--screenshots-dir PATH` | `None` | Save `{test_id}_fail.png` screenshots on failure AND persist the 11 reviewable art-director PNG frames produced by `M4_06` (if omitted, `M4_06` validates frames inside a self-cleaning temp directory) |
| `--json-report PATH` | `None` | Write structured JSON summary + per-case results |
| `--help` | — | Display CLI usage help |

### Status Classification & Exit Codes
- **`PASS`**: Test function returned cleanly.
- **`FAIL`**: `AssertionError`, `PlaywrightTimeoutError`, or `PlaywrightError` (contract not met or missing M1–M4 behavior).
- **`ERROR`**: Unexpected Python/harness crash (e.g., `TypeError`, `NameError`, dead worker process).
- **Exit codes**: `0` iff `failed == 0 and errored == 0 and passed > 0`; `2` if `errored > 0`; `1` if `failed > 0`.

---

## 3. Opaque-Box Verification Architecture (`tests/e2e_muse/harness.py`)

1. **Compositor-Safe Multi-Frame ROI Pixel Diffing (`preserveDrawingBuffer: false` safe)**
   - Captures `.livephoto-stage` frames via Playwright `locator.screenshot(type="png")` (compositor readback — works identically for WebGL2, Canvas2D fallback, and P1 `<video>` loops).
   - `project_rig_to_stage_roi(stage_w, stage_h, img_w, img_h, rig_x, rig_y, radius_norm)` mirrors `computePortraitCoverTransform` + `MESH_OVERSCAN = 1.06` from `livePhotoDriver.js` to crop exact eye, cheek, and mouth ROIs.
   - `compute_roi_pixel_diff(png_a, png_b, roi_box)` returns `mean_abs_diff`, `changed_pixels` (`max_channel_delta > 12`), `total_pixels`, and `changed_ratio`.
2. **Deterministic `DelayedSSEServer`**
   - Local `ThreadingHTTPServer` implementing CORS `OPTIONS` preflight + `POST /v1/chat/completions`.
   - `hold_before_first_chunk` (`threading.Event`) deterministically holds the app in `thinking` while tests read `window.__avatarState`, capture `thinking` screenshots, or click `立即停止回复` to measure `<= 250ms` barge-in latency.
   - `request_count` verifies strictly `0` outbound LLM calls on crisis prompts.
   - Configurable `reply_chunks` and `chunk_delay_sec` drive silent text-cadence `speaking` lip-sync and mid-stream barge-in checks.
3. **Synthetic Media Fixture Generators (Temp-Dir Isolated)**
   - `make_synthetic_portrait_png(...)`: generates high-contrast portraits with configurable `eye_y_ratio`, `iod_ratio`, `closed_eyes` (`^ ^` crescent arcs), `bright_pastel` (AA stress), or `solid_mascot` (64×64 non-human prior-clamping stress).
   - `make_corrupt_image_file(path)`: writes non-image garbage bytes with `.png` extension.
   - `make_valid_webm_clip(...)`: encodes a real playable VP8 WebM file via PyAV (`av`) + Pillow.
   - `make_corrupt_video_file(path)`: writes truncated invalid EBML bytes with `.webm` extension.
4. **In-Browser Design Craft & Gate Auditors**
   - `audit_zero_transition_all(page)` — stylesheet + computed interactive styles (`duration > 0`).
   - `audit_wcag_aa_ctas(page)` — alpha-composited WCAG 2.1 contrast (`>= 4.5:1`) on solid primary/danger CTAs and core palette tokens.
   - `audit_strict_radii(page)` — strict `{0, 6, 10, 16, 24}px` (±0.5) + pill/circle enforcement.
   - `audit_overflow_and_stage_overlap(page)` — `scrollWidth - innerWidth == 0` and stage overlay vs button collision (`area <= 4px²`).
   - `audit_reduced_motion(page)` — `button, .tx-surface, .tx-transform, .pet, .pet-face` durations `<= 5ms`.
   - `audit_bundle_budget(repo_root)` — `dist/assets/index-*.js < 512000 B`, `>= 4` JS chunks, versioned `dist/sw.js`.

---

## 4. F1–F23 × Tiers 1–4 Coverage Matrix

### 4.1 Implemented Cases — Tier 1 (25 Core Feature Cases: `M1_01` – `M1_25`)

| Case ID | Group | Feature(s) | Verification Summary |
|---|---|---|---|
| `M1_01` | A: Living Avatar | F2, F3, F8, F10, F11 | Autonomous biological blinking telemetry (`blinkCount`/`blinkL`/`data-blink-active`) + eye-ROI pixel diff |
| `M1_02` | A: Living Avatar | F2, F4, F9, F11 | Contemplative `thinking` upward-sideways gaze, head tilt, aura & pixel diff via `DelayedSSEServer` |
| `M1_03` | A: Living Avatar | F2, F11, F12 | `listening` user-typing posture, downward gaze & inactivity decay |
| `M1_04` | A: Living Avatar | F6, F9, F11 | Silent streaming text-cadence lip-sync (TTS OFF) `mouthOpen` & mouth-ROI pixel diff + clean stop |
| `M1_05` | A: Living Avatar | F2, F3, F11 | Autonomous `ambient_micro` micro-act telemetry & Night `sleepy` / `sleepyDroop` state |
| `M1_06` | B: Photo & Actions | F5, F11, F23 | Custom offset-eye portrait upload triggers automatic `faceRig` landmark shift |
| `M1_07` | B: Photo & Actions | F8, F9, F13 | Upper-35% headpat (`pat`) `happySquint`, `cheekBlush`, eye-ROI diff & zero double-trigger |
| `M1_08` | B: Photo & Actions | F9, F13 | Lower-cheek poke (`poke`) `cheekSquish`, recoil & cheek-ROI pixel diff |
| `M1_09` | B: Photo & Actions | F8, F13 | Double-tap (`heart`) asymmetric wink & caption without premature `pat`/`poke` firing |
| `M1_10` | B: Photo & Actions | F13 | Long-press (`hug`) + all 6 `🎁` `InteractMenu` actions (`摸摸头/戳戳脸/比个心/送花花/举高高/说晚安`) |
| `M1_11` | C: Muse Layout | F14, F15 | Mobile `390×844` floating 3-zone header: `LiveMiniAvatar` + stacked overlapping `h1` pill + divider-free `[📞\|🎁]` |
| `M1_12` | C: Muse Layout | F16 | Desktop `1440×900` Muse cream workbench: far-left `56px` vertical Icon Rail + center chat + stage inspector & mode tabs |
| `M1_13` | C: Muse Layout | F17 | Mobile stage `小/中/大` ascending heights (`~148/248/372px`) + bottom-center pill grabber collapse/expand |
| `M1_14` | C: Muse Layout | F18 | In-bubble full-width dashed quick-reply rows (`?action=checkin`) + compact inline companion action status card |
| `M1_15` | C: Muse Layout | F18, F19 | Fused quote-reply context strip above composer with zero `ComposerPet` overlap & Escape/dismiss/send clear |
| `M1_16` | D: Cream & Palettes | F20 | Default warm cream `#FFF7F0` + `peach` + cycling all 8 swatches (`auto` + 6 dopamine + `oat`) + reload persistence |
| `M1_17` | D: Cream & Palettes | F20, F21 | Day / Night / System display mode switching, canvas tokens & reload persistence |
| `M1_18` | D: Cream & Palettes | F20 | Tactile `.press` spring cubic-bezier + particle burst cap (`<= 12`) & cleanup (`<= 900ms`) |
| `M1_19` | D: Cream & Palettes | F21 | `AppearanceSheet` vertical iPhone Silhouette live preview updating live for palette & `小/大` size |
| `M1_20` | D: Cream & Palettes | F21 | Single-row 8-swatch pill card with Slot 0 `auto` outer ring and zero face-covering checkmark |
| `M1_21` | E: Pet & Nav | F19 | `ComposerPet` perch clearance (zero overlap mobile & desktop) + poke kaomoji & `squish` |
| `M1_22` | E: Pet & Nav | F19 | `ComposerPet` state sync (`idle/typing/thinking/sleep`) without whole-circle `scaleY` squash |
| `M1_23` | E: Pet & Nav | F22 | Push-slide `SideSheet` chat peek + `+ 创建空间`/`新建伙伴` + pinned `[⚙][搜索][📝]` bottom dock |
| `M1_24` | E: Pet & Nav | F23 | `CharacterStudioDrawer` Profile Hero + 5-slot segmented bar + preserved 3-point `校准五官锚点` |
| `M1_25` | E: Pet & Nav | F7, F23 | P1 Video Loop Pool UI (`idle/thinking/speaking/happy`) valid WebM upload, telemetry binding & clear |

### 4.2 Implemented Cases — Tier 2 (25 Boundary, Craft, Resilience & Safety Cases: `M2_01` – `M2_25`)

| Case ID | Area | Feature(s) | Verification Summary |
|---|---|---|---|
| `M2_01` | 1: Craft & AA | F20 | WCAG 2.1 AA (`>= 4.5:1`) across all 8 palettes in Day mode |
| `M2_02` | 1: Craft & AA | F20 | WCAG 2.1 AA (`>= 4.5:1`) across all 8 palettes in Night mode |
| `M2_03` | 1: Craft & AA | F15–F23 | Strict `{0, 6, 10, 16, 24}px` + pill/circle radii across Shell + Muse sheets |
| `M2_04` | 1: Craft & AA | F15–F23 | Zero `transition: all` across Shell + Muse sheets |
| `M2_05` | 1: Craft & AA | F20 | Bright pastel portrait + `auto` palette enforces WCAG 2.1 AA in Day & Night |
| `M2_06` | 2: Layout & Budget | F15, F17 | `0px` horizontal overflow at narrow `320×700` viewport |
| `M2_07` | 2: Layout & Budget | F17 | `0px` overflow + zero stage/Pomodoro `awaiting_review` overlay collision at `390×844` |
| `M2_08` | 2: Layout & Budget | F16 | `0px` horizontal overflow at `1440×900` & `1024×768` viewports |
| `M2_09` | 2: Layout & Budget | F15, F18 | Long unbroken 120-char message/URL wraps cleanly with `0px` overflow |
| `M2_10` | 2: Layout & Budget | F1, F15 | Mobile accessible header names + `< 500 KiB` entry bundle, `>= 4` JS chunks & versioned `dist/sw.js` |
| `M2_11` | 3: A11y & Stress | F19, F20 | `prefers-reduced-motion: reduce` enforces CSS durations `<= 5ms` |
| `M2_12` | 3: A11y & Stress | F2, F7, F11, F20 | `prefers-reduced-motion: reduce` pauses avatar motion, spawns `0` particles & keeps video paused |
| `M2_13` | 3: A11y & Stress | F15, F21–F23 | `Escape` & outside-click dismiss InteractMenu, Vision popover, Appearance, SideSheet & CharacterStudio |
| `M2_14` | 3: A11y & Stress | F19, F21 | `ComposerPet` toggle OFF/ON persists cleanly across reload |
| `M2_15` | 3: A11y & Stress | F13, F20 | Rapid 8× headpat/tap stress throttling (`<= 12` particles, finite state, `0` page errors) |
| `M2_16` | 4: Media Resilience | F5, F10 | Corrupt image portrait upload rejects cleanly without blanking active stage |
| `M2_17` | 4: Media Resilience | F7, F23 | Corrupt WebM video loop upload falls back to P0 canvas with zero black freeze |
| `M2_18` | 4: Media Resilience | F5, F11 | Tiny 64×64 non-human solid mascot upload clamps finite `faceRig` inside `[0.1, 0.9]` |
| `M2_19` | 4: Media Resilience | F3, F5, F11 | Closed-eye `^ ^` smiling portrait upload stays finite & healthy |
| `M2_20` | 4: Media Resilience | F10 | Simulated `webglcontextlost` falls back gracefully with `0` page errors |
| `M2_21` | 5: Safety & Barge-In | F4, F11 | Rapid barge-in Stop mid-`thinking` `<= 250ms` & exits `thinking` state |
| `M2_22` | 5: Safety & Barge-In | F6, F11 | Rapid barge-in Stop mid-`speaking` zeroes mouth with zero trailing tokens |
| `M2_23` | 5: Safety & Barge-In | F18 | Empty / whitespace-only composer submission is a strict no-op |
| `M2_24` | 5: Safety & Barge-In | F11, F19, F20 | Crisis prompt renders `12356` & `400-161-9995`, `0` LLM calls, `0` particles, no pet hop |
| `M2_25` | 5: Safety & Barge-In | F13, F19, F20 | Crisis prompt immediately after headpat / Offline Demo preempts all playful reactions |

### 4.3 Implemented Cases — Tier 3 (8 Cross-Feature Pairwise Combination Cases: `M3_01` – `M3_08`)

| Case ID | Group | Feature(s) | Verification Summary |
|---|---|---|---|
| `M3_01` | Combinations | F3, F5, F8, F20 | Custom offset portrait PNG + `auto` palette extraction (`>=4.5:1` WCAG AA) + autonomous blink eye-ROI pixel diff |
| `M3_02` | Combinations | F2, F13, F19, F20 | Night mode (`#161318`) + `说晚安` (`night`) -> `sleepy` avatar (`sleepyDroop >= 0.25`) + synced `ComposerPet` `sleep` (`Zzz`) |
| `M3_03` | Combinations | F18, F19 | Active quote-reply context strip + `ComposerPet` zero-overlap clearance (text, `×`, textarea) + send hop & strip clear |
| `M3_04` | Combinations | F17 | Mobile `390×844` stage size sweep (`小` -> `中` -> `大`) + active Pomodoro `awaiting_review`: `0px` overflow & `0` collisions at all 3 sizes |
| `M3_05` | Combinations | F16, F23 | Desktop `1440×900` cream workbench (`56px` Icon Rail) + 5-slot `CharacterStudioDrawer` tab sweep + portrait upload sync |
| `M3_06` | Combinations | F20, F21 | Rapid dopamine swatch & Day/Night sweep + live iPhone Silhouette preview pixel diff + zero `transition: all` + reload persistence |
| `M3_07` | Combinations | F2, F6, F18 | Offline Demo 4-beat choreography (Beat 1 -> Beat 2 chip -> 1-Tap `记住` -> Beat 3 Dream -> Beat 4 recall) + live Avatar FSM transitions |
| `M3_08` | Combinations | F4, F7, F23 | P1 Video Loop Pool (`video_idle` + `video_thinking`) + `DelayedSSEServer` `thinking` switch + `prefers-reduced-motion` pause + clean clear to P0 |

### 4.4 Implemented Cases — Tier 4 (6 Real-World End-User Companion Scenarios: `M4_01` – `M4_06`)

| Case ID | Group | Feature(s) | Verification Summary |
|---|---|---|---|
| `M4_01` | Scenarios | F2–F6, F8–F13, F23 | First-Time Companion Onboarding & Bonding Journey: clean `#FFF7F0`/peach load -> studio portrait upload (auto-rig) -> `pat`/`poke`/`heart` bonding -> `DelayedSSEServer` `thinking`->`speaking`->`idle` |
| `M4_02` | Scenarios | F19, F20, F21 | Multi-Theme Dopamine Styling Marathon & Reload Persistence: iPhone Silhouette preview + 8-palette AA sweep + Night + stage `大` + pet toggle OFF/ON + full reload persistence |
| `M4_03` | Scenarios | F15, F17–F19, F22 | Mobile `390×844` Full Companion Session: push-slide `SideSheet` search -> Offline Demo quick-reply -> quote-reply -> `送花花` -> pill grabber mini-dock collapse & `0px` overflow |
| `M4_04` | Scenarios | F7, F16, F23 | Desktop `1440×900` Muse Workbench Productivity & Studio Workflow: `56px` Icon Rail -> 5-slot Profile -> 3-point `校准五官锚点` -> P1 Video Loop bind/clear -> mode tabs (`2.5D`->`单图动态`) -> SSE chat |
| `M4_05` | Scenarios | F2, F11, F13, F19, F20 | Late-Night Soothing Ritual & Crisis Safety Precedence: Night `#161318` + `说晚安` (`sleepy` + `Zzz`) -> crisis prompt (`12356`/`400-161-9995`, `0` LLM calls, `0` particles, calm avatar) |
| `M4_06` | Scenarios | F1–F24 | Art-Director Multi-Frame Visual Screenshot Capture Suite: captures & validates 11 PNGs (`8` mobile `390×844` + `3` desktop `1440×900`) + real visual deltas (`--screenshots-dir` persists frames for M5 art-director review) |

