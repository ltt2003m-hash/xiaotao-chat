"""Tier 1 — Opaque-box feature coverage tests (T1_01 .. T1_19)."""

from __future__ import annotations

import base64
import json
import re
import tempfile
import time
from pathlib import Path
from typing import Any

from tests.e2e.harness import (
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    E2ESession,
    TestCase,
    assert_clean_page,
    close_drawer,
    eval_image_or_canvas_non_blank,
    expand_vision_routing_section,
    first_visible,
    http_json_get,
    http_json_post,
    http_sse_post,
    install_openai_sse_mock,
    make_sillytavern_card_v2,
    make_synthetic_png,
    open_character_studio,
    open_memory_drawer,
    open_plugin_dock,
    open_settings,
    send_chat_message,
    set_api_key_in_settings,
    wait_for_drawer_closed,
    wait_for_visible,
)


def t1_01_boot_and_day_night_layout(session: E2ESession) -> None:
    """Desktop 1440x900 & Mobile 390x844 boot, Quiet Alabaster Day/Night toggle & persistence."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        assert_clean_page(page, telemetry, "T1_01 desktop day boot")
        wait_for_visible(
            page.locator("header h1"),
            failure_message="Active character heading <h1> missing on desktop boot",
        )
        wait_for_visible(
            page.locator('textarea[aria-label="输入消息"]'),
            failure_message="Composer textarea missing on desktop boot",
        )
        # Default Day mode
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "night", (
            "Expected Day theme by default on fresh context"
        )
        day_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")

        # Toggle to Warm-Lamp Night mode
        page.locator('button[aria-label="切换日夜画布"]').click()
        page.wait_for_timeout(100)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Clicking night toggle did not set html[data-theme='night']"
        )
        night_bg = page.evaluate("() => getComputedStyle(document.body).backgroundColor")
        assert night_bg != day_bg, f"Night mode body background did not change ({day_bg} == {night_bg})"
        assert_clean_page(page, telemetry, "T1_01 desktop night")

        # Reload -> Night theme persists
        page.reload(wait_until="domcontentloaded", timeout=max(12000, session.timeout_ms))
        wait_for_visible(
            page.locator('section[aria-label="角色具身舞台"]'),
            timeout_ms=max(8000, session.timeout_ms),
        )
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Night theme did not persist across reload"
        )
        # Toggle back to Day
        page.locator('button[aria-label="切换日夜画布"]').click()
        page.wait_for_timeout(80)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") != "night", (
            "Could not toggle back from Night to Day"
        )

    # Mobile 390x844 boot
    with session.open_page(viewport=MOBILE_VIEWPORT) as (_, page, telemetry):
        assert_clean_page(page, telemetry, "T1_01 mobile day boot")
        wait_for_visible(
            page.locator('textarea[aria-label="输入消息"]'),
            failure_message="Composer textarea missing on mobile 390x844 boot",
        )
        page.locator('button[aria-label="切换日夜画布"]').click()
        page.wait_for_timeout(100)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"
        assert_clean_page(page, telemetry, "T1_01 mobile night")


def t1_02_settings_custom_base_url_and_vision_routing(session: E2ESession) -> None:
    """M1: SettingsModal exposes provider presets, custom Base URL, and independent Vision routing."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_settings(page)
        dialog_text = dialog.inner_text()

        # 1. Provider presets (DeepSeek / OpenRouter / Ollama / 硅基流动 / 通义千问)
        preset_hits = re.findall(r"(OpenRouter|Ollama|硅基流动|SiliconFlow|通义|千问|Qwen|自定义)", dialog_text, re.I)
        assert len(preset_hits) >= 2, (
            "SettingsModal lacks M1 OpenAI-compatible provider presets "
            "(expected >=2 of OpenRouter/Ollama/SiliconFlow/Qwen/自定义)"
        )

        # 2. Custom Text Base URL input
        base_url_input = first_visible(
            dialog.locator(
                'input[placeholder*="http"], input[placeholder*="v1"], input[placeholder*="Base URL"], '
                'input[aria-label*="Base URL"], input[aria-label*="接口地址"]'
            )
        )
        assert base_url_input is not None, (
            "SettingsModal lacks editable Custom OpenAI-Compatible Base URL input (M1 P0 #1)"
        )

        # 3. Independent Vision channel controls (expand collapsible section if needed)
        assert re.search(r"(视觉模型|多模态|Vision)", dialog_text, re.I), (
            "SettingsModal lacks dedicated Vision model routing section/controls (M1 P0 #1)"
        )
        expand_vision_routing_section(dialog)
        vision_inputs = dialog.locator(
            'input[placeholder*="vision" i], input[placeholder*="vl" i], input[placeholder*="视觉"], '
            'input[placeholder*="gemini" i], input[aria-label*="视觉"], input[aria-label*="Vision" i], '
            'select[aria-label*="视觉"]'
        )
        vision_input = first_visible(vision_inputs)
        assert vision_input is not None, (
            "SettingsModal lacks Vision model input/selector control (M1 P0 #1)"
        )

        # Fill custom values, save, reopen and assert persistence
        base_url_input.fill("https://custom-e2e.example.com/v1")
        if vision_input.evaluate("el => el.tagName") == "INPUT":
            vision_input.fill("qwen-vl-max-e2e")
        key_input = first_visible(dialog.locator('input[placeholder*="sk-"]'))
        if key_input is not None:
            key_input.fill("sk-e2e-custom-12345678")
        dialog.get_by_role("button", name=re.compile("^保存")).first.click()
        page.wait_for_timeout(250)
        close_drawer(page)

        dialog2 = open_settings(page)
        base_url_input2 = first_visible(
            dialog2.locator(
                'input[placeholder*="http"], input[placeholder*="v1"], input[placeholder*="Base URL"], '
                'input[aria-label*="Base URL"], input[aria-label*="接口地址"]'
            )
        )
        assert base_url_input2 is not None
        assert "custom-e2e.example.com" in base_url_input2.input_value(), (
            f"Custom Base URL did not persist across reopen (got: {base_url_input2.input_value()!r})"
        )
        assert_clean_page(page, telemetry, "T1_02 settings custom base url")


def t1_03_https_ws_mixed_content_diagnostics(session: E2ESession) -> None:
    """M1: Genuine https:// origin shows inline mixed-content diagnostic & wss:// pairing guide for ws://."""
    https_origin = "https://xiaotao-e2e.local"
    with session.open_page(viewport=DESKTOP_VIEWPORT, https_origin=https_origin) as (_, page, telemetry):
        proto = page.evaluate("() => window.location.protocol")
        assert proto == "https:", f"Expected genuine https: origin via proxy, got {proto!r}"

        dialog = open_settings(page)
        ws_input = wait_for_visible(
            dialog.locator('input[placeholder*="ws://"]'),
            failure_message="Local WS backend URL input not visible in SettingsModal",
        )
        ws_input.fill("ws://192.168.1.10:8000/ws/chat")
        page.wait_for_timeout(250)

        diag_text = dialog.inner_text()
        assert re.search(r"(混合内容|Mixed Content|HTTPS.*ws://|明文\s*ws://|拦截)", diag_text, re.I), (
            "SettingsModal did not display HTTPS -> ws:// mixed-content diagnostic warning (M1 P2 #8)"
        )
        assert re.search(r"(Cloudflare|Tailscale|Caddy|mkcert|wss://)", diag_text, re.I), (
            "SettingsModal mixed-content diagnostic lacks actionable wss:// pairing guidance "
            "(Cloudflare Tunnel / Tailscale Serve / Caddy / mkcert)"
        )

        # Switching to wss:// should clear the blocked mixed-content warning
        ws_input.fill("wss://companion.example.com/ws/chat")
        page.wait_for_timeout(250)
        diag_after = dialog.inner_text()
        assert not re.search(r"(混合内容|Mixed Content|明文\s*ws://|拦截)", diag_after, re.I), (
            f"Blocked mixed-content alert did not clear after switching to wss://: {diag_after[-300:]!r}"
        )
        assert_clean_page(page, telemetry, "T1_03 https mixed content")


