// node --test engine/library.test.mjs   (fake Stability Matrix folder in a temp dir; the real library is never touched)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-lib-'));
process.env.VIOLIFUSE_DATA_DIR = path.join(tmp, 'hubdata');
process.env.VIOLINET_DATA_DIR = path.join(tmp, 'violinet');
const hub = await import('./hub.mjs');
const lib = await import('./library.mjs');

const mk = (...p) => fs.mkdirSync(path.join(tmp, ...p), { recursive: true });
const put = (rel, body = 'x') => { const f = path.join(tmp, rel); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, body); };
const D = path.join(tmp, 'stability', 'Data');
// a Stability Matrix library: ComfyUI (with a venv and pictures), a package type the Hub has no recipe for, models, images
mk('stability', 'Data', 'Assets'); mk('stability', 'Data', 'PortableGit');
for (const d of ['comfy', 'custom_nodes', 'venv/Scripts', 'venv/bin']) mk('stability', 'Data', 'Packages', 'ComfyUI', d);
put('stability/Data/Packages/ComfyUI/main.py'); put('stability/Data/Packages/ComfyUI/venv/Scripts/python.exe'); put('stability/Data/Packages/ComfyUI/venv/bin/python');
put('stability/Data/Packages/ComfyUI/output/one.png');
mk('stability', 'Data', 'Packages', 'Mystery');
put('stability/Data/Models/StableDiffusion/sdxl.safetensors', '12345'); put('stability/Data/Models/Lora/a.safetensors', '123'); put('stability/Data/Models/Lora/sub/b.safetensors', '12');
put('stability/Data/Models/Lora/readme.txt', 'not a model'); mk('stability', 'Data', 'Models', 'VAE'); mk('stability', 'Data', 'Images', 'Text2Img');

test('a folder that matches two recipes gets the more specific one (SD.Next is not AUTOMATIC1111)', () => {
  for (const f of ['launch.py', 'webui.py', 'installer.py']) put(`sdn/${f}`); mk('sdn', 'modules'); mk('sdn', 'extensions-builtin');
  assert.equal(hub.detectRecipe(path.join(tmp, 'sdn')).id, 'sdnext');
  mk('a1111', 'modules'); mk('a1111', 'javascript'); mk('a1111', 'extensions-builtin'); put('a1111/launch.py'); put('a1111/webui.py');
  assert.equal(hub.detectRecipe(path.join(tmp, 'a1111')).id, 'automatic1111');
});

test('countModels counts model files only, with sizes, per folder', () => {
  const c = lib.countModels(path.join(D, 'Models'));
  assert.equal(c.files, 3); assert.equal(c.bytes, 5 + 3 + 2);
  assert.deepEqual(c.folders.Lora, { files: 2, bytes: 5 }); assert.deepEqual(c.folders.VAE, { files: 0, bytes: 0 });
});

test('findLibraries accepts the library or its parent folder', () => {
  assert.ok(lib.findLibraries(D).includes(D));
  assert.ok(lib.findLibraries(path.join(tmp, 'stability')).includes(D));
});

test('preview says what would happen and writes nothing', () => {
  const before = fs.existsSync(process.env.VIOLIFUSE_DATA_DIR);
  const p = lib.previewLibrary(hub, D);
  assert.deepEqual(p.packages.map((x) => [x.name, x.status]).sort(), [['ComfyUI', 'ready'], ['Mystery', 'not-recognised']]);
  assert.equal(p.models.files, 3);
  assert.deepEqual(p.outputs.map((o) => path.basename(o.dir)).sort(), ['Images', 'output']);
  assert.equal(fs.existsSync(process.env.VIOLIFUSE_DATA_DIR), before, 'preview did not create the hub data folder');
});

test('import adds the packages it recognises, points the Hub at the same Models folder, records the picture folders, and is idempotent', () => {
  const snapshot = (dir) => fs.readdirSync(dir, { recursive: true }).map(String).sort().join('|');
  const sm = snapshot(path.join(tmp, 'stability'));
  const r = lib.importLibrary(hub, D);
  assert.deepEqual(r.adopted, ['ComfyUI']);
  assert.equal(r.skipped.length, 1); assert.match(r.skipped[0].why, /no recipe/);
  assert.equal(r.modelFiles, 3);
  const s = hub.getSettings();
  assert.equal(s.modelsRoot, path.join(D, 'Models')); assert.equal(s.modelsLayout, 'stability');
  assert.equal(s.imported.dataDir, D); assert.equal(s.imported.outputs.length, 2);
  assert.equal(hub.loadInstancesSync().length, 1); assert.equal(hub.loadInstancesSync()[0].adopted, true);
  assert.equal(snapshot(path.join(tmp, 'stability')), sm, 'Stability Matrix folder unchanged: nothing written, moved or copied into it');
  const again = lib.importLibrary(hub, D);
  assert.deepEqual(again.adopted, []); assert.equal(hub.loadInstancesSync().length, 1);
  assert.match(again.skipped.find((x) => x.name === 'ComfyUI').why, /already/);
});

test('a file the Hub files after the import lands inside the imported Models folder', async () => {
  const dl = path.join(tmp, 'dl'); fs.mkdirSync(dl);
  const f = path.join(dl, 'new_lora.safetensors'); fs.writeFileSync(f, 'x');
  const rec = await hub.ingestFile({ src: f, filename: 'new_lora.safetensors', url: 'https://huggingface.co/a/b/resolve/main/loras/new_lora.safetensors' });
  assert.equal(rec.dest, path.join(D, 'Models', 'Lora', 'new_lora.safetensors'));
  assert.equal(hub.listDownloads()[0].id, rec.id);
  const moved = hub.sortDownload(rec.id, 'LyCORIS');
  assert.equal(moved.dest, path.join(D, 'Models', 'LyCORIS', 'new_lora.safetensors')); assert.ok(fs.existsSync(moved.dest));
  assert.throws(() => hub.sortDownload(rec.id, '../x'), /not a model folder/);
});

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
