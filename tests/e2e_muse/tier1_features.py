"""Tier 1 — Core Meta Muse Feature Verification (25 Opaque-Box Cases: M1_01 – M1_25).

Covers all 5 core feature groups:
- Group A (M1_01–M1_05): Autonomous Living Avatar (blink, thinking, listening, speaking, ambient/sleepy)
- Group B (M1_06–M1_10): User-Uploaded Photo Interactivity & Actions (auto-rig, pat, poke, double-tap heart, hug & 6 InteractMenu actions)
- Group C (M1_11–M1_15): Muse Mobile & Desktop Layout (3-zone floating header, 56px Icon Rail workbench, stage sizes/grabber, in-bubble quick replies & status card, quote-reply strip)
- Group D (M1_16–M1_20): Dopamine Cream Palette System & Tactile Feedback (8 swatches, Day/Night/System, tactile particles, iPhone silhouette preview, single-row 8-swatch Slot-0 auto ring)
- Group E (M1_21–M1_25): Q-Mini Composer Pet & Muse Navigation Surfaces (perch clearance, state sync w/o scaleY squash, push-slide SideSheet, 5-slot CharacterStudio + 3-point calibration, P1 Video Loop Pool)
"""

from __future__ import annotations

import math
import re
import tempfile
import time
from pathlib import Path

from playwright.sync_api import TimeoutError as PlaywrightTimeoutError

from .harness import (
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    DelayedSSEServer,
    MuseSession,
    MuseTestCase,
    assert_zero_page_errors,
    box_intersection_area,
    close_top_dialog,
    compute_roi_pixel_diff,
    first_visible,
    get_avatar_state,
    is_png_non_blank,
    make_synthetic_portrait_png,
    make_valid_webm_clip,
    open_app,
    open_appearance_sheet,
    open_character_studio,
    open_interact_menu,
    open_settings_and_configure_provider,
    open_side_sheet,
    project_rig_to_stage_roi,
    require_avatar_state_v2,
    send_chat_message,
    stage_screenshot_with_box,
    wait_for_visible,
)


def _eye_band_roi(box: dict[str, float], face_rig: dict | None, img_w: int = 384, img_h: int = 384) -> tuple[int, int, int, int]:
    rig = face_rig or {}
    left_eye = rig.get("leftEye") or {"x": 0.43, "y": 0.34}
    right_eye = rig.get("rightEye") or {"x": 0.57, "y": 0.34}
    lx0, ly0, lx1, ly1 = project_rig_to_stage_roi(
        box["width"], box["height"], img_w, img_h, left_eye["x"], left_eye["y"], radius_norm=0.09
    )
    rx0, ry0, rx1, ry1 = project_rig_to_stage_roi(
        box["width"], box["height"], img_w, img_h, right_eye["x"], right_eye["y"], radius_norm=0.09
    )
    return (min(lx0, rx0), min(ly0, ry0), max(lx1, rx1), max(ly1, ry1))


def _cheek_roi(box: dict[str, float], face_rig: dict | None, side: int = -1, img_w: int = 384, img_h: int = 384) -> tuple[int, int, int, int]:
    rig = face_rig or {}
    eye = (rig.get("leftEye") if side <= 0 else rig.get("rightEye")) or {"x": 0.43 if side <= 0 else 0.57, "y": 0.34}
    mouth = rig.get("mouth") or {"x": 0.50, "y": 0.46}
    cx = max(0.12, min(0.88, float(eye["x"]) + (-0.03 if side <= 0 else 0.03)))
    cy = max(0.12, min(0.88, (float(eye["y"]) + float(mouth["y"])) * 0.52))
    return project_rig_to_stage_roi(box["width"], box["height"], img_w, img_h, cx, cy, radius_norm=0.11)


def _mouth_roi(box: dict[str, float], face_rig: dict | None, img_w: int = 384, img_h: int = 384) -> tuple[int, int, int, int]:
    rig = face_rig or {}
    mouth = rig.get("mouth") or {"x": 0.50, "y": 0.46}
    return project_rig_to_stage_roi(box["width"], box["height"], img_w, img_h, mouth["x"], mouth["y"], radius_norm=0.10)


def _click_avatar_size_button(dialog, label: str) -> None:
    btn = first_visible(dialog.get_by_role("button", name=re.compile(rf"^{re.escape(label)}$")))
    if btn is None:
        # Support Muse picker card that may reveal options on click
        picker = first_visible(dialog.get_by_role("button", name=re.compile("虚拟形象大小|头像大小")))
        if picker is not None:
            picker.click()
            dialog.page.wait_for_timeout(150)
            btn = first_visible(dialog.get_by_role("button", name=re.compile(rf"^{re.escape(label)}$")))
    if btn is None:
        raise AssertionError(f"Avatar size button `{label}` not found inside AppearanceSheet")
    btn.click()
    dialog.page.wait_for_timeout(180)


# ===========================================================================
# Group A — Autonomous Living Avatar (M1_01 – M1_05)
# ===========================================================================

def m1_01_autonomous_blink_telemetry_and_eye_roi_diff(session: MuseSession) -> None:
    """Autonomous biological blinking fires on its own and visibly alters eye-ROI pixels."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        state = require_avatar_state_v2(page, context_label="M1_01 autonomous blink")

        # Wait for open-eye baseline idle frame
        deadline = time.monotonic() + 3.0
        while time.monotonic() < deadline:
            state = get_avatar_state(page) or state
            if (
                int(state.get("frameCount") or 0) >= 5
                and float(state.get("blinkL") or 0) < 0.05
                and float(state.get("blinkR") or 0) < 0.05
            ):
                break
            page.wait_for_timeout(30)

        initial_blinks = int(state.get("blinkCount") or 0)
        frame_open, box = stage_screenshot_with_box(page)
        assert is_png_non_blank(frame_open), "Stage canvas rendered blank before blink capture"

        # Wait for an autonomous natural blink (biological cadence 2.5–6.2s).
        # Allow up to 3 autonomous blink capture attempts in case SwiftShader screenshot
        # latency misses the transient 195ms peak on attempt 1.
        captured_diff = None
        captured_state: dict = {}
        captured_attr = None
        captured_roi = None
        for attempt in range(3):
            page.wait_for_function(
                """() => {
                    const s = window.__avatarState;
                    const stage = document.querySelector('.livephoto-stage');
                    if (!s) return false;
                    return (
                        s.blinkL >= 0.40 ||
                        s.blinkR >= 0.40 ||
                        (stage && stage.getAttribute('data-blink-active') === 'true')
                    );
                }""",
                timeout=8500,
                polling=16,
            )
            frame_blink, _ = stage_screenshot_with_box(page)
            captured_state = get_avatar_state(page) or {}
            captured_attr = page.locator(".livephoto-stage").first.get_attribute("data-blink-active")
            captured_roi = _eye_band_roi(box, captured_state.get("faceRig"))
            captured_diff = compute_roi_pixel_diff(frame_open, frame_blink, captured_roi)

            blink_peak = max(float(captured_state.get("blinkL") or 0), float(captured_state.get("blinkR") or 0))
            blink_count_after = int(captured_state.get("blinkCount") or 0)
            telemetry_ok = blink_peak >= 0.35 or blink_count_after >= initial_blinks + 1
            visual_ok = captured_diff["mean_abs_diff"] >= 3.0 or captured_diff["changed_ratio"] >= 0.04
            if telemetry_ok and visual_ok:
                break

            if attempt < 2:
                # Re-anchor open-eye baseline once eyelids reopen before next autonomous blink
                page.wait_for_function(
                    "() => window.__avatarState && window.__avatarState.blinkL < 0.05 && window.__avatarState.blinkR < 0.05",
                    timeout=2000,
                    polling=25,
                )
                frame_open, box = stage_screenshot_with_box(page)

        assert captured_attr in ("true", "false"), (
            f"Expected `.livephoto-stage[data-blink-active]` attribute to be exposed, got {captured_attr!r}"
        )
        blink_peak = max(float(captured_state.get("blinkL") or 0), float(captured_state.get("blinkR") or 0))
        blink_count_after = int(captured_state.get("blinkCount") or 0)
        assert blink_peak >= 0.35 or blink_count_after >= initial_blinks + 1, (
            f"Autonomous blink did not register in telemetry: initial_count={initial_blinks}, state={captured_state!r}"
        )
        assert captured_diff is not None and (
            captured_diff["mean_abs_diff"] >= 3.0 or captured_diff["changed_ratio"] >= 0.04
        ), (
            f"Eye-ROI visual diff too small during blink across 3 attempts (blink not visibly rendered): "
            f"diff={captured_diff!r}, eye_roi={captured_roi}, state={captured_state!r}"
        )
        assert_zero_page_errors(telemetry, "M1_01")


def m1_02_thinking_gaze_tilt_and_pixel_diff(session: MuseSession) -> None:
    """In-flight prompt holds `thinking` with upward-sideways gaze, head tilt, aura & pixel diff."""
    with DelayedSSEServer(
        hold_before_first_chunk=True,
        reply_chunks=["我们可以先去海边散步，", "再找一家温暖的咖啡馆坐一会儿。"],
        chunk_delay_sec=0.08,
    ) as sse:
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M1_02 thinking choreography")
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            frame_idle, box = stage_screenshot_with_box(page)
            send_chat_message(page, "帮我想三个周末去海边放松的小计划")
            assert sse.wait_for_request(timeout=5.0), "Prompt did not reach local DelayedSSEServer"

            # Wait for FSM to enter thinking + spring settle
            page.wait_for_function(
                """() => {
                    const s = window.__avatarState;
                    const stage = document.querySelector('.livephoto-stage');
                    return Boolean(
                        s &&
                        (s.fsmState === 'thinking' || (stage && stage.getAttribute('data-fsm-state') === 'thinking'))
                    );
                }""",
                timeout=3000,
                polling=25,
            )
            page.wait_for_timeout(380)

            think_state = get_avatar_state(page) or {}
            frame_thinking, _ = stage_screenshot_with_box(page)
            fsm_attr = page.locator(".livephoto-stage").first.get_attribute("data-fsm-state")

            assert think_state.get("fsmState") == "thinking" or fsm_attr == "thinking", (
                f"Expected `thinking` FSM state while awaiting SSE first byte, got state={think_state!r}, attr={fsm_attr!r}"
            )
            gaze = think_state.get("eyeGaze") or {}
            gaze_x = abs(float(gaze.get("x") or 0.0))
            gaze_y = float(gaze.get("y") or 0.0)
            head_roll = abs(float(think_state.get("headRoll") or 0.0))
            aura = float(think_state.get("thinkingAura") or 0.0)

            assert gaze_x >= 0.30 and gaze_y <= -0.22, (
                f"Expected contemplative upward-sideways gaze (|x|>=0.30, y<=-0.22), got eyeGaze={gaze!r}"
            )
            assert head_roll >= 0.045, (
                f"Expected noticeable thinking head tilt (|headRoll|>=0.045 rad), got {head_roll:.4f}"
            )
            assert aura >= 0.45, f"Expected thinkingAura >= 0.45 in thinking state, got {aura:.3f}"

            face_roi = project_rig_to_stage_roi(box["width"], box["height"], 384, 384, 0.50, 0.40, radius_norm=0.28)
            diff = compute_roi_pixel_diff(frame_idle, frame_thinking, face_roi)
            assert diff["mean_abs_diff"] >= 2.8 or diff["changed_ratio"] >= 0.04, (
                f"Thinking pose produced insufficient visual change on stage: diff={diff!r}"
            )

            # Release SSE stream and confirm clean return to idle
            sse.release()
            wait_for_visible(
                page.get_by_text("海边散步"),
                timeout_ms=6000,
                failure_message="Released SSE response text did not render in chat",
            )
            page.wait_for_timeout(450)
            after_state = get_avatar_state(page) or {}
            assert after_state.get("fsmState") != "thinking" and float(after_state.get("thinkingAura") or 0) <= 0.15, (
                f"Avatar remained stuck in thinking after reply finished: {after_state!r}"
            )
            assert_zero_page_errors(telemetry, "M1_02")


def m1_03_listening_user_typing_state(session: MuseSession) -> None:
    """Typing in the composer transitions avatar into `listening` gaze and decays cleanly."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M1_03 listening/typing state")

        textarea = wait_for_visible(page.locator('textarea[aria-label="输入消息"]'))
        textarea.click()
        textarea.type("今天心情还不错，想跟你说一件有趣的小事", delay=25)

        page.wait_for_function(
            """() => {
                const s = window.__avatarState;
                const stage = document.querySelector('.livephoto-stage');
                return Boolean(
                    s &&
                    (s.fsmState === 'listening' || (stage && stage.getAttribute('data-fsm-state') === 'listening'))
                );
            }""",
            timeout=2500,
            polling=25,
        )
        page.wait_for_timeout(220)
        state = get_avatar_state(page) or {}
        gaze = state.get("eyeGaze") or {}
        assert state.get("fsmState") == "listening", f"Expected fsmState='listening' while typing, got {state!r}"
        assert float(gaze.get("y") or 0.0) >= 0.10, (
            f"Expected downward attentive gaze toward composer (eyeGaze.y >= 0.10), got {gaze!r}"
        )

        # Clear input and wait for inactivity decay back to idle
        textarea.fill("")
        page.wait_for_function(
            "() => window.__avatarState && window.__avatarState.fsmState !== 'listening'",
            timeout=4000,
            polling=50,
        )
        assert_zero_page_errors(telemetry, "M1_03")


