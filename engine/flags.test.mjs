import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as F from './flags.mjs';

const comfy = F.groupsFor('comfyui');
const on = (v, g) => v.groups.find((x) => x.id === g).options.filter((o) => o.on).map((o) => o.label);

test('a button turns an option on, replaces its neighbour in the same group, and Automatic clears it', () => {
  let a = F.pick([], comfy, 'vram', 2);                       // Low
  assert.deepEqual(a, ['--lowvram']);
  a = F.pick(a, comfy, 'vram', 1);                            // High replaces Low
  assert.deepEqual(a, ['--highvram']);
  assert.deepEqual(on(F.view(a, comfy), 'vram'), ['High']);
  a = F.pick(a, comfy, 'vram', 0);                            // Automatic
  assert.deepEqual(a, []);
  assert.deepEqual(on(F.view(a, comfy), 'vram'), ['Automatic']);
});

test('options with a value replace each other and switches toggle independently', () => {
  let a = F.pick([], comfy, 'keep', 1);
  assert.deepEqual(a, ['--reserve-vram', '1']);
  a = F.pick(a, comfy, 'keep', 3);
  assert.deepEqual(a, ['--reserve-vram', '4']);
  a = F.pick(a, comfy, 'switches', 0);                        // Async offload on
  a = F.pick(a, comfy, 'switches', 4);                        // No xformers on
  assert.deepEqual(on(F.view(a, comfy), 'switches'), ['Async offload', 'No xformers']);
  a = F.pick(a, comfy, 'switches', 0);                        // Async offload off again
  assert.deepEqual(a, ['--reserve-vram', '4', '--disable-xformers']);
});

test('options the buttons do not know are kept and shown as chips, and can be removed', () => {
  const a = ['--enable-manager', '--listen', '127.0.0.1,10.24.24.1', '--lowvram'];
  const v = F.view(a, comfy);
  assert.deepEqual(v.other, ['--enable-manager', '--listen 127.0.0.1,10.24.24.1']);
  assert.deepEqual(F.dropOther(a, comfy, '--listen 127.0.0.1,10.24.24.1'), ['--enable-manager', '--lowvram']);
  assert.deepEqual(F.pick(a, comfy, 'vram', 3), ['--enable-manager', '--listen', '127.0.0.1,10.24.24.1', '--novram']);
});

test('typed options are checked, never passed through a shell', () => {
  assert.deepEqual(F.parseCustom('--cache-lru 20'), ['--cache-lru', '20']);
  assert.throws(() => F.parseCustom('rm -rf'), /starts with --/);
  assert.throws(() => F.parseCustom('--x; calc'), /characters/);
  assert.deepEqual(F.add(['--cache-lru', '5'], ['--cache-lru', '20']), ['--cache-lru', '20']);
});

test('every family has buttons, and unknown apps fall back to none', () => {
  for (const id of ['comfyui', 'comfyui-zluda', 'forge-neo', 'reforge', 'automatic1111', 'fooocus-mre', 'sdnext']) assert.ok(F.groupsFor(id), id);
  assert.equal(F.groupsFor('invokeai'), null);
});

test('the port is kept apart from the options', () => {
  assert.deepEqual(F.withoutPort(['--a', '--port', '8288', '--b']), { args: ['--a', '--b'], port: '8288' });
  assert.ok(F.sameArgs(['--a', '--b', '1'], ['--b', '1', '--a']));
});

