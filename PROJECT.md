# Project: xiaotao-chat — Meta Muse 100% Alignment × Dopamine Companion UI

> **Living Single-Source-of-Truth Scope & Architecture Document**
> Target Repo & Branch: `/home/antigravity/ltt2003m-hash/xiaotao-chat` on `codex/companion-conversation-ui` (baseline commit `acca4f1`; `main` untouched).
> Objective: Clean-room, 100% reproducible alignment with **Meta Muse (`muse.ai`)** across frontend layout/craft (desktop workbench + mobile scroll-under-glass shell + Appearance + Profile + Push-Slide Drawer) AND autonomous living-photo avatar behavior (natural blinking, unmistakable thinking dynamics, saccadic gaze, ambient micro-actions, silent text-cadence lip-sync, user-uploaded photo auto-rig & facial touch/gift choreography, plus P1 Video Loop Pool) — layered with the user's bold-but-harmonious light-cream dopamine palette system, tactile springy micro-feedback, and a lively Q-mini composer pet, with **ZERO regressions**.

---

## Architecture

### Dual-Track Living Avatar + Muse × Dopamine Shell

```
┌────────────────────────────────────────────────────────────────────────────┐
│ React 19 + Tailwind v4 + Motion + Vaul + Sonner UI (`src/ui-react/`)       │
│  ├── Desktop (>=1024px): Muse Cream Workbench                              │
│  │     [56px Icon Rail] [Optional Spaces Col] [Center Chat] [Stage/Insp.]  │
│  ├── Mobile (390×844): Scroll-Under-Glass 3-Zone Header                    │
│  │     [= (dot)] [Stacked LiveMiniAvatar + Frosted h1 Pill] [📞 | 🎁]       │
│  ├── Living Stage Card (`StagePanel.jsx`, 小/中/大 + grabber + ≤3 icons)    │
│  ├── Chat Stream (`TimelineChat.jsx`: 6px group rhythm, in-bubble dashed   │
│  │     quick-replies, action status card, quote-reply strip, ComposerPet)  │
│  └── Lazy Muse Sheets (`AppearanceSheet`, `SideSheet`, `InteractMenu`,     │
│        `CharacterStudioDrawer` [5-slot segmented], `MemoryDream`,          │
│        `PluginDock`, `SettingsModal`)                                      │
└──────────────────────────┬─────────────────────────────────────────────────┘
                           │ Unified AvatarDriver + FSM Telemetry Stream
                           ▼
┌────────────────────────────────────────────────────────────────────────────┐
│ Dual-Track Living Avatar Engine (`src/stage/`)                             │
│  ├── P0 Core FSM: `avatarBehaviorFSM.js` (pure ESM, Node 22 testable)      │
│  │     States: idle / ambient_micro / listening / thinking / speaking /    │
│  │             sleepy / reacting:<pat|poke|hug|heart|flower|lift|night>    │
│  │     Schedulers: biological blink+double-blink, saccadic fixations,      │
│  │                 5-act ambient_micro, spring-damped AvatarPoseVector     │
│  ├── P0 Renderer: `livePhotoDriver.js` (WebGL2 Fragment-Exact Deformation  │
│  │     + Canvas2D Visual-Parity Fallback + `window.__avatarState`)         │
│  │     • Per-pixel upper-lid skin remap + drop shadow + tapered lash arc   │
│  │     • Happy `^ ^` crescent squint + single-eye wink + tilted eye-line   │
│  │     • Independent fragment-space iris gaze + brow furrow/lift           │
│  │     • Mouth cavity/lip warp + bilateral cheek blush + poke squish       │
│  ├── P0 Silent Lip-Sync: `textCadenceLipSync.js` (streaming text visemes)  │
│  ├── P0 Auto-Rig (Lazy 0-KiB main): `faceRigDetector.js`                   │
│  │     Tier 0 Native FaceDetector → Tier 1 Pure-JS Human+Anime Detector    │
│  │     → Tier 2 Confidence-gated 3-Point Calibration (`校准五官锚点`)       │
│  └── P1 Video Track (Lazy 0-KiB main): `videoLoopPool.js`                  │
│        Optional `video_idle/thinking/speaking/happy` IndexedDB loops       │
│        Dual-`<video>` `requestVideoFrameCallback` zero-black-frame fade    │
└────────────────────────────────────────────────────────────────────────────┘
```

