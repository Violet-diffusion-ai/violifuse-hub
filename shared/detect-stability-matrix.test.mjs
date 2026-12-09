// node shared/detect-stability-matrix.test.mjs   (builds fake folder trees in a temp dir; touches nothing else)
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, basename } from 'node:path';
import { detectStabilityMatrix, mapModels } from './detect-stability-matrix.mjs';

const root = mkdtempSync(join(tmpdir(), 'sm-detect-'));
const mk = (...p) => mkdirSync(join(root, ...p), { recursive: true });
const touch = (...p) => { mk(...p.slice(0, -1)); writeFileSync(join(root, ...p), ''); };
try {
  // 1. Portable layout as seen in a real install's logs: <exe folder>/Data/{Assets,PortableGit,Packages/ComfyUI/venv}
  mk('portable', 'Data', 'Assets'); mk('portable', 'Data', 'PortableGit');
  mk('portable', 'Data', 'Packages', 'ComfyUI', 'venv'); mk('portable', 'Data', 'Packages', 'ComfyUI', 'comfy'); mk('portable', 'Data', 'Packages', 'ComfyUI', 'custom_nodes');
  touch('portable', 'Data', 'Packages', 'ComfyUI', 'main.py');
  mk('portable', 'Data', 'Packages', 'SD.Next');
  mk('portable', 'Data', 'Models', 'StableDiffusion'); mk('portable', 'Data', 'Models', 'Lora'); mk('portable', 'Data', 'Models', 'LyCORIS'); mk('portable', 'Data', 'Models', 'TextEncoders'); mk('portable', 'Data', 'Models', 'DiffusionModels'); mk('portable', 'Data', 'Models', 'ESRGAN'); mk('portable', 'Data', 'Models', 'Ultralytics', 'bbox');
  // 2. A selected-directory library named differently, found through library.json
  mk('appdata', 'StabilityMatrix'); mk('elsewhere', 'lib', 'Models', 'VAE'); mk('elsewhere', 'lib', 'Packages', 'A1111');
  writeFileSync(join(root, 'appdata', 'StabilityMatrix', 'library.json'), JSON.stringify({ LibraryPath: join(root, 'elsewhere', 'lib') }));
  // 3. Lower-case folder names, one level of parent: <drive>/stability/Data/models
  mk('drive', 'stability', 'Data', 'models', 'Lora'); mk('drive', 'stability', 'Data', 'packages');
  // 4. Not a library: one marker only, and an unrelated folder
  mk('decoy', 'Data', 'Models'); mk('nothing');

  const found = detectStabilityMatrix({ home: join(root, 'home'), appData: join(root, 'appdata'), localAppData: '', driveRoots: [join(root, 'drive')], extraRoots: [join(root, 'portable'), join(root, 'decoy'), join(root, 'nothing'), join(root, 'portable', 'Data')] });
  const dirs = found.map((l) => l.dataDir);
  assert.equal(found.length, 3, `expected 3 libraries, got ${found.length}: ${dirs.join(' | ')}`);

  const portable = found.find((l) => l.dataDir === join(root, 'portable', 'Data'));
  assert.ok(portable, 'portable library found through its parent, listed once even though it was passed twice');
  assert.deepEqual(portable.packages.map((p) => p.name).sort(), ['ComfyUI', 'SD.Next']);
  assert.equal(portable.packages.find((p) => p.name === 'ComfyUI').comfyui, true);
  assert.equal(portable.packages.find((p) => p.name === 'ComfyUI').hasVenv, true);
  assert.equal(portable.packages.find((p) => p.name === 'SD.Next').comfyui, false);
  const cf = portable.models.comfyFolders;
  assert.deepEqual(cf.checkpoints.map((d) => basename(d)), ['StableDiffusion']);
  assert.deepEqual(cf.loras.map((d) => basename(d)).sort(), ['Lora', 'LyCORIS']);
  assert.ok(cf.text_encoders && cf.clip, 'TextEncoders serves both text_encoders and clip');
  assert.ok(cf.diffusion_models && cf.unet && cf.upscale_models, 'DiffusionModels and ESRGAN mapped');
  assert.ok(cf.ultralytics_bbox && cf.ultralytics_bbox[0] === join(root, 'portable', 'Data', 'Models', 'Ultralytics', 'bbox'), 'nested Ultralytics/bbox mapped');
  assert.equal(cf.vae, undefined, 'a folder that does not exist is not reported');
  assert.deepEqual(Object.keys(mapModels(join(root, 'portable', 'Data', 'Models'), 'comfy')), ['ultralytics', 'ultralytics_bbox'], 'comfy layout: only the case-insensitive Ultralytics matches, none of the Stability Matrix names');
  assert.ok(portable.assets && portable.portableGit);

  assert.ok(found.find((l) => l.dataDir === join(root, 'elsewhere', 'lib')), 'library.json LibraryPath followed');
  const lower = found.find((l) => l.dataDir === join(root, 'drive', 'stability', 'Data'));
  assert.ok(lower && lower.models.dir.endsWith('models'), 'lower-case names reported as found');
  console.log('ok: 3 libraries found, decoys rejected', dirs.map((d) => d.replace(root, '<tmp>')));
} finally { rmSync(root, { recursive: true, force: true }); }