def m1_04_speaking_silent_text_cadence_lip_sync(session: MuseSession) -> None:
    """Streaming text with TTS OFF drives silent text-cadence mouth motion + mouth-ROI diff."""
    with DelayedSSEServer(
        hold_before_first_chunk=False,
        chunk_delay_sec=0.14,
        reply_chunks=[
            "海风轻轻吹过来的时候，",
            "我们可以沿着木栈道慢慢走，",
            "顺便分享一杯冰冰凉凉的蜜桃汽水呀！",
            "晚霞落下来一定会特别温柔。",
        ],
    ) as sse:
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M1_04 silent text-cadence speaking")
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            # Confirm TTS voice output is OFF so mouth motion is purely text-cadence driven
            tts_btn = first_visible(page.locator('button[data-voice-output-toggle="true"]'))
            if tts_btn is not None and (tts_btn.get_attribute("aria-label") or "") == "关闭语音朗读":
                tts_btn.click()
                page.wait_for_timeout(120)

            frame_idle, box = stage_screenshot_with_box(page)
            send_chat_message(page, "给我讲一段关于海边晚霞的话吧")

            peak_mouth = 0.0
            saw_speaking = False
            frame_speaking: bytes | None = None
            peak_rig = None

            deadline = time.monotonic() + 5.0
            while time.monotonic() < deadline:
                st = get_avatar_state(page) or {}
                m_open = float(st.get("mouthOpen") or 0.0)
                if st.get("fsmState") == "speaking":
                    saw_speaking = True
                if m_open > peak_mouth:
                    peak_mouth = m_open
                    peak_rig = st.get("faceRig")
                    if m_open >= 0.08:
                        frame_speaking, _ = stage_screenshot_with_box(page)
                if saw_speaking and peak_mouth >= 0.14 and frame_speaking is not None:
                    break
                page.wait_for_timeout(35)

            assert saw_speaking, "Avatar never entered `speaking` FSM state during text streaming"
            assert peak_mouth >= 0.08, (
                f"Silent text-cadence lip-sync failed to drive mouthOpen >= 0.08 (peak={peak_mouth:.4f})"
            )
            assert frame_speaking is not None, "Could not capture speaking frame at active mouthOpen"

            mouth_roi = _mouth_roi(box, peak_rig)
            diff = compute_roi_pixel_diff(frame_idle, frame_speaking, mouth_roi)
            assert diff["mean_abs_diff"] >= 2.2 or diff["changed_ratio"] >= 0.025, (
                f"Mouth-ROI visual diff too low during speaking: diff={diff!r}, roi={mouth_roi}"
            )

            # Wait for stream completion and verify clean mouth zeroing
            wait_for_visible(
                page.get_by_text("晚霞落下来"),
                timeout_ms=6000,
                failure_message="Final streaming chunk did not appear",
            )
            page.wait_for_function(
                "() => window.__avatarState && window.__avatarState.mouthOpen <= 0.05 && window.__avatarState.fsmState !== 'speaking'",
                timeout=2000,
                polling=30,
            )
            assert_zero_page_errors(telemetry, "M1_04")


def m1_05_ambient_micro_and_sleepy_night_state(session: MuseSession) -> None:
    """Idle exposes `ambient_micro` telemetry and night canvas enters drowsy `sleepy` state."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        state = require_avatar_state_v2(page, context_label="M1_05 ambient_micro & sleepy")
        stage = page.locator(".livephoto-stage").first
        amb_attr = stage.get_attribute("data-ambient-micro")
        assert amb_attr is not None, (
            "[M2 Contract Gap] `.livephoto-stage` missing `data-ambient-micro` attribute"
        )
        assert "ambientMicro" in state, (
            f"[M2 Contract Gap] `window.__avatarState` missing `ambientMicro` field: {list(state.keys())}"
        )

        # Observe autonomous frame progression and wait up to 14.0s for an ambient micro-act
        # (spec cooldown is 5.5s–12.5s in idle).
        start_frames = int(state.get("frameCount") or 0)
        saw_micro = None
        deadline = time.monotonic() + 14.0
        while time.monotonic() < deadline:
            cur = get_avatar_state(page) or {}
            micro = cur.get("ambientMicro")
            if micro and micro != "none":
                saw_micro = micro
                break
            page.wait_for_timeout(80)

        after_idle = get_avatar_state(page) or {}
        assert int(after_idle.get("frameCount") or 0) > start_frames + 10, (
            f"Avatar render loop is not advancing in idle (start={start_frames}, after={after_idle.get('frameCount')})"
        )
        assert saw_micro is not None, (
            f"No autonomous `ambientMicro` micro-action occurred within 14.0s of idle (last state={after_idle!r})"
        )

        # Switch to Night canvas AND trigger `说晚安` (`night`) via InteractMenu,
        # which per spec enters sleepyDroop >= 0.25 and transitions into an 8s `sleepy` tail.
        night_btn = wait_for_visible(page.locator('button[aria-label="切换日夜画布"]'))
        night_btn.click()
        page.wait_for_function(
            "() => document.documentElement.getAttribute('data-theme') === 'night'",
            timeout=2500,
        )
        menu = open_interact_menu(page)
        wait_for_visible(
            menu.get_by_role("menuitem", name=re.compile("说晚安")),
            timeout_ms=2500,
            failure_message="`说晚安` menuitem not visible inside InteractMenu",
        ).click()

        # First confirm immediate drowsy eyelid droop during `reacting:night` / `sleepy`
        page.wait_for_function(
            "() => window.__avatarState && Number(window.__avatarState.sleepyDroop || 0) >= 0.25",
            timeout=2500,
            polling=35,
        )
        # Then confirm smooth transition into `fsmState === 'sleepy'` (after ~2.0s reacting:night)
        page.wait_for_function(
            """() => {
                const s = window.__avatarState;
                return Boolean(s && s.fsmState === 'sleepy' && Number(s.sleepyDroop || 0) >= 0.25);
            }""",
            timeout=4500,
            polling=40,
        )
        night_state = get_avatar_state(page) or {}
        assert night_state.get("fsmState") == "sleepy" and float(night_state.get("sleepyDroop") or 0) >= 0.25, (
            f"Expected night mode + 说晚安 to transition into `sleepy` with sleepyDroop >= 0.25, got {night_state!r}"
        )
        assert_zero_page_errors(telemetry, "M1_05")


# ===========================================================================
# Group B — User-Uploaded Photo Interactivity & Actions (M1_06 – M1_10)
# ===========================================================================

def m1_06_custom_offset_portrait_upload_and_auto_rig(session: MuseSession) -> None:
    """Uploading a custom portrait with offset eyes runs auto-rig and shifts faceRig landmarks."""
    with tempfile.TemporaryDirectory() as tmp:
        portrait_path = make_synthetic_portrait_png(
            Path(tmp) / "offset_portrait.png",
            width=384,
            height=384,
            eye_y_ratio=0.49,
            iod_ratio=0.25,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M1_06 auto-rig portrait upload")

            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            assert stage_input.count() > 0, "Stage quick photo upload input not found"
            stage_input.set_input_files(str(portrait_path))

            # Wait for async faceRigDetector to analyze uploaded portrait and shift away from default y=0.34
            deadline = time.monotonic() + 4.5
            shifted = False
            last_rig = None
            while time.monotonic() < deadline:
                st = get_avatar_state(page) or {}
                rig = st.get("faceRig") or {}
                last_rig = rig
                ly = float((rig.get("leftEye") or {}).get("y") or 0.34)
                ry = float((rig.get("rightEye") or {}).get("y") or 0.34)
                my = float((rig.get("mouth") or {}).get("y") or 0.46)
                if ly >= 0.40 and ry >= 0.40 and my >= 0.56:
                    shifted = True
                    break
                page.wait_for_timeout(80)

            assert shifted, (
                f"[M1/M4 Auto-Rig Gap] Expected faceRig to shift from default (eye.y=0.34, mouth.y=0.46) "
                f"toward uploaded offset portrait (eye.y≈0.49, mouth.y≈0.68), got faceRig={last_rig!r}"
            )
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Stage rendered blank after uploading custom offset portrait"
            assert_zero_page_errors(telemetry, "M1_06")


def m1_07_headpat_happy_squint_blush_and_single_trigger(session: MuseSession) -> None:
    """Headpat on upper 35% triggers `reacting:pat`, happySquint, blush, eye-ROI diff, no double-trigger."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M1_07 headpat")
        frame_idle, box = stage_screenshot_with_box(page)

        # Record caption mutations to detect double-trigger conflicts
        page.evaluate(
            """() => {
                window.__e2eCaptionEvents = [];
                const obs = new MutationObserver(() => {
                    const el = document.querySelector('.stage-caption');
                    const txt = el ? (el.textContent || '').trim() : '';
                    if (txt) window.__e2eCaptionEvents.push({ t: performance.now(), txt });
                });
                const stage = document.querySelector('section[aria-label="角色具身舞台"]');
                if (stage) obs.observe(stage, { childList: true, subtree: true, characterData: true });
                window.__e2eCaptionObs = obs;
            }"""
        )

        host = wait_for_visible(page.locator(".stage-canvas-host"))
        hbox = host.bounding_box()
        assert hbox is not None
        page.mouse.click(hbox["x"] + hbox["width"] * 0.50, hbox["y"] + hbox["height"] * 0.24)

        page.wait_for_function(
            "() => window.__avatarState && window.__avatarState.fsmState === 'reacting:pat'",
            timeout=1800,
            polling=20,
        )
        page.wait_for_timeout(220)
        pat_state = get_avatar_state(page) or {}
        frame_pat, _ = stage_screenshot_with_box(page)

        assert pat_state.get("fsmState") == "reacting:pat", f"Expected reacting:pat, got {pat_state!r}"
        assert float(pat_state.get("happySquint") or 0) >= 0.45, (
            f"Expected happySquint >= 0.45 during headpat, got {pat_state.get('happySquint')}"
        )
        assert float(pat_state.get("cheekBlush") or 0) >= 0.30, (
            f"Expected cheekBlush >= 0.30 during headpat, got {pat_state.get('cheekBlush')}"
        )

        eye_roi = _eye_band_roi(box, pat_state.get("faceRig"))
        diff = compute_roi_pixel_diff(frame_idle, frame_pat, eye_roi)
        assert diff["mean_abs_diff"] >= 2.8 or diff["changed_ratio"] >= 0.04, (
            f"Headpat happySquint did not visibly alter eye-ROI pixels: diff={diff!r}"
        )

        # Verify distinct caption events didn't double-trigger two different reactions within 200ms
        events = page.evaluate(
            """() => {
                if (window.__e2eCaptionObs) window.__e2eCaptionObs.disconnect();
                return window.__e2eCaptionEvents || [];
            }"""
        )
        distinct_captions = {e["txt"] for e in events if e.get("txt")}
        assert len(distinct_captions) <= 1, (
            f"Double-trigger detected on single headpat click: distinct captions={distinct_captions!r}"
        )
        assert_zero_page_errors(telemetry, "M1_07")


