# Project: xiaotao-chat (V4 Sprint 3 → V5 Flagship Embodied Companion)

> **Living Single-Source-of-Truth Scope & Architecture Document**
> Baseline commit: `7c97be6` on `main` (V4 Sprint 2, 86/86 automated tests passing).
> Objective: Close all audited P0/P1/P2 pain points & hidden runtime wiring bugs, ship all 3 Sprint 3 plugins, and layer cutting-edge 2025–2026 research differentiators through iterative self-audit rounds until `xiaotao-chat` achieves an unmistakable industry-leading ("断层领先") finished product state.

---

## Architecture

### System Layers & Data Flow
```
┌─────────────────────────────────────────────────────────────────────────┐
│ React 19 + Tailwind v4 + Motion + Vaul + Sonner UI (`src/ui-react/`)   │
│  ├── StagePanel (44% desktop / compact mobile / Muse fullscreen / pet) │
│  ├── TimelineChat (messages, recall provenance, offline demo, composer) │
│  ├── Lazy Drawers (CharacterStudio, MemoryDream+Chronicle, Plugins,    │
│  │                 SettingsModal)                                       │
│  └── PluginSlot (4 error-isolated slots: stage_toolbar, composer_dock, │
│                  drawer_tab, stage_overlay)                             │
└───────────────┬─────────────────────────────────────────┬───────────────┘
                │                                         │
                ▼                                         ▼
┌────────────────────────────────────┐   ┌────────────────────────────────┐
│ Embodiment & Voice (`src/stage/`,  │   │ Core Engine (`src/core/`)      │
│ `src/runtime/`)                    │   │  ├── characterStore (Card v2,  │
│  ├── avatarDriver (+captureSnapshot│   │  │     faceRig, voiceProfile)  │
│  ├── livePhotoDriver (WebGL2 36×36 │   │  ├── hermesMemory (4-tier IDB, │
│  │    faceRig, blink, spring-damp) │   │  │     Ebbinghaus decay, pin,  │
│  ├── chibi25dDriver (custom photo) │   │  │     tombstones, clean recall│
│  ├── vrmDriver (lazy 3D VRM)       │   │  ├── episodicCompressor (Tier2 │
│  ├── lipSync (5-vowel formants)    │   │  │     mid-chat rolling digest)│
│  ├── browserTts (Web Speech +      │   │  ├── dreamConsolidator (4-ph + │
│  │    Mandarin synthetic visemes)  │   │  │     atomic undo)            │
│  ├── voiceRecorder & handsFreeCall │   │  ├── affectEngine (PAD + rel.) │
│  ├── visionCapture & ambientAudio  │   │  ├── situationEngine (reopen)  │
└───────────────┬────────────────────┘   │  ├── offlineDemoEngine         │
                │                        │  ├── pluginRegistry (4 hooks)  │
                ▼                        │  ├── safetyGuardrail (crisis)  │
┌────────────────────────────────────┐   │  ├── deepLinkRouter            │
│ Dual-Channel AI & Backend Adapters │   │  └── archiveCrypto (lazy AES)  │
│ (`src/adapters/`, `server/`)       │   └────────────────────────────────┘
│  ├── modelAdapter (Text + Vision   │
│  │    route resolver, URL norm.)   │   ┌────────────────────────────────┐
│  ├── deepseekText (OpenAI-compat   │   │ Companion Plugins              │
│  │    custom Base URL + Vision)    │   │ (`src/plugins/`)               │
│  ├── wsBackend (WS + webhooks +    │   │  ├── watchTogether (+Proactive)│
│  │    HTTPS→ws:// diagnostics)     │   │  ├── focusPomodoro             │
│  └── server/ (FastAPI stateless    │   │  ├── lateNightSleep            │
│       voice/vision/ASR/TTS gateway)│   │  ├── miniGames (S3)            │
└────────────────────────────────────┘   │  ├── memoryPolaroid (S3)       │
                                         │  └── duoLivingRoom (S3)        │
                                         └────────────────────────────────┘
```

