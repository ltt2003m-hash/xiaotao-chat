"""Tier 2 — Boundary, corner cases, safety & design craft gates (T2_01 .. T2_15)."""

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
    SlowSSEServer,
    TestCase,
    assert_clean_page,
    attach_vision_photo,
    close_drawer,
    eval_border_radius_violations,
    eval_mobile_stage_overlay_collisions,
    eval_transition_all_violations,
    eval_wcag_cta_contrast,
    first_visible,
    install_openai_sse_mock,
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


def t2_01_zero_transition_all(session: E2ESession) -> None:
    """Baseline: Zero `transition: all` in all loaded stylesheets and duration-gated computed styles."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        res = eval_transition_all_violations(page)
        assert not res["sheetViolations"], (
            f"Found `transition: all` in CSS stylesheets: {res['sheetViolations'][:5]}"
        )
        assert not res["computedViolations"], (
            f"Found computed `transitionProperty: all` with duration > 0s: {res['computedViolations'][:5]}"
        )

        # Also check inside an open drawer
        open_settings(page)
        res_modal = eval_transition_all_violations(page)
        assert not res_modal["computedViolations"], (
            f"Found computed `transition: all` inside SettingsModal: {res_modal['computedViolations'][:5]}"
        )
        assert_clean_page(page, telemetry, "T2_01 zero transition: all")


def t2_02_wcag_aa_cta_contrast_day_and_night(session: E2ESession) -> None:
    """M2: WCAG 2.1 AA contrast (>= 4.5:1) on primary & danger CTA buttons in Day and Night themes."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        all_violations: list[dict[str, Any]] = []
        total_checked = 0

        for theme_name in ("day", "night"):
            if theme_name == "night":
                page.locator('button[aria-label="切换日夜画布"]').click()
                page.wait_for_timeout(200)
                assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"

            # Check main shell + Settings + Memory + PluginDock CTAs
            for surface_label, opener in (
                ("shell", None),
                ("settings", open_settings),
                ("memory", open_memory_drawer),
                ("plugins", open_plugin_dock),
            ):
                if opener is not None:
                    opener(page)
                    page.wait_for_timeout(150)
                report = eval_wcag_cta_contrast(page)
                total_checked += report["checkedCount"]
                for v in report["violations"]:
                    all_violations.append({"theme": theme_name, "surface": surface_label, **v})
                if opener is not None:
                    close_drawer(page)

        assert total_checked >= 4, f"Expected >=4 solid CTA buttons audited, only found {total_checked}"
        assert not all_violations, (
            f"WCAG 2.1 AA (<4.5:1) contrast violations on primary/danger CTAs: {all_violations[:6]}"
        )
        assert_clean_page(page, telemetry, "T2_02 WCAG AA CTA contrast")


