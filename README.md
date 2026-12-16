# Sara — AI front desk (WhatsApp + website)

Multi-business SaaS: each business gets Sara on its WhatsApp number and website, plus its own dashboard.
Live: https://sara-frontdesk.pages.dev (Pakistan demo). US demo address: https://sara-chat.autobytee.com

## Layout
- `dist/_worker.js` — the whole backend (Cloudflare Pages advanced mode): WhatsApp webhook, chat API, dashboard API, business registry.
- `dist/index.html` — demo page and the embedded website chat (`/chat/<id>`). `/us` is the US version (English, dollar prices): `/us?demo=usdental`, `/us?demo=usrealty`.
- `dist/dashboard.html` — admin + business dashboard (`/dashboard/...`).
- `dist/widget.js` — one-line website widget.
- `dist/og.png` — link preview image (source: `build/og.html`).
- `test/` — unit, integration, SaaS and browser tests (`npm test`).

## Cloudflare setup (Pages project `sara-frontdesk`)
Bindings: Workers AI `AI`, KV namespace `KV` (chat memory), D1 database `DB` (records).
Secrets:
- `ADMIN_KEY` — admin login; business keys and stored WhatsApp tokens are derived from it. Never change it once clients exist.
- `VERIFY_TOKEN` — Meta webhook verify token.
- Optional: `WHATSAPP_TOKEN`, `APP_SECRET` (our own Meta app), `STAFF_TEMPLATE`, `STAFF_TEMPLATE_LANG`.
Tables are created and migrated automatically on first request; deploys never touch data.

## Deploy
Upload `dist/` (as a zip of its files) via Cloudflare dashboard → Workers & Pages → sara-frontdesk → Create deployment,
or: `npx wrangler pages deploy dist --project-name sara-frontdesk`.

## Test
`npm install`, then `npm test` (needs Python 3 with Playwright + Chrome for the browser suites).
