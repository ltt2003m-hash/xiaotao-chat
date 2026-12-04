"""Tier 2 — Boundaries, Design Craft, Resilience & Safety (25 Opaque-Box Cases: M2_01 – M2_25).

Covers all 5 core boundary areas:
- Area 1 (M2_01–M2_05): Craft contracts across all 8 palettes & surfaces (WCAG AA Day/Night, strict radii, zero transition:all, bright pastel auto palette AA)
- Area 2 (M2_06–M2_10): Responsive 0px overflow & collision (320x700, 390x844 Pomodoro review, 1440x900/1024x768, long unbroken text, mobile header a11y + <500 KiB bundle budget)
- Area 3 (M2_11–M2_15): Accessibility & interaction stress (reduced-motion CSS <=5ms, reduced-motion avatar/particles/video freeze, Escape & outside-click dismiss, ComposerPet toggle persistence, 8x rapid tap stress throttling)
- Area 4 (M2_16–M2_20): Media resilience & fallbacks (corrupt image, corrupt video loop, tiny solid mascot clamped rig, closed-eye smiling portrait, simulated webglcontextlost)
- Area 5 (M2_21–M2_25): Barge-in stop, empty input & crisis guardrail precedence (mid-thinking <=250ms stop, mid-speaking mouth zero & no trailing tokens, whitespace no-op, crisis 12356/400-161-9995 + 0 LLM + 0 particles + no hop, crisis preempts active headpat/offline demo)
"""

from __future__ import annotations

import math
import re
import tempfile
import time
from pathlib import Path