### Hard Architectural & Regression Constraints (NON-NEGOTIABLE)
1. **Branch & Repo Boundary**: Work ONLY on `/home/antigravity/ltt2003m-hash/xiaotao-chat` branch `codex/companion-conversation-ui`. NEVER modify `main` or sibling `mazelu-*` repos. NEVER commit `.agents/teamwork/` or secrets/cookies/tokens.
2. **Main Bundle Size Cap (`T2_11`)**: `dist/assets/index-*.js` MUST remain strictly **`< 500 KiB` (`512,000 B`)** (currently `468 KiB` -> M1 chunks `src/stage/vrmDriver.js` / `stage-engine` and lazy-loads `faceRigDetector.js`, `videoLoopPool.js`, `AppearanceSheet`, `SideSheet`, `InteractMenu` to drop `index-*.js` safely below `420 KiB`).
3. **Zero Regressions on All Existing Suites**:
   - `npm run test:core` >= 97/97 PASS (plus new M1/M2 unit tests)
   - `python3 -m unittest discover -s server/tests -v` = 15/15 PASS
   - `tests/release_ui.py` = 100% PASS (`320×700`, `390×844`, `1440×900`, PWA offline)
   - Existing `tests/e2e/run_e2e.py` baseline = all 33/33 currently passing tests remain 33/33 PASS, 0 ERROR.
4. **Hard Static & Runtime Craft Contracts (`T2_01–T2_07`, `v4_m1`, `v4_m2`)**:
   - **Zero** `transition-all`, `transition: all`, or `transition-property: all` (`T2_01`).
   - **WCAG 2.1 AA (`>= 4.5:1`)** on all solid primary/danger CTAs across all palettes × Day/Night (`T2_02`).
   - **Strict 4-tier radii**: ONLY `{0, 6, 10, 16, 24}px` + pills/circles (`>= minSide/2 - 1` or `9999px`) — NEVER `8/9/12/14/18/20/28px` (`T2_03`).
   - **Zero mobile overlap & `0px` horizontal overflow** at `390×844` with Pomodoro `awaiting_review` (`T2_04`).
   - **`prefers-reduced-motion: reduce`**: transitions/animations `<= 5ms`, autonomous motion/particles/video paused (`T2_05`).
   - **Crisis guardrail precedence** (`12356`, `400-161-9995`): immediately suppresses playful animations/particles/LLM calls (`T2_06/07`).
   - **Preserved literal tokens in `src/styles/app.css`**: `@import "tailwindcss" source("../");`, `--accent-ink: #FFFFFF;`, `--accent-ink: #0F1413;`, `--danger-ink: #1C0D0D;`, `.chibi25d-figure`, `.livephoto-stage`.
   - **Preserved `livePhotoDriver.js` exports & GLSL**: `LIVE_PHOTO_GRID_SEGMENTS === 36`, `computePortraitCoverTransform`, `projectImagePointToGridUv`, `sampleBlinkWeight` (exact signature & bounds), `createLivePhotoDriver`, and every GLSL `smoothstep(edge0, edge1, x)` strictly `edge0 < edge1`.
   - **Preserved DOM & `aria-label` selectors**: `header h1`, `section[aria-label="角色具身舞台"]`, `.stage-canvas-host canvas`, `main .items-start/.items-end`, `html[data-theme="night"]`, `textarea[aria-label="输入消息"]`, `button[aria-label="发送消息"]`, `button[aria-label="立即停止回复"]`, `button[aria-label="给 TA 看画面"]`, `input[type="file"][accept="image/*"]` (composer `.last`), `button[title="切换或定制角色"]`, `button[aria-label="连接与模型设置"]`, `button[aria-label="记忆与梦境"]`, `button[aria-label="打开玩法与插件扩展坞"]`, `button[aria-label="切换日夜画布"]` (visible desktop+mobile), `button[aria-label="切换窗外雨声"]`, `button[aria-label="睡眠记忆巩固"]`, `button[aria-label="进入全屏面对面模式"]`, `button[aria-label="退出全屏面对面"]`, `button[aria-label="收起舞台"]`, `button[aria-label="展开舞台"]`, `[data-avatar-dock]`, `校准五官锚点`, `data-vaul-no-drag`, desktop `role="tab"` (`单图动态`/`2.5D`/`3D VRM`).
