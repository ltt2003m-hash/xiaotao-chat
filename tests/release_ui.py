"""Release smoke tests against a built PWA served over HTTPS or loopback."""

import argparse
from pathlib import Path

from playwright.sync_api import expect, sync_playwright


def verify_dock(browser, base_url, out):
    for width, height in ((320, 700), (390, 844), (1440, 900)):
        with browser.new_context(
            viewport={"width": width, "height": height},
            reduced_motion="reduce",
            service_workers="block",
        ) as context:
            page = context.new_page()
            errors = []
            page.on("pageerror", lambda error: errors.append(str(error)))
            page.goto(base_url)
            canvas = page.locator(".stage-canvas-host canvas")
            expect(canvas).to_be_visible()
            welcome = page.locator("[data-offline-demo-start]")
            expect(welcome).to_be_in_viewport()
            assert page.evaluate("document.documentElement.scrollWidth === innerWidth")
            if out and width in (390, 1440):
                page.screenshot(path=out / f"onboarding-{width}.png", animations="disabled")
            if width in (390, 1440):
                open_call = page.get_by_role("button", name="进入全屏面对面模式")
                open_call.click()
                expect(page.get_by_role("button", name="退出全屏面对面")).to_be_visible()
                expect(page.locator("[data-call-subtitle]")).to_have_count(0)
                if out and width == 390:
                    page.screenshot(path=out / "mobile-face-to-face.png", animations="disabled")
                page.keyboard.press("Escape")
                expect(open_call).to_be_focused()
            if width >= 1024:
                page.get_by_role("button", name="切换日夜画布").click()
                expect(page.locator("html")).to_have_attribute("data-theme", "night")
                if out:
                    page.screenshot(path=out / "desktop-night.png", animations="disabled")
                assert not errors, errors
                continue

            canvas.evaluate("(element) => { window.verificationCanvas = element; }")
            collapse = page.get_by_role("button", name="收起舞台")
            collapse.click()
            dock = page.locator("[data-avatar-dock]")
            expect(dock).to_have_attribute("data-avatar-dock", "right-bottom")
            expect(dock).to_have_css("width", "112px")
            move = dock.get_by_role("button", name="移动头像小窗")
            expect(move).to_be_in_viewport()
            move.hover()
            point = move.bounding_box()
            assert point
            page.mouse.move(point["x"] + 16, point["y"] + 16)
            page.mouse.down()
            page.mouse.move(30, 195, steps=9)
            page.mouse.up()
            expect(dock, f"{width}px dock snaps after pointer drag").to_have_attribute("data-avatar-dock", "left-top")
            move.focus()
            page.keyboard.press("ArrowRight")
            expect(dock).to_have_attribute("data-avatar-dock", "right-top")
            position = dock.bounding_box()
            assert position and abs(position["x"] + position["width"] - (width - 12)) <= 1, position
            assert canvas.evaluate("(element) => element === window.verificationCanvas")
            if out and width == 390:
                page.screenshot(path=out / "mobile-docked.png", animations="disabled")
            dock.get_by_role("button", name="隐藏头像小窗").click()
            expect(dock).to_have_count(0)
            expand = page.get_by_role("button", name="展开舞台")
            expect(expand).to_be_focused()
            expand.click()
            expect(canvas).to_be_visible()
            assert canvas.evaluate("(element) => element === window.verificationCanvas")
            if width == 390:
                page.get_by_role("button", name="切换日夜画布").click()
                expect(page.locator("html")).to_have_attribute("data-theme", "night")
                if out:
                    page.screenshot(path=out / "mobile-night.png", animations="disabled")
            page.reload()
            page.get_by_role("button", name="收起舞台").click()
            expect(dock).to_have_attribute("data-avatar-dock", "right-top")
            canvas.dispatch_event("webglcontextlost")
            expect(dock.get_by_role("img", name="角色静态头像")).to_be_visible()
            assert not errors, errors
    print("320/390/1440 px: onboarding, full screen, day/night, dock, and static fallback PASS")


def verify_offline(browser, base_url):
    with browser.new_context() as context:
        page = context.new_page()
        existing = context.request.get(base_url)
        assert existing.ok
        page.goto(base_url)
        page.wait_for_function("Boolean(navigator.serviceWorker.controller)")
        assets = page.evaluate("""async () => {
          const manifestUrl = document.querySelector('link[rel=manifest]').href;
          const manifest = await fetch(manifestUrl).then(response => response.json());
          const sizes = await Promise.all(manifest.icons.map(icon => new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve([img.naturalWidth, img.naturalHeight]);
            img.onerror = reject;
            img.src = new URL(icon.src, manifestUrl).href;
          })));
          const keys = await caches.keys();
          return {
            sizes, keys,
            manifestInScope: manifestUrl === new URL('manifest.webmanifest', document.baseURI).href,
            startInScope: new URL(manifest.start_url, manifestUrl).pathname === new URL(document.baseURI).pathname
          };
        }""")
        assert assets["manifestInScope"] and assets["startInScope"], assets
        assert [192, 192] in assets["sizes"] and [512, 512] in assets["sizes"], assets
        assert any(key.startswith("xiaotao-shell-") for key in assets["keys"]), assets
        context.set_offline(True)
        response = page.reload()
        assert response and response.ok and response.from_service_worker
        expect(page.locator("[data-offline-demo-start]")).to_be_visible()
        page.get_by_role("button", name="连接与模型设置").click()
        expect(page.get_by_role("dialog")).to_be_visible()
        page.keyboard.press("Escape")
        page.locator("[data-offline-demo-start]").click()
        expect(page.locator("[data-offline-demo-badge]")).to_be_visible()
    print("PWA: installed shell, manifest icons, offline reload, lazy drawer, and offline demo PASS")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--base-url", default="http://127.0.0.1:4178/")
    parser.add_argument("--screenshots-dir", type=Path)
    args = parser.parse_args()
    if args.screenshots_dir:
        args.screenshots_dir.mkdir(parents=True, exist_ok=True)
    with sync_playwright() as playwright:
        instance = playwright.chromium.launch(headless=True)
        try:
            verify_dock(instance, args.base_url, args.screenshots_dir)
            verify_offline(instance, args.base_url)
        finally:
            instance.close()