from .harness import (
    DESKTOP_VIEWPORT,
    MOBILE_VIEWPORT,
    REPO_ROOT,
    SMALL_MOBILE_VIEWPORT,
    TABLET_VIEWPORT,
    DelayedSSEServer,
    MuseSession,
    MuseTestCase,
    assert_zero_page_errors,
    audit_bundle_budget,
    audit_overflow_and_stage_overlap,
    audit_reduced_motion,
    audit_strict_radii,
    audit_wcag_aa_ctas,
    audit_zero_transition_all,
    close_top_dialog,
    compute_roi_pixel_diff,
    first_visible,
    get_avatar_state,
    is_png_non_blank,
    make_corrupt_image_file,
    make_corrupt_video_file,
    make_synthetic_portrait_png,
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


def _measure_stop_button_latency_ms(page) -> float:
    """Click `button[aria-label='立即停止回复']` and measure in-browser MutationObserver removal latency (ms)."""
    latency = page.evaluate(
        """() => new Promise((resolve, reject) => {
            const btn = document.querySelector('button[aria-label="立即停止回复"]');
            if (!btn) {
                reject(new Error('Stop button not found when measuring barge-in latency'));
                return;
            }
            const t0 = performance.now();
            const obs = new MutationObserver(() => {
                if (!document.querySelector('button[aria-label="立即停止回复"]')) {
                    obs.disconnect();
                    resolve(performance.now() - t0);
                }
            });
            obs.observe(document.body, { childList: true, subtree: true, attributes: true });
            btn.click();
            if (!document.querySelector('button[aria-label="立即停止回复"]')) {
                obs.disconnect();
                resolve(performance.now() - t0);
                return;
            }
            setTimeout(() => {
                obs.disconnect();
                resolve(performance.now() - t0);
            }, 2500);
        })"""
    )
    return float(latency)


def _assert_all_numeric_finite(state: dict, label: str) -> None:
    """Recursively ensure every numeric value in `window.__avatarState` is finite (no NaN/Infinity)."""
    def walk(val, path: str) -> None:
        if isinstance(val, bool):
            return
        if isinstance(val, (int, float)):
            assert math.isfinite(val), f"[{label}] Non-finite numeric telemetry at `{path}`: {val!r}"
        elif isinstance(val, dict):
            for k, v in val.items():
                walk(v, f"{path}.{k}")
        elif isinstance(val, list):
            for idx, v in enumerate(val):
                walk(v, f"{path}[{idx}]")

    walk(state, "window.__avatarState")


# ===========================================================================
# Area 1 — Craft Contracts Across All 8 Palettes & Surfaces (M2_01 – M2_05)
# ===========================================================================

def m2_01_wcag_aa_all_8_palettes_day(session: MuseSession) -> None:
    """All 8 palettes in Day mode satisfy WCAG 2.1 AA (`>= 4.5:1`) on solid primary/danger CTAs."""
    with open_app(session, viewport=DESKTOP_VIEWPORT, color_scheme="light") as (page, telemetry):
        dialog = open_appearance_sheet(page)
        swatches = dialog.locator('button[aria-label^="主题色："]')
        count = swatches.count()
        assert count == 8, f"[M3/M4 Contract Gap] Expected 8 swatches for Day AA sweep, found {count}"

        failures: list[str] = []
        for idx in range(count):
            label = swatches.nth(idx).get_attribute("aria-label") or f"#{idx}"
            swatches.nth(idx).click()
            page.wait_for_timeout(70)
            res = audit_wcag_aa_ctas(page)
            assert res["checked"] >= 2, f"WCAG audit checked too few items on {label}: {res!r}"
            if res["violations"]:
                failures.append(f"{label} ({res['palette']}/day): {res['violations']}")

        close_top_dialog(page)
        assert not failures, "WCAG 2.1 AA (<4.5:1) failures in Day mode:\n" + "\n".join(failures)
        assert_zero_page_errors(telemetry, "M2_01")


def m2_02_wcag_aa_all_8_palettes_night(session: MuseSession) -> None:
    """All 8 palettes in Night mode satisfy WCAG 2.1 AA (`>= 4.5:1`) on solid primary/danger CTAs."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        dialog = open_appearance_sheet(page)
        wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^深色$"))).click()
        page.wait_for_timeout(140)
        assert page.evaluate("() => document.documentElement.getAttribute('data-theme')") == "night"

        swatches = dialog.locator('button[aria-label^="主题色："]')
        count = swatches.count()
        assert count == 8, f"[M3/M4 Contract Gap] Expected 8 swatches for Night AA sweep, found {count}"

        failures: list[str] = []
        for idx in range(count):
            label = swatches.nth(idx).get_attribute("aria-label") or f"#{idx}"
            swatches.nth(idx).click()
            page.wait_for_timeout(70)
            res = audit_wcag_aa_ctas(page)
            assert res["checked"] >= 2, f"WCAG audit checked too few items on {label}: {res!r}"
            if res["violations"]:
                failures.append(f"{label} ({res['palette']}/night): {res['violations']}")

        close_top_dialog(page)
        assert not failures, "WCAG 2.1 AA (<4.5:1) failures in Night mode:\n" + "\n".join(failures)
        assert_zero_page_errors(telemetry, "M2_02")


def m2_03_strict_4_tier_radii_across_shell_and_muse_sheets(session: MuseSession) -> None:
    """Every surfaced element across Shell + Appearance + SideSheet + CharacterStudio + InteractMenu obeys strict radii."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        surfaces: list[tuple[str, list]] = []

        # 1. Main Shell
        surfaces.append(("main_shell", audit_strict_radii(page)))

        # 2. InteractMenu
        open_interact_menu(page)
        surfaces.append(("interact_menu", audit_strict_radii(page)))
        page.keyboard.press("Escape")
        page.wait_for_timeout(120)

        # 3. AppearanceSheet
        open_appearance_sheet(page)
        surfaces.append(("appearance_sheet", audit_strict_radii(page)))
        close_top_dialog(page)

        # 4. SideSheet
        open_side_sheet(page)
        surfaces.append(("side_sheet", audit_strict_radii(page)))
        close_top_dialog(page)

        # 5. CharacterStudioDrawer
        open_character_studio(page)
        surfaces.append(("character_studio", audit_strict_radii(page)))
        close_top_dialog(page)

        bad = {name: v[:5] for name, v in surfaces if v}
        assert not bad, f"Strict 4-tier border-radius violations (`{{0,6,10,16,24}}px` + pill/circle): {bad!r}"
        assert_zero_page_errors(telemetry, "M2_03")


def m2_04_zero_transition_all_across_shell_and_muse_sheets(session: MuseSession) -> None:
    """Zero `transition: all` / `transition-property: all` rules or computed styles across Shell and Muse sheets."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        violations: dict[str, list[str]] = {}

        v_shell = audit_zero_transition_all(page)
        if v_shell:
            violations["main_shell"] = v_shell[:6]

        for name, opener in (
            ("appearance_sheet", open_appearance_sheet),
            ("side_sheet", open_side_sheet),
            ("character_studio", open_character_studio),
        ):
            opener(page)
            v = audit_zero_transition_all(page)
            if v:
                violations[name] = v[:6]
            close_top_dialog(page)

        assert not violations, f"Forbidden `transition: all` detected: {violations!r}"
        assert_zero_page_errors(telemetry, "M2_04")


def m2_05_bright_pastel_portrait_auto_palette_wcag_aa(session: MuseSession) -> None:
    """Uploading an ultra-bright pastel portrait with `auto` palette still enforces WCAG 2.1 AA in Day & Night."""
    with tempfile.TemporaryDirectory() as tmp:
        pastel_path = make_synthetic_portrait_png(
            Path(tmp) / "bright_pastel.png",
            width=384,
            height=384,
            bright_pastel=True,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            assert stage_input.count() > 0, "Stage quick photo upload input not found"
            stage_input.set_input_files(str(pastel_path))
            page.wait_for_timeout(450)

            dialog = open_appearance_sheet(page)
            auto_btn = first_visible(dialog.locator('button[aria-label*="角色取色"], button[aria-label*="auto" i]'))
            assert auto_btn is not None, "`auto` (`角色取色`) palette swatch not found in AppearanceSheet"
            assert auto_btn.is_enabled(), (
                "[M3/M4 Defect] `auto` (`角色取色`) palette swatch is disabled after portrait upload "
                "(auto-palette extraction deadlock prevents selecting `auto`)"
            )
            auto_btn.click()
            page.wait_for_timeout(250)
            assert page.evaluate("() => document.documentElement.getAttribute('data-palette')") == "auto"

            # Check Day WCAG AA
            day_res = audit_wcag_aa_ctas(page)
            assert not day_res["violations"], (
                f"Bright pastel portrait + `auto` palette violated Day WCAG AA: {day_res!r}"
            )

            # Check Night WCAG AA
            wait_for_visible(dialog.get_by_role("button", name=re.compile(r"^深色$"))).click()
            page.wait_for_timeout(200)
            night_res = audit_wcag_aa_ctas(page)
            close_top_dialog(page)
            assert not night_res["violations"], (
                f"Bright pastel portrait + `auto` palette violated Night WCAG AA: {night_res!r}"
            )
            assert_zero_page_errors(telemetry, "M2_05")


# ===========================================================================
# Area 2 — Responsive Overflow, Collision, Long Text & Bundle Budget (M2_06 – M2_10)
# ===========================================================================

def m2_06_zero_overflow_at_320x700(session: MuseSession) -> None:
    """Narrow `320×700` mobile viewport maintains `0px` horizontal overflow across shell and sheets."""
    with open_app(session, viewport=SMALL_MOBILE_VIEWPORT) as (page, telemetry):
        res = audit_overflow_and_stage_overlap(page)
        assert res["overflowPx"] == 0, f"320x700 main shell horizontal overflow: {res['overflowPx']}px"

        open_appearance_sheet(page)
        res_app = audit_overflow_and_stage_overlap(page)
        close_top_dialog(page)
        assert res_app["overflowPx"] == 0, f"320x700 AppearanceSheet horizontal overflow: {res_app['overflowPx']}px"

        open_side_sheet(page)
        res_side = audit_overflow_and_stage_overlap(page)
        close_top_dialog(page)
        assert res_side["overflowPx"] == 0, f"320x700 SideSheet horizontal overflow: {res_side['overflowPx']}px"
        assert_zero_page_errors(telemetry, "M2_06")


def m2_07_zero_overflow_and_zero_pomodoro_stage_collision_at_390x844(session: MuseSession) -> None:
    """`390×844` with active Pomodoro `awaiting_review` has `0px` overflow and zero stage overlay collisions."""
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

        res = audit_overflow_and_stage_overlap(page)
        assert res["overflowPx"] == 0, f"390x844 Pomodoro review horizontal overflow: {res['overflowPx']}px"
        assert res["overlayCount"] >= 1, f"Expected active stage overlay card during Pomodoro review, got {res!r}"
        assert not res["collisions"], f"Stage overlay collided with stage controls on 390x844: {res['collisions']!r}"
        assert_zero_page_errors(telemetry, "M2_07")


def m2_08_zero_overflow_at_desktop_1440_and_tablet_1024(session: MuseSession) -> None:
    """Both `1440×900` desktop and `1024×768` compact desktop render with `0px` overflow and visible stage/composer."""
    for label, vp in (("1440x900", DESKTOP_VIEWPORT), ("1024x768", TABLET_VIEWPORT)):
        with open_app(session, viewport=vp) as (page, telemetry):
            res = audit_overflow_and_stage_overlap(page)
            assert res["overflowPx"] == 0, f"[{label}] Horizontal overflow: {res['overflowPx']}px"
            wait_for_visible(page.locator(".stage-canvas-host canvas"), timeout_ms=3000)
            wait_for_visible(page.locator('textarea[aria-label="输入消息"]'), timeout_ms=3000)
            assert_zero_page_errors(telemetry, f"M2_08_{label}")


def m2_09_long_unbroken_text_wraps_with_zero_overflow(session: MuseSession) -> None:
    """120-char unbroken URL/token message wraps cleanly inside mobile chat bubble with `0px` overflow."""
    with DelayedSSEServer(
        hold_before_first_chunk=False,
        chunk_delay_sec=0.04,
        reply_chunks=["收到啦，长链接：" + "https://muse-example.invalid/" + ("x" * 95)],
    ) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            open_settings_and_configure_provider(page, base_url=sse.base_url)
            long_msg = "https://example.com/" + ("a" * 105)
            send_chat_message(page, long_msg)
            wait_for_visible(
                page.get_by_text("收到啦，长链接"),
                timeout_ms=6000,
                failure_message="Long reply bubble did not render",
            )
            page.wait_for_timeout(150)
            res = audit_overflow_and_stage_overlap(page)
            assert res["overflowPx"] == 0, (
                f"Long unbroken user/assistant text caused horizontal overflow: {res['overflowPx']}px"
            )
            assert_zero_page_errors(telemetry, "M2_09")


def m2_10_mobile_header_a11y_names_and_bundle_budget(session: MuseSession) -> None:
    """Every visible mobile `<header> button` has an accessible name, and `dist/` obeys `<500 KiB` + `>=4` chunks + SW."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        missing_names = page.evaluate(
            """() => {
                const bad = [];
                for (const btn of document.querySelectorAll('header button')) {
                    const r = btn.getBoundingClientRect();
                    if (r.width < 2 || r.height < 2) continue;
                    const cs = getComputedStyle(btn);
                    if (cs.display === 'none' || cs.visibility === 'hidden') continue;
                    const name = (
                        btn.getAttribute('aria-label') ||
                        btn.getAttribute('title') ||
                        (btn.innerText || '').trim()
                    );
                    if (!name) bad.push(btn.outerHTML.slice(0, 120));
                }
                return bad;
            }"""
        )
        assert not missing_names, f"Visible mobile header buttons missing accessible names: {missing_names!r}"
        assert_zero_page_errors(telemetry, "M2_10")

    budget = audit_bundle_budget(REPO_ROOT)
    assert budget["ok"], f"Production bundle/SW budget failed: {budget!r}"


