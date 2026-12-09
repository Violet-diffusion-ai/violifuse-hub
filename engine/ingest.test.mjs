// node --test engine/ingest.test.mjs   (no real network; temp folders only)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { classify, place, accept, cleanName, insideAny, trustedSite } from './ingest.mjs';
import { startReceiver } from './receiver.mjs';
import { folderFromWords, hasModelExt } from '../shared/model-kind.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-ingest-'));
const mk = (...p) => { fs.mkdirSync(path.join(tmp, ...p), { recursive: true }); return path.join(tmp, ...p); };
const file = (dir, name, body = 'x') => { const f = path.join(dir, name); fs.writeFileSync(f, body); return f; };
const civitai = (type, name = 'Some Model') => async (u) => { assert.match(u, /^https:\/\/civitai\.com\/api\/v1\/model-versions\/12345$/); return { model: { type, name } }; };

test('CivitAI: the model type from its own data picks the folder', async () => {
  for (const [type, folder] of [['Checkpoint', 'StableDiffusion'], ['LORA', 'Lora'], ['LoCon', 'LyCORIS'], ['VAE', 'VAE'], ['Controlnet', 'ControlNet'], ['TextualInversion', 'Embeddings'], ['Upscaler', 'ESRGAN']]) {
    const c = await classify({ url: 'https://civitai.com/api/download/models/12345', filename: 'x.safetensors' }, { fetchJson: civitai(type) });
    assert.equal(c.folder, folder, type); assert.equal(c.how, 'civitai');
  }
});

test('CivitAI: when its data cannot be read, the file name decides, and an unknown name goes to Incoming', async () => {
  const down = async () => { throw new Error('offline'); };
  assert.equal((await classify({ url: 'https://civitai.com/api/download/models/12345', filename: 'my_lora_v2.safetensors' }, { fetchJson: down })).folder, 'Lora');
  const c = await classify({ url: 'https://civitai.com/api/download/models/12345', filename: 'thing.safetensors' }, { fetchJson: down });
  assert.equal(c.folder, '_incoming'); assert.equal(c.how, 'unknown');
});

test('Hugging Face: the repository path decides', async () => {
  const f = (p) => classify({ url: `https://huggingface.co/acme/repo/resolve/main/${p}`, filename: p.split('/').pop() });
  assert.equal((await f('split_files/text_encoders/umt5_xxl_fp8.safetensors')).folder, 'TextEncoders');
  assert.equal((await f('split_files/diffusion_models/model.safetensors')).folder, 'DiffusionModels');
  assert.equal((await f('vae/ae.safetensors')).folder, 'VAE');
  assert.equal((await f('loras/style.safetensors')).folder, 'Lora');
  assert.equal((await f('model.safetensors')).folder, '_incoming');
});

test('words: ambiguous names are not guessed', () => {
  assert.equal(folderFromWords('flux1-dev.safetensors'), null);
  assert.equal(folderFromWords('4x-UltraSharp.pth'), 'ESRGAN');
  assert.ok(hasModelExt('A.SafeTensors') && hasModelExt('a.b.gguf') && !hasModelExt('virus.exe') && !hasModelExt('notes.txt') && !hasModelExt('safetensors'));
});

test('place never overwrites, never leaves the models folder, and cleans the name', () => {
  const root = mk('models'); const dl = mk('dl');
  const a = place(file(dl, 'a.safetensors', '1'), root, 'Lora', 'a.safetensors');
  const b = place(file(dl, 'a.safetensors', '2'), root, 'Lora', 'a.safetensors');
  assert.equal(path.basename(a), 'a.safetensors'); assert.equal(path.basename(b), 'a (2).safetensors');
  assert.equal(fs.readFileSync(a, 'utf8'), '1');
  const c = place(file(dl, 'c.pt'), root, '../../etc', '..\\..\\evil.pt');
  assert.equal(path.dirname(c), path.join(root, '_incoming'), 'a folder that is not a plain model folder name goes to Incoming');
  assert.equal(path.basename(c), 'evil.pt');
  assert.equal(cleanName('a<b>c?.safetensors'), 'a_b_c_.safetensors');
});

