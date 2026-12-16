import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { scripted } from './brain.mjs';

// Build a test copy of the worker that also exports its internals.
const src = readFileSync(new URL('../dist/_worker.js', import.meta.url), 'utf8');
writeFileSync(new URL('./_worker.test-copy.mjs', import.meta.url), src + '\nexport { parseReply, extractText, normalizeHistory, systemPrompt, PERSONAS, detectPersona, cleanHistory, inventedPrices, review, safeFallback, personaFromRow, TYPES, defaultIntro };\n');
const mod = await import('./_worker.test-copy.mjs');
const worker = mod.default;

let passed = 0;
const test = async (name, fn) => { try { await fn(); passed++; console.log('  ok  ' + name); } catch (e) { console.log('FAIL  ' + name + '\n      ' + (e.stack || e)); process.exitCode = 1; } };

/* ---------- mocks ---------- */
const graphCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url.startsWith('https://graph.facebook.com/')) {
    graphCalls.push({ url, auth: init.headers.authorization, body: JSON.parse(init.body) });
    return new Response(JSON.stringify({ messages: [{ id: 'wamid.out' }] }), { status: 200 });
  }
  throw new Error('unexpected fetch ' + url);
};
const kvData = new Map();
const KV = { get: async (k, t) => (kvData.has(k) ? JSON.parse(kvData.get(k)) : null), put: async (k, v, o) => { assert.equal(o.expirationTtl, 172800); kvData.set(k, v); } };
const shapes = {
  '@cf/zai-org/glm-4.7-flash': (t) => ({ id: 'x', choices: [{ message: { role: 'assistant', content: t, reasoning_content: 'thinking...' } }], usage: {} }),
  '@cf/openai/gpt-oss-120b': (t) => ({ response: t }),
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': (t) => ({ response: '<think>hmm</think>' + t }),
};
const aiCalls = [];
const AI = { run: async (model, input) => { aiCalls.push({ model, input }); return (shapes[model] || ((t) => t))(scripted(input.messages)); } };
const baseEnv = () => ({ AI, KV, WHATSAPP_TOKEN: 'test-token', VERIFY_TOKEN: 'my verify phrase', ASSETS: { fetch: async () => new Response('<html>__ORIGIN__/og.png</html>', { headers: { 'content-type': 'text/html; charset=utf-8', etag: 'x' } }) } });
const waits = [];
const ctx = { waitUntil: (p) => waits.push(p) };
const settle = async () => { while (waits.length) await waits.shift(); };

let seq = 0;
const inbound = (msg, from = '923001234567') => ({ object: 'whatsapp_business_account', entry: [{ id: 'WABA', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { display_phone_number: '15550001111', phone_number_id: '111222333' }, contacts: [{ profile: { name: 'Tester' }, wa_id: from }], messages: [{ from, id: msg.id || 'wamid.' + ++seq, timestamp: String(msg.timestamp || Math.floor(Date.now() / 1000)), ...msg }] } }] }] });
const textMsg = (body, extra = {}) => ({ type: 'text', text: { body }, ...extra });
const buttonMsg = (id, title) => ({ type: 'interactive', interactive: { type: 'button_reply', button_reply: { id, title } } });
async function post(env, payload, headers = {}) {
  const res = await worker.fetch(new Request('https://demo.example/webhook', { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof payload === 'string' ? payload : JSON.stringify(payload) }), env, ctx);
  await settle();
  return res;
}
const chat = (env, body, headers = {}) => worker.fetch(new Request('https://demo.example/api/chat', { method: 'POST', headers: { 'content-type': 'application/json', 'cf-connecting-ip': headers.ip || '1.1.1.1', ...headers }, body: JSON.stringify(body) }), env, ctx);
const sent = () => graphCalls.splice(0).map((c) => c.body);
const visible = (list) => list.filter((b) => b.status !== 'read');