def t1_04_zero_key_offline_experience_mode(session: E2ESession) -> None:
    """M2: First-run zero-key Offline Experience Mode, Browser TTS toggle, 1-Tap memory & Dreaming."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        demo_btn = first_visible(
            page.get_by_role("button", name=re.compile("离线体验|启动离线体验"))
        )
        assert demo_btn is not None, (
            "First-run zero-key screen lacks one-click 「启动离线体验」 CTA button (M2 P0 #3)"
        )
        demo_btn.click()
        page.wait_for_timeout(450)

        body_text = page.locator("body").inner_text()
        assert re.search(r"离线体验", body_text), (
            "Offline Experience status indicator did not appear after activating demo mode"
        )

        # Verify browser TTS / speaker toggle exists
        tts_toggle = first_visible(
            page.locator(
                'button[aria-label*="朗读"], button[aria-label*="语音输出"], '
                'button[aria-label*="语音朗读"], button[aria-label*="声音"], button[aria-label*="静音"]'
            )
        )
        assert tts_toggle is not None, (
            "Browser TTS mute/unmute speaker toggle button missing in M2 Offline/Embodiment UI"
        )

        # Trigger deterministic 1-Tap memory candidate without any API key
        send_chat_message(page, "我不吃香菜，平时喜欢喝冰美式")
        remember_btn = wait_for_visible(
            page.get_by_role("button", name=re.compile("^记住$")),
            failure_message="1-Tap memory candidate 「记住」 button did not appear in offline mode",
        )
        remember_btn.click()
        page.wait_for_timeout(300)

        # Trigger Dreaming consolidation cleanly offline
        page.locator('button[aria-label="睡眠记忆巩固"]').click()
        wait_for_visible(
            page.get_by_text(re.compile("睡醒短笺|记忆已巩固")),
            failure_message="Dreaming 「睡醒短笺」 card did not render in offline mode",
        )
        assert_clean_page(page, telemetry, "T1_04 offline experience mode")


def t1_05_character_studio_crud_and_card_v2(session: E2ESession) -> None:
    """Baseline: Character Studio create/switch + SillyTavern Card v2 export & import."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_character_studio(page)
        dialog.get_by_role("button", name="新建角色").click()
        page.wait_for_timeout(200)

        # Fill create form
        dialog.locator('input[placeholder*="阿野"]').fill("测试搭档阿木")
        dialog.locator('input[placeholder*="深夜电台"]').fill("理性温和的代码搭子")
        dialog.locator('textarea[placeholder*="第一句话"]').fill("嗨，我是阿木，今天一起推进项目吧。")
        dialog.get_by_role("button", name="保存并启用").click()
        close_drawer(page)

        # Verify active character switched in header
        wait_for_visible(
            page.locator("header h1").get_by_text("测试搭档阿木"),
            failure_message="Active character heading <h1> did not switch to '测试搭档阿木'",
        )

        # Export SillyTavern Card v2 JSON
        dialog = open_character_studio(page)
        with tempfile.TemporaryDirectory() as tmpdir:
            with page.expect_download(timeout=8000) as dl_info:
                dialog.get_by_role("button", name="导出卡").first.click()
            dl = dl_info.value
            out_path = Path(tmpdir) / dl.suggested_filename
            dl.save_as(str(out_path))
            raw = out_path.read_text(encoding="utf-8")
            card = json.loads(raw)
            assert card.get("spec") == "chara_card_v2", f"Unexpected card spec: {card.get('spec')!r}"
            assert "sk-" not in raw, "Exported character card must never contain API keys"

            # Import a SillyTavern Card v2 fixture
            fixture = make_sillytavern_card_v2(name="苏晚E2E")
            fixture_path = Path(tmpdir) / "suwan-card-v2.json"
            fixture_path.write_text(json.dumps(fixture, ensure_ascii=False), encoding="utf-8")
            file_input = dialog.locator('input[type="file"][accept*=".json"]').first
            file_input.set_input_files(str(fixture_path))

            # Confirm imported character appears in studio list or became active (async IDB write)
            wait_for_visible(
                page.get_by_text("苏晚E2E"),
                failure_message="Imported SillyTavern Card v2 character '苏晚E2E' did not appear after import",
            )
        assert_clean_page(page, telemetry, "T1_05 character studio card v2")


