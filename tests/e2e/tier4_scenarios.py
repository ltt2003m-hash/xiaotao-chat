"""Tier 4 — Real-world end-to-end application scenarios A-E (T4_01 .. T4_05)."""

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
    first_visible,
    http_json_get,
    http_json_post,
    install_openai_sse_mock,
    make_sillytavern_card_v2,
    make_synthetic_png,
    open_character_studio,
    open_memory_drawer,
    open_plugin_dock,
    open_settings,
    send_chat_message,
    set_api_key_in_settings,
    wait_for_visible,
)
from tests.e2e.tier3_combinations import _configure_dual_channel_in_settings


def t4_01_scenario_a_first_time_desktop_zero_key_loop(session: E2ESession) -> None:
    """Scenario A: Desktop 1440x900 zero-key visitor -> Offline -> Memory -> 猜词 -> Polaroid -> Night -> Dreaming -> Chronicle."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        assert_clean_page(page, telemetry, "T4_01 boot")

        # 1. Start Offline Experience
        demo_btn = first_visible(page.get_by_role("button", name=re.compile("离线体验|启动离线体验")))
        assert demo_btn is not None, "Scenario A blocked: first-run Offline Experience CTA missing (M2)"
        demo_btn.click()
        page.wait_for_timeout(350)

        # 2. Confirm 1-Tap memory
        send_chat_message(page, "我不吃香菜，喜欢喝热桂花茶")
        wait_for_visible(
            page.get_by_role("button", name=re.compile("^记住$")),
            failure_message="Scenario A: 1-Tap memory confirmation button did not appear",
        ).click()
        page.wait_for_timeout(200)

        # 3. Play 1 offline 猜词 round
        dock = open_plugin_dock(page)
        game_tab = first_visible(dock.get_by_role("tab", name=re.compile("小游戏|轻小游戏|游戏")))
        assert game_tab is not None, "Scenario A: Micro-Games tab missing (M4)"
        game_tab.click()
        mode_btn = first_visible(dock.get_by_role("button", name=re.compile("猜词")))
        if mode_btn is not None:
            mode_btn.click()
        start_btn = first_visible(dock.get_by_role("button", name=re.compile("开始|开一局|进入")))
        if start_btn is not None:
            start_btn.click()
            page.wait_for_timeout(150)
        wait_for_visible(
            dock.get_by_role("button", name=re.compile("揭晓|看答案|结束"))
        ).click()
        close_drawer(page)

        # 4. Snap & export Memorial Polaroid
        shutter = first_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] button, '
                'button[data-plugin-id="builtin_memory_polaroid"], '
                'button[aria-label*="拍立得"], button[aria-label*="定格"]'
            )
        )
        assert shutter is not None, "Scenario A: Memorial Polaroid shutter button missing (M4)"
        shutter.click()
        page.wait_for_timeout(350)
        assert eval_image_or_canvas_non_blank(
            page, '[data-plugin-id="builtin_memory_polaroid"] img, [role="dialog"] img[src^="data:image/"]'
        ).get("ok"), "Scenario A: Polaroid snapshot was blank"
        wait_for_visible(
            page.locator(
                '[data-plugin-id="builtin_memory_polaroid"] input, '
                '[role="dialog"] input[placeholder*="批注"], [role="dialog"] input[placeholder*="写一句"]'
            ).first
        ).fill("初遇纪念拍立得")
        wait_for_visible(page.get_by_role("button", name=re.compile("保存|收入相片墙|存入"))).click()
        page.wait_for_timeout(250)

        if first_visible(page.locator('[role="dialog"]')) is None:
            open_plugin_dock(page)
        dock = wait_for_visible(page.locator('[role="dialog"]'))
        pol_tab = first_visible(dock.get_by_role("tab", name=re.compile("拍立得")))
        if pol_tab is not None:
            pol_tab.click()
        with tempfile.TemporaryDirectory() as tmpdir:
            with page.expect_download(timeout=8000) as dl_info:
                wait_for_visible(
                    dock.get_by_role("button", name=re.compile("导出.*PNG|下载.*PNG|保存图片|导出"))
                ).click()
            out = Path(tmpdir) / dl_info.value.suggested_filename
            dl_info.value.save_as(str(out))
            assert out.read_bytes().startswith(b"\x89PNG\r\n\x1a\n")
        close_drawer(page)

        # 5. Toggle Warm-Lamp Night mode & verify non-vacuous WCAG AA contrast
        page.locator('button[aria-label="切换日夜画布"]').click()
        page.wait_for_timeout(200)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"
        open_memory_drawer(page)
        contrast = eval_wcag_cta_contrast(page)
        assert contrast["checkedCount"] >= 1, (
            f"Scenario A Night WCAG audit was vacuous (checkedCount={contrast['checkedCount']})"
        )
        assert not contrast["violations"], f"Scenario A Night contrast fail: {contrast['violations']}"
        close_drawer(page)

        # 6. Trigger Dreaming & inspect Living Chronicle
        page.locator('button[aria-label="睡眠记忆巩固"]').click()
        wait_for_visible(
            page.get_by_text(re.compile("睡醒短笺|记忆已巩固")),
            timeout_ms=max(6000, session.timeout_ms),
        )

        mem = open_memory_drawer(page)
        chron_tab = first_visible(mem.get_by_role("button", name=re.compile("生活手账|共同生活手账|手账")))
        if chron_tab is None:
            chron_tab = first_visible(mem.get_by_role("tab", name=re.compile("生活手账|共同生活手账|手账")))
        assert chron_tab is not None, "Scenario A: Living Chronicle tab missing (M5)"
        chron_tab.click()
        page.wait_for_timeout(250)
        chron_text = mem.inner_text()
        assert not re.search(r"(暂无.*手账|暂无.*记录|还没有.*手账|还没有.*记录|尚无.*记录)", chron_text), (
            f"Scenario A: Living Chronicle displayed empty-state copy instead of real entries: {chron_text[:300]!r}"
        )
        assert "初遇纪念拍立得" in chron_text, (
            f"Scenario A: Living Chronicle missing saved Polaroid note '初遇纪念拍立得': {chron_text[:300]!r}"
        )
        assert_clean_page(page, telemetry, "T4_01 scenario A")


def t4_02_scenario_b_mobile_commuter_evening_flow(session: E2ESession) -> None:
    """Scenario B: Mobile 390x844 deep-link focus -> finish Pomodoro -> Late-Night Sleep -> Night contrast & 0 overlap."""
    with session.open_page(
        viewport=MOBILE_VIEWPORT,
        url_path="/?action=focus&minutes=25&task=%E9%80%9A%E5%8B%A4%E5%A4%8D%E7%9B%98",
    ) as (_, page, telemetry):
        pomo = wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_focus_pomodoro"]'),
            failure_message="Scenario B: Mobile deep-link ?action=focus did not activate Pomodoro",
        )
        # Verify zero overlap while active
        audit1 = eval_mobile_stage_overlay_collisions(page)
        assert audit1["horizontalOverflowPx"] == 0
        assert not audit1["collisions"], f"Scenario B mobile Pomodoro collision: {audit1['collisions']}"

        # Finish Pomodoro review
        pomo.locator('button[aria-label="提前完成并验收"]').click()
        page.wait_for_timeout(200)
        audit2 = eval_mobile_stage_overlay_collisions(page)
        assert not audit2["collisions"], f"Scenario B mobile review card collision: {audit2['collisions']}"
        wait_for_visible(pomo.get_by_role("button", name="顺利完成")).click()
        pomo.locator('input[placeholder*="小收获"]').fill("复盘完成")
        pomo.get_by_role("button", name="验收", exact=True).click()
        page.wait_for_timeout(250)

        # Switch to Late-Night Sleep
        dock = open_plugin_dock(page)
        dock.get_by_role("tab", name="深夜伴眠").click()
        dock.get_by_role("button", name="15 分钟").click()
        dock.get_by_role("button", name="开启深夜伴眠").click()
        close_drawer(page)

        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night", (
            "Scenario B: Late-Night Sleep did not activate Night theme"
        )
        wait_for_visible(
            page.locator('[data-plugin-slot="stage_overlay"][data-plugin-id="builtin_late_night_sleep"]')
        )
        audit3 = eval_mobile_stage_overlay_collisions(page)
        assert audit3["horizontalOverflowPx"] == 0
        assert not audit3["collisions"], f"Scenario B mobile Sleep overlay collision: {audit3['collisions']}"

        # Check Night WCAG AA contrast on visible solid --accent-main CTAs in Memory & Dreaming drawer
        open_memory_drawer(page)
        contrast = eval_wcag_cta_contrast(page)
        assert contrast["checkedCount"] >= 1, (
            f"Scenario B Night WCAG audit was vacuous (checkedCount={contrast['checkedCount']})"
        )
        assert not contrast["violations"], (
            f"Scenario B Night WCAG AA (<4.5:1) contrast violations: {contrast['violations']}"
        )
        close_drawer(page)
        assert_clean_page(page, telemetry, "T4_02 scenario B")


def t4_03_scenario_c_studio_calibration_duo_isolation_encrypted_archive(session: E2ESession) -> None:
    """Scenario C: Import Card v2 -> calibrate anchors -> Duo Living Room isolation -> encrypted archive zero-leak."""
    secret_fact = "STUDIO_SECRET_8821"
    secret_api_key = "sk-scenario-c-99998888"

    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        def duo_responder(rec: dict[str, Any]) -> list[str]:
            msgs = (rec.get("body") or {}).get("messages") or []
            sys_text = "\n".join(
                m.get("content", "") for m in msgs if m.get("role") == "system" and isinstance(m.get("content"), str)
            )
            if "苏晚" in sys_text[:220] or "你是苏晚" in sys_text:
                return ["[mood:idle,expr:gentle]苏晚觉得夜晚听雨很治愈。"]
            return ["[mood:soft,expr:gentle]小涛给你倒了杯温水。"]

        captured = install_openai_sse_mock(page, responder=duo_responder)
        set_api_key_in_settings(page, secret_api_key, remember=True)

        # Seed secret in 小涛's MEMORY.md
        mem = open_memory_drawer(page)
        mem.locator("textarea").nth(1).fill(f"- 私有秘密：{secret_fact}")
        mem.get_by_role("button", name="保存常驻记忆").click()
        close_drawer(page)

        # 1. Import SillyTavern Card v2 (苏晚)
        studio = open_character_studio(page)
        with tempfile.TemporaryDirectory() as tmpdir:
            card_path = Path(tmpdir) / "suwan-v2.json"
            card_path.write_text(
                json.dumps(make_sillytavern_card_v2(name="苏晚"), ensure_ascii=False), encoding="utf-8"
            )
            studio.locator('input[type="file"][accept*=".json"]').first.set_input_files(str(card_path))
            page.wait_for_timeout(350)

            # 2. Edit & calibrate facial anchors
            studio.get_by_role("button", name=re.compile("编辑")).first.click()
            page.wait_for_timeout(200)
            calib_toggle = first_visible(studio.get_by_role("button", name=re.compile("校准|五官|锚点")))
            if calib_toggle is not None:
                calib_toggle.click()
            mouth = first_visible(
                studio.locator('[aria-label*="嘴部"], [aria-label*="嘴巴"], [data-landmark="mouth"], button:has-text("嘴")')
            )
            assert mouth is not None, "Scenario C: Landmark calibration editor missing (M2 P2 #7)"
            mouth.focus()
            page.keyboard.press("ArrowRight")
            studio.get_by_role("button", name="保存并启用").click()
            page.wait_for_timeout(300)
            close_drawer(page)

            # 3. Enter Dual-Character Living Room & verify strict memory isolation
            dock = open_plugin_dock(page)
            duo_tab = first_visible(dock.get_by_role("tab", name=re.compile("小客厅|双角色")))
            assert duo_tab is not None, "Scenario C: Dual-Character Living Room tab missing (M4)"
            duo_tab.click()
            wait_for_visible(dock.get_by_role("button", name=re.compile("进入小客厅|开启小客厅|开始共聊"))).click()
            close_drawer(page)

            send_chat_message(page, "两位觉得今晚适合听雨还是看书？")
            poll_deadline = time.monotonic() + max(5.0, session.timeout_ms / 1000.0)
            while time.monotonic() < poll_deadline and len(captured) < 2:
                page.wait_for_timeout(100)
            assert len(captured) >= 2, f"Scenario C: expected >=2 speaker turns, got {len(captured)}"

            xiaotao_reqs: list[str] = []
            suwan_reqs: list[str] = []
            for req in captured:
                body_str = json.dumps(req.get("body") or {}, ensure_ascii=False)
                msgs = (req.get("body") or {}).get("messages") or []
                sys_text = "\n".join(
                    m.get("content", "") for m in msgs if m.get("role") == "system" and isinstance(m.get("content"), str)
                )
                if "苏晚" in sys_text[:220] or "你是苏晚" in sys_text:
                    suwan_reqs.append(body_str)
                else:
                    xiaotao_reqs.append(body_str)

            assert xiaotao_reqs and suwan_reqs, (
                f"Scenario C: expected distinct 小涛 & 苏晚 speaker requests "
                f"(xiaotao={len(xiaotao_reqs)}, suwan={len(suwan_reqs)})"
            )
            assert any(secret_fact in r for r in xiaotao_reqs), (
                "Scenario C: secret fact was not loaded into 小涛's context (isolation check would be vacuous)"
            )
            for req_sw in suwan_reqs:
                assert secret_fact not in req_sw, (
                    f"Scenario C: MEMORY ISOLATION BREACH — Character A secret '{secret_fact}' leaked into 苏晚's prompt!"
                )

            # 4. Export encrypted .xiaotao.json & verify zero apiKey/visionApiKey leakage
            mem = open_memory_drawer(page)
            mem.get_by_role("button", name="加密档案").click()
            pw = mem.locator('input[type="password"]')
            pw.nth(0).fill("ScenarioC!2026")
            pw.nth(1).fill("ScenarioC!2026")
            with page.expect_download(timeout=6000) as dl_info:
                mem.get_by_role("button", name="加密导出").click()
            arch_path = Path(tmpdir) / dl_info.value.suggested_filename
            dl_info.value.save_as(str(arch_path))
            raw = arch_path.read_text(encoding="utf-8")
            obj = json.loads(raw)
            assert obj.get("magic") == "XIAOTAO_ENCRYPTED_ARCHIVE"
            assert secret_api_key not in raw
            assert '"apiKey"' not in raw and '"visionApiKey"' not in raw
            assert secret_fact not in raw
        assert_clean_page(page, telemetry, "T4_03 scenario C")


def t4_04_scenario_d_multimodal_long_chat_compression_and_provenance(session: E2ESession) -> None:
    """Scenario D: Dual routing -> text + image -> >8 turn incremental episodic compression -> Recall Provenance Pill."""
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        turn_counter = {"n": 0}
        compression_calls: list[dict[str, Any]] = []

        def text_responder(rec: dict[str, Any]) -> list[str]:
            turn_counter["n"] += 1
            body = rec.get("body") or {}
            raw = json.dumps(body, ensure_ascii=False)
            if "压缩" in raw or "摘要" in raw or "情景" in raw:
                compression_calls.append(rec)
                return ["用户早些时候提到了早期约定_桂花拿铁，之后聊了日常进展。"]
            return [f"第 {turn_counter['n']} 轮收到啦，我们继续聊。"]

        text_hits = install_openai_sse_mock(
            page, url_pattern="https://text-d.e2e.local/**", responder=text_responder
        )
        vision_hits = install_openai_sse_mock(
            page,
            url_pattern="https://vision-d.e2e.local/**",
            responder=lambda _: ["这张图很清晰，我看懂啦。"],
        )

        _configure_dual_channel_in_settings(
            page,
            text_base_url="https://text-d.e2e.local/v1",
            text_model="text-d-v1",
            text_key="sk-text-d-11111111",
            vision_base_url="https://vision-d.e2e.local/v1",
            vision_model="vision-d-vl",
            vision_key="sk-vision-d-22222222",
        )

        # Turn 1: distinctive early fact
        send_chat_message(page, "记住一个早期约定_桂花拿铁，周末我们一起去喝")
        wait_for_visible(page.locator("main").get_by_text("第 1 轮收到啦").first)
        assert len(text_hits) >= 1 and len(vision_hits) == 0

        # Turn 2: image turn hits Vision endpoint
        attach_vision_photo(page, make_synthetic_png(96, 96))
        send_chat_message(page, "看看这张咖啡店参考图")
        wait_for_visible(page.locator("main").get_by_text("这张图很清晰").first)
        assert len(vision_hits) == 1

        # Turns 3..11: push Turn 1 past the 8-turn active window to trigger incremental episodic compression & recall
        for i in range(3, 12):
            send_chat_message(page, f"日常第 {i} 轮聊天，记录一下今天的工作进度 {i}")
            page.wait_for_timeout(320)

        # Turn 12: Ask about early fact -> should surface Recall Provenance Pill (M3 Diff #1)
        send_chat_message(page, "我前面提到的早期约定_桂花拿铁还记得吗？")
        page.wait_for_timeout(600)

        pill = first_visible(
            page.locator(
                '[data-recall-provenance], button:has-text("记起了"), button:has-text("往事"), button:has-text("召回")'
            )
        )
        assert pill is not None, (
            "Scenario D: Recall Provenance Pill did not appear when recalling early out-of-window fact (M3 Diff #1)"
        )
        before_quote_count = page.locator("body").inner_text().count("早期约定_桂花拿铁")
        pill.click()
        expand_deadline = time.monotonic() + 3.0
        expanded = False
        while time.monotonic() < expand_deadline:
            if page.locator("body").inner_text().count("早期约定_桂花拿铁") > before_quote_count:
                expanded = True
                break
            page.wait_for_timeout(80)
        assert expanded, (
            "Scenario D: Clicking Recall Provenance Pill did not expand/reveal the recalled quote '早期约定_桂花拿铁'"
        )

        # Assert concrete evidence that incremental episodic compression was triggered (M3 P1 #5)
        comp_deadline = time.monotonic() + 2.5
        while time.monotonic() < comp_deadline and not compression_calls:
            page.wait_for_timeout(100)
        last_prompt_raw = json.dumps((text_hits[-1].get("body") or {}), ensure_ascii=False) if text_hits else ""
        has_episodic_in_prompt = bool(
            re.search(r"(情景摘要|阶段摘要|近期情景|早期对话摘要|用户早些时候提到了早期约定_桂花拿铁)", last_prompt_raw)
        )
        has_episodic_in_drawer = False
        if not compression_calls and not has_episodic_in_prompt:
            mem = open_memory_drawer(page)
            mem_text = mem.inner_text()
            has_episodic_in_drawer = bool(
                re.search(r"(情景摘要|增量压缩|阶段摘要)", mem_text) and "早期约定_桂花拿铁" in mem_text
            )
            close_drawer(page)
        assert compression_calls or has_episodic_in_prompt or has_episodic_in_drawer, (
            "Scenario D: No evidence of M3 incremental episodic compression after 12 turns "
            "(0 compression API calls, no episodic summary in Turn 12 prompt or Memory drawer)"
        )
        assert_clean_page(page, telemetry, "T4_04 scenario D")


def t4_05_scenario_e_https_diagnostic_and_live_fastapi_pairing(session: E2ESession) -> None:
    """Scenario E: HTTPS->ws:// diagnostic + live Python FastAPI gateway HTTP & SettingsModal WS pairing."""
    # Part 1: HTTPS origin mixed-content diagnostic
    with session.open_page(
        viewport=DESKTOP_VIEWPORT, https_origin="https://xiaotao-e2e.local"
    ) as (_, page, telemetry):
        dialog = open_settings(page)
        ws_input = wait_for_visible(dialog.locator('input[placeholder*="ws://"]'))
        ws_input.fill("ws://192.168.1.10:8000/ws/chat")
        page.wait_for_timeout(250)
        diag_text = dialog.inner_text()
        assert re.search(r"(混合内容|Mixed Content|HTTPS.*ws://|明文\s*ws://|拦截)", diag_text, re.I), (
            "Scenario E: HTTPS -> ws:// mixed-content diagnostic banner did not appear (M1 P2 #8)"
        )
        assert_clean_page(page, telemetry, "T4_05 HTTPS diagnostic")

    # Part 2: Live ephemeral FastAPI gateway HTTP contract (/health, /api/capabilities, /v1/chat/completions)
    gw = session.ensure_gateway()
    status, _, health, _ = http_json_get(f"{gw.base_url}/health")
    assert status == 200 and health.get("status") == "ok"
    status, _, caps, _ = http_json_get(f"{gw.base_url}/api/capabilities")
    assert (
        status == 200
        and caps.get("protocolVersion") == "4.0"
        and caps.get("openAiCompatEndpoint") == "/v1/chat/completions"
    ), f"Scenario E: unexpected /api/capabilities payload: {caps!r}"
    status, _, comp, _ = http_json_post(
        f"{gw.base_url}/v1/chat/completions",
        {"messages": [{"role": "user", "content": "你好，测试网关连通"}], "stream": False},
    )
    assert status == 200 and comp["choices"][0]["message"]["content"]

    # Part 3: Browser SettingsModal 连通测试 against live local FastAPI gateway WS
    with session.open_page(viewport=DESKTOP_VIEWPORT) as (_, page, telemetry):
        dialog = open_settings(page)
        ws_input = wait_for_visible(dialog.locator('input[placeholder*="ws://"]'))
        ws_input.fill(gw.ws_url)
        enable_cb = first_visible(dialog.get_by_label(re.compile("优先走本地语音后端")))
        if enable_cb is not None and not enable_cb.is_checked():
            enable_cb.check()
        dialog.get_by_role("button", name="保存后端设置").click()
        page.wait_for_timeout(200)
        dialog.get_by_role("button", name="连通测试").click()
        wait_for_visible(
            page.get_by_text(re.compile(r"已连通|连通成功")),
            timeout_ms=max(5000, session.timeout_ms),
            failure_message=f"SettingsModal 连通测试 did not report strict success against live gateway {gw.ws_url}",
        )
        body_text = page.locator("body").inner_text()
        assert not re.search(r"(握手失败|无法连接|连通测试失败)", body_text), (
            f"SettingsModal 连通测试 surfaced failure wording against live gateway {gw.ws_url}: {body_text[-300:]!r}"
        )
        assert_clean_page(page, telemetry, "T4_05 live gateway pairing")


