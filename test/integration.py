import json, time, urllib.request, urllib.error
B = "http://127.0.0.1:8787"; ADMIN = "test-admin-key-123"
fails = []
def check(name, cond, extra=""):
    print(("  ok  " if cond else "FAIL  ") + name + ((" :: " + str(extra)[:300]) if not cond else ""))
    if not cond: fails.append(name)
def req(path, method="GET", body=None, key=None, headers=None):
    h = {"content-type": "application/json"} if body is not None else {}
    if key: h["authorization"] = "Bearer " + key
    h.update(headers or {})
    r = urllib.request.Request(B + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers=h)
    try:
        with urllib.request.urlopen(r) as resp: return resp.status, resp.read().decode()
    except urllib.error.HTTPError as e: return e.code, e.read().decode()
def j(path, **kw):
    s, t = req(path, **kw)
    try: return s, json.loads(t)
    except Exception: return s, t
graph = lambda: json.loads(urllib.request.urlopen("http://127.0.0.1:8788/_graph").read())
graph()
seq = [0]
def wa(text, frm="923331112222", name="Ayesha Malik", pnid="777888999"):
    seq[0] += 1
    payload = {"object": "whatsapp_business_account", "entry": [{"id": "W", "changes": [{"field": "messages", "value": {"messaging_product": "whatsapp", "metadata": {"phone_number_id": pnid}, "contacts": [{"profile": {"name": name}, "wa_id": frm}], "messages": [{"from": frm, "id": f"wamid.I{seq[0]}{time.time()}", "timestamp": str(int(time.time())), "type": "text", "text": {"body": text}}]}}]}]}
    s, _ = req("/webhook", "POST", payload); time.sleep(1.6); return s

print("keys")
s, me = j("/api/dash/me", key=ADMIN)
keys = {p["id"]: p["key"] for p in me["personas"]}
check("admin sees every business with keys", s == 200 and len(keys) >= 4 and "albadar" in keys)
s, m2 = j("/api/dash/me", key=keys["albadar"])
check("Al-Badar key sees only Al-Badar, no keys listed", s == 200 and [p["id"] for p in m2["personas"]] == ["albadar"] and "key" not in m2["personas"][0])
check("wrong key is refused", j("/api/dash/me", key="sk_albadar_000000000000000000000000")[0] == 401)
check("Al-Badar key cannot read the clinic", j("/api/dash/summary?persona=clinic", key=keys["albadar"])[0] == 403)
check("no key and no browser id is refused", j("/api/dash/summary?persona=clinic")[0] == 401)

print("business info")
s, st = j("/api/dash/settings?persona=albadar", key=keys["albadar"])
check("old free text shows under Other information, with the school's fields", s == 200 and "Al-Badar School" in st["info"]["other"] and st["type"] == "school" and [x["title"] for x in st["schema"]][-1] == "Other information" and any(f["key"] == "fees" for sec in st["schema"] for f in sec["fields"]), st.get("schema"))
info = {"other": st["info"]["other"], "fees": [{"item": "Class 1 to 5, monthly tuition", "amount": "ZEBRA-42"}, {"item": "", "amount": ""}], "locations": [{"name": "Block 9", "address": "Block 9, Gulshan", "map": "https://maps.app.goo.gl/x"}], "bogus": "dropped"}
check("bad staff number refused, with its position", j("/api/dash/settings?persona=albadar", method="POST", body={"info": info, "staff": ["0300 1234567", "12345"]}, key=keys["albadar"]) [1] == {"error": "staff_number", "index": 1})
check("more than 5 staff numbers refused", j("/api/dash/settings?persona=albadar", method="POST", body={"info": info, "staff": ["0300123456" + str(i) for i in range(6)]}, key=keys["albadar"])[1].get("error") == "staff_too_many")
check("empty info refused", j("/api/dash/settings?persona=albadar", method="POST", body={"info": {}, "staff": []}, key=keys["albadar"])[1].get("error") == "info_empty")
s, sv = j("/api/dash/settings?persona=albadar", method="POST", body={"info": info, "staff": ["0300 1234567", "+92 333 7654321", "03001234567"]}, key=keys["albadar"])
check("info saves; two staff numbers, normalised, duplicates dropped", s == 200 and sv["staff"] == ["923001234567", "923337654321"], sv)
s, st2 = j("/api/dash/settings?persona=albadar", key=keys["albadar"])
check("saved fields come back (empty rows and unknown keys dropped)", st2["info"]["fees"] == [{"item": "Class 1 to 5, monthly tuition", "amount": "ZEBRA-42"}] and "bogus" not in st2["info"] and st2["staff"] == ["923001234567", "923337654321"], st2["info"])
s, ad = j("/api/dash/businesses", key=ADMIN)
fx = [b for b in ad["items"] if b["id"] == "albadar"][0]
check("admin list shows both staff numbers", fx["staff"] == ["923001234567", "923337654321"], fx)
time.sleep(0.5)