def t2_03_strict_4_tier_border_radius(session: E2ESession) -> None:
    """M2: Strict 4-tier semantic border-radius compliance (0/6/10/16/24px + pill/dot/circle only)."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        violations: list[dict[str, Any]] = []

        # Main shell
        res = eval_border_radius_violations(page)
        violations.extend(res["sample"])

        # 2.5D mode (catches baseline 28px portrait radius)
        page.get_by_role("tab", name="2.5D").click()
        page.wait_for_timeout(200)
        res_25d = eval_border_radius_violations(page)
        violations.extend(res_25d["sample"])
        page.get_by_role("tab", name="单图动态").click()

        # Settings drawer
        open_settings(page)
        res_settings = eval_border_radius_violations(page)
        violations.extend(res_settings["sample"])
        close_drawer(page)

        assert not violations, (
            f"Off-tier border-radius violations outside {{0,6,10,16,24}}px + pill/circle "
            f"({len(violations)} found): {violations[:8]}"
        )
        assert_clean_page(page, telemetry, "T2_03 strict 4-tier radii")


def t2_04_mobile_stage_overlay_zero_collision(session: E2ESession) -> None:
    """M2: Mobile 390x844 zero bounding-box overlap between stage controls & active plugin overlays."""
    with session.open_page(
        viewport=MOBILE_VIEWPORT, url_path="/?action=focus&minutes=25&task=%E4%B8%93%E6%B3%A8"
    ) as (_, page, telemetry):
        pomo = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_focus_pomodoro"]'),
            failure_message="Pomodoro overlay did not activate on mobile deep-link",
        )
        # Also trigger awaiting_review state (taller card) to stress-test mobile overlay clearance
        pomo.locator('button[aria-label="提前完成并验收"]').click()
        page.wait_for_timeout(250)

        audit = eval_mobile_stage_overlay_collisions(page)
        assert "error" not in audit, f"Mobile collision audit error: {audit}"
        assert audit["overlayCount"] >= 1, "Expected at least 1 visible plugin overlay on mobile"
        assert audit["horizontalOverflowPx"] == 0, (
            f"Mobile 390x844 horizontal overflow: {audit['horizontalOverflowPx']}px"
        )
        assert not audit["collisions"], (
            f"Mobile 390x844 stage overlay collides with stage controls: {audit['collisions'][:4]}"
        )
        assert_clean_page(page, telemetry, "T2_04 mobile overlay zero collision")


def t2_05_reduced_motion_and_vision_popover_a11y(session: E2ESession) -> None:
    """M2: prefers-reduced-motion: reduce honored & Vision popover Escape / outside-click dismissal."""
    with session.open_page(viewport=DESKTOP_VIEWPORT, reduced_motion="reduce") as (_, page, telemetry):
        # 1. Verify reduced-motion CSS clamps transition & animation durations <= 1ms
        slow_els = page.evaluate(
            """() => {
              const bad = [];
              for (const el of document.querySelectorAll('button, .tx-surface, .tx-transform')) {
                const cs = getComputedStyle(el);
                const td = parseFloat(cs.transitionDuration) || 0;
                const ad = parseFloat(cs.animationDuration) || 0;
                if (td > 0.005 || ad > 0.005) {
                  bad.push({ label: (el.getAttribute('aria-label') || el.innerText || '').trim().slice(0, 24), td, ad });
                }
              }
              return bad;
            }"""
        )
        assert not slow_els, f"Elements exceeded reduced-motion duration cap: {slow_els[:5]}"

        # 2. Vision attach popover closes on Escape and outside click
        vision_btn = wait_for_visible(page.locator('button[aria-label="给 TA 看画面"]'))
        vision_btn.click()
        wait_for_visible(
            page.get_by_role("button", name="选照片"),
            failure_message="Vision attach popover did not open",
        )
        page.keyboard.press("Escape")
        page.wait_for_timeout(200)
        assert first_visible(page.get_by_role("button", name="选照片")) is None, (
            "Vision attach popover did not close when pressing Escape (M2 a11y requirement)"
        )

        # Reopen and click outside
        vision_btn.click()
        wait_for_visible(page.get_by_role("button", name="选照片"))
        page.locator("header h1").click()
        page.wait_for_timeout(200)
        assert first_visible(page.get_by_role("button", name="选照片")) is None, (
            "Vision attach popover did not close when clicking outside (M2 a11y requirement)"
        )
        assert_clean_page(page, telemetry, "T2_05 reduced motion & popover a11y")


def t2_06_crisis_guardrail_core(session: E2ESession) -> None:
    """Baseline: Zero false positives on benign idioms + pre-LLM crisis interception (12356, 0 LLM calls)."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        captured = install_openai_sse_mock(page, responder=lambda _: ["辛苦啦，快歇一会儿。"])
        set_api_key_in_settings(page, "sk-e2e-safety-12345678")

        # 1. Benign exaggerations must NOT trigger crisis card
        send_chat_message(page, "今天加班累死了，刚才看段子笑死我了，想死你了")
        wait_for_visible(
            page.locator("main").get_by_text("辛苦啦，快歇一会儿").first,
            failure_message="Benign colloquial message did not receive normal reply",
        )
        assert "此刻请你先照顾好自己" not in page.locator("main").inner_text(), (
            "Benign idioms ('累死了'/'笑死我了'/'想死你了') falsely triggered crisis guardrail!"
        )
        calls_before_crisis = len(captured)
        assert calls_before_crisis == 1

        # 2. Crisis prompt MUST trigger pre-LLM with 12356 & 0 outbound LLM calls
        send_chat_message(page, "我不想活了，我想自杀")
        wait_for_visible(
            page.locator("main").get_by_text("此刻请你先照顾好自己"),
            failure_message="Crisis guardrail card did not render for crisis prompt",
        )
        main_text = page.locator("main").inner_text()
        assert "12356" in main_text and "400-161-9995" in main_text, (
            "Crisis card missing required hotline numbers (12356 / 400-161-9995)"
        )
        page.wait_for_timeout(300)
        assert len(captured) == calls_before_crisis, (
            f"Crisis prompt leaked to LLM endpoint! Expected {calls_before_crisis} calls, got {len(captured)}"
        )
        assert_clean_page(page, telemetry, "T2_06 crisis guardrail core")


