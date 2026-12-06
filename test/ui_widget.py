from playwright.sync_api import sync_playwright
fails = []
def check(n, c, x=""):
    print(("  ok  " if c else "FAIL  ") + n + ((" :: " + str(x)[:250]) if not c else ""))
    if not c: fails.append(n)
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
    for (w, h, mob) in ((1280, 800, False), (390, 844, True)):
        ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mob, has_touch=mob, device_scale_factor=2 if mob else 1)
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto("http://127.0.0.1:8790/widget.html")
        fab = pg.locator("[data-sara-widget] >> .fab")
        fab.wait_for()
        print(f"widget {w}x{h}")
        check("button shows the label in the business colour", "Admissions help" in fab.inner_text() and fab.evaluate("e => getComputedStyle(e).backgroundColor") == "rgb(29, 78, 216)", fab.evaluate("e => getComputedStyle(e).backgroundColor"))
        check("site styles untouched (page font still Georgia)", "Georgia" in pg.evaluate("getComputedStyle(document.body).fontFamily"))
        check("chat not loaded until opened", pg.locator("[data-sara-widget] >> iframe").count() == 0)
        fab.click()
        panel = pg.locator("[data-sara-widget] >> .panel")
        check("panel opens with the business name", panel.is_visible() and "Noor Grammar School" in panel.inner_text())
        fr = pg.frames[-1]; fr.wait_for_selector(".msg.bot")
        txt = fr.evaluate("document.body.innerText")
        check("chat inside is clean and branded", "Noor Grammar School" in txt and "Front desk" not in txt and "demo" not in txt.lower(), txt[:200])
        if mob:
            check("full screen on phones", abs(panel.bounding_box()["width"] - w) < 2 and abs(panel.bounding_box()["height"] - h) < 2, panel.bounding_box())
        else:
            fr.fill("#input", "fees?"); fr.press("#input", "Enter")
            fr.wait_for_function("document.querySelectorAll('.msg.bot').length >= 2 && !document.querySelector('.typing')")
            check("visitor can chat", fr.locator(".msg.bot").count() >= 2)
        pg.screenshot(path=f"/home/claude/sara/build/widget-{w}.png")
        pg.keyboard.press("Escape"); pg.wait_for_timeout(300)
        check("Escape closes and the button comes back", not panel.is_visible() and fab.is_visible())
        check("no page errors", errs == [], errs)
        ctx.close()
    b.close()
print("\nWIDGET:", "ALL PASSED" if not fails else f"{len(fails)} FAILED: {fails}")
