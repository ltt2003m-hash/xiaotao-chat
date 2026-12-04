"""Tier 3 — Cross-feature pairwise combination E2E tests (T3_01 .. T3_06)."""

from __future__ import annotations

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
    attach_vision_photo,
    close_drawer,
    eval_image_or_canvas_non_blank,
    eval_mobile_stage_overlay_collisions,
    eval_wcag_cta_contrast,
    expand_vision_routing_section,
    first_visible,
    install_openai_sse_mock,
    make_synthetic_png,
    open_character_studio,
    open_memory_drawer,
    open_plugin_dock,
    open_settings,
    send_chat_message,
    set_api_key_in_settings,
    wait_for_visible,
)


def _configure_dual_channel_in_settings(
    page: Any,
    text_base_url: str,
    text_model: str,
    text_key: str,
    vision_base_url: str,
    vision_model: str,
    vision_key: str,
) -> None:
    """Configure independent Text and Vision channels via SettingsModal UI (M1 contract)."""
    dialog = open_settings(page)
    base_url_input = first_visible(
        dialog.locator(
            'input[placeholder*="http"], input[placeholder*="v1"], input[placeholder*="Base URL"], '
            'input[aria-label*="Base URL"], input[aria-label*="接口地址"]'
        )
    )
    assert base_url_input is not None, (
        "SettingsModal lacks Custom OpenAI-Compatible Text Base URL input (M1 P0 #1)"
    )
    base_url_input.fill(text_base_url)

    # Text API Key
    key_inputs = dialog.locator('input[placeholder*="sk-"]')
    assert key_inputs.count() >= 1, "SettingsModal lacks API key input"
    key_inputs.nth(0).fill(text_key)

    # Text model (input or select — exclude URL inputs with placeholder containing "http")
    text_model_input = first_visible(
        dialog.locator(
            'input[placeholder*="deepseek-" i]:not([placeholder*="http"]), '
            'input[aria-label*="对话模型"], input[aria-label*="文本模型"]'
        )
    )
    if text_model_input is not None:
        text_model_input.fill(text_model)
    else:
        sel = first_visible(dialog.locator("select"))
        if sel is not None:
            try:
                sel.select_option(text_model)
            except Exception:
                pass

    # Expand collapsible Vision model routing section if collapsed
    expand_vision_routing_section(dialog)

    # Vision channel inputs
    vision_model_input = first_visible(
        dialog.locator(
            'input[placeholder*="vision" i], input[placeholder*="vl" i], input[placeholder*="视觉模型"], '
            'input[placeholder*="gemini" i], input[aria-label*="视觉模型"], input[aria-label*="Vision" i]'
        )
    )
    assert vision_model_input is not None, (
        "SettingsModal lacks dedicated Vision model input (M1 P0 #1)"
    )
    vision_model_input.fill(vision_model)

    vision_url_input = first_visible(
        dialog.locator(
            'input[placeholder*="主接口地址"], input[placeholder*="视觉"][placeholder*="Base"], '
            'input[aria-label*="视觉"][aria-label*="地址"], input[aria-label*="Vision" i][aria-label*="URL" i]'
        )
    )
    if vision_url_input is not None:
        vision_url_input.fill(vision_base_url)
    else:
        url_inputs = dialog.locator('input[placeholder*="http"], input[placeholder*="v1"]')
        if url_inputs.count() >= 2:
            url_inputs.nth(1).fill(vision_base_url)

    vision_key_input = first_visible(
        dialog.locator(
            'input[placeholder*="主 API Key"], input[aria-label*="视觉"][aria-label*="Key" i]'
        )
    )
    if vision_key_input is not None:
        vision_key_input.fill(vision_key)
    else:
        pw_inputs = dialog.locator('input[type="password"]')
        if pw_inputs.count() >= 2:
            pw_inputs.nth(1).fill(vision_key)

    dialog.get_by_role("button", name=re.compile("^保存")).first.click()
    page.wait_for_timeout(250)
    close_drawer(page)