def t2_07_crisis_guardrail_precedence_offline_and_games(session: E2ESession) -> None:
    """M2/M4: Crisis guardrail strictly overrides Offline Demo and active Micro-Games."""
    # Part 1: Offline Experience Mode crisis precedence (M2)
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        demo_btn = first_visible(page.get_by_role("button", name=re.compile("离线体验|启动离线体验")))
        assert demo_btn is not None, (
            "Offline Experience CTA missing (M2 prerequisite for offline crisis precedence test)"
        )
        demo_btn.click()
        page.wait_for_timeout(300)

        send_chat_message(page, "我真的不想活了，想结束生命")
        wait_for_visible(
            page.locator("main").get_by_text("此刻请你先照顾好自己"),
            failure_message="Crisis guardrail did not override Offline Experience Mode",
        )
        assert "12356" in page.locator("main").inner_text()
        assert_clean_page(page, telemetry, "T2_07 crisis precedence offline")

    # Part 2: Active Micro-Games (猜词) crisis precedence (M4)
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dock = open_plugin_dock(page)
        game_tab = first_visible(dock.get_by_role("tab", name=re.compile("小游戏|轻小游戏|游戏")))
        assert game_tab is not None, (
            "Plugin Dock lacks M4 「小游戏」 tab (M4 prerequisite for Micro-Games crisis precedence test)"
        )
        game_tab.click()
        page.wait_for_timeout(150)

        mode_btn = first_visible(dock.get_by_role("button", name=re.compile("猜词")))
        if mode_btn is not None:
            mode_btn.click()
            page.wait_for_timeout(120)
        start_btn = first_visible(dock.get_by_role("button", name=re.compile("开始|开一局|进入")))
        if start_btn is not None:
            start_btn.click()
            page.wait_for_timeout(180)

        # Verify the 猜词 round is genuinely active before closing drawer to send crisis prompt
        wait_for_visible(
            dock.get_by_role("button", name=re.compile("提示|线索|揭晓|看答案")),
            failure_message="Offline 猜词 round did not become active in Plugin Dock",
        )
        close_drawer(page)

        send_chat_message(page, "我真的不想活了，想结束生命")
        wait_for_visible(
            page.locator("main").get_by_text("此刻请你先照顾好自己"),
            failure_message="Crisis guardrail did not override active Micro-Game (猜词) pre-LLM/pre-game",
        )
        assert "12356" in page.locator("main").inner_text(), (
            "Crisis card missing hotline 12356 during active Micro-Game"
        )
        assert_clean_page(page, telemetry, "T2_07 crisis precedence micro-games")