5. **Node 22 Pure-JS Testability**: `src/stage/avatarBehaviorFSM.js`, `src/stage/faceRigDetector.js` (core `detectFaceRigFromImageData`), `src/stage/textCadenceLipSync.js`, `src/stage/videoLoopPool.js` (state selector helper), and pure helpers in `src/stage/livePhotoDriver.js` must import cleanly in Node 22 without DOM globals.

---

## Code Layout

```
/home/antigravity/ltt2003m-hash/xiaotao-chat/
├── PROJECT.md                               # This living single-source-of-truth spec
├── TEST_INFRA.md                            # E2E Testing Track infrastructure & coverage matrix
├── TEST_READY.md                            # E2E Testing Track completion signal
├── vite.config.js                           # [M1] Chunk splitting (<500 KiB main bundle gate)
├── package.json                             # [M1/M2] test:core script including new FSM/driver tests
├── src/
│   ├── styles/app.css                       # [M3] Cream + 8 palettes, Muse glass/workbench, zero transition-all
│   ├── stage/
│   │   ├── avatarBehaviorFSM.js             # [M1 NEW] Autonomous 7-state FSM + blink/saccade/micro schedulers
│   │   ├── faceRigDetector.js               # [M1 NEW, lazy] 3-tier Human+Anime landmark detector
│   │   ├── textCadenceLipSync.js            # [M1 NEW] Silent streaming text-cadence viseme generator
│   │   ├── videoLoopPool.js                 # [M1 NEW, lazy] Dual-<video> zero-black-frame crossfade pool
│   │   ├── livePhotoDriver.js               # [M2] Fragment-exact eyelid/iris/mouth/cheek + Canvas2D parity + telemetry
│   │   ├── avatarDriver.js                  # [M2] Unified driver forwarding + FSM subscription hub
│   │   ├── chibi25dDriver.js                # Existing 2.5D driver
│   │   ├── vrmDriver.js                     # Existing 3D VRM driver (split chunk in M1)
│   │   └── lipSync.js                       # Existing Web Audio formant lip-sync
│   └── ui-react/
│       ├── App.jsx                          # [M3] Desktop Muse Workbench, lazy sheets, FSM + quote wiring
│       ├── lib/
│       │   ├── appearance.js                # [M3] 8 swatches (auto + 6 dopamine + oat) + AA validation
│       │   └── feedback.js                  # [M3] Tactile spring/haptic/audio/particle micro-feedback
│       └── components/
│           ├── LiveMiniAvatar.jsx           # [M3 NEW] Lightweight FSM-synced circular live avatar
│           ├── AppHeader.jsx                # [M3] Floating scroll-under-glass 3-zone header
│           ├── StagePanel.jsx               # [M3] Debounced touch zones, 小/中/大, grabber, desktop inspector
│           ├── TimelineChat.jsx             # [M3] In-bubble dashed quick replies, action card, quote banner
│           ├── ComposerPet.jsx              # [M3] Synced expressive Q-mini pet w/ squint & caret tilt
│           ├── TabBar.jsx                   # [M3] Mobile 5-slot pill + Desktop 56px Icon Rail
│           ├── InteractMenu.jsx             # [M3] 3×2 tactile gift/action popover
│           ├── AppearanceSheet.jsx          # [M4] iPhone Silhouette preview + 8-swatch pill card + toggles
│           ├── SideSheet.jsx                # [M4] Push-slide drawer + spaces/side-chats + bottom dock
│           └── CharacterStudioDrawer.jsx    # [M4] Profile Hero + 5-slot segmented bar + Auto-Rig + Video Pool
├── tests/
│   ├── v5_muse_avatar_fsm.test.mjs          # [M1 NEW] Node 22 tests for FSM, detector, lip-sync, video pool
│   ├── v5_muse_livephoto_v2.test.mjs        # [M2 NEW] Node 22 tests for livePhotoDriver v2 & avatarDriver
│   ├── e2e/                                 # PRESERVED 33/33 baseline regression suite (DO NOT WEAKEN)
│   └── e2e_muse/                            # [E2E Track NEW] 4-Tier opaque-box Muse alignment E2E suite
└── .agents/teamwork/                        # Agent metadata ONLY (never source/tests/data)
```