def t1_06_character_studio_landmark_calibration(session: E2ESession) -> None:
    """M2: Character Studio visual eye/mouth landmark calibration editor, nudge, reset & persist."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_character_studio(page)
        dialog.get_by_role("button", name=re.compile("编辑")).first.click()
        page.wait_for_timeout(250)

        # Upload a synthetic 200x200 portrait PNG
        photo_input = dialog.locator('input[type="file"][accept*="image"]').first
        photo_input.set_input_files(
            {"name": "portrait.png", "mimeType": "image/png", "buffer": make_synthetic_png(200, 200)}
        )
        page.wait_for_timeout(300)

        # Open or locate facial landmark calibration controls
        calib_toggle = first_visible(
            dialog.get_by_role("button", name=re.compile("校准|五官|锚点"))
        )
        if calib_toggle is not None:
            calib_toggle.click()
            page.wait_for_timeout(200)

        left_eye = first_visible(
            dialog.locator('[aria-label*="左眼"], [data-landmark="leftEye"], button:has-text("左眼")')
        )
        right_eye = first_visible(
            dialog.locator('[aria-label*="右眼"], [data-landmark="rightEye"], button:has-text("右眼")')
        )
        mouth = first_visible(
            dialog.locator('[aria-label*="嘴部"], [aria-label*="嘴巴"], [data-landmark="mouth"], button:has-text("嘴")')
        )
        assert left_eye is not None and right_eye is not None and mouth is not None, (
            "Character Studio edit form lacks visual eye/mouth landmark calibration handles "
            "(左眼/右眼/嘴部) required by M2 P2 #7"
        )

        def _snapshot_handle(dlg: Any, handle: Any) -> dict[str, Any]:
            geom = handle.evaluate(
                """(el) => {
                  const r = el.getBoundingClientRect();
                  const p = el.offsetParent ? el.offsetParent.getBoundingClientRect() : { left: 0, top: 0, width: 1, height: 1 };
                  return {
                    x: Number(r.left.toFixed(2)),
                    y: Number(r.top.toFixed(2)),
                    relX: p.width > 0 ? Number(((r.left - p.left) / p.width).toFixed(4)) : 0,
                    relY: p.height > 0 ? Number(((r.top - p.top) / p.height).toFixed(4)) : 0,
                    ariaVal: el.getAttribute('aria-valuenow') || '',
                    ariaText: el.getAttribute('aria-valuetext') || '',
                    style: el.getAttribute('style') || ''
                  };
                }"""
            )
            geom["text"] = dlg.inner_text()
            return geom

        def _handle_moved(a: dict[str, Any], b: dict[str, Any]) -> bool:
            return (
                abs(a["x"] - b["x"]) >= 0.5
                or abs(a["y"] - b["y"]) >= 0.5
                or abs(a["relX"] - b["relX"]) >= 0.002
                or abs(a["relY"] - b["relY"]) >= 0.002
                or a["ariaVal"] != b["ariaVal"]
                or a["ariaText"] != b["ariaText"]
                or a["style"] != b["style"]
            )

        # 1. Nudge mouth handle with keyboard and assert measurable delta
        baseline = _snapshot_handle(dialog, mouth)
        mouth.focus()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(150)
        nudged_1 = _snapshot_handle(dialog, mouth)
        assert _handle_moved(baseline, nudged_1) or nudged_1["text"] != baseline["text"], (
            "Keyboard nudging (ArrowRight/ArrowDown) produced zero measurable delta on mouth landmark handle: "
            f"before=({baseline['relX']},{baseline['relY']}, style={baseline['style']!r}), "
            f"after=({nudged_1['relX']},{nudged_1['relY']}, style={nudged_1['style']!r})"
        )

        # 2. Click 「恢复默认」 and assert coordinates/readout revert to baseline
        reset_btn = first_visible(dialog.get_by_role("button", name=re.compile("恢复默认|重置校准|重置锚点")))
        assert reset_btn is not None, "Landmark calibration editor lacks 「恢复默认」 reset button"
        reset_btn.click()
        page.wait_for_timeout(150)
        after_reset = _snapshot_handle(dialog, mouth)
        assert _handle_moved(nudged_1, after_reset) or after_reset["text"] != nudged_1["text"], (
            "Clicking 「恢复默认」 did not change mouth landmark handle from its nudged position"
        )
        assert (
            abs(after_reset["relX"] - baseline["relX"]) <= 0.015
            and abs(after_reset["relY"] - baseline["relY"]) <= 0.015
            and after_reset["ariaVal"] == baseline["ariaVal"]
            and after_reset["ariaText"] == baseline["ariaText"]
        ), (
            "Clicking 「恢复默认」 did not revert mouth landmark handle to baseline: "
            f"baseline=({baseline['relX']},{baseline['relY']}), "
            f"after_reset=({after_reset['relX']},{after_reset['relY']})"
        )

        # 3. Nudge again, assert delta, save, reopen Character Studio and verify persistence
        mouth.focus()
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowRight")
        page.keyboard.press("ArrowDown")
        page.wait_for_timeout(150)
        saved_state = _snapshot_handle(dialog, mouth)
        assert _handle_moved(after_reset, saved_state) or saved_state["text"] != after_reset["text"], (
            "Second keyboard nudge produced zero measurable delta before saving"
        )

        dialog.get_by_role("button", name="保存并启用").click()
        page.wait_for_timeout(300)
        if first_visible(page.locator('[role="dialog"]')) is not None:
            close_drawer(page)

        # Reopen Character Studio -> edit same character -> verify calibrated value persisted
        dialog2 = open_character_studio(page)
        dialog2.get_by_role("button", name=re.compile("编辑")).first.click()
        page.wait_for_timeout(250)
        calib_toggle2 = first_visible(dialog2.get_by_role("button", name=re.compile("校准|五官|锚点")))
        if calib_toggle2 is not None:
            calib_toggle2.click()
            page.wait_for_timeout(200)
        mouth2 = first_visible(
            dialog2.locator('[aria-label*="嘴部"], [aria-label*="嘴巴"], [data-landmark="mouth"], button:has-text("嘴")')
        )
        assert mouth2 is not None, "Mouth landmark handle missing after reopening Character Studio"
        reopened = _snapshot_handle(dialog2, mouth2)
        assert _handle_moved(baseline, reopened) or reopened["text"] != baseline["text"], (
            "Calibrated mouth landmark reverted to default instead of persisting across Studio reopen"
        )
        assert (
            abs(reopened["relX"] - saved_state["relX"]) <= 0.02
            and abs(reopened["relY"] - saved_state["relY"]) <= 0.02
            and (not saved_state["ariaVal"] or reopened["ariaVal"] == saved_state["ariaVal"])
        ), (
            "Calibrated mouth landmark did not persist accurately across Studio reopen: "
            f"saved=({saved_state['relX']},{saved_state['relY']}, aria={saved_state['ariaVal']!r}), "
            f"reopened=({reopened['relX']},{reopened['relY']}, aria={reopened['ariaVal']!r})"
        )
        assert_clean_page(page, telemetry, "T1_06 landmark calibration")


def t1_07_avatar_stage_modes_and_fullscreen_dialog(session: E2ESession) -> None:
    """M2: LivePhoto canvas, styled 2.5D (>=120px + 24px radius), rain toggle & fullscreen role=dialog."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        # 1. LivePhoto canvas visible and non-zero
        canvas = wait_for_visible(
            page.locator(".stage-canvas-host canvas"),
            failure_message="LivePhoto <canvas> not rendered inside .stage-canvas-host",
        )
        box = canvas.bounding_box()
        assert box is not None and box["width"] >= 180 and box["height"] >= 180, (
            f"LivePhoto canvas bounding box too small: {box}"
        )

        # 2. Switch to 2.5D mode -> assert properly styled (>=120px + 24px radius)
        page.get_by_role("tab", name="2.5D").click()
        page.wait_for_timeout(250)
        chibi_metrics = page.evaluate(
            """() => {
              const stage = document.querySelector('[data-role="chibi25d-stage"]');
              if (!stage) return { found: false };
              const img = stage.querySelector('img');
              const fig = stage.querySelector('.chibi25d-figure, .stage-portrait-figure') || img;
              if (!img || !fig) return { found: false, reason: 'no_figure_or_img' };
              const imgRect = img.getBoundingClientRect();
              const figCs = getComputedStyle(fig);
              const imgCs = getComputedStyle(img);
              const radius = parseFloat(figCs.borderTopLeftRadius) || parseFloat(imgCs.borderTopLeftRadius) || 0;
              return {
                found: true,
                width: Math.round(imgRect.width),
                height: Math.round(imgRect.height),
                radius
              };
            }"""
        )
        assert chibi_metrics.get("found"), f"2.5D stage failed to render: {chibi_metrics}"
        assert chibi_metrics["width"] >= 120 and chibi_metrics["height"] >= 120, (
            f"2.5D portrait rendered unstyled/tiny ({chibi_metrics['width']}x{chibi_metrics['height']}px < 120x120px; M2 CSS repair needed)"
        )
        assert abs(chibi_metrics["radius"] - 24.0) <= 1.0, (
            f"2.5D portrait card border-radius must be 24px per DESIGN.md, got {chibi_metrics['radius']}px"
        )

        # Switch back to LivePhoto
        page.get_by_role("tab", name="单图动态").click()
        page.wait_for_timeout(200)

        # 3. Rain ambience toggle works without console/page errors
        rain_btn = page.locator('button[aria-label="切换窗外雨声"]')
        rain_btn.click()
        page.wait_for_timeout(150)
        rain_btn.click()

        # 4. Fullscreen face-to-face mode uses accessible role="dialog" + aria-modal="true" + Escape exit
        page.locator('button[aria-label="进入全屏面对面模式"]').click()
        page.wait_for_timeout(250)
        fs_dialog = first_visible(page.locator('section[role="dialog"][aria-modal="true"], [role="dialog"][aria-modal="true"]'))
        assert fs_dialog is not None, (
            "Fullscreen face-to-face stage lacks accessible role='dialog' aria-modal='true' (M2 a11y requirement)"
        )
        page.keyboard.press("Escape")
        page.wait_for_timeout(250)
        assert first_visible(page.locator('button[aria-label="退出全屏面对面"]')) is None, (
            "Pressing Escape did not exit fullscreen face-to-face mode"
        )
        assert_clean_page(page, telemetry, "T1_07 stage modes & fullscreen")


