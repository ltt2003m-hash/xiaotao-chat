"""Shared opaque-box Playwright, server lifecycle, mock, and craft-audit harness."""

from __future__ import annotations

import base64
import contextlib
import http.server
import json
import os
import re
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import zlib
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterator

from playwright.sync_api import (
    Browser,
    BrowserContext,
    Locator,
    Page,
    Route,
    TimeoutError as PlaywrightTimeoutError,
    sync_playwright,
)

REPO_ROOT = Path(__file__).resolve().parents[2]
DESKTOP_VIEWPORT = {"width": 1440, "height": 900}
MOBILE_VIEWPORT = {"width": 390, "height": 844}
CHROMIUM_LAUNCH_ARGS = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
    "--enable-webgl",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
]
CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "POST, GET, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
}
EXTERNAL_CDN_HOSTS = (
    "esm.sh",
    "cdn.jsdelivr.net",
    "unpkg.com",
    "fonts.googleapis.com",
    "fonts.gstatic.com",
)


@dataclass
class TestCase:
    id: str
    tier: int
    name: str
    milestone: str
    expected_baseline: str
    fn: Callable[["E2ESession"], None]
    needs_gateway: bool = False


def allocate_free_port(host: str = "127.0.0.1") -> int:
    """Bind an ephemeral TCP port on host and return the free port number."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def terminate_process_group(
    proc: subprocess.Popen[Any] | None, grace_sec: float = 3.0
) -> None:
    """Terminate an entire subprocess group so zero orphan child processes remain."""
    if proc is None:
        return
    try:
        pgid = os.getpgid(proc.pid)
    except ProcessLookupError:
        return
    try:
        os.killpg(pgid, signal.SIGTERM)
    except ProcessLookupError:
        return
    try:
        proc.wait(timeout=grace_sec)
    except subprocess.TimeoutExpired:
        try:
            os.killpg(pgid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        try:
            proc.wait(timeout=2.0)
        except subprocess.TimeoutExpired:
            pass
    finally_streams = (proc.stdout, proc.stderr)
    for stream in finally_streams:
        if stream is not None:
            try:
                stream.close()
            except Exception:
                pass


def _poll_http_ready(
    url: str,
    proc: subprocess.Popen[Any],
    label: str,
    timeout_sec: float = 20.0,
) -> None:
    deadline = time.monotonic() + timeout_sec
    last_err = ""
    while time.monotonic() < deadline:
        if proc.poll() is not None:
            stderr_text = ""
            if proc.stderr is not None:
                try:
                    stderr_text = proc.stderr.read().decode("utf-8", errors="replace")
                except Exception:
                    stderr_text = ""
            raise RuntimeError(
                f"{label} exited early with code {proc.returncode}: {stderr_text[:600]}"
            )
        try:
            with urllib.request.urlopen(url, timeout=1.0) as resp:
                if 200 <= resp.status < 400:
                    return
        except Exception as exc:  # noqa: BLE001
            last_err = str(exc)
        time.sleep(0.15)
    raise RuntimeError(f"{label} did not become ready at {url} within {timeout_sec}s ({last_err})")


class VitePreviewServer:
    """Context manager managing `npx vite preview` on a dynamically allocated free port."""

    def __init__(
        self,
        repo_root: Path = REPO_ROOT,
        port: int | None = None,
        skip_build: bool = False,
    ) -> None:
        self.repo_root = Path(repo_root)
        self.port = port or allocate_free_port()
        self.skip_build = skip_build
        self.proc: subprocess.Popen[bytes] | None = None
        self.base_url = f"http://127.0.0.1:{self.port}"

    def __enter__(self) -> "VitePreviewServer":
        if not self.skip_build:
            res = subprocess.run(
                ["npm", "run", "build"],
                cwd=str(self.repo_root),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                check=False,
            )
            if res.returncode != 0:
                raise RuntimeError(f"`npm run build` failed ({res.returncode}):\n{res.stdout[-1200:]}")
        dist_index = self.repo_root / "dist" / "index.html"
        if not dist_index.exists():
            raise RuntimeError(f"dist/index.html not found at {dist_index} (run build or omit --skip-build)")

        cmd = [
            "npx",
            "vite",
            "preview",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "--strictPort",
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(self.repo_root),
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        try:
            _poll_http_ready(f"{self.base_url}/", self.proc, "VitePreviewServer", timeout_sec=20.0)
        except Exception:
            terminate_process_group(self.proc)
            self.proc = None
            raise
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        terminate_process_group(self.proc)
        self.proc = None


class UvicornGatewayServer:
    """Context manager for an ephemeral local FastAPI gateway (`server.app:app`) in mock mode."""

    def __init__(self, repo_root: Path = REPO_ROOT, port: int | None = None) -> None:
        self.repo_root = Path(repo_root)
        self.port = port or allocate_free_port()
        self.proc: subprocess.Popen[bytes] | None = None
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.ws_url = f"ws://127.0.0.1:{self.port}/ws/chat"

    def __enter__(self) -> "UvicornGatewayServer":
        env = os.environ.copy()
        env.update(
            {
                "XIAOTAO_LLM_PROVIDER": "mock",
                "XIAOTAO_TTS_PROVIDER": "mock",
                "XIAOTAO_ASR_PROVIDER": "none",
                "XIAOTAO_MOCK_DELAY_MS": "2",
                "XIAOTAO_MOCK_TTS_DELAY_MS": "1",
            }
        )
        cmd = [
            sys.executable,
            "-m",
            "uvicorn",
            "server.app:app",
            "--host",
            "127.0.0.1",
            "--port",
            str(self.port),
            "--ws",
            "wsproto",
            "--log-level",
            "warning",
        ]
        self.proc = subprocess.Popen(
            cmd,
            cwd=str(self.repo_root),
            env=env,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        try:
            _poll_http_ready(
                f"{self.base_url}/health", self.proc, "UvicornGatewayServer", timeout_sec=20.0
            )
        except Exception:
            terminate_process_group(self.proc)
            self.proc = None
            raise
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        terminate_process_group(self.proc)
        self.proc = None


class SlowSSEServer:
    """Local streaming HTTP server emitting real chunked SSE deltas for barge-in tests."""

    def __init__(self, chunks: list[str], interval_sec: float = 0.25) -> None:
        self.port = allocate_free_port()
        self.chunks = chunks
        self.interval_sec = interval_sec
        self.base_url = f"http://127.0.0.1:{self.port}"
        self.received_requests: list[dict[str, Any]] = []
        self.aborted_early = False
        self._httpd: http.server.ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None
        self._stop_event = threading.Event()

    def __enter__(self) -> "SlowSSEServer":
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def do_OPTIONS(self) -> None:  # noqa: N802
                self.send_response(204)
                for k, v in CORS_HEADERS.items():
                    self.send_header(k, v)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    parsed = json.loads(raw.decode("utf-8"))
                except Exception:
                    parsed = {}
                parent.received_requests.append({"path": self.path, "body": parsed})

                self.send_response(200)
                for k, v in CORS_HEADERS.items():
                    self.send_header(k, v)
                self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Connection", "close")
                self.end_headers()

                try:
                    role_chunk = (
                        f'data: {json.dumps({"id": "chatcmpl-slow", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]})}\n\n'
                    ).encode("utf-8")
                    self.wfile.write(role_chunk)
                    self.wfile.flush()
                    for idx, text in enumerate(parent.chunks):
                        payload = (
                            f'data: {json.dumps({"id": "chatcmpl-slow", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}]}, ensure_ascii=False)}\n\n'
                        ).encode("utf-8")
                        self.wfile.write(payload)
                        self.wfile.flush()
                        if idx < len(parent.chunks) - 1:
                            if parent._stop_event.wait(parent.interval_sec):
                                parent.aborted_early = True
                                return
                    done_chunk = (
                        f'data: {json.dumps({"id": "chatcmpl-slow", "object": "chat.completion.chunk", "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]})}\n\ndata: [DONE]\n\n'
                    ).encode("utf-8")
                    self.wfile.write(done_chunk)
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    parent.aborted_early = True

        class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
            allow_reuse_address = True
            daemon_threads = True

        self._stop_event.clear()
        self._httpd = ReusableThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self._stop_event.set()
        if self._httpd is not None:
            try:
                self._httpd.shutdown()
            finally:
                self._httpd.server_close()
                self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None


@dataclass
class PageTelemetry:
    local_origins: list[str]
    console_errors: list[str] = field(default_factory=list)
    page_errors: list[str] = field(default_factory=list)
    failed_local_requests: list[str] = field(default_factory=list)
    http_error_responses: list[str] = field(default_factory=list)
    allow_console_substrings: list[str] = field(default_factory=list)
    allow_failed_request_substrings: list[str] = field(default_factory=list)

    def attach(self, page: Page) -> None:
        def on_console(msg: Any) -> None:
            if msg.type == "error":
                text = msg.text or ""
                if any(sub in text for sub in self.allow_console_substrings):
                    return
                self.console_errors.append(text)

        def on_pageerror(err: Any) -> None:
            self.page_errors.append(str(err))

        def on_requestfailed(req: Any) -> None:
            url = req.url or ""
            if not any(url.startswith(origin) for origin in self.local_origins):
                return
            if any(sub in url for sub in self.allow_failed_request_substrings):
                return
            failure = req.failure
            self.failed_local_requests.append(f"{req.method} {url} ({failure})")

        def on_response(resp: Any) -> None:
            url = resp.url or ""
            if resp.status >= 400 and any(url.startswith(origin) for origin in self.local_origins):
                if any(sub in url for sub in self.allow_failed_request_substrings):
                    return
                self.http_error_responses.append(f"HTTP {resp.status} {url}")

        page.on("console", on_console)
        page.on("pageerror", on_pageerror)
        page.on("requestfailed", on_requestfailed)
        page.on("response", on_response)


def assert_clean_page(
    page: Page,
    telemetry: PageTelemetry,
    label: str = "page",
    check_overflow: bool = True,
) -> None:
    """Assert zero console errors, page errors, failed local assets, and 0px horizontal overflow."""
    problems: list[str] = []
    if telemetry.console_errors:
        problems.append(f"console.error({len(telemetry.console_errors)}): {telemetry.console_errors[:3]}")
    if telemetry.page_errors:
        problems.append(f"pageerror({len(telemetry.page_errors)}): {telemetry.page_errors[:3]}")
    if telemetry.failed_local_requests:
        problems.append(
            f"failed_local_requests({len(telemetry.failed_local_requests)}): {telemetry.failed_local_requests[:3]}"
        )
    if telemetry.http_error_responses:
        problems.append(
            f"http_error_responses({len(telemetry.http_error_responses)}): {telemetry.http_error_responses[:3]}"
        )
    if check_overflow:
        overflow = page.evaluate(
            "() => ({ scrollWidth: document.documentElement.scrollWidth, innerWidth: window.innerWidth })"
        )
        if overflow["scrollWidth"] > overflow["innerWidth"]:
            problems.append(
                f"horizontal overflow: scrollWidth={overflow['scrollWidth']} > innerWidth={overflow['innerWidth']}"
            )
    if problems:
        raise AssertionError(f"[{label}] page cleanliness violation: " + "; ".join(problems))


def format_sse_chunks(chunks: list[str], model: str = "mock-model") -> str:
    """Format text chunks as an OpenAI-compatible SSE stream."""
    lines = [
        f'data: {json.dumps({"id": "chatcmpl-e2e", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}]}, ensure_ascii=False)}\n\n'
    ]
    for text in chunks:
        lines.append(
            f'data: {json.dumps({"id": "chatcmpl-e2e", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}]}, ensure_ascii=False)}\n\n'
        )
    lines.append(
        f'data: {json.dumps({"id": "chatcmpl-e2e", "object": "chat.completion.chunk", "model": model, "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}, ensure_ascii=False)}\n\n'
    )
    lines.append("data: [DONE]\n\n")
    return "".join(lines)


def install_openai_sse_mock(
    page: Page,
    url_pattern: str = "**/chat/completions*",
    responder: Callable[[dict[str, Any]], Any] | None = None,
) -> list[dict[str, Any]]:
    """Intercept OpenAI-compatible chat/completions endpoints (CORS OPTIONS + POST SSE)."""
    captured: list[dict[str, Any]] = []

    def handler(route: Route) -> None:
        req = route.request
        if req.method.upper() == "OPTIONS":
            route.fulfill(status=204, headers=CORS_HEADERS, body="")
            return
        try:
            body_json = req.post_data_json
        except Exception:
            body_json = None
        record = {
            "url": req.url,
            "method": req.method,
            "headers": {k.lower(): v for k, v in req.headers.items()},
            "body": body_json,
        }
        captured.append(record)

        result = responder(record) if responder else ["收到啦，我在这里陪你。"]
        if isinstance(result, dict):
            status = int(result.get("status", 200))
            extra_headers = dict(result.get("headers") or {})
            headers = {**CORS_HEADERS, **extra_headers}
            if "json" in result:
                headers.setdefault("Content-Type", "application/json; charset=utf-8")
                route.fulfill(
                    status=status,
                    headers=headers,
                    body=json.dumps(result["json"], ensure_ascii=False),
                )
                return
            if "body" in result:
                route.fulfill(status=status, headers=headers, body=result["body"])
                return
            chunks = result.get("chunks", ["收到啦。"])
            model = str(result.get("model") or (body_json or {}).get("model") or "mock-model")
            headers.setdefault("Content-Type", "text/event-stream; charset=utf-8")
            headers.setdefault("Cache-Control", "no-cache")
            route.fulfill(status=status, headers=headers, body=format_sse_chunks(chunks, model=model))
            return

        if isinstance(result, str):
            chunks = [result]
        else:
            chunks = list(result)
        model = str((body_json or {}).get("model") or "mock-model")
        headers = {
            **CORS_HEADERS,
            "Content-Type": "text/event-stream; charset=utf-8",
            "Cache-Control": "no-cache",
        }
        route.fulfill(status=200, headers=headers, body=format_sse_chunks(chunks, model=model))

    page.route(url_pattern, handler)
    return captured


def install_https_proxy(
    page: Page,
    local_base_url: str,
    https_origin: str = "https://xiaotao-e2e.local",
) -> None:
    """Proxy live local preview assets onto a genuine https:// origin in Playwright."""
    local_base = local_base_url.rstrip("/")

    def proxy_handler(route: Route) -> None:
        parsed = urllib.parse.urlparse(route.request.url)
        target = f"{local_base}{parsed.path or '/'}"
        if parsed.query:
            target += f"?{parsed.query}"
        try:
            with urllib.request.urlopen(target, timeout=10) as resp:
                body = resp.read()
                ctype = resp.headers.get("Content-Type", "application/octet-stream")
                route.fulfill(status=resp.status, body=body, content_type=ctype)
        except urllib.error.HTTPError as exc:
            route.fulfill(status=exc.code, body=exc.read())

    page.route(f"{https_origin}/**", proxy_handler)


