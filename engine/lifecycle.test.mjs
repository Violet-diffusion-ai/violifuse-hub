// node --test engine/lifecycle.test.mjs
// Real git and real uv, no network: the "remote" is a repository in a temp folder, and the apps have no packages to download.
// Needs git, uv and a Python 3.12 on this computer; skips when they are missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import * as life from './lifecycle.mjs';

const have = (cmd) => spawnSync(cmd, ['--version'], { windowsHide: true }).status === 0;
const ready = have('git') && have('uv') && spawnSync('uv', ['python', 'find', '3.12'], { windowsHide: true }).status === 0;
const opts = { skip: !ready && 'needs git, uv and Python 3.12' };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-life-'));
Object.assign(process.env, { GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.com' });
const git = (cwd, ...a) => { const r = spawnSync('git', a, { cwd, encoding: 'utf8', windowsHide: true }); if (r.status !== 0) throw new Error(`git ${a.join(' ')}: ${r.stderr}`); return r.stdout.trim(); };
const url = (p) => 'file:///' + p.replace(/\\/g, '/');
const put = (p, body = 'x') => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, body); };

// the remote: two tagged versions of a tiny app
const remote = path.join(tmp, 'remote'); fs.mkdirSync(remote);
git(remote, 'init', '-q', '-b', 'main');
put(path.join(remote, 'main.py'), 'print(1)'); put(path.join(remote, 'models', 'put_checkpoints_here'), ''); put(path.join(remote, 'comfy', 'ldm', 'models', 'code.py'), '# code in a folder named models');
git(remote, 'add', '-A'); git(remote, 'commit', '-qm', 'one'); git(remote, 'tag', 'v1.0.0');
put(path.join(remote, 'main.py'), 'print(2)'); git(remote, 'commit', '-qam', 'two'); git(remote, 'tag', 'v1.1.0');

const recipe = { name: 'Tiny', python: '3.12', repo: url(remote), ref: 'v1.0.0', install: [], torch: null, outputs: { mode: 'junction', folder: 'outputs' } };
const mkctx = (inst, said = []) => ({ inst, r: recipe, say: (l) => said.push(l), run: (cmd, args, o = {}) => life.runCapture(cmd, args, { cwd: o.cwd || inst.dir, timeout: o.timeout }) });
const app = path.join(tmp, 'apps', 'tiny');
const inst = { id: 'tiny', name: 'Tiny', recipe: 'tiny', dir: app, adopted: false, torch: 'cpu', ref: 'v1.0.0' };

test('setup: clone a pinned version and build its environment', opts, async () => {
  fs.mkdirSync(path.dirname(app), { recursive: true });
  git(tmp, 'clone', '-q', '--depth', '1', '--branch', 'v1.0.0', url(remote), app);
  await life.buildEnv(mkctx(inst));
  assert.ok(fs.existsSync(inst.python), 'a Python environment exists inside the app folder');
});

test('version: tag, commit, python', opts, async () => {
  const v = await life.versionOf(mkctx(inst));
  assert.equal(v.isGit, true); assert.equal(v.describe, 'v1.0.0'); assert.match(v.commit, /^[0-9a-f]{7,}$/); assert.match(v.python, /^3\.12\./);
});

test('scan: a healthy app reports nothing wrong, and sees the newer tag', opts, async () => {
  const s = await life.scan(mkctx(inst));
  assert.equal(s.python, true); assert.deepEqual(s.pipCheck, []);
  assert.equal(s.update.available, true); assert.equal(s.update.latest, 'v1.1.0'); assert.equal(s.ok, true, 'an available update is not an error');
});

test('update: refuses an app with changes of its own; otherwise moves to the newest tag', opts, async () => {
  put(path.join(app, 'main.py'), 'print("mine")');
  await assert.rejects(life.update(mkctx(inst)), /changes of its own/);
  git(app, 'checkout', '--', 'main.py');
  const r = await life.update(mkctx(inst));
  assert.equal(r.updated, true); assert.equal((await life.versionOf(mkctx(inst))).describe, 'v1.1.0');
  assert.equal((await life.update(mkctx(inst))).updated, false, 'the second time there is nothing to do');
});

test('fix: a deleted environment is found by scan and rebuilt by fix', opts, async () => {
  const venv = path.join(app, '.venv'); life.removeTree(venv);
  const bad = await life.scan(mkctx(inst), { network: false });
  assert.equal(bad.python, false); assert.equal(bad.fixable, true); assert.match(bad.issues[0].what, /Python environment/);
  const r = await life.fix(mkctx(inst));
  assert.equal(r.ok, true); assert.deepEqual(r.steps, ['rebuilt the Python environment']); assert.ok(fs.existsSync(inst.python));
});

