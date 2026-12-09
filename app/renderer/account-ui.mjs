// The Account section every app shows in its settings: sign in with the VIOLINET Tech account, see the devices signed in to it,
// sign one out, or sign out everywhere else. Plain DOM, no framework, so a browser page, an Electron renderer and the Violet
// pack's own pages all use the same file. The app supplies `api`, five async functions that talk to its own backend:
//
//   mountAccount(host, { status(), login({login,password}), logout(), devices(), revokeDevice(id), revokeOthers() })
//
// Colours come from the page's own CSS variables (--bg, --surface, --ink, --muted, --line, --accent) with a midnight purple, grey
// and white fallback, so the section looks at home in light and dark themes. A phone pair code is not here on purpose.

const CSS = `
.vacct{--a-bg:var(--bg,#F5F4F8);--a-surface:var(--surface,#fff);--a-ink:var(--ink,#1B1030);--a-muted:var(--muted,#5E586E);--a-line:var(--line,rgba(27,16,48,.16));--a-accent:var(--accent,#4B2A93);--a-on:var(--on-accent,#fff);
  color:var(--a-ink);font:14px/1.5 system-ui,sans-serif;display:flex;flex-direction:column;gap:12px;max-width:560px}
.vacct h3{margin:0;font-size:16px}.vacct p{margin:0;color:var(--a-muted)}
.vacct .row{display:flex;gap:8px;flex-wrap:wrap;align-items:center}
.vacct label{display:flex;flex-direction:column;gap:4px;font-size:12px;color:var(--a-muted);flex:1 1 220px}
.vacct input{font:inherit;color:var(--a-ink);background:var(--a-surface);border:1px solid var(--a-line);border-radius:6px;padding:8px 10px;min-height:40px}
.vacct button,.vacct a.b{font:inherit;min-height:40px;padding:0 14px;border-radius:6px;border:1px solid var(--a-line);background:var(--a-surface);color:var(--a-ink);cursor:pointer;text-decoration:none;display:inline-flex;align-items:center}
.vacct button.pri{background:var(--a-accent);border-color:var(--a-accent);color:var(--a-on)}
.vacct button:disabled{opacity:.55;cursor:default}
.vacct :focus-visible{outline:2px solid var(--a-accent);outline-offset:2px}
.vacct ul{list-style:none;margin:0;padding:0;border:1px solid var(--a-line);border-radius:8px;overflow:hidden}
.vacct li{display:flex;gap:10px;align-items:center;justify-content:space-between;padding:10px 12px;border-top:1px solid var(--a-line)}.vacct li:first-child{border-top:0}
.vacct li small{display:block;color:var(--a-muted)}
.vacct .tag{font-size:11px;border:1px solid var(--a-accent);color:var(--a-accent);border-radius:20px;padding:0 8px;margin-left:6px}
.vacct .msg{min-height:20px;font-size:13px}.vacct .msg.err{color:var(--a-accent);font-weight:600}
`;

const ago = (ms) => {
  if (!ms) return 'never';
  const s = Math.max(0, (Date.now() - ms) / 1000);
  if (s < 90) return 'just now';
  if (s < 5400) return `${Math.round(s / 60)} minutes ago`;
  if (s < 129600) return `${Math.round(s / 3600)} hours ago`;
  return `${Math.round(s / 86400)} days ago`;
};

function h(tag, props, ...kids) {
  const e = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') e.className = v; else if (k.startsWith('on')) e.addEventListener(k.slice(2), v); else if (k === 'value') e.value = v; else e.setAttribute(k, v === true ? '' : v);
  }
  for (const k of kids.flat()) if (k != null && k !== false) e.append(k.nodeType ? k : document.createTextNode(String(k)));
  return e;
}