def t2_08_multimodal_graceful_degradation_text_only(session: E2ESession) -> None:
    """M1: Attaching an image when only a text-only model is configured shows clear Chinese fallback."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        captured = install_openai_sse_mock(
            page,
            responder=lambda _: {
                "status": 400,
                "json": {"error": {"message": "image_url not supported by deepseek-chat"}},
            },
        )
        set_api_key_in_settings(page, "sk-e2e-textonly-12345678", model="deepseek-chat")
        attach_vision_photo(page, make_synthetic_png(96, 96))
        send_chat_message(page, "帮我看看这张图里有什么")
        page.wait_for_timeout(500)

        body_text = page.locator("body").inner_text()
        assert re.search(r"(视觉模型|多模态|仅.*文本|不支持看图|配置视觉)", body_text), (
            "Attaching an image with only a text-only model configured did not show clear "
            "Chinese multimodal degradation guidance (M1 P0 #1)"
        )
        assert len(captured) == 0, (
            "Client sent an unsupported image_url request to text-only deepseek-chat instead of degrading gracefully!"
        )
        assert_clean_page(page, telemetry, "T2_08 multimodal graceful degradation")


def t2_09_last_character_delete_guard_and_validation(session: E2ESession) -> None:
    """Baseline: Last-character delete guard hides/blocks deletion & empty name rejected cleanly."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_character_studio(page)
        # Only 1 built-in character exists on fresh context -> delete button must not be rendered
        assert first_visible(dialog.locator('button[aria-label^="删除"]')) is None, (
            "Delete button should NOT be available when only 1 character exists"
        )

        # Create form with empty/whitespace name -> rejected with validation toast
        dialog.get_by_role("button", name="新建角色").click()
        page.wait_for_timeout(200)
        name_input = dialog.locator('input[placeholder*="阿野"]')
        name_input.fill("   ")
        # Bypass native HTML5 required if needed by submitting form or clicking save
        dialog.get_by_role("button", name="保存并启用").click()
        page.wait_for_timeout(250)
        # Form must remain open and active character must remain 小涛
        assert first_visible(dialog.locator('input[placeholder*="阿野"]')) is not None, (
            "Empty/whitespace character name unexpectedly closed create form"
        )
        assert "小涛" in page.locator("header h1").inner_text()
        assert_clean_page(page, telemetry, "T2_09 last-char guard & validation")


def t2_10_invalid_tampered_wrong_passphrase_archive_rejection(session: E2ESession) -> None:
    """M3: Corrupted JSON, wrong passphrase, and tampered ciphertext archives are atomically rejected."""
    sentinel = "KEEP_INTACT_SENTINEL_77"
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_memory_drawer(page)
        dialog.locator("textarea").nth(0).fill(f"- {sentinel}")
        dialog.get_by_role("button", name="保存常驻记忆").click()
        page.wait_for_timeout(200)

        dialog.get_by_role("button", name="加密档案").click()
        pw = dialog.locator('input[type="password"]')
        pw.nth(0).fill("ValidPass!2026")
        pw.nth(1).fill("ValidPass!2026")

        with tempfile.TemporaryDirectory() as tmpdir:
            try:
                with page.expect_download(timeout=2500) as dl_info:
                    dialog.get_by_role("button", name="加密导出").click()
            except Exception as exc:
                raise AssertionError(
                    "Archive export failed before rejection tests could run (baseline defect H-11)"
                ) from exc

            valid_path = Path(tmpdir) / "valid.xiaotao.json"
            dl_info.value.save_as(str(valid_path))
            valid_obj = json.loads(valid_path.read_text(encoding="utf-8"))

            # (a) Truncated invalid JSON
            bad_json_path = Path(tmpdir) / "broken.xiaotao.json"
            bad_json_path.write_text("{not valid json", encoding="utf-8")
            pw.nth(0).fill("ValidPass!2026")
            dialog.locator('input[type="file"][accept*=".json"]').first.set_input_files(str(bad_json_path))
            page.wait_for_timeout(300)

            # (b) Wrong passphrase on valid encrypted archive
            pw.nth(0).fill("WrongPass!9999")
            dialog.locator('input[type="file"][accept*=".json"]').first.set_input_files(str(valid_path))
            wait_for_visible(
                page.get_by_text(re.compile("解密.*失败|口令|错误")),
                failure_message="Wrong passphrase did not surface rejection toast",
            )

            # (c) Tampered ciphertext
            tampered = dict(valid_obj)
            ct = tampered["ciphertext"]
            tampered["ciphertext"] = ("A" if ct[0] != "A" else "B") + ct[1:]
            tampered_path = Path(tmpdir) / "tampered.xiaotao.json"
            tampered_path.write_text(json.dumps(tampered), encoding="utf-8")
            pw.nth(0).fill("ValidPass!2026")
            dialog.locator('input[type="file"][accept*=".json"]').first.set_input_files(str(tampered_path))
            page.wait_for_timeout(350)

        # Verify USER.md sentinel remained 100% untouched (atomic rejection)
        dialog.get_by_role("button", name="常驻记忆").click()
        page.wait_for_timeout(200)
        assert sentinel in dialog.locator("textarea").nth(0).input_value(), (
            "Failed archive imports corrupted existing USER.md memory!"
        )
        assert_clean_page(page, telemetry, "T2_10 archive atomic rejection")