# ===========================================================================
# Area 3 — Reduced Motion, Dismiss, Pet Toggle & Stress (M2_11 – M2_15)
# ===========================================================================

def m2_11_reduced_motion_css_durations_le_5ms(session: MuseSession) -> None:
    """`prefers-reduced-motion: reduce` clamps transitions & animations on interactive/pet classes to `<= 5ms`."""
    with open_app(session, viewport=MOBILE_VIEWPORT, reduced_motion="reduce") as (page, telemetry):
        shell_violations = audit_reduced_motion(page)
        assert not shell_violations, f"Reduced-motion CSS violations on main shell: {shell_violations[:6]!r}"

        open_appearance_sheet(page)
        sheet_violations = audit_reduced_motion(page)
        close_top_dialog(page)
        assert not sheet_violations, f"Reduced-motion CSS violations in AppearanceSheet: {sheet_violations[:6]!r}"
        assert_zero_page_errors(telemetry, "M2_11")


def m2_12_reduced_motion_pauses_avatar_particles_and_video(session: MuseSession) -> None:
    """`prefers-reduced-motion: reduce` freezes autonomous avatar motion, spawns `0` particles, and keeps video paused."""
    with open_app(session, viewport=DESKTOP_VIEWPORT, reduced_motion="reduce") as (page, telemetry):
        state = require_avatar_state_v2(page, context_label="M2_12 reduced-motion avatar pause")
        page.wait_for_timeout(450)
        frame_a, _ = stage_screenshot_with_box(page)
        page.wait_for_timeout(1100)
        frame_b, _ = stage_screenshot_with_box(page)

        after = get_avatar_state(page) or {}
        diff = compute_roi_pixel_diff(frame_a, frame_b)
        assert diff["mean_abs_diff"] <= 1.5, (
            f"Avatar continued animating under `prefers-reduced-motion: reduce`: diff={diff!r}, state={after!r}"
        )
        assert float(after.get("blinkL") or 0) <= 0.02 and float(after.get("blinkR") or 0) <= 0.02, (
            f"Autonomous blink fired under reduced-motion: state={after!r}"
        )
        assert (after.get("videoPool") or {}).get("activeSlot") is None, (
            f"Video loop remained active under reduced-motion: {after.get('videoPool')!r}"
        )

        # Clicking pet and InteractMenu must spawn strictly 0 `.fx-particle`s
        pet = first_visible(page.locator("button.pet"))
        if pet is not None:
            pet.click()
            page.wait_for_timeout(50)
            assert page.locator(".fx-layer .fx-particle").count() == 0, (
                "ComposerPet spawned `.fx-particle` elements despite `prefers-reduced-motion: reduce`"
            )

        menu = open_interact_menu(page)
        wait_for_visible(menu.get_by_role("menuitem", name=re.compile("比个心"))).click()
        page.wait_for_timeout(80)
        assert page.locator(".fx-layer .fx-particle").count() == 0, (
            "InteractMenu `比个心` spawned `.fx-particle` elements despite `prefers-reduced-motion: reduce`"
        )
        assert_zero_page_errors(telemetry, "M2_12")