print("WhatsApp on the locked Al-Badar number")
wa("Assalam o Alaikum")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
check("greeting gets Al-Badar intro only (no demo menu)", len(g) == 1 and "Al-Badar School" in g[0]["interactive"]["body"]["text"], g)
wa("factcheck")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
check("Sara uses the facts edited in the dashboard", g and g[0]["text"]["body"] == "FACT:yes", g)
wa("Root canal tomorrow 6 pm")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
alert = [x for x in g if x.get("to") == "923001234567"]
parent = [x for x in g if x.get("to") == "923331112222"]
check("staff number gets the request alert with the parent's number", len(alert) == 1 and "New campus visit request" in alert[0]["text"]["body"] and "+923331112222" in alert[0]["text"]["body"], alert)
check("the second staff number gets the same alert", len([x for x in g if x.get("to") == "923337654321"]) == 1, g)
check("parent sees no demo notes on a real number", len(parent) == 1 and "demo" not in json.dumps(parent).lower(), parent)
wa("I want to talk to a human")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
check("handover alert goes to staff", any(x.get("to") == "923001234567" and "needs a team member" in x["text"]["body"] for x in g), g)
wa("Hello, what are the timings?", frm="923449998877", name="Bilal")

print("dashboard data")
s, sm = j("/api/dash/summary?persona=albadar&days=30", key=keys["albadar"])
check("summary counts 2 people and the requests", s == 200 and sm["conversations"] == 2 and sm["leads"]["booking"]["new"] == 1 and sm["leads"]["handover"]["new"] == 1, sm)
check("messages counted and charted for today", sm["messages"] == 5 and len(sm["perDay"]) == 1 and sm["perDay"][0]["chats"] == 2, sm)
check("topics found (timings, booking)", {t["label"] for t in sm["topics"]} >= {"Timings"}, sm["topics"])
s, cl = j("/api/dash/conversations?persona=albadar", key=keys["albadar"])
ay = [c for c in cl["items"] if c["contact"] == "923331112222"]
check("conversation list shows WhatsApp name and number", len(cl["items"]) == 2 and ay and ay[0]["contact_name"] == "Ayesha Malik" and ay[0]["channel"] == "whatsapp", cl)
s, cv = j("/api/dash/conversation?persona=albadar&id=" + urllib.request.quote(ay[0]["id"]), key=keys["albadar"])
check("transcript has every message in order", s == 200 and [m["role"] for m in cv["messages"]] == ["user", "assistant"] * 4 and cv["messages"][2]["text"] == "factcheck", [m["text"][:30] for m in cv["messages"]])
s, sr = j("/api/dash/conversations?persona=albadar&q=Bilal", key=keys["albadar"])
check("search by name works", len(sr["items"]) == 1 and sr["items"][0]["contact_name"] == "Bilal", sr)
s, ld = j("/api/dash/leads?persona=albadar&status=new", key=keys["albadar"])
book = [l for l in ld["items"] if l["kind"] == "booking"][0]
check("request saved with name, details, time, number", book["name"] == "Ali Khan" and "6:00 pm" in book["when_text"] and book["contact"] == "923331112222", book)
check("mark done", j("/api/dash/leads?persona=albadar", method="POST", body={"id": book["id"], "status": "done"}, key=keys["albadar"])[1].get("ok") is True)
check("clinic key cannot change Al-Badar requests", j("/api/dash/leads?persona=clinic", method="POST", body={"id": book["id"], "status": "new"}, key=keys["clinic"])[1].get("ok") is False)
s, ld2 = j("/api/dash/leads?persona=albadar&status=new", key=keys["albadar"])
check("done request leaves the New list", all(l["id"] != book["id"] for l in ld2["items"]))
s, csv = req("/api/dash/export?persona=albadar&type=leads", key=keys["albadar"])
check("Excel download (CSV) has the requests", s == 200 and "Ali Khan" in csv and "Requested time" in csv, csv[:200])
s, csv2 = req("/api/dash/export?persona=albadar&type=messages", key=keys["albadar"])
check("Excel download of messages", s == 200 and "factcheck" in csv2)

