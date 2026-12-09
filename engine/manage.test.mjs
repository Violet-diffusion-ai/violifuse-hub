// Package manager, terminal and Comfy Desktop connection. Nothing here installs or starts an app.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as desktop from './comfydesktop.mjs';
import * as packages from './packages.mjs';
import * as terminal from './terminal.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-manage-'));
process.env.VIOLIFUSE_DATA_DIR = path.join(tmp, 'data');
process.env.VIOLIFUSE_COMFY_DESKTOP = path.join(tmp, 'desktop');
const hub = await import('./hub.mjs');

const install = path.join(tmp, 'installs', 'one');
const comfy = path.join(install, 'ComfyUI');
fs.mkdirSync(path.join(comfy, 'comfy'), { recursive: true });
for (const f of ['main.py', 'nodes.py', 'folder_paths.py', 'server.py', 'requirements.txt']) fs.writeFileSync(path.join(comfy, f), '');
fs.mkdirSync(path.join(tmp, 'desktop', 'instance-model-paths'), { recursive: true });
fs.writeFileSync(path.join(tmp, 'desktop', 'installations.json'), JSON.stringify([{ id: 'inst-1', name: 'one', installPath: install, launchArgs: '--enable-manager --output-directory "X:\\my pics" --listen 127.0.0.1 --port 8123' }]));
fs.writeFileSync(path.join(tmp, 'desktop', 'settings.json'), JSON.stringify({ inputDir: 'X:\\in', outputDir: 'X:\\other' }));
fs.writeFileSync(path.join(tmp, 'desktop', 'instance-model-paths', 'inst-1.yaml'), '');

test('a Desktop install starts with its own options, folders and port', () => {
  const rec = desktop.match(comfy);
  assert.equal(rec.id, 'inst-1');
  assert.equal(desktop.match(path.join(tmp, 'elsewhere')), null);
  const { args, port } = desktop.launch(rec);
  assert.equal(port, 8123);
  assert.ok(!args.includes('--port'));
  assert.equal(args[args.indexOf('--output-directory') + 1], 'X:\\my pics');
  assert.equal(args.filter((a) => a === '--output-directory').length, 1);
  assert.equal(args[args.indexOf('--input-directory') + 1], 'X:\\in');
  assert.ok(args[args.indexOf('--extra-model-paths-config') + 1].endsWith('inst-1.yaml'));
  const l = hub.launchArgs({ id: 'a', recipe: 'comfyui', dir: comfy, shared: {} }, port);
  assert.equal(l[0], 'main.py');
  assert.deepEqual(l.slice(-2), ['--port', '8123']);
});

test('versions and environments of a Desktop install are left to Comfy Desktop', async () => {
  fs.mkdirSync(process.env.VIOLIFUSE_DATA_DIR, { recursive: true });
  fs.writeFileSync(path.join(process.env.VIOLIFUSE_DATA_DIR, 'instances.json'), JSON.stringify([{ id: 'd', recipe: 'comfyui', name: 'd', dir: comfy, python: null, adopted: true }]));
  for (const op of [hub.appUpdate, hub.appRebuild, hub.appReinstall, hub.appCopy]) await assert.rejects(op('d'), /Comfy Desktop/);
});

const ctx = (calls) => ({ inst: { name: 'x', dir: tmp, python: 'py', torch: 'cuda' }, r: { torch: { cuda: ['torch', '--index-url', 'https://example/cu'] } },
  run: async (cmd, args) => { calls.push(args); return { code: 0, out: 'Using Python 3.12\n[{"name":"a","version":"1","latest_version":"2"}]' }; } });

test('package manager: reads uv lists, keeps PyTorch on its own index, refuses options', async () => {
  const calls = [];
  assert.deepEqual(await packages.list(ctx(calls)), [{ name: 'a', version: '1', latest_version: '2' }]);
  assert.deepEqual(await packages.outdated(ctx(calls)), { a: '2' });
  await packages.install(ctx(calls), 'torch==2.1', { upgrade: true });
  assert.ok(calls.at(-1).join(' ').includes('--index-url https://example/cu'));
  await packages.install(ctx(calls), 'numpy>=1,<2 invokeai[cuda]');
  assert.ok(!calls.at(-1).includes('--index-url'));
  for (const bad of ['--target=C:\\x', '-r', 'a;b', '']) await assert.rejects(packages.install(ctx(calls), bad));
  await assert.rejects(packages.uninstall(ctx(calls), '-y'));
});

test('the terminal runs commands with the environment it was given', { timeout: 20000 }, async () => {
  let out = ''; let seen;
  const got = new Promise((r) => { seen = r; });
  terminal.open('t', { cwd: tmp, env: { ...process.env, VF_PROBE: 'violet-ok' }, onData: (d) => { out += d; if (out.includes('violet-ok')) seen(); } });
  terminal.send('t', process.platform === 'win32' ? 'echo %VF_PROBE%' : 'echo $VF_PROBE');
  await got;
  terminal.close('t');
  assert.equal(terminal.isOpen('t'), false);
});

test('Comfy Desktop itself: version, newer release, update only while closed', async () => {
  const prog = path.join(tmp, 'program');
  fs.mkdirSync(path.join(prog, 'resources'), { recursive: true });
  const exe = path.join(prog, 'Comfy Desktop.exe');
  fs.writeFileSync(exe, '');
  fs.writeFileSync(path.join(prog, 'resources', 'app-update.yml'), 'provider: generic\nurl: https://example.test/feed\n');
  process.env.VIOLIFUSE_COMFY_DESKTOP_EXE = exe;
  let ver = '1.2.4.0', open = true;
  const calls = [];
  const run = async (cmd, args) => {
    calls.push([cmd, ...args]);
    if (cmd === 'tasklist') return { code: 0, out: open ? 'Comfy Desktop.exe  42' : 'INFO: No tasks' };
    if (cmd === 'winget') { ver = '1.2.5.0'; return { code: 0, out: 'Successfully installed' }; }
    return { code: 0, out: ver };
  };
  const fetcher = async (url) => { assert.equal(url, 'https://example.test/feed/latest.yml'); return { ok: true, text: async () => 'version: 1.2.5\n' }; };
  const s = await desktop.appState({ run, fetcher, platform: 'win32' });
  assert.deepEqual([s.version, s.latest, s.updateAvailable, s.running], ['1.2.4', '1.2.5', true, true]);
  await assert.rejects(desktop.manageApp('update', { run, platform: 'win32' }), /close Comfy Desktop/);
  assert.equal(calls.some((c) => c[0] === 'winget'), false);
  open = false;
  assert.deepEqual(await desktop.manageApp('update', { run, platform: 'win32' }), { version: '1.2.5' });
  assert.deepEqual(calls.find((c) => c[0] === 'winget').slice(1, 5), ['upgrade', '-e', '--id', desktop.APP_ID]);
  await assert.rejects(desktop.manageApp('update', { run, platform: 'win32' }), /Successfully|did not/);
  assert.equal(desktop.newer('1.10.0', '1.9.9'), true);
});
