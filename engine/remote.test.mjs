// node --test engine/remote.test.mjs   (fake servers on this computer; no real service is contacted)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { createRemote, PROVIDERS } from './remote.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-remote-'));
const store = new Map();
const keys = { get: (id) => store.get(id) || '', set: (id, k) => store.set(id, k), del: (id) => store.delete(id) };
const remote = createRemote({ file: path.join(tmp, 'remote.json'), keys });

const KEY = 'sk-test-SECRET-1234567890';
const fake = http.createServer((req, res) => {
  if (req.url === '/system_stats') {
    if (req.headers.authorization !== `Bearer ${KEY}`) { res.writeHead(401); return res.end('no'); }
    res.writeHead(200, { 'content-type': 'application/json' });
    return res.end(JSON.stringify({ devices: [{ name: 'cuda:0 NVIDIA GeForce RTX 4080 SUPER : cudaMallocAsync', vram_total: 17171480576 }] }));
  }
  res.writeHead(404); res.end();
});
await new Promise((r) => fake.listen(0, '127.0.0.1', r));
const url = `http://127.0.0.1:${fake.address().port}`;

test('the provider list is the VNet setup hub\'s, and only connectable ones take an address', () => {
  assert.ok(PROVIDERS.some((p) => p.id === 'runpod') && PROVIDERS.some((p) => p.id === 'kaggle'));
  assert.throws(() => remote.add({ name: 'x', provider: 'colab', url: 'https://x.example' }), /no address to connect to/);
  assert.throws(() => remote.add({ name: 'x', provider: 'nope', url: 'https://x.example' }), /unknown provider/);
  assert.throws(() => remote.add({ name: 'x', provider: 'ssh', url: 'ftp://x' }), /http/);
});

test('a key is never kept in the list, and is refused over plain http to another computer', () => {
  assert.throws(() => remote.add({ name: 'lan', provider: 'ssh', url: 'http://203.0.113.9:8188', key: KEY }), /never sent over plain http/);
  const s = remote.add({ name: 'My 4080', provider: 'viofrence', url, key: KEY });
  assert.equal(s.hasKey, true); assert.equal('key' in s, false);
  assert.ok(!fs.readFileSync(path.join(tmp, 'remote.json'), 'utf8').includes(KEY), 'the key is not in the saved list');
  assert.ok(!JSON.stringify(remote.list()).includes(KEY));
});

test('test: reads the GPU from a ComfyUI engine, says when the key is wrong or missing, and when nothing is there', async () => {
  const [s] = remote.list();
  const ok = await remote.test(s.id);
  assert.equal(ok.ok, true); assert.equal(ok.kind, 'comfyui'); assert.match(ok.gpu, /RTX 4080 SUPER/); assert.equal(ok.vramGB, 16);
  assert.equal(remote.list()[0].lastTest.ok, true, 'the result is remembered');
  store.set(s.id, 'wrong-key');
  assert.match((await remote.test(s.id)).error, /refused the access key/);
  store.delete(s.id);
  assert.match((await remote.test(s.id)).error, /wants an access key/);
  const dead = remote.add({ name: 'dead', provider: 'ssh', url: 'http://127.0.0.1:9' });
  const r = await remote.test(dead.id);
  assert.equal(r.ok, false); assert.ok(!JSON.stringify(r).includes(KEY));
});

test('remove forgets the server and its key', () => {
  const [s] = remote.list(); store.set(s.id, KEY);
  remote.remove(s.id);
  assert.ok(!remote.list().some((x) => x.id === s.id)); assert.equal(store.has(s.id), false);
});

test.after(async () => { fake.close(); fs.rmSync(tmp, { recursive: true, force: true }); });