def m1_08_cheek_poke_squish_recoil_and_roi_diff(session: MuseSession) -> None:
    """Clicking lower cheek zone triggers `reacting:poke`, cheekSquish, recoil & cheek-ROI diff."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M1_08 cheek poke")
        frame_idle, box = stage_screenshot_with_box(page)

        host = wait_for_visible(page.locator(".stage-canvas-host"))
        hbox = host.bounding_box()
        assert hbox is not None
        page.mouse.click(hbox["x"] + hbox["width"] * 0.36, hbox["y"] + hbox["height"] * 0.62)

        page.wait_for_function(
            "() => window.__avatarState && window.__avatarState.fsmState === 'reacting:poke'",
            timeout=1800,
            polling=20,
        )
        page.wait_for_timeout(200)
        poke_state = get_avatar_state(page) or {}
        frame_poke, _ = stage_screenshot_with_box(page)

        squish = poke_state.get("cheekSquish") or {}
        assert float(squish.get("amount") or 0) >= 0.35, (
            f"Expected cheekSquish.amount >= 0.35 on poke, got {squish!r}"
        )
        cheek_roi = _cheek_roi(box, poke_state.get("faceRig"), side=int(squish.get("side") or -1))
        diff = compute_roi_pixel_diff(frame_idle, frame_poke, cheek_roi)
        assert diff["mean_abs_diff"] >= 2.2 or diff["changed_ratio"] >= 0.03, (
            f"Cheek poke did not visibly deform cheek ROI: diff={diff!r}, roi={cheek_roi}"
        )
        assert_zero_page_errors(telemetry, "M1_08")


def m1_09_double_tap_heart_wink_without_stale_single_tap(session: MuseSession) -> None:
    """Double-tapping portrait triggers `reacting:heart` wink cleanly without firing `pat`/`poke` first."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M1_09 double-tap heart")

        # Install 25ms state sampler to catch any premature single-tap reaction
        page.evaluate(
            """() => {
                window.__e2eFsmTrace = [];
                window.__e2eTraceTimer = setInterval(() => {
                    const s = window.__avatarState;
                    if (s) {
                        window.__e2eFsmTrace.push({
                            fsmState: s.fsmState,
                            blinkL: s.blinkL,
                            blinkR: s.blinkR,
                            happySquint: s.happySquint,
                        });
                    }
                }, 25);
            }"""
        )

        host = wait_for_visible(page.locator(".stage-canvas-host"))
        hbox = host.bounding_box()
        assert hbox is not None
        cx = hbox["x"] + hbox["width"] * 0.50
        cy = hbox["y"] + hbox["height"] * 0.55
        page.mouse.click(cx, cy)
        page.wait_for_timeout(95)
        page.mouse.click(cx, cy)

        page.wait_for_function(
            "() => window.__avatarState && window.__avatarState.fsmState === 'reacting:heart'",
            timeout=1800,
            polling=20,
        )
        page.wait_for_timeout(300)

        trace = page.evaluate(
            """() => {
                clearInterval(window.__e2eTraceTimer);
                return window.__e2eFsmTrace || [];
            }"""
        )
        states = [t["fsmState"] for t in trace]
        assert "reacting:heart" in states, f"Double-tap did not trigger `reacting:heart`, trace={states[:20]}"

        first_heart_idx = states.index("reacting:heart")
        pre_heart = [s for s in states[:first_heart_idx] if s in ("reacting:pat", "reacting:poke")]
        assert not pre_heart, (
            f"Stale single-tap reaction fired before double-tap `reacting:heart`: pre_heart={pre_heart!r}"
        )

        heart_samples = [t for t in trace if t["fsmState"] == "reacting:heart"]
        max_asym = max(
            (abs(float(t.get("blinkL") or 0) - float(t.get("blinkR") or 0)) for t in heart_samples),
            default=0.0,
        )
        assert max_asym >= 0.30, (
            f"Expected asymmetric wink during `reacting:heart` (|blinkL - blinkR| >= 0.30), got max={max_asym:.3f}"
        )
        assert first_visible(page.locator(".stage-caption")) is not None, "Expected visible stage caption on heart reaction"
        assert_zero_page_errors(telemetry, "M1_09")


def m1_10_long_press_hug_and_all_six_interact_menu_actions(session: MuseSession) -> None:
    """Long-press triggers `hug` and all 6 `🎁` InteractMenu actions trigger distinct FSM reactions."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M1_10 hug & 6 InteractMenu actions")

        # 1. Long-press (580ms) on portrait -> reacting:hug
        host = wait_for_visible(page.locator(".stage-canvas-host"))
        hbox = host.bounding_box()
        assert hbox is not None
        page.mouse.move(hbox["x"] + hbox["width"] * 0.50, hbox["y"] + hbox["height"] * 0.48)
        page.mouse.down()
        page.wait_for_timeout(600)
        page.mouse.up()

        page.wait_for_function(
            "() => window.__avatarState && window.__avatarState.fsmState === 'reacting:hug'",
            timeout=1600,
            polling=25,
        )
        hug_state = get_avatar_state(page) or {}
        assert float(hug_state.get("cheekBlush") or 0) >= 0.35, (
            f"Expected warm cheekBlush >= 0.35 during hug, got {hug_state.get('cheekBlush')}"
        )

        # 2. All 6 InteractMenu actions
        expected_actions = [
            ("摸摸头", "reacting:pat"),
            ("戳戳脸", "reacting:poke"),
            ("比个心", "reacting:heart"),
            ("送花花", "reacting:flower"),
            ("举高高", "reacting:lift"),
            ("说晚安", "reacting:night"),
        ]
        for label, expected_fsm in expected_actions:
            menu = open_interact_menu(page)
            item = wait_for_visible(
                menu.get_by_role("menuitem", name=re.compile(re.escape(label))),
                timeout_ms=2000,
                failure_message=f"InteractMenu item `{label}` not found",
            )
            item.click()
            page.wait_for_function(
                """(target) => {
                    const s = window.__avatarState;
                    return Boolean(s && (s.fsmState === target || (target === 'reacting:night' && s.fsmState === 'sleepy')));
                }""",
                arg=expected_fsm,
                timeout=1800,
                polling=25,
            )
            particle_count = page.locator(".fx-layer .fx-particle").count()
            assert particle_count <= 12, f"Particle cap violated after `{label}`: count={particle_count} > 12"
            page.wait_for_timeout(120)

        assert_zero_page_errors(telemetry, "M1_10")


# ===========================================================================
# Group C — Muse Mobile & Desktop Layout (M1_11 – M1_15)
# ===========================================================================

def m1_11_mobile_floating_3zone_header_and_live_mini_avatar(session: MuseSession) -> None:
    """Mobile 390x844 header has scroll-under-glass 3-zone layout, stacked LiveMiniAvatar+h1 pill, divider-free [📞|🎁]."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        header = wait_for_visible(page.locator("header"))
        menu_btn = wait_for_visible(header.locator('button[aria-label="打开侧边栏"]'))
        center_btn = wait_for_visible(header.locator('button[aria-label="切换或定制角色"]'))
        h1 = wait_for_visible(header.locator("h1"))
        call_btn = wait_for_visible(header.locator('button[aria-label="进入全屏面对面模式"]'))
        gift_btn = wait_for_visible(header.locator('button[aria-label="和 TA 互动"]'))

        assert menu_btn.is_visible() and call_btn.is_visible() and gift_btn.is_visible()

        # 1. LiveMiniAvatar mounted inside center button (not just a bare static <img>)
        has_live_mini = page.evaluate(
            """() => {
                const btn = document.querySelector('header button[aria-label="切换或定制角色"]');
                if (!btn) return false;
                return Boolean(
                    btn.hasAttribute('data-live-mini-avatar') ||
                    btn.hasAttribute('data-avatar-fsm-state') ||
                    btn.hasAttribute('data-fsm-state') ||
                    btn.querySelector('[data-live-mini-avatar]') ||
                    btn.querySelector('[data-avatar-fsm-state]') ||
                    btn.querySelector('canvas') ||
                    btn.querySelector('[data-fsm-state]')
                );
            }"""
        )
        assert has_live_mini, (
            "[M3 Contract Gap] Mobile header center avatar is still a plain static <img>; "
            "expected `LiveMiniAvatar` (`[data-live-mini-avatar]` / `[data-avatar-fsm-state]` / FSM-synced live avatar)"
        )

        # 2. Stacked overlapping geometry: avatar sits ABOVE `h1` pill (not side-by-side)
        avatar_el = first_visible(
            center_btn.locator("[data-live-mini-avatar], [data-avatar-fsm-state], canvas, img")
        )
        assert avatar_el is not None, "Center header avatar element not visible"
        av_box = avatar_el.bounding_box()
        h1_box = h1.bounding_box()
        assert av_box is not None and h1_box is not None
        assert av_box["y"] + 4 < h1_box["y"], (
            f"[M3 Contract Gap] Mobile header avatar and h1 are side-by-side "
            f"(avatar.y={av_box['y']:.1f}, h1.y={h1_box['y']:.1f}); expected Muse stacked avatar-over-pill layout"
        )
        assert av_box["y"] + av_box["height"] >= h1_box["y"] - 8, (
            f"Expected frosted h1 pill to sit tightly overlapping/under center avatar "
            f"(avatar.bottom={av_box['y']+av_box['height']:.1f}, h1.top={h1_box['y']:.1f})"
        )

        # 3. Divider-free [📞 | 🎁] right glass capsule
        has_harsh_divider = page.evaluate(
            """() => {
                const callBtn = document.querySelector('header button[aria-label="进入全屏面对面模式"]');
                if (!callBtn || !callBtn.parentElement) return false;
                const parent = callBtn.parentElement;
                for (const child of parent.children) {
                    if (child.tagName === 'BUTTON') continue;
                    const r = child.getBoundingClientRect();
                    if (r.width >= 0.5 && r.width <= 3 && r.height >= 10) return true;
                }
                return false;
            }"""
        )
        assert not has_harsh_divider, (
            "[M3 Contract Gap] Right `[📞 | 🎁]` glass capsule still renders a vertical divider span between buttons"
        )

        overflow = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
        assert overflow <= 0, f"Mobile header caused {overflow}px horizontal overflow"
        assert_zero_page_errors(telemetry, "M1_11")