---

## Feature Inventory

Every feature discovered in Step 0 Survey (`survey_explorer_1`, `survey_spec_miner_1`, `survey_spec_miner_2`) is assigned a milestone (zero unassigned):

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| F1 | Bundle Chunking & Lazy Sheet Split | Split heavy stage/VRM code & lazy-load secondary sheets so `dist/assets/index-*.js` stays well below `500 KiB` (`T2_11`) | M1 | survey_explorer_1, survey_spec_miner_2 |
| F2 | Autonomous Avatar Behavior FSM | Pure Node-22-safe `avatarBehaviorFSM.js` with `idle`, `ambient_micro`, `listening`, `thinking`, `speaking`, `sleepy`, `reacting:<action>`, emotion overlay, deterministic seed/clock, spring-damped `AvatarPoseVector` | M1 | survey_spec_miner_2, survey_explorer_1 |
| F3 | Biological Blink, Saccades & `ambient_micro` | Randomized natural blink (`2.5–6.2s`, 20% double-blink, `closed`-eye suppression), `75ms` saccades + `1.4–3.8s` fixations + pointer decay, 5 non-repeating idle micro-acts (`curious_tilt`, `look_around`, `gentle_sigh`, `warm_checkin`, `double_blink_settle`) | M1 | survey_spec_miner_2 |
| F4 | Contemplative `thinking` Choreography | Entry blink + upward-sideways gaze (`±0.62, -0.52`) + alternating `±6.5°` tilt + chin lift + asymmetric brow + slowed breath (`1.02 rad/s`) + long-think secondary glance (`>3.2s`) + `<16ms` interruptible exit | M1 | survey_spec_miner_2, ORIGINAL_REQUEST |
| F5 | 3-Tier Human + Anime `faceRigDetector.js` | Lazy 0-KiB-main detector: Native `FaceDetector` → Pure-JS Canvas skin/anime bilateral eye-pair + catchlight + lip localization + `eyeAspect` + `eyeOpennessHint` → confidence-gated 3-pin fallback | M1 | survey_spec_miner_2 |
| F6 | Silent Streaming Text-Cadence Lip-Sync | `textCadenceLipSync.js` drives soft natural mouth/head-nod articulation during text streaming when TTS audio is OFF, zeroing within `<=120ms` on stop/end | M1 | survey_spec_miner_2 |
| F7 | P1 Multi-State Video Loop Pool | Lazy 0-KiB-main `videoLoopPool.js` for optional `video_idle/thinking/speaking/happy` IndexedDB blobs with dual-`<video>` `requestVideoFrameCallback` zero-black-frame crossfade & silent P0 fallback | M1 | survey_spec_miner_2, survey_explorer_1 |
| F8 | Per-Pixel WebGL2 Fragment Eyelid Blink, Squint & Wink | Fragment-shader upper-lid skin remapping, lid drop shadow, tapered lash arc, happy `^ ^` crescent squint, independent `blinkL/blinkR` wink, rotated eye-line support in `livePhotoDriver.js` | M2 | survey_spec_miner_2, survey_explorer_1 |
| F9 | Per-Pixel Iris Gaze, Brow, Mouth Cavity & Cheek Deformation | Fragment-space inner-socket iris UV shift, brow furrow/lift, lip/jaw pull + warm interior mouth shading, localized bilateral cheek blush & poke cheek squish dimple | M2 | survey_spec_miner_2 |
| F10 | Visual-Parity Canvas2D Software Fallback | Sampled eyelid skin occlusion, curved lash arc, clipped iris patch shift, mouth cavity, and bilateral cheek blush for SwiftShader/headless/software environments | M2 | survey_spec_miner_2 |
| F11 | Avatar Telemetry & Deterministic Test Hooks | `window.__avatarState`, `.livephoto-stage` `data-fsm-state`/`data-blink-active`/`data-ambient-micro`/`data-video-active`, and `triggerBlink`/`setThinking`/`triggerReaction`/`stepFrameForTest` | M2 | survey_spec_miner_2 |
| F12 | Unified `avatarDriver.js` Forwarding & V4 Contract Preservation | Forward FSM/reaction/typing/thinking/videoLoops & telemetry subscription through `avatarDriver.js` while keeping `LIVE_PHOTO_GRID_SEGMENTS === 36`, `sampleBlinkWeight`, `normalizeFaceRig`, and GLSL `smoothstep(edge0 < edge1)` 100% green | M2 | survey_explorer_1, survey_spec_miner_2 |
| F13 | Unified Stage Gesture Handling & 7-Action Facial Choreography | Eliminate `StagePanel` `pointerup` vs `livePhotoDriver` `canvas.click` double-trigger; wire `pat`/`poke`/`hug`/`heart`/`flower`/`lift`/`night` to distinct facial + body + particle + haptic choreography | M2 + M3 | survey_explorer_1, survey_spec_miner_2 |
| F14 | Lightweight FSM-Synced `LiveMiniAvatar.jsx` | Continuous autonomous blink/wink/squint/thinking micro-motion rendered on Mobile Header, Profile Hero, and Desktop Inspector circular avatars with zero extra WebGL contexts | M3 | survey_spec_miner_1, survey_spec_miner_2 |
| F15 | Mobile Floating Scroll-Under-Glass 3-Zone Header | Transparent gradient-fade header: 2-bar `=` w/ unread dot, stacked `LiveMiniAvatar` + overlapping frosted `h1` name pill, divider-free `[📞 \| 🎁]` glass capsule | M3 | survey_spec_miner_1 |
| F16 | Muse Multi-Column Cream Desktop Workbench (`>=1024px`) | Unified cream canvas (`#FFF7F0` day / `#161318` night), far-left `56px` Icon Rail (`aria-label="主导航"`), optional collapsible spaces/characters column (`>=1280px`), centered chat w/ floating `[📞 \| 🎁]` pill & floating composer, companion living stage inspector preserving `header h1`, `section[aria-label="角色具身舞台"]`, desktop mode tabs & toolbar buttons | M3 | survey_spec_miner_1, survey_explorer_1 |
| F17 | Mobile Living Stage Card & `虚拟形象大小` Polish | `小/中/大` heights (`148/248/372px` dvh-clamped), bottom-center pill grabber, `<=3` glass overlay buttons, subtle thinking cue, preserved `T2_04` docked plugin strip | M3 | survey_spec_miner_1 |
| F18 | Muse Chat Stream Enhancements | `6px` intra-group bubble rhythm, in-bubble full-width dashed quick-reply rows ("点一下就可以"), compact inline companion action status card, fused quote-reply context strip above composer | M3 | survey_spec_miner_1 |
| F19 | Lively Synced Q-Mini `ComposerPet.jsx` | Expressive eyelid/squint micro-overlay (replacing whole-circle `scaleY`), caret-progress gaze tilt while typing, synced `thinking` dots & stage-reaction celebrations, guaranteed `32px` perch clearance above quote strip | M3 | survey_explorer_1, survey_spec_miner_1 |
| F20 | Cream Dopamine 8-Palette System & Tactile Micro-Feedback | Default cream `#FFF7F0` + 8 swatches (`auto` + 6 bold dopamine + `oat` calm neutral), AA `>=4.5:1` Day/Night, preserved `--accent-ink`/`--danger-ink` literals, enriched spring overshoot/haptic/audio/particle feedback (`<=12` particles, `<=900ms`) | M3 | survey_spec_miner_1, survey_explorer_1 |
| F21 | Muse `AppearanceSheet.jsx` | Hero iPhone Silhouette Live Preview (reflecting palette, `小/中/大`, Day/Night), single-row 8-swatch pill card (Slot 0 `auto` portrait with clean outer ring — zero face-covering check), `虚拟形象大小`, grouped `模式` (`系统/浅色/深色`), grouped `陪伴触感与小宠` toggles | M4 | survey_spec_miner_1 |
| F22 | Muse Push-Slide `SideSheet.jsx` | `77.4%` push-slide drawer revealing rounded chat peek, active character title + `+ 创建空间/新建伙伴` + flat character/space rows w/ dopamine active dot + pinned bottom `[⚙] [搜索] [📝]` dock | M4 | survey_spec_miner_1 |
| F23 | Calm Muse `CharacterStudioDrawer.jsx` (Profile + Auto-Rig + Video Pool) | `×`/Share header, Hero `LiveMiniAvatar` + edit pencil badge, 5-slot pill segmented bar (`动态/安全/化身与互动/人设与声音/记忆与卡片`), `化身与互动` hosting Photo/VRM upload, Auto-Detect FaceRig + preserved `校准五官锚点` (`data-vaul-no-drag`) + Live Blink/Thinking/Speak preview + P1 Video Loop Pool (`idle/thinking/speaking/happy`) upload/preview/clear | M4 | survey_spec_miner_1, survey_spec_miner_2 |
| F24 | 4-Tier Muse E2E Suite & Final Verification (Tiers 1–4 + Tier 5 Hardening) | Opaque-box 4-tier Playwright E2E suite (`tests/e2e_muse/`, `TEST_INFRA.md`, `TEST_READY.md`) covering F1–F23 + multi-frame pixel-diff avatar proofs + M5 Phase 1 100% pass + M5 Phase 2 Tier 5 white-box adversarial hardening & visual art-director review | E2E Track + M5 | Project Pattern, ORIGINAL_REQUEST |