def make_synthetic_png(width: int = 200, height: int = 200) -> bytes:
    """Generate a valid high-variance RGBA PNG in pure Python stdlib (zero Pillow dependency)."""
    raw_rows = bytearray()
    cx, cy = width / 2.0, height / 2.0
    for y in range(height):
        raw_rows.append(0)  # PNG filter type 0 (None)
        for x in range(width):
            dx = (x - cx) / max(1.0, width * 0.5)
            dy = (y - cy) / max(1.0, height * 0.5)
            dist = (dx * dx + dy * dy) ** 0.5
            if dist < 0.45:
                # Warm portrait face ellipse
                r = int(236 - 20 * dist)
                g = int(202 - 28 * dist)
                b = int(178 - 22 * dist)
                # Subtle dark eye/mouth landmarks for visual realism
                if (abs(dx + 0.14) < 0.04 and abs(dy + 0.08) < 0.03) or (
                    abs(dx - 0.14) < 0.04 and abs(dy + 0.08) < 0.03
                ):
                    r, g, b = 36, 40, 46
                elif abs(dx) < 0.09 and abs(dy - 0.14) < 0.025:
                    r, g, b = 186, 98, 92
            else:
                # Quiet alabaster + soft celadon backdrop gradient
                r = int(232 - 36 * (x / max(1, width)))
                g = int(236 - 24 * (y / max(1, height)))
                b = int(228 - 28 * ((x + y) / max(1, width + height)))
            raw_rows.extend((r & 255, g & 255, b & 255, 255))

    def png_chunk(chunk_type: bytes, data: bytes) -> bytes:
        crc = zlib.crc32(chunk_type + data) & 0xFFFFFFFF
        return struct.pack(">I", len(data)) + chunk_type + data + struct.pack(">I", crc)

    ihdr = struct.pack(">IIBBBBB", width, height, 8, 6, 0, 0, 0)
    idat = zlib.compress(bytes(raw_rows), level=6)
    return (
        b"\x89PNG\r\n\x1a\n"
        + png_chunk(b"IHDR", ihdr)
        + png_chunk(b"IDAT", idat)
        + png_chunk(b"IEND", b"")
    )