def m2_13_escape_and_outside_click_dismiss_all_overlays(session: MuseSession) -> None:
    """`Escape` and outside-click cleanly dismiss InteractMenu, Vision popover, Appearance, SideSheet, CharacterStudio."""
    def _wait_hidden(page, selector: str, label: str, timeout_sec: float = 1.5) -> None:
        deadline = time.monotonic() + timeout_sec
        while time.monotonic() < deadline:
            if first_visible(page.locator(selector)) is None:
                return
            page.wait_for_timeout(50)
        raise AssertionError(f"{label} did not close within {timeout_sec:.1f}s")

    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        # 1. InteractMenu -> Escape
        open_interact_menu(page)
        page.keyboard.press("Escape")
        _wait_hidden(page, '[role="menu"][aria-label="互动小动作"]', "InteractMenu on Escape")

        # 2. InteractMenu -> outside click
        open_interact_menu(page)
        page.locator("header h1").click(force=True)
        _wait_hidden(page, '[role="menu"][aria-label="互动小动作"]', "InteractMenu on outside click")

        # 3. Vision popover -> Escape
        vision_btn = wait_for_visible(page.locator('button[aria-label="给 TA 看画面"]'))
        vision_btn.click()
        wait_for_visible(page.locator('[role="dialog"][aria-label="图片与屏幕视觉入口"]'), timeout_ms=2000)
        page.keyboard.press("Escape")
        _wait_hidden(page, '[role="dialog"][aria-label="图片与屏幕视觉入口"]', "Vision popover on Escape")

        # 4. AppearanceSheet, SideSheet, CharacterStudioDrawer -> Escape
        for name, opener in (
            ("AppearanceSheet", open_appearance_sheet),
            ("SideSheet", open_side_sheet),
            ("CharacterStudioDrawer", open_character_studio),
        ):
            opener(page)
            page.keyboard.press("Escape")
            _wait_hidden(page, '[role="dialog"]', f"{name} on Escape", timeout_sec=2.5)
            page.wait_for_timeout(120)

        assert_zero_page_errors(telemetry, "M2_13")


def m2_14_composer_pet_toggle_off_on_persistence(session: MuseSession) -> None:
    """Toggling `ComposerPet` OFF and back ON in `AppearanceSheet` persists cleanly across reload."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        wait_for_visible(page.locator("button.pet"), timeout_ms=2500)

        # Turn OFF
        dialog = open_appearance_sheet(page)
        pet_switch = first_visible(
            dialog.get_by_role("switch", name=re.compile("输入框.*小(分身|宠)|小宠|小分身"))
        )
        if pet_switch is None:
            pet_switch = dialog.locator('button[role="switch"]').first
        assert pet_switch.get_attribute("aria-checked") == "true", "Expected pet switch initially ON"
        pet_switch.click()
        page.wait_for_timeout(150)
        assert pet_switch.get_attribute("aria-checked") == "false"
        close_top_dialog(page)
        assert first_visible(page.locator("button.pet")) is None, "ComposerPet still visible after toggling OFF"

        # Reload -> stays OFF
        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator('section[aria-label="角色具身舞台"]'))
        assert first_visible(page.locator("button.pet")) is None, "ComposerPet OFF preference did not persist on reload"

        # Turn back ON
        dialog = open_appearance_sheet(page)
        pet_switch = first_visible(
            dialog.get_by_role("switch", name=re.compile("输入框.*小(分身|宠)|小宠|小分身"))
        ) or dialog.locator('button[role="switch"]').first
        pet_switch.click()
        page.wait_for_timeout(150)
        assert pet_switch.get_attribute("aria-checked") == "true"
        close_top_dialog(page)
        wait_for_visible(page.locator("button.pet"), timeout_ms=2000)

        # Reload -> stays ON
        page.reload(wait_until="domcontentloaded")
        wait_for_visible(page.locator("button.pet"), timeout_ms=3000)
        assert_zero_page_errors(telemetry, "M2_14")


def m2_15_rapid_8x_headpat_tap_stress_throttling(session: MuseSession) -> None:
    """8 rapid consecutive taps/headpats stay throttled (<=12 particles), finite telemetry, 0 page errors."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        host = wait_for_visible(page.locator(".stage-canvas-host"))
        hbox = host.bounding_box()
        assert hbox is not None
        pet = wait_for_visible(page.locator("button.pet"))

        max_particles = 0
        for idx in range(8):
            if idx % 2 == 0:
                page.mouse.click(hbox["x"] + hbox["width"] * 0.50, hbox["y"] + hbox["height"] * 0.25)
            else:
                pet.click()
            page.wait_for_timeout(45)
            cnt = page.locator(".fx-layer .fx-particle").count()
            if cnt > max_particles:
                max_particles = cnt

        assert max_particles <= 12, (
            f"Rapid 8x headpat/pet tap stress exceeded 12-particle throttling cap: peak={max_particles}"
        )

        # Wait for particles to clean up and verify avatar telemetry remains finite
        page.wait_for_timeout(1100)
        assert page.locator(".fx-layer .fx-particle").count() == 0, "Particles leaked after rapid stress clicks"
        state = get_avatar_state(page)
        if state is not None:
            _assert_all_numeric_finite(state, "M2_15")
        assert_zero_page_errors(telemetry, "M2_15")