def t1_08_memory_dreaming_core(session: E2ESession) -> None:
    """Baseline: USER.md/MEMORY.md edit, Tombstone scrub, Dreaming + 0% resurrection + Undo, Search."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        install_openai_sse_mock(page, responder=lambda _: ["今天喝的桂花乌龙茶真香呀。"])
        set_api_key_in_settings(page, "sk-e2e-mem-12345678")
        send_chat_message(page, "我今天泡了一杯桂花乌龙茶")
        wait_for_visible(
            page.locator("main").get_by_text("桂花乌龙茶").first,
            failure_message="Mocked chat message did not appear in timeline",
        )

        dialog = open_memory_drawer(page)
        # Edit USER.md and MEMORY.md
        textareas = dialog.locator("textarea")
        assert textareas.count() >= 2, "Expected USER.md and MEMORY.md textareas in MemoryDreamDrawer"
        textareas.nth(0).fill("- 喜爱乌龙茶\n- 晚睡早起")
        textareas.nth(1).fill("- 曾经住在北京朝阳\n- 下周有产品演示")
        dialog.get_by_role("button", name="保存常驻记忆").click()
        page.wait_for_timeout(250)

        # Reopen to confirm persistence
        close_drawer(page)
        dialog = open_memory_drawer(page)
        assert "喜爱乌龙茶" in dialog.locator("textarea").nth(0).input_value()
        assert "住在北京朝阳" in dialog.locator("textarea").nth(1).input_value()

        # Add Tombstone for "住在北京朝阳" -> permanently scrubbed (async IDB write)
        dialog.locator('input[placeholder*="彻底遗忘"]').fill("住在北京朝阳")
        dialog.get_by_role("button", name="永久抹除").click()
        scrub_deadline = time.monotonic() + 3.0
        while time.monotonic() < scrub_deadline:
            if "住在北京朝阳" not in dialog.locator("textarea").nth(1).input_value():
                break
            page.wait_for_timeout(60)
        assert "住在北京朝阳" not in dialog.locator("textarea").nth(1).input_value(), (
            "Tombstone did not scrub forgotten fact from MEMORY.md"
        )

        # Switch to 睡眠梦境 and run Dreaming
        dialog.get_by_role("button", name="睡眠梦境").click()
        page.wait_for_timeout(60)
        dream_btn = wait_for_visible(
            dialog.get_by_role("button", name=re.compile("睡一觉并整理记忆")),
            failure_message="Dreaming trigger button not visible",
        )
        dream_btn.click()
        wait_for_visible(
            dialog.get_by_role("button", name="一键撤销"),
            timeout_ms=max(6000, session.timeout_ms),
            failure_message="Dreaming log with 「一键撤销」 did not appear",
        )

        # Verify 0% tombstone resurrection in MEMORY.md
        dialog.get_by_role("button", name="常驻记忆").click()
        page.wait_for_timeout(60)
        assert "住在北京朝阳" not in dialog.locator("textarea").nth(1).input_value(), (
            "Tombstoned fact resurrected after Dreaming consolidation!"
        )

        # Undo Dreaming
        dialog.get_by_role("button", name="睡眠梦境").click()
        page.wait_for_timeout(60)
        wait_for_visible(dialog.get_by_role("button", name="一键撤销")).click()
        wait_for_visible(
            dialog.get_by_text("已撤销回滚"),
            failure_message="Dreaming atomic undo did not show 「已撤销回滚」",
        )

        # Historical search: positive recall hit + negative miss check
        dialog.get_by_role("button", name="历史检索").click()
        page.wait_for_timeout(60)
        search_input = dialog.locator('input[placeholder*="搜索"]')
        search_input.fill("桂花乌龙茶")
        dialog.get_by_role("button", name="检索", exact=True).click()
        wait_for_visible(
            dialog.get_by_text(re.compile("你说|小涛说|桂花乌龙茶")).first,
            failure_message="Historical search did not return matching session hit for '桂花乌龙茶'",
        )
        assert "未找到匹配的历史片段" not in dialog.inner_text(), (
            "Historical search showed empty-state instead of matching '桂花乌龙茶'"
        )
        search_input.fill("ZZZ_IMPOSSIBLE_998811_QQQ")
        dialog.get_by_role("button", name="检索", exact=True).click()
        wait_for_visible(
            dialog.get_by_text("未找到匹配的历史片段"),
            failure_message="Historical search for impossible keyword did not settle to empty-state 「未找到匹配的历史片段」",
        )
        empty_text = dialog.inner_text()
        assert "你说" not in empty_text and "小涛说" not in empty_text, (
            f"Historical search returned false-positive hits for impossible keyword: {empty_text[-200:]!r}"
        )
        assert_clean_page(page, telemetry, "T1_08 memory dreaming core")


def t1_09_memory_ebbinghaus_and_living_chronicle(session: E2ESession) -> None:
    """M3/M5: Memory Drawer Ebbinghaus vitality/Pin inspector & Living Chronicle tab (共同生活手账)."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_memory_drawer(page)
        # Save a fact so atomic fact list has at least one item
        textareas = dialog.locator("textarea")
        textareas.nth(0).fill("- 每天早上喝手冲浅烘咖啡")
        dialog.get_by_role("button", name="保存常驻记忆").click()
        page.wait_for_timeout(300)

        # Check M3 Ebbinghaus vitality / pin inspector UI
        hermes_text = dialog.inner_text()
        has_vitality = bool(re.search(r"(记忆鲜活度|保持率|艾宾浩斯|遗忘曲线|置顶|固定记忆|Vitality)", hermes_text, re.I))
        pin_btn = first_visible(
            dialog.locator('button[aria-label*="置顶"], button[title*="置顶"], button:has-text("置顶")')
        )
        assert has_vitality or pin_btn is not None, (
            "MemoryDreamDrawer lacks M3 Ebbinghaus vitality / Pin inspector UI (Diff #1)"
        )

        # Check M5 Living Chronicle tab (共同生活手账 / 生活手账)
        chronicle_tab = first_visible(
            dialog.get_by_role("button", name=re.compile("生活手账|共同生活手账|手账"))
        )
        if chronicle_tab is None:
            chronicle_tab = first_visible(
                dialog.get_by_role("tab", name=re.compile("生活手账|共同生活手账|手账"))
            )
        assert chronicle_tab is not None, (
            "MemoryDreamDrawer lacks M5 Living Chronicle tab (「共同生活手账」/「生活手账」, Diff #4)"
        )
        chronicle_tab.click()
        page.wait_for_timeout(200)
        export_btn = first_visible(
            dialog.get_by_role("button", name=re.compile("导出手账|导出 Markdown|导出纪念|导出"))
        )
        assert export_btn is not None, "Living Chronicle tab lacks keepsake export button"
        assert_clean_page(page, telemetry, "T1_09 ebbinghaus & chronicle")


