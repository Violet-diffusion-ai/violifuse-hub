import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as rt from './runtime.mjs';
import { writeConfig, parseFds, formatFds } from './appconfig.mjs';

test('app environment drops other Pythons, conda and pip settings, and seals user site-packages', () => {
  const env = rt.appEnv({
    base: { PATH: 'C:\\Windows', PYTHONPATH: 'C:\\other', CONDA_PREFIX: 'C:\\conda', VIRTUAL_ENV: 'C:\\x', PIP_INDEX_URL: 'https://evil', UV_CACHE_DIR: 'C:\\old', KEEP: '1' },
    venv: 'D:\\apps\\a\\.venv', source: 'violifuse', root: 'D:\\rt', hfHome: 'D:\\rt\\hf',
  });
  for (const k of ['PYTHONPATH', 'CONDA_PREFIX', 'PIP_INDEX_URL']) assert.equal(env[k], undefined, k);
  assert.equal(env.KEEP, '1');
  assert.equal(env.VIRTUAL_ENV, 'D:\\apps\\a\\.venv');
  assert.equal(env.PYTHONNOUSERSITE, '1');
  assert.equal(env.UV_CACHE_DIR, path.join('D:\\rt', 'uv-cache'));
  assert.equal(env.UV_LINK_MODE, 'hardlink');
  assert.equal(env.HF_HOME, 'D:\\rt\\hf');
  assert.ok(env.PATH.startsWith(path.join('D:\\apps\\a\\.venv', process.platform === 'win32' ? 'Scripts' : 'bin')));
});

test('system runtime uses system Pythons and uv\'s own cache', () => {
  const env = rt.appEnv({ base: { PATH: '' }, source: 'system', root: 'D:\\rt' });
  assert.equal(env.UV_PYTHON_PREFERENCE, 'only-system');
  assert.equal(env.UV_CACHE_DIR, undefined);
});

test('Hub-wide variables apply to every app; an app\'s own win; empty removes', () => {
  const env = rt.appEnv({ base: { PATH: '', A: 'base', B: 'base' }, globalEnv: { A: 'hub', C: 'hub' }, ownEnv: { C: 'app', B: '' }, root: 'D:/rt' });
  assert.equal(env.A, 'hub'); assert.equal(env.C, 'app'); assert.equal(env.B, undefined);
  assert.throws(() => rt.appEnv({ base: {}, root: 'D:/rt', ownEnv: { 'BAD NAME': '1' } }));
});

test('NAME=value text round-trips', () => {
  const e = rt.parseEnv('# comment\nCUDA_VISIBLE_DEVICES=0\n\nHF_HUB_OFFLINE = 1');
  assert.deepEqual(e, { CUDA_VISIBLE_DEVICES: '0', HF_HUB_OFFLINE: '1' });
  assert.equal(rt.formatEnv(e), 'CUDA_VISIBLE_DEVICES=0\nHF_HUB_OFFLINE=1');
  assert.throws(() => rt.parseEnv('just words'));
});

test('.NET download is refused when the checksum does not match', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vfh-dn-'));
  const fake = async (url) => ({ ok: true, json: async () => ({ releases: [{ sdk: { version: '8.0.1', files: [{ rid: `${process.platform === 'win32' ? 'win' : process.platform === 'darwin' ? 'osx' : 'linux'}-${os.arch() === 'arm64' ? 'arm64' : 'x64'}`, name: 'sdk.zip', url: 'https://example.test/sdk.zip', hash: 'deadbeef' }] } }] }), arrayBuffer: async () => new TextEncoder().encode('not the sdk').buffer });
  await assert.rejects(rt.ensureDotnet(root, '8.0', { fetchImpl: fake }), /checksum/);
  assert.equal(fs.existsSync(path.join(root, 'dotnet', 'dotnet.exe')), false);
});

test('app settings files: JSON keeps other keys, FDS sets nested paths', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vfh-cfg-'));
  fs.writeFileSync(path.join(dir, 'config.txt'), JSON.stringify({ default_model: 'x.safetensors', path_loras: 'old' }));
  writeConfig(dir, { format: 'json', file: 'config.txt' }, { path_loras: 'F:/m/loras', path_outputs: 'D:/out' });
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dir, 'config.txt'), 'utf8')), { default_model: 'x.safetensors', path_loras: 'F:/m/loras', path_outputs: 'D:/out' });
  fs.mkdirSync(path.join(dir, 'Data'));
  fs.writeFileSync(path.join(dir, 'Data/Settings.fds'), '# swarm\nIsInstalled: false\nPaths:\n    ModelRoot: Models\n    WildcardsFolder: Wildcards\nNetwork:\n    Port: 7801\n');
  writeConfig(dir, { format: 'fds', file: 'Data/Settings.fds' }, { IsInstalled: 'true', 'Paths.ModelRoot': 'F:/m', 'Paths.SDModelFolder': 'checkpoints' });
  const back = parseFds(fs.readFileSync(path.join(dir, 'Data/Settings.fds'), 'utf8'));
  assert.deepEqual(back, { IsInstalled: 'true', Paths: { ModelRoot: 'F:/m', WildcardsFolder: 'Wildcards', SDModelFolder: 'checkpoints' }, Network: { Port: '7801' } });
  assert.equal(formatFds({ A: { B: '1' } }), 'A:\n    B: 1\n');
  assert.throws(() => writeConfig(dir, { format: 'json', file: '../escape.txt' }, { a: 1 }));
});