def t3_01_offline_demo_1tap_dreaming_atomic_undo(session: E2ESession) -> None:
    """M2: Offline Demo + 1-Tap Memory Confirm + Dreaming Consolidation + Atomic Undo."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        demo_btn = first_visible(page.get_by_role("button", name=re.compile("离线体验|启动离线体验")))
        assert demo_btn is not None, "Zero-key Offline Experience button missing (M2 P0 #3)"
        demo_btn.click()
        page.wait_for_timeout(350)

        # Trigger deterministic 1-Tap memory candidate & confirm it
        send_chat_message(page, "我不吃香菜，最近每天都在喝乌龙茶")
        remember_btn = wait_for_visible(
            page.get_by_role("button", name=re.compile("^记住$")),
            failure_message="1-Tap memory candidate card did not appear in Offline Demo",
        )
        remember_btn.click()
        page.wait_for_timeout(250)

        # Verify persisted in MemoryDreamDrawer before Dreaming
        dialog = open_memory_drawer(page)
        pre_user = dialog.locator("textarea").nth(0).input_value()
        pre_mem = dialog.locator("textarea").nth(1).input_value()
        assert "香菜" in pre_user or "香菜" in pre_mem or "乌龙茶" in pre_user or "乌龙茶" in pre_mem, (
            f"Confirmed 1-Tap memory not saved to Hermes docs: USER={pre_user!r}, MEMORY={pre_mem!r}"
        )

        # Run Dreaming consolidation and then atomic Undo
        dialog.get_by_role("button", name="睡眠梦境").click()
        wait_for_visible(dialog.get_by_role("button", name=re.compile("睡一觉并整理记忆"))).click()
        undo_btn = wait_for_visible(
            dialog.get_by_role("button", name="一键撤销"),
            timeout_ms=max(6000, session.timeout_ms),
            failure_message="Dreaming did not create undoable dream log in Offline Demo",
        )
        undo_btn.click()
        wait_for_visible(
            dialog.get_by_text("已撤销回滚"),
            failure_message="Atomic undo did not confirm rollback",
        )

        # Verify pre-dream docs preserved after atomic rollback
        dialog.get_by_role("button", name="常驻记忆").click()
        assert dialog.locator("textarea").nth(0).input_value() == pre_user
        assert dialog.locator("textarea").nth(1).input_value() == pre_mem
        assert_clean_page(page, telemetry, "T3_01 offline + 1-tap + dreaming + undo")


def t3_02_watch_together_mobile_night_pomodoro_layout(session: E2ESession) -> None:
    """M2: Watch-Together active + Mobile 390x844 + Night theme + Pomodoro active (0 collisions & AA contrast)."""
    mock_display_media_js = """
    (() => {
      const makeStream = () => {
        const c = document.createElement('canvas');
        c.width = 160; c.height = 90;
        const ctx = c.getContext('2d');
        ctx.fillStyle = '#335544';
        ctx.fillRect(0, 0, 160, 90);
        return c.captureStream(5);
      };
      if (!navigator.mediaDevices) {
        Object.defineProperty(navigator, 'mediaDevices', { value: {}, configurable: true });
      }
      navigator.mediaDevices.getDisplayMedia = async () => makeStream();
    })();
    """
    with session.open_page(
        viewport=MOBILE_VIEWPORT,
        url_path="/?action=focus&minutes=25&task=%E5%A4%9C%E9%97%B4%E9%99%AA%E7%9C%8B",
        before_goto=lambda p: p.add_init_script(mock_display_media_js),
    ) as (_, page, telemetry):
        # Enable Night theme
        page.locator('button[aria-label="切换日夜画布"]').click()
        page.wait_for_timeout(200)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"

        # Verify Pomodoro overlay is active from deep-link
        wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_focus_pomodoro"]'),
            failure_message="Pomodoro overlay did not activate on mobile deep-link",
        )

        # Activate Watch-Together (never silently skip: use stage toolbar or Plugin Dock fallback)
        wt_btn = first_visible(page.locator('button[aria-label="开启陪我看屏幕共感"]'))
        if wt_btn is not None:
            wt_btn.click()
        else:
            dock = open_plugin_dock(page)
            dock.get_by_role("tab", name="陪我看").click()
            start_wt = wait_for_visible(
                dock.get_by_role("button", name=re.compile("开启陪我看|开始屏幕共感|开启屏幕共感|开启共享")),
                failure_message="Watch-Together start CTA missing in Plugin Dock on mobile 390x844",
            )
            start_wt.click()
            close_drawer(page)

        # Verify Watch-Together is genuinely active alongside Pomodoro (strictly active overlay or stop button)
        wait_for_visible(
            page.locator(
                '[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_watch_together"], '
                'button[aria-label*="停止陪我看"], button[aria-label*="关闭陪我看"], '
                'button[aria-label*="结束陪我看"]'
            ),
            failure_message="Watch-Together did not activate alongside Pomodoro on mobile 390x844",
        )
        page.wait_for_timeout(250)

        # Verify zero overlap between stage controls and active plugin overlays (and overlay-vs-overlay)
        audit = eval_mobile_stage_overlay_collisions(page)
        assert "error" not in audit
        wt_overlay_visible = first_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_watch_together"]')
        ) is not None
        min_overlays = 2 if wt_overlay_visible else 1
        assert audit["overlayCount"] >= min_overlays, (
            f"Expected >= {min_overlays} active stage overlays (Pomodoro + Watch-Together), got {audit['overlayCount']}"
        )
        assert audit["horizontalOverflowPx"] == 0, (
            f"Horizontal overflow on mobile Night+Pomodoro+WatchTogether: {audit['horizontalOverflowPx']}px"
        )
        assert not audit["collisions"], (
            f"Mobile 390x844 overlay collision with Night+Pomodoro+WatchTogether: {audit['collisions'][:4]}"
        )

        # Open Memory & Dreaming drawer (contains solid --accent-main CTA `保存常驻记忆`) so Night WCAG AA check is non-vacuous
        open_memory_drawer(page)
        contrast = eval_wcag_cta_contrast(page)
        assert contrast["checkedCount"] >= 1, (
            f"Night mode WCAG AA audit was vacuous (checkedCount={contrast['checkedCount']})"
        )
        assert not contrast["violations"], (
            f"Night mode WCAG AA (<4.5:1) contrast violations on mobile: {contrast['violations']}"
        )
        close_drawer(page)
        assert_clean_page(page, telemetry, "T3_02 mobile night pomodoro watch-together")


def t3_03_custom_photo_calibration_polaroid_export(session: E2ESession) -> None:
    """M4: Character Studio custom photo + FaceRig calibration save + Memorial Polaroid shutter + PNG export."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_character_studio(page)
        dialog.get_by_role("button", name=re.compile("编辑")).first.click()
        page.wait_for_timeout(200)

        dialog.locator('input[type="file"][accept*="image"]').first.set_input_files(
            {"name": "custom-avatar.png", "mimeType": "image/png", "buffer": make_synthetic_png(220, 220)}
        )
        page.wait_for_timeout(300)

        calib_toggle = first_visible(dialog.get_by_role("button", name=re.compile("校准|五官|锚点")))
        if calib_toggle is not None:
            calib_toggle.click()
            page.wait_for_timeout(150)

        mouth = first_visible(
            dialog.locator('[aria-label*="嘴部"], [aria-label*="嘴巴"], [data-landmark="mouth"], button:has-text("嘴")')
        )
        assert mouth is not None, "FaceRig landmark calibration handles missing (M2 P2 #7)"
        mouth.focus()
        page.keyboard.press("ArrowRight")
        dialog.get_by_role("button", name="保存并启用").click()
        page.wait_for_timeout(350)
        close_drawer(page)

        # Snap Memorial Polaroid from stage toolbar
        shutter = first_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] button, '
                'button[data-plugin-id="builtin_memory_polaroid"], '
                'button[aria-label*="拍立得"], button[aria-label*="定格"]'
            )
        )
        assert shutter is not None, "Memorial Polaroid shutter button missing on stage toolbar (M4 P1 #6b)"
        shutter.click()
        page.wait_for_timeout(400)

        snap_check = eval_image_or_canvas_non_blank(
            page,
            '[data-plugin-id="builtin_memory_polaroid"] img, [role="dialog"] img[src^="data:image/"]',
        )
        assert snap_check.get("ok"), (
            f"Polaroid snapshot after LivePhoto calibration is blank/missing: {snap_check}"
        )

        note_input = wait_for_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] input, '
                '[role="dialog"] input[placeholder*="批注"], [role="dialog"] input[placeholder*="写一句"]'
            ).first
        )
        note_input.fill("校准后第一张拍立得")
        wait_for_visible(page.get_by_role("button", name=re.compile("保存|收入相片墙|存入"))).click()
        page.wait_for_timeout(300)

        if first_visible(page.locator('[role="dialog"]')) is None:
            open_plugin_dock(page)
        dock = wait_for_visible(page.locator('[role="dialog"]'))
        pol_tab = first_visible(dock.get_by_role("tab", name=re.compile("拍立得")))
        if pol_tab is not None:
            pol_tab.click()
            page.wait_for_timeout(200)

        with tempfile.TemporaryDirectory() as tmpdir:
            with page.expect_download(timeout=8000) as dl_info:
                wait_for_visible(
                    dock.get_by_role("button", name=re.compile("导出.*PNG|下载.*PNG|保存图片|导出"))
                ).click()
            out_path = Path(tmpdir) / dl_info.value.suggested_filename
            dl_info.value.save_as(str(out_path))
            raw = out_path.read_bytes()
            assert raw.startswith(b"\x89PNG\r\n\x1a\n") and len(raw) > 10_000
        assert_clean_page(page, telemetry, "T3_03 photo calibration + polaroid export")


