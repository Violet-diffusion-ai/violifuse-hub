// node --test engine/share.test.mjs   (temp folders only; real junctions are created and removed inside them)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-share-'));
process.env.VIOLIFUSE_DATA_DIR = path.join(tmp, 'hubdata');
process.env.VIOLINET_DATA_DIR = path.join(tmp, 'violinet');
const share = await import('./share.mjs');
const hub = await import('./hub.mjs');

const mk = (...p) => { fs.mkdirSync(path.join(tmp, ...p), { recursive: true }); return path.join(tmp, ...p); };
const put = (rel, body = 'x') => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); return f; };
const models = mk('Models'); for (const d of ['StableDiffusion', 'Lora', 'VAE']) mk('Models', d);
put('Models/Lora/shared_lora.safetensors', 'S');
const settings = { modelsRoot: models, modelsLayout: 'stability', outputsRoot: path.join(tmp, 'Pictures') };
const recipe = { name: 'Fake', models: { links: { checkpoints: 'models/checkpoints', loras: 'models/loras', vae: 'models/vae', controlnet: 'models/controlnet' } }, outputs: { mode: 'junction', folder: 'outputs' } };
const app = (n) => path.join(tmp, 'apps', n);

test('status: an empty folder or a placeholder-only folder is ready; a folder with no shared counterpart says so', () => {
  put('apps/a/models/checkpoints/put_checkpoints_here', ''); mk('apps', 'a', 'models', 'loras');
  const rows = Object.fromEntries(share.linkStatus({ dir: app('a') }, recipe, settings).map((r) => [r.key, r.state]));
  assert.deepEqual(rows, { checkpoints: 'ready', loras: 'ready', vae: 'ready', controlnet: 'no-shared-folder' });
});

test('link: the app sees the shared files through its own folder; the original folder is kept aside; running it twice changes nothing', () => {
  const said = [];
  const r = share.applyLinks({ dir: app('a') }, recipe, settings, (m) => said.push(m));
  assert.deepEqual(r.filter((x) => x.did === 'linked').map((x) => x.key).sort(), ['checkpoints', 'loras', 'vae']);
  assert.equal(fs.readFileSync(path.join(app('a'), 'models', 'loras', 'shared_lora.safetensors'), 'utf8'), 'S');
  assert.ok(fs.lstatSync(path.join(app('a'), 'models', 'loras')).isSymbolicLink());
  assert.ok(fs.existsSync(path.join(app('a'), 'models', 'checkpoints.violifuse-original', 'put_checkpoints_here')), 'the original folder and its placeholder were kept');
  assert.equal(share.applyLinks({ dir: app('a') }, recipe, settings).filter((x) => x.did === 'linked').length, 0);
  // a file the app writes lands in the shared folder
  fs.writeFileSync(path.join(app('a'), 'models', 'loras', 'made_by_app.safetensors'), 'N');
  assert.ok(fs.existsSync(path.join(models, 'Lora', 'made_by_app.safetensors')));
});

test('undo: links go, shared files stay, original folders come back', () => {
  const gone = share.removeLinks({ dir: app('a') }, recipe);
  assert.deepEqual(gone.sort(), ['checkpoints', 'loras', 'vae']);
  assert.ok(fs.existsSync(path.join(models, 'Lora', 'shared_lora.safetensors')) && fs.existsSync(path.join(models, 'Lora', 'made_by_app.safetensors')), 'what the link pointed at is untouched');
  assert.ok(fs.existsSync(path.join(app('a'), 'models', 'checkpoints', 'put_checkpoints_here')), 'checkpoints original restored');
  assert.ok(!fs.lstatSync(path.join(app('a'), 'models', 'loras')).isSymbolicLink());
  assert.ok(!fs.existsSync(path.join(app('a'), 'models', 'vae')), 'a link made where nothing existed is simply removed');
});

test('a folder with real files is never linked over; bring-over moves them in, never overwriting, then links', () => {
  put('apps/b/models/loras/own.safetensors', 'own'); put('apps/b/models/loras/shared_lora.safetensors', 'DIFFERENT'); put('apps/b/models/loras/sub/deep.safetensors', 'deep');
  const before = Object.fromEntries(share.linkStatus({ dir: app('b') }, recipe, settings).map((r) => [r.key, r.state]));
  assert.equal(before.loras, 'has-files');
  share.applyLinks({ dir: app('b') }, recipe, settings);
  assert.ok(!fs.lstatSync(path.join(app('b'), 'models', 'loras')).isSymbolicLink(), 'left alone');
  const r = share.bringModelsOver({ dir: app('b') }, recipe, settings);
  assert.equal(r.moved, 3);
  assert.equal(fs.readFileSync(path.join(models, 'Lora', 'shared_lora.safetensors'), 'utf8'), 'S', 'the shared file was not overwritten');
  assert.equal(fs.readFileSync(path.join(models, 'Lora', 'shared_lora (2).safetensors'), 'utf8'), 'DIFFERENT');
  assert.ok(fs.existsSync(path.join(models, 'Lora', 'sub', 'deep.safetensors')) && fs.existsSync(path.join(models, 'Lora', 'own.safetensors')));
  assert.ok(fs.lstatSync(path.join(app('b'), 'models', 'loras')).isSymbolicLink());
});

