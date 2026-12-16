#!/bin/bash
# Fresh local database, then every suite in order.
cd /home/claude/sara
pkill -f "wrangler pages dev"; pkill -f stub.mjs; sleep 1; rm -rf .wrangler/state
(nohup node test/stub.mjs > /tmp/stub.log 2>&1 &)
(nohup npx wrangler pages dev dist --port 8787 --ip 127.0.0.1 --kv KV --d1 DB --compatibility-date=2026-11-01 -b LLM_BASE_URL=http://127.0.0.1:8788/v1 -b LLM_API_KEY=local -b GRAPH_BASE=http://127.0.0.1:8788/graph -b WHATSAPP_TOKEN=local-token -b VERIFY_TOKEN=local-phrase -b ADMIN_KEY=test-admin-key-123 -b PHONE_PERSONAS=777888999:albadar > /tmp/wrangler.log 2>&1 &)
pgrep -f "http.server 8790" >/dev/null || (cd /tmp/hostsite && nohup python3 -m http.server 8790 --bind 127.0.0.1 >/dev/null 2>&1 &)
for i in $(seq 1 30); do sleep 2; curl -s -o /dev/null http://127.0.0.1:8787/api/status && break; done
node test/unit.mjs 2>/dev/null | tail -1
node test/us.mjs 2>/dev/null | tail -1
python3 test/integration.py | tail -1
python3 test/saas.py | tail -1
python3 test/ui_dash.py | grep -E "FAIL|DASH UI"
python3 test/ui_widget.py | grep -E "FAIL|WIDGET"
python3 test/ui_embed.py | grep -E "FAIL|EMBED"
(cd test && python3 ui.py | grep -E "FAIL|^UI")
python3 test/ui_us.py | grep -E "FAIL|^US UI"