### Hard Architectural Constraints
1. **Local-First & Zero Server Storage**: All memories, Polaroids, characters, and settings stay local in browser IndexedDB/localStorage/sessionStorage; Python FastAPI server remains stateless.
2. **Zero Key Leakage**: `SENSITIVE_KEY_PATTERN` / `SENSITIVE_VALUE_PATTERN` (in `src/core/sensitivePatterns.js` & `archiveCrypto.js`) strip `apiKey`, `visionApiKey`, `sk-*`, `Bearer *` across archives, Character Cards, Hermes docs, episodic summaries, Polaroids, and Dreaming.
3. **Node 22 Pure-JS Testability**: All `src/core/*`, `src/adapters/*`, `src/plugins/*`, and pure timeline/math helpers in `src/runtime/browserTts.js` & `src/stage/livePhotoDriver.js` must import and run cleanly under Node 22 without DOM globals.
4. **Design Discipline (`DESIGN.md` + `flagship-aesthetic-studio`)**: 80/15/5 Quiet Alabaster Living Room + Warm-Lamp Night theme (`--accent-ink` / `--danger-ink` WCAG 2.1 AA/AAA), strict 4-tier semantic radius (`6/10/16/24px`, `999px` pill/dot only), zero `transition: all`, zero AI slop, `0px` horizontal overflow at `1440×900` and `390×844`.
5. **Repo Boundary**: NEVER modify unrelated `mazelu-*` repos. NEVER commit `.agents/teamwork/`.

---

## Code Layout

```
/home/antigravity/ltt2003m-hash/xiaotao-chat/
├── index.html                           # App entry & metadata
├── vite.config.js                       # manualChunks + build-time SW version injection
├── sw.js                                # PWA Service Worker (__XIAOTAO_SW_VERSION__)
├── manifest.webmanifest                 # PWA manifest
├── DESIGN.md                            # Flagship visual system contract
├── README.md                            # Updated V4/V5 documentation
├── .github/workflows/deploy.yml         # CI/CD (must NOT overwrite versioned dist/sw.js)
├── src/
│   ├── main.jsx                         # React root + SW register + vite:preloadError recovery
│   ├── styles/app.css                   # Tokens (Day/Night + --accent-ink/--danger-ink), radii, stage CSS
│   ├── core/                            # Pure Node-22 testable domain modules
│   │   ├── sensitivePatterns.js         # Lightweight credential regexes (split from archiveCrypto)
│   │   ├── archiveCrypto.js             # Lazy-loaded AES-256-GCM PBKDF2-210k archive crypto
│   │   ├── characterStore.js            # Multi-char CRUD, Card v2, faceRig, voiceProfile
│   │   ├── hermesMemory.js              # 4-tier per-char IDB, Ebbinghaus vitality, clean recall, tombstones
│   │   ├── episodicCompressor.js        # [M3] Mid-session incremental episodic compression (online+offline)
│   │   ├── dreamConsolidator.js         # 4-phase Dreaming + atomic undo + custom Base URL
│   │   ├── offlineDemoEngine.js         # [M2] One-click zero-key interactive showcase engine
│   │   ├── affectEngine.js              # [M5] Continuous PAD affective state & relational rhythm
│   │   ├── situationEngine.js           # [M5] Commitment-aware reopen situations & micro-care
│   │   ├── pluginRegistry.js            # 4-slot / 4-hook error-isolated registry
│   │   ├── safetyGuardrail.js           # Pre-LLM crisis guardrail & late-night care nudge
│   │   ├── deepLinkRouter.js            # URL deep-link router
│   │   └── (legacy V3 modules kept for backward tests: events, memoryStore, sceneKernel, catchupPlanner)
│   ├── adapters/
│   │   ├── modelAdapter.js              # Dual-channel Text+Vision routing, URL normalizer, bounded context
│   │   ├── deepseekText.js              # Universal OpenAI-compat streaming (custom Base URL, keyless Ollama, Vision)
│   │   ├── wsBackend.js                 # Full-duplex WS client + webhooks + expr/multi-mood + diagnoseWsUrl
│   │   └── mockAdapter.js               # Deterministic offline test adapter
│   ├── runtime/
│   │   ├── browserTts.js                # [M2] Web Speech API + Mandarin synthetic 5-vowel viseme envelope
│   │   ├── voiceRecorder.js             # Unified start/stop facade + backend/browser voice input
│   │   ├── handsFreeCall.js             # Full-duplex VAD call + echo suppression
│   │   ├── vadDetector.js               # Energy/duration VAD
│   │   ├── visionCapture.js             # Photo/camera/screen capture & compression
│   │   └── ambientAudio.js              # Opt-in procedural rain & UI cues
│   ├── stage/
│   │   ├── avatarDriver.js              # Unified manager + synchronous captureSnapshot()
│   │   ├── livePhotoDriver.js           # WebGL2 36×36 faceRig + blink + spring-damper + captureSnapshot()
│   │   ├── chibi25dDriver.js            # Styled 2.5D portrait + custom photo + captureSnapshot()
│   │   ├── vrmDriver.js                 # Lazy 3D VRM + captureSnapshot()
│   │   └── lipSync.js                   # Web Audio 5-vowel formant LipSync
│   ├── plugins/
│   │   ├── index.js                     # Registers all 6 built-in plugins (Sprint 2 + Sprint 3)
│   │   ├── watchTogetherPlugin.js       # Screen empathy + [M1] proactive 2-stage commentary gate
│   │   ├── focusPomodoroPlugin.js       # Silent focus companion
│   │   ├── lateNightSleepPlugin.js      # Bedtime ritual
│   │   ├── miniGamesPlugin.js           # [M4] 2-min micro-games (猜词/海龟汤/轻文字冒险)
│   │   ├── memoryPolaroidPlugin.js      # [M4] Stage freeze-frame Polaroid wall + 1080×1350 PNG export
│   │   └── duoLivingRoomPlugin.js       # [M4] Strict-isolation dual-character living room
│   └── ui-react/
│       ├── App.jsx                      # Shell orchestration + lazy drawers + clean wiring
│       ├── components/                  # StagePanel, TimelineChat, SettingsModal, CharacterStudioDrawer,
│       │                                # MemoryDreamDrawer (+Chronicle), PluginDockDrawer, ResponsiveDrawer
│       └── plugins/                     # PluginSlot.jsx + modular Sprint 3 plugin slot views
├── server/                              # Stateless Python FastAPI voice/vision gateway + server/tests/
└── tests/
    ├── (core Node 22 tests: archive, runner, persona_regression, v4_sprint1, v4_sprint2,
    │  v4_m1_routing_proactive, v4_m2_embodiment_tts, v4_m3_memory_perf, v4_sprint3, v5_frontier)
    └── e2e/                             # [E2E Track] Opaque-box 4-tier E2E + Playwright visual suite
```