test('sending options to Comfy Desktop keeps its port, backs up once and refuses while it is open', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-flags-'));
  process.env.VIOLIFUSE_COMFY_DESKTOP = dir;
  try {
    const file = path.join(dir, 'installations.json');
    fs.writeFileSync(file, JSON.stringify([{ id: 'a', installPath: 'X:\\a', launchArgs: '--enable-manager --port 8288' }, { id: 'b', installPath: 'X:\\b', launchArgs: '--port 8189' }]));
    const D = await import('./comfydesktop.mjs');
    assert.throws(() => D.writeFlags({ id: 'a' }, ['--lowvram'], { open: () => true }), /close it/);
    assert.equal(fs.existsSync(`${file}.violifuse-backup`), false);
    assert.equal(D.writeFlags({ id: 'a' }, ['--enable-manager', '--cache-lru', '20', '--note', 'two words'], { open: () => false }), '--enable-manager --cache-lru 20 --note "two words" --port 8288');
    D.writeFlags({ id: 'a' }, [], { open: () => false });
    const now = JSON.parse(fs.readFileSync(file, 'utf8'));
    assert.equal(now[0].launchArgs, '--port 8288');
    assert.equal(now[1].launchArgs, '--port 8189');                                  // the other install is untouched
    assert.equal(JSON.parse(fs.readFileSync(`${file}.violifuse-backup`, 'utf8'))[0].launchArgs, '--enable-manager --port 8288');   // the first state, kept once
    assert.deepEqual(D.flags({ launchArgs: '--a --port 1 --b' }), ['--a', '--b']);
  } finally { fs.rmSync(dir, { recursive: true, force: true }); delete process.env.VIOLIFUSE_COMFY_DESKTOP; }
});

test('a Comfy Desktop install: sync pulls its options, buttons write them back, and the launch line has each option once', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-flags-'));
  const keep = ['VIOLIFUSE_COMFY_DESKTOP', 'VIOLIFUSE_COMFY_DESKTOP_EXE', 'VIOLIFUSE_DATA_DIR'].map((k) => [k, process.env[k]]);
  process.env.VIOLIFUSE_COMFY_DESKTOP = path.join(dir, 'desktop');
  process.env.VIOLIFUSE_COMFY_DESKTOP_EXE = path.join(dir, 'none.exe');   // not installed here, so never "open"
  process.env.VIOLIFUSE_DATA_DIR = path.join(dir, 'hub');
  fs.mkdirSync(process.env.VIOLIFUSE_COMFY_DESKTOP); fs.mkdirSync(process.env.VIOLIFUSE_DATA_DIR);
  const desk = path.join(process.env.VIOLIFUSE_COMFY_DESKTOP, 'installations.json');
  fs.writeFileSync(desk, JSON.stringify([{ id: 'a', name: 'Alpha', installPath: path.join(dir, 'a'), launchArgs: '--enable-manager --port 8288' }]));
  fs.writeFileSync(path.join(process.env.VIOLIFUSE_DATA_DIR, 'instances.json'), JSON.stringify([{ id: 'x', recipe: 'comfyui', name: 'Alpha', dir: path.join(dir, 'a', 'ComfyUI'), adopted: true, torch: 'cuda', shared: { models: false, outputs: false } }]));
  try {
    const H = await import('./hub.mjs');
    let s = H.flagsGet('x');
    assert.equal(s.desktop.synced, false); assert.equal(s.desktop.theirs, '--enable-manager');
    s = H.flagsSync('x', 'pull');
    assert.equal(s.desktop.synced, true); assert.equal(s.desktop.inSync, true); assert.deepEqual(s.other, ['--enable-manager']);
    s = H.flagsPick('x', 'vram', 2);                                   // Low
    assert.equal(s.desktop.inSync, true);
    assert.equal(JSON.parse(fs.readFileSync(desk, 'utf8'))[0].launchArgs, '--enable-manager --lowvram --port 8288');
    const line = H.launchArgs({ id: 'x', recipe: 'comfyui', dir: path.join(dir, 'a', 'ComfyUI'), extraArgs: ['--enable-manager', '--lowvram'], syncArgs: true }, 9999);
    assert.equal(line.filter((t) => t === '--lowvram').length, 1);
    assert.equal(line.filter((t) => t === '--enable-manager').length, 1);
    assert.equal(line.filter((t) => t === '--port').length, 1);        // one port, the one the Hub was given
    s = H.flagsSync('x', 'stop'); assert.equal(s.desktop.synced, false);
    H.flagsPick('x', 'vram', 3);                                       // not synced: Desktop's file is not touched
    assert.equal(JSON.parse(fs.readFileSync(desk, 'utf8'))[0].launchArgs, '--enable-manager --lowvram --port 8288');
    fs.writeFileSync(path.join(process.env.VIOLIFUSE_COMFY_DESKTOP, 'installations.json'), JSON.stringify([]));
    assert.deepEqual(H.desktopInstalls(), []);
  } finally {
    for (const [k, v] of keep) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