test('moving across drives is refused before anything is touched', { skip: process.platform !== 'win32' }, () => {
  const other = tmp[0].toLowerCase() === 'z' ? 'Y:\\x' : 'Z:\\x';
  assert.throws(() => share.moveContents(app('b'), other), /different drives/);
});

test('pictures: sources are de-duplicated through links, counted, and the newest come first', () => {
  const rc = { id: 'fake', name: 'Fake', outputs: { mode: 'junction', folder: 'outputs' } };
  const inst = { id: 'fake', name: 'Fake', recipe: 'fake', dir: app('c'), shared: { outputs: false } };
  put('apps/c/outputs/old.png', 'x'); put('apps/c/outputs/note.txt', 't'); put('apps/c/outputs/sub/new.webp', 'x');
  fs.utimesSync(path.join(app('c'), 'outputs', 'old.png'), new Date(2020, 0, 1), new Date(2020, 0, 1));
  const src = share.pictureSources({ instances: [inst], recipes: { fake: rc }, settings });
  assert.equal(src.length, 1); assert.equal(src[0].count, 2); assert.equal(src[0].shared, false);
  assert.deepEqual(share.recentPictures([{ dir: src[0].dir, label: 'Fake' }], 5).map((p) => p.name), ['new.webp', 'old.png']);
  // now shared: own folder becomes a link to <Pictures>/fake, and it must be listed once
  const target = mk('Pictures', 'fake'); fs.rmSync(path.join(app('c'), 'outputs'), { recursive: true }); fs.symlinkSync(target, path.join(app('c'), 'outputs'), process.platform === 'win32' ? 'junction' : 'dir');
  put('Pictures/fake/x.png');
  const again = share.pictureSources({ instances: [{ ...inst, shared: { outputs: true } }], recipes: { fake: rc }, settings });
  assert.equal(again.length, 1, 'the link and its target are one place'); assert.equal(again[0].shared, true); assert.equal(again[0].count, 1);
});

test('pictures: a shared app whose own folder still holds old pictures keeps showing that folder, so they can be brought over', () => {
  const rc = { id: 'fake', name: 'Fake', outputs: { mode: 'junction', folder: 'outputs' } };
  const inst = { id: 'late', name: 'Late', recipe: 'fake', dir: app('d'), shared: { outputs: true } };
  put('apps/d/outputs/img.png');
  const src = share.pictureSources({ instances: [inst], recipes: { fake: rc }, settings }).filter((x) => x.id === 'late');
  assert.equal(src.length, 1); assert.match(src[0].label, /own folder/); assert.equal(src[0].canBring, true); assert.equal(src[0].sharing, true); assert.equal(src[0].shared, false);
});

test('engine: method link needs a verified layout, is remembered, and replaces the settings for that app', async () => {
  const dir = mk('apps', 'comfy'); for (const d of ['comfy', 'custom_nodes', '.venv/Scripts', '.venv/bin', 'models/loras', 'models/checkpoints']) mk('apps', 'comfy', d);
  put('apps/comfy/main.py'); put('apps/comfy/.venv/Scripts/python.exe'); put('apps/comfy/.venv/bin/python');
  hub.setSettings({ modelsRoot: models, modelsLayout: 'stability', outputsRoot: path.join(tmp, 'Pictures2') });
  const inst = hub.adopt(dir, { name: 'Comfy' });
  const asConfig = hub.launchArgs({ ...inst, shared: { models: true, outputs: false, method: 'config' } }, 8188);
  assert.ok(asConfig.includes('--extra-model-paths-config'), 'settings method still passes the config file');
  const upd = hub.update(inst.id, { shared: { models: true, outputs: false, method: 'link' } });
  assert.equal(upd.shared.method, 'link');
  const asLink = hub.launchArgs(upd, 8188);
  assert.ok(!asLink.includes('--extra-model-paths-config'), 'link method passes no config file');
  assert.ok(fs.lstatSync(path.join(dir, 'models', 'loras')).isSymbolicLink(), 'the folder now points at the shared one');
  assert.deepEqual(hub.modelLinks(inst.id).filter((r) => r.state === 'linked').map((r) => r.key).sort(), ['checkpoints', 'loras', 'vae']);
  assert.throws(() => hub.update(inst.id, { shared: { models: true, method: 'rope' } }), /config or link/);
  const undone = await hub.shareAction(inst.id, 'undo');
  assert.deepEqual(undone.removed.sort(), ['checkpoints', 'loras', 'vae']);
  const sd = path.join(tmp, 'apps', 'sdn'); for (const d of ['modules', 'extensions-builtin', '.venv/Scripts', '.venv/bin']) mk('apps', 'sdn', d);
  for (const f of ['launch.py', 'installer.py', 'webui.py', '.venv/Scripts/python.exe', '.venv/bin/python']) put(`apps/sdn/${f}`);
  const sdn = hub.adopt(sd, { name: 'SDN' });
  assert.throws(() => hub.update(sdn.id, { shared: { models: true, method: 'link' } }), /no verified folder layout/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
