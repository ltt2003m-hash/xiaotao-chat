#!/usr/bin/env python3
"""Unified CLI runner for xiaotao-chat opaque-box 4-tier E2E test suite.

Usage:
  python3 tests/e2e/run_e2e.py --list
  python3 tests/e2e/run_e2e.py --tier 1|2|3|4|all [--skip-build] [--base-url URL]
      [--screenshots-dir DIR] [--timeout-ms MS] [--filter SUBSTR] [--json-out PATH]
"""

from __future__ import annotations

import argparse
import json
import multiprocessing
import queue as queue_mod
import signal
import sys
import time
import traceback
from pathlib import Path
from typing import Any

# Ensure repo root is importable when invoked as `python3 tests/e2e/run_e2e.py`
REPO_ROOT = Path(__file__).resolve().parents[2]
if str(REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(REPO_ROOT))

from playwright.sync_api import Error as PlaywrightError
from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

from tests.e2e.harness import E2ESession, TestCase, UvicornGatewayServer, VitePreviewServer
from tests.e2e.tier1_features import TIER1_TESTS
from tests.e2e.tier2_boundaries_design import TIER2_TESTS
from tests.e2e.tier3_combinations import TIER3_TESTS
from tests.e2e.tier4_scenarios import TIER4_TESTS

ALL_TIERS: dict[int, list[TestCase]] = {
    1: TIER1_TESTS,
    2: TIER2_TESTS,
    3: TIER3_TESTS,
    4: TIER4_TESTS,
}

TEST_BY_ID: dict[str, TestCase] = {
    tc.id: tc for tier_list in ALL_TIERS.values() for tc in tier_list
}

TIER_NAMES: dict[int, str] = {
    1: "Tier 1 — Feature Coverage",
    2: "Tier 2 — Boundaries, Safety & Design Craft Gates",
    3: "Tier 3 — Cross-Feature Pairwise Combinations",
    4: "Tier 4 — Real-World End-to-End Scenarios",
}


def build_arg_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Run xiaotao-chat opaque-box 4-tier Playwright E2E test suite."
    )
    parser.add_argument(
        "--tier",
        choices=["1", "2", "3", "4", "all"],
        help="Tier to execute (required unless --list is passed).",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="List all registered E2E test cases grouped by tier and exit 0.",
    )
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="Skip `npm run build` and serve existing `dist/` via vite preview.",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="Target an already-running preview URL instead of launching vite preview.",
    )
    parser.add_argument(
        "--screenshots-dir",
        default=None,
        help="Optional directory to save failure screenshots.",
    )
    parser.add_argument(
        "--timeout-ms",
        type=int,
        default=5000,
        help="Default per-action Playwright timeout in milliseconds (default: 5000).",
    )
    parser.add_argument(
        "--filter",
        dest="filter_substr",
        default=None,
        help="Run only tests whose ID or name contains SUBSTR (case-insensitive).",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=2,
        help="Number of isolated browser worker processes (default: 2; use 1 for serial).",
    )
    parser.add_argument(
        "--json-out",
        "--json-report",
        dest="json_out",
        default=None,
        help="Optional path to write a structured JSON test report.",
    )
    return parser


def select_tests(tier_arg: str | None, filter_substr: str | None) -> list[TestCase]:
    if tier_arg is None or tier_arg == "all":
        selected = [tc for t in (1, 2, 3, 4) for tc in ALL_TIERS[t]]
    else:
        selected = list(ALL_TIERS[int(tier_arg)])
    if filter_substr:
        needle = filter_substr.lower()
        selected = [
            tc for tc in selected if needle in tc.id.lower() or needle in tc.name.lower()
        ]
    return selected


def print_test_list(tests: list[TestCase]) -> None:
    by_tier: dict[int, list[TestCase]] = {1: [], 2: [], 3: [], 4: []}
    for tc in tests:
        by_tier[tc.tier].append(tc)
    total = 0
    for tier in (1, 2, 3, 4):
        items = by_tier[tier]
        if not items:
            continue
        print(f"\n=== {TIER_NAMES[tier]} ({len(items)}) ===")
        for tc in items:
            gw_tag = " [gateway]" if tc.needs_gateway else ""
            print(f"  {tc.id:<6} [{tc.milestone:<8} | {tc.expected_baseline:<22}] {tc.name}{gw_tag}")
            total += 1
    print(f"\nTotal registered tests: {total}")