print("WhatsApp status")
s, ws = j("/api/dash/whatsapp?persona=albadar", key=keys["albadar"])
check("Al-Badar number shows connected with its number, name and last message", s == 200 and ws["state"] == "connected" and ws["number"] == "+92 339 2522327" and ws["name"] == "Al-Badar School" and ws["quality"] == "YELLOW" and ws["lastMessageAt"], ws)
s, ws2 = j("/api/dash/whatsapp?persona=clinic", key=ADMIN)
check("a business with no number shows not linked", ws2["state"] == "not_linked" and ws2["lastMessageAt"] is None, ws2)
check("demo visitors cannot see WhatsApp status", j("/api/dash/whatsapp?persona=clinic", headers={"x-sara-sid": "a" * 20})[0] == 403)

print("sample info can be restored")
s, cs = j("/api/dash/settings?persona=clinic", key=ADMIN)
check("sample shows its clinic fields and original text", cs["type"] == "clinic" and "Smile Point" in cs["info"]["other"] and not cs["customised"], cs.get("type"))
s, sv = j("/api/dash/settings?persona=clinic", method="POST", body={"info": {"services": [{"item": "Veneers", "price": "Rs 30,000"}]}, "staff": []}, key=ADMIN)
s, cs2 = j("/api/dash/settings?persona=clinic", key=ADMIN)
check("sample edit saved", sv.get("ok") and cs2["customised"] and cs2["info"]["services"][0]["item"] == "Veneers", cs2.get("info"))
j("/api/dash/settings?persona=clinic", method="POST", body={"reset": True}, key=ADMIN)
s, cs3 = j("/api/dash/settings?persona=clinic", key=ADMIN)
check("restore brings back the original", not cs3["customised"] and "Smile Point" in cs3["info"]["other"], cs3.get("info"))

print("demo mode (website visitors)")
sidA, sidB = "a" * 20, "b" * 20
for sid, txt in ((sidA, "Root canal tomorrow 6 pm"), (sidB, "fees?")):
    s, r = j("/api/chat", method="POST", body={"persona": "clinic", "sid": sid, "messages": [{"role": "user", "content": txt}]})
time.sleep(1)
s, dA = j("/api/dash/leads?persona=clinic", headers={"x-sara-sid": sidA})
s2, cA = j("/api/dash/conversations?persona=clinic", headers={"x-sara-sid": sidA})
check("visitor A sees only their own chat and request", len(cA["items"]) == 1 and len(dA["items"]) == 1, (cA, dA))
s, cB = j("/api/dash/conversations?persona=clinic", headers={"x-sara-sid": sidB})
check("visitor B sees only theirs", len(cB["items"]) == 1 and cB["items"][0]["last_text"] == "fees?", cB)
check("demo visitors cannot open business info", j("/api/dash/settings?persona=clinic", headers={"x-sara-sid": sidA})[0] == 403)
s, cAdmin = j("/api/dash/conversations?persona=clinic&channel=web", key=keys["clinic"])
check("the business sees all website chats", len(cAdmin["items"]) == 2)

print("\nINTEGRATION:", "ALL PASSED" if not fails else f"{len(fails)} FAILED: {fails}")
