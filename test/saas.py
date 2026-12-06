import json, time, urllib.request, urllib.error
B = "http://127.0.0.1:8787"; ADMIN = "test-admin-key-123"
fails = []
def check(n, c, x=""):
    print(("  ok  " if c else "FAIL  ") + n + ((" :: " + str(x)[:300]) if not c else ""))
    if not c: fails.append(n)
def j(path, method="GET", body=None, key=None, headers=None):
    h = {"content-type": "application/json"} if body is not None else {}
    if key: h["authorization"] = "Bearer " + key
    h.update(headers or {})
    r = urllib.request.Request(B + path, data=json.dumps(body).encode() if body is not None else None, method=method, headers=h)
    try:
        with urllib.request.urlopen(r) as resp: t = resp.read().decode(); return resp.status, (json.loads(t) if t.startswith(("{", "[")) else t), dict(resp.headers)
    except urllib.error.HTTPError as e:
        t = e.read().decode(); return e.code, (json.loads(t) if t.startswith(("{", "[")) else t), dict(e.headers)
graph = lambda: json.loads(urllib.request.urlopen("http://127.0.0.1:8788/_graph").read())

print("Al-Badar moved into the database")
s, d, _ = j("/api/dash/businesses", key=ADMIN)
ab = [b for b in d["items"] if b["id"] == "albadar"]
check("Al-Badar seeded as a managed business with its facts", s == 200 and ab and ab[0]["hasInfo"] and ab[0]["type"] == "school" and "Nazimabad" in j("/api/dash/settings?persona=albadar", key=ADMIN)[1]["info"]["other"], d)
check("businesses list needs the admin key", j("/api/dash/businesses", key=ab[0]["key"])[0] == 403 and j("/api/dash/businesses")[0] == 401)

print("create a business without code")
facts = "Name: Bright Smile Dental\nAddress: Block 2, PECHS, Karachi. Map: https://maps.google.com/?q=Bright+Smile\nTimings: Mon to Sat 5 pm to 10 pm\nScaling: Rs 4,000\nZEBRA-77"
s, bad, _ = j("/api/dash/businesses", "POST", {"id": "1x", "name": "", "type": "nope", "staff": ["123"], "waPhoneId": "abc"}, key=ADMIN)
check("bad input is rejected field by field", s == 400 and set(bad["fields"]) == {"id", "name", "type", "staff", "waPhoneId"}, bad)
check("more than 5 alert numbers refused", "staff" in j("/api/dash/businesses", "POST", {"id": "toomany", "name": "Too Many", "type": "other", "staff": ["0300123456" + str(i) for i in range(6)]}, key=ADMIN)[1].get("fields", []))
s, nf, _ = j("/api/dash/businesses", "POST", {"id": "nofacts", "name": "No Facts Yet", "type": "other", "staff": ["0300 1112223", "0321 4445556"], "waPhoneId": "999000999"}, key=ADMIN)
check("a business can be created before its info is filled in", s == 200, nf)
s, cr, _ = j("/api/dash/businesses", "POST", {"id": "brightsmile", "name": "Bright Smile Dental", "type": "clinic", "facts": facts, "staffWa": "0300 7654321", "waPhoneId": "555666777", "accent": "#7A1FA2", "quick": ["Book now", "Fees", "Where are you"]}, key=ADMIN)
check("business created, key returned", s == 200 and cr["key"].startswith("sk_brightsmile_"), cr)
check("same link name cannot be used twice", j("/api/dash/businesses", "POST", {"id": "brightsmile", "name": "Another Clinic", "type": "clinic", "facts": facts}, key=ADMIN)[0] == 409)
check("a sample's link name cannot be taken", j("/api/dash/businesses", "POST", {"id": "clinic", "name": "Another Clinic", "type": "clinic", "facts": facts}, key=ADMIN)[0] == 409)
check("one WhatsApp number cannot serve two businesses", j("/api/dash/businesses", "POST", {"id": "othersmile", "name": "Another Clinic", "type": "clinic", "facts": facts, "waPhoneId": "555666777"}, key=ADMIN)[0] == 409)
s, pb, hd = j("/api/business/brightsmile")
check("public info for the chat page and widget (CORS open)", s == 200 and pb["business"] == "Bright Smile Dental" and pb["accent"] == "#7A1FA2" and pb["quick"] == ["Book now", "Fees", "Where are you"] and {k.lower(): v for k, v in hd.items()}.get("access-control-allow-origin") == "*" and "facts" not in pb, (pb, hd))
check("default greeting has the name", "Bright Smile Dental" in pb["intro"] and "appointment" in pb["intro"])
s, ch, _ = j("/api/chat", "POST", {"persona": "brightsmile", "sid": "c" * 20, "site": True, "messages": [{"role": "user", "content": "factcheck"}]})
check("chat uses the new business's facts (no deploy)", s == 200 and ch["reply"] == "FACT:no", ch)
s, ch, _ = j("/api/chat", "POST", {"persona": "brightsmile", "sid": "c" * 20, "messages": [{"role": "user", "content": "factcheck"}]})
graph()