def make_sillytavern_card_v2(
    name: str = "苏晚",
    subtitle: str = "深夜电台主理人 · 温和笃定",
    description: str = "苏晚是一位声音温和的深夜电台主理人，擅长倾听和陪伴，说话简洁克制。",
    first_mes: str = "晚上好，耳机里的雨声刚好，今天想聊点什么？",
    personality: str = "温和、细腻、有分寸感",
) -> dict[str, Any]:
    """Construct a valid SillyTavern Character Card v2 JSON fixture."""
    return {
        "spec": "chara_card_v2",
        "spec_version": "2.0",
        "data": {
            "name": name,
            "description": description,
            "personality": personality,
            "scenario": "夜晚安静的居室电台角落",
            "first_mes": first_mes,
            "mes_example": "",
            "creator_notes": subtitle,
            "system_prompt": f"你是{name}，{subtitle}。{description}",
            "tags": ["companion", "e2e-fixture"],
            "extensions": {
                "xiaotao_companion": {
                    "subtitle": subtitle,
                    "userCallName": "你",
                }
            },
        },
    }


def http_json_get(
    url: str, headers: dict[str, str] | None = None, timeout: float = 10.0
) -> tuple[int, dict[str, str], Any, str]:
    req = urllib.request.Request(url, headers=headers or {}, method="GET")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, {k.lower(): v for k, v in resp.headers.items()}, json.loads(raw), raw