---

## Milestones

| # | Name | Scope (Features & Exclusive Write Ownership) | Dependencies | Status |
|---|------|----------------------------------------------|--------------|--------|
| E2E | E2E Testing Track (`sub_orch_e2e`) | Opaque-box 4-Tier Muse E2E Suite (`TEST_INFRA.md`, `tests/e2e_muse/*`, `TEST_READY.md`) covering F1–F23 without modifying `tests/e2e/` | none (parallel with Impl Track) | DONE (64 cases, 0 ERRORs, `TEST_READY.md` published, 5/5 PASS) |
| M1 | Core Avatar FSM, Auto-Rig, Lip-Sync, Video Pool & Bundle Split (`sub_orch_m1`) | F1–F7 (`vite.config.js`, `src/stage/avatarBehaviorFSM.js`, `faceRigDetector.js`, `textCadenceLipSync.js`, `videoLoopPool.js`, `tests/v5_muse_avatar_fsm.test.mjs`, `package.json`) | none | DONE (`index-*.js` 250.78 KiB, `test:core` 112/112, 5/5 PASS) |
| M2 | Living-Photo WebGL2/Canvas2D Renderer v2 & Driver Hub (`sub_orch_m2`) | F8–F13 (`src/stage/livePhotoDriver.js`, `src/stage/avatarDriver.js`, `tests/v5_muse_livephoto_v2.test.mjs`, `package.json`) | M1 | IN_PROGRESS |
| M3 | Muse × Dopamine Shell, Workbench, Chat, LiveMiniAvatar & ComposerPet (`sub_orch_m3`) | F13–F20 (`src/styles/app.css`, `src/ui-react/lib/appearance.js`, `feedback.js`, `LiveMiniAvatar.jsx`, `AppHeader.jsx`, `StagePanel.jsx`, `TimelineChat.jsx`, `ComposerPet.jsx`, `TabBar.jsx`, `InteractMenu.jsx`, `App.jsx`) | M2 | PLANNED |
| M4 | Muse Appearance, Push-Slide Drawer & 5-Slot Character Profile Studio (`sub_orch_m4`) | F21–F23 (`AppearanceSheet.jsx`, `SideSheet.jsx`, `CharacterStudioDrawer.jsx` + minimal wiring updates if needed) | M3 | PLANNED |
| M5 | Final Milestone — E2E Pass (Tiers 1–4) & Tier 5 Adversarial Hardening (`sub_orch_m5`) | F24: Phase 1 (100% pass on `tests/e2e_muse` Tiers 1→2→3→4 + 33/33 `tests/e2e/` + `test:core` + `server/tests` + `release_ui.py` + `<500 KiB`); Phase 2 (Tier 5 Challenger-initiated white-box hardening + multi-frame visual audit) | M4 + `TEST_READY.md` | PLANNED |

