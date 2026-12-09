// Find Stability Matrix libraries ("Data" folders) on this computer. Pure: reads the filesystem through an injected `fs` and
// `env`, spawns nothing, touches the network never, writes nothing. The spec is docs/STABILITY-MATRIX-DETECTION.md.
//
// A folder is a library when it has at least two of: Packages, Models, Assets, PortableGit, settings.json. Those names are what a real
// install left in its logs on this PC (Assets, PortableGit, Packages/<name>/venv) and what another install's model folder looks like
// (Models). A library found through a parent folder is normalised to its `Data` child when that child qualifies.
import nodeFs from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

// The folder-name table comes from the VioletComfy OS pack's library.py, through tools/check-folder-map.py.
export const FOLDER_MAP = JSON.parse(nodeFs.readFileSync(fileURLToPath(new URL('./model-folder-map.json', import.meta.url)), 'utf8'));

const MARKERS = ['Packages', 'Models', 'Assets', 'PortableGit', 'settings.json'];

const lc = (s) => s.toLowerCase();
function child(fs, dir, name) {
  // Windows is case-insensitive, other systems are not; look the name up so `models` and `Models` both work.
  try { const hit = fs.readdirSync(dir).find((n) => lc(n) === lc(name)); return hit ? join(dir, hit) : null; } catch { return null; }
}
const isDir = (fs, p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };

/** Is `dir` itself a library? Returns the markers it has, or null. */
export function libraryMarkers(dir, fs = nodeFs) {
  if (!isDir(fs, dir)) return null;
  const have = MARKERS.filter((m) => child(fs, dir, m));
  return have.length >= 2 ? have : null;
}

/** `root` may be the library or its parent (portable installs keep it in `<exe folder>/Data`). */
function resolveLibrary(root, fs) {
  if (libraryMarkers(root, fs)) return root;
  const data = child(fs, root, 'Data');
  return data && libraryMarkers(data, fs) ? data : null;
}

/**
 * Candidate roots, best first. `extraRoots` are folders the caller already knows (a path the user typed, the folder of a
 * running StabilityMatrix.exe, an uninstall-registry InstallLocation); they go first because they are the most specific.
 */
export function candidateRoots(env, fs = nodeFs) {
  const out = [...(env.extraRoots || [])];
  for (const cfg of [join(env.appData || '', 'StabilityMatrix', 'library.json'), join(env.home || '', '.config', 'StabilityMatrix', 'library.json')]) {
    // Written by non-portable installs. The key name is not yet verified on a real install; see the spec.
    try { const j = JSON.parse(fs.readFileSync(cfg, 'utf8')); if (j.LibraryPath) out.push(j.LibraryPath); } catch { /* absent or not JSON */ }
  }
  for (const r of env.driveRoots || []) for (const n of ['StabilityMatrix', 'stabilitymatrix', 'stability']) out.push(join(r, n));
  for (const base of [env.home, env.appData, env.localAppData]) if (base) out.push(join(base, 'StabilityMatrix'));
  return out;
}

/**
 * Map a models folder onto ComfyUI's folder keys: {checkpoints: [dirs that exist], loras: [...], ...}. `layout` is 'stability'
 * (Stability Matrix's `Models`) or 'comfy' (plain ComfyUI folder names). Only folders that exist are returned, nothing is created.
 */
export function mapModels(modelsDir, layout = 'stability', fs = nodeFs) {
  const table = FOLDER_MAP[layout]; const out = {};
  if (!table || !modelsDir) return out;
  for (const [key, names] of Object.entries(table)) {
    const hits = [];
    for (const name of names) {
      let dir = modelsDir;
      for (const seg of name.split('/')) { dir = dir && child(fs, dir, seg); }
      if (dir && isDir(fs, dir)) hits.push(dir);
    }
    if (hits.length) out[key] = hits;
  }
  return out;
}

/** What is inside one library. Folder names are reported as found, never assumed. */
export function describeLibrary(dataDir, fs = nodeFs) {
  const models = child(fs, dataDir, 'Models');
  const packagesDir = child(fs, dataDir, 'Packages');
  const packages = [];
  if (packagesDir) {
    for (const name of fs.readdirSync(packagesDir)) {
      const dir = join(packagesDir, name);
      if (!isDir(fs, dir)) continue;
      const comfy = (d) => !!child(fs, d, 'main.py') && !!child(fs, d, 'comfy') && !!child(fs, d, 'custom_nodes');
      packages.push({ name, dir, hasVenv: !!child(fs, dir, 'venv'), comfyui: comfy(dir) });
    }
  }
  return {
    dataDir,
    markers: libraryMarkers(dataDir, fs),
    models: models ? { dir: models, folders: fs.readdirSync(models).filter((n) => isDir(fs, join(models, n))), comfyFolders: mapModels(models, 'stability', fs) } : null,
    packages,
    portableGit: child(fs, dataDir, 'PortableGit'),
    assets: child(fs, dataDir, 'Assets'),
  };
}

/** Every distinct library found. Never searches a whole disk: only the candidate roots above. */
export function detectStabilityMatrix(env, fs = nodeFs) {
  const seen = new Set(); const libs = [];
  for (const root of candidateRoots(env, fs)) {
    const dir = resolveLibrary(resolve(root), fs);
    if (!dir) continue;
    const key = lc(resolve(dir));
    if (seen.has(key)) continue;
    seen.add(key); libs.push(describeLibrary(dir, fs));
  }
  return libs;
}

export function currentEnv(extraRoots = []) {
  const driveRoots = process.platform === 'win32'
    ? 'CDEFGHIJKLMNOPQRSTUVWXYZ'.split('').map((d) => `${d}:\\`).filter((r) => { try { return nodeFs.existsSync(r); } catch { return false; } })
    : ['/'];
  // STABILITY_MATRIX_HOME is the variable the Violet pack's own detection already honours; it is the most specific hint there is.
  const fromEnv = process.env.STABILITY_MATRIX_HOME ? [process.env.STABILITY_MATRIX_HOME] : [];
  return { home: process.env.USERPROFILE || process.env.HOME || '', appData: process.env.APPDATA || '', localAppData: process.env.LOCALAPPDATA || '', driveRoots, extraRoots: [...extraRoots, ...fromEnv] };
}