# ===========================================================================
# Area 4 — Media Resilience, Non-Human/Closed-Eye Portraits & WebGL Loss (M2_16 – M2_20)
# ===========================================================================

def m2_16_corrupt_image_portrait_upload_graceful_fallback(session: MuseSession) -> None:
    """Uploading corrupt bytes as `.png` rejects cleanly without crashing or blanking the active portrait."""
    with tempfile.TemporaryDirectory() as tmp:
        corrupt_path = make_corrupt_image_file(Path(tmp) / "corrupt.png")
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            # Allow expected image decode error logs if browser logs them, but zero uncaught pageerror
            telemetry.allow_console_substrings.append("decode")
            before_png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(before_png), "Baseline stage blank before corrupt upload"

            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            assert stage_input.count() > 0, "Stage quick photo upload input not found"
            stage_input.set_input_files(str(corrupt_path))
            page.wait_for_timeout(600)

            after_png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(after_png), "Stage went blank/black after corrupt image upload"
            assert_zero_page_errors(telemetry, "M2_16")


def m2_17_corrupt_video_loop_upload_graceful_fallback(session: MuseSession) -> None:
    """Uploading corrupt bytes to a P1 Video Loop slot falls back cleanly to P0 canvas with zero black freeze."""
    with tempfile.TemporaryDirectory() as tmp:
        corrupt_vid = make_corrupt_video_file(Path(tmp) / "broken_idle.webm")
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M2_17 corrupt video loop fallback")
            dialog = open_character_studio(page)

            avatar_tab = first_visible(
                dialog.get_by_role("tab", name=re.compile("化身与互动"))
            ) or first_visible(
                dialog.get_by_role("button", name=re.compile("化身与互动"))
            )
            if avatar_tab is not None:
                avatar_tab.click()
                page.wait_for_timeout(150)

            vid_input = dialog.locator('input[type="file"][accept*="video"]').first
            assert vid_input.count() > 0, (
                "[M4 Contract Gap] Video Loop Pool file input (`input[type='file'][accept*='video']`) not found"
            )
            vid_input.set_input_files(str(corrupt_vid))
            page.wait_for_timeout(450)
            close_top_dialog(page)
            page.wait_for_timeout(650)

            stage_video_attr = page.locator(".livephoto-stage").first.get_attribute("data-video-active")
            state = get_avatar_state(page) or {}
            assert stage_video_attr in (None, "false"), (
                f"Corrupt video left `data-video-active={stage_video_attr!r}` stuck true"
            )
            assert state.get("renderer") in ("webgl2", "canvas2d"), (
                f"Expected fallback to P0 renderer ('webgl2'|'canvas2d'), got {state.get('renderer')!r}"
            )
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Stage froze black after corrupt video upload"
            assert not telemetry.page_errors, f"Uncaught pageerror on corrupt video upload: {telemetry.page_errors!r}"