def http_json_post(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, str], Any, str]:
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=req_headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, {k.lower(): v for k, v in resp.headers.items()}, json.loads(raw), raw


def http_sse_post(
    url: str,
    payload: dict[str, Any],
    headers: dict[str, str] | None = None,
    timeout: float = 15.0,
) -> tuple[int, dict[str, str], str]:
    req_headers = {"Content-Type": "application/json", **(headers or {})}
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=req_headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        raw = resp.read().decode("utf-8")
        return resp.status, {k.lower(): v for k, v in resp.headers.items()}, raw


# ---------------------------------------------------------------------------
# Design Craft & Visual Verification JS Evaluators (Explorer 3 §4)
# ---------------------------------------------------------------------------

def eval_wcag_cta_contrast(page: Page) -> dict[str, Any]:
    """Audit WCAG 2.1 AA (>= 4.5:1) contrast on all visible primary/danger CTA buttons."""
    return page.evaluate(
        """() => {
  const parseRgba = (str) => {
    const m = (str || '').match(/rgba?\\(\\s*([\\d.]+)\\s*,\\s*([\\d.]+)\\s*,\\s*([\\d.]+)(?:\\s*[,/]\\s*([\\d.]+))?\\s*\\)/i);
    if (!m) return { r: 0, g: 0, b: 0, a: 0 };
    return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
  };
  const compositeOver = (fg, bg) => {
    const a = fg.a + bg.a * (1 - fg.a);
    if (a === 0) return { r: 255, g: 255, b: 255, a: 1 };
    return {
      r: (fg.r * fg.a + bg.r * bg.a * (1 - fg.a)) / a,
      g: (fg.g * fg.a + bg.g * bg.a * (1 - fg.a)) / a,
      b: (fg.b * fg.a + bg.b * bg.a * (1 - fg.a)) / a,
      a
    };
  };
  const getEffectiveBg = (el) => {
    const chain = [];
    let cur = el;
    while (cur && cur.nodeType === 1) {
      const bg = parseRgba(getComputedStyle(cur).backgroundColor);
      if (bg.a > 0) chain.push(bg);
      if (bg.a >= 0.999) break;
      cur = cur.parentElement;
    }
    let acc = { r: 255, g: 255, b: 255, a: 1 };
    for (let i = chain.length - 1; i >= 0; i--) {
      acc = compositeOver(chain[i], acc);
    }
    return acc;
  };
  const relLum = ({ r, g, b }) => {
    const lin = [r, g, b].map((c) => {
      const s = c / 255;
      return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
    });
    return 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  };
  const contrastRatio = (c1, c2) => {
    const l1 = relLum(c1);
    const l2 = relLum(c2);
    return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
  };

  const probe = document.createElement('div');
  probe.style.display = 'none';
  document.body.appendChild(probe);
  const resolveToken = (varName) => {
    probe.style.backgroundColor = 'transparent';
    probe.style.backgroundColor = `var(${varName})`;
    return parseRgba(getComputedStyle(probe).backgroundColor);
  };
  const accentRgb = resolveToken('--accent-main');
  const dangerRgb = resolveToken('--danger-main');
  probe.remove();

  const rgbClose = (a, b) =>
    a.a > 0 &&
    b.a > 0 &&
    Math.abs(a.r - b.r) <= 14 &&
    Math.abs(a.g - b.g) <= 14 &&
    Math.abs(a.b - b.b) <= 14;

  const violations = [];
  const checked = [];
  for (const btn of document.querySelectorAll('button, a[role="button"], [type="submit"]')) {
    const rect = btn.getBoundingClientRect();
    const cs = getComputedStyle(btn);
    if (rect.width < 8 || rect.height < 8 || cs.visibility === 'hidden' || cs.display === 'none' || Number(cs.opacity) < 0.5) continue;
    if (btn.disabled) continue;

    const ownBg = parseRgba(cs.backgroundColor);
    const isSolidCta = ownBg.a >= 0.85 && (rgbClose(ownBg, accentRgb) || rgbClose(ownBg, dangerRgb));
    if (!isSolidCta) continue;

    const effBg = getEffectiveBg(btn);
    const rawFg = parseRgba(cs.color);
    const effFg = rawFg.a < 1 ? compositeOver(rawFg, effBg) : rawFg;
    const ratio = Number(contrastRatio(effFg, effBg).toFixed(2));
    const entry = {
      text: (btn.innerText || btn.getAttribute('aria-label') || '').trim().slice(0, 40),
      fg: cs.color,
      bg: cs.backgroundColor,
      ratio
    };
    checked.push(entry);
    if (ratio < 4.5) violations.push(entry);
  }
  return { theme: document.documentElement.getAttribute('data-theme') || 'day', checkedCount: checked.length, checked, violations };
}"""
    )