def m1_12_desktop_muse_cream_workbench_and_icon_rail(session: MuseSession) -> None:
    """Desktop 1440x900 renders cream workbench with far-left 56px vertical Icon Rail, center chat, stage inspector & mode tabs."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        bg_canvas = page.evaluate(
            """() => {
                const probe = document.createElement('div');
                probe.style.backgroundColor = 'var(--bg-canvas)';
                document.body.appendChild(probe);
                const c = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return c;
            }"""
        )
        assert bg_canvas == "rgb(255, 247, 240)", (
            f"Expected default cream canvas `#FFF7F0` (rgb(255, 247, 240)), got {bg_canvas!r}"
        )

        nav = wait_for_visible(page.locator('nav[aria-label="主导航"]'))
        nav_box = nav.bounding_box()
        assert nav_box is not None
        assert nav_box["x"] <= 20 and 40 <= nav_box["width"] <= 84 and nav_box["height"] >= 360 and nav_box["height"] > nav_box["width"], (
            f"[M3 Contract Gap] Desktop `nav[aria-label='主导航']` is not a far-left ~56px vertical Icon Rail: "
            f"box={nav_box!r}"
        )

        # Preserved 5 navigation items inside rail
        for label in ("回到聊天", "记忆与梦境", "打开玩法与插件扩展坞", "外观与主题", "连接与模型设置"):
            wait_for_visible(
                nav.locator(f'button[aria-label="{label}"]'),
                timeout_ms=2000,
                failure_message=f"Desktop Icon Rail missing preserved nav button `{label}`",
            )

        main_box = wait_for_visible(page.locator("main")).bounding_box()
        stage_box = wait_for_visible(page.locator('section[aria-label="角色具身舞台"]')).bounding_box()
        assert main_box is not None and stage_box is not None
        assert box_intersection_area(nav_box, main_box) == 0, "Icon Rail overlaps center chat column"
        assert box_intersection_area(main_box, stage_box) == 0, "Center chat column overlaps stage inspector"

        # Preserved header h1, canvas size, desktop mode tabs & toolbar buttons
        wait_for_visible(page.locator("header h1"), timeout_ms=2000, failure_message="Desktop `header h1` not visible")
        canvas_box = wait_for_visible(page.locator(".stage-canvas-host canvas")).bounding_box()
        assert canvas_box is not None and canvas_box["width"] >= 180 and canvas_box["height"] >= 180, (
            f"Desktop stage canvas too small: {canvas_box!r}"
        )
        for tab_name in ("单图动态", "2.5D", "3D VRM"):
            wait_for_visible(
                page.get_by_role("tab", name=re.compile(re.escape(tab_name))),
                timeout_ms=2000,
                failure_message=f"Desktop mode tab `{tab_name}` not visible",
            )
        for btn_label in ("切换日夜画布", "切换窗外雨声", "睡眠记忆巩固"):
            wait_for_visible(
                page.locator(f'button[aria-label="{btn_label}"]'),
                timeout_ms=2000,
                failure_message=f"Desktop stage toolbar button `{btn_label}` not visible",
            )
        assert_zero_page_errors(telemetry, "M1_12")


def m1_13_mobile_stage_sizes_and_bottom_pill_grabber(session: MuseSession) -> None:
    """Mobile stage `小/中/大` heights ascend (~148/248/372px), <=3 overlay buttons, bottom pill grabber collapses/expands."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        stage = wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        card = first_visible(stage.locator(".stage-wallpaper")) or stage

        heights: dict[str, float] = {}
        for size_label in ("小", "中", "大"):
            dialog = open_appearance_sheet(page)
            _click_avatar_size_button(dialog, size_label)
            close_top_dialog(page)
            page.wait_for_timeout(180)
            cbox = card.bounding_box()
            assert cbox is not None
            heights[size_label] = cbox["height"]

        assert heights["小"] < heights["中"] < heights["大"], (
            f"Stage heights are not strictly ascending for 小/中/大: {heights!r}"
        )
        assert heights["小"] <= 168.0, (
            f"[M3 Contract Gap] Mobile `小` stage height is {heights['小']:.1f}px (expected Muse-aligned ~148px, <=168px)"
        )
        assert heights["中"] <= 270.0 and heights["大"] >= 320.0, (
            f"Stage height proportions out of Muse bounds: {heights!r}"
        )

        # F17: Mobile stage card keeps <= 3 glass overlay icon buttons (excluding bottom grabber & plugin overlays)
        cbox_for_icons = card.bounding_box()
        assert cbox_for_icons is not None
        overlay_buttons = page.evaluate(
            """(cardRect) => {
                const stage = document.querySelector('section[aria-label="角色具身舞台"]');
                if (!stage) return [];
                const found = [];
                for (const btn of stage.querySelectorAll('button')) {
                    if (btn.closest('[data-plugin-slot="stage_overlay"], [data-slot-host="stage_overlay"]')) continue;
                    if (btn.hasAttribute('data-stage-grabber') || btn.hasAttribute('data-grabber')) continue;
                    const r = btn.getBoundingClientRect();
                    if (r.width < 8 || r.height < 8) continue;
                    const cs = getComputedStyle(btn);
                    if (cs.display === 'none' || cs.visibility === 'hidden' || parseFloat(cs.opacity) < 0.05) continue;
                    // Skip centered bottom-edge pill grabber if rendered without data-stage-grabber
                    const cx = r.left + r.width / 2;
                    const cardCx = cardRect.x + cardRect.width / 2;
                    const nearBottom = Math.abs((r.top + r.height / 2) - (cardRect.y + cardRect.height)) <= 24;
                    if (Math.abs(cx - cardCx) <= 28 && nearBottom && r.width >= 28 && r.height <= 36) continue;
                    found.push(btn.getAttribute('aria-label') || (btn.textContent || '').trim() || 'button');
                }
                return found;
            }""",
            cbox_for_icons,
        )
        assert len(overlay_buttons) <= 3, (
            f"[M3 Contract Gap] Mobile stage card exposes {len(overlay_buttons)} overlay buttons "
            f"(F17 cap <= 3): {overlay_buttons!r}"
        )

        # Verify bottom-center pill grabber exists on stage card and collapses to mini-dock
        grabber = first_visible(
            stage.locator('[data-stage-grabber], button[aria-label*="拖动"], button[aria-label*="收起舞台"][data-grabber]')
        )
        if grabber is None:
            # Fallback geometric probe: look for centered short pill button near bottom edge of card
            cbox = card.bounding_box()
            assert cbox is not None
            grabber_found = page.evaluate(
                """(cardRect) => {
                    const stage = document.querySelector('section[aria-label="角色具身舞台"]');
                    if (!stage) return false;
                    for (const btn of stage.querySelectorAll('button')) {
                        const r = btn.getBoundingClientRect();
                        if (r.width < 20 || r.height < 6) continue;
                        const cx = r.left + r.width / 2;
                        const cardCx = cardRect.x + cardRect.width / 2;
                        const nearBottom = Math.abs((r.top + r.height / 2) - (cardRect.y + cardRect.height)) <= 24;
                        if (Math.abs(cx - cardCx) <= 28 && nearBottom && r.width >= 28 && r.height <= 36) {
                            return true;
                        }
                    }
                    return false;
                }""",
                cbox,
            )
            assert grabber_found, (
                "[M3 Contract Gap] Mobile stage card is missing centered bottom pill grabber (`[data-stage-grabber]`)"
            )
            collapse_btn = wait_for_visible(page.locator('button[aria-label="收起舞台"]'))
            collapse_btn.click()
        else:
            grabber.click()

        wait_for_visible(
            page.locator("[data-avatar-dock]"),
            timeout_ms=2500,
            failure_message="Collapsing mobile stage did not reveal `[data-avatar-dock]`",
        )
        expand_btn = wait_for_visible(page.locator('button[aria-label="展开舞台"]'))
        expand_btn.click()
        wait_for_visible(page.locator(".stage-canvas-host canvas"), timeout_ms=2500)
        assert_zero_page_errors(telemetry, "M1_13")