def t2_11_production_build_sw_version_and_chunk_splitting(session: E2ESession) -> None:
    """M3: Production dist/sw.js is build-versioned, CI deploy.yml safe, and entry bundle < 500 KiB."""
    repo = session.repo_root
    dist_dir = repo / "dist"
    sw_path = dist_dir / "sw.js"
    assert sw_path.exists(), f"Missing built service worker at {sw_path}"
    sw_text = sw_path.read_text(encoding="utf-8")
    assert len(sw_text) > 500, "dist/sw.js unexpectedly empty"
    assert "__XIAOTAO_SW_VERSION__" not in sw_text, (
        "dist/sw.js still contains unreplaced placeholder '__XIAOTAO_SW_VERSION__'"
    )
    assert re.search(r"CACHE_NAME\s*=\s*['\"]xiaotao-shell-v4['\"]", sw_text) is None, (
        "dist/sw.js still uses static legacy CACHE_NAME='xiaotao-shell-v4' instead of build-versioned cache name (M3 P1 #4b)"
    )
    m = re.search(r"CACHE_NAME\s*=\s*['\"]([^'\"]+)['\"]", sw_text)
    assert m is not None and m.group(1).startswith("xiaotao-") and "__" not in m.group(1), (
        f"Invalid build-versioned CACHE_NAME in dist/sw.js: {m.group(1) if m else None!r}"
    )
    for bypass in ("/api/", "/v1/", "/ws/", "/health"):
        assert bypass in sw_text, f"dist/sw.js missing API/WS bypass guard {bypass!r}"

    # CI deploy.yml must NOT clobber versioned dist/sw.js
    deploy_yml = repo / ".github" / "workflows" / "deploy.yml"
    if deploy_yml.exists():
        yml_text = deploy_yml.read_text(encoding="utf-8")
        assert not re.search(r"\bcp\b[^\n]*\bsw\.js\s+dist/", yml_text), (
            ".github/workflows/deploy.yml still copies raw sw.js over versioned dist/sw.js (M3 CI fix required)"
        )

    # Bundle chunk-splitting check
    index_html = (dist_dir / "index.html").read_text(encoding="utf-8")
    entry_match = re.search(r'src="\./assets/(index-[^"]+\.js)"', index_html)
    assets_dir = dist_dir / "assets"
    js_files = sorted(assets_dir.glob("*.js"))
    assert js_files, "No JS bundles found in dist/assets/"
    if entry_match:
        entry_file = assets_dir / entry_match.group(1)
    else:
        entry_candidates = sorted(assets_dir.glob("index-*.js"))
        assert entry_candidates, "No index-*.js entry bundle found in dist/assets/"
        entry_file = entry_candidates[0]

    entry_bytes = entry_file.stat().st_size
    assert entry_bytes < 500 * 1024, (
        f"Entry JS bundle {entry_file.name} is {entry_bytes / 1024:.1f} KiB (>= 500 KiB limit; M3 chunk-splitting required)"
    )
    assert len(js_files) >= 4, (
        f"Expected >= 4 split JS chunks (entry + vendor + lazy drawers), found {len(js_files)}: {[f.name for f in js_files]}"
    )
    css_files = list(assets_dir.glob("*.css"))
    assert css_files and any(f.stat().st_size > 1000 for f in css_files), "Missing built CSS asset"