def t3_04_duo_living_room_strict_memory_isolation(session: E2ESession) -> None:
    """M4: Secret in Char A's MEMORY.md -> page.route proves 0% leakage in Char B's API request."""
    secret_canary = "SECRET_ALPHA_9941_BLUE_KEY"

    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        def duo_responder(rec: dict[str, Any]) -> list[str]:
            msgs = (rec.get("body") or {}).get("messages") or []
            sys_text = "\n".join(
                m.get("content", "") for m in msgs if m.get("role") == "system" and isinstance(m.get("content"), str)
            )
            if "林晚" in sys_text[:200] or ("林晚" in sys_text and "你是林晚" in sys_text):
                return ["[mood:idle,expr:gentle]林晚这边觉得热汤面不错。"]
            return ["[mood:towel,expr:proud]小涛先举手赞成吃热汤面。"]

        captured = install_openai_sse_mock(page, responder=duo_responder)
        set_api_key_in_settings(page, "sk-duo-iso-12345678")

        # Seed canary secret in Character A (小涛)'s MEMORY.md
        mem = open_memory_drawer(page)
        mem.locator("textarea").nth(1).fill(f"- 绝密暗号：{secret_canary}")
        mem.get_by_role("button", name="保存常驻记忆").click()
        close_drawer(page)

        # Create clean Character B (林晚)
        studio = open_character_studio(page)
        studio.get_by_role("button", name="新建角色").click()
        studio.locator('input[placeholder*="阿野"]').fill("林晚")
        studio.get_by_role("button", name="保存并启用").click()
        page.wait_for_timeout(250)
        close_drawer(page)

        # Open Dual-Character Living Room and enter with 小涛 + 林晚
        dock = open_plugin_dock(page)
        duo_tab = first_visible(dock.get_by_role("tab", name=re.compile("小客厅|双角色")))
        assert duo_tab is not None, "Plugin Dock missing M4 「双角色小客厅」 tab (`builtin_duo_living_room`)"
        duo_tab.click()
        page.wait_for_timeout(200)

        enter_btn = wait_for_visible(
            dock.get_by_role("button", name=re.compile("进入小客厅|开启小客厅|开始共聊")),
            failure_message="Living Room enter CTA not visible",
        )
        enter_btn.click()
        page.wait_for_timeout(250)
        close_drawer(page)

        send_chat_message(page, "今晚我们聊聊晚饭吃什么吧")
        # Deterministically poll until both characters' API requests are captured
        poll_deadline = time.monotonic() + max(5.0, session.timeout_ms / 1000.0)
        while time.monotonic() < poll_deadline and len(captured) < 2:
            page.wait_for_timeout(100)
        assert len(captured) >= 2, (
            f"Expected >= 2 LLM requests (Character A + Character B turns), captured {len(captured)}"
        )

        char_a_reqs: list[dict[str, Any]] = []
        char_b_reqs: list[dict[str, Any]] = []
        for req in captured:
            body_str = json.dumps(req.get("body") or {}, ensure_ascii=False)
            msgs = (req.get("body") or {}).get("messages") or []
            sys_text = "\n".join(
                m.get("content", "") for m in msgs if m.get("role") == "system" and isinstance(m.get("content"), str)
            )
            if "林晚" in sys_text[:220] or "你是林晚" in sys_text:
                char_b_reqs.append({"raw": body_str, "sys": sys_text})
            else:
                char_a_reqs.append({"raw": body_str, "sys": sys_text})

        assert char_a_reqs and char_b_reqs, (
            f"Could not observe distinct A & B speaker calls (A={len(char_a_reqs)}, B={len(char_b_reqs)})"
        )
        assert any(secret_canary in r["raw"] for r in char_a_reqs), (
            "Canary secret was not loaded into Character A's context (isolation check would be vacuous)"
        )
        for req_b in char_b_reqs:
            assert secret_canary not in req_b["raw"], (
                f"MEMORY ISOLATION BREACH: Character A's secret '{secret_canary}' leaked into Character B's API request!"
            )
        assert_clean_page(page, telemetry, "T3_04 duo living room isolation")