def m1_14_in_bubble_dashed_quick_replies_and_action_status_card(session: MuseSession) -> None:
    """Quick-reply dashed rows render full-width inside assistant bubbles + inline companion action status card."""
    with open_app(session, viewport=MOBILE_VIEWPORT, query="?action=checkin") as (page, telemetry):
        # Probe for dashed quick-reply buttons embedded INSIDE an assistant bubble (`main .items-start`)
        in_bubble_info = page.evaluate(
            """() => {
                const bubbles = Array.from(document.querySelectorAll('main .items-start'));
                const rows = [];
                for (const group of bubbles) {
                    for (const btn of group.querySelectorAll('button')) {
                        const cs = getComputedStyle(btn);
                        const r = btn.getBoundingClientRect();
                        if (r.width < 40 || r.height < 20) continue;
                        const isDashed = (
                            cs.borderTopStyle === 'dashed' ||
                            cs.borderBottomStyle === 'dashed' ||
                            cs.borderLeftStyle === 'dashed' ||
                            btn.hasAttribute('data-in-bubble-quick-reply')
                        );
                        if (!isDashed) continue;
                        // Verify button sits inside a surfaced bubble card (bg or border)
                        const parent = btn.parentElement;
                        const pRect = parent ? parent.getBoundingClientRect() : r;
                        rows.push({
                            text: (btn.textContent || '').trim(),
                            x: r.left,
                            y: r.top,
                            width: r.width,
                            parentWidth: pRect.width,
                            isDashed,
                        });
                    }
                }
                return rows;
            }"""
        )
        assert len(in_bubble_info) >= 2, (
            f"[M3 Contract Gap] Expected >=2 Muse in-bubble dashed quick-reply rows inside `main .items-start` "
            f"on `?action=checkin`, found {len(in_bubble_info)}: {in_bubble_info!r}"
        )
        # Verify full-width stacked vertical layout (distinct Y coordinates, width >= 70% of container)
        ys = [round(row["y"], 1) for row in in_bubble_info]
        assert len(set(ys)) == len(ys), (
            f"[M3 Contract Gap] Quick-reply buttons wrapped side-by-side instead of full-width stacked rows: {in_bubble_info!r}"
        )
        assert all(row["width"] >= row["parentWidth"] * 0.72 for row in in_bubble_info), (
            f"[M3 Contract Gap] Quick-reply rows are narrow pills rather than full-width bubble rows: {in_bubble_info!r}"
        )

        # Trigger Dreaming / companion action and verify compact inline action status card
        before_status_count = page.evaluate(
            """() => {
                const main = document.querySelector('main');
                if (!main) return 0;
                const re = /记忆|梦境|巩固|已完成|睡醒短笺/;
                return Array.from(main.querySelectorAll('div, section, article')).filter((el) => {
                    const r = el.getBoundingClientRect();
                    if (r.width < 80 || r.height < 20 || r.height > 240) return false;
                    return re.test(el.textContent || '') && el.children.length <= 8;
                }).length;
            }"""
        )

        more_btn = first_visible(page.locator('button[aria-label="舞台更多功能"]'))
        if more_btn is not None:
            more_btn.click()
            dream_btn = wait_for_visible(
                page.locator('button[aria-label="睡眠记忆巩固"], button:has-text("睡眠记忆巩固")'),
                timeout_ms=2500,
                failure_message="Dreaming trigger not found in mobile stage tools",
            )
            dream_btn.click()
            page.wait_for_timeout(450)
            close_top_dialog(page)
        else:
            wait_for_visible(page.locator('button[aria-label="睡眠记忆巩固"]')).click()
            page.wait_for_timeout(450)

        status_card = first_visible(
            page.locator('[data-action-status-card], main [data-companion-action-card]')
        )
        has_inline_status = status_card is not None
        if not has_inline_status:
            after_status_count = page.evaluate(
                """() => {
                    const main = document.querySelector('main');
                    if (!main) return 0;
                    const re = /记忆|梦境|巩固|已完成|睡醒短笺/;
                    return Array.from(main.querySelectorAll('div, section, article')).filter((el) => {
                        const r = el.getBoundingClientRect();
                        if (r.width < 80 || r.height < 20 || r.height > 240) return false;
                        const cs = getComputedStyle(el);
                        const surfaced = (
                            (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') ||
                            parseFloat(cs.borderTopWidth) > 0
                        );
                        return surfaced && re.test(el.textContent || '') && el.children.length <= 8;
                    }).length;
                }"""
            )
            has_inline_status = after_status_count > before_status_count

        assert has_inline_status, (
            "[M3 Contract Gap] Expected compact inline companion action status card "
            "(`[data-action-status-card]` or newly rendered status card matching 记忆/梦境/巩固/已完成/睡醒短笺) "
            "inside `main` after companion action / dreaming"
        )
        assert_zero_page_errors(telemetry, "M1_14")


def m1_15_quote_reply_composer_context_strip(session: MuseSession) -> None:
    """Quoting a chat bubble displays fused quote-reply strip above composer without overlapping ComposerPet."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        # Start Offline Demo Beat 1 so a real assistant message bubble exists
        demo_btn = first_visible(page.locator('button[data-offline-demo-start="true"]'))
        if demo_btn is not None:
            demo_btn.click()
            wait_for_visible(
                page.locator('[data-offline-demo-beat="2"]'),
                timeout_ms=8000,
                failure_message="Offline Demo Beat 1 did not finish",
            )

        assistant_group = wait_for_visible(page.locator("main .items-start").first)
        assistant_group.hover()
        page.wait_for_timeout(150)

        quote_trigger = first_visible(
            assistant_group.locator('[data-quote-reply-trigger], button[aria-label*="引用"], button[aria-label*="回复"]')
        )
        if quote_trigger is None:
            # Also try clicking the bubble itself in case mobile reveals actions on tap
            assistant_group.click()
            page.wait_for_timeout(150)
            quote_trigger = first_visible(
                page.locator('[data-quote-reply-trigger], main button[aria-label*="引用"], main button[aria-label*="回复"]')
            )
        assert quote_trigger is not None, (
            "[M3 Contract Gap] No quote-reply trigger (`[data-quote-reply-trigger]` / `回复`) available on chat bubbles"
        )
        quote_trigger.click()

        def _find_quote_strip():
            by_attr = first_visible(page.locator("[data-quote-banner]"))
            if by_attr is not None:
                return by_attr
            return first_visible(page.locator("footer").get_by_text("正在回复"))

        banner = _find_quote_strip()
        assert banner is not None, "[M3 Contract Gap] Quote-reply context strip did not appear above composer"

        # Ensure ComposerPet clears the quote strip & dismiss button with zero overlap
        pet = first_visible(page.locator("button.pet"))
        if pet is not None:
            pet_box = pet.bounding_box()
            banner_box = banner.bounding_box()
            assert box_intersection_area(pet_box, banner_box) <= 2.0, (
                f"ComposerPet overlaps quote-reply strip: pet={pet_box!r}, banner={banner_box!r}"
            )

        # Dismiss via Escape (or close button) and verify the exact matched strip disappears
        page.keyboard.press("Escape")
        page.wait_for_timeout(180)
        if _find_quote_strip() is not None:
            dismiss_btn = first_visible(
                page.locator(
                    '[data-quote-banner] button[aria-label*="取消"], '
                    '[data-quote-banner] button[aria-label*="关闭"], '
                    'footer button[aria-label*="取消引用"], '
                    'footer button[aria-label*="取消回复"], '
                    'footer button[aria-label*="关闭引用"]'
                )
            )
            assert dismiss_btn is not None, (
                "Quote-reply strip did not close on Escape and has no accessible dismiss button"
            )
            dismiss_btn.click()
            page.wait_for_timeout(150)
        assert _find_quote_strip() is None, (
            "Quote-reply strip remained visible after Escape / dismiss action"
        )
        assert_zero_page_errors(telemetry, "M1_15")


# ===========================================================================
# Group D — Dopamine Cream Palette System & Tactile Feedback (M1_16 – M1_20)
# ===========================================================================

def m1_16_default_cream_and_all_8_palettes_cycle(session: MuseSession) -> None:
    """Default light cream `#FFF7F0` + peach + cycling all 8 swatches (auto + 6 dopamine + oat) & persistence."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        init_state = page.evaluate(
            """() => {
                const probe = document.createElement('div');
                probe.style.backgroundColor = 'var(--bg-canvas)';
                document.body.appendChild(probe);
                const bg = getComputedStyle(probe).backgroundColor;
                probe.remove();
                return { bg, palette: document.documentElement.getAttribute('data-palette'), theme: document.documentElement.getAttribute('data-theme') };
            }"""
        )
        assert init_state["bg"] == "rgb(255, 247, 240)", f"Default canvas is not warm cream #FFF7F0: {init_state!r}"
        assert init_state["palette"] == "peach", f"Default palette should be 'peach', got {init_state!r}"
        assert not init_state["theme"], f"Default mode should be light/day, got data-theme={init_state['theme']!r}"

        dialog = open_appearance_sheet(page)
        swatches = dialog.locator('button[aria-label^="主题色："]')
        count = swatches.count()
        assert count == 8, (
            f"[M3/M4 Contract Gap] Expected 8 palette swatches (auto + 6 dopamine + oat), found {count}"
        )

        seen_palettes: list[str] = []
        for idx in range(count):
            swatches.nth(idx).click()
            page.wait_for_timeout(80)
            pal = page.evaluate("() => document.documentElement.getAttribute('data-palette') || ''")
            seen_palettes.append(pal)

        assert len(set(seen_palettes)) == 8, f"Expected 8 distinct palette IDs, got {seen_palettes!r}"
        assert "auto" in seen_palettes and "oat" in seen_palettes, (
            f"Expected both 'auto' and calm neutral 'oat' in 8-palette system, got {seen_palettes!r}"
        )

        # Select `oat` (or last palette) and verify persistence across reload
        oat_idx = seen_palettes.index("oat")
        swatches.nth(oat_idx).click()
        page.wait_for_timeout(120)
        close_top_dialog(page)

        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        reloaded_pal = page.evaluate("() => document.documentElement.getAttribute('data-palette')")
        assert reloaded_pal == "oat", f"Selected `oat` palette did not persist across reload: got {reloaded_pal!r}"
        assert_zero_page_errors(telemetry, "M1_16")


def m1_17_day_night_system_display_mode_persistence(session: MuseSession) -> None:
    """Day / Night / System display modes switch tokens cleanly and persist across reload."""
    with open_app(session, viewport=MOBILE_VIEWPORT, color_scheme="light") as (page, telemetry):
        dialog = open_appearance_sheet(page)

        # Switch to Night (深色)
        dark_btn = wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^深色$")))
        dark_btn.click()
        page.wait_for_timeout(150)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Clicking `深色` did not set `html[data-theme='night']`"
        )
        night_bg = page.evaluate(
            """() => {
                const p = document.createElement('div');
                p.style.backgroundColor = 'var(--bg-canvas)';
                document.body.appendChild(p);
                const c = getComputedStyle(p).backgroundColor;
                p.remove();
                return c;
            }"""
        )
        assert night_bg == "rgb(22, 19, 24)", f"Night canvas should be #161318 (rgb(22, 19, 24)), got {night_bg!r}"
        close_top_dialog(page)

        # Reload persistence
        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Night mode did not persist across reload"
        )

        # Switch to Day (浅色)
        dialog = open_appearance_sheet(page)
        wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^浅色$"))).click()
        page.wait_for_timeout(120)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") is None, (
            "Clicking `浅色` did not clear `data-theme='night'`"
        )

        # Switch to System (系统 / 跟随系统) and test media emulation
        sys_btn = wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^(跟随)?系统$")))
        sys_btn.click()
        page.wait_for_timeout(150)
        page.emulate_media(color_scheme="dark")
        page.wait_for_function(
            "() => document.documentElement.getAttribute('data-theme') === 'night'",
            timeout=2500,
        )
        page.emulate_media(color_scheme="light")
        page.wait_for_function(
            "() => !document.documentElement.getAttribute('data-theme')",
            timeout=2500,
        )
        close_top_dialog(page)
        assert_zero_page_errors(telemetry, "M1_17")


