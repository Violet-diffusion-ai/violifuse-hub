// Remote GPU servers the Hub knows about. The provider list and the "engine address" contract come from the VNet setup hub's compute kit
// (shared/compute.mjs, copied from vnet-setup-hub/kit/compute.mjs): a server is an address, an optional access key, and the provider it
// came from. The list is kept without keys; a key goes to the keystore the caller injects (the app uses the system key store) and never
// into the list, the settings, a log or an error message.
import fs from 'node:fs';
import path from 'node:path';
import { PROVIDERS, providerById, engineFor, engineHeaders } from '../shared/compute.mjs';

export { PROVIDERS, providerById };
const loopback = (h) => /^(localhost|127\.\d+\.\d+\.\d+|\[::1\])$/i.test(h);
const slug = (s) => String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'server';

export function createRemote({ file, keys, fetch: f = globalThis.fetch }) {
  const read = () => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return []; } };
  const write = (l) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(l, null, 2)); };
  const pub = (s) => ({ ...s, hasKey: !!keys.get(s.id) });
  const scrub = (text, key) => (key ? String(text).split(key).join('***') : String(text));

  return {
    providers: () => PROVIDERS,
    list: () => read().map(pub),
    add({ name, provider, url, key }) {
      const prov = providerById(provider);
      if (!prov) throw new Error('unknown provider');
      if (!['connectable'].includes(prov.access)) throw new Error(`${prov.label} has no address to connect to; start it from its own page and paste the address it prints`);
      const eng = engineFor(provider, { url, key });
      if (!eng) throw new Error('the address must start with http:// or https://');
      const host = new URL(eng.url).hostname;
      if (key && /^http:/i.test(eng.url) && !loopback(host)) throw new Error('an access key is never sent over plain http to another computer; use an https address');
      const list = read();
      let id = slug(name || host); for (let n = 2; list.some((s) => s.id === id); n++) id = `${slug(name || host)}-${n}`;
      const rec = { id, name: String(name || host).slice(0, 60), provider, url: eng.url, addedAt: new Date().toISOString() };
      write([...list, rec]);
      if (key) keys.set(id, String(key));
      return pub(rec);
    },
    remove(id) { write(read().filter((s) => s.id !== id)); keys.del(id); },
    /** Ask the server who it is. ComfyUI answers /system_stats with its GPUs; anything else that answers is reported as reachable. */
    async test(id) {
      const list = read(); const s = list.find((x) => x.id === id);
      if (!s) throw new Error('no such server');
      const key = keys.get(id) || '';
      const eng = { url: s.url, key };
      if (key && /^http:/i.test(s.url) && !loopback(new URL(s.url).hostname)) return this._record(list, s, { ok: false, error: 'the saved key would travel over plain http; the test was not sent' });
      const t0 = Date.now(); let res;
      try {
        const r = await f(`${s.url}/system_stats`, { headers: engineHeaders(eng, { accept: 'application/json' }), signal: AbortSignal.timeout(8000), redirect: 'error' });
        const ms = Date.now() - t0;
        if (r.status === 401 || r.status === 403) res = { ok: false, ms, error: key ? 'the server refused the access key' : 'the server wants an access key' };
        else if (!r.ok) res = { ok: true, ms, kind: 'unknown', note: `reachable (HTTP ${r.status}); not a ComfyUI engine address` };
        else {
          const j = await r.json().catch(() => null); const d = j?.devices?.[0];
          res = d ? { ok: true, ms, kind: 'comfyui', gpu: String(d.name || '').replace(/^cuda:\d+\s*/, '').replace(/\s*:\s*\w+$/, ''), vramGB: d.vram_total ? Math.round(d.vram_total / 1073741824) : null }
            : { ok: true, ms, kind: 'unknown', note: 'reachable; did not report a GPU' };
        }
      } catch (e) { res = { ok: false, error: scrub(e.cause?.code === 'ECONNREFUSED' ? 'nothing is listening there' : e.name === 'TimeoutError' ? 'no answer in 8 seconds' : e.message, key) }; }
      return this._record(list, s, res);
    },
    _record(list, s, res) { const out = { ...res, at: new Date().toISOString() }; write(list.map((x) => (x.id === s.id ? { ...x, lastTest: out } : x))); return out; },
  };
}
