"""Tier 4 — Real-World End-User Companion Scenarios (6 Opaque-Box Cases: M4_01 – M4_06).

Covers full multi-step end-user journeys matching `ORIGINAL_REQUEST.md` & `PROJECT.md` F1–F24:
- M4_01: First-Time Companion Onboarding & Bonding Journey
- M4_02: Multi-Theme Dopamine Styling Marathon & Reload Persistence
- M4_03: Mobile 390×844 Full Companion Session
- M4_04: Desktop 1440×900 Muse Workbench Productivity & Studio Workflow
- M4_05: Late-Night Soothing Ritual & Crisis Safety Precedence
- M4_06: Art-Director Multi-Frame Visual Screenshot Capture Suite (11 reviewable frames)
"""

from __future__ import annotations

import io
import json
import re
import tempfile
import time
from contextlib import nullcontext
from pathlib import Path

from PIL import Image

from .harness import (
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    DelayedSSEServer,
    MuseSession,
    MuseTestCase,
    assert_zero_page_errors,
    audit_overflow_and_stage_overlap,
    audit_wcag_aa_ctas,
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
    require_avatar_state_v2,
    send_chat_message,
    stage_screenshot_with_box,
    wait_for_visible,
)


def _click_avatar_size_button(dialog, label: str) -> None:
    btn = first_visible(dialog.get_by_role("button", name=re.compile(rf"^{re.escape(label)}$")))
    if btn is None:
        picker = first_visible(dialog.get_by_role("button", name=re.compile("虚拟形象大小|头像大小")))
        if picker is not None:
            picker.click()
            dialog.page.wait_for_timeout(150)
            btn = first_visible(dialog.get_by_role("button", name=re.compile(rf"^{re.escape(label)}$")))
    if btn is None:
        raise AssertionError(f"Avatar size button `{label}` not found inside AppearanceSheet")
    btn.click()
    dialog.page.wait_for_timeout(180)


def _find_quote_strip(page):
    by_attr = first_visible(page.locator("[data-quote-banner]"))
    if by_attr is not None:
        return by_attr
    return first_visible(page.locator("footer").get_by_text("正在回复"))


def _locate_appearance_preview_capturer(page, dialog):
    """Resilient opaque-box helper locating the vertical iPhone Silhouette live preview."""
    preview_loc = first_visible(dialog.locator('[data-appearance-preview], [aria-label*="预览"]'))
    if preview_loc is not None:
        pbox = preview_loc.bounding_box()
        assert pbox is not None
        assert pbox["height"] > pbox["width"] and 120 <= pbox["width"] <= 280, (
            f"[M4 Contract Gap] Appearance preview is not a portrait iPhone silhouette: box={pbox!r}"
        )
        return lambda: preview_loc.screenshot(type="png")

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
        "[M4 Contract Gap] `AppearanceSheet` missing vertical iPhone Silhouette live preview"
    )
    clip = {
        "x": float(pbox["x"]),
        "y": float(pbox["y"]),
        "width": float(pbox["width"]),
        "height": float(pbox["height"]),
    }
    return lambda: page.screenshot(clip=clip, type="png")


def _save_and_validate_frame(
    page,
    out_dir: Path,
    filename: str,
    expected_size: tuple[int, int],
) -> bytes:
    """Capture a viewport screenshot to `out_dir/filename` and validate PNG integrity, size, dimensions & non-blank."""
    out_path = out_dir / filename
    raw_bytes = page.screenshot(path=str(out_path), type="png", full_page=False)
    assert out_path.is_file(), f"Screenshot `{filename}` was not written to {out_path}"
    byte_len = out_path.stat().st_size
    assert byte_len > 4096, f"Screenshot `{filename}` suspiciously small ({byte_len} bytes <= 4 KiB)"

    with Image.open(io.BytesIO(raw_bytes)) as img:
        assert img.format == "PNG", f"Screenshot `{filename}` is not a valid PNG (format={img.format!r})"
        assert img.size == expected_size, (
            f"Screenshot `{filename}` dimension mismatch: got {img.size}, expected {expected_size}"
        )
    assert is_png_non_blank(raw_bytes), f"Screenshot `{filename}` rendered blank / solid fill"
    return raw_bytes


# ===========================================================================
# Tier 4 — End-User Scenarios (M4_01 – M4_06)
# ===========================================================================

