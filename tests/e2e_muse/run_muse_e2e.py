#!/usr/bin/env python3
"""CLI runner for the 4-Tier Opaque-Box Meta Muse Alignment E2E Suite (`tests/e2e_muse/`).

Usage examples:
  python3 tests/e2e_muse/run_muse_e2e.py --list
  python3 tests/e2e_muse/run_muse_e2e.py --tier 1 --skip-build --workers 2
  python3 tests/e2e_muse/run_muse_e2e.py --tier all --skip-build --json-report /tmp/muse_e2e.json
  python3 tests/e2e_muse/run_muse_e2e.py --case M1_16 --skip-build
"""

from __future__ import annotations

import argparse
import importlib
import json
import multiprocessing
import signal
import sys
import time
import traceback
from pathlib import Path
from typing import Any

# Allow direct execution via `python3 tests/e2e_muse/run_muse_e2e.py`
_REPO_ROOT = Path(__file__).resolve().parents[2]
if str(_REPO_ROOT) not in sys.path:
    sys.path.insert(0, str(_REPO_ROOT))

from playwright.sync_api import Error as PlaywrightError, TimeoutError as PlaywrightTimeoutError  # noqa: E402

from tests.e2e_muse.harness import MuseSession, MuseTestCase, PreviewServer  # noqa: E402


def _format_one_line(text: str, max_len: int = 260) -> str:
    compact = " ".join((text or "").split())
    if len(compact) <= max_len:
        return compact
    return compact[: max_len - 3] + "..."


def discover_cases() -> list[MuseTestCase]:
    """Load all 4 Muse E2E tier modules (Tiers 1–4) unconditionally."""
    cases: list[MuseTestCase] = []
    module_names = (
        "tests.e2e_muse.tier1_features",
        "tests.e2e_muse.tier2_boundaries",
        "tests.e2e_muse.tier3_combinations",
        "tests.e2e_muse.tier4_scenarios",
    )
    for mod_name in module_names:
        mod = importlib.import_module(mod_name)
        mod_cases = getattr(mod, "CASES", None)
        if mod_cases:
            cases.extend(mod_cases)
    return cases


def filter_cases(cases: list[MuseTestCase], tier: str, pattern: str | None) -> list[MuseTestCase]:
    selected = cases
    if tier != "all":
        tier_num = int(tier)
        selected = [c for c in selected if c.tier == tier_num]
    if pattern:
        needle = pattern.strip().lower()
        selected = [
            c
            for c in selected
            if needle in c.id.lower() or needle in c.title.lower() or needle in c.group.lower()
        ]
    return selected


def _execute_single_case(session: MuseSession, tc: MuseTestCase) -> dict[str, Any]:
    session.current_test_id = tc.id
    t0 = time.monotonic()
    status = "PASS"
    message = ""
    tb_text = ""
    try:
        tc.fn(session)
    except AssertionError as exc:
        status = "FAIL"
        message = _format_one_line(str(exc) or "Assertion failed")
    except PlaywrightTimeoutError as exc:
        status = "FAIL"
        message = _format_one_line(f"Timeout waiting for expected UI behavior: {exc}")
    except PlaywrightError as exc:
        status = "FAIL"
        message = _format_one_line(f"Playwright interaction failed: {exc}")
    except Exception as exc:  # noqa: BLE001
        status = "ERROR"
        message = _format_one_line(f"{type(exc).__name__}: {exc}")
        tb_text = traceback.format_exc()

    duration_sec = round(time.monotonic() - t0, 3)
    return {
        "id": tc.id,
        "tier": tc.tier,
        "group": tc.group,
        "title": tc.title,
        "status": status,
        "duration_sec": duration_sec,
        "message": message,
        "traceback": tb_text,
    }