test('removeTree never follows a link: what a junction points at survives', opts, () => {
  const shared = path.join(tmp, 'shared'); put(path.join(shared, 'canary.txt'), 'alive');
  const victim = path.join(tmp, 'victim'); put(path.join(victim, 'real.txt'));
  fs.symlinkSync(shared, path.join(victim, 'models'), process.platform === 'win32' ? 'junction' : 'dir');
  life.removeTree(victim);
  assert.ok(!fs.existsSync(victim)); assert.equal(fs.readFileSync(path.join(shared, 'canary.txt'), 'utf8'), 'alive');
});

test('backup: code and settings in, environment, weights, pictures and .git out; a note of the exact version and packages', opts, async () => {
  put(path.join(app, 'custom_nodes', 'mine', 'node.py'), '# my node'); put(path.join(app, 'user', 'settings.json'), '{}');
  put(path.join(app, 'models', 'checkpoints', 'big.safetensors'), 'WEIGHTS'); put(path.join(app, 'outputs', 'a.png'), 'png');
  fs.symlinkSync(path.join(tmp, 'shared'), path.join(app, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  const b = await life.backupApp(mkctx(inst), { root: path.join(tmp, 'backups') });
  const f = (p) => fs.existsSync(path.join(b.dir, 'files', p));
  assert.ok(f('main.py') && f('custom_nodes/mine/node.py') && f('user/settings.json') && f('models/put_checkpoints_here'));
  assert.ok(f('comfy/ldm/models/code.py'), 'a code folder that happens to be called models is kept');
  assert.ok(!f('.venv') && !f('models/checkpoints/big.safetensors') && !f('outputs') && !f('.git') && !f('linked'));
  const note = JSON.parse(fs.readFileSync(path.join(b.dir, 'violifuse-backup.json'), 'utf8'));
  assert.equal(note.version.describe, 'v1.1.0'); assert.ok(Array.isArray(note.packages)); assert.equal(note.remote, url(remote));
  assert.deepEqual(life.backupsOf(path.join(tmp, 'backups'), 'tiny'), [b.dir]);
});

test('copy: a new folder with its own environment, no weights, no pictures; it can be set to another version', opts, async () => {
  const nn = { ...inst, id: 'tiny-copy', name: 'Tiny (copy)', dir: path.join(tmp, 'apps', 'tiny-copy'), python: null };
  const r = await life.copyApp(mkctx(inst), { newInst: nn, ref: 'v1.0.0' });
  assert.equal(r.note, null); assert.ok(fs.existsSync(nn.python) && !nn.python.startsWith(app + path.sep), 'its own environment');
  assert.ok(fs.existsSync(path.join(nn.dir, 'custom_nodes', 'mine', 'node.py')));
  assert.ok(!fs.existsSync(path.join(nn.dir, 'models', 'checkpoints', 'big.safetensors')) && !fs.existsSync(path.join(nn.dir, 'outputs')));
  assert.equal((await life.versionOf(mkctx(nn))).commit, git(remote, 'rev-parse', '--short', 'v1.0.0').slice(0, 7).padEnd(0));
  assert.equal(fs.readFileSync(path.join(app, 'main.py'), 'utf8'), 'print(2)', 'the original was not touched');
  await assert.rejects(life.copyApp(mkctx(inst), { newInst: { ...nn } }), /not empty/);
});

test('reinstall: refused for an app the Hub did not install; otherwise backs up, deletes, clones again, rebuilds, keeps custom nodes', opts, async () => {
  await assert.rejects(life.reinstallApp(mkctx({ ...inst, adopted: true }), { backupRoot: path.join(tmp, 'b2') }), /not installed by the Hub/);
  const r = await life.reinstallApp(mkctx(inst), { backupRoot: path.join(tmp, 'b2') });
  assert.ok(fs.existsSync(path.join(r.backup, 'files', 'custom_nodes', 'mine', 'node.py')), 'backup taken first');
  assert.ok(fs.existsSync(path.join(app, 'custom_nodes', 'mine', 'node.py')), 'custom node restored over the fresh checkout');
  assert.ok(fs.existsSync(inst.python)); assert.equal((await life.versionOf(mkctx(inst))).describe, 'v1.0.0', 'back at the pinned version');
  assert.ok(!fs.existsSync(path.join(app, 'models', 'checkpoints', 'big.safetensors')), 'weights were never in the app to begin with after the delete');
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