def m1_18_tactile_spring_press_and_particle_burst_cap(session: MuseSession) -> None:
    """Tactile `.press` uses spring bezier (not `all`) and bursts stay <=12 particles & clean up <=950ms."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        press_timing = page.evaluate(
            """() => {
                const el = document.querySelector('.press');
                if (!el) return null;
                const cs = getComputedStyle(el);
                return { prop: cs.transitionProperty, timing: cs.transitionTimingFunction, dur: cs.transitionDuration };
            }"""
        )
        assert press_timing is not None, "Expected at least one `.press` tactile control on screen"
        assert "all" not in (press_timing["prop"] or "").lower(), f"`.press` illegally uses transition-all: {press_timing!r}"
        assert "cubic-bezier" in (press_timing["timing"] or ""), (
            f"Expected spring cubic-bezier timing on `.press`, got {press_timing!r}"
        )

        # Click ComposerPet to trigger tactile burst
        pet = wait_for_visible(page.locator("button.pet"))
        pet.click()
        page.wait_for_timeout(60)
        active_particles = page.locator(".fx-layer .fx-particle").count()
        assert 1 <= active_particles <= 12, (
            f"Expected 1..12 `.fx-particle` elements immediately after tactile poke, got {active_particles}"
        )

        # Verify clean teardown within <= 1050ms (<=900ms animation + small timer slack)
        page.wait_for_timeout(1050)
        remaining = page.locator(".fx-layer .fx-particle").count()
        assert remaining == 0, f"Particles failed to clean up after animation window: remaining={remaining}"
        assert_zero_page_errors(telemetry, "M1_18")


def m1_19_appearance_sheet_iphone_silhouette_live_preview(session: MuseSession) -> None:
    """`AppearanceSheet` renders a vertical iPhone Silhouette live preview reflecting palette & avatar size."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_appearance_sheet(page)
        preview_loc = first_visible(dialog.locator('[data-appearance-preview], [aria-label*="预览"]'))
        preview_clip: dict[str, float] | None = None

        if preview_loc is not None:
            pbox = preview_loc.bounding_box()
            assert pbox is not None
            assert pbox["height"] > pbox["width"] and 120 <= pbox["width"] <= 280, (
                f"[M4 Contract Gap] Appearance preview is not a portrait iPhone silhouette: box={pbox!r}"
            )
        else:
            # Opaque-box structural fallback: locate portrait preview container in upper dialog
            pbox = dialog.evaluate(
                """(dlg) => {
                    const dlgRect = dlg.getBoundingClientRect();
                    let best = null;
                    for (const el of dlg.querySelectorAll('div, section, figure, aside')) {
                        const r = el.getBoundingClientRect();
                        if (r.width < 120 || r.width > 280 || r.height <= r.width || r.height > 440) continue;
                        if (r.top > dlgRect.top + dlgRect.height * 0.65) continue;
                        const cs = getComputedStyle(el);
                        const surfaced = (
                            (cs.backgroundColor && cs.backgroundColor !== 'rgba(0, 0, 0, 0)') ||
                            parseFloat(cs.borderTopWidth) > 0 ||
                            (cs.boxShadow && cs.boxShadow !== 'none')
                        );
                        if (!surfaced) continue;
                        const hasPreviewContent = Boolean(
                            el.querySelector('img, canvas') || el.querySelectorAll('div, p, span').length >= 3
                        );
                        if (!hasPreviewContent) continue;
                        const area = r.width * r.height;
                        if (!best || area > best.area) {
                            best = { x: r.left, y: r.top, width: r.width, height: r.height, area };
                        }
                    }
                    return best;
                }"""
            )
            assert pbox is not None, (
                "[M4 Contract Gap] `AppearanceSheet` missing vertical iPhone Silhouette live preview "
                "(no `[data-appearance-preview]`, `[aria-label*='预览']`, or upper-dialog portrait preview container found)"
            )
            preview_clip = {
                "x": float(pbox["x"]),
                "y": float(pbox["y"]),
                "width": float(pbox["width"]),
                "height": float(pbox["height"]),
            }

        def _capture_preview() -> bytes:
            if preview_loc is not None:
                return preview_loc.screenshot(type="png")
            assert preview_clip is not None
            return page.screenshot(clip=preview_clip, type="png")

        # Snapshot preview accent color on peach vs sky -> must update live
        sky_btn = first_visible(dialog.locator('button[aria-label*="晴空"]'))
        peach_btn = first_visible(dialog.locator('button[aria-label*="蜜桃"]'))
        assert sky_btn is not None and peach_btn is not None

        peach_btn.click()
        page.wait_for_timeout(120)
        img_peach = _capture_preview()

        sky_btn.click()
        page.wait_for_timeout(120)
        img_sky = _capture_preview()
        pal_diff = compute_roi_pixel_diff(img_peach, img_sky)
        assert pal_diff["mean_abs_diff"] >= 2.0 or pal_diff["changed_ratio"] >= 0.03, (
            f"iPhone Silhouette preview did not update visually when switching peach -> sky: diff={pal_diff!r}"
        )

        # Verify preview reflects `小` vs `大` avatar size
        _click_avatar_size_button(dialog, "小")
        img_sm = _capture_preview()
        _click_avatar_size_button(dialog, "大")
        img_lg = _capture_preview()
        size_diff = compute_roi_pixel_diff(img_sm, img_lg)
        assert size_diff["mean_abs_diff"] >= 1.5 or size_diff["changed_ratio"] >= 0.02, (
            f"iPhone Silhouette preview did not reflect `小` vs `大` avatar size change: diff={size_diff!r}"
        )
        close_top_dialog(page)
        assert_zero_page_errors(telemetry, "M1_19")