def eval_transition_all_violations(page: Page) -> dict[str, Any]:
    """Walk document.styleSheets recursively and duration-gated computed transitionProperty."""
    return page.evaluate(
        """() => {
  const sheetViolations = [];
  const inspectRuleList = (rules, href) => {
    for (const rule of rules) {
      if (rule.style) {
        const tp = (rule.style.getPropertyValue('transition-property') || '').trim().toLowerCase();
        const tr = (rule.style.getPropertyValue('transition') || '').trim().toLowerCase();
        const hasAllProp = tp.split(',').map((s) => s.trim()).includes('all');
        const hasAllShorthand = /(^|,|\\s)all(\\s|,|$)/.test(tr) && !tr.startsWith('none');
        if (hasAllProp || hasAllShorthand) {
          sheetViolations.push({ href, selector: rule.selectorText || '', transition: tr || tp });
        }
      }
      if (rule.cssRules && rule.cssRules.length) {
        inspectRuleList(rule.cssRules, href);
      }
    }
  };
  for (const sheet of document.styleSheets) {
    try {
      if (sheet.cssRules) inspectRuleList(sheet.cssRules, sheet.href || 'inline');
    } catch {
      // Cross-origin stylesheet skipped
    }
  }

  const computedViolations = [];
  for (const el of document.querySelectorAll('button, a, input, textarea, select, [role="tab"], [role="dialog"]')) {
    const cs = getComputedStyle(el);
    const props = cs.transitionProperty.split(',').map((s) => s.trim().toLowerCase());
    const durs = cs.transitionDuration.split(',').map((s) => parseFloat(s) || 0);
    props.forEach((p, idx) => {
      const dur = durs[idx % durs.length];
      if (p === 'all' && dur > 0) {
        computedViolations.push({
          tag: el.tagName.toLowerCase(),
          label: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 30),
          transitionProperty: cs.transitionProperty,
          transitionDuration: cs.transitionDuration
        });
      }
    });
  }
  return { sheetViolations, computedViolations };
}"""
    )


def eval_border_radius_violations(page: Page) -> dict[str, Any]:
    """Audit strict 4-tier semantic radii (0/6/10/16/24px + pill/dot/circle exemption)."""
    return page.evaluate(
        """() => {
  const ALLOWED = [0, 6, 10, 16, 24];
  const isAllowedScalar = (px) => ALLOWED.some((a) => Math.abs(px - a) <= 0.5);
  const violations = [];

  for (const el of document.querySelectorAll('*')) {
    const rect = el.getBoundingClientRect();
    if (rect.width < 1 || rect.height < 1) continue;
    const cs = getComputedStyle(el);
    if (cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) continue;
    const hasBg = cs.backgroundColor !== 'rgba(0, 0, 0, 0)' && cs.backgroundColor !== 'transparent';
    const hasBorder = ['Top', 'Right', 'Bottom', 'Left'].some((s) => parseFloat(cs[`border${s}Width`]) > 0);
    const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
    const isMedia = ['IMG', 'CANVAS', 'VIDEO'].includes(el.tagName);
    if (!hasBg && !hasBorder && !hasShadow && !isMedia) continue;

    const corners = [
      parseFloat(cs.borderTopLeftRadius) || 0,
      parseFloat(cs.borderTopRightRadius) || 0,
      parseFloat(cs.borderBottomRightRadius) || 0,
      parseFloat(cs.borderBottomLeftRadius) || 0
    ];
    const minSide = Math.min(rect.width, rect.height);
    const isPillOrCircle = corners.every((c) => c >= 999 || (minSide > 0 && c >= minSide / 2 - 1));
    if (isPillOrCircle) continue;

    const badCorners = corners.filter((c) => !isAllowedScalar(c));
    if (badCorners.length > 0) {
      violations.push({
        tag: el.tagName.toLowerCase(),
        text: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 28),
        corners: corners.map((c) => Number(c.toFixed(1))),
        w: Math.round(rect.width),
        h: Math.round(rect.height)
      });
    }
  }
  return { violationCount: violations.length, sample: violations.slice(0, 20) };
}"""
    )


def eval_mobile_stage_overlay_collisions(page: Page) -> dict[str, Any]:
    """Check bounding-box intersections between stage controls and active plugin overlays."""
    return page.evaluate(
        """() => {
  const intersectArea = (a, b) => {
    const xOverlap = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
    const yOverlap = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
    return xOverlap * yOverlap;
  };
  const visibleRect = (el) => {
    const r = el.getBoundingClientRect();
    const cs = getComputedStyle(el);
    if (r.width < 2 || r.height < 2 || cs.display === 'none' || cs.visibility === 'hidden' || Number(cs.opacity) === 0) return null;
    return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
  };

  const stage = document.querySelector('section[aria-label="角色具身舞台"]');
  if (!stage) return { error: 'stage_not_found' };

  const rawOverlayEls = Array.from(
    document.querySelectorAll('[data-plugin-slot="stage_overlay"], [data-slot-host="stage_overlay"] > *')
  );
  const uniqueOverlayEls = Array.from(new Set(rawOverlayEls));
  // Keep only innermost matched overlay nodes so a host wrapper and its child slot never self-collide
  const overlayEls = uniqueOverlayEls.filter(
    (el) => !uniqueOverlayEls.some((other) => other !== el && el.contains(other))
  );
  const overlayRects = [];
  for (const el of overlayEls) {
    const rect = visibleRect(el);
    if (rect) {
      overlayRects.push({
        id:
          el.getAttribute('data-plugin-id') ||
          el.getAttribute('aria-label') ||
          (el.innerText || '').trim().slice(0, 24) ||
          'overlay',
        rect
      });
    }
  }

  const controlRects = Array.from(stage.querySelectorAll('button'))
    .filter((btn) => !btn.closest('[data-slot-host="stage_overlay"]') && !btn.closest('[data-plugin-slot="stage_overlay"]'))
    .map((btn) => ({
      label: (btn.getAttribute('aria-label') || btn.innerText || btn.getAttribute('title') || '').trim().slice(0, 24),
      rect: visibleRect(btn)
    }))
    .filter((x) => x.rect);

  const collisions = [];
  for (const ov of overlayRects) {
    for (const ctrl of controlRects) {
      const area = intersectArea(ov.rect, ctrl.rect);
      if (area > 4) {
        collisions.push({
          type: 'overlay-vs-control',
          overlay: ov.id,
          control: ctrl.label,
          area: Math.round(area),
          ovRect: ov.rect,
          ctrlRect: ctrl.rect
        });
      }
    }
  }
  for (let i = 0; i < overlayRects.length; i++) {
    for (let j = i + 1; j < overlayRects.length; j++) {
      const ovA = overlayRects[i];
      const ovB = overlayRects[j];
      const area = intersectArea(ovA.rect, ovB.rect);
      if (area > 4) {
        collisions.push({
          type: 'overlay-vs-overlay',
          overlayA: ovA.id,
          overlayB: ovB.id,
          area: Math.round(area),
          rectA: ovA.rect,
          rectB: ovB.rect
        });
      }
    }
  }
  const horizontalOverflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
  return {
    overlayCount: overlayRects.length,
    controlCount: controlRects.length,
    collisions,
    horizontalOverflowPx
  };
}"""
    )