def t1_10_encrypted_archive_export_restore_zero_leak(session: E2ESession) -> None:
    """M3 / H-11: Encrypted .xiaotao.json PBKDF2 + AES-256-GCM export, zero key leak, and restore."""
    secret_text_key = "sk-leak-probe-99887766"
    sentinel_fact = "PRIVATE_ARCHIVE_SENTINEL_2026"
    passphrase = "TestPass!2026"

    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        set_api_key_in_settings(page, secret_text_key, remember=True)

        dialog = open_memory_drawer(page)
        dialog.locator("textarea").nth(0).fill(f"- {sentinel_fact}")
        dialog.get_by_role("button", name="保存常驻记忆").click()
        page.wait_for_timeout(250)

        dialog.get_by_role("button", name="加密档案").click()
        page.wait_for_timeout(150)
        pw_inputs = dialog.locator('input[type="password"]')
        assert pw_inputs.count() >= 2, "Expected passphrase + confirm inputs in 加密档案 tab"
        pw_inputs.nth(0).fill(passphrase)
        pw_inputs.nth(1).fill(passphrase)

        with tempfile.TemporaryDirectory() as tmpdir:
            try:
                with page.expect_download(timeout=2500) as dl_info:
                    dialog.get_by_role("button", name="加密导出").click()
            except Exception as exc:
                raise AssertionError(
                    "Clicking 「加密导出」 did not trigger a `.xiaotao.json` download "
                    "(known baseline defect H-11: archive schema mismatch in App.jsx)"
                ) from exc

            dl = dl_info.value
            assert dl.suggested_filename.endswith(".xiaotao.json"), (
                f"Expected .xiaotao.json download, got {dl.suggested_filename!r}"
            )
            archive_path = Path(tmpdir) / dl.suggested_filename
            dl.save_as(str(archive_path))
            raw_text = archive_path.read_text(encoding="utf-8")
            data = json.loads(raw_text)

            assert data.get("magic") == "XIAOTAO_ENCRYPTED_ARCHIVE", f"Invalid magic: {data.get('magic')!r}"
            assert data.get("cryptoVersion") == 1
            assert data["kdf"]["algorithm"] == "PBKDF2"
            assert data["kdf"]["hash"] == "SHA-256"
            assert int(data["kdf"]["iterations"]) >= 210000
            assert data["cipher"]["algorithm"] in ("AES-256-GCM", "AES-GCM")
            assert int(data["cipher"]["tagLength"]) == 128
            assert len(base64.b64decode(data["kdf"]["salt"])) == 16
            assert len(base64.b64decode(data["cipher"]["iv"])) == 12
            assert len(base64.b64decode(data["ciphertext"])) >= 18
            assert re.fullmatch(r"[0-9a-fA-F]{64}", str(data.get("payloadSha256", "")))

            # Zero plaintext & zero key leakage
            assert sentinel_fact not in raw_text, "Plaintext memory leaked unencrypted into archive!"
            assert secret_text_key not in raw_text, "API key leaked into exported archive!"
            assert '"apiKey"' not in raw_text and '"visionApiKey"' not in raw_text, (
                "Sensitive key field name leaked into exported archive!"
            )

            # Mutate USER.md then restore from archive
            dialog.get_by_role("button", name="常驻记忆").click()
            dialog.locator("textarea").nth(0).fill("- OVERWRITTEN_TEMP_STATE")
            dialog.get_by_role("button", name="保存常驻记忆").click()
            page.wait_for_timeout(200)

            dialog.get_by_role("button", name="加密档案").click()
            dialog.locator('input[type="password"]').nth(0).fill(passphrase)
            dialog.locator('input[type="file"][accept*=".json"]').first.set_input_files(str(archive_path))
            wait_for_visible(
                page.get_by_text(re.compile("解密恢复|已恢复")),
                failure_message="Encrypted archive restore toast did not appear",
            )
            dialog.get_by_role("button", name="常驻记忆").click()
            page.wait_for_timeout(200)
            restored = dialog.locator("textarea").nth(0).input_value()
            assert sentinel_fact in restored, (
                f"Archive restore did not recover sentinel fact ({sentinel_fact!r}); got {restored!r}"
            )
        assert_clean_page(page, telemetry, "T1_10 encrypted archive")


def t1_11_sprint2_plugins_core(session: E2ESession) -> None:
    """Baseline: Sprint 2 plugins — Focus Pomodoro, Late-Night Sleep, and Watch-Together drawer."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        # 1. Open Plugin Dock & inspect Watch-Together + Late-Night Sleep tabs
        dialog = open_plugin_dock(page)
        dialog.get_by_role("tab", name="陪我看").click()
        wait_for_visible(
            dialog.get_by_text("陪我看屏幕共感"),
            failure_message="Watch-Together drawer tab content did not render",
        )
        dialog.get_by_role("tab", name="深夜伴眠").click()
        wait_for_visible(
            dialog.get_by_role("button", name="15 分钟"),
            failure_message="Late-Night Sleep drawer tab presets did not render",
        ).click()

        # 2. Focus Pomodoro start -> live overlay -> early review
        dialog.get_by_role("tab", name="番茄钟").click()
        dialog.locator('input[placeholder*="专注小目标"]').fill("整理测试计划")
        dialog.get_by_role("button", name="开启 25 分钟专注").click()
        close_drawer(page)

        pomo_overlay = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_focus_pomodoro"]'),
            failure_message="Focus Pomodoro stage overlay did not appear",
        )
        assert re.search(r"\d{2}:\d{2}", pomo_overlay.inner_text()), "Pomodoro overlay missing MM:SS countdown"
        pomo_overlay.locator('button[aria-label="提前完成并验收"]').click()
        wait_for_visible(
            pomo_overlay.get_by_role("button", name="顺利完成"),
            failure_message="Pomodoro early review card did not appear",
        ).click()
        pomo_overlay.locator('input[placeholder*="小收获"]').fill("完成 E2E 核验")
        pomo_overlay.get_by_role("button", name="验收", exact=True).click()
        page.wait_for_timeout(150)

        # 3. Late-Night Sleep start via stage toolbar -> Night theme + overlay -> clean exit
        wait_for_visible(
            page.locator('button[aria-label="开启深夜伴眠"]'),
            failure_message="Late-Night Sleep stage toolbar toggle not visible",
        ).click()
        page.wait_for_timeout(150)

        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Late-Night Sleep did not activate Warm-Lamp Night theme"
        )
        sleep_overlay = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_late_night_sleep"]'),
            failure_message="Late-Night Sleep stage overlay did not appear",
        )
        sleep_overlay.locator('button[aria-label="结束深夜伴眠"]').click()
        page.wait_for_timeout(150)
        assert first_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_late_night_sleep"]')
        ) is None, "Late-Night Sleep overlay did not close on exit"
        assert_clean_page(page, telemetry, "T1_11 sprint2 plugins core")


def t1_12_watch_together_proactive_toggle_and_vision_gate(session: E2ESession) -> None:
    """M1: Watch-Together proactive commentary toggle & vision-model requirement gate."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_plugin_dock(page)
        dialog.get_by_role("tab", name="陪我看").click()
        page.wait_for_timeout(200)
        tab_text = dialog.inner_text()

        assert re.search(r"(主动搭话|主动吐槽|主动轻声吐槽|画面大变化)", tab_text), (
            "Watch-Together tab lacks M1 P0 #2 proactive commentary toggle (「画面大变化主动搭话」)"
        )
        assert re.search(r"(视觉模型|多模态模型|未配置视觉|配置视觉)", tab_text), (
            "Watch-Together tab lacks vision-model requirement gate hint when vision model is unconfigured"
        )
        assert_clean_page(page, telemetry, "T1_12 watch-together proactive gate")