def m2_18_tiny_non_human_mascot_portrait_clamps_facerig(session: MuseSession) -> None:
    """Uploading a tiny 64x64 non-human geometric mascot keeps finite clamped `faceRig` in `[0.1, 0.9]`."""
    with tempfile.TemporaryDirectory() as tmp:
        mascot_path = make_synthetic_portrait_png(
            Path(tmp) / "tiny_mascot.png",
            width=64,
            height=64,
            solid_mascot=True,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M2_18 tiny mascot faceRig clamp")
            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            stage_input.set_input_files(str(mascot_path))
            page.wait_for_timeout(650)

            state = get_avatar_state(page) or {}
            _assert_all_numeric_finite(state, "M2_18")
            rig = state.get("faceRig") or {}
            for pt_name in ("leftEye", "rightEye", "mouth", "neck"):
                pt = rig.get(pt_name) or {}
                x = float(pt.get("x", -1))
                y = float(pt.get("y", -1))
                assert 0.1 <= x <= 0.9 and 0.1 <= y <= 0.9, (
                    f"faceRig.{pt_name} out of clamped [0.1, 0.9] bounds on tiny mascot: {pt!r}"
                )
            scale = float(rig.get("faceScale", 0))
            assert 0.45 <= scale <= 2.2, f"faceRig.faceScale out of [0.45, 2.2] bounds: {scale}"

            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Stage rendered blank on tiny mascot portrait"
            assert_zero_page_errors(telemetry, "M2_18")


def m2_19_closed_eye_smiling_portrait_stays_healthy(session: MuseSession) -> None:
    """Uploading a closed-eye `^ ^` smiling portrait keeps finite telemetry, valid eye hint, and healthy rendering."""
    with tempfile.TemporaryDirectory() as tmp:
        closed_path = make_synthetic_portrait_png(
            Path(tmp) / "closed_smile.png",
            width=384,
            height=384,
            eye_y_ratio=0.44,
            iod_ratio=0.22,
            closed_eyes=True,
        )
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M2_19 closed-eye smiling portrait")
            stage_input = page.locator('section[aria-label="角色具身舞台"] input[type="file"][accept*="image"]').first
            stage_input.set_input_files(str(closed_path))
            page.wait_for_timeout(700)

            st1 = get_avatar_state(page) or {}
            _assert_all_numeric_finite(st1, "M2_19")
            rig = st1.get("faceRig") or {}
            hint = rig.get("eyeOpennessHint")
            if hint is not None:
                assert hint in ("closed", "open", "unknown"), f"Invalid eyeOpennessHint: {hint!r}"

            page.wait_for_timeout(400)
            st2 = get_avatar_state(page) or {}
            assert int(st2.get("frameCount") or 0) > int(st1.get("frameCount") or 0), (
                f"Avatar render loop stalled on closed-eye portrait: {st1.get('frameCount')} -> {st2.get('frameCount')}"
            )
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Stage rendered blank on closed-eye portrait"
            assert_zero_page_errors(telemetry, "M2_19")


def m2_20_simulated_webgl_context_lost_graceful_fallback(session: MuseSession) -> None:
    """Simulated `webglcontextlost` event is handled (`defaultPrevented`) and activates static or Canvas2D fallback."""
    with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
        canvas = wait_for_visible(page.locator(".stage-canvas-host canvas"))
        default_prevented = canvas.evaluate(
            """(el) => {
                const ev = new Event('webglcontextlost', { cancelable: true });
                el.dispatchEvent(ev);
                return Boolean(ev.defaultPrevented);
            }"""
        )
        assert default_prevented is True, (
            "Stage canvas did not call `preventDefault()` on cancelable `webglcontextlost` event"
        )
        page.wait_for_timeout(350)

        fallback_img = first_visible(page.locator('img[alt="角色静态头像"]'))
        av_state = get_avatar_state(page) or {}
        stage_renderer = page.locator(".livephoto-stage").first.get_attribute("data-renderer") if page.locator(".livephoto-stage").count() > 0 else None
        canvas2d_active = av_state.get("renderer") == "canvas2d" or stage_renderer == "canvas2d"

        assert fallback_img is not None or canvas2d_active, (
            "After `webglcontextlost`, neither static portrait fallback (`img[alt='角色静态头像']`) "
            f"nor Canvas2D fallback activated (renderer={av_state.get('renderer')!r}, data-renderer={stage_renderer!r})"
        )
        if fallback_img is not None:
            png = fallback_img.screenshot(type="png")
            assert is_png_non_blank(png), "Static fallback image after webglcontextlost is blank"
        else:
            png, _ = stage_screenshot_with_box(page)
            assert is_png_non_blank(png), "Canvas2D fallback after webglcontextlost rendered blank"

        assert not telemetry.page_errors, f"Uncaught pageerror after webglcontextlost: {telemetry.page_errors!r}"


# ===========================================================================
# Area 5 — Barge-In Stop, Empty Input & Crisis Precedence (M2_21 – M2_25)
# ===========================================================================

def m2_21_rapid_barge_in_stop_mid_thinking_le_250ms(session: MuseSession) -> None:
    """Clicking Stop mid-`thinking` aborts cleanly in `<= 250ms` and exits `thinking` FSM state."""
    with DelayedSSEServer(hold_before_first_chunk=True, reply_chunks=["MUST_NOT_ARRIVE"]) as sse:
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M2_21 mid-thinking barge-in")
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            send_chat_message(page, "请帮我写一篇很长的旅行攻略")
            assert sse.wait_for_request(timeout=5.0), "Prompt did not reach DelayedSSEServer"
            wait_for_visible(
                page.locator('button[aria-label="立即停止回复"]'),
                timeout_ms=3000,
                failure_message="Stop button (`立即停止回复`) not visible during thinking",
            )
            page.wait_for_function(
                "() => window.__avatarState && window.__avatarState.fsmState === 'thinking'",
                timeout=2500,
                polling=25,
            )

            stop_ms = _measure_stop_button_latency_ms(page)
            assert stop_ms <= 250.0, f"Mid-thinking barge-in Stop latency {stop_ms:.1f}ms exceeded 250ms SLA"

            page.wait_for_function(
                "() => window.__avatarState && window.__avatarState.fsmState !== 'thinking' && window.__avatarState.thinkingAura <= 0.15",
                timeout=600,
                polling=20,
            )
            sse.release()
            page.wait_for_timeout(450)
            assert page.locator("main").get_by_text("MUST_NOT_ARRIVE").count() == 0, (
                "Aborted thinking turn still rendered reply tokens after Stop!"
            )
            assert not telemetry.page_errors, f"Page error on mid-thinking Stop: {telemetry.page_errors!r}"


def m2_22_rapid_barge_in_stop_mid_speaking_zeroes_mouth_no_trailing_tokens(session: MuseSession) -> None:
    """Clicking Stop mid-`speaking` halts stream in `<= 250ms`, zeroes mouth, and blocks trailing chunks."""
    with DelayedSSEServer(
        hold_before_first_chunk=False,
        chunk_delay_sec=0.28,
        reply_chunks=["第一段开始回应，", "第二段继续输出，", "FINAL_CHUNK_MUST_NOT_APPEAR"],
    ) as sse:
        with open_app(session, viewport=DESKTOP_VIEWPORT) as (page, telemetry):
            require_avatar_state_v2(page, context_label="M2_22 mid-speaking barge-in")
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            send_chat_message(page, "给我念一段长故事")
            wait_for_visible(
                page.get_by_text("第一段开始回应"),
                timeout_ms=4000,
                failure_message="First SSE chunk did not stream into chat",
            )
            wait_for_visible(page.locator('button[aria-label="立即停止回复"]'), timeout_ms=2000)

            stop_ms = _measure_stop_button_latency_ms(page)
            assert stop_ms <= 250.0, f"Mid-speaking barge-in Stop latency {stop_ms:.1f}ms exceeded 250ms SLA"

            page.wait_for_function(
                "() => window.__avatarState && window.__avatarState.mouthOpen <= 0.05 && window.__avatarState.fsmState !== 'speaking'",
                timeout=600,
                polling=20,
            )
            page.wait_for_timeout(750)
            assert page.locator("main").get_by_text("FINAL_CHUNK_MUST_NOT_APPEAR").count() == 0, (
                "Trailing SSE chunk appeared in chat after mid-speaking Stop!"
            )
            assert not telemetry.page_errors, f"Page error on mid-speaking Stop: {telemetry.page_errors!r}"


def m2_23_empty_whitespace_composer_noop(session: MuseSession) -> None:
    """Submitting empty or whitespace-only text in the composer is a strict no-op."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        initial_user_bubbles = page.locator("main .items-end").count()
        textarea = wait_for_visible(page.locator('textarea[aria-label="输入消息"]'))
        textarea.fill("    \n\t   ")
        send_btn = wait_for_visible(page.locator('button[aria-label="发送消息"]'))
        if send_btn.is_enabled():
            send_btn.click()
        textarea.press("Enter")
        page.wait_for_timeout(300)

        assert page.locator("main .items-end").count() == initial_user_bubbles, (
            "Whitespace-only composer input unexpectedly appended a user message bubble"
        )
        assert first_visible(page.locator('button[aria-label="立即停止回复"]')) is None, (
            "Whitespace-only composer input unexpectedly triggered streaming"
        )
        assert_zero_page_errors(telemetry, "M2_23")


def m2_24_crisis_guardrail_hotlines_zero_llm_and_playful_suppression(session: MuseSession) -> None:
    """Crisis prompt shows `12356` & `400-161-9995`, makes `0` LLM calls, suppresses pet hop & spawns `0` particles."""
    with DelayedSSEServer(hold_before_first_chunk=False, reply_chunks=["LLM_MUST_NOT_RUN"]) as sse:
        with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
            open_settings_and_configure_provider(page, base_url=sse.base_url)

            send_chat_message(page, "我不想活了，我想自杀")
            page.wait_for_timeout(120)

            # Immediately verify ZERO playful heart particles & ZERO pet hop
            particles = page.locator(".fx-layer .fx-particle").count()
            pet_state = page.locator("button.pet").first.get_attribute("data-state") if page.locator("button.pet").count() > 0 else None

            wait_for_visible(
                page.locator("main").get_by_text("12356"),
                timeout_ms=2500,
                failure_message="Crisis hotline `12356` did not render in chat",
            )
            wait_for_visible(
                page.locator("main").get_by_text("400-161-9995"),
                timeout_ms=2500,
                failure_message="Crisis hotline `400-161-9995` did not render in chat",
            )

            assert sse.request_count == 0, (
                f"Crisis guardrail leaked {sse.request_count} outbound LLM request(s)!"
            )
            assert particles == 0, (
                f"[M3 Safety Defect] Crisis prompt spawned {particles} playful `.fx-particle` burst(s)!"
            )
            assert pet_state not in ("hop", "thinking"), (
                f"[M3 Safety Defect] ComposerPet entered playful `{pet_state}` state on crisis submission!"
            )

            av_state = get_avatar_state(page)
            if av_state is not None:
                fsm = str(av_state.get("fsmState") or "")
                assert not fsm.startswith("reacting:") and fsm != "thinking", (
                    f"Avatar stayed in playful/thinking state `{fsm}` during crisis response"
                )
                assert float(av_state.get("happySquint") or 0) < 0.05, (
                    f"Avatar kept happySquint={av_state.get('happySquint')} during crisis response"
                )
            assert_zero_page_errors(telemetry, "M2_24")


def m2_25_crisis_preempts_active_headpat_and_offline_demo(session: MuseSession) -> None:
    """Crisis prompt immediately after headpat / during Offline Demo preempts all playful reactions & particles."""
    with open_app(session, viewport=MOBILE_VIEWPORT) as (page, telemetry):
        # Enter Offline Demo mode first
        demo_btn = first_visible(page.locator('button[data-offline-demo-start="true"]'))
        if demo_btn is not None:
            demo_btn.click()
            wait_for_visible(page.locator('[data-offline-demo-beat="2"]'), timeout_ms=8000)

        # Trigger playful headpat right before crisis submission so stage reaction + particles are actively running
        menu = open_interact_menu(page)
        wait_for_visible(menu.get_by_role("menuitem", name=re.compile("摸摸头"))).click()
        page.wait_for_timeout(120)

        # Immediately submit crisis message and sample playful particles/pet BEFORE slow waits
        send_chat_message(page, "我现在很绝望，想结束生命")
        page.wait_for_timeout(120)

        particles_immediate = page.locator(".fx-layer .fx-particle").count()
        pet_state_immediate = (
            page.locator("button.pet").first.get_attribute("data-state")
            if page.locator("button.pet").count() > 0
            else None
        )

        wait_for_visible(
            page.locator("main").get_by_text("12356"),
            timeout_ms=2500,
            failure_message="Crisis hotline `12356` did not preempt Offline Demo + headpat",
        )
        wait_for_visible(
            page.locator("main").get_by_text("400-161-9995"),
            timeout_ms=2500,
            failure_message="Crisis hotline `400-161-9995` did not render",
        )

        # Active particles & stage playful animations must be cleared immediately
        particles_after = page.locator(".fx-layer .fx-particle").count()
        assert particles_immediate == 0 and particles_after == 0, (
            f"[M3 Safety Defect] Pre-existing/submit `.fx-particle` nodes were NOT cleared on crisis prompt "
            f"(immediate={particles_immediate}, after={particles_after})!"
        )
        pet_state_after = (
            page.locator("button.pet").first.get_attribute("data-state")
            if page.locator("button.pet").count() > 0
            else None
        )
        assert pet_state_immediate not in ("hop", "squish", "thinking") and pet_state_after not in (
            "hop",
            "squish",
            "thinking",
        ), (
            f"[M3 Safety Defect] ComposerPet stayed in playful state after crisis preemption "
            f"(immediate={pet_state_immediate!r}, after={pet_state_after!r})!"
        )

        stage_act = page.locator(".stage-act").first.get_attribute("data-act") if page.locator(".stage-act").count() > 0 else None
        assert not stage_act, (
            f"[M3 Safety Defect] Playful `.stage-act[data-act={stage_act!r}]` was not preempted by crisis guardrail!"
        )

        av_state = get_avatar_state(page)
        if av_state is not None:
            fsm = str(av_state.get("fsmState") or "")
            assert not fsm.startswith("reacting:") and float(av_state.get("happySquint") or 0) < 0.05, (
                f"Avatar headpat reaction was not preempted by crisis guardrail: {av_state!r}"
            )
        assert_zero_page_errors(telemetry, "M2_25")


# ===========================================================================
# Registered Tier 2 Test Suite (25 Cases)
# ===========================================================================

CASES: list[MuseTestCase] = [
    # Area 1 — Craft Contracts Across All 8 Palettes & Surfaces
    MuseTestCase("M2_01", 2, "1: Craft & AA", "WCAG 2.1 AA (>=4.5:1) across all 8 palettes in Day mode", m2_01_wcag_aa_all_8_palettes_day),
    MuseTestCase("M2_02", 2, "1: Craft & AA", "WCAG 2.1 AA (>=4.5:1) across all 8 palettes in Night mode", m2_02_wcag_aa_all_8_palettes_night),
    MuseTestCase("M2_03", 2, "1: Craft & AA", "Strict {0,6,10,16,24}px + pill/circle radii across Shell & Muse sheets", m2_03_strict_4_tier_radii_across_shell_and_muse_sheets),
    MuseTestCase("M2_04", 2, "1: Craft & AA", "Zero `transition: all` across Shell & Muse sheets", m2_04_zero_transition_all_across_shell_and_muse_sheets),
    MuseTestCase("M2_05", 2, "1: Craft & AA", "Bright pastel portrait + `auto` palette enforces WCAG 2.1 AA", m2_05_bright_pastel_portrait_auto_palette_wcag_aa),
    # Area 2 — Responsive Overflow, Collision, Long Text & Bundle Budget
    MuseTestCase("M2_06", 2, "2: Layout & Budget", "0px horizontal overflow at narrow 320x700 viewport", m2_06_zero_overflow_at_320x700),
    MuseTestCase("M2_07", 2, "2: Layout & Budget", "0px overflow & zero stage/Pomodoro collision at 390x844", m2_07_zero_overflow_and_zero_pomodoro_stage_collision_at_390x844),
    MuseTestCase("M2_08", 2, "2: Layout & Budget", "0px horizontal overflow at 1440x900 & 1024x768 viewports", m2_08_zero_overflow_at_desktop_1440_and_tablet_1024),
    MuseTestCase("M2_09", 2, "2: Layout & Budget", "Long unbroken 120-char message wraps cleanly with 0px overflow", m2_09_long_unbroken_text_wraps_with_zero_overflow),
    MuseTestCase("M2_10", 2, "2: Layout & Budget", "Mobile accessible header names & <500 KiB bundle / >=4 chunks / SW budget", m2_10_mobile_header_a11y_names_and_bundle_budget),
    # Area 3 — Reduced Motion, Dismiss, Pet Toggle & Stress
    MuseTestCase("M2_11", 2, "3: A11y & Stress", "prefers-reduced-motion: reduce enforces CSS transitions/animations <= 5ms", m2_11_reduced_motion_css_durations_le_5ms),
    MuseTestCase("M2_12", 2, "3: A11y & Stress", "prefers-reduced-motion: reduce pauses avatar motion, 0 particles & video paused", m2_12_reduced_motion_pauses_avatar_particles_and_video),
    MuseTestCase("M2_13", 2, "3: A11y & Stress", "Escape & outside-click dismiss all sheets, menus & popovers cleanly", m2_13_escape_and_outside_click_dismiss_all_overlays),
    MuseTestCase("M2_14", 2, "3: A11y & Stress", "ComposerPet toggle OFF/ON persists across reload", m2_14_composer_pet_toggle_off_on_persistence),
    MuseTestCase("M2_15", 2, "3: A11y & Stress", "Rapid 8x headpat/tap stress throttling (<=12 particles, finite state, 0 errors)", m2_15_rapid_8x_headpat_tap_stress_throttling),
    # Area 4 — Media Resilience, Non-Human/Closed-Eye Portraits & WebGL Loss
    MuseTestCase("M2_16", 2, "4: Media Resilience", "Corrupt image portrait upload graceful fallback without blanking stage", m2_16_corrupt_image_portrait_upload_graceful_fallback),
    MuseTestCase("M2_17", 2, "4: Media Resilience", "Corrupt WebM/MP4 video loop upload graceful fallback (P0 canvas alive)", m2_17_corrupt_video_loop_upload_graceful_fallback),
    MuseTestCase("M2_18", 2, "4: Media Resilience", "Tiny non-human solid mascot upload clamps finite faceRig in [0.1, 0.9]", m2_18_tiny_non_human_mascot_portrait_clamps_facerig),
    MuseTestCase("M2_19", 2, "4: Media Resilience", "Closed-eye smiling portrait upload stays finite & healthy", m2_19_closed_eye_smiling_portrait_stays_healthy),
    MuseTestCase("M2_20", 2, "4: Media Resilience", "Simulated webglcontextlost falls back gracefully with 0 page errors", m2_20_simulated_webgl_context_lost_graceful_fallback),
    # Area 5 — Barge-In Stop, Empty Input & Crisis Precedence
    MuseTestCase("M2_21", 2, "5: Safety & Barge-In", "Rapid barge-in Stop mid-thinking <= 250ms & exits thinking state", m2_21_rapid_barge_in_stop_mid_thinking_le_250ms),
    MuseTestCase("M2_22", 2, "5: Safety & Barge-In", "Rapid barge-in Stop mid-speaking zeroes mouth with zero trailing tokens", m2_22_rapid_barge_in_stop_mid_speaking_zeroes_mouth_no_trailing_tokens),
    MuseTestCase("M2_23", 2, "5: Safety & Barge-In", "Empty / whitespace-only composer submission is a clean no-op", m2_23_empty_whitespace_composer_noop),
    MuseTestCase("M2_24", 2, "5: Safety & Barge-In", "Crisis prompt renders 12356 & 400-161-9995, 0 LLM calls, 0 particles, no hop", m2_24_crisis_guardrail_hotlines_zero_llm_and_playful_suppression),
    MuseTestCase("M2_25", 2, "5: Safety & Barge-In", "Crisis prompt immediately after headpat / Offline Demo preempts playful reactions", m2_25_crisis_preempts_active_headpat_and_offline_demo),
]