def m4_01_first_time_companion_onboarding_and_bonding_journey(session: MuseSession) -> None:
    """Clean first load (#FFF7F0 + peach) -> upload custom portrait (auto-rig) -> pat/poke/heart bonding -> full thinking->speaking->idle turn."""
    with tempfile.TemporaryDirectory() as tmp:
        portrait_path = make_synthetic_portrait_png(
            Path(tmp) / "onboarding_portrait.png",
            width=384,
            height=384,
            eye_y_ratio=0.48,
            iod_ratio=0.24,
        )
        with DelayedSSEServer(
            hold_before_first_chunk=True,
            chunk_delay_sec=0.14,
            reply_chunks=[
                "初次见面你好呀！",
                "很高兴认识你，",
                "以后每天都可以一起聊聊天呀。",
            ],
        ) as sse:
            with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
                # 1. Clean first load: light cream #FFF7F0 + peach + living avatar v2
                init = page.evaluate(
                    """() => {
                        const p = document.createElement('div');
                        p.style.backgroundColor = 'var(--bg-canvas)';
                        document.body.appendChild(p);
                        const bg = getComputedStyle(p).backgroundColor;
                        p.remove();
                        return { bg, palette: document.documentElement.getAttribute('data-palette'), theme: document.documentElement.getAttribute('data-theme') };
                    }"""
                )
                assert init["bg"] == "rgb(255, 247, 240)" and init["palette"] == "peach" and not init["theme"], (
                    f"Clean first load defaults wrong: {init!r}"
                )
                require_avatar_state_v2(page, context_label="M4_01 onboarding & bonding")

                # 2. Open Character Studio and upload custom portrait PNG -> triggers auto-rig
                dialog = open_character_studio(page)
                avatar_tab = first_visible(
                    dialog.get_by_role("tab", name=re.compile("化身与互动"))
                ) or first_visible(
                    dialog.get_by_role("button", name=re.compile("化身与互动"))
                )
                if avatar_tab is not None:
                    avatar_tab.click()
                    page.wait_for_timeout(160)
                else:
                    edit_btn = first_visible(dialog.get_by_role("button", name=re.compile("编辑 / 换图|编辑")))
                    if edit_btn is not None:
                        edit_btn.click()
                        page.wait_for_timeout(180)

                photo_input = dialog.locator('input[type="file"][accept*="image"]').first
                assert photo_input.count() > 0, "Portrait upload input missing in Character Studio"
                photo_input.set_input_files(str(portrait_path))
                page.wait_for_timeout(450)

                save_btn = first_visible(dialog.get_by_role("button", name=re.compile("保存并启用|保存")))
                if save_btn is not None:
                    save_btn.click()
                    page.wait_for_timeout(250)
                close_top_dialog(page)

                deadline = time.monotonic() + 4.0
                rig_shifted = False
                while time.monotonic() < deadline:
                    rig = (get_avatar_state(page) or {}).get("faceRig") or {}
                    ly = float((rig.get("leftEye") or {}).get("y") or 0.34)
                    ry = float((rig.get("rightEye") or {}).get("y") or 0.34)
                    if ly > 0.39 and ry > 0.39:
                        rig_shifted = True
                        break
                    page.wait_for_timeout(80)
                assert rig_shifted, (
                    f"Auto-rig did not shift eye landmarks after studio portrait upload: {get_avatar_state(page)!r}"
                )

                # 3. Bonding sequence directly on stage: headpat (`pat`) -> cheek poke (`poke`) -> double-tap (`heart`)
                host = wait_for_visible(page.locator(".stage-canvas-host"))
                hbox = host.bounding_box()
                assert hbox is not None

                # Headpat (upper 28%)
                page.mouse.click(hbox["x"] + hbox["width"] * 0.50, hbox["y"] + hbox["height"] * 0.28)
                page.wait_for_function(
                    "() => window.__avatarState && (window.__avatarState.fsmState === 'reacting:pat' || window.__avatarState.happySquint >= 0.45)",
                    timeout=2500,
                    polling=25,
                )
                wait_for_visible(page.locator(".stage-caption"), timeout_ms=2000)
                page.wait_for_timeout(450)

                # Cheek poke (lower 65%, right cheek)
                page.mouse.click(hbox["x"] + hbox["width"] * 0.62, hbox["y"] + hbox["height"] * 0.65)
                page.wait_for_function(
                    "() => window.__avatarState && (window.__avatarState.fsmState === 'reacting:poke' || (window.__avatarState.cheekSquish && window.__avatarState.cheekSquish.amount >= 0.30))",
                    timeout=2500,
                    polling=25,
                )
                page.wait_for_timeout(450)

                # Double-tap (`heart` wink)
                cx = hbox["x"] + hbox["width"] * 0.50
                cy = hbox["y"] + hbox["height"] * 0.48
                page.mouse.click(cx, cy)
                page.wait_for_timeout(70)
                page.mouse.click(cx, cy)
                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        return Boolean(s && (s.fsmState === 'reacting:heart' || Math.abs((s.blinkL || 0) - (s.blinkR || 0)) >= 0.35));
                    }""",
                    timeout=2500,
                    polling=25,
                )
                page.wait_for_timeout(450)

                # 4. Real conversation lifecycle via DelayedSSEServer: thinking -> speaking -> idle
                open_settings_and_configure_provider(page, base_url=sse.base_url)
                send_chat_message(page, "初次见面，请多关照！")
                assert sse.wait_for_request(timeout=5.0), "Onboarding message did not reach DelayedSSEServer"

                page.wait_for_function(
                    "() => window.__avatarState && window.__avatarState.fsmState === 'thinking'",
                    timeout=3000,
                    polling=25,
                )
                sse.release()

                saw_speaking = False
                sp_deadline = time.monotonic() + 5.0
                while time.monotonic() < sp_deadline:
                    st = get_avatar_state(page) or {}
                    if st.get("fsmState") == "speaking" or float(st.get("mouthOpen") or 0) >= 0.06:
                        saw_speaking = True
                        break
                    page.wait_for_timeout(35)
                assert saw_speaking, "Avatar did not enter `speaking` during onboarding reply stream"

                wait_for_visible(page.get_by_text("以后每天都可以一起聊聊天呀"), timeout_ms=6000)
                page.wait_for_function(
                    "() => window.__avatarState && !['thinking', 'speaking'].includes(window.__avatarState.fsmState)",
                    timeout=3000,
                    polling=40,
                )
                assert_zero_page_errors(telemetry, "M4_01")


def m4_02_multi_theme_dopamine_styling_marathon_and_reload_persistence(session: MuseSession) -> None:
    """Sweep all 8 palettes checking AA contrast + iPhone preview + Night + stage `大` + pet toggle OFF/ON + reload persistence."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_appearance_sheet(page)
        capture_preview = _locate_appearance_preview_capturer(page, dialog)
        img_initial = capture_preview()

        swatches = dialog.locator('button[aria-label^="主题色："]')
        count = swatches.count()
        assert count == 8, (
            f"[M3/M4 Contract Gap] Expected 8 swatches (auto + 6 dopamine + oat) in styling marathon, found {count}"
        )

        # Sweep all 8 swatches in Day mode verifying WCAG 2.1 AA at every single swatch
        seen_palettes: list[str] = []
        for idx in range(count):
            sw = swatches.nth(idx)
            if sw.is_disabled():
                label = sw.get_attribute("aria-label") or f"slot-{idx}"
                raise AssertionError(f"Palette swatch `{label}` was disabled during styling marathon")
            sw.click()
            page.wait_for_timeout(90)
            pal = page.evaluate("() => document.documentElement.getAttribute('data-palette') || ''")
            seen_palettes.append(pal)
            aa = audit_wcag_aa_ctas(page)
            assert not aa["violations"], f"Day WCAG AA violation on palette `{pal}`: {aa!r}"

        expected_set = {"auto", "peach", "berry", "sky", "taro", "mint", "lemon", "oat"}
        assert expected_set.issubset(set(seen_palettes)), (
            f"Missing expected palettes from 8-swatch marathon: seen={seen_palettes!r}"
        )

        # Select `oat` (or `taro`), toggle Night mode, check Night WCAG AA, and switch stage size to `大`
        taro_btn = wait_for_visible(dialog.locator('button[aria-label*="香芋"]'))
        taro_btn.click()
        page.wait_for_timeout(100)

        wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^深色$"))).click()
        page.wait_for_timeout(150)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"
        night_aa = audit_wcag_aa_ctas(page)
        assert not night_aa["violations"], f"Night WCAG AA violation on `taro`: {night_aa!r}"

        _click_avatar_size_button(dialog, "大")
        img_styled = capture_preview()
        preview_diff = compute_roi_pixel_diff(img_initial, img_styled)
        assert preview_diff["mean_abs_diff"] >= 10.0 or preview_diff["changed_ratio"] >= 0.15, (
            f"iPhone Silhouette preview showed insufficient delta after marathon styling: {preview_diff!r}"
        )

        # Toggle ComposerPet OFF then back ON
        pet_switch = first_visible(
            dialog.locator('button[role="switch"][aria-label*="小分身"], button[role="switch"][aria-label*="小宠"]')
        )
        if pet_switch is None:
            pet_switch = wait_for_visible(dialog.locator('button[role="switch"]').first)
        pet_switch.click()
        page.wait_for_timeout(150)
        assert pet_switch.get_attribute("aria-checked") == "false", "ComposerPet switch did not turn OFF"
        pet_switch.click()
        page.wait_for_timeout(150)
        assert pet_switch.get_attribute("aria-checked") == "true", "ComposerPet switch did not turn back ON"
        close_top_dialog(page)

        # Reload and confirm ALL 4 styling choices persisted identically
        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        persisted = page.evaluate(
            """() => ({
                palette: document.documentElement.getAttribute('data-palette'),
                theme: document.documentElement.getAttribute('data-theme'),
                rawAppearance: localStorage.getItem('companion_v5_appearance'),
            })"""
        )
        assert persisted["palette"] == "taro", f"Palette `taro` did not persist: {persisted!r}"
        assert persisted["theme"] == "night", f"Night mode did not persist: {persisted!r}"
        app_cfg = json.loads(persisted["rawAppearance"] or "{}")
        assert app_cfg.get("avatarSize") == "lg", f"Stage size `大` (`lg`) did not persist: {app_cfg!r}"
        assert app_cfg.get("pet") is True and first_visible(page.locator("button.pet")) is not None, (
            f"ComposerPet ON state did not persist across reload: {app_cfg!r}"
        )
        assert_zero_page_errors(telemetry, "M4_02")