def eval_image_or_canvas_non_blank(page: Page, selector: str) -> dict[str, Any]:
    """Verify an <img> or <canvas> matching selector has non-zero size and non-blank pixel variance."""
    return page.evaluate(
        """(sel) => {
  const el = document.querySelector(sel);
  if (!el) return { ok: false, reason: 'element_not_found' };
  const rect = el.getBoundingClientRect();
  if (rect.width < 10 || rect.height < 10) {
    return { ok: false, reason: 'too_small', width: rect.width, height: rect.height };
  }
  const probe = document.createElement('canvas');
  probe.width = 48;
  probe.height = 48;
  const ctx = probe.getContext('2d');
  if (!ctx) return { ok: false, reason: 'no_2d_context' };
  try {
    if (el.tagName === 'IMG') {
      if (!el.complete || el.naturalWidth <= 0) {
        return { ok: false, reason: 'img_not_loaded', naturalWidth: el.naturalWidth };
      }
      ctx.drawImage(el, 0, 0, 48, 48);
    } else if (el.tagName === 'CANVAS') {
      ctx.drawImage(el, 0, 0, 48, 48);
    } else {
      return { ok: false, reason: 'unsupported_tag', tag: el.tagName };
    }
    const pixels = ctx.getImageData(0, 0, 48, 48).data;
    let nonZeroAlpha = 0;
    let sum = 0;
    let sumSq = 0;
    const count = 48 * 48;
    for (let i = 0; i < pixels.length; i += 4) {
      if (pixels[i + 3] > 0) nonZeroAlpha++;
      const lum = 0.299 * pixels[i] + 0.587 * pixels[i + 1] + 0.114 * pixels[i + 2];
      sum += lum;
      sumSq += lum * lum;
    }
    const mean = sum / count;
    const variance = Math.max(0, sumSq / count - mean * mean);
    return {
      ok: nonZeroAlpha > 100 && variance > 2.0,
      width: Math.round(rect.width),
      height: Math.round(rect.height),
      nonZeroAlpha,
      variance: Number(variance.toFixed(2))
    };
  } catch (err) {
    return { ok: false, reason: String(err) };
  }
}""",
        selector,
    )


# ---------------------------------------------------------------------------
# Opaque-Box UI Helper Utilities
# ---------------------------------------------------------------------------

def first_visible(locator: Locator) -> Locator | None:
    """Return the first currently visible match of a Locator, or None."""
    try:
        count = locator.count()
    except Exception:
        return None
    for idx in range(min(count, 20)):
        item = locator.nth(idx)
        try:
            if item.is_visible():
                return item
        except Exception:
            continue
    return None


def wait_for_visible(
    locator: Locator,
    timeout_ms: int | None = None,
    failure_message: str = "Expected element to become visible",
) -> Locator:
    """Wait for at least one matching element to be visible, raising clean AssertionError on timeout.

    When `timeout_ms` is None, omits `timeout` so Playwright's `page.set_default_timeout(self.timeout_ms)`
    is inherited (ensuring `--timeout-ms` protects waits under heavy CPU load).
    """
    visible_target = locator.filter(visible=True).first
    try:
        if timeout_ms is None:
            visible_target.wait_for(state="visible")
        else:
            visible_target.wait_for(state="visible", timeout=timeout_ms)
    except PlaywrightTimeoutError as exc:
        raise AssertionError(failure_message) from exc
    return visible_target


def wait_for_drawer_settled(
    page: Page,
    dialog: Locator,
    timeout_ms: int = 3000,
) -> Locator:
    """Wait until Vaul's slide-in CSS transform has finished and the dialog is stationary inside viewport."""
    vp = page.viewport_size or DESKTOP_VIEWPORT
    deadline = time.monotonic() + timeout_ms / 1000.0
    prev_box: dict[str, float] | None = None
    stable_ticks = 0
    while time.monotonic() < deadline:
        try:
            box = dialog.bounding_box()
        except Exception:
            box = None
        if box and box["width"] > 100 and box["height"] > 100:
            in_view = (
                box["x"] >= -2
                and box["y"] >= -2
                and (box["x"] + box["width"]) <= vp["width"] + 4
                and (box["y"] + box["height"]) <= vp["height"] + 4
            )
            if in_view and prev_box is not None:
                dx = abs(box["x"] - prev_box["x"])
                dy = abs(box["y"] - prev_box["y"])
                if dx <= 0.5 and dy <= 0.5:
                    stable_ticks += 1
                    if stable_ticks >= 1:
                        return dialog
                else:
                    stable_ticks = 0
            else:
                stable_ticks = 0
            prev_box = box
        page.wait_for_timeout(50)
    return dialog