---

## Feature Inventory

> Cross-check status: **ALL 44 features assigned to a milestone (0 unassigned).**

| # | Feature | Description | Milestone | Source |
|---|---------|-------------|-----------|--------|
| 1 | Runtime Wiring & Stability Fixes (H-1..H-8 + `onViseme`) | Fix `voiceRecorder` `.start/.stop`, `wsBackend` options/methods/webhooks/`expr`/multi-mood, `payload.message` errors, `handsFreeCall` callbacks/stale closure/echo, `onViseme` singular bug, character switch race guard, portrait compression | M1 | survey (1 & 2) |
| 2 | Browser-Direct LLM Streaming (`deepseekText.js`) | SSE streaming + inline `[mood:...,expr:...]` stripping + friendly Chinese error reporting | M1 | existing + H-3 |
| 3 | Dual-Channel Custom OpenAI-Compat Base URL & Vision Model Routing (P0 #1) | Independent Text & Vision channels, provider presets, keyless local Ollama, `resolveModelRoute`, clear graceful degradation when vision unconfigured, `dreamConsolidator` & `server/llm_provider.py` alignment | M1 | ORIGINAL_REQUEST P0 #1 |
| 4 | Bounded Context Builder + A-Anchor Calibration | Bounded prompt compilation (`USER.md`/`MEMORY.md`/`episodicSummary`/recalled/plugins/8 turns + A-Anchor) | M1 / M3 | existing + P1 #5 |
| 5 | Synchronous Local Stop / Barge-in (`<= 250ms`) | Abort active fetch/WS stream (`sendInterrupt`), halt LipSync & Browser TTS, zero stale chunk/audio leaks | M1 / M2 | existing + H-2 |
| 6 | Watch-Together Screen Empathy + Proactive Commentary (P0 #2) | 64×36 diff + 64-bit dHash + 4-quadrant luma + settle window + interruptibility/cooldown/10-min cap + `[SKIP]` Inner Thoughts filter + vision-model gate + 1-tap mute/stop | M1 | ORIGINAL_REQUEST P0 #2 |
| 7 | HTTPS → `ws://` Mixed-Content Auto-Diagnostics & `wss://` Pairing (P2 #8) | `diagnoseWsUrl()` + inline diagnostic banner + Cloudflare Tunnel / Tailscale Serve / Caddy+mkcert recipes in `SettingsModal` | M1 | ORIGINAL_REQUEST P2 #8 |
| 8 | Dual-Channel Voice Input (`voiceRecorder.js`) | Backend SenseVoice ASR + Browser `SpeechRecognition` fallback (repaired from H-1) | M1 | existing + H-1 |
| 9 | Full-Duplex Hands-Free Call + VAD Barge-in | Wired recording/ASR/fallback/echo suppression + fresh sendMessage ref (repaired from H-4) | M1 | existing + H-4 |
| 10 | Stateless FastAPI Voice & Vision Gateway (`server/`) | Existing `/health`, `/api/capabilities`, `/v1/chat/completions`, `/api/webhooks/trigger`, `WS /ws/chat` + optional Vision route | M1 | existing + P0 #1 |
| 11 | User-Initiated Multimodal Vision Capture | Photo/camera/screen single-turn capture routed cleanly through Dual-Channel Vision router | M1 | existing + P0 #1 |
| 12 | Browser-Direct Lightweight TTS + Synthetic Mandarin Lip-Sync (P0 #3a) | `browserTts.js` sentence-chunked Web Speech API + emotion prosody + `<5ms` cancel + pure Node-testable Mandarin syllable/punctuation 5-vowel viseme & energy envelope | M2 | ORIGINAL_REQUEST P0 #3 |
| 13 | One-Click「离线体验模式」Interactive Demo (P0 #3b) | `offlineDemoEngine.js` zero-key guided showcase: multi-emotion inline choreography, voice+lip-sync, 1-Tap memory card, Dreaming preview, smart offline chat | M2 | ORIGINAL_REQUEST P0 #3 |
| 14 | 5-Viseme Formant LipSync & Voice Output Controls | Repaired `onViseme` wiring + unobtrusive speaker mute/unmute toggle + `voiceProfile` controls | M2 | survey_2 + P0 #3 |
| 15 | Tier A Photo-to-Live WebGL2 Engine + Landmark Calibration (P2 #7) | Source-image `faceRig` + inverse cover-transform projection, 36×36 mesh, localized eyelid blinking, spring-damper head/gaze, typing lean-in, tap reaction, `captureSnapshot()` | M2 | ORIGINAL_REQUEST P2 #7 |
| 16 | Visual Eye/Mouth Anchor Drag-Calibration Editor | Interactive drag handles in `CharacterStudioDrawer` (pointer capture + arrow-key nudge + live blink/talk preview + reset + per-char persistence + Card v2 round-trip) | M2 | ORIGINAL_REQUEST P2 #7 |
| 17 | Tier 1 Chibi 2.5D Portrait Stage (CSS Repair + Custom Photo) | Proper `.chibi25d-*` styles in `src/styles/app.css`, custom photo support, `captureSnapshot()` | M2 | survey_2 Bug #5 |
| 18 | Tier 2 3D VRM Avatar Stage + `captureSnapshot()` | Lazy Three.js + `@pixiv/three-vrm` + synchronous snapshot capture for Polaroid | M2 / M3 | existing + survey_3 |
| 19 | Muse Fullscreen Call Mode & Desktop Pet Compatibility | Fullscreen `role="dialog" aria-modal="true"` + focus restore; preserves `?mode=pet` Electron contract | M2 | existing + survey_2 |
| 20 | `DESIGN.md` & `flagship-aesthetic-studio` Craft Compliance | Night Mode `--accent-ink`/`--danger-ink` WCAG AAA; strict 4-tier radii (0 off-tier/28px); mobile `390×844` docked `stage_overlay`; `≥44px` touch targets; popover Escape/outside-click; GPU `scaleX` bars; `text-wrap`; clean `index.html` title | M2 | ORIGINAL_REQUEST + survey_2 |
| 21 | Universal Character Workshop & SillyTavern Card v2/v1 | Existing CRUD + last-char guard + compressed photo upload + `faceRig` & `voiceProfile` persistence | M2 | existing + P2 #7 |
| 22 | Mid-Session Incremental Episodic Compression (P1 #5) | `episodicCompressor.js`: auto-compress evicted turns every N turns (debounced, unified 900-char budget, online LLM + deterministic salience offline fallback, 0% tombstone resurrection) | M3 | ORIGINAL_REQUEST P1 #5 |
| 23 | Clean Historical Session Recall (H-5 + Temporal/Salience Scoring) | Exclude active window/current turn from `searchSessions` (0% self-echo), fix `turnsSinceLastDream` double-count, exponential temporal decay + emotional salience boost | M3 | survey_1 H-5 |
| 24 | Live Memory Provenance & Ebbinghaus Forgetting-Curve Inspector (Diff #1) | Atomic fact retention $R(t)=e^{-t/S}$ reinforced on recall, collapsible Recall Provenance Pill on assistant messages, Pin / Source-Quote / Tombstone Vitality UI in `MemoryDreamDrawer` | M3 | survey_3 Diff #1 |
| 25 | Hermes 4-Tier Memory, 1-Tap Candidates, Tombstones & Dreaming + Undo | Existing isolated per-char memory + 0% tombstone resurrection + atomic Dream undo + custom Base URL | M3 | existing |
| 26 | Bundle Splitting (`React.lazy` + `manualChunks`) & Dynamic Imports (P1 #4a) | `vendor-react`/`vendor-motion`/`vendor-ui` chunks, lazy 4 drawers, `sensitivePatterns.js` split, dynamic `archiveCrypto` & `vrmDriver`, initial entry `< 380 KiB` raw | M3 | ORIGINAL_REQUEST P1 #4 |
| 27 | Build-Time PWA SW Cache Versioning + CI Fix (P1 #4b) | `__XIAOTAO_SW_VERSION__` injection in `vite.config.js`, immutable Cache-First `/assets/*-[hash].*`, `vite:preloadError` recovery, remove clobbering `cp` in `.github/workflows/deploy.yml` | M3 | ORIGINAL_REQUEST P1 #4 + survey_1 |
| 28 | AES-GCM Encrypted Archive Export/Import | Existing PBKDF2-210k + AES-256-GCM (lazy-loaded on demand) + zero key leak including `visionApiKey` | M3 | existing + P1 #4 |
| 29 | URL Deep-Link Router & NFC/QR Card Tool | Preserved `?char=&action=focus|sleep|checkin`, offline SVG QR, Web NFC NTAG213 | M3 | existing |
| 30 | Opt-In Procedural Window-Rain & UI Cues | Preserved muted-by-default Web Audio rain & volume ramp | M2 | existing |
| 31 | Independent Psychological Crisis Guardrail & Late-Night Rest Nudge | Preserved pre-LLM crisis guardrail (including strict precedence during Mini-Games & Offline Demo) | M2 / M4 | existing |
| 32 | Focus Pomodoro Buddy Plugin (Sprint 2) | Preserved 25/50m silent companion + review + Dreaming sync + mobile docked overlay polish | M2 / M4 | existing |
| 33 | Late-Night Sleep Companion Plugin (Sprint 2) | Preserved 15/30/45m bedtime ritual + rain fade + auto-Dreaming | M2 / M4 | existing |
| 34 | 2-Minute Micro-Games Plugin (`builtin_mini_games`, P1 #6a) | 猜词 (≥18 words), 海龟汤 (≥8 cozy puzzles), 轻文字冒险 (≥3 4-beat stories); Online LLM + 100% deterministic Offline engine; Dreaming hook | M4 | ORIGINAL_REQUEST P1 #6 |
| 35 | Memorial Polaroid Plugin (`builtin_memory_polaroid`, P1 #6b) | Stage freeze-frame via `avatarMgr.captureSnapshot()`, handwritten note & date/mood stamp, per-char IndexedDB gallery wall, 1080×1350 PNG export, Dreaming hook | M4 | ORIGINAL_REQUEST P1 #6 |
| 36 | Dual-Character Living Room Plugin (`builtin_duo_living_room`, P1 #6c) | Two characters bantering in turns with provable 0% memory/persona/voice cross-contamination, anti-impersonation guard, single `duoRunId` abort, built-in 1-click Guest fallback, offline mode | M4 | ORIGINAL_REQUEST P1 #6 |
| 37 | Post-Round-1 Comprehensive Self-Audit & SOTA Research | Structured audit of post-M4 product to find remaining UX/tech/AI pain points & map SOTA papers/OSS fixes | M5 | ORIGINAL_REQUEST |
| 38 | Continuous PAD Affective State & Relational Rhythm Engine (Diff #2) | Per-character damped PAD mood vector + shared ritual milestones + healthy autonomy register evolution + subtle stage warmth/breathing response | M5 | survey_3 Diff #2 |
| 39 | Unified Living Chronicle ("共同生活手账", Diff #4) | Editorial chronological feed unifying Dreaming notes, Polaroids, Focus achievements & Micro-Game highlights + offline Markdown/HTML keepsake export | M5 | survey_3 Diff #4 |
| 40 | Commitment-Aware Proactive "Situations" Engine (Diff #5) | Local-first reopen greeting combining elapsed time, time-of-day, `validUntil` commitments, and `dailySchedule` + quick-reply chips | M5 | survey_3 Diff #5 |
| 41 | Updated Project Documentation (`README.md`) | Comprehensive V4/V5 README documenting architecture, features, test suites, build, and local 5060 Ti gateway | M5 | survey_3 |
| 42 | Legacy V3 Core Compatibility (`sceneKernel`, `catchupPlanner`, `diagnostics`, `memoryStore`) | Keep existing 36/36 `runner.mjs` & 10/10 `archive.test.mjs` 100% green without regression | M1–M6 | existing |
| 43 | Opaque-Box 4-Tier E2E Test Suite (`tests/e2e/`, `TEST_INFRA.md`, `TEST_READY.md`) | Independent requirement-driven E2E suite (Tiers 1–4 + Playwright `1440×900` & `390×844` Day/Night visual/layout/console/network harness) | E2E Track | Project Pattern |
| 44 | Final Milestone: 100% E2E Pass, Tier-5 Adversarial Hardening & Push to `main` | Pass Tiers 1–4 + Playwright dual-viewport visual audit, run Tier-5 Challenger adversarial hardening until 0 gaps, verify git hygiene, push to `main` | M6 | Project Pattern + ORIGINAL_REQUEST |

---

## Milestones

| # | Name | Scope (Summary) | Exclusive / Primary Files | Dependencies | Status | Sub-Orch Conv ID |
|---|------|-----------------|---------------------------|--------------|--------|------------------|
| M1 | Runtime Integrity, Dual-Channel Vision Routing, Proactive Watch-Together & WS Diagnostics | Fix H-1..H-8 + `onViseme`; P0 #1 custom Base URL & Vision router; P0 #2 2-stage proactive Watch-Together; P2 #8 HTTPS→`ws://` diagnostics | `src/adapters/*`, `src/runtime/voiceRecorder.js`, `src/plugins/watchTogetherPlugin.js`, `src/core/dreamConsolidator.js`, `server/llm_provider.py`, `src/ui-react/components/SettingsModal.jsx`, `src/ui-react/App.jsx`, `src/ui-react/plugins/PluginSlot.jsx`, `tests/v4_m1_routing_proactive.test.mjs` | none | `DONE` (`9cd50d0`, 82/82 JS + 15/15 Py) | `e998773d4c9e974a19ef607b836dca3d` |
| M2 | Browser TTS Lip-Sync, Offline Demo, LivePhoto FaceRig Calibration & `DESIGN.md` Craft Polish | P0 #3 (`browserTts.js`, `offlineDemoEngine.js`); P2 #7 (`livePhotoDriver.js` `faceRig`+blink+36×36+spring-damper+`captureSnapshot`, `CharacterStudioDrawer` drag editor); `chibi25dDriver` CSS+photo; `vrmDriver`/`avatarDriver` `captureSnapshot`; Night WCAG AAA tokens & 4-tier radii & mobile overlay fix & `T2_01` zero `transition-all` + `safetyGuardrail.js` crisis bypass fix | `src/runtime/browserTts.js`, `src/core/offlineDemoEngine.js`, `src/core/safetyGuardrail.js`, `src/stage/*`, `src/core/characterStore.js`, `src/styles/app.css`, `index.html`, `src/ui-react/components/{StagePanel,TimelineChat,CharacterStudioDrawer,MemoryDreamDrawer,PluginDockDrawer,SettingsModal}.jsx`, `src/ui-react/plugins/PluginSlot.jsx`, `src/ui-react/App.jsx`, `tests/v4_m2_embodiment_tts.test.mjs` | M1 | `IN_PROGRESS` (`sub_orch_m2_r3_gen2`) | `a2bb9527e850b6fe8f08590811959f16` |
| M3 | SOTA Episodic Compression, Memory Provenance & Forgetting Curve, Bundle Split & SW Versioning | P1 #5 `episodicCompressor.js` + H-5 clean recall; Diff #1 Ebbinghaus vitality + Recall Provenance Pill; P1 #4 `manualChunks`, `React.lazy` drawers, `sensitivePatterns.js`, dynamic `archiveCrypto`/`vrmDriver`, versioned `sw.js`, `deploy.yml` CI fix (+ H-11 archive schema fix) | `src/core/sensitivePatterns.js`, `src/core/archiveCrypto.js`, `src/core/hermesMemory.js`, `src/core/episodicCompressor.js`, `vite.config.js`, `sw.js`, `.github/workflows/deploy.yml`, `src/main.jsx`, `src/ui-react/App.jsx`, `src/ui-react/components/{MemoryDreamDrawer,TimelineChat}.jsx`, `tests/v4_m3_memory_perf.test.mjs` | M2 | `PLANNED` | — |
| M4 | Sprint 3 Plugins (`miniGames`, `memoryPolaroid`, `duoLivingRoom`) | P1 #6a/b/c: 2-Min Micro-Games, Memorial Polaroid wall + PNG export, Strict-Isolation Dual-Character Living Room; modular plugin UI views | `src/plugins/{index,miniGamesPlugin,memoryPolaroidPlugin,duoLivingRoomPlugin}.js`, `src/core/pluginRegistry.js`, `src/ui-react/plugins/*`, `src/ui-react/App.jsx`, `tests/v4_sprint3.test.mjs` | M3 | `PLANNED` | — |
| M5 | Post-Round-1 Self-Audit + SOTA Frontier Differentiators (PAD Affect, Living Chronicle, Situations, README) | Round-1 self-audit & SOTA fixes; `affectEngine.js`, Living Chronicle tab & keepsake export, `situationEngine.js`, updated `README.md` | `src/core/{affectEngine,situationEngine}.js`, `src/ui-react/components/{MemoryDreamDrawer,StagePanel,TimelineChat}.jsx`, `src/ui-react/App.jsx`, `README.md`, `tests/v5_frontier.test.mjs` | M4 | `PLANNED` | — |
| E2E | E2E Testing Track (Parallel) | Requirement-driven opaque-box 4-tier E2E test infrastructure & suite (`TEST_INFRA.md` → `TEST_READY.md`) + Playwright dual-viewport harness | `tests/e2e/**`, `TEST_INFRA.md`, `TEST_READY.md` (EXCLUSIVE — zero overlap with `src/**`) | none (parallel) | `DONE` (5/5 Gate PASS, 45 tests, `0 ERROR`, awaiting git commit after M2) | `236200c754bfa0f387a5dc7e02c4f43d` |
| M6 | Final Milestone: E2E Tiers 1–4 100% Pass, Playwright Visual Verification, Tier-5 Adversarial Hardening & Push | Pass all E2E Tiers 1–4 + Playwright `1440×900` & `390×844` Day/Night checks; run Tier-5 Challenger adversarial loop until 0 gaps; verify git hygiene & push to `main` | Full repo verification & targeted fixes | M5 + E2E (`TEST_READY.md`) | `PLANNED` | — |

---

## Interface Contracts

### 1. Dual-Channel Text/Vision Routing (`src/adapters/modelAdapter.js` ↔ `deepseekText.js` ↔ `dreamConsolidator.js` ↔ `SettingsModal.jsx` ↔ `App.jsx`)
- `normalizeChatCompletionsUrl(rawUrl: string): string` — normalizes provider base URLs to `.../chat/completions`; detects `isLocalEndpoint(url)` (`127.0.0.1`, `localhost`, `::1`).
- `getProviderConfig() / setProviderConfig(patch)` — preserves legacy storage keys (`xiaotao_deepseek_api_key_v1`, `xiaotao_deepseek_model_v1`, `xiaotao_remember_key_v1`) and adds `baseUrl`, `visionModel`, `visionBaseUrl`, `visionApiKey`, `textSupportsVision`.
- `resolveModelRoute({ hasImage: boolean, config: ProviderConfig, wsReady?: boolean }): RouteResult`:
  - Returns `{ ok: true, channel: 'ws' | 'text' | 'vision' | 'text_multimodal', apiUrl, apiKey, model, requiresKey }` OR `{ ok: false, code: 'vision_model_unconfigured' | 'api_key_missing', canStripImage: boolean, message: string }`.
- `deepseekText.streamTurn({ ..., apiUrl?, apiKey, model })` — accepts per-call `apiUrl`, permits empty `apiKey` for local endpoints, emits `evt.payload.message` & `evt.payload.text` (and `App.jsx` reads `payload.message || payload.userMessage` & `payload.text || payload.replyText`).

### 2. Watch-Together Proactive Gate (`src/plugins/watchTogetherPlugin.js` ↔ `App.jsx` ↔ `PluginSlot.jsx`)
- `computeDHash64(rgba, width, height): [number, number]`, `computeHammingDistance(h1, h2): number`, `computeQuadrantLumaDelta(prev, next, w, h): number`.
- `controller.evaluateProactiveTrigger({ now, visionReady, isStreaming, isUserTyping, isSpeaking, isTabHidden, lastUserActivityAt }): { shouldTrigger: boolean, frame?: object, score?: number, reason: string }`.
- Strict gate: `proactiveEnabled && !proactiveMuted && visionReady && !isStreaming && !isUserTyping && !isSpeaking && !isTabHidden && cooldownElapsed && count10Min < maxPer10Min`.

### 3. WS Mixed-Content Diagnostics & Repaired Runtime Contracts (`wsBackend.js`, `voiceRecorder.js`, `handsFreeCall.js`)
- `diagnoseWsUrl(rawUrl, pageLocation?): { normalizedUrl, severity: 'ok'|'warning'|'blocked', code, title, detail, suggestions }`.
- `createWsBackendAdapter({ wsUrl, onConnectionChange, onWebhookTrigger, ... })` exports `sendInterrupt()`, `sendAudioInput()`, `checkHealth()`, `disconnect()`, `setUrl()`; preserves `expr` and multiple inline mood events.
- `createVoiceRecorder(...)` exposes backward-compatible `startBackendRecording`/`stopBackendRecording`/`startBrowserRecognition`/`stopBrowserRecognition` PLUS unified `start({ preferredChannel })` / `stop()` facade.

### 4. Browser TTS & Synthetic Mandarin Lip-Sync (`src/runtime/browserTts.js` ↔ `avatarDriver.js` ↔ `App.jsx`)
- Pure Node-testable exports: `splitIntoSpeechSentences(text)`, `buildSyntheticSpeechTimeline(text, { rate })`, `sampleSyntheticVisemesAt(timeline, elapsedMs) -> { open, aa, ih, ou, ee, oh }`.
- Runtime controller: `createBrowserTtsController({ onViseme, onSpeakingChange })` → `{ speak(text, { voiceProfile, emotion }), stop(), isSupported(), listChineseVoices(), dispose() }` with `<5ms` synchronous stop.

### 5. Avatar Stage `faceRig` & Synchronous `captureSnapshot()` (`src/stage/*` ↔ `characterStore.js` ↔ `memoryPolaroidPlugin.js`)
- `DEFAULT_FACE_RIG = { calibrated: false, leftEye: { x: 0.43, y: 0.34 }, rightEye: { x: 0.57, y: 0.34 }, mouth: { x: 0.50, y: 0.46 }, neck: { x: 0.50, y: 0.58 }, faceScale: 1.0 }`.
- `projectImagePointToGridUv(pt, cover)` — exact inverse of `computePortraitCoverTransform`.
- `avatarMgr.setFaceRig(faceRig)` & `avatarMgr.captureSnapshot({ width, height, mimeType, quality }): Promise<string | null>` (each driver synchronously draws-then-reads to avoid `preserveDrawingBuffer: false` blank PNGs).

### 6. Incremental Episodic Compression & Ebbinghaus Memory (`src/core/hermesMemory.js` ↔ `episodicCompressor.js` ↔ `dreamConsolidator.js`)
- Unified `EPISODIC_SUMMARY_MAX_CHARS = 900`.
- `hermesMemory.searchSessions(characterId, query, { limit, excludeMessageIds, beforeTurnIndex, now })` — 0% active-window self-echo; returns provenance metadata (`id`, `sourceTurnId`, `text`, `retention`, `score`, `createdAt`).
- `hermesMemory` atomic facts support `computeFactRetention(fact, now)`, `reinforceFact(cid, factId, now)`, `togglePinFact(cid, factId, pinned)`.
- `episodicCompressor.runIncrementalEpisodicCompression({ character, memoryStore, llmCaller, now })` — online LLM + deterministic offline extractive fallback, 0% tombstone resurrection, zero key leak.

### 7. Sprint 3 Plugin Isolation Contracts (`src/plugins/*`)
- All 3 plugins (`builtin_mini_games`, `builtin_memory_polaroid`, `builtin_duo_living_room`) register via `src/plugins/index.js`, run with zero DOM in Node 22 tests, and isolate failures inside `pluginRegistry` + `PluginSlotErrorBoundary`.
- `duoLivingRoomPlugin` enforces `buildDuoSpeakerContext({ speaker, partner, speakerMemory, roomTranscript })`: NEVER reads partner's `USER.md`/`MEMORY.md`/`tombstones`/private timeline; strips hallucinated partner dialogue lines; fences turn chains under one abortable `duoRunId`.

### 8. Frontier Engines (`src/core/affectEngine.js` & `src/core/situationEngine.js`)
- `affectEngine`: pure per-character PAD state `{ pleasure, arousal, calm, familiarity, milestones }` with deterministic time-decay `decayAffectState(state, elapsedMs)` and `applyAffectSignal(state, signal)` + `formatAffectPromptHint(state)`.
- `situationEngine`: pure `evaluateReopenSituation({ character, memoryDocs, lastMessageAt, now, schedule })` returning `{ shouldShow, greeting, quickReplies[], reason }`.
