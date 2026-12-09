// Renderer glue for the launch window (classic script; needs violet-ui.js first). An app gives it a bridge to its engine and it does the rest.
//
//   VioletLaunch.start({
//     root: document.getElementById('launch'), title: 'My App', subtitle: '...', version: 'APP 1.0.0',
//     bridge: { readiness, updates, fix, openUrl, getShow, setShow },    // each returns a promise; see docs/LAUNCHER.md step 5
//     skip: location.hash && location.hash !== '#launch',               // optional: e.g. when a test opens a screen directly
//   });
(function (g) {
  'use strict';
  async function start(o) {
    const b = o.bridge, root = o.root;
    const show = await Promise.resolve(b.getShow()).catch(() => true);
    if (o.skip || (show === false && g.location.hash !== '#launch')) return;
    let snap = null, at = 0;   // one quick scan feeds every row; a re-check after 1.5 s asks again
    const rows = () => { if (!snap || Date.now() - at > 1500) { at = Date.now(); snap = Promise.resolve(b.readiness()); } return snap; };
    const first = await rows().catch(() => []);
    const checks = first.map((r0) => ({ id: r0.id, label: r0.label, run: async () => {
      const r = (await rows()).find((x) => x.id === r0.id) || r0; const f = r.fix;
      return { state: r.state, detail: r.detail, fix: f ? { label: f.label, run: async () => {
        if (f.url) { await b.openUrl(f.url); g.VioletUI.toast('The page is open. Run its installer, then press Re-check.', { kind: 'info', ms: 8000 }); }
        else { await b.fix(f.name); g.VioletUI.toast('Done.', { kind: 'ok' }); snap = null; } } } : null };
    } }));
    if (b.updates) checks.push({ id: 'updates', label: 'Updates', run: async () => { const r = await b.updates(); return r ? { state: r.state, detail: r.detail } : { state: 'ok', detail: 'nothing to check' }; } });
    root.hidden = false;
    g.VioletUI.launcher({ root, title: o.title, subtitle: o.subtitle, version: o.version, checks, showAtStart: show !== false, onToggleStart: (on) => b.setShow(on),
      onEnter: () => { root.classList.add('vl-leave'); setTimeout(() => { root.hidden = true; root.classList.remove('vl-leave'); }, 260); } });
  }
  g.VioletLaunch = { start };
})(window);