def open_settings(page: Page, timeout_ms: int | None = None) -> Locator:
    page.locator('button[aria-label="连接与模型设置"]').click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Settings modal dialog did not open",
    )
    return wait_for_drawer_settled(page, dialog, timeout_ms=min(timeout_ms, 3000) if timeout_ms is not None else 3000)


def open_character_studio(page: Page, timeout_ms: int | None = None) -> Locator:
    # Works on both desktop and mobile (stage pill is always visible with title="切换或定制角色")
    pill = first_visible(page.locator('button[title="切换或定制角色"]'))
    if pill is not None:
        pill.click()
    else:
        page.get_by_role("button", name=re.compile("角色工坊")).first.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Character Studio drawer did not open",
    )
    return wait_for_drawer_settled(page, dialog, timeout_ms=min(timeout_ms, 3000) if timeout_ms is not None else 3000)


def open_memory_drawer(page: Page, timeout_ms: int | None = None) -> Locator:
    btn = first_visible(page.get_by_role("button", name=re.compile("记忆与梦境")))
    if btn is None:
        # Mobile header fallback when text span is hidden on baseline
        btn = page.locator("header button").nth(1)
    btn.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Memory & Dreaming drawer did not open",
    )
    return wait_for_drawer_settled(page, dialog, timeout_ms=min(timeout_ms, 3000) if timeout_ms is not None else 3000)


def open_plugin_dock(page: Page, timeout_ms: int | None = None) -> Locator:
    page.locator('button[aria-label="打开玩法与插件扩展坞"]').click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Plugin Dock drawer did not open",
    )
    return wait_for_drawer_settled(page, dialog, timeout_ms=min(timeout_ms, 3000) if timeout_ms is not None else 3000)


def wait_for_drawer_closed(page: Page, timeout_sec: float = 2.5) -> None:
    """Wait until no Vaul [role='dialog'] remains visible in the DOM."""
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        if first_visible(page.locator('[role="dialog"]')) is None:
            page.wait_for_timeout(40)
            return
        page.wait_for_timeout(40)


def close_drawer(page: Page) -> None:
    close_btn = first_visible(page.locator('[role="dialog"] button[aria-label="关闭面板"]'))
    if close_btn is not None:
        close_btn.click()
    else:
        page.keyboard.press("Escape")
    wait_for_drawer_closed(page, timeout_sec=2.5)


def expand_vision_routing_section(dialog: Locator) -> None:
    """Expand the collapsible Vision Model Routing accordion in SettingsModal if present."""
    toggle = first_visible(
        dialog.get_by_role("button", name=re.compile("视觉模型路由|视觉通道|Vision", re.I))
    )
    if toggle is not None:
        already_open = first_visible(
            dialog.locator(
                'input[placeholder*="VL" i], input[placeholder*="vision" i], '
                'input[placeholder*="视觉"], input[placeholder*="主接口地址"]'
            )
        )
        if already_open is None:
            toggle.click()
            dialog.page.wait_for_timeout(200)


def set_api_key_in_settings(
    page: Page,
    api_key: str,
    remember: bool = False,
    model: str | None = None,
    base_url: str | None = None,
) -> bool:
    """Configure primary API key (and optional custom Base URL / model) via SettingsModal UI.

    Returns True if base_url was requested and applied to a custom Base URL input.
    """
    dialog = open_settings(page)
    applied_base_url = False
    if base_url is not None:
        url_input = first_visible(
            dialog.locator(
                'input[placeholder*="http"], input[placeholder*="Base URL"], '
                'input[aria-label*="Base URL"], input[aria-label*="接口地址"]'
            )
        )
        if url_input is not None:
            url_input.fill(base_url)
            applied_base_url = True

    key_input = first_visible(
        dialog.locator('input[placeholder*="sk-"], input[placeholder*="本地"], input[type="password"]').first
    )
    if key_input is None:
        raise AssertionError("API key input not visible in SettingsModal")
    key_input.fill(api_key)
    if remember:
        cb = first_visible(dialog.get_by_label(re.compile("记住 Key")))
        if cb is not None and not cb.is_checked():
            cb.check()
    if model is not None:
        model_input = first_visible(
            dialog.locator(
                'input[placeholder*="deepseek-" i]:not([placeholder*="http"]), '
                'input[aria-label*="对话模型"], input[aria-label*="文本模型"]'
            )
        )
        if model_input is not None:
            model_input.fill(model)
        else:
            sel = first_visible(dialog.locator("select"))
            if sel is not None:
                try:
                    sel.select_option(model)
                except Exception:
                    pass
    save_btn = wait_for_visible(
        dialog.get_by_role("button", name=re.compile("^保存")).first,
        failure_message="Save button not visible in SettingsModal",
    )
    save_btn.click()
    page.wait_for_timeout(250)
    close_drawer(page)
    return applied_base_url


def send_chat_message(page: Page, text: str) -> None:
    textarea = wait_for_visible(
        page.locator('textarea[aria-label="输入消息"]'),
        failure_message="Chat composer textarea (`aria-label='输入消息'`) not visible",
    )
    textarea.fill(text)
    send_btn = wait_for_visible(
        page.locator('button[aria-label="发送消息"]'),
        failure_message="Send button (`aria-label='发送消息'`) not visible",
    )
    send_btn.click()


