// node --test engine/hub.test.mjs   (no network, no installs; uses a throwaway data folder)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-'));
process.env.VIOLIFUSE_DATA_DIR = tmp;
process.env.VIOLINET_DATA_DIR = path.join(tmp, 'violinet');
const hub = await import('./hub.mjs');
hub.setSettings({ installRoot: path.join(tmp, 'Packages') });   // nothing a test does may land in the real install folder

test('every shipped recipe passes the check', () => {
  const r = hub.loadRecipes();
  assert.ok(r.comfyui && r.comfyui.status === 'tested');
  for (const x of Object.values(r)) assert.deepEqual(hub.checkRecipe(x), [], x.id);
});

test('a broken recipe is refused with reasons', () => {
  const bad = hub.checkRecipe({ id: 'Bad Id', status: 'maybe', repo: 'http://x', launch: { args: 'no' } });
  assert.ok(bad.length >= 5);
});

test('adopt detects a ComfyUI folder, never writes into it, and refuses duplicates', () => {
  const dir = path.join(tmp, 'Comfy');
  for (const d of ['comfy', 'custom_nodes', path.join('.venv', 'Scripts')]) fs.mkdirSync(path.join(dir, d), { recursive: true });
  fs.writeFileSync(path.join(dir, 'main.py'), '');
  fs.writeFileSync(path.join(dir, '.venv', 'Scripts', 'python.exe'), '');
  fs.mkdirSync(path.join(dir, '.venv', 'bin'), { recursive: true });
  fs.writeFileSync(path.join(dir, '.venv', 'bin', 'python'), '');
  const before = fs.readdirSync(dir).sort();
  const inst = hub.adopt(dir, { name: 'My Comfy' });
  assert.equal(inst.recipe, 'comfyui');
  assert.equal(inst.adopted, true);
  assert.deepEqual(inst.shared, { models: false, outputs: false });
  assert.deepEqual(fs.readdirSync(dir).sort(), before);
  assert.throws(() => hub.adopt(dir), /already/);
});

test('launch args carry port, CPU flag, shared models file and shared outputs', () => {
  hub.setSettings({ modelsRoot: path.join(tmp, 'Models'), outputsRoot: path.join(tmp, 'Out') });
  fs.mkdirSync(path.join(tmp, 'Models', 'Lora'), { recursive: true });
  const inst = { id: 'x', recipe: 'comfyui', dir: tmp, torch: 'cpu', shared: { models: true, outputs: true } };
  const args = hub.launchArgs(inst, 23456);
  assert.equal(args[0], 'main.py');
  assert.ok(args.includes('23456') && args.includes('--cpu'));
  const yaml = fs.readFileSync(args[args.indexOf('--extra-model-paths-config') + 1], 'utf8');
  assert.match(yaml, /^violifuse:\n {2}base_path: .*Models\n {2}loras: \|\n {4}Lora\n$/);
  assert.equal(args[args.indexOf('--output-directory') + 1], path.join(tmp, 'Out', 'x'));
});

test('install refuses a folder that is not empty and unsupported recipes', async () => {
  const dir = path.join(tmp, 'full');
  fs.mkdirSync(dir); fs.writeFileSync(path.join(dir, 'f'), '');
  await assert.rejects(hub.install('comfyui', { dir }), /not empty/);
  await assert.rejects(hub.install('sdfx', {}), /cannot be installed yet/);
});

test('forget drops it from the list and keeps the folder', async () => {
  const dir = path.join(tmp, 'Comfy');
  const inst = (await hub.listInstances()).find((i) => i.dir === dir);
  hub.forget(inst.id);
  assert.equal((await hub.listInstances()).some((i) => i.id === inst.id), false);
  assert.ok(fs.existsSync(path.join(dir, 'main.py')));
});