def _worker_main(
    case_ids: list[str],
    base_url: str,
    timeout_ms: int,
    screenshots_dir: str | None,
    out_queue: Any,
) -> None:
    """Spawned worker executing its assigned slice of cases in its own Chromium session."""
    all_by_id = {c.id: c for c in discover_cases()}
    session = MuseSession(
        base_url=base_url,
        timeout_ms=timeout_ms,
        screenshots_dir=Path(screenshots_dir) if screenshots_dir else None,
    )
    try:
        session.start()
        for cid in case_ids:
            tc = all_by_id.get(cid)
            if tc is None:
                out_queue.put(
                    {
                        "id": cid,
                        "tier": 0,
                        "group": "unknown",
                        "title": "missing",
                        "status": "ERROR",
                        "duration_sec": 0.0,
                        "message": f"Case ID `{cid}` not found in worker registry",
                        "traceback": "",
                    }
                )
                continue
            res = _execute_single_case(session, tc)
            out_queue.put(res)
    except Exception as exc:  # noqa: BLE001
        out_queue.put(
            {
                "id": "__worker__",
                "tier": 0,
                "group": "harness",
                "title": "worker_crash",
                "status": "ERROR",
                "duration_sec": 0.0,
                "message": _format_one_line(f"{type(exc).__name__}: {exc}"),
                "traceback": traceback.format_exc(),
            }
        )
    finally:
        session.close()


def _print_case_result(res: dict[str, Any]) -> None:
    badge = res["status"].ljust(5)
    line = f"  [{badge}] {res['id']} (T{res['tier']} | {res['group']}) {res['title']} [{res['duration_sec']:.2f}s]"
    print(line, flush=True)
    if res["status"] != "PASS" and res.get("message"):
        print(f"          -> {res['message']}", flush=True)
    if res["status"] == "ERROR" and res.get("traceback"):
        print(res["traceback"], flush=True)