print("its own dashboard")
k = cr["key"]
s, me, _ = j("/api/dash/me", key=k)
check("its key opens only its own dashboard", s == 200 and [p["id"] for p in me["personas"]] == ["brightsmile"] and me["personas"][0]["accent"] == "#7A1FA2", me)
s, st, _ = j("/api/dash/settings?persona=brightsmile", key=k)
check("business info shows clinic fields, old text, greeting and buttons", s == 200 and st["client"] and st["type"] == "clinic" and "ZEBRA-77" in st["info"]["other"] and st["quick"] == ["Book now", "Fees", "Where are you"] and st["staff"] == ["923007654321"], st)
s, sv, _ = j("/api/dash/settings?persona=brightsmile", "POST", {"info": {"services": [{"item": "Scaling", "price": "Rs 4,000"}], "other": "Code ZEBRA-42"}, "staff": ["03007654321"], "intro": "Welcome to Bright Smile.", "quick": ["Book", "Fees"]}, key=k)
check("the business edits its own info", s == 200, sv)
time.sleep(0.3)
s, ch, _ = j("/api/chat", "POST", {"persona": "brightsmile", "sid": "c" * 20, "messages": [{"role": "user", "content": "factcheck"}]})
check("Sara uses the edit right away", ch.get("reply") == "FACT:yes", ch)
check("greeting updated", j("/api/business/brightsmile")[1]["intro"] == "Welcome to Bright Smile.")
check("another business's key cannot read or change this info", j("/api/dash/settings?persona=brightsmile", key="sk_albadar_" + "0" * 24)[0] == 401)
s, ed, _ = j("/api/dash/businesses", "POST", {"existing": True, "id": "brightsmile", "name": "Bright Smile Dental", "type": "clinic", "staff": ["03007654321"], "waPhoneId": "555666777", "accent": "#7A1FA2", "quick": ["Book", "Fees"], "intro": "Welcome to Bright Smile."}, key=ADMIN)
time.sleep(0.3)
s, ch, _ = j("/api/chat", "POST", {"persona": "brightsmile", "sid": "c" * 20, "messages": [{"role": "user", "content": "factcheck"}]})
check("admin edit keeps the business info", ed.get("ok") and ch.get("reply") == "FACT:yes", (ed, ch))

print("WhatsApp status")
s, w1, _ = j("/api/dash/whatsapp?persona=brightsmile", key=k)
check("connected number: shown with its name, no Meta detail for the business", s == 200 and w1["state"] == "connected" and w1["name"] == "Bright Smile Dental" and "detail" not in w1, w1)
s, w2, _ = j("/api/dash/whatsapp?persona=nofacts", key=ADMIN)
check("unknown number ID: admin sees Meta's error", w2["state"] == "error" and "does not exist" in w2["detail"], w2)
j("/api/dash/businesses", "POST", {"existing": True, "id": "nofacts", "name": "No Facts Yet", "type": "other", "waPhoneId": "444000444"}, key=ADMIN)
s, w3, _ = j("/api/dash/whatsapp?persona=nofacts", key=ADMIN)
check("a flagged number needs attention", w3["state"] == "attention" and w3["metaStatus"] == "FLAGGED", w3)
s, lst0, _ = j("/api/dash/businesses", key=ADMIN)
nfb = [b for b in lst0["items"] if b["id"] == "nofacts"][0]
check("admin list carries the WhatsApp state and the empty-info flag", nfb["whatsapp"]["state"] == "attention" and nfb["hasInfo"] is False and nfb["staff"] == [] , nfb)