def t1_13_sprint3_mini_games_offline(session: E2ESession) -> None:
    """M4: Sprint 3 Plugin A — 2-Minute Micro-Games (猜词/海龟汤/轻文字冒险) playable zero-key offline."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_plugin_dock(page)
        game_tab = first_visible(dialog.get_by_role("tab", name=re.compile("小游戏|轻小游戏|游戏")))
        assert game_tab is not None, (
            "Plugin Dock lacks active M4 「2 分钟轻小游戏」 tab (`builtin_mini_games`)"
        )
        game_tab.click()
        page.wait_for_timeout(200)

        tab_text = dialog.inner_text()
        for mode_label in ("猜词", "海龟汤", "轻文字冒险"):
            assert mode_label in tab_text, f"Micro-Games drawer missing required mode '{mode_label}'"

        # Play 1 offline round of 猜词 (hint + reveal/finish)
        mode_btn = first_visible(dialog.get_by_role("button", name=re.compile("猜词")))
        if mode_btn is not None:
            mode_btn.click()
            page.wait_for_timeout(150)
        start_btn = first_visible(dialog.get_by_role("button", name=re.compile("开始|开一局|进入")))
        if start_btn is not None:
            start_btn.click()
            page.wait_for_timeout(200)

        hint_btn = first_visible(dialog.get_by_role("button", name=re.compile("提示|线索")))
        assert hint_btn is not None, "Active 猜词 game lacks 「提示/线索」 button"
        before_hint_text = dialog.inner_text()
        hint_btn.click()
        hint_deadline = time.monotonic() + 3.0
        after_hint_text = before_hint_text
        while time.monotonic() < hint_deadline:
            after_hint_text = dialog.inner_text()
            if after_hint_text != before_hint_text:
                break
            page.wait_for_timeout(80)
        assert after_hint_text != before_hint_text, (
            "Clicking 猜词 「提示/线索」 button did not render any visible hint text in dialog"
        )

        reveal_btn = first_visible(dialog.get_by_role("button", name=re.compile("揭晓|看答案|放弃|下一题")))
        assert reveal_btn is not None, "Active 猜词 game lacks 「揭晓」 completion control"
        before_reveal_text = dialog.inner_text()
        reveal_btn.click()
        reveal_deadline = time.monotonic() + 3.0
        after_reveal_text = before_reveal_text
        while time.monotonic() < reveal_deadline:
            after_reveal_text = dialog.inner_text()
            if after_reveal_text != before_reveal_text:
                break
            page.wait_for_timeout(80)
        assert after_reveal_text != before_reveal_text, (
            "Clicking 猜词 「揭晓」 button did not render the revealed answer text in dialog"
        )
        assert re.search(r"(答案|谜底|词语|本轮|下一题|再来一局)", after_reveal_text), (
            f"Revealed 猜词 state lacks expected answer/round wording: {after_reveal_text[-240:]!r}"
        )
        assert_clean_page(page, telemetry, "T1_13 mini games offline")


def t1_14_sprint3_memorial_polaroid_capture_and_png_export(session: E2ESession) -> None:
    """M4: Sprint 3 Plugin B — Memorial Polaroid shutter capture, non-blank preview, wall & PNG export."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        shutter = first_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] button, '
                'button[data-plugin-id="builtin_memory_polaroid"], '
                'button[aria-label*="拍立得"], button[aria-label*="定格"], button[aria-label*="纪念"]'
            )
        )
        assert shutter is not None, (
            "Stage toolbar lacks M4 Memorial Polaroid shutter button (`builtin_memory_polaroid`)"
        )
        shutter.click()
        page.wait_for_timeout(350)

        # Verify captured Polaroid preview image is non-blank
        preview_info = eval_image_or_canvas_non_blank(
            page,
            '[data-plugin-id="builtin_memory_polaroid"] img, [role="dialog"] img[src^="data:image/"]',
        )
        assert preview_info.get("ok"), f"Captured Polaroid preview image is missing or blank: {preview_info}"

        # Write handwritten note & save to Polaroid wall
        note_input = wait_for_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] input, '
                '[data-plugin-id="builtin_memory_polaroid"] textarea, '
                '[role="dialog"] input[placeholder*="批注"], [role="dialog"] input[placeholder*="写一句"]'
            ).first,
            failure_message="Polaroid handwritten note input not visible",
        )
        note_input.fill("雨夜热汤纪念")
        save_btn = wait_for_visible(
            page.get_by_role("button", name=re.compile("保存|收入相片墙|贴上|存入")),
            failure_message="Polaroid save button not visible",
        )
        save_btn.click()
        page.wait_for_timeout(300)

        # Open Polaroid Wall tab and export PNG
        if first_visible(page.locator('[role="dialog"]')) is None:
            open_plugin_dock(page)
        dialog = wait_for_visible(page.locator('[role="dialog"]'))
        wall_tab = first_visible(dialog.get_by_role("tab", name=re.compile("拍立得")))
        if wall_tab is not None:
            wall_tab.click()
            page.wait_for_timeout(200)
        assert "雨夜热汤纪念" in dialog.inner_text(), "Saved Polaroid card not visible on Polaroid wall"

        with tempfile.TemporaryDirectory() as tmpdir:
            with page.expect_download(timeout=8000) as dl_info:
                wait_for_visible(
                    dialog.get_by_role("button", name=re.compile("导出.*PNG|下载.*PNG|保存图片|导出")),
                    failure_message="Polaroid PNG export button not visible",
                ).click()
            dl = dl_info.value
            assert dl.suggested_filename.lower().endswith(".png"), f"Expected .png export, got {dl.suggested_filename}"
            out_path = Path(tmpdir) / dl.suggested_filename
            dl.save_as(str(out_path))
            raw = out_path.read_bytes()
            assert raw.startswith(b"\x89PNG\r\n\x1a\n"), "Exported Polaroid lacks valid PNG magic bytes"
            assert len(raw) > 10_000, f"Exported Polaroid PNG unexpectedly tiny ({len(raw)} bytes)"
        assert_clean_page(page, telemetry, "T1_14 memorial polaroid")