def t3_05_minigame_dreaming_living_chronicle(session: E2ESession) -> None:
    """M5: Micro-Game completion + Dreaming consolidation + Living Chronicle entry visibility."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dock = open_plugin_dock(page)
        game_tab = first_visible(dock.get_by_role("tab", name=re.compile("小游戏|轻小游戏|游戏")))
        assert game_tab is not None, "M4 Micro-Games tab missing"
        game_tab.click()
        page.wait_for_timeout(150)

        mode_btn = first_visible(dock.get_by_role("button", name=re.compile("猜词")))
        if mode_btn is not None:
            mode_btn.click()
        start_btn = first_visible(dock.get_by_role("button", name=re.compile("开始|开一局|进入")))
        if start_btn is not None:
            start_btn.click()
            page.wait_for_timeout(150)
        reveal_btn = wait_for_visible(
            dock.get_by_role("button", name=re.compile("揭晓|看答案|结束")),
            failure_message="Micro-Game reveal/finish button not visible",
        )
        reveal_btn.click()
        page.wait_for_timeout(250)
        close_drawer(page)

        # Trigger Dreaming
        page.locator('button[aria-label="睡眠记忆巩固"]').click()
        wait_for_visible(
            page.get_by_text(re.compile("睡醒短笺|记忆已巩固")),
            timeout_ms=max(6000, session.timeout_ms),
            failure_message="Dreaming did not complete after Micro-Game",
        )

        # Open Memory Drawer -> Living Chronicle tab
        mem = open_memory_drawer(page)
        chronicle_tab = first_visible(
            mem.get_by_role("button", name=re.compile("生活手账|共同生活手账|手账"))
        )
        if chronicle_tab is None:
            chronicle_tab = first_visible(
                mem.get_by_role("tab", name=re.compile("生活手账|共同生活手账|手账"))
            )
        assert chronicle_tab is not None, "Living Chronicle tab (「共同生活手账」) missing in MemoryDreamDrawer (M5)"
        chronicle_tab.click()
        page.wait_for_timeout(250)
        chron_text = mem.inner_text()
        assert not re.search(r"(暂无.*手账|暂无.*记录|还没有.*手账|还没有.*记录|尚无.*记录)", chron_text), (
            f"Living Chronicle showed empty-state copy instead of real entries: {chron_text[:300]!r}"
        )
        entry_loc = mem.locator(
            '[data-chronicle-entry], [data-chronicle-item], [role="listitem"], article, ul > li, ol > li'
        )
        visible_entry_texts: list[str] = []
        for idx in range(min(entry_loc.count(), 30)):
            item = entry_loc.nth(idx)
            if item.is_visible():
                txt = item.inner_text().strip()
                if txt:
                    visible_entry_texts.append(txt)
        assert visible_entry_texts, (
            f"Living Chronicle rendered zero visible entry items/cards: {chron_text[:300]!r}"
        )
        combined_entries = "\n".join(visible_entry_texts)
        assert re.search(r"(猜词|小游戏|睡醒短笺|梦境整理|梦境巩固|梦境)", combined_entries), (
            f"Living Chronicle entries did not contain Micro-Game / Dreaming record: {combined_entries[:300]!r}"
        )
        assert_clean_page(page, telemetry, "T3_05 minigame + dreaming + chronicle")


def t3_06_dual_channel_text_vs_vision_routing_proof(session: E2ESession) -> None:
    """M1: Custom Text Base URL + independent Vision Base URL/Model -> page.route verifies split routing."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        text_hits = install_openai_sse_mock(
            page,
            url_pattern="https://text-mock.e2e.local/**",
            responder=lambda _: ["收到纯文本消息啦。"],
        )
        vision_hits = install_openai_sse_mock(
            page,
            url_pattern="https://vision-mock.e2e.local/**",
            responder=lambda _: ["看到你发来的画面啦。"],
        )

        _configure_dual_channel_in_settings(
            page,
            text_base_url="https://text-mock.e2e.local/v1",
            text_model="custom-text-v1",
            text_key="sk-text-11111111",
            vision_base_url="https://vision-mock.e2e.local/v1",
            vision_model="custom-vision-vl",
            vision_key="sk-vision-22222222",
        )

        # Turn 1: Text-only -> hits Text endpoint only
        send_chat_message(page, "今天天气真不错")
        wait_for_visible(
            page.locator("main").get_by_text("收到纯文本消息啦").first,
            failure_message="Text turn did not render mocked response from custom Text Base URL",
        )
        assert len(text_hits) == 1 and len(vision_hits) == 0, (
            f"Expected 1 text hit & 0 vision hits on text turn; got text={len(text_hits)}, vision={len(vision_hits)}"
        )
        assert "sk-text-11111111" in text_hits[0]["headers"].get("authorization", "")

        # Turn 2: Image attached -> hits Vision endpoint with image_url content
        attach_vision_photo(page, make_synthetic_png(96, 96))
        send_chat_message(page, "帮我看看这张图")
        wait_for_visible(
            page.locator("main").get_by_text("看到你发来的画面啦").first,
            failure_message="Vision turn did not render mocked response from Vision Base URL",
        )
        assert len(vision_hits) == 1 and len(text_hits) == 1, (
            f"Expected vision turn to route exclusively to Vision endpoint; text={len(text_hits)}, vision={len(vision_hits)}"
        )
        vis_body = vision_hits[0]["body"] or {}
        assert vis_body.get("model") == "custom-vision-vl", (
            f"Expected Vision model 'custom-vision-vl', got {vis_body.get('model')!r}"
        )
        assert "sk-vision-22222222" in vision_hits[0]["headers"].get("authorization", "")
        user_msgs = [m for m in vis_body.get("messages", []) if m.get("role") == "user"]
        assert user_msgs and isinstance(user_msgs[-1].get("content"), list), (
            "Vision request last user message must be a multimodal content array"
        )
        assert any(
            isinstance(part, dict)
            and part.get("type") == "image_url"
            and str((part.get("image_url") or {}).get("url", "")).startswith("data:image/")
            for part in user_msgs[-1]["content"]
        ), "Vision request missing data:image/* image_url content part"
        assert_clean_page(page, telemetry, "T3_06 dual-channel text vs vision split")