test('accept refuses: missing file, wrong type, wrong site, outside Downloads', async () => {
  const root = mk('models2'); const dl = mk('Downloads2'); const other = mk('elsewhere');
  const ok = { url: 'https://civitai.com/api/download/models/12345', filename: 'x.safetensors' };
  await assert.rejects(accept({ ...ok, src: path.join(dl, 'nope.safetensors') }, { modelsRoot: root }), /not there/);
  await assert.rejects(accept({ ...ok, src: file(dl, 'x.exe'), filename: 'x.exe' }, { modelsRoot: root }), /not a model file/);
  await assert.rejects(accept({ url: 'https://evil.example/x.safetensors', src: file(dl, 'y.safetensors') }, { modelsRoot: root }), /did not come from/);
  await assert.rejects(accept({ ...ok, src: file(other, 'z.safetensors') }, { modelsRoot: root, dirs: [dl] }), /outside the Downloads folder/);
  const r = await accept({ ...ok, filename: 'good.safetensors', src: file(dl, 'good.safetensors') }, { modelsRoot: root, dirs: [dl], fetchJson: civitai('LORA', 'Nice LoRA') });
  assert.equal(r.folder, 'Lora'); assert.ok(fs.existsSync(path.join(root, 'Lora', 'good.safetensors'))); assert.ok(!fs.existsSync(path.join(dl, 'good.safetensors')), 'moved, not copied');
  assert.ok(trustedSite('https://tensor.art/models/1') && !trustedSite('https://tensor.art.evil.example/') && !trustedSite('https://notcivitai.com/'));
  assert.ok(!insideAny(path.join(dl, '..', 'elsewhere', 'z.safetensors'), [dl]), '.. does not escape');
});

// ---- the extension's door ----
const call = (port, { method = 'GET', url = '/hello', headers = {}, body } = {}) => new Promise((resolve, reject) => {
  const req = http.request({ host: '127.0.0.1', port, method, path: url, headers: { 'x-violifuse': '1', ...headers } }, (res) => {
    let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, json: d ? JSON.parse(d) : null }));
  });
  req.on('error', reject); if (body) req.write(body); req.end();
});

test('receiver: answers the extension, refuses web pages and strangers, files a real download', async () => {
  const root = mk('models3'); const dl = mk('Downloads3');
  const got = [];
  const rcv = await startReceiver({ version: 't', dirs: [dl], ports: [0], onFile: async (i) => { const r = await accept(i, { modelsRoot: root, dirs: i.dirs, fetchJson: civitai('Checkpoint') }); got.push(r); return r; } });
  try {
    const ext = { origin: 'chrome-extension://abcdefghijklmnopabcdefghijklmnop' };
    const hello = await call(rcv.port, { headers: ext });
    assert.deepEqual(hello.json, { app: 'violifuse-hub', version: 't' }); assert.equal(hello.headers['access-control-allow-origin'], ext.origin);
    assert.equal((await call(rcv.port, { headers: { origin: 'moz-extension://11111111-2222-3333-4444-555555555555' } })).status, 200, 'Firefox extension origin accepted');
    assert.equal((await call(rcv.port, { headers: { origin: 'https://civitai.com' } })).status, 403, 'a web page, even CivitAI itself, is refused');
    assert.equal((await call(rcv.port, { method: 'OPTIONS', headers: { origin: 'https://evil.example' } })).status, 403);
    assert.equal((await call(rcv.port, { headers: { host: 'evil.example' } })).status, 403, 'wrong Host header (DNS rebinding)');
    assert.equal((await call(rcv.port, { headers: { 'x-violifuse': '' } })).status, 400);
    const pre = await call(rcv.port, { method: 'OPTIONS', headers: ext }); assert.equal(pre.status, 204); assert.match(pre.headers['access-control-allow-headers'], /x-violifuse/);

    const body = (o) => JSON.stringify({ url: 'https://civitai.com/api/download/models/12345', filename: 'sdxl.safetensors', ...o });
    const bad = await call(rcv.port, { method: 'POST', url: '/downloaded', headers: ext, body: body({ path: path.join(tmp, 'models3', 'x') }) });
    assert.equal(bad.status, 422);
    const outside = file(mk('elsewhere3'), 'k.safetensors');
    assert.match((await call(rcv.port, { method: 'POST', url: '/downloaded', headers: ext, body: body({ path: outside }) })).json.error, /outside the Downloads/);
    assert.ok(fs.existsSync(outside), 'a refused file is left exactly where it was');
    const good = await call(rcv.port, { method: 'POST', url: '/downloaded', headers: ext, body: body({ path: file(dl, 'sdxl.safetensors') }) });
    assert.equal(good.status, 200); assert.equal(good.json.folder, 'StableDiffusion');
    assert.ok(fs.existsSync(path.join(root, 'StableDiffusion', 'sdxl.safetensors')));
    assert.equal(got.length, 1);
  } finally { await rcv.close(); }
});

test('receiver: falls back to the next port when the first is taken', async () => {
  const a = await startReceiver({ ports: [0], onFile: async () => ({}) });
  const blocker = http.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => blocker.once('listening', r));
  const b = await startReceiver({ ports: [blocker.address().port, 0], onFile: async () => ({}) });
  assert.notEqual(b.port, blocker.address().port);
  await a.close(); await b.close(); blocker.close();
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
