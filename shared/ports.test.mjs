// node --test shared/ports.test.mjs   Uses a temp registry; touches nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import net from 'node:net';
import http from 'node:http';
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const dir = mkdtempSync(join(tmpdir(), 'ports-test-'));
process.env.VIOLINET_DATA_DIR = dir;
process.env.VIOLINET_PORTS_FILE = join(dir, 'ports.json');
const { acquire, release, list, findComfy, freePort, isFree, saveSession, lastSession, pidAlive } = await import('./ports.mjs');
test.after(() => rmSync(dir, { recursive: true, force: true }));

const listen = (port = 0) => new Promise((resolve) => { const s = net.createServer(); s.socks = new Set(); s.on('connection', (c) => { s.socks.add(c); c.on('close', () => s.socks.delete(c)); }); s.listen(port, '127.0.0.1', () => resolve(s)); });
// a silent server keeps its side of a probe connection open, so drop connections before waiting for close
const close = (s) => new Promise((r) => { for (const c of s.socks || []) c.destroy(); s.close(() => r()); });

test('freePort and isFree agree with the operating system', async () => {
  const p = await freePort();
  assert.equal(await isFree(p), true);
  const s = await listen(p);
  assert.equal(await isFree(p), false);
  await close(s);
});

test('random policy gives each id its own free port, and asking again returns the same lease', async () => {
  const a = await acquire({ id: 'one', kind: 'app' });
  const b = await acquire({ id: 'two', kind: 'app' });
  assert.notEqual(a.port, b.port);
  assert.equal((await acquire({ id: 'one', kind: 'app' })).port, a.port, 'same id, same live process: same lease');
  assert.equal((await list()).length >= 2, true);
  assert.equal(await release('one'), 1);
  assert.equal((await list()).some((l) => l.id === 'one'), false);
  await release('two');
});

test('many acquires at once never share a port (the lock works)', async () => {
  const got = await Promise.all(Array.from({ length: 12 }, (_, i) => acquire({ id: `burst-${i}`, kind: 'app' })));
  assert.equal(new Set(got.map((l) => l.port)).size, 12);
  for (let i = 0; i < 12; i++) await release(`burst-${i}`);
});

test('sticky policy returns the same port for the same id, and walks on when it is taken', async () => {
  const first = await acquire({ id: 'idea-lab-host', kind: 'app', policy: 'sticky' });
  await release('idea-lab-host');
  const again = await acquire({ id: 'idea-lab-host', kind: 'app', policy: 'sticky' });
  assert.equal(again.port, first.port, 'a free sticky port is reused');
  await release('idea-lab-host');
  const blocker = await listen(first.port);
  const moved = await acquire({ id: 'idea-lab-host', kind: 'app', policy: 'sticky' });
  assert.notEqual(moved.port, first.port, 'a taken sticky port is skipped');
  await close(blocker);
  await release('idea-lab-host');
});

test('a lease whose process is gone is dropped', async () => {
  writeFileSync(process.env.VIOLINET_PORTS_FILE, JSON.stringify({ leases: [{ id: 'ghost', kind: 'app', port: 23456, pid: 2147483000, since: 'x', meta: {} }] }));
  assert.equal(pidAlive(2147483000), false);
  assert.equal((await list()).some((l) => l.id === 'ghost'), false);
});

test('findComfy confirms instances by /system_stats, from leases and from the usual ports', async () => {
  const fake = http.createServer((req, res) => {
    if (req.url === '/system_stats') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ system: { comfyui_version: '0.39.2' }, devices: [{ name: 'cuda:0 RTX 3060' }] })); } else { res.statusCode = 404; res.end(); }
  });
  await new Promise((r) => fake.listen(0, '127.0.0.1', r));
  const port = fake.address().port;
  const notComfy = await listen();
  try {
    await acquire({ id: 'comfyui:test', kind: 'comfyui', policy: 'random', meta: {} });
    const lease = (await list('comfyui'))[0];
    // point the lease at the fake server's port, as if that instance had been started on it
    writeFileSync(process.env.VIOLINET_PORTS_FILE, JSON.stringify({ leases: [{ ...lease, port }] }));
    const found = await findComfy({ probe: [notComfy.address().port, port] });
    assert.equal(found.length, 1, JSON.stringify(found));
    assert.equal(found[0].port, port);
    assert.equal(found[0].version, '0.39.2');
    assert.equal(found[0].device, 'cuda:0 RTX 3060');
    assert.equal(found[0].source, 'lease');
    const probeOnly = await findComfy({ probe: [port] });
    // the lease still wins as the source when both know the port
    assert.equal(probeOnly[0].source, 'lease');
  } finally { fake.close(); await close(notComfy); await release('comfyui:test'); }
});

test('sessions are saved and read back', () => {
  const file = saveSession('D:/Comfy/instance one', { workflow: 'wf.json', args: ['--lowvram'] });
  assert.ok(existsSync(file));
  const s = lastSession('D:/Comfy/instance one');
  assert.equal(s.workflow, 'wf.json');
  assert.deepEqual(s.args, ['--lowvram']);
  assert.ok(s.time);
  assert.equal(lastSession('never saved'), null);
});

test('the CLI acquires, lists and releases', () => {
  const cli = fileURLToPath(new URL('./ports-cli.mjs', import.meta.url));
  const run = (...a) => spawnSync('node', [cli, ...a], { encoding: 'utf8', env: process.env });
  const got = JSON.parse(run('acquire', '--id', 'cli-test', '--policy', 'random', '--pid', String(process.pid)).stdout);
  assert.equal(got.id, 'cli-test');
  assert.ok(got.port > 1024);
  assert.ok(JSON.parse(run('list').stdout).some((l) => l.id === 'cli-test'));
  assert.equal(JSON.parse(run('release', '--id', 'cli-test').stdout).released, 1);
  assert.equal(run('nonsense').status, 2);
});