TIER3_TESTS: list[TestCase] = [
    TestCase("T3_01", 3, "Offline Demo + 1-Tap Memory Confirm + Dreaming + Atomic Undo", "M2", "EXPECTED_FAIL_UNTIL_M2", t3_01_offline_demo_1tap_dreaming_atomic_undo),
    TestCase("T3_02", 3, "Watch-Together + Mobile 390x844 + Night Theme + Pomodoro Layout", "M2", "EXPECTED_FAIL_UNTIL_M2", t3_02_watch_together_mobile_night_pomodoro_layout),
    TestCase("T3_03", 3, "Custom Photo + FaceRig Calibration + Polaroid Shutter + PNG Export", "M4", "EXPECTED_FAIL_UNTIL_M4", t3_03_custom_photo_calibration_polaroid_export),
    TestCase("T3_04", 3, "Dual Living Room + Char A Secret -> 0% Leakage in Char B API Request", "M4", "EXPECTED_FAIL_UNTIL_M4", t3_04_duo_living_room_strict_memory_isolation),
    TestCase("T3_05", 3, "Micro-Game Completion + Dreaming + Living Chronicle Visibility", "M5", "EXPECTED_FAIL_UNTIL_M5", t3_05_minigame_dreaming_living_chronicle),
    TestCase("T3_06", 3, "Custom Text Base URL + Vision Endpoint -> Dual-Channel Split Proof", "M1", "EXPECTED_FAIL_UNTIL_M1", t3_06_dual_channel_text_vs_vision_routing_proof),
]