/* ---------- pure functions ---------- */
console.log('pure functions');
await test('parseReply pulls a booking tag and converts markdown bold', () => {
  const r = mod.parseReply('**Booked** for you.\n\n[[BOOK: name=Ali Khan; for=Root canal; when=Sat 28 Nov, 6:00 pm]]', mod.PERSONAS.clinic);
  assert.equal(r.text, '*Booked* for you.\n\n*Appointment booked:* Sat 28 Nov, 6:00 pm');
  assert.deepEqual(r.actions.booking, { name: 'Ali Khan', for: 'Root canal', when: 'Sat 28 Nov, 6:00 pm' });
});
await test('parseReply ignores an incomplete booking tag', () => {
  const r = mod.parseReply('Ok [[BOOK: name=Ali]]', mod.PERSONAS.clinic);
  assert.equal(r.actions.booking, undefined);
  assert.equal(r.text, 'Ok');
});
await test('parseReply handles location, handover and tag-only replies', () => {
  assert.equal(mod.parseReply('Here.\n[[LOCATION]]', mod.PERSONAS.clinic).actions.location, true);
  assert.equal(mod.parseReply('x [[ handover : upset about bill ]]', mod.PERSONAS.clinic).actions.handover, 'upset about bill');
  assert.match(mod.parseReply('[[LOCATION]]', mod.PERSONAS.school).text, /location/i);
  assert.match(mod.parseReply('[[BOOK: name=A B; for=Visit; when=Mon 10 am]]', mod.PERSONAS.school).text, /campus visit is booked for Mon 10 am/);
});
await test('parseReply accepts tags that lost their brackets, but not ordinary sentences', () => {
  const live = mod.parseReply('Kal shaam 6 baje theek hai, Mr Ahmed Raza. Aapko 6 baje ka slot mil jayega.\nBOOK: name=Ahmed Raza; for=toothache; when=Saturday, 28 November 2026, 6:00 pm', mod.PERSONAS.clinic);
  assert.deepEqual(live.actions.booking, { name: 'Ahmed Raza', for: 'toothache', when: 'Saturday, 28 November 2026, 6:00 pm' });
  assert.equal(live.text, 'Kal shaam 6 baje theek hai, Mr Ahmed Raza. Aapko 6 baje ka slot mil jayega.\n\n*Appointment booked:* Saturday, 28 November 2026, 6:00 pm');
  assert.equal(mod.parseReply('Here you go.\nLOCATION', mod.PERSONAS.clinic).actions.location, true);
  assert.equal(mod.parseReply('One moment.\nHANDOVER: wants the dentist', mod.PERSONAS.clinic).actions.handover, 'wants the dentist');
  assert.equal(mod.parseReply('Sure. [BOOK: name=A B; for=Filling; when=Mon 5 pm]', mod.PERSONAS.clinic).actions.booking.for, 'Filling');
  const plain = mod.parseReply('Location: Plot 12, Main Road.\nOur location is easy to find. To book: call us.\nHandover: none', mod.PERSONAS.clinic);
  assert.deepEqual(plain.actions, {}); assert.match(plain.text, /^Location: Plot 12/); assert.match(plain.text, /Handover: none$/);
});
await test('parseReply drops handovers that are only about closed days or missing details', () => {
  const P = mod.PERSONAS.clinic;
  for (const r of ['closed on Sunday', 'scheduling conflict', 'need more info', 'needs the name', 'requested time outside timings'])
    assert.equal(mod.parseReply('Sorry.\n[[HANDOVER: ' + r + ']]', P).actions.handover, undefined, r);
  for (const r of ['emergency pain and swelling', 'wants to talk to the dentist', 'fee concession request due to job loss', 'asked about veneers, not in facts', 'upset about waiting time', ''])
    assert.ok(mod.parseReply('One moment.\n[[HANDOVER: ' + r + ']]', P).actions.handover, r);
});
await test('parseReply adds the day and time when the confirmation sentence left them out', () => {
  const P = mod.PERSONAS.school;
  const vague = mod.parseReply('Yes, I can book a campus visit for you.\n[[BOOK: name=Imran Qureshi; for=Campus visit, Grade 7; when=Saturday 28 November, 11:00 am]]', P);
  assert.equal(vague.text, 'Yes, I can book a campus visit for you.\n\n*Campus visit booked:* Saturday 28 November, 11:00 am');
  assert.equal(mod.parseReply('See you Saturday 28 November at 11 am.\n[[BOOK: name=I Q; for=Visit; when=Saturday 28 November, 11:00 am]]', P).text, 'See you Saturday 28 November at 11 am.');
  const clear = mod.parseReply('Confirmed for Saturday 28 November at 11:00 am.\n[[BOOK: name=Imran Qureshi; for=Campus visit; when=Saturday 28 November, 11:00 am]]', P);
  assert.equal(clear.text, 'Confirmed for Saturday 28 November at 11:00 am.');
});
await test('inventedPrices flags only amounts missing from the fact sheet', () => {
  const C = mod.PERSONAS.clinic, S = mod.PERSONAS.school;
  assert.deepEqual(mod.inventedPrices('Root canal is Rs 15,000 to Rs 25,000. Consultation Rs. 1500. Usually 2 visits, 30 November, 6:00 pm.', C), []);
  assert.deepEqual(mod.inventedPrices('We do veneers. The cost is from Rs 25,000 per tooth and Rs 45,000 for premium.', C), ['45000']);
  assert.deepEqual(mod.inventedPrices('Veneers ki fees 40,000 rupay hai', C), ['40000']);
  assert.deepEqual(mod.inventedPrices('\u0641\u06cc\u0633 Rs 9,999 \u06c1\u06d2', C), ['9999']);
  assert.deepEqual(mod.inventedPrices('Grade 3 tuition is Rs 10,500; with sibling discount Rs 9,450.', S), ['9450']);
  assert.deepEqual(mod.inventedPrices('Admission fee Rs 25,000, security deposit Rs 10,000, annual charges Rs 12,000.', S), []);
});
await test('review asks for Roman Urdu on the free brain only; safeFallback matches the language', () => {
  const C = mod.PERSONAS.clinic;
  assert.equal(mod.review('\u0641\u06cc\u0633 Rs 1,500 \u06c1\u06d2', C, {}).length, 1);
  assert.equal(mod.review('\u0641\u06cc\u0633 Rs 1,500 \u06c1\u06d2', C, { ANTHROPIC_API_KEY: 'k' }).length, 0);
  assert.equal(mod.review('Fees Rs 1,500 hai', C, {}).length, 0);
  assert.match(mod.safeFallback([{ role: 'user', content: 'veneers ki fees kitni hai?' }]), /^Is ki confirmed maloomat/);
  assert.match(mod.safeFallback([{ role: 'user', content: 'Do you do veneers?' }]), /^I don't have confirmed details[\s\S]*\[\[HANDOVER: /);
});
await test('parseReply never books while proposing a different day', () => {
  const S = mod.PERSONAS.school;
  const live = mod.parseReply('Parson Sunday hai, lekin hum Sunday ko campus visit nahi karte. Aap Monday 30 November ko 11 baje visit kar sakte hain.\n[[BOOK: name=Kamran Yousuf; for=Campus visit, KG; when=Monday 30 November, 11:00 am]]', S);
  assert.equal(live.actions.booking, undefined); assert.match(live.text, /Kya main yeh book kar doon\?$/);
  const en = mod.parseReply('Sorry, we are closed on Sundays. How about Monday 30 November, 11:00 am?\n[[BOOK: name=B S; for=Check-up; when=Monday 30 November, 11:00 am]]', mod.PERSONAS.clinic);
  assert.equal(en.actions.booking, undefined); assert.match(en.text, /11:00 am\?$/);
  const ok = mod.parseReply('Theek hai, Usman Ali. Kal, Saturday 28 November ko shaam 7 baje aapka appointment fix kar diya gaya hai.\n[[BOOK: name=Usman Ali; for=Daant ka dard; when=Saturday 28 November, 7:00 pm]]', mod.PERSONAS.clinic);
  assert.equal(ok.actions.booking.name, 'Usman Ali');
});
await test('website bookings carry the phone number, normalised', () => {
  const r = mod.parseReply('Thanks.\n[[BOOK: name=Sana Iqbal; for=Visit; when=Monday 30 November, 10:00 am; phone=0321 5556677]]', mod.PERSONAS.albadar);
  assert.equal(r.actions.booking.phone, '923215556677');
  assert.equal(mod.parseReply('x\n[[BOOK: name=A B; for=V; when=Mon 1 Dec, 10 am; phone=12345]]', mod.PERSONAS.albadar).actions.booking.phone, undefined);
  assert.match(mod.systemPrompt(mod.PERSONAS.albadar, false, true), /This chat is on the website[\s\S]*phone=<their WhatsApp number>/);
  assert.doesNotMatch(mod.systemPrompt(mod.PERSONAS.albadar), /phone=/);
});
await test('extractText reads every response shape', () => {
  assert.equal(mod.extractText('plain'), 'plain');
  assert.equal(mod.extractText({ response: ' a ' }), 'a');
  assert.equal(mod.extractText({ choices: [{ message: { content: 'b' } }] }), 'b');
  assert.equal(mod.extractText({ choices: [{ message: { content: [{ type: 'text', text: 'c1' }, { type: 'text', text: 'c2' }] } }] }), 'c1c2');
  assert.equal(mod.extractText({ output: [{ type: 'reasoning', content: [] }, { type: 'message', content: [{ type: 'output_text', text: 'd' }] }] }), 'd');
  assert.equal(mod.extractText({ content: [{ type: 'text', text: 'e' }] }), 'e');
  assert.equal(mod.extractText({ response: '<think>plan</think>f' }), 'f');
  assert.equal(mod.extractText({ response: 'still thinking</think>g' }), 'g');
  assert.equal(mod.extractText({ choices: [{ message: { content: null } }] }), '');
  assert.equal(mod.extractText(null), '');
});
await test('normalizeHistory drops a leading assistant turn and merges repeats', () => {
  const h = mod.normalizeHistory([{ role: 'assistant', content: 'intro' }, { role: 'user', content: 'a' }, { role: 'user', content: 'b' }, { role: 'assistant', content: 'c' }, { role: 'system', content: 'x' }]);
  assert.deepEqual(h, [{ role: 'user', content: 'a\nb' }, { role: 'assistant', content: 'c' }]);
});
await test('cleanHistory caps size and rejects junk', () => {
  const many = Array.from({ length: 40 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'user', content: 'm' + i }));
  assert.equal(mod.cleanHistory(many).length, 16);
  assert.equal(mod.cleanHistory([{ role: 'user', content: 'x'.repeat(5000) }])[0].content.length, 600);
  assert.deepEqual(mod.cleanHistory([{ role: 'system', content: 'hack' }, { role: 'user', content: 7 }, null]), []);
  assert.deepEqual(mod.cleanHistory('nope'), []);
});
await test('detectPersona', () => {
  assert.equal(mod.detectPersona('Dental clinic demo'), 'clinic');
  assert.equal(mod.detectPersona('school admission ka process?'), 'school');
  assert.equal(mod.detectPersona('hello'), null);
  assert.equal(mod.detectPersona('DHA mein 3 bed flat rent par chahiye'), 'realestate');
  assert.equal(mod.inventedPrices('L-02 is Rs 4.2 crore (Rs 42,000,000). R-01 rent Rs 1,50,000 a month.', mod.PERSONAS.realestate).length, 0);
  assert.deepEqual(mod.inventedPrices('That flat is Rs 39,000,000 after discount.', mod.PERSONAS.realestate), ['39000000']);
});
await test('system prompt carries facts, date and tag rules', () => {
  const p = mod.systemPrompt(mod.PERSONAS.school);
  assert.match(p, /Crescent Grammar School/); assert.match(p, /\[\[BOOK:/);
  assert.match(p, /Urdu script message: reply in Roman Urdu/); assert.match(mod.systemPrompt(mod.PERSONAS.school, true), /Urdu script message: reply in Urdu script\./); assert.match(p, /Rs 25,000/);
  assert.match(p, /CALENDAR \(Pakistan time, year 20\d\d; it is \d+:\d\d [AP]M now\)/);
  const days = [...p.matchAll(/^- (?:Today: |Tomorrow: |Day after tomorrow: )?(\w+day) (\d+) (\w+)$/gm)];
  assert.equal(days.length, 14);
  const names = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
  for (let i = 1; i < days.length; i++) assert.equal(names.indexOf(days[i][1]), (names.indexOf(days[i - 1][1]) + 1) % 7); // consecutive weekdays
  const pk = new Date(Date.now() + 5 * 3600 * 1000); // Pakistan is UTC+5 all year
  assert.equal(days[0][1], names[pk.getUTCDay()]); assert.equal(Number(days[0][2]), pk.getUTCDate());
  assert.match(p, /when=\w+day \d+ \w+, 11:30 am\]\]/); assert.doesNotMatch(p, /when=Sunday/); assert.doesNotMatch(p, /undefined|NaN|\$\{/);
});
await test('button titles fit WhatsApp limits (3 buttons, 20 chars, body 1024)', () => {
  for (const p of Object.values(mod.PERSONAS)) { assert.ok(p.quick.length <= 3); for (const q of p.quick) assert.ok(q.title.length <= 20, q.title); assert.ok(p.intro.length <= 1024); }
});

/* ---------- webhook ---------- */
console.log('webhook');
await test('GET verification echoes the challenge only for the right phrase', async () => {
  const env = baseEnv();
  const ok = await worker.fetch(new Request('https://demo.example/webhook?hub.mode=subscribe&hub.verify_token=my%20verify%20phrase&hub.challenge=1158201444'), env, ctx);
  assert.equal(ok.status, 200); assert.equal(await ok.text(), '1158201444');
  const bad = await worker.fetch(new Request('https://demo.example/webhook?hub.mode=subscribe&hub.verify_token=wrong&hub.challenge=1'), env, ctx);
  assert.equal(bad.status, 403);
  const unset = await worker.fetch(new Request('https://demo.example/webhook?hub.mode=subscribe&hub.verify_token=undefined&hub.challenge=1'), { ...env, VERIFY_TOKEN: undefined }, ctx);
  assert.equal(unset.status, 403);
});
await test('signature is enforced when APP_SECRET is set', async () => {
  const env = { ...baseEnv(), APP_SECRET: 'shh' };
  const body = JSON.stringify(inbound(textMsg('Hi'), '923110000001'));
  assert.equal((await post(env, body)).status, 401);
  assert.equal((await post(env, body, { 'x-hub-signature-256': 'sha256=' + 'a'.repeat(64) })).status, 401);
  assert.equal(sent().length, 0);
  const sig = 'sha256=' + createHmac('sha256', 'shh').update(body).digest('hex');
  assert.equal((await post(env, body, { 'x-hub-signature-256': sig })).status, 200);
  assert.ok(sent().length > 0);
});
await test('first message gets the menu, read receipt and typing indicator', async () => {
  const env = baseEnv();
  const res = await post(env, inbound(textMsg('Hi', { id: 'wamid.first' })));
  assert.equal(res.status, 200); assert.equal(await res.text(), 'EVENT_RECEIVED');
  const out = sent();
  const read = out.find((b) => b.status === 'read');
  assert.deepEqual(read, { messaging_product: 'whatsapp', status: 'read', message_id: 'wamid.first', typing_indicator: { type: 'text' } });
  const menu = visible(out)[0];
  assert.equal(menu.type, 'interactive'); assert.equal(menu.to, '923001234567');
  assert.deepEqual(menu.interactive.action.buttons.map((b) => b.reply.id), ['p:clinic', 'p:school', 'p:realestate']);
});
await test('uses the bearer token and the v26.0 phone-number endpoint', async () => {
  await post(baseEnv(), inbound(textMsg('Hi'), '923110000002'));
  const call = graphCalls[0];
  assert.equal(call.url, 'https://graph.facebook.com/v26.0/111222333/messages'); assert.equal(call.auth, 'Bearer test-token');
  sent();
});
await test('picking the clinic sends its intro with three quick replies', async () => {
  await post(baseEnv(), inbound(buttonMsg('p:clinic', 'Dental clinic')));
  const intro = visible(sent())[0];
  assert.match(intro.interactive.body.text, /Smile Point Dental Clinic/);
  assert.deepEqual(intro.interactive.action.buttons.map((b) => b.reply.title), ['Book appointment', 'Treatment fees', 'Timings & location']);
});
await test('a question is answered by the AI with conversation memory', async () => {
  const env = baseEnv();
  await post(env, inbound(buttonMsg('q:fees', 'Treatment fees')));
  const out = visible(sent());
  assert.equal(out.length, 1); assert.equal(out[0].type, 'text'); assert.match(out[0].text.body, /Rs 1,500/);
  const session = JSON.parse(kvData.get('wa:923001234567'));
  assert.equal(session.p, 'clinic'); assert.equal(session.h.length, 2);
  assert.equal(aiCalls.at(-1).input.messages[0].role, 'system'); assert.match(aiCalls.at(-1).input.messages[0].content, /Smile Point/); assert.match(aiCalls.at(-1).input.messages[0].content, /reply in Roman Urdu \(Urdu in English letters\)/);
});
await test('a re-delivered message is not answered twice', async () => {
  const env = baseEnv();
  await post(env, inbound(textMsg('fees?', { id: 'wamid.dupe' }))); assert.ok(sent().length > 0);
  await post(env, inbound(textMsg('fees?', { id: 'wamid.dupe' }))); assert.equal(sent().length, 0);
});
await test('booking flow ends with a confirmation and a front desk alert', async () => {
  const env = baseEnv();
  await post(env, inbound(textMsg('I want to book'))); assert.match(visible(sent())[0].text.body, /full name/);
  await post(env, inbound(textMsg('Ali Khan'))); assert.match(visible(sent())[0].text.body, /which day and time/);
  await post(env, inbound(textMsg('Root canal, tomorrow 6 pm')));
  const out = visible(sent());
  assert.equal(out.length, 2);
  assert.match(out[0].text.body, /booked/); assert.doesNotMatch(out[0].text.body, /\[\[/);
  assert.match(out[1].text.body, /Front desk alert \(demo\)/); assert.match(out[1].text.body, /Name: Ali Khan/); assert.match(out[1].text.body, /WhatsApp: \+923001234567/);
  const lastCall = aiCalls.at(-1).input.messages; // the model saw the whole conversation
  assert.ok(lastCall.some((m) => m.role === 'user' && m.content.includes('Ali Khan')));
});
await test('location request sends a pin; markdown bold becomes WhatsApp bold', async () => {
  await post(baseEnv(), inbound(textMsg('where are you located?')));
  const out = visible(sent());
  assert.equal(out[0].type, 'text'); assert.match(out[0].text.body, /\*Timings:\*/); assert.doesNotMatch(out[0].text.body, /\*\*/);
  assert.equal(out[1].type, 'location'); assert.equal(out[1].location.latitude, 24.918); assert.match(out[1].location.name, /demo pin/);
});
await test('handover request sends the staff note', async () => {
  await post(baseEnv(), inbound(textMsg('I want to talk to a human')));
  const out = visible(sent());
  assert.match(out[1].text.body, /Staff handover \(demo\)/); assert.match(out[1].text.body, /Wants to speak to a team member/);
});
await test('an Urdu-script question gets a Roman Urdu answer on the free brain; Roman Urdu stays Roman', async () => {
  await post(baseEnv(), inbound(textMsg('فیس کتنی ہے؟'))); assert.match(visible(sent())[0].text.body, /^Consultation ki fees Rs 1,500 hai/);
  await post(baseEnv(), inbound(textMsg('fees kitni hai?'))); assert.match(visible(sent())[0].text.body, /fees Rs 1,500 hai/);
});
await test('voice notes and images get a polite text-only reply; reactions are ignored', async () => {
  await post(baseEnv(), inbound({ type: 'audio', audio: { id: 'm1', mime_type: 'audio/ogg; codecs=opus', voice: true } }));
  assert.match(visible(sent())[0].text.body, /Voice notes are switched off/);
  await post(baseEnv(), inbound({ type: 'image', image: { id: 'm2' } }));
  assert.match(visible(sent())[0].text.body, /text messages only/);
  await post(baseEnv(), inbound({ type: 'reaction', reaction: { emoji: '👍', message_id: 'x' } }));
  assert.equal(sent().length, 0);
});
await test('"menu" brings back the chooser and clears the conversation', async () => {
  await post(baseEnv(), inbound(textMsg('Menu')));
  assert.equal(visible(sent())[0].interactive.action.buttons.length, 3);
  const s = JSON.parse(kvData.get('wa:923001234567')); assert.equal(s.p, null); assert.equal(s.h.length, 0);
});
await test('a pre-filled "School demo" link opens the school directly', async () => {
  await post(baseEnv(), inbound(textMsg('School demo'), '923330000000'));
  const intro = visible(sent())[0];
  assert.match(intro.interactive.body.text, /Crescent Grammar School/);
  assert.equal(JSON.parse(kvData.get('wa:923330000000')).p, 'school');
});
await test('a first message that names the business type skips the menu', async () => {
  await post(baseEnv(), inbound(textMsg('admission fees kitni hai for grade 3?'), '923440000000'));
  const out = visible(sent()); assert.equal(out[0].type, 'text');
  assert.match(aiCalls.at(-1).input.messages[0].content, /Crescent Grammar School/);
});
await test('stale messages (older than 10 minutes) are skipped', async () => {
  await post(baseEnv(), inbound(textMsg('fees', { timestamp: Math.floor(Date.now() / 1000) - 3600 })));
  assert.equal(sent().length, 0);
});
await test('delivery-status webhooks and other objects send nothing', async () => {
  await post(baseEnv(), { object: 'whatsapp_business_account', entry: [{ changes: [{ field: 'messages', value: { metadata: { phone_number_id: '1' }, statuses: [{ id: 'wamid.x', status: 'failed', recipient_id: '92300', errors: [{ code: 131030 }] }] } }] }] });
  await post(baseEnv(), { object: 'page', entry: [] });
  assert.equal((await post(baseEnv(), 'not json')).status, 400);
  assert.equal(sent().length, 0);
});
await test('an AI failure sends an apology and keeps history clean', async () => {
  const before = JSON.parse(kvData.get('wa:923330000000')).h.length;
  await post(baseEnv(), inbound(textMsg('please explode'), '923330000000'));
  assert.match(visible(sent())[0].text.body, /could not answer just now/);
  assert.equal(JSON.parse(kvData.get('wa:923330000000')).h.length, before);
});
await test('model fallback: a failing first model falls through to the next', async () => {
  const flaky = { run: async (model, input) => { if (model.includes('gpt-oss')) throw new Error('5035 paid plan'); if (model.includes('llama')) return { response: '' }; return AI.run(model, input); } };
  await post({ ...baseEnv(), AI: flaky }, inbound(textMsg('clinic fees?'), '923990000000'));
  assert.match(visible(sent())[0].text.body, /Rs 1,500/);
  assert.equal(aiCalls.at(-1).model, '@cf/zai-org/glm-4.7-flash');
});
await test('a reply with stray Chinese letters is retried, then cleaned if it happens twice', async () => {
  let n = 0;
  const once = { run: async () => ({ response: ++n === 1 ? 'Scaling \u4e39 Rs 5,000' : 'Scaling Rs 5,000' }) };
  await post({ ...baseEnv(), AI: once }, inbound(textMsg('clinic fees?'), '923770000000'));
  assert.equal(visible(sent()).at(-1).text.body, 'Scaling Rs 5,000'); assert.equal(n, 2);
  let m = 0;
  const always = { run: async () => { m++; return { response: 'Fees \u4e39 Rs 5,000' }; } };
  await post({ ...baseEnv(), AI: always }, inbound(textMsg('fees?'), '923770000000'));
  assert.equal(visible(sent()).at(-1).text.body, 'Fees  Rs 5,000'); assert.equal(m, 2);
});
await test('an invented price is corrected on a second pass, and never sent if it survives', async () => {
  const calls = [];
  const fixes = { run: async (model, input) => { calls.push(input.messages); return { response: calls.length === 1 ? 'We do veneers from Rs 45,000 per tooth.' : 'I do not have veneer prices. Our team will confirm.\n[[HANDOVER: veneers, not in facts]]' }; } };
  let r = await (await chat({ ...baseEnv(), AI: fixes }, { persona: 'clinic', messages: [{ role: 'user', content: 'Do you do veneers?' }] }, { ip: '7.7.7.1' })).json();
  assert.equal(r.reply, 'I do not have veneer prices. Our team will confirm.'); assert.equal(r.corrected, true); assert.match(r.handover, /veneers/);
  assert.equal(calls.length, 2); assert.equal(calls[1].at(-2).role, 'assistant'); assert.match(calls[1].at(-1).content, /Rs 45000[\s\S]*not in the BUSINESS FACTS/);
  const stubborn = { run: async () => ({ response: 'Veneers cost Rs 45,000.' }) };
  r = await (await chat({ ...baseEnv(), AI: stubborn }, { persona: 'clinic', messages: [{ role: 'user', content: 'veneers ki fees kitni hai?' }] }, { ip: '7.7.7.2' })).json();
  assert.match(r.reply, /^Is ki confirmed maloomat/); assert.doesNotMatch(r.reply, /45/); assert.match(r.handover, /not in the fact sheet/);
  await post({ ...baseEnv(), AI: stubborn }, inbound(textMsg('clinic: do you do veneers?'), '923880000000'));
  const out = visible(sent()); assert.match(out[0].text.body, /^I don't have confirmed details/); assert.match(out[1].text.body, /Staff handover/); assert.doesNotMatch(JSON.stringify(out), /45,000/);
});
await test('an Urdu-script draft is rewritten in Roman Urdu on the free brain, kept on a strong brain', async () => {
  let n = 0;
  const ai = { run: async () => ({ response: ++n % 2 === 1 ? '\u0641\u06cc\u0633 Rs 1,500 \u06c1\u06d2' : 'Fees Rs 1,500 hai.' }) };
  const r = await (await chat({ ...baseEnv(), AI: ai }, { persona: 'clinic', messages: [{ role: 'user', content: '\u0641\u06cc\u0633\u061f' }] }, { ip: '7.7.7.3' })).json();
  assert.equal(r.reply, 'Fees Rs 1,500 hai.'); assert.equal(n, 2);
});
await test('Al-Badar: detected by name, fees go to the office, a locked number never shows the menu', async () => {
  assert.equal(mod.detectPersona('Al-Badar school demo'), 'albadar');
  assert.equal(mod.detectPersona('albadr'), 'albadar');
  assert.deepEqual(mod.inventedPrices('Monthly fee is Rs 6,000', mod.PERSONAS.albadar), ['6000']);
  const v = mod.parseReply('Sure, Saima. Your visit is set for Tuesday 1 December at 10 am.\n[[BOOK: name=Saima Rehman; for=Campus visit, Class 2; when=Tuesday 1 December, 10:00 am]]', mod.PERSONAS.albadar);
  assert.match(v.text, /admissions office will confirm the visit time/);
  const r = mod.parseReply('Theek hai Saima Bibi, hum aapka Block 9 campus visit Tuesday ko 10 baje confirm kar dete hain.\n[[BOOK: name=Saima Rehman; for=Campus visit; when=Tuesday 1 December, 10:00 am]]', mod.PERSONAS.albadar);
  assert.match(r.text, /Admissions office aap se isi WhatsApp par visit ka time confirm karega\.$/); assert.equal(v.actions.booking.name, 'Saima Rehman');
  const env = { ...baseEnv(), PHONE_PERSONAS: '444555666:albadar' };
  const lock = (m) => ({ ...inbound(m, '923112223334'), entry: [{ id: 'W', changes: [{ field: 'messages', value: { messaging_product: 'whatsapp', metadata: { phone_number_id: '444555666' }, messages: [{ from: '923112223334', id: 'wamid.L' + ++seq, timestamp: String(Math.floor(Date.now() / 1000)), ...m }] } }] }] });
  await post(env, lock(textMsg('Assalam o Alaikum')));
  let out = visible(sent()); assert.equal(out.length, 1); assert.match(out[0].interactive.body.text, /Al-Badar School/);
  await post(env, lock(textMsg('menu')));
  out = visible(sent()); assert.equal(out[0].type, 'text'); assert.match(aiCalls.at(-1).input.messages[0].content, /Al-Badar School/);
  await post(env, lock(textMsg('clinic demo')));
  assert.match(aiCalls.at(-1).input.messages[0].content, /Al-Badar School/); sent();
  const s = (await (await worker.fetch(new Request('https://demo.example/api/status'), env, ctx)).json()); assert.equal(s.lockedNumbers, 1);
});
await test('works without KV (in-memory chat memory)', async () => {
  const env = { ...baseEnv(), KV: undefined };
  await post(env, inbound(buttonMsg('p:school', 'School'), '923550000000')); assert.match(visible(sent())[0].interactive.body.text, /Crescent/);
  await post(env, inbound(textMsg('fee structure?'), '923550000000')); assert.equal(visible(sent())[0].type, 'text');
});
await test('no reply is attempted without WHATSAPP_TOKEN', async () => {
  await post({ ...baseEnv(), WHATSAPP_TOKEN: undefined }, inbound(textMsg('Hi'), '923660000000'));
  assert.equal(sent().length, 0);
});

/* ---------- web demo API ---------- */
console.log('web demo API');
await test('chat returns a reply plus booking, location and handover data', async () => {
  const env = baseEnv();
  let r = await (await chat(env, { persona: 'clinic', messages: [{ role: 'assistant', content: 'intro' }, { role: 'user', content: 'Root canal tomorrow 6 pm' }] })).json();
  assert.match(r.reply, /booked/); assert.equal(r.booking.name, 'Ali Khan'); assert.equal(r.location, null); assert.match(r.raw, /\[\[BOOK/); assert.equal(r.model, '@cf/openai/gpt-oss-120b');
  r = await (await chat(env, { persona: 'school', messages: [{ role: 'user', content: 'where is the campus?' }] })).json();
  assert.equal(r.location.latitude, 24.9263);
  r = await (await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'staff please' }] })).json();
  assert.match(r.handover, /team member/);
});
await test('chat honours an allowed model override and ignores others', async () => {
  const env = baseEnv();
  let r = await (await chat(env, { persona: 'clinic', model: '@cf/zai-org/glm-4.7-flash', messages: [{ role: 'user', content: 'fees' }] })).json();
  assert.equal(r.model, '@cf/zai-org/glm-4.7-flash');
  r = await (await chat(env, { persona: 'clinic', model: '@cf/evil/expensive', messages: [{ role: 'user', content: 'fees' }] })).json();
  assert.equal(r.model, '@cf/openai/gpt-oss-120b');
});
await test('chat validates input', async () => {
  const env = baseEnv();
  assert.equal((await chat(env, { persona: 'bank', messages: [{ role: 'user', content: 'x' }] })).status, 400);
  assert.equal((await chat(env, { persona: 'clinic', messages: [] })).status, 400);
  assert.equal((await chat(env, { persona: 'clinic', messages: [{ role: 'assistant', content: 'x' }] })).status, 400);
  assert.equal((await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] }, { origin: 'https://evil.example' })).status, 403);
  assert.equal((await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] }, { origin: 'https://demo.example' })).status, 200);
  const bad = await worker.fetch(new Request('https://demo.example/api/chat', { method: 'POST', body: '{', headers: { 'cf-connecting-ip': '1.1.1.2' } }), env, ctx);
  assert.equal(bad.status, 400);
});
await test('chat reports AI trouble as 503 and rate-limits a noisy visitor', async () => {
  const env = baseEnv();
  assert.equal((await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'explode' }] })).status, 503);
  assert.equal((await chat({ ...env, AI: undefined }, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] })).status, 503);
  let last;
  for (let i = 0; i < 41; i++) last = await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] }, { ip: '9.9.9.9' });
  assert.equal(last.status, 429);
  assert.equal((await chat(env, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] }, { ip: '8.8.8.8' })).status, 200);
});
await test('personas and status endpoints expose no secrets', async () => {
  const env = { ...baseEnv(), APP_SECRET: 'shh' };
  const p = await (await worker.fetch(new Request('https://demo.example/api/personas'), env, ctx)).json();
  assert.deepEqual(p.personas.map((x) => x.id), ['clinic', 'school', 'realestate', 'albadar', 'usdental', 'usrealty']); assert.equal(p.personas[3].hidden, true); assert.equal(p.owner.wa, '923020311160'); assert.equal(p.personas[0].facts, undefined);
  const s = await worker.fetch(new Request('https://demo.example/api/status'), env, ctx);
  const text = await s.text();
  assert.doesNotMatch(text, /test-token|shh|verify phrase/);
  assert.deepEqual(JSON.parse(text), { ok: true, brain: 'workers-ai', models: ['@cf/openai/gpt-oss-120b', '@cf/meta/llama-3.3-70b-instruct-fp8-fast', '@cf/zai-org/glm-4.7-flash'], chatMemory: 'kv', whatsappToken: true, verifyToken: true, signatureCheck: true, graphVersion: 'v26.0', lockedNumbers: 0 });
});
await test('the page is served with its own origin filled in', async () => {
  const res = await worker.fetch(new Request('https://sara.example/?demo=school'), baseEnv(), ctx);
  assert.equal(await res.text(), '<html>https://sara.example/og.png</html>'); assert.equal(res.headers.get('etag'), null); assert.equal(res.headers.get('x-robots-tag'), 'noindex');
  assert.equal((await worker.fetch(new Request('https://sara.example/api/nope'), baseEnv(), ctx)).status, 404);
});

