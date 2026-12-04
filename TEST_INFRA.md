# TEST_INFRA.md — `xiaotao-chat` Opaque-Box E2E Test Infrastructure

> **Status**: Ready (Verified against live Vite preview + ephemeral FastAPI gateway)
> **Scope**: Independent, requirement-driven opaque-box 4-tier E2E test suite derived from `.agents/teamwork/ORIGINAL_REQUEST.md`, `PROJECT.md § Feature Inventory`, and `DESIGN.md`.

---

## 1. Test Framework & Runtime Architecture

| Component | Details |
|---|---|
| **Test Runner** | Python 3 (`Python 3.12.16`), unified CLI at [`tests/e2e/run_e2e.py`](tests/e2e/run_e2e.py) |
| **Browser Automation** | Python Playwright (`playwright.sync_api`, v1.65.2) + pre-installed Chromium 1255 (`/opt/ms-playwright/chromium-1255/chrome-linux64/chrome`) — Node Playwright is not required |
| **Chromium Launch Flags** | `--enable-webgl`, `--enable-unsafe-swiftshader`, `--ignore-gpu-blocklist`, `--disable-dev-shm-usage`, `--no-sandbox` (container-safe WebGL2 + `/dev/shm` protection) |
| **Frontend Server** | `VitePreviewServer` (`tests/e2e/harness.py`) spawning `npx vite preview --host 127.0.0.1 --port <free_port> --strictPort` with dynamic free port allocation and `os.killpg` process-group teardown |
| **Backend Gateway Server** | `UvicornGatewayServer` (`tests/e2e/harness.py`) spawning ephemeral `python3 -m uvicorn server.app:app --host 127.0.0.1 --port <free_port> --ws wsproto --log-level warning` with `XIAOTAO_LLM_PROVIDER=mock`, `XIAOTAO_TTS_PROVIDER=mock`, `XIAOTAO_ASR_PROVIDER=none` (zero API keys needed; `httpx` not required) |
| **Context Isolation** | Fresh `BrowserContext` per test (`service_workers="block"` by default so `sw.js` never interferes with `page.route` mocks), strict `PageTelemetry` assertions (`0` console errors, `0` uncaught `pageerror`, `0` failed local asset requests, `0px` horizontal overflow `scrollWidth <= innerWidth`) |
| **Viewports & Themes** | Desktop `1440×900` and Mobile `390×844`, across Day (Quiet Alabaster) and Night (`html[data-theme="night"]`, Warm-Lamp Night) |

---

## 2. File Layout (`tests/e2e/`)

```
tests/e2e/
├── __init__.py                  # Package marker
├── harness.py                   # Server fixtures, Playwright context/telemetry, OpenAI SSE & HTTPS proxy mocks, WCAG (alpha-guarded)/radii/transition/overlay (control + pairwise overlay-vs-overlay) JS evaluators
├── run_e2e.py                   # Unified CLI runner (--tier 1|2|3|4|all, --list, --skip-build, --base-url, --screenshots-dir, --timeout-ms [default 5000, honored without clamp], --filter, --workers, --json-out)
├── tier1_features.py            # Tier 1 — Feature Coverage (19 tests: T1_01..T1_19)
├── tier2_boundaries_design.py   # Tier 2 — Boundaries, Safety & Design Craft Gates (15 tests: T2_01..T2_15)
├── tier3_combinations.py        # Tier 3 — Cross-Feature Pairwise Combinations (6 tests: T3_01..T3_06)
└── tier4_scenarios.py           # Tier 4 — Real-World End-to-End Scenarios A–E (5 tests: T4_01..T4_05)
```

---

## 3. Exact Invocation Commands

Run all commands from `/home/antigravity/ltt2003m-hash/xiaotao-chat`:

```bash
# Syntax verification
python3 -m py_compile tests/e2e/*.py

# List all 45 registered E2E tests grouped by tier (no browser launched)
python3 tests/e2e/run_e2e.py --list

# Run each tier independently (builds dist/ first unless --skip-build is passed)
python3 tests/e2e/run_e2e.py --tier 1
python3 tests/e2e/run_e2e.py --tier 2
python3 tests/e2e/run_e2e.py --tier 3
python3 tests/e2e/run_e2e.py --tier 4

# Run all 4 tiers together with failure screenshots & JSON report
python3 tests/e2e/run_e2e.py --tier all --screenshots-dir /tmp/xiaotao_e2e_shots --json-out /tmp/xiaotao_e2e_report.json

# Skip npm run build (serve existing dist/ — useful during parallel track checks)
python3 tests/e2e/run_e2e.py --tier all --skip-build

# Run against an externally managed server URL, raise per-action timeout, filter, or serialize workers
python3 tests/e2e/run_e2e.py --tier 1 --base-url http://127.0.0.1:4173 --timeout-ms 12000 --filter T1_01 --workers 1
```

---

## 4. Runner Guarantees & Exit Codes

- **Exit Code `0`**: All selected tests `PASS` (`0 FAIL`, `0 ERROR`).
- **Exit Code `1`**: One or more tests `FAIL` (genuine requirement assertion / Playwright wait timeout on missing feature) or `ERROR` (unexpected Python exception).
- **Timeout Honoring (`--timeout-ms`)**: Defaults to `5000` ms and is applied directly to `page.set_default_timeout(self.timeout_ms)` (and `max(12000, self.timeout_ms)` for navigation) with no artificial upper clamp. `wait_for_visible(locator, timeout_ms=None)` omits `timeout` by default so Playwright inherits `page.set_default_timeout(self.timeout_ms)` while honoring explicit integer overrides.
- **Craft Evaluator Precision**:
  - `eval_wcag_cta_contrast`: Requires `a.a > 0 && b.a > 0` in `rgbClose` so unset/transparent CSS custom properties never falsely match `rgb(0, 0, 0)`. Callers audit surfaces containing solid `--accent-main`/`--danger-main` CTAs (e.g., Memory & Dreaming drawer `保存常驻记忆` in `T3_02`/`T4_01`/`T4_02`, and Shell + Settings + Memory + Plugin Dock in `T2_02`) and assert `checkedCount >= 1`.
  - `eval_mobile_stage_overlay_collisions`: Audits both `overlay-vs-control` (`stage_overlay × stage controls`) and pairwise `overlay-vs-overlay` (`overlay[i] × overlay[j]`, `i < j`, intersection area `> 4px²`) after filtering nested wrapper ancestors.
- **Signal & Process Safety**: `SIGTERM` and `KeyboardInterrupt` handlers execute guaranteed `finally` teardown (`os.killpg` on `VitePreviewServer` and `UvicornGatewayServer`, worker pool termination, `SlowSSEServer` event wake-up) leaving zero orphan `vite`, `node`, `uvicorn`, or `chromium` processes.
- **Zero External Network Flakes**: External CDN hosts (`esm.sh`, `cdn.jsdelivr.net`, `unpkg.com`, `fonts.googleapis.com`, `fonts.gstatic.com`) are cleanly aborted/isolated during tests, and LLM API endpoints are mocked via `page.route` (handling CORS `OPTIONS` `204` + OpenAI-compatible `POST` SSE streaming).