def format_one_line(text: str, max_len: int = 240) -> str:
    compact = " ".join(str(text).splitlines()).strip()
    if len(compact) > max_len:
        return compact[: max_len - 3] + "..."
    return compact


def _run_single_test(session: E2ESession, tc: TestCase) -> dict[str, Any]:
    session.current_test_id = tc.id
    session.last_screenshot_path = None
    t0 = time.monotonic()
    status = "PASS"
    message = ""

    try:
        tc.fn(session)
    except AssertionError as exc:
        status = "FAIL"
        message = format_one_line(str(exc) or "Assertion failed")
    except PlaywrightTimeoutError as exc:
        status = "FAIL"
        message = format_one_line(f"Timeout waiting for expected UI behavior: {exc}")
    except PlaywrightError as exc:
        status = "FAIL"
        message = format_one_line(f"Playwright interaction failed: {exc}")
    except Exception as exc:  # noqa: BLE001
        status = "ERROR"
        message = format_one_line(f"{type(exc).__name__}: {exc}")
        traceback.print_exc()

    dur_ms = int((time.monotonic() - t0) * 1000)
    return {
        "id": tc.id,
        "tier": tc.tier,
        "name": tc.name,
        "milestone": tc.milestone,
        "expected_baseline": tc.expected_baseline,
        "status": status,
        "duration_ms": dur_ms,
        "message": message,
        "screenshot": session.last_screenshot_path,
    }


def _print_result_line(row: dict[str, Any]) -> None:
    detail = f" — {row['message']}" if row["message"] else ""
    shot_note = f" [shot: {row['screenshot']}]" if row["screenshot"] else ""
    print(
        f"  [{row['status']:<5}] {row['id']} ({row['duration_ms']:>5}ms) {row['name']}{detail}{shot_note}",
        flush=True,
    )


def _worker_loop(
    task_queue: Any,
    result_queue: Any,
    base_url: str,
    timeout_ms: int,
    screenshots_dir: str | None,
    gateway_base_url: str | None,
    gateway_ws_url: str | None,
) -> None:
    signal.signal(signal.SIGTERM, _handle_sigterm)
    session = E2ESession(
        base_url=base_url,
        timeout_ms=timeout_ms,
        screenshots_dir=Path(screenshots_dir) if screenshots_dir else None,
        repo_root=REPO_ROOT,
        gateway_base_url=gateway_base_url,
        gateway_ws_url=gateway_ws_url,
    )
    try:
        session.start()
        while True:
            try:
                test_id = task_queue.get_nowait()
            except queue_mod.Empty:
                break
            tc = TEST_BY_ID[test_id]
            row = _run_single_test(session, tc)
            result_queue.put(row)
    finally:
        session.close()


