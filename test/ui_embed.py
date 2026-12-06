import json, urllib.request
from playwright.sync_api import sync_playwright
fails = []
def check(n, c, x=""):
    print(("  ok  " if c else "FAIL  ") + n + ((" :: " + str(x)[:250]) if not c else ""))
    if not c: fails.append(n)
urllib.request.urlopen("http://127.0.0.1:8788/_graph").read()
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", args=["--no-sandbox"])
    for (w, h, mob) in ((1280, 800, False), (390, 844, True)):
        ctx = b.new_context(viewport={"width": w, "height": h}, is_mobile=mob, has_touch=mob, device_scale_factor=2 if mob else 1)
        pg = ctx.new_page(); errs = []
        pg.on("pageerror", lambda e: errs.append(str(e)))
        pg.goto("http://127.0.0.1:8790/")
        fr = pg.frame_locator("#f")
        fr.locator(".msg.bot").first.wait_for()
        frame = pg.frames[1]
        vis = lambda sel: frame.evaluate(f"(() => {{ const e = document.querySelector('{sel}'); return !!e && e.getClientRects().length > 0 && getComputedStyle(e).display !== 'none'; }})()")
        print(f"embedded {w}x{h}")
        check("no Sara header, tabs, front desk, or chat title inside the school site", not vis(".top") and not vis(".tabs") and not vis(".desk") and not vis(".chat-head"))
        txt = frame.evaluate("document.body.innerText")
        check("no demo or front-desk wording visible", not any(k in txt for k in ("Front desk", "front desk", "demo", "You are a parent", "Muhammad Asad", "sample")), txt[:300])
        check("starts with Al-Badar greeting and quick replies", "Al-Badar School" in txt and frame.locator("#quick button").count() == 3)
        check("quick replies are normal height", frame.evaluate("Math.max(...[...document.querySelectorAll('#quick button')].map(b => b.getBoundingClientRect().height)) < 50"))
        check("chat fills the box", frame.evaluate("Math.abs(document.querySelector('.chat').getBoundingClientRect().height - window.innerHeight) < 2"))
        check("no horizontal overflow", frame.evaluate("document.documentElement.scrollWidth <= document.documentElement.clientWidth"))
        if not mob:
            frame.fill("#input", "sitecheck"); frame.press("#input", "Enter")
            frame.wait_for_function("document.querySelectorAll('.msg.bot').length >= 2 && !document.querySelector('.typing')")
            check("Sara knows it is on the website (asks for a number)", "SITE:yes" in frame.locator(".msg.bot").last.inner_text(), frame.locator(".msg.bot").last.inner_text())
            frame.fill("#input", "Visit Monday 10 am, Sana Iqbal, daughter Zoya class 1, my number 0321 5556677"); frame.press("#input", "Enter")
            frame.wait_for_function("document.querySelectorAll('.msg.bot').length >= 3 && !document.querySelector('.typing')")
            txt = frame.evaluate("document.body.innerText")
            check("no 'front desk register' note after a booking", "register" not in txt and "Flagged" not in txt, txt[-200:])
        pg.screenshot(path=f"/home/claude/sara/build/embed-{w}.png")
        check("no page errors", errs == [], errs)
        ctx.close()
    b.close()
import time; time.sleep(1.5)
H = {"authorization": "Bearer test-admin-key-123"}
leads = json.loads(urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8787/api/dash/leads?persona=albadar", headers=H)).read())["items"]
site = [l for l in leads if l["channel"] == "site"]
check("website request saved with the parent's number", len(site) == 1 and site[0]["contact"] == "923215556677" and site[0]["name"] == "Sana Iqbal", leads)
convs = json.loads(urllib.request.urlopen(urllib.request.Request("http://127.0.0.1:8787/api/dash/conversations?persona=albadar&channel=site", headers=H)).read())["items"]
check("website chats listed under the Website filter", len(convs) >= 1 and convs[0]["channel"] == "site", convs)
g = json.loads(urllib.request.urlopen("http://127.0.0.1:8788/_graph").read())
alerts = [c["body"] for c in g if c["body"].get("to") == "923001234567"]
check("staff got a WhatsApp alert for the website request", any("from the website" in a["text"]["body"] and "+923215556677" in a["text"]["body"] for a in alerts), alerts)
print("\nEMBED:", "ALL PASSED" if not fails else f"{len(fails)} FAILED: {fails}")
