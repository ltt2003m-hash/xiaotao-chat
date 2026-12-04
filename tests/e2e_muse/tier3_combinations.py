"""Tier 3 — Cross-Feature Pairwise Combinations (8 Opaque-Box Cases: M3_01 – M3_08).

Verifies real pairwise interactions across the living-avatar engine, Muse layout,
dopamine palettes, ComposerPet, quote-reply, Pomodoro plugin overlay, Offline Demo,
and P1 Video Loop Pool without coupling to private internals.
"""

from __future__ import annotations

import re
import tempfile
import time
from pathlib import Path

from .harness import (
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    DelayedSSEServer,
    MuseSession,
    MuseTestCase,
    assert_zero_page_errors,
    audit_overflow_and_stage_overlap,
    audit_strict_radii,
    audit_wcag_aa_ctas,
    audit_zero_transition_all,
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


# ===========================================================================
# Tier 3 — Cross-Feature Pairwise Combinations (M3_01 – M3_08)
# ===========================================================================

def m3_01_custom_portrait_auto_palette_aa_and_live_blink(session: MuseSession) -> None:
    """Custom offset-eye portrait PNG + `auto` palette WCAG AA + autonomous blink eye-ROI pixel diff."""
    with tempfile.TemporaryDirectory() as tmp:
        portrait_path = make_synthetic_portrait_png(
            Path(tmp) / "custom_offset_pastel.png",
            width=384,
            height=384,
            eye_y_ratio=0.49,
            iod_ratio=0.25,
            bright_pastel=True,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M3_01 portrait + auto palette + live blink")

            # 1. Upload custom portrait via stage quick input -> verify auto-rig shift
            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            assert stage_input.count() > 0, "Stage quick photo upload input not found"
            stage_input.set_input_files(str(portrait_path))

            deadline = time.monotonic() + 4.5
            shifted_rig = None
            while time.monotonic() < deadline:
                st = get_avatar_state(page) or {}
                rig = st.get("faceRig") or {}
                ly = float((rig.get("leftEye") or {}).get("y") or 0.34)
                ry = float((rig.get("rightEye") or {}).get("y") or 0.34)
                if ly > 0.39 and ry > 0.39:
                    shifted_rig = rig
                    break
                page.wait_for_timeout(80)
            assert shifted_rig is not None, (
                f"[M1/M2 Contract Gap] Auto-rig failed to shift eye Y away from default 0.34 on custom offset portrait "
                f"(last state={get_avatar_state(page)!r})"
            )

            # 2. Switch to `auto` palette & enforce WCAG 2.1 AA >= 4.5:1
            dialog = open_appearance_sheet(page)
            auto_btn = first_visible(dialog.locator('button[aria-label*="角色取色"]'))
            assert auto_btn is not None, "Auto palette swatch (`角色取色`) not found"
            if auto_btn.is_disabled():
                raise AssertionError("`auto` palette swatch remained disabled after custom portrait upload")
            auto_btn.click()
            page.wait_for_timeout(200)
            assert page.evaluate("() => document.documentElement.getAttribute('data-palette')") == "auto", (
                "Selecting `角色取色` did not activate `html[data-palette='auto']`"
            )
            close_top_dialog(page)

            aa_res = audit_wcag_aa_ctas(page)
            assert not aa_res["violations"], (
                f"Custom portrait `auto` palette violated WCAG 2.1 AA: {aa_res!r}"
            )

            # 3. Verify live autonomous blinking on the uploaded portrait using its auto-rigged eye ROI
            open_deadline = time.monotonic() + 3.0
            st = get_avatar_state(page) or {}
            while time.monotonic() < open_deadline:
                st = get_avatar_state(page) or st
                if float(st.get("blinkL") or 0) < 0.05 and float(st.get("blinkR") or 0) < 0.05:
                    break
                page.wait_for_timeout(30)

            initial_blinks = int(st.get("blinkCount") or 0)
            frame_open, box = stage_screenshot_with_box(page)
            assert is_png_non_blank(frame_open), "Uploaded portrait rendered blank on stage"

            captured_diff = None
            captured_state: dict = {}
            for attempt in range(3):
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
                frame_blink, _ = stage_screenshot_with_box(page)
                captured_state = get_avatar_state(page) or {}
                eye_roi = _eye_band_roi(box, captured_state.get("faceRig") or shifted_rig)
                captured_diff = compute_roi_pixel_diff(frame_open, frame_blink, eye_roi)
                peak = max(float(captured_state.get("blinkL") or 0), float(captured_state.get("blinkR") or 0))
                if (peak >= 0.35 or int(captured_state.get("blinkCount") or 0) >= initial_blinks + 1) and (
                    captured_diff["mean_abs_diff"] >= 2.5 or captured_diff["changed_ratio"] >= 0.03
                ):
                    break
                if attempt < 2:
                    page.wait_for_function(
                        "() => window.__avatarState && window.__avatarState.blinkL < 0.05 && window.__avatarState.blinkR < 0.05",
                        timeout=2000,
                        polling=25,
                    )
                    frame_open, box = stage_screenshot_with_box(page)

            assert captured_diff is not None and (
                captured_diff["mean_abs_diff"] >= 2.5 or captured_diff["changed_ratio"] >= 0.03
            ), (
                f"Uploaded custom portrait did not show measurable eye-ROI blink diff: "
                f"diff={captured_diff!r}, state={captured_state!r}"
            )
            assert_zero_page_errors(telemetry, "M3_01")


def m3_02_night_mode_goodnight_sleepy_avatar_and_pet_sync(session: MuseSession) -> None:
    """Night mode (`#161318`) + `说晚安` enters `sleepy` avatar AND `ComposerPet` `sleep` (`Zzz`) simultaneously."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M3_02 night + 说晚安 + sleepy pet sync")

        wait_for_visible(page.locator('button[aria-label="切换日夜画布"]')).click()
        page.wait_for_function(
            "() => document.documentElement.getAttribute('data-theme') === 'night'",
            timeout=2500,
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
        assert night_bg == "rgb(22, 19, 24)", f"Expected Night canvas #161318, got {night_bg!r}"

        menu = open_interact_menu(page)
        wait_for_visible(menu.get_by_role("menuitem", name=re.compile("说晚安"))).click()

        page.wait_for_function(
            "() => window.__avatarState && Number(window.__avatarState.sleepyDroop || 0) >= 0.25",
            timeout=2500,
            polling=35,
        )
        page.wait_for_function(
            """() => {
                const s = window.__avatarState;
                return Boolean(s && s.fsmState === 'sleepy' && Number(s.sleepyDroop || 0) >= 0.25);
            }""",
            timeout=4500,
            polling=40,
        )

        # Simultaneously verify ComposerPet is in `sleep` with visible `.pet-zzz`
        pet = wait_for_visible(page.locator("button.pet"))
        assert pet.get_attribute("data-state") == "sleep", (
            f"Expected ComposerPet synced `data-state='sleep'` alongside sleepy avatar, got {pet.get_attribute('data-state')!r}"
        )
        assert first_visible(page.locator("button.pet .pet-zzz")) is not None, (
            "Expected `.pet-zzz` (`Zzz`) indicator visible during synced night sleepy state"
        )
        png, _ = stage_screenshot_with_box(page)
        assert is_png_non_blank(png), "Stage rendered blank in night sleepy state"
        assert_zero_page_errors(telemetry, "M3_02")


def m3_03_quote_reply_banner_pet_clearance_and_send_hop(session: MuseSession) -> None:
    """Active quote-reply banner clears ComposerPet (0px overlap on text/`×`/textarea) and clears + hops on send."""
    with DelayedSSEServer(
        hold_before_first_chunk=False,
        chunk_delay_sec=0.05,
        reply_chunks=["第一条回复：今晚风很温柔呀。"],
    ) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            send_chat_message(page, "你好呀，聊聊今晚的天气吧")
            wait_for_visible(page.get_by_text("今晚风很温柔呀"), timeout_ms=6000)

            assistant_group = wait_for_visible(page.locator("main .items-start").last)
            assistant_group.hover()
            page.wait_for_timeout(150)
            quote_trigger = first_visible(
                assistant_group.locator('[data-quote-reply-trigger], button[aria-label*="引用"], button[aria-label*="回复"]')
            )
            if quote_trigger is None:
                assistant_group.click()
                page.wait_for_timeout(150)
                quote_trigger = first_visible(
                    page.locator('[data-quote-reply-trigger], main button[aria-label*="引用"], main button[aria-label*="回复"]')
                )
            assert quote_trigger is not None, (
                "[M3 Contract Gap] No quote-reply trigger found on assistant bubble for M3_03 combination test"
            )
            quote_trigger.click()

            banner = _find_quote_strip(page)
            assert banner is not None, "[M3 Contract Gap] Quote-reply context strip did not appear above composer"

            pet = wait_for_visible(page.locator("button.pet"))
            textarea = wait_for_visible(page.locator('textarea[aria-label="输入消息"]'))
            pet_box = pet.bounding_box()
            banner_box = banner.bounding_box()
            ta_box = textarea.bounding_box()
            assert pet_box and banner_box and ta_box
            assert box_intersection_area(pet_box, banner_box) <= 2.0, (
                f"ComposerPet overlaps quote-reply text strip: pet={pet_box!r}, banner={banner_box!r}"
            )
            assert box_intersection_area(pet_box, ta_box) == 0, (
                f"ComposerPet overlaps composer textarea with quote strip open: pet={pet_box!r}, ta={ta_box!r}"
            )

            dismiss_btn = first_visible(
                page.locator(
                    '[data-quote-banner] button[aria-label*="取消"], '
                    '[data-quote-banner] button[aria-label*="关闭"], '
                    'footer button[aria-label*="取消引用"], '
                    'footer button[aria-label*="取消回复"]'
                )
            )
            if dismiss_btn is not None:
                assert box_intersection_area(pet_box, dismiss_btn.bounding_box()) == 0, (
                    "ComposerPet overlaps quote-reply `×` dismiss button"
                )

            # Sending a quoted reply triggers pet hop/celebration and clears the quote banner
            sse.reply_chunks = ["收到你的引用回复啦！"]
            send_chat_message(page, "引用测试：确实很温柔")
            page.wait_for_timeout(120)

            saw_hop_or_burst = (
                pet.get_attribute("data-state") in ("hop", "thinking")
                or page.locator(".fx-layer .fx-particle").count() >= 1
            )
            assert saw_hop_or_burst, (
                f"Sending quoted message did not trigger ComposerPet hop/burst (state={pet.get_attribute('data-state')!r})"
            )
            assert _find_quote_strip(page) is None, "Quote-reply context strip did not clear after sending quoted message"
            wait_for_visible(page.get_by_text("收到你的引用回复啦"), timeout_ms=6000)
            assert_zero_page_errors(telemetry, "M3_03")


def m3_04_mobile_stage_size_sweep_with_pomodoro_review_overlay(session: MuseSession) -> None:
    """Mobile `390×844` stage size sweep (`小` → `中` → `大`) + Pomodoro `awaiting_review`: 0px overflow & 0 collisions at all 3 sizes."""
    with open_app(
        session,
        viewport=MOBILE_VIEWPORT,
        query="?action=focus&minutes=25&task=%E4%B8%93%E6%B3%A8",
    ) as (page, telemetry):
        finish_btn = wait_for_visible(
            page.locator('button[aria-label="提前完成并验收"]'),
            timeout_ms=4000,
            failure_message="Pomodoro early-finish button (`提前完成并验收`) did not appear on `?action=focus`",
        )
        finish_btn.click()
        page.wait_for_timeout(250)

        stage = wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        card = first_visible(stage.locator(".stage-wallpaper")) or stage
        heights: dict[str, float] = {}

        for size_label in ("小", "中", "大"):
            dialog = open_appearance_sheet(page)
            _click_avatar_size_button(dialog, size_label)
            close_top_dialog(page)
            page.wait_for_timeout(200)

            cbox = card.bounding_box()
            assert cbox is not None
            heights[size_label] = cbox["height"]

            res = audit_overflow_and_stage_overlap(page)
            assert res["overflowPx"] == 0, (
                f"Mobile stage size `{size_label}` + Pomodoro review caused {res['overflowPx']}px overflow"
            )
            assert res["overlayCount"] >= 1, (
                f"Pomodoro review overlay disappeared at stage size `{size_label}`: {res!r}"
            )
            assert not res["collisions"], (
                f"Stage overlay collided with stage controls at size `{size_label}`: {res['collisions']!r}"
            )

        assert heights["小"] < heights["中"] < heights["大"], (
            f"Stage sizes 小/中/大 did not scale monotonically with Pomodoro active: {heights!r}"
        )
        assert heights["小"] <= 168.0, (
            f"[M3 Contract Gap] Mobile `小` stage height is {heights['小']:.1f}px (expected Muse ~148px, <=168px)"
        )
        assert_zero_page_errors(telemetry, "M3_04")


def m3_05_desktop_workbench_and_5_slot_character_studio_sync(session: MuseSession) -> None:
    """Desktop `1440×900` workbench (`56px` Icon Rail) + 5-slot `CharacterStudioDrawer` tab sweep & portrait upload."""
    with tempfile.TemporaryDirectory() as tmp:
        portrait_path = make_synthetic_portrait_png(
            Path(tmp) / "desktop_studio_portrait.png",
            width=384,
            height=384,
            eye_y_ratio=0.46,
            iod_ratio=0.23,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            nav = wait_for_visible(page.locator('nav[aria-label="主导航"]'))
            nav_box = nav.bounding_box()
            assert nav_box is not None
            assert nav_box["x"] <= 20 and 40 <= nav_box["width"] <= 84 and nav_box["height"] > nav_box["width"], (
                f"[M3 Contract Gap] Desktop Icon Rail geometry invalid: box={nav_box!r}"
            )

            dialog = open_character_studio(page)
            expected_tabs = ("动态", "安全", "化身与互动", "人设与声音", "记忆与卡片")
            tabs = {}
            for label in expected_tabs:
                tab = first_visible(dialog.get_by_role("tab", name=re.compile(re.escape(label)))) or first_visible(
                    dialog.get_by_role("button", name=re.compile(re.escape(label)))
                )
                if tab is not None:
                    tabs[label] = tab
            assert len(tabs) == 5, (
                f"[M4 Contract Gap] Desktop CharacterStudioDrawer expected 5 segmented tabs {expected_tabs}, "
                f"found {list(tabs.keys())}"
            )

            for label in expected_tabs:
                tabs[label].click()
                page.wait_for_timeout(120)
                ov = audit_overflow_and_stage_overlap(page)
                assert ov["overflowPx"] == 0, f"Desktop overflow on CharacterStudio tab `{label}`: {ov['overflowPx']}px"

            # Upload portrait inside `化身与互动` and verify live stage stays healthy & synced
            tabs["化身与互动"].click()
            page.wait_for_timeout(150)
            img_input = dialog.locator('input[type="file"][accept*="image"]').first
            assert img_input.count() > 0, "Portrait file input missing inside `化身与互动` tab"
            img_input.set_input_files(str(portrait_path))
            page.wait_for_timeout(450)

            save_btn = first_visible(dialog.get_by_role("button", name=re.compile("保存并启用|保存")))
            if save_btn is not None:
                save_btn.click()
                page.wait_for_timeout(250)
            close_top_dialog(page)

            ov_final = audit_overflow_and_stage_overlap(page)
            assert ov_final["overflowPx"] == 0, f"Desktop overflow after studio save: {ov_final['overflowPx']}px"
            radii_bad = audit_strict_radii(page)
            assert not radii_bad, f"Desktop workbench radius violations after studio sync: {radii_bad[:4]!r}"
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Desktop stage rendered blank after studio portrait upload"
            assert_zero_page_errors(telemetry, "M3_05")


def m3_06_rapid_theme_and_mode_sweep_updates_iphone_preview_and_persists(session: MuseSession) -> None:
    """Rapid dopamine swatch + Day/Night sweep updates iPhone Silhouette preview live, zero transition:all, and persists."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        dialog = open_appearance_sheet(page)
        capture_preview = _locate_appearance_preview_capturer(page, dialog)

        swatches = dialog.locator('button[aria-label^="主题色："]')
        assert swatches.count() == 8, (
            f"[M4 Contract Gap] Expected 8 swatches during rapid theme sweep, found {swatches.count()}"
        )

        # Rapidly sweep through swatches and capture Day snapshots
        peach_btn = wait_for_visible(dialog.locator('button[aria-label*="蜜桃"]'))
        sky_btn = wait_for_visible(dialog.locator('button[aria-label*="晴空"]'))
        taro_btn = wait_for_visible(dialog.locator('button[aria-label*="香芋"]'))
        mint_btn = first_visible(dialog.locator('button[aria-label*="薄荷"]'))
        berry_btn = first_visible(dialog.locator('button[aria-label*="莓果"]'))

        peach_btn.click()
        page.wait_for_timeout(90)
        img_peach_day = capture_preview()

        if berry_btn is not None:
            berry_btn.click()
            page.wait_for_timeout(60)
        sky_btn.click()
        page.wait_for_timeout(90)
        img_sky_day = capture_preview()

        if mint_btn is not None:
            mint_btn.click()
            page.wait_for_timeout(60)
        taro_btn.click()
        page.wait_for_timeout(90)

        # Toggle Night -> Day -> Night while sheet stays open
        dark_btn = wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^深色$")))
        light_btn = wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^浅色$")))
        dark_btn.click()
        page.wait_for_timeout(120)
        light_btn.click()
        page.wait_for_timeout(100)
        dark_btn.click()
        page.wait_for_timeout(140)
        img_taro_night = capture_preview()

        pal_diff = compute_roi_pixel_diff(img_peach_day, img_sky_day)
        assert pal_diff["mean_abs_diff"] >= 2.0 or pal_diff["changed_ratio"] >= 0.03, (
            f"iPhone Silhouette preview did not update across rapid palette sweep (peach vs sky): {pal_diff!r}"
        )
        mode_diff = compute_roi_pixel_diff(img_sky_day, img_taro_night)
        assert mode_diff["mean_abs_diff"] >= 10.0 or mode_diff["changed_ratio"] >= 0.15, (
            f"iPhone Silhouette preview did not reflect Day -> Night transition: {mode_diff!r}"
        )

        tr_all = audit_zero_transition_all(page)
        assert not tr_all, f"Detected forbidden `transition: all` on open AppearanceSheet: {tr_all[:4]!r}"
        close_top_dialog(page)

        # Reload and confirm final selection (`taro` + `night`) persisted
        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        reloaded = page.evaluate(
            "() => ({ palette: document.documentElement.getAttribute('data-palette'), theme: document.documentElement.getAttribute('data-theme') })"
        )
        assert reloaded["palette"] == "taro" and reloaded["theme"] == "night", (
            f"Final rapid-sweep selection (taro + night) did not persist across reload: {reloaded!r}"
        )
        assert_zero_page_errors(telemetry, "M3_06")


def m3_07_offline_demo_4beat_choreography_with_avatar_fsm(session: MuseSession) -> None:
    """Offline Demo 4-beat choreography (Beat 1 -> Beat 2 chip -> 1-Tap 记住 -> Beat 3 Dream -> Beat 4 recall) + FSM."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        require_avatar_state_v2(page, context_label="M3_07 Offline Demo 4-beat + FSM")

        demo_btn = wait_for_visible(
            page.locator('button[data-offline-demo-start="true"]'),
            timeout_ms=4000,
            failure_message="Offline Demo start button (`data-offline-demo-start='true'`) not visible",
        )
        demo_btn.click()

        # Poll FSM states during Beat 1 stream
        seen_states: set[str] = set()
        beat2 = page.locator('[data-offline-demo-beat="2"]')
        deadline = time.monotonic() + 10.0
        while time.monotonic() < deadline:
            st = get_avatar_state(page) or {}
            if st.get("fsmState"):
                seen_states.add(str(st["fsmState"]))
            if first_visible(beat2) is not None:
                break
            page.wait_for_timeout(40)

        wait_for_visible(beat2, timeout_ms=2000, failure_message="Offline Demo Beat 2 did not appear")
        main_text = page.locator("main").inner_text()
        assert "[mood:" not in main_text, "Raw `[mood:...]` choreography tags leaked into chat stream"
        assert "speaking" in seen_states or "thinking" in seen_states, (
            f"Avatar FSM never entered `speaking` or `thinking` during Offline Demo Beat 1: seen={seen_states!r}"
        )

        # Beat 2: click quick-reply chip (`我不吃香菜`) and 1-Tap `记住`
        chip = wait_for_visible(
            page.locator('button[data-offline-demo-chip="chip_diet"]'),
            timeout_ms=3000,
            failure_message="Beat 2 quick-reply chip `chip_diet` not visible",
        )
        chip.click()

        remember_btn = wait_for_visible(
            page.locator("main").get_by_role("button", name=re.compile(r"^记住$")),
            timeout_ms=6000,
            failure_message="1-Tap Hermes memory confirmation button (`记住`) did not appear after Beat 2 chip",
        )
        remember_btn.click()

        # Beat 3: trigger Dreaming consolidation
        dream_btn = wait_for_visible(
            page.locator('button[data-offline-demo-dream="true"]'),
            timeout_ms=5000,
            failure_message="Beat 3 Dreaming CTA (`data-offline-demo-dream='true'`) did not appear",
        )
        dream_btn.click()
        wait_for_visible(
            page.locator("main").get_by_text("睡醒短笺"),
            timeout_ms=6000,
            failure_message="Dream consolidation note (`睡醒短笺`) did not render",
        )

        # Beat 4: recall saved memory (`香菜`) and confirm FSM settles back cleanly to idle
        send_chat_message(page, "你还记得我不吃什么吗？")
        wait_for_visible(
            page.locator("main .items-start").filter(has_text="香菜").last,
            timeout_ms=6000,
            failure_message="Beat 4 offline recall reply did not reference remembered fact `香菜`",
        )
        page.wait_for_function(
            "() => window.__avatarState && !['thinking', 'speaking'].includes(window.__avatarState.fsmState)",
            timeout=4000,
            polling=40,
        )
        assert_zero_page_errors(telemetry, "M3_07")


def m3_08_video_loop_pool_thinking_crossfade_reduced_motion_and_clear(session: MuseSession) -> None:
    """P1 Video Loop Pool (`video_idle` + `video_thinking`) + `DelayedSSEServer` thinking + reduced-motion pause + clean clear."""
    with tempfile.TemporaryDirectory() as tmp:
        idle_clip = make_valid_webm_clip(
            Path(tmp) / "idle_loop.webm", color_rgb=(255, 130, 110), duration_sec=0.5
        )
        think_clip = make_valid_webm_clip(
            Path(tmp) / "thinking_loop.webm", color_rgb=(90, 165, 255), duration_sec=0.5
        )
        with DelayedSSEServer(
            hold_before_first_chunk=True,
            reply_chunks=["双视频循环池切换顺滑完成！"],
            chunk_delay_sec=0.08,
        ) as sse:
            with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
                require_avatar_state_v2(page, context_label="M3_08 P1 video pool + thinking + reduced motion")
                open_settings_and_configure_provider(page, base_url=sse.base_url)

                dialog = open_character_studio(page)
                avatar_tab = first_visible(
                    dialog.get_by_role("tab", name=re.compile("化身与互动"))
                ) or first_visible(
                    dialog.get_by_role("button", name=re.compile("化身与互动"))
                )
                if avatar_tab is not None:
                    avatar_tab.click()
                    page.wait_for_timeout(160)

                video_inputs = dialog.locator('input[type="file"][accept*="video"]')
                assert video_inputs.count() >= 4, (
                    f"[M4 Contract Gap] Expected 4 P1 Video Loop Pool inputs (`idle/thinking/speaking/happy`), "
                    f"found {video_inputs.count()}"
                )

                idle_input = dialog.locator('[data-video-loop-slot="idle"] input[type="file"]').first
                if idle_input.count() == 0:
                    idle_input = video_inputs.nth(0)
                think_input = dialog.locator('[data-video-loop-slot="thinking"] input[type="file"]').first
                if think_input.count() == 0:
                    think_input = video_inputs.nth(1)

                idle_input.set_input_files(str(idle_clip))
                page.wait_for_timeout(250)
                think_input.set_input_files(str(think_clip))
                page.wait_for_timeout(350)

                save_btn = first_visible(dialog.get_by_role("button", name=re.compile("保存并启用|保存")))
                if save_btn is not None:
                    save_btn.click()
                    page.wait_for_timeout(250)
                close_top_dialog(page)

                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        const slots = s && s.videoPool && Array.isArray(s.videoPool.boundSlots) ? s.videoPool.boundSlots : [];
                        return slots.includes('idle') && slots.includes('thinking');
                    }""",
                    timeout=4000,
                    polling=50,
                )
                png_idle, _ = stage_screenshot_with_box(page)
                assert is_png_non_blank(png_idle), "Stage rendered blank with `video_idle` clip active"

                # Trigger thinking via DelayedSSEServer -> verify thinking video slot activates without black frame
                send_chat_message(page, "请思考一下今天的安排")
                assert sse.wait_for_request(timeout=5.0), "Prompt did not reach DelayedSSEServer"
                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        return Boolean(s && s.fsmState === 'thinking');
                    }""",
                    timeout=3000,
                    polling=30,
                )
                page.wait_for_function(
                    "() => Boolean(window.__avatarState && window.__avatarState.videoPool && window.__avatarState.videoPool.activeSlot === 'thinking')",
                    timeout=2500,
                    polling=30,
                )
                think_st = get_avatar_state(page) or {}
                vp_state = think_st.get("videoPool") or {}
                stage_video_active = page.locator(".livephoto-stage").first.get_attribute("data-video-active")
                assert vp_state.get("activeSlot") == "thinking" and stage_video_active == "true", (
                    f"Expected P1 video pool to activate `thinking` slot with data-video-active='true', "
                    f"got videoPool={vp_state!r}, data-video-active={stage_video_active!r}"
                )
                png_think, _ = stage_screenshot_with_box(page)
                assert is_png_non_blank(png_think), "Stage froze black during idle -> thinking video crossfade"

                # Reduced motion pauses/falls back cleanly
                page.emulate_media(reduced_motion="reduce")
                page.wait_for_timeout(350)
                rm_ok = page.evaluate(
                    """() => {
                        const stage = document.querySelector('.livephoto-stage');
                        const vids = Array.from(document.querySelectorAll('section[aria-label="角色具身舞台"] video'));
                        const allPaused = vids.every((v) => v.paused);
                        const videoInactive = Boolean(stage) && stage.getAttribute('data-video-active') !== 'true';
                        return { allPaused, videoInactive, videoCount: vids.length };
                    }"""
                )
                assert rm_ok["allPaused"] and rm_ok["videoInactive"], (
                    f"P1 video loop continued playing under `prefers-reduced-motion: reduce`: {rm_ok!r}"
                )
                png_rm, _ = stage_screenshot_with_box(page)
                assert is_png_non_blank(png_rm), "Stage went blank under reduced-motion video pause"

                page.emulate_media(reduced_motion="no-preference")
                sse.release()
                wait_for_visible(page.get_by_text("双视频循环池切换顺滑完成"), timeout_ms=6000)

                # Clear both bound video slots and confirm clean return to P0 WebGL2/Canvas2D
                dialog = open_character_studio(page)
                avatar_tab = first_visible(
                    dialog.get_by_role("tab", name=re.compile("化身与互动"))
                ) or first_visible(
                    dialog.get_by_role("button", name=re.compile("化身与互动"))
                )
                if avatar_tab is not None:
                    avatar_tab.click()
                    page.wait_for_timeout(150)

                for slot_name in ("idle", "thinking"):
                    clr = first_visible(
                        dialog.locator(
                            f'[data-video-loop-slot="{slot_name}"] button[aria-label*="清除"], '
                            f'[data-video-loop-slot="{slot_name}"] button:has-text("清除"), '
                            f'[data-video-loop-slot="{slot_name}"] button:has-text("移除")'
                        )
                    ) or first_visible(dialog.get_by_role("button", name=re.compile("清除|移除")))
                    assert clr is not None, f"Could not find clear button for bound video slot `{slot_name}`"
                    clr.click()
                    page.wait_for_timeout(200)
                close_top_dialog(page)

                page.wait_for_function(
                    """() => {
                        const s = window.__avatarState;
                        const slots = s && s.videoPool && Array.isArray(s.videoPool.boundSlots) ? s.videoPool.boundSlots : [];
                        return !slots.includes('idle') && !slots.includes('thinking');
                    }""",
                    timeout=3500,
                    polling=50,
                )
                final_st = get_avatar_state(page) or {}
                assert final_st.get("renderer") in ("webgl2", "canvas2d"), (
                    f"Expected P0 renderer after clearing video pool, got {final_st.get('renderer')!r}"
                )
                png_p0, _ = stage_screenshot_with_box(page)
                assert is_png_non_blank(png_p0), "Stage rendered blank after clearing P1 video loops"
                assert_zero_page_errors(telemetry, "M3_08")


# ===========================================================================
# Registered Tier 3 Test Suite (8 Cases)
# ===========================================================================

CASES: list[MuseTestCase] = [
    MuseTestCase("M3_01", 3, "Combinations", "Custom offset portrait PNG + auto palette WCAG AA + live blinking diff", m3_01_custom_portrait_auto_palette_aa_and_live_blink),
    MuseTestCase("M3_02", 3, "Combinations", "Night mode (#161318) + 说晚安 -> sleepy avatar + ComposerPet Zzz sync", m3_02_night_mode_goodnight_sleepy_avatar_and_pet_sync),
    MuseTestCase("M3_03", 3, "Combinations", "Quote-reply strip + ComposerPet clearance + send hop & banner clear", m3_03_quote_reply_banner_pet_clearance_and_send_hop),
    MuseTestCase("M3_04", 3, "Combinations", "Mobile 390x844 stage size sweep (小/中/大) + Pomodoro awaiting_review zero collision", m3_04_mobile_stage_size_sweep_with_pomodoro_review_overlay),
    MuseTestCase("M3_05", 3, "Combinations", "Desktop 1440x900 cream workbench + 5-slot CharacterStudio sweep & upload sync", m3_05_desktop_workbench_and_5_slot_character_studio_sync),
    MuseTestCase("M3_06", 3, "Combinations", "Rapid dopamine swatch & Day/Night sweep + iPhone preview diff + reload persist", m3_06_rapid_theme_and_mode_sweep_updates_iphone_preview_and_persists),
    MuseTestCase("M3_07", 3, "Combinations", "Offline Demo 4-beat choreography + live Avatar FSM transitions & recall", m3_07_offline_demo_4beat_choreography_with_avatar_fsm),
    MuseTestCase("M3_08", 3, "Combinations", "P1 Video Loop Pool (idle+thinking) + DelayedSSE thinking + reduced-motion & clear", m3_08_video_loop_pool_thinking_crossfade_reduced_motion_and_clear),
]