print("its WhatsApp number")
def wa(text, frm="923210001111", pnid="555666777"):
    payload = {"object": "whatsapp_business_account", "entry": [{"id": "W", "changes": [{"field": "messages", "value": {"messaging_product": "whatsapp", "metadata": {"phone_number_id": pnid}, "contacts": [{"profile": {"name": "Hira"}, "wa_id": frm}], "messages": [{"from": frm, "id": f"wamid.S{time.time()}", "timestamp": str(int(time.time())), "type": "text", "text": {"body": text}}]}}]}]}
    r = urllib.request.Request(B + "/webhook", data=json.dumps(payload).encode(), method="POST", headers={"content-type": "application/json"})
    urllib.request.urlopen(r).read(); time.sleep(1.6)
wa("Hi")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
check("its number greets as Bright Smile (set in the dashboard, no Cloudflare setting)", len(g) == 1 and g[0]["interactive"]["body"]["text"] == "Welcome to Bright Smile." and [x["reply"]["title"] for x in g[0]["interactive"]["action"]["buttons"]] == ["Book", "Fees"], g)
wa("Root canal tomorrow 6 pm")
g = [c["body"] for c in graph() if c["body"].get("status") != "read"]
check("booking alert goes to its staff", any(x.get("to") == "923007654321" and "+923210001111" in x["text"]["body"] for x in g), g)

print("a business on its own Meta account")
import hmac, hashlib, sqlite3, glob
OWN = "EAAOwnSchoolToken" + "x" * 60
SECRET = "0123456789abcdef0123456789abcdef"
s, bt, _ = j("/api/dash/businesses", "POST", {"id": "owntok", "name": "Own Account School", "type": "school", "facts": "Name: Own Account School. Fees: Rs 5,000 a month. Timings 8 am to 1 pm.", "waPhoneId": "666777888", "wabaId": "123123123", "waToken": "short", "waAppSecret": "nothex"}, key=ADMIN)
check("bad token and secret are refused", s == 400 and set(bt["fields"]) >= {"waToken", "waAppSecret"}, bt)
s, ot, _ = j("/api/dash/businesses", "POST", {"id": "owntok", "name": "Own Account School", "type": "school", "facts": "Name: Own Account School. Fees: Rs 5,000 a month. Timings 8 am to 1 pm.", "staff": ["0300 9990001"], "waPhoneId": "666777888", "wabaId": "123123123", "waToken": OWN, "waAppSecret": SECRET}, key=ADMIN)
sub = [c for c in graph() if "subscribed_apps" in c["url"]]
check("saving with its token connects Sara to its WhatsApp account", s == 200 and ot["subscribe"] == "ok" and len(sub) == 1 and "/123123123/subscribed_apps" in sub[0]["url"] and sub[0]["auth"] == "Bearer " + OWN, (ot, sub))
s, raw_list, _ = j("/api/dash/businesses", key=ADMIN)
ob = [b for b in raw_list["items"] if b["id"] == "owntok"][0]
check("token and secret are never sent back", ob["waTokenSet"] and ob["waSecretSet"] and ob["wabaId"] == "123123123" and OWN not in json.dumps(raw_list) and SECRET not in json.dumps(raw_list), ob)
dbf = [f for f in glob.glob("/home/claude/sara/.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite") if "metadata" not in f][0]
row = sqlite3.connect(dbf).execute("select wa_token, wa_secret from businesses where id='owntok'").fetchone()
check("stored encrypted in the database", row[0].startswith("v1:") and row[1].startswith("v1:") and OWN not in row[0] and SECRET not in row[1], row)
s, ws, _ = j("/api/dash/whatsapp?persona=owntok", key=ADMIN)
check("status is checked with its own token", ws["state"] == "connected" and ws["ownToken"] is True and ws["name"] == "Own Account School", ws)
def wa_signed(text, secret, pnid="666777888", frm="923215550000"):
    payload = json.dumps({"object": "whatsapp_business_account", "entry": [{"id": "W", "changes": [{"field": "messages", "value": {"messaging_product": "whatsapp", "metadata": {"phone_number_id": pnid}, "contacts": [{"profile": {"name": "Sana"}, "wa_id": frm}], "messages": [{"from": frm, "id": f"wamid.O{time.time()}", "timestamp": str(int(time.time())), "type": "text", "text": {"body": text}}]}}]}]}).encode()
    h = {"content-type": "application/json"}
    if secret: h["x-hub-signature-256"] = "sha256=" + hmac.new(secret.encode(), payload, hashlib.sha256).hexdigest()
    try:
        with urllib.request.urlopen(urllib.request.Request(B + "/webhook", data=payload, method="POST", headers=h)) as r: code = r.status
    except urllib.error.HTTPError as e: code = e.code
    time.sleep(1.6); return code
