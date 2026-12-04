"""Reusable opaque-box E2E harness for the Meta Muse alignment suite (`tests/e2e_muse/`).

Self-contained inside `tests/e2e_muse/` (never imports or mutates `tests/e2e/`).
Key capabilities:
- Free-port Vite preview server with process-group teardown (`PreviewServer`).
- Background-threaded `DelayedSSEServer` with `threading.Event` gate for deterministic
  `thinking` inspection, streaming `speaking`, `<=250ms` barge-in, and 0-call crisis checks.
- Synthetic portrait PNG (human/anime, offset eyes, closed eyes, bright pastel, solid mascot),
  corrupt image, playable PyAV VP8 WebM clip, and corrupt WebM fixture generators.
- Exact `computePortraitCoverTransform` + `MESH_OVERSCAN=1.06` ROI projection and Pillow
  compositor-screenshot pixel diffing (`preserveDrawingBuffer: false` safe).
- Design craft & gate auditors (zero `transition: all`, WCAG 2.1 AA CTAs, strict 4-tier
  border radii, overflow & stage overlay collision, reduced motion, `<500 KiB` bundle budget).
- Resilient opaque-box UI interaction helpers with diagnostic AssertionErrors.
"""

from __future__ import annotations

import http.server
import io
import json
import math
import os
import re
import signal
import socket
import subprocess
import threading
import time
import urllib.error
import urllib.request
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, Callable, Iterator

import av
from PIL import Image, ImageDraw
from playwright.sync_api import (
    Browser,
    BrowserContext,
    Error as PlaywrightError,
    Locator,
    Page,
    Playwright,
    TimeoutError as PlaywrightTimeoutError,
    sync_playwright,
)

# ---------------------------------------------------------------------------
# Constants & Viewports
# ---------------------------------------------------------------------------

REPO_ROOT = Path(__file__).resolve().parents[2]

DESKTOP_VIEWPORT = {"width": 1440, "height": 900}
TABLET_VIEWPORT = {"width": 1024, "height": 768}
MOBILE_VIEWPORT = {"width": 390, "height": 844}
SMALL_MOBILE_VIEWPORT = {"width": 320, "height": 700}

CHROMIUM_LAUNCH_ARGS = [
    "--disable-dev-shm-usage",
    "--no-sandbox",
    "--enable-webgl",
    "--enable-unsafe-swiftshader",
    "--ignore-gpu-blocklist",
    "--autoplay-policy=no-user-gesture-required",
]

CORS_HEADERS = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
}

BLOCKED_EXTERNAL_PATTERNS = [
    "**://esm.sh/**",
    "**://cdn.jsdelivr.net/**",
    "**://unpkg.com/**",
    "**://fonts.googleapis.com/**",
    "**://fonts.gstatic.com/**",
]

MESH_OVERSCAN = 1.06
EXPECTED_MUSE_PALETTES = ("auto", "peach", "berry", "sky", "taro", "mint", "lemon", "oat")


@dataclass(frozen=True)
class MuseTestCase:
    """Metadata + callable for a single opaque-box E2E test case."""

    id: str
    tier: int
    group: str
    title: str
    fn: Callable[["MuseSession"], None]


# ---------------------------------------------------------------------------
# Process & Free-Port Server Lifecycle
# ---------------------------------------------------------------------------

def allocate_free_port(host: str = "127.0.0.1") -> int:
    """Bind an ephemeral socket to obtain an unused TCP port (never hardcodes 4173)."""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
        sock.bind((host, 0))
        return int(sock.getsockname()[1])


def terminate_process_group(proc: subprocess.Popen[Any] | None, grace_sec: float = 3.0) -> None:
    """Gracefully terminate a child process and its entire POSIX process group."""
    if proc is None:
        return
    try:
        if proc.poll() is None:
            pgid = os.getpgid(proc.pid)
            os.killpg(pgid, signal.SIGTERM)
            deadline = time.monotonic() + grace_sec
            while time.monotonic() < deadline:
                if proc.poll() is not None:
                    break
                time.sleep(0.05)
            if proc.poll() is None:
                os.killpg(pgid, signal.SIGKILL)
                proc.wait(timeout=2.0)
    except ProcessLookupError:
        pass
    except Exception:
        try:
            proc.kill()
        except Exception:
            pass
    finally:
        for stream in (proc.stdout, proc.stderr, proc.stdin):
            if stream is not None:
                try:
                    stream.close()
                except Exception:
                    pass


def _poll_http_ready(url: str, timeout_sec: float = 20.0, proc: subprocess.Popen[Any] | None = None) -> None:
    """Poll URL until HTTP 200-399 responds or timeout/early process exit occurs."""
    deadline = time.monotonic() + timeout_sec
    last_err: Exception | None = None
    while time.monotonic() < deadline:
        if proc is not None and proc.poll() is not None:
            stderr_tail = ""
            if proc.stderr is not None:
                try:
                    stderr_tail = proc.stderr.read().decode("utf-8", errors="replace")[-800:]
                except Exception:
                    pass
            raise RuntimeError(
                f"Preview server exited prematurely with code {proc.returncode}: {stderr_tail}"
            )
        try:
            with urllib.request.urlopen(url, timeout=1.5) as resp:
                if 200 <= resp.status < 400:
                    return
        except (urllib.error.URLError, OSError) as exc:
            last_err = exc
        time.sleep(0.1)
    raise RuntimeError(f"Timed out waiting for {url} after {timeout_sec:.1f}s (last error: {last_err})")


class PreviewServer:
    """Starts `npx vite preview` on an allocated free port with process-group cleanup."""

    def __init__(
        self,
        repo_root: Path = REPO_ROOT,
        *,
        skip_build: bool = False,
        host: str = "127.0.0.1",
        port: int | None = None,
    ) -> None:
        self.repo_root = Path(repo_root)
        self.skip_build = skip_build
        self.host = host
        self.port = port or allocate_free_port(host)
        self.base_url = f"http://{self.host}:{self.port}"
        self._proc: subprocess.Popen[bytes] | None = None

    def start(self) -> "PreviewServer":
        if not self.skip_build:
            build = subprocess.run(
                ["npm", "run", "build"],
                cwd=str(self.repo_root),
                stdout=subprocess.PIPE,
                stderr=subprocess.STDOUT,
                text=True,
                check=False,
            )
            if build.returncode != 0:
                raise RuntimeError(f"`npm run build` failed (rc={build.returncode}):\n{build.stdout[-2000:]}")
        dist_index = self.repo_root / "dist" / "index.html"
        if not dist_index.is_file():
            raise RuntimeError(f"Expected built app at {dist_index}, but file does not exist")

        cmd = [
            "npx",
            "vite",
            "preview",
            "--host",
            self.host,
            "--port",
            str(self.port),
            "--strictPort",
        ]
        self._proc = subprocess.Popen(
            cmd,
            cwd=str(self.repo_root),
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            start_new_session=True,
        )
        try:
            _poll_http_ready(f"{self.base_url}/", timeout_sec=20.0, proc=self._proc)
        except Exception:
            self.stop()
            raise
        return self

    def stop(self) -> None:
        terminate_process_group(self._proc)
        self._proc = None

    def __enter__(self) -> "PreviewServer":
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


# ---------------------------------------------------------------------------
# Deterministic Delayed SSE Mock Provider Server
# ---------------------------------------------------------------------------

