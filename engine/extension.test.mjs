// node --test engine/extension.test.mjs
// Runs the extension's real background.js against the Hub's real receiver and ingest, with a fake browser API standing in for
// Chrome or Firefox. It proves the whole chain except the browser itself: a download "completes", the Hub files it.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { startReceiver } from './receiver.mjs';
import { accept } from './ingest.mjs';
import { build } from '../tools/build-extension.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-ext-'));
const dl = path.join(tmp, 'Downloads'); const models = path.join(tmp, 'Models'); fs.mkdirSync(dl); fs.mkdirSync(models);
const bgSource = fs.readFileSync(new URL('../extension/src/background.js', import.meta.url), 'utf8');

function browser(items) {
  const store = {}; const listeners = [];
  const chrome = {
    downloads: { onChanged: { addListener: (f) => listeners.push(f) }, search: async ({ id }) => items.filter((i) => i.id === id) },
    storage: { local: { get: async (keys) => Object.fromEntries([].concat(keys).map((k) => [k, store[k]])), set: async (o) => Object.assign(store, o) } },
    runtime: { onStartup: { addListener() {} }, onMessage: { addListener() {} } },
  };
  const ctx = vm.createContext({ chrome, fetch, URL, AbortSignal, console, JSON, Promise });
  vm.runInContext(bgSource, ctx);
  return { store, fire: (delta) => Promise.all(listeners.map((f) => f(delta))), api: ctx.__violifuse };
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const civitai = (type) => async () => ({ model: { type, name: 'Test Model' } });

test('extension background: a finished CivitAI download is filed by the Hub; unrelated downloads are ignored; a closed Hub is retried', async () => {
  const lora = path.join(dl, 'cool_style.safetensors'); fs.writeFileSync(lora, 'x');
  const img = path.join(dl, 'photo.png'); fs.writeFileSync(img, 'x');
  const other = path.join(dl, 'other.safetensors'); fs.writeFileSync(other, 'x');
  const items = [
    { id: 1, filename: lora, url: 'https://civitai.com/api/download/models/12345', finalUrl: 'https://cdn.example/x', referrer: 'https://civitai.com/models/9' },
    { id: 2, filename: img, url: 'https://civitai.com/images/1.png', referrer: 'https://civitai.com/' },
    { id: 3, filename: other, url: 'https://some-random-site.example/model.safetensors', referrer: 'https://some-random-site.example/' },
  ];
  const b = browser(items);

  // Hub closed: the download is kept, nothing is lost
  await b.fire({ id: 1, state: { current: 'complete' } });
  assert.equal(b.store.pending.length, 1); assert.match(b.store.log[0].text, /Hub not running/); assert.ok(fs.existsSync(lora));

  // Hub opens (real receiver on the real first port): the next finished download also flushes the kept one
  const rcv = await startReceiver({ version: 't', dirs: [dl], onFile: (i) => accept(i, { modelsRoot: models, dirs: i.dirs, fetchJson: civitai('LORA') }) });
  try {
    assert.ok(rcv.port >= 47831 && rcv.port <= 47835, 'the extension looks on these ports');
    await b.fire({ id: 2, state: { current: 'complete' } });      // an image: not a model file, ignored
    await b.fire({ id: 3, state: { current: 'complete' } });      // not a trusted site: ignored
    await b.fire({ id: 1, state: { current: 'complete' } });      // the model again: sent now that the Hub is there
    assert.ok(fs.existsSync(path.join(models, 'Lora', 'cool_style.safetensors')), 'filed into the Lora folder');
    assert.ok(!fs.existsSync(lora), 'moved out of Downloads');
    assert.ok(fs.existsSync(img) && fs.existsSync(other), 'the image and the unrelated file were not touched');
    assert.equal(b.store.pending.length, 0);
    assert.equal(b.store.log[0].ok, true); assert.match(b.store.log[0].text, /^Lora:/);
    assert.equal(await b.api.findHub(), `http://127.0.0.1:${rcv.port}`);
  } finally { await rcv.close(); }
});

test('extension packages: both browsers build, name only files that exist, and differ where they must', () => {
  const out = build();
  const chrome = JSON.parse(fs.readFileSync(path.join(out.chrome.dir, 'manifest.json'), 'utf8'));
  const ff = JSON.parse(fs.readFileSync(path.join(out.firefox.dir, 'manifest.json'), 'utf8'));
  assert.equal(chrome.manifest_version, 3); assert.equal(ff.manifest_version, 3);
  assert.ok(chrome.background.service_worker && !chrome.background.scripts);
  assert.ok(ff.background.scripts && !ff.background.service_worker && ff.browser_specific_settings.gecko.id);
  for (const m of [chrome, ff]) { assert.deepEqual(m.permissions.sort(), ['downloads', 'storage']); assert.deepEqual(m.host_permissions, ['http://127.0.0.1/*']); }
  assert.ok(fs.statSync(out.chrome.zip).size > 1000 && fs.statSync(out.firefox.zip).size > 1000);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