/* ---------- other brains ---------- */
console.log('other brains');
await test('Anthropic and OpenAI-compatible providers are called correctly', async () => {
  const calls = [];
  const saved = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), headers: init.headers, body: JSON.parse(init.body) });
    if (String(url).includes('anthropic')) return new Response(JSON.stringify({ content: [{ type: 'text', text: 'Claude says Rs 1,500' }] }));
    return new Response(JSON.stringify({ choices: [{ message: { content: 'Compat says Rs 1,500' } }] }));
  };
  try {
    let r = await (await chat({ ...baseEnv(), ANTHROPIC_API_KEY: 'k1' }, { persona: 'clinic', messages: [{ role: 'assistant', content: 'intro' }, { role: 'user', content: 'fees' }] })).json();
    assert.equal(r.reply, 'Claude says Rs 1,500');
    assert.equal(calls[0].url, 'https://api.anthropic.com/v1/messages'); assert.equal(calls[0].headers['x-api-key'], 'k1'); assert.equal(calls[0].headers['anthropic-version'], '2023-06-01');
    assert.equal(calls[0].body.messages[0].role, 'user'); assert.match(calls[0].body.system, /Smile Point/); assert.match(calls[0].body.system, /reply in Urdu script\./); assert.equal(calls[0].body.model, 'claude-haiku-5-5');
    r = await (await chat({ ...baseEnv(), LLM_BASE_URL: 'https://llm.example/v1/', LLM_API_KEY: 'k2', LLM_MODEL: 'm' }, { persona: 'clinic', messages: [{ role: 'user', content: 'fees' }] })).json();
    assert.equal(r.reply, 'Compat says Rs 1,500'); assert.equal(calls[1].url, 'https://llm.example/v1/chat/completions'); assert.equal(calls[1].headers.authorization, 'Bearer k2'); assert.equal(calls[1].body.messages[0].role, 'system');
  } finally { globalThis.fetch = saved; }
});

console.log(`\n${passed} passed${process.exitCode ? ', WITH FAILURES' : ''}`);