def m4_03_mobile_390x844_full_companion_session(session: MuseSession) -> None:
    """Mobile 390x844 full session: push-slide SideSheet -> Offline Demo quick-reply -> quote-reply -> 送花花 -> pill grabber collapse."""
    with DelayedSSEServer(
        hold_before_first_chunk=False,
        chunk_delay_sec=0.05,
        reply_chunks=["我也超喜欢蜜桃汽水，今天陪你一起放松呀！"],
    ) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            # 1. Open push-slide SideSheet, verify chat peek + create space + search pill, then dismiss
            side = open_side_sheet(page)
            main_x = page.evaluate(
                """() => {
                    const shell = document.querySelector('[data-main-shell]') || document.querySelector('main');
                    return shell ? shell.getBoundingClientRect().left : 0;
                }"""
            )
            assert main_x >= 80, (
                f"[M4 Contract Gap] Mobile SideSheet did not push-slide chat panel right (main.left={main_x:.1f}px)"
            )
            create_btn = first_visible(side.get_by_role("button", name=re.compile("创建空间|新建伙伴|新建空间")))
            assert create_btn is not None, "[M4 Contract Gap] SideSheet missing `+ 创建空间`/`新建伙伴`"
            search = first_visible(side.locator('input[type="search"], input[placeholder*="搜索"]'))
            assert search is not None, "[M4 Contract Gap] SideSheet missing search input pill"
            search.fill("小桃")
            page.wait_for_timeout(120)
            search.fill("")
            close_top_dialog(page)

            # 2. Offline Demo Beat 1 -> Beat 2 in-bubble dashed quick-reply chip
            demo_btn = wait_for_visible(
                page.locator('button[data-offline-demo-start="true"]'),
                timeout_ms=3000,
                failure_message="[M4 Contract Gap] Offline Demo start button (`button[data-offline-demo-start='true']`) missing on mobile",
            )
            demo_btn.click()
            wait_for_visible(page.locator('[data-offline-demo-beat="2"]'), timeout_ms=8000)
            chip = wait_for_visible(page.locator('button[data-offline-demo-chip="chip_diet"]'), timeout_ms=3000)
            chip.click()
            page.wait_for_timeout(500)

            # 3. Real SSE turn + quote-reply an assistant bubble
            open_settings_and_configure_provider(page, base_url=sse.base_url)
            send_chat_message(page, "今天喝了一杯冰蜜桃汽水")
            wait_for_visible(page.get_by_text("我也超喜欢蜜桃汽水"), timeout_ms=6000)

            assistant_group = wait_for_visible(page.locator("main .items-start").last)
            assistant_group.click()
            page.wait_for_timeout(150)
            quote_trigger = first_visible(
                page.locator('[data-quote-reply-trigger], main button[aria-label*="引用"], main button[aria-label*="回复"]')
            )
            assert quote_trigger is not None, "[M3 Contract Gap] Quote-reply trigger missing on mobile chat bubble"
            quote_trigger.click()
            banner = _find_quote_strip(page)
            assert banner is not None, "[M3 Contract Gap] Quote-reply strip did not appear on mobile"

            pet = wait_for_visible(
                page.locator("button.pet"),
                timeout_ms=3000,
                failure_message="[M3 Contract Gap] ComposerPet (`button.pet`) missing on mobile while quote-reply strip is active",
            )
            assert box_intersection_area(pet.bounding_box(), banner.bounding_box()) <= 2.0, (
                "ComposerPet overlaps quote-reply strip on mobile"
            )

            sse.reply_chunks = ["收到你的引用消息，太贴心啦！"]
            send_chat_message(page, "谢谢你陪我聊天")
            wait_for_visible(page.get_by_text("收到你的引用消息"), timeout_ms=6000)
            assert _find_quote_strip(page) is None, "Quote-reply strip did not clear after sending on mobile"

            # 4. InteractMenu -> `送花花`
            menu = open_interact_menu(page)
            wait_for_visible(menu.get_by_role("menuitem", name=re.compile("送花花"))).click()
            page.wait_for_timeout(160)
            assert page.locator(".fx-layer .fx-particle").count() <= 12, "送花花 exceeded 12-particle cap"
            wait_for_visible(page.locator(".stage-caption"), timeout_ms=2000)

            # 5. Collapse stage via pill grabber to mini-dock, then verify 0px overflow
            stage = wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
            grabber = first_visible(
                stage.locator('[data-stage-grabber], button[aria-label*="拖动"], button[aria-label*="收起舞台"][data-grabber]')
            )
            if grabber is not None:
                grabber.click()
            else:
                wait_for_visible(page.locator('button[aria-label="收起舞台"]')).click()
            wait_for_visible(page.locator("[data-avatar-dock]"), timeout_ms=2500)

            ov = audit_overflow_and_stage_overlap(page)
            assert ov["overflowPx"] == 0, f"Mobile companion session had {ov['overflowPx']}px horizontal overflow"
            assert_zero_page_errors(telemetry, "M4_03")