def run_suite(args: argparse.Namespace) -> int:
    all_cases = discover_cases()
    selected = filter_cases(all_cases, args.tier, args.case)

    if args.list:
        print(f"Muse E2E Cases ({len(selected)} selected):")
        for tc in selected:
            print(f"  {tc.id:<6}  T{tc.tier}  {tc.group:<20}  {tc.title}")
        return 0

    if not selected:
        print("No matching test cases found.", file=sys.stderr)
        return 1

    # Ensure SIGTERM raises SystemExit so finally blocks tear down PreviewServer & workers cleanly
    def _handle_signal(signum: int, _frame: Any) -> None:
        raise SystemExit(128 + signum)

    signal.signal(signal.SIGTERM, _handle_signal)

    server: PreviewServer | None = None
    workers: list[multiprocessing.Process] = []
    results: list[dict[str, Any]] = []
    suite_t0 = time.monotonic()

    try:
        if args.base_url:
            base_url = args.base_url.rstrip("/")
        else:
            server = PreviewServer(repo_root=_REPO_ROOT, skip_build=args.skip_build)
            server.start()
            base_url = server.base_url

        effective_workers = max(1, min(int(args.workers), len(selected)))
        print(
            f"Running {len(selected)} Muse E2E case(s) against {base_url} "
            f"(tier={args.tier}, workers={effective_workers}, timeout={args.timeout_ms}ms)...",
            flush=True,
        )

        if effective_workers == 1:
            with MuseSession(
                base_url=base_url,
                timeout_ms=args.timeout_ms,
                screenshots_dir=Path(args.screenshots_dir) if args.screenshots_dir else None,
            ) as session:
                for tc in selected:
                    res = _execute_single_case(session, tc)
                    results.append(res)
                    _print_case_result(res)
        else:
            ctx = multiprocessing.get_context("spawn")
            out_queue = ctx.Queue()
            # Round-robin shard cases across workers for balanced latency
            shards: list[list[str]] = [[] for _ in range(effective_workers)]
            for idx, tc in enumerate(selected):
                shards[idx % effective_workers].append(tc.id)

            for shard in shards:
                if not shard:
                    continue
                proc = ctx.Process(
                    target=_worker_main,
                    args=(shard, base_url, args.timeout_ms, args.screenshots_dir, out_queue),
                )
                proc.start()
                workers.append(proc)

            expected_count = len(selected)
            received_ids: set[str] = set()
            while len(received_ids) < expected_count:
                try:
                    item = out_queue.get(timeout=0.5)
                    if item["id"] == "__worker__":
                        results.append(item)
                        _print_case_result(item)
                    else:
                        received_ids.add(item["id"])
                        results.append(item)
                        _print_case_result(item)
                except Exception:
                    # Check if all workers died unexpectedly before reporting all cases
                    alive = any(p.is_alive() for p in workers)
                    if not alive and out_queue.empty():
                        missing = [tc for tc in selected if tc.id not in received_ids]
                        for tc in missing:
                            err_item = {
                                "id": tc.id,
                                "tier": tc.tier,
                                "group": tc.group,
                                "title": tc.title,
                                "status": "ERROR",
                                "duration_sec": 0.0,
                                "message": "Worker process exited unexpectedly before completing test case",
                                "traceback": "",
                            }
                            received_ids.add(tc.id)
                            results.append(err_item)
                            _print_case_result(err_item)
                        break

            for proc in workers:
                proc.join(timeout=5.0)
    finally:
        for proc in workers:
            if proc.is_alive():
                try:
                    proc.terminate()
                    proc.join(timeout=2.0)
                except Exception:
                    pass
                if proc.is_alive():
                    try:
                        proc.kill()
                    except Exception:
                        pass
        if server is not None:
            server.stop()

    # Deterministic ordering matching selected case order
    order = {tc.id: idx for idx, tc in enumerate(selected)}
    results.sort(key=lambda r: order.get(r["id"], 999999))

    total_sec = round(time.monotonic() - suite_t0, 2)
    passed = sum(1 for r in results if r["status"] == "PASS")
    failed = sum(1 for r in results if r["status"] == "FAIL")
    errored = sum(1 for r in results if r["status"] == "ERROR")
    total = len(results)

    print("\n" + "=" * 72)
    print(
        f"MUSE E2E SUMMARY: PASSED={passed}  FAILED={failed}  ERRORED={errored}  "
        f"TOTAL={total}  DURATION={total_sec:.2f}s"
    )
    print("=" * 72, flush=True)

    if args.json_report:
        report_path = Path(args.json_report)
        report_path.parent.mkdir(parents=True, exist_ok=True)
        payload = {
            "summary": {
                "passed": passed,
                "failed": failed,
                "errored": errored,
                "total": total,
                "duration_sec": total_sec,
            },
            "results": results,
        }
        report_path.write_text(json.dumps(payload, ensure_ascii=False, indent=2), encoding="utf-8")

    if errored > 0:
        return 2
    if failed > 0 or passed == 0:
        return 1
    return 0


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        prog="run_muse_e2e.py",
        description="4-Tier Opaque-Box Meta Muse Alignment E2E Test Runner for xiaotao-chat.",
    )
    parser.add_argument(
        "--tier",
        choices=("1", "2", "3", "4", "all"),
        default="all",
        help="Tier to run (1, 2, 3, 4, or all; default: all)",
    )
    parser.add_argument(
        "--base-url",
        default=None,
        help="Target already-running app URL (if omitted, starts Vite preview on an allocated free port)",
    )
    parser.add_argument(
        "--skip-build",
        action="store_true",
        help="Skip `npm run build` and serve existing `dist/`",
    )
    parser.add_argument(
        "--list",
        action="store_true",
        help="List selected test cases (ID, tier, group, title) and exit 0",
    )
    parser.add_argument(
        "--case",
        "--filter",
        dest="case",
        default=None,
        help="Filter cases by case ID, group, or title substring (case-insensitive)",
    )
    parser.add_argument(
        "--timeout-ms",
        type=int,
        default=12000,
        help="Default Playwright action/wait timeout in milliseconds (default: 12000)",
    )
    parser.add_argument(
        "--workers",
        type=int,
        default=2,
        help="Parallel browser worker processes using spawn (default: 2)",
    )
    parser.add_argument(
        "--screenshots-dir",
        default=None,
        help="Optional directory for saving failure screenshots and M4_06 art-director frames",
    )
    parser.add_argument(
        "--json-report",
        default=None,
        help="Optional path to write structured JSON results report",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    parser = build_parser()
    args = parser.parse_args(argv)
    return run_suite(args)


if __name__ == "__main__":
    sys.exit(main())