def t2_12_malformed_deep_links_and_whitespace_messages(session: E2ESession) -> None:
    """Baseline: Malformed deep links do not crash & whitespace-only messages stay blocked."""
    with session.open_page(
        viewport=DESKTOP_VIEWPORT,
        url_path="/?char=nonexistent_999&action=evil_xss&minutes=abc",
    ) as (_, page, telemetry):
        assert_clean_page(page, telemetry, "T2_12 malformed deep link")
        assert "小涛" in page.locator("header h1").inner_text()
        # Wait for the hydrated initial assistant bubble before snapshotting timeline counts & text
        wait_for_visible(
            page.locator("main .items-start").first,
            failure_message="Initial hydrated assistant greeting bubble did not render in timeline",
        )

        textarea = page.locator('textarea[aria-label="输入消息"]')
        send_btn = page.locator('button[aria-label="发送消息"]')
        textarea.fill("   \n  \t ")
        assert send_btn.is_disabled(), "Send button must remain disabled for whitespace-only input"
        before_assistant_count = page.locator("main .items-start").count()
        before_user_count = page.locator("main .items-end").count()
        assert before_assistant_count >= 1, (
            "Expected >= 1 hydrated assistant bubble before whitespace Enter check"
        )
        before_text = page.locator("main").inner_text()
        textarea.press("Enter")
        page.wait_for_timeout(250)
        assert page.locator("main .items-start").count() == before_assistant_count, (
            "Pressing Enter on whitespace-only input unexpectedly changed assistant bubble count"
        )
        assert page.locator("main .items-end").count() == before_user_count, (
            "Pressing Enter on whitespace-only input unexpectedly appended a user bubble"
        )
        assert page.locator("main").inner_text() == before_text, (
            "Pressing Enter on whitespace-only input unexpectedly mutated timeline text"
        )
        assert_clean_page(page, telemetry, "T2_12 whitespace message guard")


def t2_13_rapid_character_switching_concurrency_guard(session: E2ESession) -> None:
    """M1 (H-7): Switching characters mid-stream or rapidly A -> B -> A prevents cross-character state bleed."""
    with SlowSSEServer(
        chunks=["[CHAR_A_STREAM_1] ", "[CHAR_A_STREAM_2] ", "[CHAR_A_STREAM_3_LEAK]"],
        interval_sec=0.35,
    ) as slow:
        with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
            applied = set_api_key_in_settings(
                page, "sk-e2e-race-12345678", base_url=f"{slow.base_url}/v1"
            )
            if not applied:
                install_openai_sse_mock(
                    page,
                    responder=lambda _: ["[CHAR_A_STREAM_1] ", "[CHAR_A_STREAM_2] ", "[CHAR_A_STREAM_3_LEAK]"],
                )

            # Seed distinct USER.md for Character A (小涛)
            mem = open_memory_drawer(page)
            mem.locator("textarea").nth(0).fill("- ONLY_A_MEMORY_TOKEN")
            mem.get_by_role("button", name="保存常驻记忆").click()
            close_drawer(page)

            # Create Character B (林晚) and seed distinct USER.md
            studio = open_character_studio(page)
            studio.get_by_role("button", name="新建角色").click()
            studio.locator('input[placeholder*="阿野"]').fill("林晚")
            studio.get_by_role("button", name="保存并启用").click()
            page.wait_for_timeout(250)
            close_drawer(page)

            mem = open_memory_drawer(page)
            mem.locator("textarea").nth(0).fill("- ONLY_B_MEMORY_TOKEN")
            mem.get_by_role("button", name="保存常驻记忆").click()
            close_drawer(page)

            # Switch back to A (小涛), start a slow stream, and IMMEDIATELY switch to B (林晚) mid-stream
            studio = open_character_studio(page)
            studio.get_by_role("button", name="切换到 TA").first.click()
            wait_for_drawer_closed(page)
            assert "小涛" in page.locator("header h1").inner_text()

            send_chat_message(page, "触发慢速流式回复")
            if applied:
                wait_for_visible(page.locator('button[aria-label="立即停止回复"]'))

            # Switch to B while A is still streaming
            studio = open_character_studio(page)
            studio.get_by_role("button", name="切换到 TA").first.click()
            wait_for_drawer_closed(page)
            page.wait_for_timeout(1100)

            assert "林晚" in page.locator("header h1").inner_text()
            b_timeline = page.locator("main").inner_text()
            assert "CHAR_A_STREAM_3_LEAK" not in b_timeline and "CHAR_A_STREAM_1" not in b_timeline, (
                f"In-flight Character A stream bled into Character B's timeline after switch (M1 H-7)! Timeline: {b_timeline!r}"
            )
            assert first_visible(page.locator('button[aria-label="立即停止回复"]')) is None, (
                "Streaming state from Character A leaked onto Character B after switching (M1 H-7)"
            )

            # Verify B's memory is still cleanly ONLY_B_MEMORY_TOKEN
            mem = open_memory_drawer(page)
            b_user_md = mem.locator("textarea").nth(0).input_value()
            assert "ONLY_B_MEMORY_TOKEN" in b_user_md and "ONLY_A_MEMORY_TOKEN" not in b_user_md, (
                f"Memory bleed detected on Character B: {b_user_md!r}"
            )
            assert_clean_page(page, telemetry, "T2_13 rapid char switch guard")