def execute_suite(
    tests: list[TestCase],
    *,
    skip_build: bool,
    base_url: str | None,
    screenshots_dir: str | None,
    timeout_ms: int,
    workers: int = 2,
) -> tuple[list[dict[str, Any]], float]:
    results: list[dict[str, Any]] = []
    suite_start = time.monotonic()

    preview_ctx: VitePreviewServer | None = None
    gateway_ctx: UvicornGatewayServer | None = None
    session: E2ESession | None = None
    procs: list[Any] = []

    try:
        if base_url:
            resolved_base_url = base_url.rstrip("/")
        else:
            preview_ctx = VitePreviewServer(repo_root=REPO_ROOT, skip_build=skip_build)
            preview_ctx.__enter__()
            resolved_base_url = preview_ctx.base_url

        if any(tc.needs_gateway for tc in tests):
            gateway_ctx = UvicornGatewayServer(repo_root=REPO_ROOT)
            gateway_ctx.__enter__()

        effective_workers = max(1, min(workers, len(tests)))
        if effective_workers == 1 or len(tests) <= 2:
            session = E2ESession(
                base_url=resolved_base_url,
                timeout_ms=timeout_ms,
                screenshots_dir=Path(screenshots_dir) if screenshots_dir else None,
                repo_root=REPO_ROOT,
                gateway_base_url=gateway_ctx.base_url if gateway_ctx else None,
                gateway_ws_url=gateway_ctx.ws_url if gateway_ctx else None,
            )
            session.start()
            current_tier = None
            for tc in tests:
                if tc.tier != current_tier:
                    current_tier = tc.tier
                    print(f"\n--- {TIER_NAMES[current_tier]} ---", flush=True)
                row = _run_single_test(session, tc)
                results.append(row)
                _print_result_line(row)
        else:
            ctx = multiprocessing.get_context("spawn")
            task_queue = ctx.Queue()
            result_queue = ctx.Queue()
            for tc in tests:
                task_queue.put(tc.id)

            for _ in range(effective_workers):
                proc = ctx.Process(
                    target=_worker_loop,
                    args=(
                        task_queue,
                        result_queue,
                        resolved_base_url,
                        timeout_ms,
                        screenshots_dir,
                        gateway_ctx.base_url if gateway_ctx else None,
                        gateway_ctx.ws_url if gateway_ctx else None,
                    ),
                )
                proc.start()
                procs.append(proc)

            collected_by_id: dict[str, dict[str, Any]] = {}
            while len(collected_by_id) < len(tests):
                try:
                    row = result_queue.get(timeout=0.5)
                    collected_by_id[row["id"]] = row
                    _print_result_line(row)
                except queue_mod.Empty:
                    if all(not p.is_alive() for p in procs):
                        break

            for p in procs:
                p.join(timeout=5.0)

            for tc in tests:
                if tc.id in collected_by_id:
                    results.append(collected_by_id[tc.id])
                else:
                    results.append(
                        {
                            "id": tc.id,
                            "tier": tc.tier,
                            "name": tc.name,
                            "milestone": tc.milestone,
                            "expected_baseline": tc.expected_baseline,
                            "status": "ERROR",
                            "duration_ms": 0,
                            "message": "Worker process exited before reporting test result",
                            "screenshot": None,
                        }
                    )
    finally:
        for p in procs:
            if p.is_alive():
                try:
                    p.terminate()
                except Exception:
                    pass
        for p in procs:
            try:
                p.join(timeout=2.0)
                if p.is_alive():
                    p.kill()
                    p.join(timeout=1.0)
            except Exception:
                pass
        if session is not None:
            session.close()
        if gateway_ctx is not None:
            gateway_ctx.__exit__(None, None, None)
        if preview_ctx is not None:
            preview_ctx.__exit__(None, None, None)

    return results, time.monotonic() - suite_start


def _handle_sigterm(signum: int, _frame: Any) -> None:
    raise SystemExit(128 + signum)


def main(argv: list[str] | None = None) -> int:
    signal.signal(signal.SIGTERM, _handle_sigterm)
    parser = build_arg_parser()
    args = parser.parse_args(argv)

    if args.list:
        tests = select_tests(args.tier, args.filter_substr)
        print_test_list(tests)
        return 0

    if not args.tier:
        parser.error("--tier is required unless --list is specified")

    tests = select_tests(args.tier, args.filter_substr)
    if not tests:
        print("No tests matched the given --tier / --filter criteria.", file=sys.stderr)
        return 1

    results, total_sec = execute_suite(
        tests,
        skip_build=args.skip_build,
        base_url=args.base_url,
        screenshots_dir=args.screenshots_dir,
        timeout_ms=args.timeout_ms,
        workers=args.workers,
    )

    passed = sum(1 for r in results if r["status"] == "PASS")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    errored = sum(1 for r in results if r["status"] == "ERROR")

    print("\n================ E2E SUMMARY ================")
    for tier in (1, 2, 3, 4):
        tier_rows = [r for r in results if r["tier"] == tier]
        if not tier_rows:
            continue
        tp = sum(1 for r in tier_rows if r["status"] == "PASS")
        tf = sum(1 for r in tier_rows if r["status"] == "FAIL")
        te = sum(1 for r in tier_rows if r["status"] == "ERROR")
        print(f"  Tier {tier}: {tp} PASS / {tf} FAIL / {te} ERROR (total {len(tier_rows)})")
    print(f"  TOTAL : {passed} PASS / {failed} FAIL / {errored} ERROR in {total_sec:.1f}s")
    print("=============================================")

    if args.json_out:
        out_path = Path(args.json_out)
        out_path.parent.mkdir(parents=True, exist_ok=True)
        out_path.write_text(
            json.dumps(
                {
                    "summary": {
                        "total": len(results),
                        "passed": passed,
                        "failed": failed,
                        "errored": errored,
                        "duration_sec": round(total_sec, 2),
                    },
                    "results": results,
                },
                ensure_ascii=False,
                indent=2,
            ),
            encoding="utf-8",
        )

    return 0 if (failed == 0 and errored == 0 and passed > 0) else 1


if __name__ == "__main__":
    raise SystemExit(main())
