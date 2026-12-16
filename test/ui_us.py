import sys
from playwright.sync_api import sync_playwright
B="http://127.0.0.1:8787"; bad=[]
def ck(n,c,x=""):
    print(("  ok  " if c else "FAIL  ")+n+("" if c else "  "+str(x)));  c or bad.append(n)
def say(f,pg,t,n):
    f.fill("#input",t); f.press("#input","Enter"); f.wait_for_function("n=>document.querySelectorAll('.msg.bot').length>=n&&!document.querySelector('.typing')",arg=n)
with sync_playwright() as p:
    b=p.chromium.launch(channel="chrome",args=["--no-sandbox"])
    for w,h in ((1280,800),(390,780)):
        pg=b.new_context(viewport={"width":w,"height":h}).new_page(); err=[]
        pg.on("pageerror",lambda e:err.append(str(e)))
        pg.goto(B+"/us"); pg.wait_for_selector(".msg.bot")
        body=pg.inner_text("body"); html=body+pg.title()
        ck(f"{w} US greeting, no Pakistani text","Maple Row Dental" in body and not any(x in html for x in("Assalam","Urdu","WhatsApp","Rs ","Smile Point","Muhammad")),body[:400])
        ck(f"{w} two tabs",pg.locator("[data-persona-btn]").all_inner_texts()==["Dental office","Real estate"])
        say(pg,pg,"How much is a cleaning?",2); say(pg,pg,"Jordan Ellis, cleaning, Monday 10:30",3)
        ck(f"{w} no overflow",pg.evaluate("document.documentElement.scrollWidth-innerWidth")<=0)
        pg.screenshot(path=f"/tmp/us-{w}.png")
        if w<861: pg.click("[data-view-btn=desk]"); pg.screenshot(path="/tmp/us-390-desk.png")
        ck(f"{w} booking in register","Jordan Ellis" in pg.inner_text("#rows") and "booked by Sara" in pg.inner_text("#rows"))
        ck(f"{w} CTA books a call, second link goes to the service page",pg.get_attribute("#cta","href")=="https://calendly.com/autobytee/30min" and pg.get_attribute("#dash","href")=="https://autobytee.com/services/dental-ai-chatbot" and pg.get_attribute("[data-owner]","href")=="https://autobytee.com/")
        pg.click("[data-persona-btn=usrealty]"); 
        if w<861: pg.click("[data-view-btn=chat]")
        ck(f"{w} realty","Cedar Lane Realty" in pg.inner_text(".msg.bot")); say(pg,pg,"I want a person",2)
        ck(f"{w} handover","Flagged" in pg.inner_text("#thread")); pg.screenshot(path=f"/tmp/us-re-{w}.png"); ck(f"{w} no errors",not err,err)
    pg=b.new_context(viewport={"width":1280,"height":900}).new_page()
    pg.set_content(f'<iframe src="{B}/us?demo=usrealty" style="width:1100px;height:680px"></iframe>'); f=pg.frame_locator("iframe"); f.locator(".msg.bot").wait_for()
    ck("framed: right tab and register shown",f.locator("#biz").inner_text()=="Cedar Lane Realty" and f.locator(".register").is_visible() and not f.locator("#dash").is_visible())
print("US UI", "FAILURES" if bad else "all passed")