def m1_20_single_row_8_swatch_slot0_auto_clean_ring(session: MuseSession) -> None:
    """8 swatches sit in a single horizontal row with Slot 0 `auto` outer ring and ZERO face-covering checkmark."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_appearance_sheet(page)
        swatches = dialog.locator('button[aria-label^="主题色："]')
        count = swatches.count()
        assert count == 8, (
            f"[M4 Contract Gap] Expected 8 swatches in single-row pill card, found {count}"
        )

        # Single horizontal row check: all 8 swatch Y centers within <= 8px
        y_centers: list[float] = []
        for idx in range(count):
            box = swatches.nth(idx).bounding_box()
            assert box is not None and box["width"] >= 20, f"Swatch {idx} not visible: {box!r}"
            y_centers.append(box["y"] + box["height"] / 2.0)
        row_spread = max(y_centers) - min(y_centers)
        assert row_spread <= 8.0, (
            f"[M4 Contract Gap] 8 swatches wrapped onto multiple rows (y-center spread={row_spread:.1f}px > 8px)"
        )

        # Slot 0 MUST be `auto` portrait swatch
        slot0 = swatches.nth(0)
        slot0.click()
        page.wait_for_timeout(120)
        active_pal = page.evaluate("() => document.documentElement.getAttribute('data-palette')")
        assert active_pal == "auto", (
            f"[M4 Contract Gap] Slot 0 swatch activated palette `{active_pal}`, expected Slot 0 to be `auto`"
        )

        # Verify ZERO face-covering checkmark/SVG overlay inside Slot 0
        slot0_audit = slot0.evaluate(
            """(btn) => {
                const img = btn.querySelector('img');
                const imgRect = img ? img.getBoundingClientRect() : null;
                const svgs = Array.from(btn.querySelectorAll('svg'));
                let coversFace = false;
                if (imgRect) {
                    const cx = imgRect.left + imgRect.width / 2;
                    const cy = imgRect.top + imgRect.height / 2;
                    for (const svg of svgs) {
                        const r = svg.getBoundingClientRect();
                        if (r.width >= 4 && r.height >= 4 && cx >= r.left - 2 && cx <= r.right + 2 && cy >= r.top - 2 && cy <= r.bottom + 2) {
                            coversFace = true;
                        }
                    }
                }
                const cs = getComputedStyle(btn);
                const hasRing = (
                    (cs.boxShadow && cs.boxShadow !== 'none') ||
                    parseFloat(cs.outlineWidth) > 0 ||
                    parseFloat(cs.borderTopWidth) >= 1.5
                );
                return { hasImg: Boolean(img), svgCount: svgs.length, coversFace, hasRing };
            }"""
        )
        assert slot0_audit["hasImg"], "Slot 0 `auto` swatch missing character portrait `<img>`"
        assert not slot0_audit["coversFace"] and slot0_audit["svgCount"] == 0, (
            f"[M4 Contract Gap] Slot 0 `auto` swatch renders a face-covering checkmark/SVG over the portrait: {slot0_audit!r}"
        )
        assert slot0_audit["hasRing"], f"Slot 0 `auto` swatch missing clean outer selection ring: {slot0_audit!r}"
        close_top_dialog(page)
        assert_zero_page_errors(telemetry, "M1_20")


# ===========================================================================
# Group E — Q-Mini Composer Pet & Muse Navigation Surfaces (M1_21 – M1_25)
# ===========================================================================

def m1_21_composer_pet_perch_clearance_and_poke(session: MuseSession) -> None:
    """ComposerPet perches cleanly above composer with zero overlap and reacts to poke with kaomoji + squish."""
    for label, vp in (("mobile", MOBILE_VIEWPORT), ("desktop", DESKTOP_VIEWPORT)):
        with open_app(session, viewport=vp) as (page, telemetry):
            pet = wait_for_visible(page.locator("button.pet"))
            textarea = wait_for_visible(page.locator('textarea[aria-label="输入消息"]'))
            vision_btn = wait_for_visible(page.locator('button[aria-label="给 TA 看画面"]'))
            send_btn = wait_for_visible(page.locator('button[aria-label="发送消息"]'))

            pet_box = pet.bounding_box()
            ta_box = textarea.bounding_box()
            vis_box = vision_btn.bounding_box()
            send_box = send_btn.bounding_box()
            form_box = wait_for_visible(page.locator("footer form")).bounding_box()
            assert pet_box and ta_box and vis_box and send_box and form_box

            assert pet_box["y"] + pet_box["height"] <= form_box["y"] + 18.0, (
                f"[{label}] ComposerPet sank too deeply into composer form: pet={pet_box!r}, form={form_box!r}"
            )
            assert box_intersection_area(pet_box, ta_box) == 0, f"[{label}] ComposerPet overlaps textarea"
            assert box_intersection_area(pet_box, send_box) == 0, f"[{label}] ComposerPet overlaps send button"
            vis_area = max(1.0, vis_box["width"] * vis_box["height"])
            vis_overlap_ratio = box_intersection_area(pet_box, vis_box) / vis_area
            vis_center_ok = page.evaluate(
                """(vb) => {
                    const el = document.elementFromPoint(vb.x + vb.width / 2, vb.y + vb.height / 2);
                    const btn = document.querySelector('button[aria-label="给 TA 看画面"]');
                    return Boolean(el && btn && (el === btn || btn.contains(el)));
                }""",
                vis_box,
            )
            assert vis_center_ok and vis_overlap_ratio <= 0.25, (
                f"[{label}] ComposerPet obscures vision button hit target "
                f"(center_ok={vis_center_ok}, overlap_ratio={vis_overlap_ratio:.2f})"
            )

            if label == "mobile":
                # Observe `data-state="squish"` via in-page MutationObserver before clicking
                # so transient CPU contention between click IPC and polling cannot miss a real squish.
                page.evaluate(
                    """() => {
                        const el = document.querySelector('button.pet');
                        window.__m121SquishSeen = false;
                        if (window.__m121Observer) {
                            try { window.__m121Observer.disconnect(); } catch {}
                        }
                        if (el) {
                            const obs = new MutationObserver(() => {
                                if (el.getAttribute('data-state') === 'squish') {
                                    window.__m121SquishSeen = true;
                                }
                            });
                            obs.observe(el, { attributes: true, attributeFilter: ['data-state'] });
                            window.__m121Observer = obs;
                        }
                    }"""
                )
                try:
                    pet.click()
                    page.wait_for_function(
                        """() => {
                            const el = document.querySelector('button.pet');
                            const squishOk = Boolean(window.__m121SquishSeen) || Boolean(el && el.getAttribute('data-state') === 'squish');
                            const lines = ['(〃ω〃)', '嘿嘿～', '别戳啦 >_<', '在呢在呢', '♡ ♡ ♡', '(｡•ᴗ•｡)'];
                            const text = document.body.innerText || '';
                            const pokeOk = lines.some((l) => text.includes(l));
                            return squishOk && pokeOk;
                        }""",
                        timeout=1200,
                        polling=25,
                    )
                except PlaywrightTimeoutError as exc:
                    diag = page.evaluate(
                        """() => {
                            const el = document.querySelector('button.pet');
                            const lines = ['(〃ω〃)', '嘿嘿～', '别戳啦 >_<', '在呢在呢', '♡ ♡ ♡', '(｡•ᴗ•｡)'];
                            const text = document.body.innerText || '';
                            return {
                                squishSeen: Boolean(window.__m121SquishSeen),
                                currentState: el ? el.getAttribute('data-state') : null,
                                pokeVisible: lines.some((l) => text.includes(l)),
                            };
                        }"""
                    )
                    raise AssertionError(
                        f"Expected ComposerPet `data-state='squish'` and kaomoji speech bubble after poke click, got {diag!r}"
                    ) from exc
                finally:
                    page.evaluate(
                        """() => {
                            if (window.__m121Observer) {
                                try { window.__m121Observer.disconnect(); } catch {}
                                delete window.__m121Observer;
                            }
                            delete window.__m121SquishSeen;
                        }"""
                    )
            assert_zero_page_errors(telemetry, f"M1_21_{label}")


def m1_22_composer_pet_state_sync_without_scaley_squash(session: MuseSession) -> None:
    """ComposerPet syncs `idle/typing/thinking/sleep` without whole-circle `scaleY` face-squashing."""
    with DelayedSSEServer(hold_before_first_chunk=True, reply_chunks=["收到啦！"]) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            pet = wait_for_visible(page.locator("button.pet"))
            assert pet.get_attribute("data-state") == "idle", (
                f"Expected initial pet state 'idle', got {pet.get_attribute('data-state')!r}"
            )

            # Check M3 upgrade: `.pet-face` must NOT use whole-circle `pet-blink` `scaleY(0.88)` squash
            pet_blink_check = page.evaluate(
                """() => {
                    const face = document.querySelector('.pet-face');
                    const petEl = document.querySelector('button.pet');
                    if (!face || !petEl) return { found: false };
                    const animName = (getComputedStyle(face).animationName || '').toLowerCase();
                    const hasEyelidOverlay = Boolean(
                        petEl.querySelector('[data-pet-eyelid], .pet-eyelid, .pet-eyes, svg')
                    );
                    return { found: true, animName, hasEyelidOverlay };
                }"""
            )
            assert pet_blink_check.get("found"), "`.pet-face` element not found inside `button.pet`"
            assert pet_blink_check.get("animName") != "pet-blink" or pet_blink_check.get("hasEyelidOverlay"), (
                f"[M3 Contract Gap] `ComposerPet` still uses whole-circle `pet-blink` scaleY squash "
                f"without expressive eyelid/squint overlay: {pet_blink_check!r}"
            )

            # Typing state
            textarea = wait_for_visible(page.locator('textarea[aria-label="输入消息"]'))
            textarea.fill("正在打字测试")
            page.wait_for_timeout(120)
            assert pet.get_attribute("data-state") == "typing", (
                f"Expected pet state 'typing', got {pet.get_attribute('data-state')!r}"
            )

            # Thinking state (held by DelayedSSEServer)
            wait_for_visible(page.locator('button[aria-label="发送消息"]')).click()
            assert sse.wait_for_request(timeout=5.0)
            page.wait_for_function(
                "() => document.querySelector('button.pet')?.getAttribute('data-state') === 'thinking'",
                timeout=2500,
            )
            assert page.locator("button.pet .pet-dot").count() >= 3, "Expected 3 `.pet-dot` indicators in thinking state"

            sse.release()
            wait_for_visible(page.get_by_text("收到啦"), timeout_ms=5000)
            page.wait_for_timeout(300)

            # Sleep state in Night mode
            wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
            page.wait_for_function(
                "() => document.querySelector('button.pet')?.getAttribute('data-state') === 'sleep'",
                timeout=2500,
            )
            assert first_visible(page.locator("button.pet .pet-zzz")) is not None, (
                "Expected `.pet-zzz` indicator in night sleep state"
            )
            assert_zero_page_errors(telemetry, "M1_22")


def m1_23_push_slide_side_sheet_and_bottom_dock(session: MuseSession) -> None:
    """Muse push-slide `SideSheet` peeks chat right, shows `+ 创建空间`/`新建伙伴`, and pinned `[⚙][搜索][📝]` dock."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_side_sheet(page)
        dbox = dialog.bounding_box()
        assert dbox is not None and 240 <= dbox["width"] <= 345, (
            f"Expected Muse 77.4% (~302px) drawer width at 390px viewport, got box={dbox!r}"
        )

        # Verify push-slide shifts main shell / chat panel to the right (chat peek visible)
        main_x = page.evaluate(
            """() => {
                const shell = document.querySelector('[data-main-shell]') || document.querySelector('main');
                return shell ? shell.getBoundingClientRect().left : 0;
            }"""
        )
        assert main_x >= 80, (
            f"[M4 Contract Gap] `SideSheet` did not push-slide main chat panel to the right (main.left={main_x:.1f}px < 80px)"
        )

        # Check `+ 创建空间` / `新建伙伴` action
        create_btn = first_visible(dialog.get_by_role("button", name=re.compile("创建空间|新建伙伴|新建空间")))
        assert create_btn is not None, (
            "[M4 Contract Gap] `SideSheet` missing `+ 创建空间` / `新建伙伴` action row"
        )

        # Check pinned bottom dock: Settings [⚙], Search input [搜索], Compose/New [📝]
        search_input = first_visible(dialog.locator('input[type="search"], input[placeholder*="搜索"]'))
        settings_btn = first_visible(dialog.locator('button[aria-label*="设置"]'))
        compose_btn = first_visible(
            dialog.locator('button[aria-label*="新对话"], button[aria-label*="新建"], button[aria-label*="写"]')
        )
        assert search_input is not None and settings_btn is not None and compose_btn is not None, (
            f"[M4 Contract Gap] `SideSheet` missing pinned bottom `[⚙][搜索][📝]` dock "
            f"(search={search_input is not None}, settings={settings_btn is not None}, compose={compose_btn is not None})"
        )

        # Exercise live search input
        search_input.fill("不存在的角色名称XYZ")
        page.wait_for_timeout(120)
        search_input.fill("")
        close_top_dialog(page)
        assert_zero_page_errors(telemetry, "M1_23")


