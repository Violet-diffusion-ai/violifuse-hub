// The Hub's door for the Chrome and Firefox extension: a tiny HTTP server on this computer only (127.0.0.1).
// The extension says "this finished download came from CivitAI / Hugging Face / Tensor.art"; the Hub files it.
//
// Why a web page cannot use it: the extension's requests carry an `Origin` of chrome-extension:// or moz-extension://, and a web page's
// requests carry its own site as Origin, which is refused here. A request must also carry the X-Violifuse header (a header a page cannot
// add without a permission check that this server fails), name this computer as its Host (so DNS rebinding does not work), and point at a
// model file inside the Downloads folder.
import http from 'node:http';
import { downloadsDirs } from './ingest.mjs';

export const PORTS = [47831, 47832, 47833, 47834, 47835];
const EXT_ORIGIN = /^(chrome|moz)-extension:\/\/[a-z0-9-]+$/i;

export function startReceiver({ onFile, version = '0', ports = PORTS, dirs = downloadsDirs() }) {
  const server = http.createServer(async (req, res) => {
    const origin = req.headers.origin;
    const send = (code, body, extra = {}) => { res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store', ...extra }); res.end(JSON.stringify(body)); };
    const port = server.address().port;
    if (![`127.0.0.1:${port}`, `localhost:${port}`].includes(req.headers.host || '')) return send(403, { error: 'wrong host' });
    if (origin !== undefined && !EXT_ORIGIN.test(origin)) return send(403, { error: 'only the browser extension may call this' });
    const cors = origin ? { 'access-control-allow-origin': origin, vary: 'Origin' } : {};
    if (req.method === 'OPTIONS') return send(204, {}, { ...cors, 'access-control-allow-methods': 'GET, POST', 'access-control-allow-headers': 'content-type, x-violifuse', 'access-control-max-age': '600' });
    if (req.headers['x-violifuse'] !== '1') return send(400, { error: 'missing X-Violifuse header' }, cors);
    if (req.method === 'GET' && req.url === '/hello') return send(200, { app: 'violifuse-hub', version }, cors);
    if (req.method === 'POST' && req.url === '/downloaded') {
      let body = ''; let tooBig = false;
      req.on('data', (c) => { body += c; if (body.length > 16384) { tooBig = true; req.destroy(); } });
      req.on('end', async () => {
        if (tooBig) return;
        try {
          const j = JSON.parse(body);
          const str = (v) => (typeof v === 'string' ? v.slice(0, 2048) : '');
          const result = await onFile({ src: str(j.path), url: str(j.url), finalUrl: str(j.finalUrl), referrer: str(j.referrer), filename: str(j.filename), dirs });
          send(200, { ok: true, ...result }, cors);
        } catch (e) { send(422, { ok: false, error: String(e.message || e) }, cors); }
      });
      return;
    }
    send(404, { error: 'not found' }, cors);
  });
  return new Promise((resolve, reject) => {
    const tryPort = (i) => {
      if (i >= ports.length) return reject(new Error('every Hub port for the browser extension is in use'));
      server.once('error', (e) => (e.code === 'EADDRINUSE' ? tryPort(i + 1) : reject(e)));
      server.listen(ports[i], '127.0.0.1', () => { server.removeAllListeners('error'); resolve({ port: server.address().port, close: () => new Promise((r) => server.close(r)) }); });
    };
    tryPort(0);
  });
}
