// Import a Stability Matrix setup into the Hub: its packages, its model folder and its picture folders.
// Read-only toward Stability Matrix (docs/STABILITY-MATRIX-DETECTION.md rule 4): nothing in its library is written, moved or copied.
// "Import" brings the *setup* over, not the files: the Hub points at the same Models folder, so a 300 GB library is not duplicated.
import fs from 'node:fs';
import path from 'node:path';
import { detectStabilityMatrix, describeLibrary, currentEnv, libraryMarkers } from '../shared/detect-stability-matrix.mjs';
import { MODEL_EXT } from '../shared/model-kind.mjs';

const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const child = (dir, name) => { try { const h = fs.readdirSync(dir).find((n) => n.toLowerCase() === name.toLowerCase()); return h ? path.join(dir, h) : null; } catch { return null; } };

/** Model files per top-level folder: { StableDiffusion: { files, bytes }, ... }. Bounded, so a huge disk cannot hang the window. */
export function countModels(modelsDir, { maxEntries = 200000 } = {}) {
  const out = {}; let seen = 0;
  const walk = (dir, bucket, depth) => {
    let ents; try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++seen > maxEntries) return;
      const p = path.join(dir, e.name);
      if (e.isDirectory()) { if (depth < 6) walk(p, bucket, depth + 1); continue; }
      if (!MODEL_EXT.includes(path.extname(e.name).toLowerCase())) continue;
      try { bucket.files++; bucket.bytes += fs.statSync(p).size; } catch { /* vanished */ }
    }
  };
  for (const e of fs.readdirSync(modelsDir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    out[e.name] = { files: 0, bytes: 0 }; walk(path.join(modelsDir, e.name), out[e.name], 0);
  }
  return { folders: out, files: Object.values(out).reduce((a, b) => a + b.files, 0), bytes: Object.values(out).reduce((a, b) => a + b.bytes, 0), truncated: seen > maxEntries };
}

/** The picture folders of one library: Stability Matrix's own `Images`, plus each known package's output folder. */
export function outputFolders(lib, recipes) {
  const out = [];
  const images = child(lib.dataDir, 'Images');
  if (images) out.push({ label: 'Stability Matrix images', dir: images });
  for (const p of lib.packages) {
    // the most specific recipe whose files are all there (SD.Next has everything AUTOMATIC1111 has); recipes with no detect never match
    const r = Object.values(recipes).filter((x) => x.detect?.files?.length && x.detect.files.every((f) => child(p.dir, f))).sort((a, b) => b.detect.files.length - a.detect.files.length)[0];
    const folder = r?.outputs?.folder || (r?.id === 'comfyui' ? 'output' : null);
    const dir = folder && child(p.dir, folder);
    if (dir && isDir(dir)) out.push({ label: `${p.name} pictures`, dir });
  }
  return out;
}

/** What importing would do, without doing it. `h` is the engine (hub.mjs). */
export function previewLibrary(h, dataDir) {
  const lib = describeLibrary(dataDir);
  const recipes = h.loadRecipes();
  const have = new Set(h.loadInstancesSync().map((i) => path.resolve(i.dir).toLowerCase()));
  return {
    dataDir,
    packages: lib.packages.map((p) => {
      const r = h.detectRecipe(p.dir);
      const py = r ? h.pythonOf(p.dir) : null;
      const status = !r ? 'not-recognised' : have.has(path.resolve(p.dir).toLowerCase()) ? 'already-added' : !py ? 'no-python' : 'ready';
      return { name: p.name, dir: p.dir, recipe: r?.name || null, status };
    }),
    models: lib.models ? { dir: lib.models.dir, ...countModels(lib.models.dir) } : null,
    outputs: outputFolders(lib, recipes),
  };
}

/** Find libraries, or accept one the user pointed at (the library or its parent). */
export function findLibraries(pickedDir) {
  const found = detectStabilityMatrix(currentEnv(pickedDir ? [pickedDir] : []));
  return found.map((l) => l.dataDir);
}
export { libraryMarkers };

/** Do it. Idempotent: running it twice adds nothing twice. Returns what happened, one line per thing. */
export function importLibrary(h, dataDir) {
  const pre = previewLibrary(h, dataDir);
  const adopted = []; const skipped = [];
  for (const p of pre.packages) {
    if (p.status === 'ready') { try { adopted.push(h.adopt(p.dir, { name: p.name }).name); } catch (e) { skipped.push({ name: p.name, why: e.message }); } }
    else skipped.push({ name: p.name, why: { 'already-added': 'already in My apps', 'not-recognised': 'the Hub has no recipe for this package type yet', 'no-python': 'no Python environment next to it, so it cannot be started from here' }[p.status] });
  }
  if (pre.models) h.setSettings({ modelsRoot: pre.models.dir, modelsLayout: 'stability' });
  h.setSettings({ imported: { dataDir, outputs: pre.outputs, at: new Date().toISOString() } });
  return { adopted, skipped, modelsRoot: pre.models?.dir || null, modelFiles: pre.models?.files || 0, outputs: pre.outputs };
}