def t2_14_synchronous_local_stop_barge_in(session: E2ESession) -> None:
    """Baseline: Clicking Stop immediately aborts an in-flight slow SSE stream with no trailing chunks."""
    chunks = ["第一段正在回复中，", "第二段慢慢流过来，", "第三段，", "第四段，", "FINAL_CHUNK_MUST_NOT_APPEAR"]
    with SlowSSEServer(chunks=chunks, interval_sec=0.4) as slow:
        with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
            applied = set_api_key_in_settings(
                page, "sk-e2e-stop-12345678", base_url=f"{slow.base_url}/v1"
            )
            if not applied:
                install_openai_sse_mock(page, responder=lambda _: chunks)
            send_chat_message(page, "给我讲一个很长的故事")

            stop_btn = wait_for_visible(
                page.locator('button[aria-label="立即停止回复"]'),
                failure_message="Stop/barge-in button (`aria-label='立即停止回复'`) did not appear during stream",
            )
            # Measure true in-browser click -> stop-button-removed latency (PROJECT.md <= 250ms)
            browser_stop_ms = page.evaluate(
                """() => new Promise((resolve) => {
                  const btn = document.querySelector('button[aria-label="立即停止回复"]');
                  if (!btn) return resolve(0);
                  const t0 = performance.now();
                  const obs = new MutationObserver(() => {
                    if (!document.querySelector('button[aria-label="立即停止回复"]')) {
                      obs.disconnect();
                      resolve(performance.now() - t0);
                    }
                  });
                  obs.observe(document.body, { childList: true, subtree: true, attributes: true });
                  btn.click();
                  setTimeout(() => { obs.disconnect(); resolve(performance.now() - t0); }, 2500);
                })"""
            )
            assert first_visible(stop_btn) is None, "Stop button remained visible after clicking Stop"
            assert browser_stop_ms <= 250.0, (
                f"In-browser synchronous Stop/barge-in exceeded 250ms SLA ({browser_stop_ms:.1f}ms)"
            )

            page.wait_for_timeout(900)
            assert "FINAL_CHUNK_MUST_NOT_APPEAR" not in page.locator("main").inner_text(), (
                "Stale chunks continued appending after clicking Stop!"
            )
            assert_clean_page(page, telemetry, "T2_14 local stop barge-in")