---

## Interface Contracts

### 1. `avatarBehaviorFSM.js` ↔ `livePhotoDriver.js` / `avatarDriver.js`
```js
// src/stage/avatarBehaviorFSM.js (pure ESM, zero DOM)
export const AVATAR_FSM_STATES = Object.freeze({
  IDLE: 'idle',
  LISTENING: 'listening',
  THINKING: 'thinking',
  SPEAKING: 'speaking',
  SLEEPY: 'sleepy',
  REACTING: 'reacting',
});

export function createAvatarBehaviorFSM(options?: {
  seed?: number | null;
  initialClockMs?: number;
  reducedMotion?: boolean;
  eyeOpennessHint?: 'open' | 'closed' | 'unknown';
}): {
  setActivity(activityId: string): void;
  setThinking(active: boolean): void;
  setListening(active: boolean, caretProgress?: number): void;
  setSpeaking(active: boolean, energy?: number): void;
  setNightMode(active: boolean): void;
  setEmotion(emotion: string): void;
  setPointerGaze(x: number, y: number, nowMs?: number): void;
  setReducedMotion(reduced: boolean): void;
  setEyeOpennessHint(hint: 'open' | 'closed' | 'unknown'): void;
  triggerReaction(kind: 'pat'|'poke'|'hug'|'heart'|'flower'|'lift'|'night'|'tap'|'wink', opts?: { side?: -1|0|1; durationMs?: number }): void;
  triggerBlink(opts?: { double?: boolean; winkSide?: -1|0|1 }): void;
  step(dtSec: number): AvatarPoseVector;
  getSnapshot(): AvatarPoseVector;
  reset(): void;
}
```
`AvatarPoseVector` fields:
`{ state, subAction, reactionKind, emotion, blinkL, blinkR, happySquint, sleepyDroop, eyeWide, eyeGazeX, eyeGazeY, browLiftL, browLiftR, headYaw, headPitch, headRoll, headNod, leanZoom, breathChest, breathHead, swayX, swayY, mouthHint, smile, cheekBlush, cheekSquishSide, cheekSquishAmount, thinkingAura, blinkCount }`

