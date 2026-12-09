// Violifuse Hub Sender: when a model file finishes downloading from CivitAI, Hugging Face or Tensor.art, tell the Hub (running on this
// computer) where it is, and the Hub moves it into the right model folder. The browser keeps doing the downloading, with your own login,
// so gated and sign-in-only models work. One file for Chrome and Firefox.
(() => {
  'use strict';
  const api = globalThis.browser || globalThis.chrome;
  const PORTS = [47831, 47832, 47833, 47834, 47835];                       // the Hub tries these in order
  const SITES = [/(^|\.)civitai\.(com|red|blue)$/i, /(^|\.)huggingface\.co$/i, /(^|\.)hf\.co$/i, /(^|\.)tensor\.art$/i];
  const MODEL = /\.(safetensors|ckpt|pt|pth|bin|gguf|sft|onnx)$/i;
  const HEAD = { 'X-Violifuse': '1' };
  const host = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
  const trusted = (u) => !!u && SITES.some((re) => re.test(host(u)));
  let base = null;

  async function ping(b) {
    try { const r = await fetch(`${b}/hello`, { headers: HEAD, signal: AbortSignal.timeout(900) }); return (await r.json()).app === 'violifuse-hub'; } catch { return false; }
  }
  async function findHub() {
    if (base && await ping(base)) return base;
    base = null;
    for (const p of PORTS) if (await ping(`http://127.0.0.1:${p}`)) return (base = `http://127.0.0.1:${p}`);
    return null;
  }
  async function store(fn) { const { log = [], pending = [] } = await api.storage.local.get(['log', 'pending']); const s = { log, pending }; fn(s); await api.storage.local.set({ log: s.log.slice(0, 10), pending: s.pending.slice(0, 20) }); }

  async function post(hub, item) {
    const r = await fetch(`${hub}/downloaded`, {
      method: 'POST', headers: { ...HEAD, 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: item.filename, filename: String(item.filename).split(/[\\/]/).pop(), url: item.url || '', finalUrl: item.finalUrl || '', referrer: item.referrer || '' }),
    });
    return r.json();
  }

  // Send one finished download. When the Hub is not running it is kept and sent the next time the Hub is found.
  async function send(item) {
    const hub = await findHub();
    const name = String(item.filename).split(/[\\/]/).pop();
    if (!hub) { await store((s) => { if (!s.pending.some((p) => p.filename === item.filename)) s.pending.unshift(item); s.log.unshift({ name, ok: false, text: 'Hub not running; will send when it is', at: Date.now() }); }); return false; }
    let res; try { res = await post(hub, item); } catch (e) { res = { ok: false, error: String(e.message || e) }; }
    await store((s) => {
      s.pending = s.pending.filter((p) => p.filename !== item.filename);
      s.log.unshift({ name, ok: !!res.ok, text: res.ok ? `${res.folder}: ${res.label}` : res.error, at: Date.now() });
    });
    return !!res.ok;
  }
  async function flush() {
    const { pending = [] } = await api.storage.local.get('pending');
    for (const item of pending) { if (!(await findHub())) return; await send(item); }
  }

  api.downloads.onChanged.addListener(async (delta) => {
    if (delta.state?.current !== 'complete') return;
    const [item] = await api.downloads.search({ id: delta.id });
    if (!item || !item.filename || !MODEL.test(item.filename)) return;
    if (![item.url, item.finalUrl, item.referrer].some(trusted)) return;
    await send(item);
    await flush();
  });
  api.runtime.onStartup?.addListener(flush);
  api.runtime.onMessage?.addListener((m, _s, reply) => {
    if (m === 'status') { findHub().then(async (b) => { if (b) await flush(); const { log = [], pending = [] } = await api.storage.local.get(['log', 'pending']); reply({ connected: !!b, log, pending: pending.length }); }); return true; }
    return false;
  });
  globalThis.__violifuse = { send, findHub, flush, trusted };            // for the test only
})();
