/*
 * Sara chat widget. Add to any website, just before </body>:
 *   <script src="https://sara-frontdesk.pages.dev/widget.js" data-business="yourid" async></script>
 * Optional: data-label="Admissions help" data-position="left"
 */
(() => {
  if (window.__saraWidget) return;
  window.__saraWidget = true;
  const script = document.currentScript || document.querySelector('script[src*="widget.js"][data-business]');
  const id = script && script.dataset.business;
  if (!id || !/^[a-z][a-z0-9]{2,29}$/.test(id)) return;
  const origin = new URL(script.src, location.href).origin;
  const side = script.dataset.position === 'left' ? 'left' : 'right';

  fetch(origin + '/api/business/' + id)
    .then((r) => (r.ok ? r.json() : null))
    .then((b) => { if (b && b.status !== 'paused') build(b); })
    .catch(() => {});

  function build(b) {
    const accent = /^#[0-9a-f]{6}$/i.test(b.accent || '') ? b.accent : '#0B7A75';
    const label = (script.dataset.label || 'Chat with us').slice(0, 28);
    const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const host = document.createElement('div');
    host.setAttribute('data-sara-widget', id);
    const root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `
<style>
  :host { all: initial; }
  * { box-sizing: border-box; font-family: system-ui, -apple-system, "Segoe UI", Roboto, sans-serif; }
  .fab { position: fixed; ${side}: 18px; bottom: 18px; z-index: 2147483000; display: flex; align-items: center; gap: 10px;
    height: 54px; padding: 0 20px 0 8px; border: 0; border-radius: 999px; background: ${accent}; color: #fff; cursor: pointer;
    font-size: 15px; font-weight: 600; box-shadow: 0 12px 30px -10px rgba(0,0,0,.45); }
  .fab:focus-visible, .x:focus-visible { outline: 3px solid #fff; outline-offset: 2px; box-shadow: 0 0 0 6px ${accent}; }
  .av { width: 38px; height: 38px; border-radius: 50%; background: rgba(255,255,255,.18); display: grid; place-items: center; }
  .av svg { width: 20px; height: 20px; fill: #fff; }
  .panel { position: fixed; ${side}: 18px; bottom: 18px; z-index: 2147483001; width: 380px; height: min(620px, calc(100vh - 36px));
    background: #fff; border-radius: 18px; overflow: hidden; display: none; flex-direction: column; box-shadow: 0 24px 60px -16px rgba(0,0,0,.5); }
  .panel.open { display: flex; }
  .head { background: ${accent}; color: #fff; padding: 12px 12px 12px 16px; display: flex; align-items: center; gap: 10px; }
  .head b { display: block; font-size: 15px; line-height: 1.2; }
  .head span { display: block; font-size: 12px; opacity: .85; }
  .head div { flex: 1; min-width: 0; }
  .x { width: 34px; height: 34px; border-radius: 50%; border: 0; background: rgba(255,255,255,.18); color: #fff; font-size: 20px; line-height: 1; cursor: pointer; }
  iframe { flex: 1; width: 100%; border: 0; background: #fff; }
  @media (max-width: 520px) {
    .panel { inset: 0; width: 100%; height: 100%; border-radius: 0; ${side}: 0; bottom: 0; }
    .fab { ${side}: 12px; bottom: 12px; }
  }
</style>
<button class="fab" type="button" aria-label="${esc(label)}: chat with ${esc(b.business)}">
  <span class="av" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 4h16a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H9l-5 4v-4a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2z"/></svg></span>
  <span>${esc(label)}</span>
</button>
<div class="panel" role="dialog" aria-label="Chat with ${esc(b.business)}">
  <div class="head"><div><b>${esc(b.business)}</b><span>AI assistant · English and Roman Urdu</span></div><button class="x" type="button" aria-label="Close chat">×</button></div>
</div>`;
    document.body.appendChild(host);
    const fab = root.querySelector('.fab'), panel = root.querySelector('.panel'), close = root.querySelector('.x');
    let frame = null;
    const open = () => {
      if (!frame) {
        frame = document.createElement('iframe');
        frame.title = 'Chat with ' + b.business;
        frame.src = origin + '/chat/' + id;
        panel.appendChild(frame);
      }
      panel.classList.add('open');
      fab.style.display = 'none';
      close.focus();
    };
    const shut = () => { panel.classList.remove('open'); fab.style.display = ''; fab.focus(); };
    fab.addEventListener('click', open);
    close.addEventListener('click', shut);
    root.addEventListener('keydown', (e) => { if (e.key === 'Escape') shut(); });
    // Escape pressed inside the chat (iframe) also closes it.
    window.addEventListener('message', (e) => { if (e.origin === origin && e.data && e.data.sara === 'close' && panel.classList.contains('open')) shut(); });
  }
})();