### 2. `faceRigDetector.js` ↔ `CharacterStudioDrawer.jsx` / `StagePanel.jsx`
```js
// Lazy-imported: const { detectFaceRigFromImage, detectFaceRigFromImageData } = await import('../stage/faceRigDetector.js');
export function detectFaceRigFromImageData(rgba: Uint8ClampedArray, width: number, height: number): {
  rig: NormalizedFaceRig;
  confidence: number; // 0..1
  eyeAspect: number;  // 0.45..0.88
  eyeOpennessHint: 'open' | 'closed' | 'unknown';
  source: 'canvas_heuristic' | 'fallback_prior';
};
export async function detectFaceRigFromImage(imgOrSource: HTMLImageElement | ImageBitmap | string): Promise<{
  rig: NormalizedFaceRig;
  confidence: number;
  eyeAspect: number;
  eyeOpennessHint: 'open' | 'closed' | 'unknown';
  source: 'native_face_detector' | 'canvas_heuristic' | 'fallback_prior';
}>;
```

### 3. `textCadenceLipSync.js` ↔ `App.jsx` / `avatarDriver.js`
```js
export function createTextCadenceLipSync(options?: { onVisemes?: (v: VisemeFrame) => void }): {
  pushTextDelta(delta: string): void;
  step(dtSec: number): VisemeFrame; // { energy, aa, ih, ou, ee, oh, active }
  stop(): void; // immediate synchronous zeroing (<5ms)
  finish(): void; // smooth <=120ms decay
}
```

