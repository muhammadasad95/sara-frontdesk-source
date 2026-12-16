import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
const src = readFileSync(new URL('../dist/_worker.js', import.meta.url), 'utf8');
writeFileSync(new URL('./_us.test-copy.mjs', import.meta.url), src + '\nexport { parseReply, systemPrompt, PERSONAS, inventedPrices, usCalendar, normalizeUs, normalizePk };\n');
const m = await import('./_us.test-copy.mjs');
let n = 0; const t = async (name, f) => { try { await f(); n++; console.log('  ok  ' + name); } catch (e) { console.log('FAIL  ' + name + '\n' + e.stack); process.exitCode = 1; } };
const D = m.PERSONAS.usdental, R = m.PERSONAS.usrealty;
await t('US prompts carry nothing Pakistani', () => { for (const p of [D, R]) for (const w of [false, true]) { const s = m.systemPrompt(p, false, w) + p.intro; assert.ok(!/urdu|salam|karachi|pakistan|\bRs\b|whatsapp|kal\b|undefined|CNIC|crore/i.test(s), s.match(/urdu|salam|karachi|pakistan|\bRs\b|whatsapp|undefined|CNIC|crore/i)?.[0]); } });
await t('Pakistani prompt unchanged in kind', () => { const s = m.systemPrompt(m.PERSONAS.clinic); assert.ok(/Roman Urdu/.test(s) && /Karachi/.test(s)); });
await t('demo never asks for a phone, site does', () => { assert.ok(/Never ask for a phone number/.test(m.systemPrompt(D))); assert.ok(/phone=<their mobile/.test(m.systemPrompt(D, false, true))); });
await t('calendar over both clock changes and late night', () => {
  for (const iso of ['2027-03-13T04:30:00Z', '2027-03-14T06:59:00Z', '2026-10-31T03:30:00Z', '2026-12-17T04:59:00Z', '2026-12-31T23:00:00Z']) { const c = m.usCalendar('America/New_York', 14, new Date(iso)); assert.equal(new Set(c.list).size, 14); }
  assert.equal(m.usCalendar('America/New_York', 2, new Date('2026-12-17T04:59:00Z')).list[0], 'Wednesday, December 16');
  assert.equal(m.usCalendar('America/New_York', 2, new Date('2026-12-17T05:01:00Z')).list[0], 'Thursday, December 17');
});
await t('price guard', () => {
  const bad = (x, p = D) => m.inventedPrices(x, p).length;
  assert.equal(bad('A crown is $1,250. Root canal $850 to $1,400. Cleaning $110.00, exam 149 dollars'), 0);
  assert.equal(bad('A veneer is $900'), 1); assert.equal(bad('about $1.3k'), 1); assert.equal(bad('1,300 dollars'), 1);
  assert.equal(bad('L-01 is $489,000, the HOA is $260 a month', R), 0); assert.equal(bad('around $490K', R), 1);
});
await t('every price in the facts passes its own guard', () => { for (const p of [D, R]) assert.deepEqual(m.inventedPrices(p.facts, p), []); });
await t('booking tag parses, US phone kept, Pakistani phone rules untouched', () => {
  const r = m.parseReply("You're all set, Jordan. Cleaning on Monday, December 21 at 10:30 am.\n[[BOOK: name=Jordan Ellis; for=Cleaning; when=Monday, December 21, 10:30 am; phone=(614) 555-0199]]", D);
  assert.equal(r.actions.booking.when, 'Monday, December 21, 10:30 am'); assert.equal(r.actions.booking.phone, '16145550199'); assert.ok(!/\[\[/.test(r.text));
  assert.equal(m.normalizeUs('0300 1234567'), ''); assert.equal(m.normalizePk('0300 1234567'), '923001234567');
});
// worker routes
const html = readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
const env = { ASSETS: { fetch: async (r) => { const p = new URL(r.url).pathname; return p === '/' ? new Response(html, { headers: { 'content-type': 'text/html' } }) : new Response('x', { status: 404 }); } }, AI: { run: async () => ({ response: 'A veneer is $900 at our office.' }) } };
const go = (p, i) => m.default.fetch(new Request('https://x.dev' + p, i), env, { waitUntil() {} });
await t('/us serves the US head, / is byte-identical to the source', async () => {
  const us = await (await go('/us')).text(); assert.ok(!/Roman Urdu/.test(us.split('</head>')[0]) && us.includes('dental offices and real estate') && us.includes('https://x.dev/us"') && !us.includes('og:image'));
  assert.equal(await (await go('/')).text(), html.replaceAll('__ORIGIN__', 'https://x.dev'));
});
await t('sara-chat.autobytee.com opens the US demo; the rest is untouched', async () => {
  const at = (u) => m.default.fetch(new Request(u), env, {});
  const r = await at('https://sara-chat.autobytee.com/?demo=usrealty'); assert.equal(r.status, 302); assert.equal(r.headers.get('location'), 'https://sara-chat.autobytee.com/us?demo=usrealty');
  assert.equal((await at('https://sara-chat.autobytee.com/us')).status, 200); assert.equal((await at('https://sara-frontdesk.pages.dev/')).status, 200); assert.equal((await at('https://sara-chat.autobytee.com/webhook')).headers.get('location'), null);
});
await t('an invented price never reaches the visitor', async () => {
  const r = await (await go('/api/chat', { method: 'POST', body: JSON.stringify({ persona: 'usdental', messages: [{ role: 'user', content: 'How much are veneers?' }] }) })).json();
  assert.ok(!/\$900/.test(r.reply) && r.handover, JSON.stringify(r));
});
console.log('US ' + n + ' passed');