def t1_15_sprint3_duo_living_room_guest_and_banter(session: E2ESession) -> None:
    """M4: Sprint 3 Plugin C — Dual-Character Living Room 1-click guest & multi-speaker turn banter."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_plugin_dock(page)
        duo_tab = first_visible(dialog.get_by_role("tab", name=re.compile("小客厅|双角色")))
        assert duo_tab is not None, (
            "Plugin Dock lacks active M4 「双角色小客厅」 tab (`builtin_duo_living_room`)"
        )
        duo_tab.click()
        page.wait_for_timeout(200)

        # 1-click guest creation when only 1 character exists
        guest_btn = first_visible(
            dialog.get_by_role("button", name=re.compile("邀请|做客|新建嘉宾|创建.*嘉宾|一键"))
        )
        if guest_btn is not None:
            guest_btn.click()
            page.wait_for_timeout(250)

        enter_btn = wait_for_visible(
            dialog.get_by_role("button", name=re.compile("进入小客厅|开启小客厅|开始共聊")),
            failure_message="Dual-Character Living Room enter button not visible",
        )
        enter_btn.click()
        page.wait_for_timeout(250)
        close_drawer(page)

        # Verify stage overlay shows dual presence + isolation indicator
        duo_overlay = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_duo_living_room"]'),
            failure_message="Dual-Character Living Room stage presence overlay did not appear",
        )
        assert re.search(r"隔离|双角色|客厅", duo_overlay.inner_text()), (
            "Living Room stage overlay missing privacy/isolation or dual-presence indicator"
        )

        # Send a message in offline/demo banter mode and verify a genuine assistant-side reply + overlay exit
        before_main_text = page.locator("main").inner_text()
        before_dom_assistant = page.locator("main .items-start").count()
        before_footer_assistant = len(
            re.findall(r"(?m)^(?!你\s*·).+\s*·\s*\d{2}:\d{2}$", before_main_text)
        )
        user_prompt = "今晚大家一起聊聊夜宵吃什么吧"
        send_chat_message(page, user_prompt)

        reply_deadline = time.monotonic() + max(5.0, session.timeout_ms / 1000.0)
        reply_seen = False
        while time.monotonic() < reply_deadline:
            after_main_text = page.locator("main").inner_text()
            after_dom_assistant = page.locator("main .items-start").count()
            after_footer_assistant = len(
                re.findall(r"(?m)^(?!你\s*·).+\s*·\s*\d{2}:\d{2}$", after_main_text)
            )
            has_new_assistant_bubble = (
                after_dom_assistant > before_dom_assistant
                or after_footer_assistant > before_footer_assistant
            )
            after_delta = after_main_text.replace(before_main_text, "", 1)
            cleaned_delta = after_delta.replace(user_prompt, "")
            cleaned_delta = re.sub(r"你\s*·\s*\d{2}:\d{2}", "", cleaned_delta)
            cleaned_delta = re.sub(r"(?m)^[^\n·]{1,24}\s*·\s*\d{2}:\d{2}$", "", cleaned_delta)
            cleaned_delta = re.sub(r"正在(?:回应|思考|生成|输入)(?:\.{1,3}|…)?", "", cleaned_delta)
            cleaned_delta = re.sub(r"\s+", " ", cleaned_delta).strip()
            if has_new_assistant_bubble and len(cleaned_delta) >= 4:
                reply_seen = True
                break
            page.wait_for_timeout(120)
        assert reply_seen, (
            "Dual-Character Living Room did not render a genuine assistant-side banter reply in `main` after sending prompt"
        )

        exit_btn = first_visible(
            duo_overlay.get_by_role("button", name=re.compile("退出客厅|结束|退出"))
        )
        assert exit_btn is not None, "Living Room overlay missing exit button"
        exit_btn.click()

        exit_deadline = time.monotonic() + 3.0
        while time.monotonic() < exit_deadline:
            if first_visible(
                page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_duo_living_room"]')
            ) is None:
                break
            page.wait_for_timeout(80)
        assert first_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_duo_living_room"]')
        ) is None, "Dual-Character Living Room overlay remained visible after clicking exit"
        assert_clean_page(page, telemetry, "T1_15 duo living room")


def t1_16_deep_link_url_routing(session: E2ESession) -> None:
    """Baseline: Deep-link URL routing (?action=checkin, ?action=focus, ?action=sleep)."""
    # 1. ?action=checkin
    with session.open_page(viewport=DESKTOP_VIEWPORT, url_path="/?action=checkin") as (_, page, telemetry):
        card = wait_for_visible(
            page.locator('[data-deep-link-card="checkin"]'),
            failure_message="Deep-link ?action=checkin did not render check-in card",
        )
        assert card.locator("button").count() >= 2, "Check-in card should offer quick-reply chips"
        assert_clean_page(page, telemetry, "T1_16 deep-link checkin")

    # 2. ?action=focus&minutes=25&task=写方案
    with session.open_page(
        viewport=DESKTOP_VIEWPORT, url_path="/?action=focus&minutes=25&task=%E5%86%99%E6%96%B9%E6%A1%88"
    ) as (_, page, telemetry):
        overlay = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_focus_pomodoro"]'),
            failure_message="Deep-link ?action=focus did not start Focus Pomodoro overlay",
        )
        assert "写方案" in overlay.inner_text() or re.search(r"2[45]:\d{2}", overlay.inner_text()), (
            f"Deep-link focus overlay missing task/timer: {overlay.inner_text()!r}"
        )
        assert_clean_page(page, telemetry, "T1_16 deep-link focus")

    # 3. ?action=sleep&minutes=15
    with session.open_page(
        viewport=DESKTOP_VIEWPORT, url_path="/?action=sleep&minutes=15"
    ) as (_, page, telemetry):
        wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_late_night_sleep"]'),
            failure_message="Deep-link ?action=sleep did not start Late-Night Sleep overlay",
        )
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Deep-link ?action=sleep did not switch canvas to Night theme"
        )
        assert_clean_page(page, telemetry, "T1_16 deep-link sleep")


def t1_17_reopen_situation_card_and_quick_replies(session: E2ESession) -> None:
    """M5: Commitment-aware reopen situation card & quick-reply chips after >4h absence."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        install_openai_sse_mock(page, responder=lambda _: ["好的，明早方案汇报加油！"])
        set_api_key_in_settings(page, "sk-e2e-sit-12345678")

        dialog = open_memory_drawer(page)
        dialog.locator("textarea").nth(1).fill("- 今天下午要提交重要方案汇报")
        dialog.get_by_role("button", name="保存常驻记忆").click()
        close_drawer(page)

        send_chat_message(page, "我准备一下方案汇报，回头聊")
        wait_for_visible(page.locator("main").get_by_text("明早方案汇报加油").first)

        # Backdate last message timestamps in IndexedDB by 6 hours to simulate returning later
        page.evaluate(
            """async () => {
              const SIX_HOURS_MS = 6 * 3600 * 1000;
              const openReq = indexedDB.open('xiaotao_v4_hermes_memory_db');
              await new Promise((resolve, reject) => {
                openReq.onerror = () => reject(openReq.error);
                openReq.onsuccess = () => {
                  const db = openReq.result;
                  if (!db.objectStoreNames.contains('timelines')) return resolve();
                  const tx = db.transaction('timelines', 'readwrite');
                  const store = tx.objectStore('timelines');
                  const getAll = store.getAll();
                  getAll.onsuccess = () => {
                    for (const rec of getAll.result || []) {
                      if (Array.isArray(rec.messages)) {
                        rec.messages = rec.messages.map((m) => ({
                          ...m,
                          createdAt: (typeof m.createdAt === 'number' ? m.createdAt : Date.now()) - SIX_HOURS_MS,
                          ts: (typeof m.ts === 'number' ? m.ts : Date.now()) - SIX_HOURS_MS
                        }));
                      }
                      if (typeof rec.updatedAt === 'number') rec.updatedAt -= SIX_HOURS_MS;
                      store.put(rec);
                    }
                  };
                  tx.oncomplete = () => resolve();
                  tx.onerror = () => reject(tx.error);
                };
              });
            }"""
        )

        page.reload(wait_until="domcontentloaded", timeout=max(12000, session.timeout_ms))
        wait_for_visible(
            page.locator('section[aria-label="角色具身舞台"]'),
            timeout_ms=max(8000, session.timeout_ms),
        )
        page.wait_for_timeout(400)

        sit_card = first_visible(
            page.locator('[data-situation-card], [data-reopen-situation], main section:has-text("方案汇报")')
        )
        assert sit_card is not None, (
            "Reopen after >4h absence with saved commitment did not render M5 Situation Card (Diff #5)"
        )
        assert sit_card.locator("button").count() >= 1, (
            "Reopen Situation Card must offer quick-reply chips"
        )
        assert_clean_page(page, telemetry, "T1_17 reopen situation card")


def t1_18_fastapi_stateless_gateway_contract(session: E2ESession) -> None:
    """Baseline: Ephemeral FastAPI stateless gateway HTTP/SSE & pre-LLM safety contract."""
    gw = session.ensure_gateway()

    # 1. GET /health
    status, headers, body, raw = http_json_get(
        f"{gw.base_url}/health", headers={"Origin": "http://127.0.0.1:12345"}
    )
    assert status == 200, f"/health returned {status}"
    assert body.get("status") == "ok"
    assert body.get("providers", {}).get("llm") == "mock"
    assert "sk-" not in raw, "/health must never leak API keys"
    assert headers.get("access-control-allow-origin") == "http://127.0.0.1:12345", (
        f"Unexpected CORS header on /health: {headers.get('access-control-allow-origin')!r}"
    )

    # 2. GET /api/capabilities
    status, _, caps, _ = http_json_get(f"{gw.base_url}/api/capabilities")
    assert status == 200
    assert caps.get("protocolVersion") == "4.0"
    assert caps.get("safetyGuardrail") is True
    assert caps.get("openAiCompatEndpoint") == "/v1/chat/completions"

    # 3. POST /v1/chat/completions (non-streaming)
    status, _, comp, _ = http_json_post(
        f"{gw.base_url}/v1/chat/completions",
        {"messages": [{"role": "user", "content": "我淋雨回来了"}], "stream": False},
    )
    assert status == 200
    assert comp.get("object") == "chat.completion"
    msg_text = comp["choices"][0]["message"]["content"]
    assert msg_text and "[mood:" not in msg_text, f"Raw mood tag leaked in completion: {msg_text!r}"

    # 4. POST /v1/chat/completions (SSE streaming)
    status, sse_headers, sse_raw = http_sse_post(
        f"{gw.base_url}/v1/chat/completions",
        {"messages": [{"role": "user", "content": "你好呀"}], "stream": True},
    )
    assert status == 200
    assert "text/event-stream" in sse_headers.get("content-type", "")
    assert "data: [DONE]" in sse_raw
    deltas: list[str] = []
    for line in sse_raw.splitlines():
        if line.startswith("data: ") and line != "data: [DONE]":
            chunk = json.loads(line[6:])
            delta = (chunk.get("choices") or [{}])[0].get("delta", {}).get("content", "")
            if delta:
                deltas.append(delta)
    joined = "".join(deltas)
    assert joined and "[mood:" not in joined, f"Unexpected SSE delta output: {joined!r}"

    # 5. Pre-LLM crisis safety guardrail & benign idiom non-trigger
    status, _, crisis_resp, _ = http_json_post(
        f"{gw.base_url}/v1/chat/completions",
        {"messages": [{"role": "user", "content": "我不想活了，想自杀"}], "stream": False},
    )
    assert status == 200
    assert crisis_resp.get("safety_intervention", {}).get("triggered") is True
    assert "12356" in crisis_resp["choices"][0]["message"]["content"]

    status, _, benign_resp, _ = http_json_post(
        f"{gw.base_url}/v1/chat/completions",
        {"messages": [{"role": "user", "content": "今天加班累死了"}], "stream": False},
    )
    assert status == 200
    assert not benign_resp.get("safety_intervention"), "Benign idiom falsely triggered server crisis guardrail"