TIER4_TESTS: list[TestCase] = [
    TestCase("T4_01", 4, "Scenario A: Desktop Zero-Key Visitor Full Companion Loop", "M5", "EXPECTED_FAIL_UNTIL_M5", t4_01_scenario_a_first_time_desktop_zero_key_loop),
    TestCase("T4_02", 4, "Scenario B: Mobile 390x844 Commuter Focus -> Sleep -> Night Contrast", "M2", "EXPECTED_FAIL_UNTIL_M2", t4_02_scenario_b_mobile_commuter_evening_flow),
    TestCase("T4_03", 4, "Scenario C: Card v2 -> Calibration -> Duo Isolation -> Encrypted Archive", "M4", "EXPECTED_FAIL_UNTIL_M4", t4_03_scenario_c_studio_calibration_duo_isolation_encrypted_archive),
    TestCase("T4_04", 4, "Scenario D: Dual Routing -> Long Chat Compression -> Recall Provenance", "M3", "EXPECTED_FAIL_UNTIL_M3", t4_04_scenario_d_multimodal_long_chat_compression_and_provenance),
    TestCase("T4_05", 4, "Scenario E: HTTPS Mixed-Content Diagnostic + Live FastAPI Gateway Pairing", "M1", "EXPECTED_FAIL_UNTIL_M1", t4_05_scenario_e_https_diagnostic_and_live_fastapi_pairing, needs_gateway=True),
]
