(() => {
  const api = globalThis.browser || globalThis.chrome;
  const state = document.getElementById('state'); const ul = document.getElementById('log'); const none = document.getElementById('none');
  const text = (t) => document.createTextNode(t);
  Promise.resolve(api.runtime.sendMessage('status')).then(show, () => show(null));
  function show(r) {
    if (!r) { state.textContent = 'The extension is still starting. Open this again in a moment.'; return; }
    state.className = 'state ' + (r.connected ? 'ok' : 'bad');
    state.textContent = r.connected ? 'Connected to Violifuse Hub' + (r.pending ? ` (${r.pending} waiting)` : '') : 'Violifuse Hub is not running. Downloads finished now are kept and sent when it opens.';
    ul.replaceChildren(...r.log.map((e) => {
      const li = document.createElement('li'); li.className = e.ok ? '' : 'err';
      const b = document.createElement('b'); b.append(text(e.name)); const s = document.createElement('span'); s.append(text(e.text || ''));
      li.append(b, s); return li;
    }));
    none.hidden = r.log.length > 0;
  }
})();