def m1_24_character_studio_5_slot_profile_and_calibration(session: MuseSession) -> None:
    """`CharacterStudioDrawer` displays Profile Hero + 5-slot segmented bar + preserved 3-point `校准五官锚点`."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_character_studio(page)

        # 1. 5-slot segmented bar (`动态`, `安全`, `化身与互动`, `人设与声音`, `记忆与卡片`)
        expected_tabs = ("动态", "安全", "化身与互动", "人设与声音", "记忆与卡片")
        found_tabs = {}
        for tab_label in expected_tabs:
            tab = first_visible(
                dialog.get_by_role("tab", name=re.compile(re.escape(tab_label)))
            ) or first_visible(
                dialog.get_by_role("button", name=re.compile(re.escape(tab_label)))
            )
            if tab is not None:
                found_tabs[tab_label] = tab

        assert len(found_tabs) == 5, (
            f"[M4 Contract Gap] Expected Muse 5-slot Profile segmented bar {expected_tabs}, "
            f"found only {list(found_tabs.keys())}"
        )

        # 2. Profile Hero (`LiveMiniAvatar` / explicit hook OR opaque-box circular >=64px avatar + edit button + name above 5-slot bar)
        first_tab_box = found_tabs["动态"].bounding_box()
        active_name = (page.locator("header h1").first.inner_text() or "").strip()
        tab_top_y = float(first_tab_box["y"]) if first_tab_box else 9999.0
        has_hero = dialog.evaluate(
            """({ tabTopY, activeName }) => {
                if (
                    document.querySelector('[role="dialog"] [data-live-mini-avatar]') ||
                    document.querySelector('[role="dialog"] [data-profile-hero]') ||
                    document.querySelector('[role="dialog"] [data-avatar-fsm-state]') ||
                    document.querySelector('[role="dialog"] [data-fsm-state]')
                ) {
                    return true;
                }
                const dlg = document.querySelector('[role="dialog"]');
                if (!dlg) return false;
                let hasCircularHeroAvatar = false;
                for (const media of dlg.querySelectorAll('canvas, img')) {
                    const r = media.getBoundingClientRect();
                    if (r.width < 64 || r.height < 64) continue;
                    if (r.bottom > tabTopY + 12) continue;
                    const cs = getComputedStyle(media);
                    const pCs = media.parentElement ? getComputedStyle(media.parentElement) : cs;
                    const minSide = Math.min(r.width, r.height);
                    const rad = Math.max(parseFloat(cs.borderTopLeftRadius) || 0, parseFloat(pCs.borderTopLeftRadius) || 0);
                    if (rad >= minSide / 2 - 2) {
                        hasCircularHeroAvatar = true;
                        break;
                    }
                }
                const hasEditBtnAboveTabs = Array.from(dlg.querySelectorAll('button')).some((b) => {
                    const r = b.getBoundingClientRect();
                    if (r.width < 16 || r.height < 16 || r.top > tabTopY) return false;
                    const label = (b.getAttribute('aria-label') || b.getAttribute('title') || b.textContent || '');
                    return /编辑|换图|头像|修改|自定义/.test(label) || Boolean(b.querySelector('svg'));
                });
                const hasName = !activeName || (dlg.textContent || '').includes(activeName);
                return hasCircularHeroAvatar && hasEditBtnAboveTabs && hasName;
            }""",
            {"tabTopY": tab_top_y, "activeName": active_name},
        )
        assert has_hero, (
            "[M4 Contract Gap] `CharacterStudioDrawer` missing Profile Hero "
            "(`LiveMiniAvatar` or circular >=64px hero avatar + edit button + name above 5-slot bar)"
        )

        # 3. Switch to `化身与互动` and exercise preserved 3-point `校准五官锚点`
        found_tabs["化身与互动"].click()
        page.wait_for_timeout(180)
        cal_btn = wait_for_visible(
            dialog.get_by_role("button", name=re.compile("校准五官锚点")),
            timeout_ms=2500,
            failure_message="`校准五官锚点` button not visible inside `化身与互动` tab",
        )
        cal_btn.click()
        wait_for_visible(dialog.locator("[data-vaul-no-drag]"), timeout_ms=2000)

        readout = wait_for_visible(dialog.locator('[data-facerig-readout="true"]'), timeout_ms=2000)
        before_text = readout.inner_text()
        left_eye_handle = wait_for_visible(dialog.locator('button[data-landmark="leftEye"]'), timeout_ms=2000)
        wait_for_visible(dialog.locator('button[data-landmark="rightEye"]'), timeout_ms=2000)
        wait_for_visible(dialog.locator('button[data-landmark="mouth"]'), timeout_ms=2000)

        left_eye_handle.focus()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        page.wait_for_timeout(120)
        after_text = readout.inner_text()
        assert after_text != before_text, (
            f"Arrow-key nudging `leftEye` handle did not update `[data-facerig-readout='true']` ({before_text!r})"
        )
        close_top_dialog(page)
        assert_zero_page_errors(telemetry, "M1_24")


def m1_25_video_loop_pool_ui_upload_binding_and_clear(session: MuseSession) -> None:
    """P1 Video Loop Pool UI exposes 4 slots (`idle/thinking/speaking/happy`), binds valid WebM, and clears cleanly."""
    with tempfile.TemporaryDirectory() as tmp:
        clip_path = make_valid_webm_clip(Path(tmp) / "idle_loop.webm", color_rgb=(255, 130, 110), duration_sec=0.5)
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M1_25 P1 Video Loop Pool")
            dialog = open_character_studio(page)

            avatar_tab = first_visible(
                dialog.get_by_role("tab", name=re.compile("化身与互动"))
            ) or first_visible(
                dialog.get_by_role("button", name=re.compile("化身与互动"))
            )
            if avatar_tab is not None:
                avatar_tab.click()
                page.wait_for_timeout(180)

            video_inputs = dialog.locator('input[type="file"][accept*="video"]')
            slot_count = video_inputs.count()
            assert slot_count >= 4, (
                f"[M4 Contract Gap] Expected 4 P1 Video Loop Pool file inputs (`idle/thinking/speaking/happy`), "
                f"found {slot_count}"
            )

            # Bind valid WebM clip to `idle` slot
            idle_input = dialog.locator('[data-video-loop-slot="idle"] input[type="file"]').first
            if idle_input.count() == 0:
                idle_input = video_inputs.first
            idle_input.set_input_files(str(clip_path))
            page.wait_for_timeout(450)

            save_btn = first_visible(dialog.get_by_role("button", name=re.compile("保存并启用|保存")))
            if save_btn is not None:
                save_btn.click()
                page.wait_for_timeout(300)
            close_top_dialog(page)

            # Verify telemetry shows `idle` bound & active video playback without blank frame
            page.wait_for_function(
                """() => {
                    const s = window.__avatarState;
                    return Boolean(s && s.videoPool && Array.isArray(s.videoPool.boundSlots) && s.videoPool.boundSlots.includes('idle'));
                }""",
                timeout=3500,
                polling=50,
            )
            st = get_avatar_state(page) or {}
            assert "idle" in (st.get("videoPool") or {}).get("boundSlots", []), (
                f"Video pool telemetry missing 'idle' in boundSlots: {st.get('videoPool')!r}"
            )
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Stage rendered black/blank frame after binding valid WebM loop"

            # Re-open studio and clear `idle` slot -> returns cleanly to P0 canvas
            dialog = open_character_studio(page)
            avatar_tab = first_visible(
                dialog.get_by_role("tab", name=re.compile("化身与互动"))
            ) or first_visible(
                dialog.get_by_role("button", name=re.compile("化身与互动"))
            )
            if avatar_tab is not None:
                avatar_tab.click()
                page.wait_for_timeout(150)

            clear_btn = first_visible(
                dialog.locator('[data-video-loop-slot="idle"] button[aria-label*="清除"], [data-video-loop-slot="idle"] button:has-text("清除"), [data-video-loop-slot="idle"] button:has-text("移除")')
            ) or first_visible(dialog.get_by_role("button", name=re.compile("清除.*视频|移除.*idle|清除", re.I)))
            assert clear_btn is not None, "Could not locate clear/remove button for bound `idle` video loop slot"
            clear_btn.click()
            page.wait_for_timeout(300)
            close_top_dialog(page)

            page.wait_for_function(
                """() => {
                    const s = window.__avatarState;
                    return Boolean(s && s.videoPool && !s.videoPool.boundSlots.includes('idle'));
                }""",
                timeout=3000,
                polling=50,
            )
            assert_zero_page_errors(telemetry, "M1_25")


# ===========================================================================
# Registered Tier 1 Test Suite (25 Cases)
# ===========================================================================

CASES: list[MuseTestCase] = [
    # Group A — Autonomous Living Avatar
    MuseTestCase("M1_01", 1, "A: Living Avatar", "Autonomous biological blinking telemetry + eye-ROI pixel diff", m1_01_autonomous_blink_telemetry_and_eye_roi_diff),
    MuseTestCase("M1_02", 1, "A: Living Avatar", "Contemplative thinking gaze, head tilt & pixel diff via DelayedSSEServer", m1_02_thinking_gaze_tilt_and_pixel_diff),
    MuseTestCase("M1_03", 1, "A: Living Avatar", "Listening / user-typing posture & downward gaze decay", m1_03_listening_user_typing_state),
    MuseTestCase("M1_04", 1, "A: Living Avatar", "Speaking silent text-cadence lip-sync & mouth-ROI pixel diff", m1_04_speaking_silent_text_cadence_lip_sync),
    MuseTestCase("M1_05", 1, "A: Living Avatar", "Autonomous ambient_micro micro-acts & sleepy night state", m1_05_ambient_micro_and_sleepy_night_state),
    # Group B — User-Uploaded Photo Interactivity & Actions
    MuseTestCase("M1_06", 1, "B: Photo & Actions", "Custom offset-eye portrait upload + automatic FaceRig shift", m1_06_custom_offset_portrait_upload_and_auto_rig),
    MuseTestCase("M1_07", 1, "B: Photo & Actions", "Headpat (pat) happySquint, blush, eye-ROI diff & no double-trigger", m1_07_headpat_happy_squint_blush_and_single_trigger),
    MuseTestCase("M1_08", 1, "B: Photo & Actions", "Cheek poke (poke) cheekSquish, recoil & cheek-ROI diff", m1_08_cheek_poke_squish_recoil_and_roi_diff),
    MuseTestCase("M1_09", 1, "B: Photo & Actions", "Double-tap (heart) asymmetric wink without stale single-tap trigger", m1_09_double_tap_heart_wink_without_stale_single_tap),
    MuseTestCase("M1_10", 1, "B: Photo & Actions", "Long-press (hug) + all 6 InteractMenu gift actions", m1_10_long_press_hug_and_all_six_interact_menu_actions),
    # Group C — Muse Mobile & Desktop Layout
    MuseTestCase("M1_11", 1, "C: Muse Layout", "Mobile 390x844 floating 3-zone header, LiveMiniAvatar & divider-free capsule", m1_11_mobile_floating_3zone_header_and_live_mini_avatar),
    MuseTestCase("M1_12", 1, "C: Muse Layout", "Desktop 1440x900 cream workbench with 56px vertical Icon Rail & stage inspector", m1_12_desktop_muse_cream_workbench_and_icon_rail),
    MuseTestCase("M1_13", 1, "C: Muse Layout", "Mobile stage 小/中/大 ascending sizes & bottom pill grabber collapse/expand", m1_13_mobile_stage_sizes_and_bottom_pill_grabber),
    MuseTestCase("M1_14", 1, "C: Muse Layout", "In-bubble full-width dashed quick-reply rows & inline action status card", m1_14_in_bubble_dashed_quick_replies_and_action_status_card),
    MuseTestCase("M1_15", 1, "C: Muse Layout", "Quote-reply composer context strip above input without pet overlap", m1_15_quote_reply_composer_context_strip),
    # Group D — Dopamine Cream Palette System & Tactile Feedback
    MuseTestCase("M1_16", 1, "D: Cream & Palettes", "Default light cream #FFF7F0 + peach + cycling all 8 swatches incl. auto & oat", m1_16_default_cream_and_all_8_palettes_cycle),
    MuseTestCase("M1_17", 1, "D: Cream & Palettes", "Day / Night / System display mode switching & reload persistence", m1_17_day_night_system_display_mode_persistence),
    MuseTestCase("M1_18", 1, "D: Cream & Palettes", "Tactile spring press & particle burst cap (<=12) & cleanup (<=900ms)", m1_18_tactile_spring_press_and_particle_burst_cap),
    MuseTestCase("M1_19", 1, "D: Cream & Palettes", "AppearanceSheet vertical iPhone Silhouette live preview", m1_19_appearance_sheet_iphone_silhouette_live_preview),
    MuseTestCase("M1_20", 1, "D: Cream & Palettes", "Single-row 8-swatch pill card with Slot 0 auto outer ring & zero face checkmark", m1_20_single_row_8_swatch_slot0_auto_clean_ring),
    # Group E — Q-Mini Composer Pet & Muse Navigation Surfaces
    MuseTestCase("M1_21", 1, "E: Pet & Nav", "ComposerPet perch clearance (zero overlap) & poke kaomoji/squish", m1_21_composer_pet_perch_clearance_and_poke),
    MuseTestCase("M1_22", 1, "E: Pet & Nav", "ComposerPet state sync (idle/typing/thinking/sleep) without whole-circle scaleY squash", m1_22_composer_pet_state_sync_without_scaley_squash),
    MuseTestCase("M1_23", 1, "E: Pet & Nav", "Push-slide SideSheet with create space/partner & pinned [⚙][搜索][📝] dock", m1_23_push_slide_side_sheet_and_bottom_dock),
    MuseTestCase("M1_24", 1, "E: Pet & Nav", "CharacterStudioDrawer Profile Hero, 5-slot segmented bar & 3-point calibration", m1_24_character_studio_5_slot_profile_and_calibration),
    MuseTestCase("M1_25", 1, "E: Pet & Nav", "P1 Video Loop Pool UI slots (idle/thinking/speaking/happy) WebM bind & clear", m1_25_video_loop_pool_ui_upload_binding_and_clear),
]