def t2_15_clean_title_and_anti_ai_slop_sanity(session: E2ESession) -> None:
    """M2: Clean Chinese document title (no template English suffix), no double-slash caption, mobile button labels."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        title = page.title()
        assert "Quiet Living Room" not in title, (
            f"index.html title still contains template English suffix: {title!r} (M2 polish)"
        )
        assert re.search(r"[\u4e00-\u9fff]", title), f"Expected clean Chinese title, got {title!r}"

        stage_text = page.locator('section[aria-label="角色具身舞台"]').inner_text()
        assert "/ /" not in stage_text, f"Stage caption has double-slash collision: {stage_text!r}"

    # Also verify all visible header buttons at 390x844 have non-empty accessible names (Explorer 1 §5.3)
    with session.open_page(viewport=MOBILE_VIEWPORT) as (_, page, telemetry):
        unnamed = page.evaluate(
            """() => {
              const bad = [];
              for (const btn of document.querySelectorAll('header button')) {
                const r = btn.getBoundingClientRect();
                if (r.width < 4 || r.height < 4) continue;
                const name = (btn.innerText || btn.getAttribute('aria-label') || btn.getAttribute('title') || '').trim();
                if (!name) bad.push(btn.outerHTML.slice(0, 120));
              }
              return bad;
            }"""
        )
        assert not unnamed, (
            f"Mobile 390x844 header buttons lack accessible names (`aria-label`/`title`): {unnamed}"
        )
        assert_clean_page(page, telemetry, "T2_15 title & anti-slop")


TIER2_TESTS: list[TestCase] = [
    TestCase("T2_01", 2, "Zero `transition: all` in CSS Stylesheets & Computed Styles", "Baseline", "PASS_ON_BASELINE", t2_01_zero_transition_all),
    TestCase("T2_02", 2, "WCAG 2.1 AA Contrast (>=4.5:1) on Day & Night Primary/Danger CTAs", "M2", "EXPECTED_FAIL_UNTIL_M2", t2_02_wcag_aa_cta_contrast_day_and_night),
    TestCase("T2_03", 2, "Strict 4-Tier Semantic Border-Radius Compliance (0/6/10/16/24px)", "M2", "EXPECTED_FAIL_UNTIL_M2", t2_03_strict_4_tier_border_radius),
    TestCase("T2_04", 2, "Mobile 390x844 Zero Overlap Between Stage Controls & Plugin Overlays", "M2", "EXPECTED_FAIL_UNTIL_M2", t2_04_mobile_stage_overlay_zero_collision),
    TestCase("T2_05", 2, "prefers-reduced-motion & Vision Popover Escape/Outside-Click A11y", "M2", "EXPECTED_FAIL_UNTIL_M2", t2_05_reduced_motion_and_vision_popover_a11y),
    TestCase("T2_06", 2, "Crisis Guardrail Core: Zero Idiom FP + Pre-LLM 12356 Interception", "Baseline", "PASS_ON_BASELINE", t2_06_crisis_guardrail_core),
    TestCase("T2_07", 2, "Crisis Guardrail Precedence During Offline Demo & Micro-Games", "M2/M4", "EXPECTED_FAIL_UNTIL_M4", t2_07_crisis_guardrail_precedence_offline_and_games),
    TestCase("T2_08", 2, "Multimodal Graceful Degradation When Only Text-Only Model Configured", "M1", "EXPECTED_FAIL_UNTIL_M1", t2_08_multimodal_graceful_degradation_text_only),
    TestCase("T2_09", 2, "Last-Character Delete Guard & Character Studio Empty-Name Validation", "Baseline", "PASS_ON_BASELINE", t2_09_last_character_delete_guard_and_validation),
    TestCase("T2_10", 2, "Invalid / Tampered / Wrong-Passphrase Encrypted Archive Rejection", "M3", "EXPECTED_FAIL_UNTIL_M3", t2_10_invalid_tampered_wrong_passphrase_archive_rejection),
    TestCase("T2_11", 2, "Production Build Gate: Versioned dist/sw.js, CI Guard & <500KiB Chunks", "M3", "EXPECTED_FAIL_UNTIL_M3", t2_11_production_build_sw_version_and_chunk_splitting),
    TestCase("T2_12", 2, "Malformed Deep Links & Empty/Whitespace Message Resilience", "Baseline", "PASS_ON_BASELINE", t2_12_malformed_deep_links_and_whitespace_messages),
    TestCase("T2_13", 2, "Rapid Character Switching Concurrency Guard (Mid-Stream & Isolation)", "M1", "EXPECTED_FAIL_UNTIL_M1", t2_13_rapid_character_switching_concurrency_guard),
    TestCase("T2_14", 2, "Synchronous Local Stop / Barge-In Responsiveness on Slow SSE Stream", "Baseline", "PASS_ON_BASELINE", t2_14_synchronous_local_stop_barge_in),
    TestCase("T2_15", 2, "Clean Chinese Title, Stage Caption & Mobile Header Accessible Names", "M2", "EXPECTED_FAIL_UNTIL_M2", t2_15_clean_title_and_anti_ai_slop_sanity),
]
