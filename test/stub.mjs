// Local stand-ins for the AI API and Meta's Graph API, so the worker can run end to end offline.
import http from 'node:http';
import { scripted } from './brain.mjs';
const graph = [];
const OWN = 'EAAOwnSchoolToken' + 'x'.repeat(60); // a business's own Meta token in the tests
http.createServer((req, res) => {
  let raw = '';
  req.on('data', (c) => (raw += c));
  req.on('end', () => {
    const send = (code, obj) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(obj)); };
    if (req.url === '/v1/chat/completions') {
      const body = JSON.parse(raw);
      try { setTimeout(() => send(200, { choices: [{ message: { role: 'assistant', content: scripted(body.messages) } }] }), 600); }
      catch (e) { send(500, { error: String(e) }); }
    } else if (req.url.startsWith('/graph/') && req.method === 'POST' && req.url.includes('/subscribed_apps')) {
      // Subscribing our app to a business's own WhatsApp account: only its own token may do it.
      graph.push({ url: req.url, auth: req.headers.authorization, body: {} });
      if (req.headers.authorization === 'Bearer ' + OWN) send(200, { success: true });
      else send(403, { error: { message: 'Permissions error: this token cannot manage the WhatsApp account', code: 200 } });
    } else if (req.url.startsWith('/graph/') && req.method === 'POST') {
      graph.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      send(200, { messages: [{ id: 'wamid.stub' }] });
    } else if (req.url.startsWith('/graph/') && req.method === 'GET') {
      // Phone number status: two known test numbers, anything else is unknown to "Meta".
      const id = req.url.split('?')[0].split('/').pop();
      const auth = req.headers.authorization;
      if (id === '666777888') {
        if (auth === 'Bearer ' + OWN) send(200, { id, display_phone_number: '+92 333 6667778', verified_name: 'Own Account School', quality_rating: 'GREEN', status: 'CONNECTED' });
        else send(400, { error: { message: `Unsupported get request. Object with ID '${id}' does not exist, cannot be loaded due to missing permissions`, code: 100 } });
      } else if (auth !== 'Bearer local-token') send(401, { error: { message: 'Invalid OAuth access token.', code: 190 } });
      else if (id === '555666777') send(200, { id, display_phone_number: '+92 300 5556667', verified_name: 'Bright Smile Dental', quality_rating: 'GREEN', status: 'CONNECTED', name_status: 'APPROVED' });
      else if (id === '777888999') send(200, { id, display_phone_number: '+92 339 2522327', verified_name: 'Al-Badar School', quality_rating: 'YELLOW', status: 'CONNECTED', name_status: 'APPROVED' });
      else if (id === '444000444') send(200, { id, display_phone_number: '+92 321 4440004', verified_name: 'Flagged', quality_rating: 'RED', status: 'FLAGGED' });
      else send(400, { error: { message: `Unsupported get request. Object with ID '${id}' does not exist`, code: 100 } });
    } else if (req.url === '/_graph') { send(200, graph.splice(0)); }
    else send(404, {});
  });
}).listen(8788, '127.0.0.1', () => console.log('stub on 8788'));