### 4. `videoLoopPool.js` ↔ `livePhotoDriver.js` / `CharacterStudioDrawer.jsx`
```js
// IndexedDB asset keys via existing characterStore.saveCharacterAsset(charId, kind, blob):
// kind ∈ { 'video_idle', 'video_thinking', 'video_speaking', 'video_happy' }
export const VIDEO_LOOP_SLOTS = Object.freeze(['idle', 'thinking', 'speaking', 'happy']);
export function resolveVideoLoopSlot(fsmState: string, availableSlots: Record<string, boolean>): string | null;
export function createVideoLoopPool(containerEl: HTMLElement, options?: { reducedMotion?: boolean }): {
  setClips(slotMap: Partial<Record<'idle'|'thinking'|'speaking'|'happy', Blob | string | null>>): void;
  setState(fsmState: string): Promise<boolean>; // resolves true if video active, false -> P0 canvas visible
  setReducedMotion(reduced: boolean): void;
  getState(): { activeSlot: string | null; boundSlots: string[] };
  dispose(): void;
}
```

### 5. `avatarDriver.js` ↔ `App.jsx` / `StagePanel.jsx` / `LiveMiniAvatar.jsx` / `ComposerPet.jsx`
- New optional forwarded methods on `avatarDriverManager`:
  - `setThinking(active: boolean)`
  - `setUserTyping(active: boolean, caretProgress?: number)`
  - `triggerReaction(kind: string, opts?: { side?: -1|0|1 })`
  - `setVideoLoops(slotMap)`
  - `subscribeTelemetry(listener: (telemetry) => void): () => void`
  - `getTelemetry(): AvatarTelemetry | null`
- Global read-only mirror for automated E2E / visual verification: `window.__avatarState` + `.livephoto-stage` attributes `data-fsm-state`, `data-blink-active`, `data-ambient-micro`, `data-video-active`.

---

## Authoritative Reference Artifacts (Step 0 Survey)
- Original User Request: `/home/antigravity/ltt2003m-hash/xiaotao-chat/.agents/teamwork/ORIGINAL_REQUEST.md`
- Codebase & Test Contracts Survey: `/home/antigravity/ltt2003m-hash/xiaotao-chat/.agents/teamwork/survey_explorer_1/handoff.md`
- 7 Muse Screenshots Forensic UI/UX Spec: `/home/antigravity/ltt2003m-hash/xiaotao-chat/.agents/teamwork/survey_spec_miner_1/handoff.md`
- Living-Avatar Engine v2 Technical Spec: `/home/antigravity/ltt2003m-hash/xiaotao-chat/.agents/teamwork/survey_spec_miner_2/handoff.md`