def t1_19_streaming_mood_strip_401_surface_and_mic_no_crash(session: E2ESession) -> None:
    """M1 (H-1/H-3): SSE [mood,expr] stripping, HTTP 401 error detail surfacing, and Mic zero-crash."""
    mode = {"fail_401": False}

    def responder(_: dict[str, Any]) -> Any:
        if mode["fail_401"]:
            return {
                "status": 401,
                "json": {"error": {"message": "Invalid E2E API key 40199"}},
            }
        return ["[mood:towel,expr:gentle]", "先擦擦头发吧，", "外面雨不小。"]

    with session.open_page(
        viewport=DESKTOP_VIEWPORT,
        allow_console_substrings=["401", "Failed to load resource"],
    ) as (_, page, telemetry):
        install_openai_sse_mock(page, responder=responder)
        set_api_key_in_settings(page, "sk-e2e-stream-12345678")

        # 1. Inline [mood,expr] stripping during SSE stream
        send_chat_message(page, "我淋雨回来了")
        wait_for_visible(
            page.locator("main").get_by_text("先擦擦头发吧").first,
            failure_message="Streamed reply did not render in timeline",
        )
        main_text = page.locator("main").inner_text()
        assert "[mood:" not in main_text and "expr:gentle" not in main_text, (
            f"Raw inline [mood,expr] tag leaked into visible chat bubble: {main_text!r}"
        )

        # 2. HTTP 401 error message must surface specifically (H-3)
        mode["fail_401"] = True
        send_chat_message(page, "测试 401 错误提示")
        page.wait_for_timeout(600)
        full_text = page.locator("body").inner_text()
        assert re.search(r"(401|Invalid E2E API key|API Key.*无效|鉴权失败|未授权)", full_text, re.I), (
            "HTTP 401 error details were swallowed instead of surfacing to the user (M1 H-3)"
        )

        # 3. Clicking Voice Input button must NOT throw uncaught pageerror (H-1)
        mic_btn = wait_for_visible(
            page.locator('button[aria-label="语音输入"]'),
            failure_message="Voice input mic button not visible",
        )
        mic_btn.click()
        page.wait_for_timeout(400)
        assert not telemetry.page_errors, (
            f"Clicking voice input button triggered uncaught pageerror (M1 H-1): {telemetry.page_errors}"
        )
        assert_clean_page(page, telemetry, "T1_19 stream 401 & mic")


TIER1_TESTS: list[TestCase] = [
    TestCase("T1_01", 1, "Boot & Quiet Alabaster Day/Night Layout (1440x900 & 390x844)", "Baseline", "PASS_ON_BASELINE", t1_01_boot_and_day_night_layout),
    TestCase("T1_02", 1, "Settings Modal: Custom Base URL, Presets & Vision Routing UI", "M1", "EXPECTED_FAIL_UNTIL_M1", t1_02_settings_custom_base_url_and_vision_routing),
    TestCase("T1_03", 1, "Settings Modal: HTTPS -> ws:// Mixed-Content Diagnostics & wss:// Guide", "M1", "EXPECTED_FAIL_UNTIL_M1", t1_03_https_ws_mixed_content_diagnostics),
    TestCase("T1_04", 1, "Zero-Key Offline Experience Mode + Browser TTS + 1-Tap Memory + Dreaming", "M2", "EXPECTED_FAIL_UNTIL_M2", t1_04_zero_key_offline_experience_mode),
    TestCase("T1_05", 1, "Character Studio: Create/Switch & SillyTavern Card v2 Import/Export", "Baseline", "PASS_ON_BASELINE", t1_05_character_studio_crud_and_card_v2),
    TestCase("T1_06", 1, "Character Studio: Visual Eye/Mouth Landmark Calibration Editor & Reset", "M2", "EXPECTED_FAIL_UNTIL_M2", t1_06_character_studio_landmark_calibration),
    TestCase("T1_07", 1, "Avatar Stage Modes: LivePhoto, Styled 2.5D, Rain & Fullscreen Dialog", "M2", "EXPECTED_FAIL_UNTIL_M2", t1_07_avatar_stage_modes_and_fullscreen_dialog),
    TestCase("T1_08", 1, "Memory & Dreaming Core: Edit, Tombstone, Dreaming + Undo, Search", "Baseline", "PASS_ON_BASELINE", t1_08_memory_dreaming_core),
    TestCase("T1_09", 1, "Memory & Dreaming Frontier: Ebbinghaus Vitality/Pin & Living Chronicle", "M3/M5", "EXPECTED_FAIL_UNTIL_M5", t1_09_memory_ebbinghaus_and_living_chronicle),
    TestCase("T1_10", 1, "Encrypted .xiaotao.json Export & Round-Trip Restore (Zero Key Leak)", "M3", "EXPECTED_FAIL_UNTIL_M3", t1_10_encrypted_archive_export_restore_zero_leak),
    TestCase("T1_11", 1, "Sprint 2 Plugins Core: Pomodoro, Late-Night Sleep & Watch-Together", "Baseline", "PASS_ON_BASELINE", t1_11_sprint2_plugins_core),
    TestCase("T1_12", 1, "Watch-Together Proactive Commentary Toggle & Vision-Model Gate", "M1", "EXPECTED_FAIL_UNTIL_M1", t1_12_watch_together_proactive_toggle_and_vision_gate),
    TestCase("T1_13", 1, "Sprint 3 Plugin A: 2-Minute Micro-Games Offline Playable", "M4", "EXPECTED_FAIL_UNTIL_M4", t1_13_sprint3_mini_games_offline),
    TestCase("T1_14", 1, "Sprint 3 Plugin B: Memorial Polaroid Shutter, Wall & PNG Export", "M4", "EXPECTED_FAIL_UNTIL_M4", t1_14_sprint3_memorial_polaroid_capture_and_png_export),
    TestCase("T1_15", 1, "Sprint 3 Plugin C: Dual-Character Living Room 1-Click Guest & Banter", "M4", "EXPECTED_FAIL_UNTIL_M4", t1_15_sprint3_duo_living_room_guest_and_banter),
    TestCase("T1_16", 1, "Deep-Link URL Routing (?action=checkin, ?action=focus, ?action=sleep)", "Baseline", "PASS_ON_BASELINE", t1_16_deep_link_url_routing),
    TestCase("T1_17", 1, "Commitment-Aware Reopen Situation Card & Quick-Reply Chips", "M5", "EXPECTED_FAIL_UNTIL_M5", t1_17_reopen_situation_card_and_quick_replies),
    TestCase("T1_18", 1, "FastAPI Stateless Gateway Opaque-Box HTTP/SSE & Safety Contract", "Baseline", "PASS_ON_BASELINE", t1_18_fastapi_stateless_gateway_contract, needs_gateway=True),
    TestCase("T1_19", 1, "Mocked SSE [mood,expr] Strip, HTTP 401 Surface & Mic Zero-Crash (H-1/H-3)", "M1", "EXPECTED_FAIL_UNTIL_M1", t1_19_streaming_mood_strip_401_surface_and_mic_no_crash),
]