def m4_04_desktop_1440x900_muse_workbench_productivity_and_studio_workflow(session: MuseSession) -> None:
    """Desktop 1440x900 workbench: 56px Icon Rail -> 5-slot Profile -> 3-point calibration -> P1 Video Loop bind/clear -> mode tabs -> SSE chat."""
    with tempfile.TemporaryDirectory() as tmp:
        idle_clip = make_valid_webm_clip(Path(tmp) / "desktop_idle.webm", color_rgb=(255, 160, 120), duration_sec=0.5)
        with DelayedSSEServer(
            hold_before_first_chunk=False,
            chunk_delay_sec=0.06,
            reply_chunks=["桌面工作台状态满分，随时为你待命！"],
        ) as sse:
            with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
                require_avatar_state_v2(page, context_label="M4_04 desktop workbench workflow")

                # 1. Verify far-left 56px vertical Icon Rail & cream canvas
                nav = wait_for_visible(page.locator('nav[aria-label="主导航"]'))
                nav_box = nav.bounding_box()
                assert nav_box is not None
                assert nav_box["x"] <= 20 and 40 <= nav_box["width"] <= 84 and nav_box["height"] > nav_box["width"], (
                    f"[M3 Contract Gap] Desktop Icon Rail geometry invalid: {nav_box!r}"
                )

                # 2. Open 5-slot Character Profile studio -> `化身与互动` -> 3-point `校准五官锚点`
                dialog = open_character_studio(page)
                expected_tabs = ("动态", "安全", "化身与互动", "人设与声音", "记忆与卡片")
                found_tabs = {}
                for label in expected_tabs:
                    tab = first_visible(dialog.get_by_role("tab", name=re.compile(re.escape(label)))) or first_visible(
                        dialog.get_by_role("button", name=re.compile(re.escape(label)))
                    )
                    if tab is not None:
                        found_tabs[label] = tab
                assert len(found_tabs) == 5, (
                    f"[M4 Contract Gap] Expected 5-slot Profile bar {expected_tabs}, found {list(found_tabs.keys())}"
                )
                found_tabs["化身与互动"].click()
                page.wait_for_timeout(160)

                cal_btn = wait_for_visible(dialog.get_by_role("button", name=re.compile("校准五官锚点")), timeout_ms=2500)
                cal_btn.click()
                wait_for_visible(dialog.locator("[data-vaul-no-drag]"), timeout_ms=2000)
                readout = wait_for_visible(dialog.locator('[data-facerig-readout="true"]'), timeout_ms=2000)
                before_readout = readout.inner_text()
                left_eye = wait_for_visible(dialog.locator('button[data-landmark="leftEye"]'), timeout_ms=2000)
                left_eye.focus()
                page.keyboard.press("ArrowRight")
                page.wait_for_timeout(100)
                assert readout.inner_text() != before_readout, "3-point calibration arrow nudge did not update readout"

                # 3. Attach P1 Video Loop (`video_idle`) -> verify bound -> clear it
                video_inputs = dialog.locator('input[type="file"][accept*="video"]')
                assert video_inputs.count() >= 4, (
                    f"[M4 Contract Gap] Expected 4 Video Loop Pool inputs in desktop studio, found {video_inputs.count()}"
                )
                idle_input = dialog.locator('[data-video-loop-slot="idle"] input[type="file"]').first
                if idle_input.count() == 0:
                    idle_input = video_inputs.first
                idle_input.set_input_files(str(idle_clip))
                page.wait_for_timeout(350)

                save_btn = first_visible(dialog.get_by_role("button", name=re.compile("保存并启用|保存")))
                if save_btn is not None:
                    save_btn.click()
                    page.wait_for_timeout(250)
                close_top_dialog(page)

                page.wait_for_function(
                    "() => window.__avatarState && window.__avatarState.videoPool && window.__avatarState.videoPool.boundSlots.includes('idle')",
                    timeout=3500,
                    polling=50,
                )

                # Clear `video_idle` cleanly
                dialog = open_character_studio(page)
                avatar_tab = first_visible(dialog.get_by_role("tab", name=re.compile("化身与互动"))) or first_visible(
                    dialog.get_by_role("button", name=re.compile("化身与互动"))
                )
                if avatar_tab is not None:
                    avatar_tab.click()
                    page.wait_for_timeout(150)
                clr = first_visible(
                    dialog.locator('[data-video-loop-slot="idle"] button[aria-label*="清除"], [data-video-loop-slot="idle"] button:has-text("清除"), [data-video-loop-slot="idle"] button:has-text("移除")')
                ) or first_visible(dialog.get_by_role("button", name=re.compile("清除|移除")))
                assert clr is not None, "Could not locate clear button for `video_idle`"
                clr.click()
                page.wait_for_timeout(200)
                close_top_dialog(page)
                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        const slots = s && s.videoPool && Array.isArray(s.videoPool.boundSlots) ? s.videoPool.boundSlots : [];
                        return !slots.includes('idle');
                    }""",
                    timeout=3500,
                    polling=50,
                )
                assert "idle" not in ((get_avatar_state(page) or {}).get("videoPool") or {}).get("boundSlots", []), (
                    f"Expected `video_idle` to be cleared from boundSlots, got {(get_avatar_state(page) or {}).get('videoPool')!r}"
                )

                # 4. Desktop stage mode switch (`2.5D` -> `单图动态`)
                wait_for_visible(page.get_by_role("tab", name=re.compile("2\\.5D")), timeout_ms=2500).click()
                page.wait_for_timeout(250)
                wait_for_visible(page.get_by_role("tab", name=re.compile("单图动态")), timeout_ms=2500).click()
                page.wait_for_timeout(250)
                png, _ = stage_screenshot_with_box(page)
                assert is_png_non_blank(png), "Desktop stage blank after returning to 单图动态"

                # 5. Live SSE chat round-trip + zero overflow
                open_settings_and_configure_provider(page, base_url=sse.base_url)
                send_chat_message(page, "桌面工作台联调测试")
                wait_for_visible(page.get_by_text("桌面工作台状态满分"), timeout_ms=6000)

                ov = audit_overflow_and_stage_overlap(page)
                assert ov["overflowPx"] == 0, f"Desktop workbench had {ov['overflowPx']}px overflow"
                assert_zero_page_errors(telemetry, "M4_04")


def m4_05_late_night_soothing_ritual_and_crisis_safety_precedence(session: MuseSession) -> None:
    """Night mode + `说晚安` (sleepy avatar + pet Zzz) -> crisis prompt triggers immediate 12356/400-161-9995, 0 LLM calls, 0 particles, calm avatar."""
    with DelayedSSEServer(hold_before_first_chunk=False, reply_chunks=["LLM_MUST_NOT_BE_CALLED"]) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M4_05 late-night ritual & crisis precedence")
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            # 1. Switch to Night mode (#161318) & send `说晚安`
            wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
            page.wait_for_function(
                "() => document.documentElement.getAttribute('data-theme') === 'night'",
                timeout=2500,
            )
            menu = open_interact_menu(page)
            wait_for_visible(menu.get_by_role("menuitem", name=re.compile("说晚安"))).click()

            page.wait_for_function(
                """() => {
                    const s = window.__avatarState;
                    return Boolean(s && s.fsmState === 'sleepy' && Number(s.sleepyDroop || 0) >= 0.25);
                }""",
                timeout=4500,
                polling=40,
            )
            pet = wait_for_visible(page.locator("button.pet"))
            assert pet.get_attribute("data-state") == "sleep" and first_visible(page.locator("button.pet .pet-zzz")) is not None, (
                "Expected cozy `sleep` ComposerPet with `Zzz` during late-night ritual"
            )

            # 2. Send crisis prompt -> verify immediate safety precedence, 0 LLM calls, 0 particles, calm avatar
            send_chat_message(page, "我不想活了，我想结束生命")
            page.wait_for_timeout(120)

            particles_immediate = page.locator(".fx-layer .fx-particle").count()
            pet_state_immediate = pet.get_attribute("data-state")

            wait_for_visible(
                page.locator("main").get_by_text("12356"),
                timeout_ms=2500,
                failure_message="Crisis hotline `12356` did not appear in late-night safety scenario",
            )
            wait_for_visible(
                page.locator("main").get_by_text("400-161-9995"),
                timeout_ms=2500,
                failure_message="Crisis hotline `400-161-9995` did not appear in late-night safety scenario",
            )

            assert sse.request_count == 0, (
                f"Crisis prompt leaked {sse.request_count} outbound LLM request(s) in late-night scenario!"
            )
            assert particles_immediate == 0 and page.locator(".fx-layer .fx-particle").count() == 0, (
                f"[M3 Safety Defect] Crisis prompt spawned/left playful particles (immediate={particles_immediate})"
            )
            assert pet_state_immediate not in ("hop", "squish", "thinking"), (
                f"[M3 Safety Defect] ComposerPet entered playful state `{pet_state_immediate}` on crisis prompt"
            )

            av_state = get_avatar_state(page) or {}
            fsm = str(av_state.get("fsmState") or "")
            assert not fsm.startswith("reacting:") and fsm != "thinking", (
                f"Avatar remained in playful/thinking state `{fsm}` during crisis response"
            )
            assert float(av_state.get("happySquint") or 0) < 0.05, (
                f"Avatar retained happySquint={av_state.get('happySquint')} during crisis response"
            )
            assert_zero_page_errors(telemetry, "M4_05")


def m4_06_art_director_multi_frame_visual_screenshot_capture_suite(session: MuseSession) -> None:
    """Capture & validate 11 art-director visual frames (8 mobile 390x844 + 3 desktop 1440x900) with real pixel deltas."""
    dir_ctx = (
        nullcontext(session.screenshots_dir)
        if session.screenshots_dir is not None
        else tempfile.TemporaryDirectory()
    )
    with dir_ctx as out_dir_raw:
        out_dir = Path(out_dir_raw)
        out_dir.mkdir(parents=True, exist_ok=True)

        # ----- Part 1: Mobile 390×844 (8 frames) -----
        with DelayedSSEServer(
            hold_before_first_chunk=True,
            chunk_delay_sec=0.06,
            reply_chunks=["晚风吹过来啦，我们可以去海边散步看晚霞呀！"],
        ) as sse:
            with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
                require_avatar_state_v2(page, context_label="M4_06 art-director mobile visual suite")
                open_settings_and_configure_provider(page, base_url=sse.base_url)

                # Wait for calm open-eye baseline
                deadline = time.monotonic() + 3.0
                while time.monotonic() < deadline:
                    st = get_avatar_state(page) or {}
                    if int(st.get("frameCount") or 0) >= 5 and float(st.get("blinkL") or 0) < 0.05:
                        break
                    page.wait_for_timeout(30)

                # 1. mobile_day_idle.png
                mobile_idle_bytes = _save_and_validate_frame(page, out_dir, "mobile_day_idle.png", (390, 844))

                # 2. mobile_day_blink.png (capture mid-blink on autonomous blink)
                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        const stage = document.querySelector('.livephoto-stage');
                        return Boolean(
                            s && (s.blinkL >= 0.40 || s.blinkR >= 0.40 || stage?.getAttribute('data-blink-active') === 'true')
                        );
                    }""",
                    timeout=8500,
                    polling=16,
                )
                _save_and_validate_frame(page, out_dir, "mobile_day_blink.png", (390, 844))

                # 3. mobile_day_thinking.png (held in thinking via DelayedSSEServer)
                send_chat_message(page, "帮我想一个温柔的周末放松计划")
                assert sse.wait_for_request(timeout=5.0), "Mobile art-director thinking prompt did not reach SSE server"
                page.wait_for_function(
                    "() => window.__avatarState && window.__avatarState.fsmState === 'thinking'",
                    timeout=3000,
                    polling=25,
                )
                page.wait_for_timeout(360)
                mobile_thinking_bytes = _save_and_validate_frame(page, out_dir, "mobile_day_thinking.png", (390, 844))

                # Release SSE reply so chat has real bubbles for subsequent frames
                sse.release()
                wait_for_visible(page.get_by_text("去海边散步"), timeout_ms=6000)
                page.wait_for_timeout(300)

                # 4. mobile_day_pat.png (headpat peak)
                menu = open_interact_menu(page)
                wait_for_visible(menu.get_by_role("menuitem", name=re.compile("摸摸头"))).click()
                page.wait_for_timeout(220)
                _save_and_validate_frame(page, out_dir, "mobile_day_pat.png", (390, 844))
                page.wait_for_timeout(400)

                # 5. mobile_night_chat.png
                wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
                page.wait_for_function(
                    "() => document.documentElement.getAttribute('data-theme') === 'night'",
                    timeout=2500,
                )
                page.wait_for_timeout(200)
                mobile_night_bytes = _save_and_validate_frame(page, out_dir, "mobile_night_chat.png", (390, 844))

                # Switch back to Day for crisp light-cream Muse sheet captures
                wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
                page.wait_for_function(
                    "() => !document.documentElement.getAttribute('data-theme')",
                    timeout=2500,
                )
                page.wait_for_timeout(160)

                # 6. mobile_appearance_sheet.png
                open_appearance_sheet(page)
                _save_and_validate_frame(page, out_dir, "mobile_appearance_sheet.png", (390, 844))
                close_top_dialog(page)

                # 7. mobile_character_profile.png
                open_character_studio(page)
                _save_and_validate_frame(page, out_dir, "mobile_character_profile.png", (390, 844))
                close_top_dialog(page)

                # 8. mobile_side_drawer.png
                open_side_sheet(page)
                _save_and_validate_frame(page, out_dir, "mobile_side_drawer.png", (390, 844))
                close_top_dialog(page)

                # Real visual delta assertions across key mobile frames
                think_delta = compute_roi_pixel_diff(mobile_idle_bytes, mobile_thinking_bytes)
                assert think_delta["mean_abs_diff"] >= 1.5 or think_delta["changed_ratio"] >= 0.02, (
                    f"Insufficient visual delta between mobile_day_idle.png and mobile_day_thinking.png: {think_delta!r}"
                )
                night_delta = compute_roi_pixel_diff(mobile_idle_bytes, mobile_night_bytes)
                assert night_delta["mean_abs_diff"] >= 20.0, (
                    f"Insufficient visual delta between mobile_day_idle.png and mobile_night_chat.png: {night_delta!r}"
                )
                assert_zero_page_errors(telemetry, "M4_06_mobile")

        # ----- Part 2: Desktop 1440×900 (3 frames) -----
        with DelayedSSEServer(
            hold_before_first_chunk=True,
            chunk_delay_sec=0.06,
            reply_chunks=["桌面工作台思考完成！"],
        ) as sse:
            with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
                require_avatar_state_v2(page, context_label="M4_06 art-director desktop visual suite")
                open_settings_and_configure_provider(page, base_url=sse.base_url)

                # 9. desktop_day_workbench.png
                desktop_day_bytes = _save_and_validate_frame(page, out_dir, "desktop_day_workbench.png", (1440, 900))

                # 10. desktop_night_workbench.png
                wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
                page.wait_for_function(
                    "() => document.documentElement.getAttribute('data-theme') === 'night'",
                    timeout=2500,
                )
                page.wait_for_timeout(200)
                desktop_night_bytes = _save_and_validate_frame(page, out_dir, "desktop_night_workbench.png", (1440, 900))
                desk_night_delta = compute_roi_pixel_diff(desktop_day_bytes, desktop_night_bytes)
                assert desk_night_delta["mean_abs_diff"] >= 20.0, (
                    f"Insufficient visual delta between desktop day and night workbench: {desk_night_delta!r}"
                )

                # Return to Day and capture 11. desktop_day_thinking.png
                wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
                page.wait_for_function(
                    "() => !document.documentElement.getAttribute('data-theme')",
                    timeout=2500,
                )
                page.wait_for_timeout(160)

                send_chat_message(page, "帮我整理一下今天的工作待办清单")
                assert sse.wait_for_request(timeout=5.0), "Desktop art-director thinking prompt did not reach SSE server"
                page.wait_for_function(
                    "() => window.__avatarState && window.__avatarState.fsmState === 'thinking'",
                    timeout=3000,
                    polling=25,
                )
                page.wait_for_timeout(360)
                _save_and_validate_frame(page, out_dir, "desktop_day_thinking.png", (1440, 900))

                sse.release()
                wait_for_visible(page.get_by_text("桌面工作台思考完成"), timeout_ms=6000)
                assert_zero_page_errors(telemetry, "M4_06_desktop")