export function mountAccount(host, api, opts = {}) {
  if (!document.getElementById('vacct-css')) document.head.append(h('style', { id: 'vacct-css' }, CSS));
  const root = h('section', { class: 'vacct', 'aria-label': 'VIOLINET Tech account' });
  host.replaceChildren(root);
  const msg = h('div', { class: 'msg', role: 'status', 'aria-live': 'polite' });
  const say = (t, err) => { msg.textContent = t || ''; msg.className = 'msg' + (err ? ' err' : ''); };
  const busy = async (btn, fn) => { btn.disabled = true; try { await fn(); } catch (e) { say(e.message || String(e), true); } finally { btn.disabled = false; } };

  async function draw() {
    let st;
    try { st = await api.status(); } catch (e) { root.replaceChildren(h('p', null, 'The account could not be read: ' + (e.message || e))); return; }
    if (!st.signedIn) return drawSignedOut(st);
    return drawSignedIn(st);
  }

  // "Continue with Google" appears only when the app supports it and the platform has it switched on
  function googleRow() {
    const row = h('div', { class: 'row' });
    if (!api.google) return row;
    Promise.resolve(api.google.providers ? api.google.providers() : { google: true }).then((p) => {
      if (!p || !p.google) return;
      const b = h('button', { type: 'button' }, 'Continue with Google');
      b.addEventListener('click', () => busy(b, async () => {
        say('Finish signing in with Google in your browser...');
        const r = await api.google.begin();
        window.open(r.url, '_blank', 'noopener');
        for (let i = 0; i < 200; i++) {
          await new Promise((ok) => setTimeout(ok, 1500));
          const s = await api.google.status();
          if (s.state === 'ok') { say(''); await draw(); opts.onChange && opts.onChange(); return; }
          if (s.state === 'error') throw new Error(s.error || 'Google sign-in did not finish');
        }
        throw new Error('Google sign-in timed out. Try again.');
      }));
      row.append(b);
    }).catch(() => {});
    return row;
  }

  function drawSignedOut(st) {
    const login = h('input', { id: 'vacct-login', type: 'text', autocomplete: 'username', autocapitalize: 'none', spellcheck: 'false' });
    const pw = h('input', { id: 'vacct-pw', type: 'password', autocomplete: 'current-password' });
    const go = h('button', { class: 'pri', type: 'submit' }, 'Sign in');
    const form = h('form', { class: 'row', onsubmit: (e) => { e.preventDefault(); busy(go, async () => { say('Signing in...'); await api.login({ login: login.value, password: pw.value }); pw.value = ''; say(''); await draw(); opts.onChange && opts.onChange(); }); } },
      h('label', null, 'Email or username', login), h('label', null, 'Password', pw), go);
    root.replaceChildren(h('h3', null, 'VIOLINET Tech account'),
      h('p', null, 'Sign in to use your account in this app. Your password goes straight to your account and is never saved here.'),
      form, googleRow(), msg,
      h('div', { class: 'row' }, h('a', { class: 'b', href: (st.webAccount || 'https://violinettech.ai') + '/register', target: '_blank', rel: 'noopener' }, 'Create an account'),
        h('a', { class: 'b', href: (st.webAccount || 'https://violinettech.ai') + '/forgot', target: '_blank', rel: 'noopener' }, 'Forgot password')));
  }

  async function drawSignedIn(st) {
    const list = h('ul', { 'aria-label': 'Devices signed in to your account' });
    const out = h('button', null, 'Sign out here');
    out.addEventListener('click', () => busy(out, async () => { await api.logout(); await draw(); opts.onChange && opts.onChange(); }));
    const others = h('button', null, 'Sign out all other devices');
    others.addEventListener('click', () => busy(others, async () => { const r = await api.revokeOthers(); say(r.ended ? `Signed out ${r.ended} other device${r.ended === 1 ? '' : 's'}.` : 'There were no other devices.'); await loadDevices(); }));
    root.replaceChildren(h('h3', null, 'VIOLINET Tech account'),
      h('p', null, 'Signed in as ', h('strong', null, st.user || st.email), st.email && st.user ? ` (${st.email})` : ''),
      h('div', { class: 'row' }, out, others, h('a', { class: 'b', href: (st.webAccount || 'https://violinettech.ai') + '/account', target: '_blank', rel: 'noopener' }, 'Manage on the web')),
      h('h3', null, 'Devices'), list, msg);
    async function loadDevices() {
      list.replaceChildren(h('li', null, 'Reading your devices...'));
      let rows;
      try { rows = await api.devices(); } catch (e) { list.replaceChildren(h('li', null, e.message || String(e))); await draw(); return; }
      if (!rows.length) { list.replaceChildren(h('li', null, 'No devices.')); return; }
      list.replaceChildren(...rows.map((d) => {
        const b = h('button', { 'aria-label': `Sign out ${d.name}` }, d.current ? 'Sign out here' : 'Sign out');
        b.addEventListener('click', () => busy(b, async () => { await api.revokeDevice(d.id); if (d.current) { await draw(); opts.onChange && opts.onChange(); } else { say(`${d.name} is signed out.`); await loadDevices(); } }));
        return h('li', null, h('div', null, h('strong', null, d.name), d.current ? h('span', { class: 'tag' }, 'this device') : null, h('small', null, [d.client, 'last seen ' + ago(d.lastSeen)].filter(Boolean).join(' · '))), b);
      }));
    }
    await loadDevices();
  }

  draw();
  return { refresh: draw };
}
