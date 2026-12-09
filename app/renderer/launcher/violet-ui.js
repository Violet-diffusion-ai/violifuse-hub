// VIOLINET shared UI kit: neural background, button ripple, toast notifications and the launch window.
// Plain classic script (no framework, no inline styles, no eval) so it works under a strict CSP: script-src 'self'.
// Copy into an app with kit/sync-launcher.mjs, load violet-ui.css then this file, and read docs/LAUNCHER.md.
//
//   VioletUI.neural(canvasEl)                       animated synapse background (static when the user asks for less motion)
//   VioletUI.toast('Saved', { kind: 'ok' })         kinds: ok | err | warn | info
//   VioletUI.launcher({ root, title, ... })         the launch window: a list of checks, fixes and Enter. Never a gate.
(function (g) {
  'use strict';
  const reduce = () => !!(g.matchMedia && g.matchMedia('(prefers-reduced-motion: reduce)').matches);

  function h(tag, props, ...kids) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(props || {})) {
      if (v === undefined || v === null || v === false) continue;
      if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (k === 'class') n.className = v;
      else n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
    return n;
  }
  const cssVar = (name, fallback) => (getComputedStyle(document.documentElement).getPropertyValue(name).trim() || fallback);

  // ---------- neural background ----------
  function neural(canvas, { count = 46, link = 150 } = {}) {
    const ctx = canvas.getContext('2d'); let w = 0, h2 = 0, raf = 0, last = 0; const nodes = []; const pulses = [];
    const fit = () => { const r = canvas.getBoundingClientRect(); w = canvas.width = Math.max(1, r.width | 0); h2 = canvas.height = Math.max(1, r.height | 0); };
    fit(); g.addEventListener('resize', fit);
    for (let i = 0; i < count; i++) nodes.push({ x: Math.random() * (w || 800), y: Math.random() * (h2 || 600), vx: (Math.random() - .5) * .25, vy: (Math.random() - .5) * .25, r: 1 + Math.random() * 1.6 });
    function frame(t) {
      raf = requestAnimationFrame(frame);
      if (t - last < 33) return; last = t;   // about 30 frames a second is plenty for a backdrop
      const a = cssVar('--cyan', '#27E8FF'), b = cssVar('--violet', '#9B5CFF');
      ctx.clearRect(0, 0, w, h2);
      for (const n of nodes) { n.x += n.vx; n.y += n.vy; if (n.x < 0 || n.x > w) n.vx *= -1; if (n.y < 0 || n.y > h2) n.vy *= -1; }
      for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
        const dx = nodes[i].x - nodes[j].x, dy = nodes[i].y - nodes[j].y, d = Math.hypot(dx, dy);
        if (d < link) { ctx.globalAlpha = (1 - d / link) * .35; ctx.strokeStyle = b; ctx.lineWidth = 1; ctx.beginPath(); ctx.moveTo(nodes[i].x, nodes[i].y); ctx.lineTo(nodes[j].x, nodes[j].y); ctx.stroke();
          if (!pulses.length || Math.random() < .0008) pulses.push({ i, j, p: 0 }); }
      }
      ctx.globalAlpha = .9; ctx.fillStyle = a;
      for (const n of nodes) { ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 6.283); ctx.fill(); }
      for (let k = pulses.length - 1; k >= 0; k--) {   // a signal travelling along a synapse
        const s = pulses[k]; s.p += .02; const A = nodes[s.i], B = nodes[s.j];
        if (s.p >= 1 || Math.hypot(A.x - B.x, A.y - B.y) > link) { pulses.splice(k, 1); continue; }
        ctx.globalAlpha = 1; ctx.fillStyle = '#fff'; ctx.shadowColor = a; ctx.shadowBlur = 12;
        ctx.beginPath(); ctx.arc(A.x + (B.x - A.x) * s.p, A.y + (B.y - A.y) * s.p, 2.2, 0, 6.283); ctx.fill(); ctx.shadowBlur = 0;
      }
      ctx.globalAlpha = 1;
    }
    const start = () => { if (!raf && !reduce()) raf = requestAnimationFrame(frame); };
    const stop = () => { cancelAnimationFrame(raf); raf = 0; };
    document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
    if (reduce()) { last = -1e9; frame(0); cancelAnimationFrame(raf); raf = 0; } else start();
    return { stop, start };
  }

  // ---------- button ripple (any .btn, nav button or [data-fx]) ----------
  document.addEventListener('pointerdown', (e) => {
    const t = e.target.closest && e.target.closest('.btn, nav button, [data-fx]');
    if (!t || t.disabled || reduce()) return;
    const r = t.getBoundingClientRect(); const s = Math.max(r.width, r.height) * 2;
    const rip = h('span', { class: 'vfx-ripple' });
    rip.style.setProperty('--s', s + 'px'); rip.style.setProperty('--x', (e.clientX - r.left - s / 2) + 'px'); rip.style.setProperty('--y', (e.clientY - r.top - s / 2) + 'px');
    t.append(rip); rip.addEventListener('animationend', () => rip.remove());
  }, { passive: true });

  // ---------- toasts ----------
  const ICONS = { ok: '✓', err: '!', warn: '▲', info: 'i' };
  function toast(msg, opts) {
    const o = typeof opts === 'string' ? { kind: opts } : (opts || {});
    const kind = o.kind || 'info'; const ms = o.ms || (kind === 'err' ? 9000 : 4200);
    let box = document.getElementById('toasts'); if (!box) { box = h('div', { id: 'toasts', 'aria-live': 'polite' }); document.body.append(box); }
    while (box.children.length >= 5) box.firstChild.remove();
    const bar = h('i', { class: 'vt-bar' }); bar.style.setProperty('--ms', ms + 'ms');
    const t = h('div', { class: `toast vt-${kind}`, role: kind === 'err' ? 'alert' : 'status' },
      h('span', { class: 'vt-ic' }, ICONS[kind] || 'i'), h('span', { class: 'vt-msg' }, o.title ? [h('b', null, o.title), ' ', msg] : msg),
      h('button', { class: 'vt-x', 'aria-label': 'Dismiss', onclick: () => t.remove() }, '×'), bar);
    // The bar runs down in `ms`; the toast leaves when it ends. Hovering pauses the bar, so it pauses the toast.
    const leave = () => { t.classList.add('vt-out'); setTimeout(() => t.remove(), 260); };
    bar.addEventListener('animationend', leave);
    if (reduce()) setTimeout(leave, ms);   // no animation runs, so no animationend either
    box.append(t); return t;
  }

  // ---------- launch window ----------
  // opts: { root, title, subtitle, version, checks:[{id,label,run}], showAtStart, onToggleStart(bool), onEnter(), armMs? }
  //   run() resolves { state: 'ok'|'warn'|'missing', detail, fix?: { label, run } } and may throw (that row turns red, the rest go on).
  //   Checks run together; each row fills in as its own check finishes. Nothing here blocks Enter.
  function launcher(opts) {
    const root = opts.root; const rows = new Map(); let results = {};
    const head = h('div', { class: 'vl-head' },
      h('div', { class: 'vl-kicker' }, 'SYSTEM CHECK'),
      h('h1', { class: 'vl-title', 'data-text': opts.title }, opts.title),
      h('p', { class: 'vl-sub' }, opts.subtitle || ''),
      opts.version ? h('div', { class: 'vl-ver' }, opts.version) : null);
    const meter = h('i', { class: 'vl-meter-fill' });
    const tally = h('span', { class: 'vl-tally' }, 'scanning');
    const list = h('div', { class: 'vl-list' });
    // a click or key that was already on its way when the window appeared (the user was working where it opened) must not dismiss it:
    // Enter ignores activation for the first armMs (default 600 ms). It is still never a gate: after that, Enter always works.
    const armMs = opts.armMs == null ? 600 : opts.armMs; const opened = Date.now();
    const enter = h('button', { class: 'btn primary vl-enter', onclick: () => { if (Date.now() - opened < armMs) return; opts.onEnter && opts.onEnter(); } }, 'Enter ', h('span', { class: 'vl-arrow' }, '→'));
    const again = h('button', { class: 'btn', onclick: () => run() }, 'Re-check');
    const toggle = h('input', { type: 'checkbox', onchange: (e) => opts.onToggleStart && opts.onToggleStart(e.target.checked) });
    toggle.checked = opts.showAtStart !== false;
    const panel = h('section', { class: 'vl-panel card' },
      h('div', { class: 'vl-meter' }, h('div', { class: 'vl-meter-bar' }, meter), tally), list,
      h('div', { class: 'vl-foot' }, h('label', { class: 'check' }, toggle, 'Show this window when the app starts'), h('span', { class: 'spacer' }), again, enter));
    root.replaceChildren(h('div', { class: 'vl-wrap' }, head, panel)); root.classList.add('vl-root');

    function paint(c, r, working) {
      let row = rows.get(c.id);
      if (!row) { row = { node: h('div', { class: 'vl-row' }) }; rows.set(c.id, row); list.append(row.node); row.node.style.setProperty('--i', rows.size - 1); }
      const state = working ? 'checking' : r.state;
      row.node.className = `vl-row vl-${state}`;
      const node = h('span', { class: 'vl-node', 'aria-hidden': 'true' }, h('i'));
      const fix = !working && r.fix ? h('button', { class: 'btn small', onclick: async (e) => {
        const b = e.currentTarget; b.disabled = true; paint(c, r, true);
        try { await r.fix.run(); } catch (err) { toast(String((err && err.message) || err), { kind: 'err' }); }
        runOne(c);
      } }, r.fix.label) : null;
      row.node.replaceChildren(...[node, h('div', { class: 'vl-text' }, h('div', { class: 'vl-label' }, c.label), h('div', { class: 'vl-detail' }, working ? 'checking…' : (r.detail || ''))),
        h('span', { class: 'vl-state' }, working ? '···' : ({ ok: 'READY', warn: 'CHECK', missing: 'MISSING' }[r.state] || r.state)), fix].filter(Boolean));
    }
    function summary() {
      const all = opts.checks; const done = all.filter((c) => results[c.id]); const ok = done.filter((c) => results[c.id].state === 'ok').length;
      meter.style.setProperty('--p', (done.length / all.length) + ''); meter.style.setProperty('--ok', (ok / all.length) + '');
      tally.textContent = done.length < all.length ? `scanning ${done.length}/${all.length}` : `${ok}/${all.length} ready`;
      panel.classList.toggle('vl-allok', done.length === all.length && ok === all.length);
    }
    async function runOne(c) {
      paint(c, null, true); delete results[c.id]; summary();
      let r; try { r = await c.run(); } catch (e) { r = { state: 'missing', detail: String((e && e.message) || e).split('\n')[0].slice(0, 160) }; }
      results[c.id] = r; paint(c, r); summary();
    }
    function run() { results = {}; return Promise.all(opts.checks.map(runOne)); }
    for (const c of opts.checks) paint(c, null, true);
    enter.focus(); run();
    return { recheck: run, close: () => root.classList.remove('vl-root') };
  }

  g.VioletUI = { h, neural, toast, launcher, reduceMotion: reduce };
})(window);