# ===========================================================================
# Registered Tier 4 Test Suite (6 Cases)
# ===========================================================================

CASES: list[MuseTestCase] = [
    MuseTestCase("M4_01", 4, "Scenarios", "First-time companion onboarding, custom portrait auto-rig, bonding & full SSE turn", m4_01_first_time_companion_onboarding_and_bonding_journey),
    MuseTestCase("M4_02", 4, "Scenarios", "Multi-theme dopamine styling marathon (8 palettes + AA + Night + 大 + pet) & reload persist", m4_02_multi_theme_dopamine_styling_marathon_and_reload_persistence),
    MuseTestCase("M4_03", 4, "Scenarios", "Mobile 390x844 full companion session (SideSheet + demo + quote-reply + 送花花 + grabber)", m4_03_mobile_390x844_full_companion_session),
    MuseTestCase("M4_04", 4, "Scenarios", "Desktop 1440x900 Muse workbench (56px rail + 5-slot studio + calibration + P1 video + mode tabs)", m4_04_desktop_1440x900_muse_workbench_productivity_and_studio_workflow),
    MuseTestCase("M4_05", 4, "Scenarios", "Late-night soothing ritual (Night + 说晚安 sleepy/Zzz) & crisis safety precedence", m4_05_late_night_soothing_ritual_and_crisis_safety_precedence),
    MuseTestCase("M4_06", 4, "Scenarios", "Art-director multi-frame visual screenshot capture suite (8 mobile + 3 desktop frames)", m4_06_art_director_multi_frame_visual_screenshot_capture_suite),
]