def attach_vision_photo(
    page: Page, png_bytes: bytes | None = None, filename: str = "e2e-photo.png"
) -> None:
    """Attach a synthetic image file via TimelineChat's hidden photo input."""
    data = png_bytes if png_bytes is not None else make_synthetic_png(128, 128)
    # TimelineChat has input[type="file"][accept="image/*"] inside the composer region
    file_inputs = page.locator('input[type="file"][accept="image/*"]')
    count = file_inputs.count()
    if count == 0:
        raise AssertionError("No photo file input (`input[type='file'][accept='image/*']`) found")
    # Pick the composer's input (last one if StagePanel also has an image/*,.vrm input)
    target = file_inputs.last
    target.set_input_files({"name": filename, "mimeType": "image/png", "buffer": data})
    wait_for_visible(
        page.get_by_text(re.compile("本轮附带|附带照片|附带画面")),
        failure_message="Attached vision preview did not appear after selecting photo",
    )


# ---------------------------------------------------------------------------
# E2ESession Lifecycle Manager
# ---------------------------------------------------------------------------

@dataclass
class ExternalGatewayRef:
    base_url: str
    ws_url: str


class E2ESession:
    """Manages shared Playwright Browser, base URL, lazy FastAPI gateway, and isolated contexts."""

    def __init__(
        self,
        base_url: str,
        timeout_ms: int = 5000,
        screenshots_dir: Path | None = None,
        repo_root: Path = REPO_ROOT,
        gateway_base_url: str | None = None,
        gateway_ws_url: str | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout_ms = timeout_ms
        self.screenshots_dir = Path(screenshots_dir) if screenshots_dir else None
        self.repo_root = Path(repo_root)
        self._pw: Any = None
        self._browser: Browser | None = None
        self._gateway: UvicornGatewayServer | None = None
        self._external_gateway: ExternalGatewayRef | None = (
            ExternalGatewayRef(gateway_base_url.rstrip("/"), gateway_ws_url)
            if gateway_base_url and gateway_ws_url
            else None
        )
        self.current_test_id: str = "e2e"
        self.last_screenshot_path: str | None = None

    def start(self) -> None:
        self._pw = sync_playwright().start()
        self._browser = self._pw.chromium.launch(
            headless=True,
            args=CHROMIUM_LAUNCH_ARGS,
        )

    def ensure_gateway(self) -> UvicornGatewayServer | ExternalGatewayRef:
        if self._external_gateway is not None:
            return self._external_gateway
        if self._gateway is None:
            gw = UvicornGatewayServer(repo_root=self.repo_root)
            gw.__enter__()
            self._gateway = gw
        return self._gateway

    def close(self) -> None:
        if self._gateway is not None:
            try:
                self._gateway.__exit__(None, None, None)
            finally:
                self._gateway = None
        if self._browser is not None:
            try:
                self._browser.close()
            finally:
                self._browser = None
        if self._pw is not None:
            try:
                self._pw.stop()
            finally:
                self._pw = None

    @contextlib.contextmanager
    def open_page(
        self,
        viewport: dict[str, int] | None = None,
        url_path: str = "/",
        reduced_motion: str | None = None,
        service_workers: str = "block",
        accept_downloads: bool = True,
        https_origin: str | None = None,
        before_goto: Callable[[Page], None] | None = None,
        block_external_cdn: bool = True,
        allow_console_substrings: list[str] | None = None,
        allow_failed_request_substrings: list[str] | None = None,
        wait_for_stage: bool = True,
    ) -> Iterator[tuple[BrowserContext, Page, PageTelemetry]]:
        assert self._browser is not None, "E2ESession.start() must be called before open_page()"
        vp = viewport or DESKTOP_VIEWPORT
        ctx_kwargs: dict[str, Any] = {
            "viewport": vp,
            "service_workers": service_workers,
            "accept_downloads": accept_downloads,
        }
        if reduced_motion is not None:
            ctx_kwargs["reduced_motion"] = reduced_motion

        context = self._browser.new_context(**ctx_kwargs)
        page = context.new_page()
        page.set_default_timeout(self.timeout_ms)
        page.set_default_navigation_timeout(max(12000, self.timeout_ms))

        origins = [self.base_url]
        if https_origin:
            origins.append(https_origin.rstrip("/"))

        telemetry = PageTelemetry(
            local_origins=origins,
            allow_console_substrings=list(allow_console_substrings or []),
            allow_failed_request_substrings=list(allow_failed_request_substrings or []),
        )
        telemetry.attach(page)

        if block_external_cdn:
            def block_cdn(route: Route) -> None:
                host = urllib.parse.urlparse(route.request.url).hostname or ""
                if any(host == h or host.endswith("." + h) for h in EXTERNAL_CDN_HOSTS):
                    route.abort("blockedbyclient")
                else:
                    route.continue_()

            page.route("**/*", block_cdn)

        if https_origin:
            install_https_proxy(page, self.base_url, https_origin=https_origin)

        if before_goto is not None:
            before_goto(page)

        target_origin = https_origin.rstrip("/") if https_origin else self.base_url
        clean_path = url_path if url_path.startswith("/") else f"/{url_path}"
        target_url = f"{target_origin}{clean_path}"

        try:
            page.goto(target_url, wait_until="domcontentloaded", timeout=max(10000, self.timeout_ms))
            if wait_for_stage:
                try:
                    page.locator('section[aria-label="角色具身舞台"]').wait_for(
                        state="visible", timeout=max(6000, self.timeout_ms)
                    )
                except PlaywrightTimeoutError as exc:
                    raise AssertionError(
                        f"App failed to render stage (`section[aria-label='角色具身舞台']`) at {target_url}"
                    ) from exc
            page.wait_for_timeout(100)
            yield context, page, telemetry
        except Exception:
            if self.screenshots_dir is not None:
                try:
                    self.screenshots_dir.mkdir(parents=True, exist_ok=True)
                    shot = self.screenshots_dir / f"{self.current_test_id}_fail.png"
                    page.screenshot(path=str(shot), full_page=True)
                    self.last_screenshot_path = str(shot)
                except Exception:
                    pass
            raise
        finally:
            try:
                context.close()
            except Exception:
                pass