class DelayedSSEServer:
    """Background-threaded OpenAI-compatible SSE server with deterministic `thinking` hold gate.

    Features:
    - CORS preflight (`OPTIONS`) & `POST /v1/chat/completions` (or any `/chat/completions` path).
    - Thread-safe `request_count` & `received_requests` (verifies 0 outbound calls on crisis prompts).
    - `hold_before_first_chunk`:
        * `True`: blocks until `.release()` is called (or `max_hold_sec` expires).
        * `float > 0`: holds up to that many seconds unless `.release()` is called earlier.
        * `False` / `0`: streams immediately.
    - Configurable `reply_chunks` and `chunk_delay_sec` for streaming `speaking` & barge-in tests.
    """

    def __init__(
        self,
        *,
        reply_chunks: list[str] | None = None,
        chunk_delay_sec: float = 0.14,
        hold_before_first_chunk: bool | float = True,
        max_hold_sec: float = 10.0,
    ) -> None:
        self.port = allocate_free_port()
        self.base_url = f"http://127.0.0.1:{self.port}/v1"
        self.origin = f"http://127.0.0.1:{self.port}"
        self.reply_chunks = (
            list(reply_chunks)
            if reply_chunks is not None
            else ["海风吹过来的时候，", "我们可以沿着沙滩散步，", "顺便喝一杯冰蜜桃汽水呀。"]
        )
        self.chunk_delay_sec = float(chunk_delay_sec)
        self.hold_before_first_chunk = hold_before_first_chunk
        self.max_hold_sec = float(max_hold_sec)

        self._lock = threading.Lock()
        self.request_count = 0
        self.received_requests: list[dict[str, Any]] = []
        self.aborted_early = False

        self.first_request_received = threading.Event()
        self._release_event = threading.Event()
        self._stop_event = threading.Event()
        self._httpd: http.server.ThreadingHTTPServer | None = None
        self._thread: threading.Thread | None = None

    def release(self) -> None:
        """Unblock any request waiting in `hold_before_first_chunk`."""
        self._release_event.set()

    def reset_gate(self) -> None:
        """Re-arm the hold gate for subsequent requests."""
        self._release_event.clear()
        self.first_request_received.clear()

    def wait_for_request(self, timeout: float = 5.0) -> bool:
        """Wait until at least one POST request reaches the server."""
        return self.first_request_received.wait(timeout=timeout)

    def start(self) -> "DelayedSSEServer":
        parent = self

        class Handler(http.server.BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.1"

            def log_message(self, fmt: str, *args: Any) -> None:
                return

            def do_OPTIONS(self) -> None:  # noqa: N802
                self.send_response(204)
                for key, val in CORS_HEADERS.items():
                    self.send_header(key, val)
                self.send_header("Content-Length", "0")
                self.end_headers()

            def do_POST(self) -> None:  # noqa: N802
                length = int(self.headers.get("Content-Length", "0") or "0")
                raw = self.rfile.read(length) if length > 0 else b"{}"
                try:
                    parsed = json.loads(raw.decode("utf-8"))
                except Exception:
                    parsed = {}

                with parent._lock:
                    parent.request_count += 1
                    parent.received_requests.append({"path": self.path, "body": parsed})
                parent.first_request_received.set()

                # Hold BEFORE sending response headers / first chunk so the app stays cleanly in `thinking`
                hold = parent.hold_before_first_chunk
                if hold is True:
                    deadline = time.monotonic() + parent.max_hold_sec
                    while time.monotonic() < deadline:
                        if parent._stop_event.is_set() or parent._release_event.is_set():
                            break
                        time.sleep(0.02)
                elif isinstance(hold, (int, float)) and hold > 0:
                    deadline = time.monotonic() + float(hold)
                    while time.monotonic() < deadline:
                        if parent._stop_event.is_set() or parent._release_event.is_set():
                            break
                        time.sleep(0.02)

                if parent._stop_event.is_set():
                    parent.aborted_early = True
                    return

                try:
                    self.send_response(200)
                    for key, val in CORS_HEADERS.items():
                        self.send_header(key, val)
                    self.send_header("Content-Type", "text/event-stream; charset=utf-8")
                    self.send_header("Cache-Control", "no-cache")
                    self.send_header("Connection", "close")
                    self.end_headers()

                    role_chunk = (
                        "data: "
                        + json.dumps(
                            {
                                "id": "chatcmpl-muse-e2e",
                                "object": "chat.completion.chunk",
                                "choices": [{"index": 0, "delta": {"role": "assistant"}, "finish_reason": None}],
                            }
                        )
                        + "\n\n"
                    ).encode("utf-8")
                    self.wfile.write(role_chunk)
                    self.wfile.flush()

                    for idx, text in enumerate(parent.reply_chunks):
                        if parent._stop_event.is_set():
                            parent.aborted_early = True
                            return
                        chunk = (
                            "data: "
                            + json.dumps(
                                {
                                    "id": "chatcmpl-muse-e2e",
                                    "object": "chat.completion.chunk",
                                    "choices": [{"index": 0, "delta": {"content": text}, "finish_reason": None}],
                                },
                                ensure_ascii=False,
                            )
                            + "\n\n"
                        ).encode("utf-8")
                        self.wfile.write(chunk)
                        self.wfile.flush()
                        if idx < len(parent.reply_chunks) - 1 and parent.chunk_delay_sec > 0:
                            if parent._stop_event.wait(parent.chunk_delay_sec):
                                parent.aborted_early = True
                                return

                    done_chunk = (
                        "data: "
                        + json.dumps(
                            {
                                "id": "chatcmpl-muse-e2e",
                                "object": "chat.completion.chunk",
                                "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}],
                            }
                        )
                        + "\n\ndata: [DONE]\n\n"
                    ).encode("utf-8")
                    self.wfile.write(done_chunk)
                    self.wfile.flush()
                except (BrokenPipeError, ConnectionResetError, OSError):
                    parent.aborted_early = True

        class ReusableThreadingHTTPServer(http.server.ThreadingHTTPServer):
            allow_reuse_address = True
            daemon_threads = True

        self._stop_event.clear()
        self._release_event.clear()
        self.first_request_received.clear()
        self._httpd = ReusableThreadingHTTPServer(("127.0.0.1", self.port), Handler)
        self._thread = threading.Thread(target=self._httpd.serve_forever, daemon=True)
        self._thread.start()
        return self

    def stop(self) -> None:
        self._stop_event.set()
        self._release_event.set()
        if self._httpd is not None:
            try:
                self._httpd.shutdown()
            finally:
                self._httpd.server_close()
                self._httpd = None
        if self._thread is not None:
            self._thread.join(timeout=2.0)
            self._thread = None

    def __enter__(self) -> "DelayedSSEServer":
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.stop()


# ---------------------------------------------------------------------------
# Synthetic Fixture Generators (PNG, Corrupt Image, PyAV VP8 WebM, Corrupt Video)
# ---------------------------------------------------------------------------

def make_synthetic_portrait_png(
    path: str | Path,
    *,
    width: int = 384,
    height: int = 384,
    eye_y_ratio: float = 0.44,
    iod_ratio: float = 0.22,
    closed_eyes: bool = False,
    bright_pastel: bool = False,
    solid_mascot: bool = False,
) -> Path:
    """Generate a high-contrast synthetic portrait PNG at `path` for opaque-box E2E tests.

    Supports:
    - Custom normalized `eye_y_ratio` & `iod_ratio` (for verifying auto-rig shifts).
    - `closed_eyes=True`: draws `^ ^` upward happy-closed lash arcs (no sclera/catchlights).
    - `bright_pastel=True`: ultra-light pastel palette to stress `auto` WCAG AA darkening.
    - `solid_mascot=True`: abstract tiny non-human geometric mascot to test prior clamping.
    """
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)

    if solid_mascot:
        bg = (242, 232, 255)
        img = Image.new("RGB", (width, height), bg)
        draw = ImageDraw.Draw(img)
        # Abstract pastel geometric diamond + circle (no face landmarks)
        cx, cy = width // 2, height // 2
        r = max(6, min(width, height) // 3)
        draw.polygon([(cx, cy - r), (cx + r, cy), (cx, cy + r), (cx - r, cy)], fill=(120, 210, 230))
        draw.ellipse([cx - r // 2, cy - r // 2, cx + r // 2, cy + r // 2], fill=(255, 224, 130))
        img.save(out, format="PNG")
        return out

    bg_color = (255, 234, 128) if bright_pastel else (234, 240, 248)
    hair_color = (255, 206, 118) if bright_pastel else (54, 42, 66)
    skin_color = (255, 240, 224) if bright_pastel else (252, 228, 212)
    cheek_color = (255, 182, 198) if bright_pastel else (248, 178, 184)
    lip_color = (255, 134, 152) if bright_pastel else (216, 82, 94)
    lash_color = (118, 96, 126) if bright_pastel else (26, 20, 34)
    iris_color = (158, 136, 226) if bright_pastel else (66, 50, 118)

    img = Image.new("RGB", (width, height), bg_color)
    draw = ImageDraw.Draw(img)

    cx = width * 0.50
    eye_y = height * eye_y_ratio
    half_iod = width * (iod_ratio * 0.5)
    lx = cx - half_iod
    rx = cx + half_iod
    face_rx = max(width * 0.24, half_iod * 1.95)
    face_ry = max(height * 0.28, half_iod * 2.25)
    face_cy = eye_y + face_ry * 0.14

    # Hair silhouette behind head
    draw.ellipse(
        [
            cx - face_rx * 1.18,
            face_cy - face_ry * 1.15,
            cx + face_rx * 1.18,
            face_cy + face_ry * 1.05,
        ],
        fill=hair_color,
    )
    # Neck + shoulders
    neck_w = face_rx * 0.34
    draw.rectangle(
        [cx - neck_w, face_cy + face_ry * 0.72, cx + neck_w, height],
        fill=skin_color,
    )
    # Face oval
    draw.ellipse(
        [cx - face_rx, face_cy - face_ry, cx + face_rx, face_cy + face_ry],
        fill=skin_color,
    )

    # Bilateral rosy cheeks
    cheek_r = max(4.0, face_rx * 0.20)
    cheek_y = eye_y + face_ry * 0.30
    for ex in (lx, rx):
        shift = -face_rx * 0.08 if ex < cx else face_rx * 0.08
        draw.ellipse(
            [ex + shift - cheek_r, cheek_y - cheek_r * 0.65, ex + shift + cheek_r, cheek_y + cheek_r * 0.65],
            fill=cheek_color,
        )

    # Eyes
    eye_rx = max(5.0, half_iod * 0.34)
    eye_ry = max(4.0, eye_rx * 0.78)
    lash_w = max(2, int(round(eye_rx * 0.22)))
    brow_y = eye_y - eye_ry * 1.65

    for ex in (lx, rx):
        # Eyebrow
        draw.arc(
            [ex - eye_rx * 1.1, brow_y - eye_ry * 0.45, ex + eye_rx * 1.1, brow_y + eye_ry * 0.65],
            start=200,
            end=340,
            fill=lash_color,
            width=max(2, lash_w - 1),
        )
        if closed_eyes:
            # Happy `^ ^` upward crescent closed eyes (zero sclera/catchlights)
            draw.arc(
                [ex - eye_rx, eye_y - eye_ry * 0.55, ex + eye_rx, eye_y + eye_ry * 1.05],
                start=200,
                end=340,
                fill=lash_color,
                width=max(3, lash_w + 1),
            )
        else:
            # Sclera
            draw.ellipse(
                [ex - eye_rx, eye_y - eye_ry, ex + eye_rx, eye_y + eye_ry],
                fill=(255, 255, 255),
            )
            # Iris
            ir = eye_ry * 0.82
            draw.ellipse(
                [ex - ir, eye_y - ir, ex + ir, eye_y + ir],
                fill=iris_color,
            )
            # Pupil
            pr = ir * 0.52
            draw.ellipse(
                [ex - pr, eye_y - pr, ex + pr, eye_y + pr],
                fill=(18, 14, 28),
            )
            # Bright specular catchlight
            cr = max(1.8, ir * 0.28)
            draw.ellipse(
                [ex - ir * 0.38 - cr, eye_y - ir * 0.36 - cr, ex - ir * 0.38 + cr, eye_y - ir * 0.36 + cr],
                fill=(255, 255, 255),
            )
            # Upper lash arc
            draw.arc(
                [ex - eye_rx * 1.05, eye_y - eye_ry * 1.08, ex + eye_rx * 1.05, eye_y + eye_ry * 0.75],
                start=190,
                end=350,
                fill=lash_color,
                width=max(2, lash_w + 1),
            )

    # Distinct red/coral lips at predictable mouth ratio below eyes
    mouth_y = min(height * 0.84, eye_y + half_iod * 1.56)
    mouth_rx = max(6.0, half_iod * 0.44)
    mouth_ry = max(3.0, mouth_rx * 0.40)
    draw.ellipse(
        [cx - mouth_rx, mouth_y - mouth_ry, cx + mouth_rx, mouth_y + mouth_ry],
        fill=lip_color,
    )

    img.save(out, format="PNG")
    return out


def make_corrupt_image_file(path: str | Path) -> Path:
    """Write invalid non-image bytes with a `.png` extension."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(b"NOT_A_VALID_PNG_HEADER_CORRUPT_0000_XIAOTAO_E2E")
    return out


def make_valid_webm_clip(
    path: str | Path,
    *,
    color_rgb: tuple[int, int, int] = (255, 140, 120),
    duration_sec: float = 0.5,
    width: int = 96,
    height: int = 96,
    fps: int = 10,
) -> Path:
    """Encode a genuinely playable VP8 WebM file using PyAV (`av`) + Pillow (zero ffmpeg CLI)."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)

    n_frames = max(3, int(round(duration_sec * fps)))
    buf = io.BytesIO()
    container = av.open(buf, mode="w", format="webm")
    stream = container.add_stream("libvpx", rate=fps)
    stream.width = width
    stream.height = height
    stream.pix_fmt = "yuv420p"

    base_r, base_g, base_b = color_rgb
    for i in range(n_frames):
        delta = (i % 4) * 14
        c1 = (min(255, base_r), max(0, min(255, base_g + delta - 14)), max(0, min(255, base_b + delta)))
        c2 = (max(0, base_r - 40), min(255, base_g + 30), min(255, base_b + 20))
        img = Image.new("RGB", (width, height), c1)
        draw = ImageDraw.Draw(img)
        cx = int(width * (0.35 + 0.30 * (i / max(1, n_frames - 1))))
        cy = height // 2
        r = max(8, min(width, height) // 5)
        draw.ellipse([cx - r, cy - r, cx + r, cy + r], fill=c2)
        frame = av.VideoFrame.from_image(img)
        for pkt in stream.encode(frame):
            container.mux(pkt)

    for pkt in stream.encode():
        container.mux(pkt)
    container.close()

    out.write_bytes(buf.getvalue())
    return out


def make_corrupt_video_file(path: str | Path) -> Path:
    """Write truncated invalid bytes with a `.webm` extension."""
    out = Path(path)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_bytes(b"\x1a\x45\xdf\xa3CORRUPT_TRUNCATED_WEBM_BYTES_0000")
    return out


# ---------------------------------------------------------------------------
# Exact Portrait Cover Transform, ROI Projection & Pixel Diffing
# ---------------------------------------------------------------------------

def project_rig_to_stage_roi(
    stage_w: float,
    stage_h: float,
    img_w: float,
    img_h: float,
    rig_x: float,
    rig_y: float,
    radius_norm: float = 0.09,
) -> tuple[int, int, int, int]:
    """Project normalized face-rig point `(rig_x, rig_y)` into clamped stage pixel ROI `(x0, y0, x1, y1)`.

    Matches `computePortraitCoverTransform` + `projectImagePointToGridUv` + `MESH_OVERSCAN=1.06`
    from `src/stage/livePhotoDriver.js`.
    """
    sw = max(1.0, float(stage_w))
    sh = max(1.0, float(stage_h))
    iw = max(1.0, float(img_w))
    ih = max(1.0, float(img_h))

    stage_aspect = sw / sh
    img_aspect = iw / ih
    if img_aspect > stage_aspect:
        scale_x = stage_aspect / img_aspect
        scale_y = 1.0
        off_x = 0.0
        off_y = 0.0
    else:
        scale_x = 1.0
        scale_y = img_aspect / stage_aspect
        off_x = 0.0
        max_shift = max(0.0, (1.0 - scale_y) * 0.5 - 0.01)
        off_y = -min(max_shift, (1.0 - scale_y) * 0.16)

    gu = (float(rig_x) - 0.5 - off_x) / max(1e-6, scale_x) + 0.5
    gv = (float(rig_y) - 0.5 - off_y) / max(1e-6, scale_y) + 0.5
    sx = ((gu - 0.5) * MESH_OVERSCAN + 0.5) * sw
    sy = ((gv - 0.5) * MESH_OVERSCAN + 0.5) * sh

    half_w = max(8.0, float(radius_norm) * sw)
    half_h = max(8.0, float(radius_norm) * sh)
    sw_i = max(1, int(sw))
    sh_i = max(1, int(sh))
    min_span_w = min(2, sw_i)
    min_span_h = min(2, sh_i)
    x0 = max(0, min(sw_i - min_span_w, int(round(sx - half_w))))
    y0 = max(0, min(sh_i - min_span_h, int(round(sy - half_h))))
    x1 = max(x0 + min_span_w, min(sw_i, int(round(sx + half_w))))
    y1 = max(y0 + min_span_h, min(sh_i, int(round(sy + half_h))))
    return (x0, y0, x1, y1)


def compute_roi_pixel_diff(
    png_bytes_a: bytes,
    png_bytes_b: bytes,
    roi_box: tuple[int, int, int, int] | None = None,
    *,
    channel_threshold: int = 12,
) -> dict[str, float | int]:
    """Compare two compositor PNG screenshots inside an optional `(x0, y0, x1, y1)` ROI."""
    img_a = Image.open(io.BytesIO(png_bytes_a)).convert("RGB")
    img_b = Image.open(io.BytesIO(png_bytes_b)).convert("RGB")
    if img_b.size != img_a.size:
        img_b = img_b.resize(img_a.size, Image.Resampling.BILINEAR)

    if roi_box is not None:
        w, h = img_a.size
        x0 = max(0, min(w - 1, int(roi_box[0])))
        y0 = max(0, min(h - 1, int(roi_box[1])))
        x1 = max(x0 + 1, min(w, int(roi_box[2])))
        y1 = max(y0 + 1, min(h, int(roi_box[3])))
        img_a = img_a.crop((x0, y0, x1, y1))
        img_b = img_b.crop((x0, y0, x1, y1))

    bytes_a = img_a.tobytes()
    bytes_b = img_b.tobytes()
    total_pixels = max(1, len(bytes_a) // 3)
    sum_abs = 0
    changed = 0
    thresh = int(channel_threshold)

    for idx in range(0, len(bytes_a), 3):
        dr = abs(bytes_a[idx] - bytes_b[idx])
        dg = abs(bytes_a[idx + 1] - bytes_b[idx + 1])
        db = abs(bytes_a[idx + 2] - bytes_b[idx + 2])
        sum_abs += dr + dg + db
        if dr > thresh or dg > thresh or db > thresh:
            changed += 1

    mean_abs_diff = sum_abs / (total_pixels * 3.0)
    return {
        "mean_abs_diff": round(mean_abs_diff, 4),
        "changed_pixels": changed,
        "total_pixels": total_pixels,
        "changed_ratio": round(changed / total_pixels, 4),
    }


def is_png_non_blank(png_bytes: bytes, *, min_luma_std: float = 3.0) -> bool:
    """Verify a screenshot PNG has meaningful visual variance (not a solid black/blank frame)."""
    img = Image.open(io.BytesIO(png_bytes)).convert("L")
    img.thumbnail((64, 64))
    data = img.tobytes()
    if not data:
        return False
    mean = sum(data) / len(data)
    var = sum((v - mean) ** 2 for v in data) / len(data)
    return math.sqrt(var) >= min_luma_std


# ---------------------------------------------------------------------------
# Design Craft & Gate Auditors (Matching PROJECT.md & T2_01–T2_11)
# ---------------------------------------------------------------------------

def audit_zero_transition_all(page: Page) -> list[str]:
    """Scan all stylesheets and computed interactive styles for forbidden `transition: all`."""
    result = page.evaluate(
        """() => {
            const violations = [];
            const visitRules = (rules, sheetLabel) => {
                if (!rules) return;
                for (const rule of rules) {
                    if (rule.cssRules) visitRules(rule.cssRules, sheetLabel);
                    if (!rule.style) continue;
                    const tp = (rule.style.getPropertyValue('transition-property') || '').trim().toLowerCase();
                    const tr = (rule.style.getPropertyValue('transition') || '').trim().toLowerCase();
                    if (tp && tp.split(',').some((p) => p.trim() === 'all')) {
                        violations.push(`stylesheet(${sheetLabel}) ${rule.selectorText || ''}: transition-property=${tp}`);
                    } else if (tr && !tr.startsWith('none') && /(^|,|\\s)all(\\s|,|$)/.test(tr)) {
                        violations.push(`stylesheet(${sheetLabel}) ${rule.selectorText || ''}: transition=${tr}`);
                    }
                }
            };
            for (let i = 0; i < document.styleSheets.length; i++) {
                const sheet = document.styleSheets[i];
                try {
                    visitRules(sheet.cssRules, sheet.href || `inline#${i}`);
                } catch (_err) {
                    // ignore cross-origin sheets if any
                }
            }
            const els = document.querySelectorAll(
                'button, a, input, textarea, select, [role="tab"], [role="dialog"], [role="menuitem"], [style*="transition"]'
            );
            for (const el of els) {
                const rect = el.getBoundingClientRect();
                if (rect.width < 1 || rect.height < 1) continue;
                const cs = getComputedStyle(el);
                const props = cs.transitionProperty.split(',').map((s) => s.trim().toLowerCase());
                const durs = cs.transitionDuration.split(',').map((s) => parseFloat(s) || 0);
                for (let i = 0; i < props.length; i++) {
                    const dur = durs[i % Math.max(1, durs.length)] || 0;
                    if (props[i] === 'all' && dur > 0) {
                        const label = el.getAttribute('aria-label') || (el.textContent || '').trim().slice(0, 24) || el.tagName;
                        violations.push(`computed(${label}): transition-property=all duration=${dur}s`);
                    }
                }
            }
            return violations;
        }"""
    )
    return list(result or [])


def audit_wcag_aa_ctas(page: Page) -> dict[str, Any]:
    """Check alpha-composited WCAG 2.1 contrast (`>= 4.5:1`) on visible solid primary/danger CTAs."""
    return page.evaluate(
        """() => {
            const parseRgba = (str) => {
                if (!str) return null;
                const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?\\s*\\)/i);
                if (!m) return null;
                return { r: parseFloat(m[1]), g: parseFloat(m[2]), b: parseFloat(m[3]), a: m[4] !== undefined ? parseFloat(m[4]) : 1 };
            };
            const blend = (fg, bg) => {
                const a = fg.a;
                return {
                    r: fg.r * a + bg.r * (1 - a),
                    g: fg.g * a + bg.g * (1 - a),
                    b: fg.b * a + bg.b * (1 - a),
                    a: 1,
                };
            };
            const relLum = (c) => {
                const ch = [c.r, c.g, c.b].map((v) => {
                    const s = Math.max(0, Math.min(255, v)) / 255;
                    return s <= 0.03928 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
                });
                return 0.2126 * ch[0] + 0.7152 * ch[1] + 0.0722 * ch[2];
            };
            const contrast = (c1, c2) => {
                const l1 = relLum(c1);
                const l2 = relLum(c2);
                return (Math.max(l1, l2) + 0.05) / (Math.min(l1, l2) + 0.05);
            };
            const effectiveBg = (el) => {
                const chain = [];
                let cur = el;
                while (cur && cur.nodeType === 1) {
                    const c = parseRgba(getComputedStyle(cur).backgroundColor);
                    if (c && c.a > 0) chain.push(c);
                    cur = cur.parentElement;
                }
                let acc = { r: 255, g: 255, b: 255, a: 1 };
                for (let i = chain.length - 1; i >= 0; i--) {
                    acc = blend(chain[i], acc);
                }
                return acc;
            };
            const pageBg = effectiveBg(document.body || document.documentElement);
            const resolveTokenColor = (varName) => {
                const raw = getComputedStyle(document.documentElement).getPropertyValue(varName).trim();
                if (!raw) return null;
                const probe = document.createElement('div');
                probe.style.position = 'fixed';
                probe.style.visibility = 'hidden';
                probe.style.backgroundColor = `var(${varName})`;
                document.body.appendChild(probe);
                const bg = getComputedStyle(probe).backgroundColor;
                probe.remove();
                const parsed = parseRgba(bg);
                if (!parsed || parsed.a <= 0.01) return null;
                const blended = parsed.a < 0.999 ? blend(parsed, pageBg) : parsed;
                return { ...blended, raw: parsed };
            };
            const stripRaw = (c) => (c ? { r: c.r, g: c.g, b: c.b, a: c.a } : null);
            const colorClose = (a, b, tol = 16) => (
                Boolean(a) && Boolean(b) &&
                a.a > 0.01 && b.a > 0.01 &&
                Math.abs(a.r - b.r) <= tol &&
                Math.abs(a.g - b.g) <= tol &&
                Math.abs(a.b - b.b) <= tol
            );
            const matchesToken = (bg, ownBg, token) => (
                Boolean(token) && (
                    colorClose(bg, token) ||
                    colorClose(ownBg, token) ||
                    (Boolean(token.raw) && colorClose(ownBg, token.raw))
                )
            );

            const accentMain = resolveTokenColor('--accent-main');
            const accentFill = resolveTokenColor('--accent-fill');
            const dangerMain = resolveTokenColor('--danger-main');
            const accentInk = resolveTokenColor('--accent-ink');
            const accentFillInk = resolveTokenColor('--accent-fill-ink');
            const dangerInk = resolveTokenColor('--danger-ink');

            const violations = [];
            let checked = 0;

            // 1. Always audit core token pairs directly (even when CTA buttons are currently off-screen)
            const tokenPairs = [
                { name: '--accent-main / --accent-ink', bg: accentMain, fg: accentInk },
                { name: '--danger-main / --danger-ink', bg: dangerMain, fg: dangerInk },
            ];
            if (accentFill && accentFillInk) {
                tokenPairs.push({ name: '--accent-fill / --accent-fill-ink', bg: accentFill, fg: accentFillInk });
            }
            for (const pair of tokenPairs) {
                if (!pair.bg || !pair.fg) continue;
                const ratio = contrast(pair.fg, pair.bg);
                checked += 1;
                if (ratio < 4.5) {
                    violations.push({
                        label: pair.name,
                        ratio: Number(ratio.toFixed(2)),
                        fg: stripRaw(pair.fg),
                        bg: stripRaw(pair.bg),
                    });
                }
            }

            // 2. Audit every visible enabled solid primary/danger CTA button on screen
            const buttons = document.querySelectorAll('button, a[role="button"], [type="submit"]');
            for (const btn of buttons) {
                if (btn.disabled || btn.getAttribute('aria-disabled') === 'true') continue;
                const rect = btn.getBoundingClientRect();
                if (rect.width < 8 || rect.height < 8) continue;
                const cs = getComputedStyle(btn);
                if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.5) continue;
                const ownBg = parseRgba(cs.backgroundColor);
                if (!ownBg || ownBg.a < 0.85) continue;
                const bg = effectiveBg(btn);
                const isSolidCta =
                    matchesToken(bg, ownBg, accentMain) ||
                    matchesToken(bg, ownBg, dangerMain) ||
                    matchesToken(bg, ownBg, accentFill);
                if (!isSolidCta) continue;
                const fg = parseRgba(cs.color);
                if (!fg) continue;
                const effFg = fg.a < 1 ? blend(fg, bg) : fg;
                const ratio = contrast(effFg, bg);
                checked += 1;
                if (ratio < 4.5) {
                    const label = btn.getAttribute('aria-label') || (btn.textContent || '').trim().slice(0, 32) || btn.tagName;
                    violations.push({
                        label,
                        ratio: Number(ratio.toFixed(2)),
                        fg: effFg,
                        bg,
                    });
                }
            }

            return {
                checked,
                violations,
                palette: document.documentElement.getAttribute('data-palette') || '',
                theme: document.documentElement.getAttribute('data-theme') || 'day',
            };
        }"""
    )


def audit_strict_radii(page: Page) -> list[dict[str, Any]]:
    """Verify every visible surfaced element uses ONLY `{0, 6, 10, 16, 24}px` (±0.5) or pill/circle."""
    return page.evaluate(
        """() => {
            const ALLOWED = [0, 6, 10, 16, 24];
            const parseRgba = (str) => {
                if (!str) return null;
                const m = str.match(/rgba?\\(\\s*([\\d.]+)[,\\s]+([\\d.]+)[,\\s]+([\\d.]+)(?:[,/\\s]+([\\d.]+))?\\s*\\)/i);
                if (!m) return null;
                return { a: m[4] !== undefined ? parseFloat(m[4]) : 1 };
            };
            const isAllowed = (px) => ALLOWED.some((a) => Math.abs(px - a) <= 0.5);
            const violations = [];
            for (const el of document.querySelectorAll('*')) {
                const rect = el.getBoundingClientRect();
                if (rect.width < 1 || rect.height < 1) continue;
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) === 0) continue;

                const bg = parseRgba(cs.backgroundColor);
                const hasBg = Boolean(bg && bg.a > 0.01) || (cs.backgroundImage && cs.backgroundImage !== 'none');
                const hasBorder = (
                    parseFloat(cs.borderTopWidth) > 0 ||
                    parseFloat(cs.borderRightWidth) > 0 ||
                    parseFloat(cs.borderBottomWidth) > 0 ||
                    parseFloat(cs.borderLeftWidth) > 0
                );
                const hasShadow = cs.boxShadow && cs.boxShadow !== 'none';
                const isMedia = el.tagName === 'IMG' || el.tagName === 'CANVAS' || el.tagName === 'VIDEO';
                if (!hasBg && !hasBorder && !hasShadow && !isMedia) continue;

                const corners = [
                    parseFloat(cs.borderTopLeftRadius) || 0,
                    parseFloat(cs.borderTopRightRadius) || 0,
                    parseFloat(cs.borderBottomRightRadius) || 0,
                    parseFloat(cs.borderBottomLeftRadius) || 0,
                ];
                const minSide = Math.min(rect.width, rect.height);
                const isPillOrCircle = corners.every((c) => c >= 999 || (minSide > 0 && c >= minSide / 2 - 1));
                if (isPillOrCircle) continue;

                const bad = corners.filter((c) => !isAllowed(c));
                if (bad.length > 0) {
                    const label = el.getAttribute('aria-label') || (el.className && typeof el.className === 'string' ? el.className.slice(0, 48) : '') || el.tagName;
                    violations.push({
                        tag: el.tagName,
                        label,
                        corners: corners.map((c) => Number(c.toFixed(1))),
                        size: [Math.round(rect.width), Math.round(rect.height)],
                    });
                }
            }
            return violations;
        }"""
    )


def audit_overflow_and_stage_overlap(page: Page) -> dict[str, Any]:
    """Check `scrollWidth - innerWidth == 0` and bounding-box collisions on stage overlay vs buttons."""
    return page.evaluate(
        """() => {
            const overflowPx = Math.max(0, document.documentElement.scrollWidth - window.innerWidth);
            const stage = document.querySelector('section[aria-label="角色具身舞台"]');
            const collisions = [];
            let overlayCount = 0;

            const boxOf = (el) => {
                const r = el.getBoundingClientRect();
                return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
            };
            const isVis = (el) => {
                const r = el.getBoundingClientRect();
                if (r.width < 2 || r.height < 2) return false;
                const cs = getComputedStyle(el);
                return cs.display !== 'none' && cs.visibility !== 'hidden' && parseFloat(cs.opacity) > 0.05;
            };
            const overlapArea = (a, b) => {
                const dx = Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left));
                const dy = Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
                return dx * dy;
            };

            if (stage) {
                const overlayNodes = Array.from(
                    document.querySelectorAll('[data-plugin-slot="stage_overlay"], [data-slot-host="stage_overlay"] > *')
                ).filter(isVis);
                overlayCount = overlayNodes.length;

                const stageButtons = Array.from(stage.querySelectorAll('button')).filter((btn) => {
                    if (!isVis(btn)) return false;
                    if (btn.closest('[data-plugin-slot="stage_overlay"], [data-slot-host="stage_overlay"]')) return false;
                    return true;
                });

                for (const ov of overlayNodes) {
                    const ob = boxOf(ov);
                    for (const btn of stageButtons) {
                        const bb = boxOf(btn);
                        const area = overlapArea(ob, bb);
                        if (area > 4) {
                            collisions.push({
                                type: 'overlay-vs-control',
                                area: Number(area.toFixed(1)),
                                overlay: (ov.textContent || '').trim().slice(0, 30),
                                button: btn.getAttribute('aria-label') || (btn.textContent || '').trim().slice(0, 30),
                            });
                        }
                    }
                }
            }
            return { overflowPx, overlayCount, collisions };
        }"""
    )


def audit_reduced_motion(page: Page) -> list[dict[str, Any]]:
    """Verify `button, .tx-surface, .tx-transform, .pet, .pet-face` durations are `<= 5ms`."""
    return page.evaluate(
        """() => {
            const parseMsList = (val) => (val || '0s').split(',').map((token) => {
                const t = token.trim().toLowerCase();
                if (!t) return 0;
                if (t.endsWith('ms')) return parseFloat(t) || 0;
                if (t.endsWith('s')) return (parseFloat(t) || 0) * 1000;
                return parseFloat(t) || 0;
            });
            const violations = [];
            const els = document.querySelectorAll('button, .tx-surface, .tx-transform, .pet, .pet-face');
            for (const el of els) {
                const rect = el.getBoundingClientRect();
                if (rect.width < 1 || rect.height < 1) continue;
                const cs = getComputedStyle(el);
                if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                const maxTr = Math.max(0, ...parseMsList(cs.transitionDuration));
                const maxAnim = Math.max(0, ...parseMsList(cs.animationDuration));
                if (maxTr > 5.0 || maxAnim > 5.0) {
                    const label = el.getAttribute('aria-label') || el.className || el.tagName;
                    violations.push({
                        label: String(label).slice(0, 48),
                        transitionMs: Number(maxTr.toFixed(2)),
                        animationMs: Number(maxAnim.toFixed(2)),
                    });
                }
            }
            return violations;
        }"""
    )


def audit_bundle_budget(repo_root: Path = REPO_ROOT) -> dict[str, Any]:
    """Audit `dist/` production bundle `< 500 KiB`, `>= 4` JS chunks, and versioned `dist/sw.js`."""
    dist_dir = Path(repo_root) / "dist"
    assets_dir = dist_dir / "assets"
    index_html = dist_dir / "index.html"
    sw_file = dist_dir / "sw.js"

    errors: list[str] = []
    if not dist_dir.is_dir() or not index_html.is_file():
        return {"ok": False, "errors": [f"Missing built dist/ at {dist_dir}"], "entry_bytes": 0, "js_chunks": 0}

    html_text = index_html.read_text(encoding="utf-8")
    entry_match = re.search(r'src="\./assets/(index-[^"]+\.js)"', html_text)
    if entry_match:
        entry_path = assets_dir / entry_match.group(1)
    else:
        candidates = sorted(assets_dir.glob("index-*.js"))
        entry_path = candidates[0] if candidates else None

    entry_bytes = entry_path.stat().st_size if (entry_path and entry_path.is_file()) else 0
    if entry_bytes <= 0:
        errors.append("Main entry bundle `dist/assets/index-*.js` not found")
    elif entry_bytes >= 512000:
        errors.append(f"Main entry bundle too large: {entry_bytes} bytes (>= 512000 B / 500 KiB cap)")

    js_chunks = list(assets_dir.glob("*.js")) if assets_dir.is_dir() else []
    if len(js_chunks) < 4:
        errors.append(f"Expected >= 4 split JS chunks in dist/assets/, found {len(js_chunks)}")

    sw_ok = False
    if not sw_file.is_file():
        errors.append("Missing `dist/sw.js`")
    else:
        sw_text = sw_file.read_text(encoding="utf-8")
        if "__XIAOTAO_SW_VERSION__" in sw_text:
            errors.append("`dist/sw.js` contains unexpanded `__XIAOTAO_SW_VERSION__` placeholder")
        cache_match = re.search(r"CACHE_NAME\s*=\s*['\"]([^'\"]+)['\"]", sw_text)
        if not cache_match or not cache_match.group(1).startswith("xiaotao-"):
            errors.append("`dist/sw.js` missing versioned `xiaotao-*` CACHE_NAME")
        else:
            sw_ok = True

    return {
        "ok": len(errors) == 0,
        "errors": errors,
        "entry_file": entry_path.name if entry_path else None,
        "entry_bytes": entry_bytes,
        "js_chunks": len(js_chunks),
        "sw_ok": sw_ok,
    }


# ---------------------------------------------------------------------------
# Page Telemetry & Isolated Session Manager
# ---------------------------------------------------------------------------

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
            self.failed_local_requests.append(f"{req.method} {url} ({req.failure})")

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


def assert_zero_page_errors(telemetry: PageTelemetry, label: str = "page") -> None:
    """Assert zero uncaught page errors or local console/HTTP errors."""
    problems: list[str] = []
    if telemetry.page_errors:
        problems.append(f"pageerror({len(telemetry.page_errors)}): {telemetry.page_errors[:3]}")
    if telemetry.console_errors:
        problems.append(f"console.error({len(telemetry.console_errors)}): {telemetry.console_errors[:3]}")
    if telemetry.failed_local_requests:
        problems.append(f"failed_requests({len(telemetry.failed_local_requests)}): {telemetry.failed_local_requests[:3]}")
    if telemetry.http_error_responses:
        problems.append(f"http_errors({len(telemetry.http_error_responses)}): {telemetry.http_error_responses[:3]}")
    if problems:
        raise AssertionError(f"[{label}] unexpected runtime error(s): " + "; ".join(problems))


class MuseSession:
    """Manages a Playwright Chromium instance and isolated per-test BrowserContexts."""

    def __init__(
        self,
        base_url: str,
        *,
        timeout_ms: int = 12000,
        screenshots_dir: Path | None = None,
    ) -> None:
        self.base_url = base_url.rstrip("/")
        self.timeout_ms = int(timeout_ms)
        self.screenshots_dir = Path(screenshots_dir) if screenshots_dir else None
        if self.screenshots_dir:
            self.screenshots_dir.mkdir(parents=True, exist_ok=True)
        self._pw: Playwright | None = None
        self._browser: Browser | None = None
        self.current_test_id: str = "unknown"

    def start(self) -> "MuseSession":
        if self._browser is None:
            self._pw = sync_playwright().start()
            self._browser = self._pw.chromium.launch(headless=True, args=CHROMIUM_LAUNCH_ARGS)
        return self

    def close(self) -> None:
        if self._browser is not None:
            try:
                self._browser.close()
            except Exception:
                pass
            self._browser = None
        if self._pw is not None:
            try:
                self._pw.stop()
            except Exception:
                pass
            self._pw = None

    def __enter__(self) -> "MuseSession":
        return self.start()

    def __exit__(self, exc_type: Any, exc: Any, tb: Any) -> None:
        self.close()

    @contextmanager
    def open_page(
        self,
        *,
        viewport: dict[str, int] | None = None,
        query: str = "",
        reduced_motion: str | None = None,
        color_scheme: str | None = None,
        init_script: str | None = None,
        extra_local_origins: list[str] | None = None,
    ) -> Iterator[tuple[Page, PageTelemetry]]:
        """Open an isolated BrowserContext + Page navigated to the app root."""
        self.start()
        assert self._browser is not None
        vp = viewport or MOBILE_VIEWPORT
        ctx_kwargs: dict[str, Any] = {
            "viewport": vp,
            "service_workers": "block",
            "accept_downloads": True,
        }
        if reduced_motion is not None:
            ctx_kwargs["reduced_motion"] = reduced_motion
        if color_scheme is not None:
            ctx_kwargs["color_scheme"] = color_scheme

        context: BrowserContext = self._browser.new_context(**ctx_kwargs)
        page = context.new_page()
        page.set_default_timeout(self.timeout_ms)

        for pattern in BLOCKED_EXTERNAL_PATTERNS:
            context.route(pattern, lambda route: route.abort("failed"))

        if init_script:
            context.add_init_script(init_script)

        origins = [self.base_url] + list(extra_local_origins or [])
        telemetry = PageTelemetry(local_origins=origins)
        telemetry.attach(page)

        url = f"{self.base_url}/{query.lstrip('/')}" if query else f"{self.base_url}/"
        try:
            page.goto(url, wait_until="domcontentloaded")
            wait_for_visible(
                page.locator('section[aria-label="角色具身舞台"]'),
                timeout_ms=max(self.timeout_ms, 15000),
                failure_message="Main companion stage (`section[aria-label='角色具身舞台']`) did not render",
            )
            page.wait_for_timeout(250)
            yield page, telemetry
        except Exception:
            if self.screenshots_dir:
                try:
                    page.screenshot(
                        path=str(self.screenshots_dir / f"{self.current_test_id}_fail.png"),
                        full_page=False,
                    )
                except Exception:
                    pass
            raise
        finally:
            try:
                context.close()
            except Exception:
                pass


# ---------------------------------------------------------------------------
# Opaque-Box UI Interaction & Telemetry Helpers
# ---------------------------------------------------------------------------

def open_app(
    session: MuseSession,
    *,
    viewport: dict[str, int] | None = None,
    query: str = "",
    reduced_motion: str | None = None,
    color_scheme: str | None = None,
    init_script: str | None = None,
    extra_local_origins: list[str] | None = None,
):
    """Convenience wrapper returning the `session.open_page(...)` context manager."""
    return session.open_page(
        viewport=viewport,
        query=query,
        reduced_motion=reduced_motion,
        color_scheme=color_scheme,
        init_script=init_script,
        extra_local_origins=extra_local_origins,
    )


def first_visible(locator: Locator) -> Locator | None:
    """Return the first currently visible match of a Locator, or None."""
    try:
        count = locator.count()
    except Exception:
        return None
    for idx in range(min(count, 24)):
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
    """Wait for a visible matching element, converting PlaywrightTimeoutError into AssertionError."""
    target = locator.filter(visible=True).first
    try:
        if timeout_ms is None:
            target.wait_for(state="visible")
        else:
            target.wait_for(state="visible", timeout=timeout_ms)
    except PlaywrightTimeoutError as exc:
        raise AssertionError(failure_message) from exc
    return target


def wait_for_drawer_settled(page: Page, dialog: Locator, timeout_ms: int = 2500) -> Locator:
    """Wait until slide-in transform finishes so bounding boxes and clicks are stable."""
    deadline = time.monotonic() + timeout_ms / 1000.0
    prev_box: dict[str, float] | None = None
    while time.monotonic() < deadline:
        try:
            box = dialog.bounding_box()
        except Exception:
            box = None
        if box and box["width"] > 80 and box["height"] > 80:
            if prev_box is not None:
                if abs(box["x"] - prev_box["x"]) <= 0.6 and abs(box["y"] - prev_box["y"]) <= 0.6:
                    return dialog
            prev_box = box
        page.wait_for_timeout(45)
    return dialog


def open_appearance_sheet(page: Page, timeout_ms: int | None = None) -> Locator:
    """Open the Muse `外观` sheet via preserved `aria-label='外观与主题'` navigation control."""
    btn = wait_for_visible(
        page.locator('button[aria-label="外观与主题"]'),
        timeout_ms=timeout_ms,
        failure_message="Appearance trigger button (`aria-label='外观与主题'`) not visible",
    )
    btn.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Appearance sheet dialog (`[role='dialog']`) did not open",
    )
    return wait_for_drawer_settled(page, dialog)


def open_side_sheet(page: Page, timeout_ms: int | None = None) -> Locator:
    """Open the Muse `SideSheet` via preserved `aria-label='打开侧边栏'` header trigger."""
    btn = wait_for_visible(
        page.locator('button[aria-label="打开侧边栏"]'),
        timeout_ms=timeout_ms,
        failure_message="SideSheet trigger (`aria-label='打开侧边栏'`) not visible",
    )
    btn.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="SideSheet drawer (`[role='dialog']`) did not open",
    )
    return wait_for_drawer_settled(page, dialog)


def open_character_studio(page: Page, timeout_ms: int | None = None) -> Locator:
    """Open `CharacterStudioDrawer` via preserved `button[title='切换或定制角色']` trigger."""
    btn = first_visible(page.locator('button[title="切换或定制角色"]'))
    if btn is None:
        btn = wait_for_visible(
            page.locator('button[aria-label="切换或定制角色"]'),
            timeout_ms=timeout_ms,
            failure_message="Character Studio trigger (`切换或定制角色`) not visible",
        )
    btn.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        timeout_ms=timeout_ms,
        failure_message="Character Studio drawer (`[role='dialog']`) did not open",
    )
    return wait_for_drawer_settled(page, dialog)


def open_interact_menu(page: Page, timeout_ms: int | None = None) -> Locator:
    """Open the `🎁` `InteractMenu` popover via `button[aria-label='和 TA 互动']`."""
    btn = wait_for_visible(
        page.locator('button[aria-label="和 TA 互动"]'),
        timeout_ms=timeout_ms,
        failure_message="InteractMenu gift button (`aria-label='和 TA 互动'`) not visible",
    )
    btn.click()
    return wait_for_visible(
        page.locator('[role="menu"][aria-label="互动小动作"]'),
        timeout_ms=timeout_ms or 2500,
        failure_message="InteractMenu (`[role='menu'][aria-label='互动小动作']`) did not open",
    )


def close_top_dialog(page: Page, timeout_sec: float = 3.0) -> None:
    """Close the topmost `[role='dialog']` via its close button or `Escape` and wait until overlay detaches."""
    close_btn = first_visible(
        page.locator('[role="dialog"] button[aria-label="关闭面板"], [role="dialog"] button[aria-label="关闭"]')
    )
    if close_btn is not None:
        close_btn.click()
    else:
        page.keyboard.press("Escape")
    deadline = time.monotonic() + timeout_sec
    while time.monotonic() < deadline:
        dialog_vis = first_visible(page.locator('[role="dialog"]'))
        overlay_vis = first_visible(page.locator('[data-vaul-overlay]'))
        if dialog_vis is None and overlay_vis is None:
            page.wait_for_timeout(120)
            return
        page.wait_for_timeout(50)
    page.keyboard.press("Escape")
    page.wait_for_timeout(200)


def open_settings_and_configure_provider(
    page: Page,
    *,
    base_url: str,
    api_key: str = "sk-e2e-muse-12345678",
    model: str | None = None,
) -> None:
    """Configure custom Base URL & API key via the real `SettingsModal` UI."""
    btn = wait_for_visible(
        page.locator('button[aria-label="连接与模型设置"]'),
        failure_message="Settings button (`aria-label='连接与模型设置'`) not visible",
    )
    btn.click()
    dialog = wait_for_visible(
        page.locator('[role="dialog"]'),
        failure_message="Settings dialog did not open",
    )
    wait_for_drawer_settled(page, dialog)

    url_input = first_visible(
        dialog.locator(
            'input[placeholder*="http"], input[placeholder*="Base URL"], '
            'input[aria-label*="Base URL"], input[aria-label*="接口地址"]'
        )
    )
    if url_input is None:
        raise AssertionError("Custom Base URL input not visible inside SettingsModal")
    url_input.fill(base_url)

    key_input = first_visible(
        dialog.locator('input[placeholder*="sk-"], input[placeholder*="本地"], input[type="password"]')
    )
    if key_input is None:
        raise AssertionError("API Key input not visible inside SettingsModal")
    key_input.fill(api_key)

    if model is not None:
        model_input = first_visible(
            dialog.locator(
                'input[placeholder*="deepseek-" i]:not([placeholder*="http"]), '
                'input[aria-label*="对话模型"], input[aria-label*="文本模型"]'
            )
        )
        if model_input is not None:
            model_input.fill(model)

    save_btn = wait_for_visible(
        dialog.get_by_role("button", name=re.compile("^保存")).first,
        failure_message="Save button not visible inside SettingsModal",
    )
    save_btn.click()
    page.wait_for_timeout(200)
    close_top_dialog(page)


def send_chat_message(page: Page, text: str) -> None:
    """Fill composer textarea and click preserved Send button."""
    textarea = wait_for_visible(
        page.locator('textarea[aria-label="输入消息"]'),
        failure_message="Composer textarea (`aria-label='输入消息'`) not visible",
    )
    textarea.fill(text)
    send_btn = wait_for_visible(
        page.locator('button[aria-label="发送消息"]'),
        failure_message="Send button (`aria-label='发送消息'`) not visible",
    )
    send_btn.click()


def get_avatar_state(page: Page) -> dict[str, Any] | None:
    """Read `window.__avatarState` safely (returns None on baseline where it is undefined)."""
    try:
        val = page.evaluate("() => window.__avatarState ?? null")
    except PlaywrightError:
        return None
    return val if isinstance(val, dict) else None


def require_avatar_state_v2(
    page: Page,
    *,
    context_label: str = "living avatar",
    wait_ms: int = 1200,
) -> dict[str, Any]:
    """Wait briefly for M2 `window.__avatarState` (version >= 2) or fail with crisp diagnostic message."""
    deadline = time.monotonic() + wait_ms / 1000.0
    last_state: dict[str, Any] | None = None
    while time.monotonic() < deadline:
        state = get_avatar_state(page)
        last_state = state
        if state and int(state.get("version") or 0) >= 2 and int(state.get("frameCount") or 0) >= 1:
            return state
        page.wait_for_timeout(40)
    raise AssertionError(
        f"[M2 Contract Gap — {context_label}] Expected `window.__avatarState` (version>=2, frameCount>=1) "
        f"from upgraded living-avatar engine, got: {last_state!r}"
    )


def box_intersection_area(a: dict[str, float] | None, b: dict[str, float] | None) -> float:
    """Compute pixel intersection area between two Playwright `bounding_box()` dicts."""
    if not a or not b:
        return 0.0
    dx = max(0.0, min(a["x"] + a["width"], b["x"] + b["width"]) - max(a["x"], b["x"]))
    dy = max(0.0, min(a["y"] + a["height"], b["y"] + b["height"]) - max(a["y"], b["y"]))
    return dx * dy


def stage_screenshot_with_box(page: Page) -> tuple[bytes, dict[str, float]]:
    """Capture compositor PNG bytes and bounding box of `.livephoto-stage` (or `.stage-canvas-host`)."""
    target = first_visible(page.locator(".livephoto-stage"))
    if target is None:
        target = wait_for_visible(
            page.locator(".stage-canvas-host"),
            failure_message="Neither `.livephoto-stage` nor `.stage-canvas-host` is visible",
        )
    box = target.bounding_box()
    if not box or box["width"] < 20 or box["height"] < 20:
        raise AssertionError(f"Stage bounding box invalid: {box!r}")
    png_bytes = target.screenshot(type="png")
    return png_bytes, box