check("unsigned message for its number is refused", wa_signed("Hi", None) == 401)
check("message signed with a different secret is refused", wa_signed("Hi", "f" * 32) == 401)
graph()
check("message signed with its own app secret is accepted", wa_signed("Hi", SECRET) == 200)
g = [c for c in graph() if c["body"].get("status") != "read"]
check("Sara replies with its own token", len(g) >= 1 and all(c["auth"] == "Bearer " + OWN for c in g) and "Own Account School" in g[0]["body"]["interactive"]["body"]["text"], g)
wa_signed("Visit tomorrow 6 pm please", SECRET)
g = [c for c in graph() if c["body"].get("status") != "read"]
check("staff alert also goes out with its own token", any(c["body"].get("to") == "923009990001" and c["auth"] == "Bearer " + OWN for c in g), [(c["body"].get("to"), c["auth"][:20]) for c in g])
check("other numbers keep using our token (no signature needed without APP_SECRET)", wa_signed("hello", None, pnid="555666777", frm="923215550001") == 200 and all(c["auth"] == "Bearer local-token" for c in graph()))
s, ed, _ = j("/api/dash/businesses", "POST", {"existing": True, "id": "owntok", "name": "Own Account School", "type": "school", "waPhoneId": "666777888", "wabaId": "123123123", "staff": ["0300 9990001"]}, key=ADMIN)
s, l2, _ = j("/api/dash/businesses", key=ADMIN)
ob2 = [b for b in l2["items"] if b["id"] == "owntok"][0]
check("editing without a new token keeps the saved one", ob2["waTokenSet"] and ob2["waSecretSet"] and ed.get("subscribe") is None, ob2)
j("/api/dash/businesses", "POST", {"existing": True, "id": "owntok", "name": "Own Account School", "type": "school", "waPhoneId": "666777888", "clearWaToken": True, "clearWaAppSecret": True}, key=ADMIN)
s, ws2, _ = j("/api/dash/whatsapp?persona=owntok", key=ADMIN)
check("after removing its token it falls back to ours (which cannot reach that number)", ws2["state"] == "error" and ws2["ownToken"] is False, ws2)
s, ot3, _ = j("/api/dash/businesses", "POST", {"existing": True, "id": "owntok", "name": "Own Account School", "type": "school", "waPhoneId": "666777888", "wabaId": "123123123", "waToken": "EAAWrongToken" + "y" * 50}, key=ADMIN)
check("a token that cannot manage the account shows Meta's reason", ot3["subscribe"] and "Permissions error" in ot3["subscribe"], ot3)
graph()

print("pause")
check("pause works", j("/api/dash/businesses/status", "POST", {"id": "brightsmile", "status": "paused"}, key=ADMIN)[1].get("ok") is True)
time.sleep(0.3)
s, ch, _ = j("/api/chat", "POST", {"persona": "brightsmile", "sid": "c" * 20, "messages": [{"role": "user", "content": "hello"}]})
check("paused: website chat refuses", s == 403 and ch["error"] == "paused", ch)
wa("hello again")
check("paused: WhatsApp stays silent (no demo menu)", [c for c in graph() if c["body"].get("status") != "read"] == [])
check("paused shows in public info", j("/api/business/brightsmile")[1]["status"] == "paused")
j("/api/dash/businesses/status", "POST", {"id": "brightsmile", "status": "active"}, key=ADMIN)
s, lst, _ = j("/api/dash/businesses", key=ADMIN)
bs = [b for b in lst["items"] if b["id"] == "brightsmile"][0]
check("usage counted for billing (website + WhatsApp, not demo)", bs["chats30"] == 3 and bs["waiting"] == 1, bs)
check("unknown business 404", j("/api/business/nosuchbiz")[0] == 404)
print("\nSAAS:", "ALL PASSED" if not fails else f"{len(fails)} FAILED: {fails}")
