// Shared models, LoRAs and pictures, done with folder links.
//
// An app can share the Hub's model folder two ways. "Settings" (the default) hands the app the shared paths when it starts and touches
// nothing in its folder. "Links" makes the app's own model folders point at the shared ones, for apps that have no setting for it or that
// should simply see the files where they expect them. Links are Windows directory junctions (no administrator needed) or symlinks
// elsewhere; a single file is never linked, so a LoRA is shared by sharing its folder.
//
// Nothing is deleted. A folder that is replaced by a link is renamed to `<name>.violifuse-original` and put back by Undo. A folder that
// holds real files is left alone until the user chooses to bring those files over, and that only works on the same drive, where a move
// is instant and cannot be half done.
import fs from 'node:fs';
import path from 'node:path';
import { FOLDER_MAP } from '../shared/detect-stability-matrix.mjs';

const ASIDE = '.violifuse-original';
const PLACEHOLDER = [/^put_.+_here$/i, /^put .+ here\.txt$/i, /^\.gitkeep$/i, /^\.gitignore$/i];
const isPlaceholder = (n) => PLACEHOLDER.some((re) => re.test(n));
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const same = (a, b) => { try { return fs.realpathSync(a).toLowerCase() === fs.realpathSync(b).toLowerCase(); } catch { return false; } };
const drive = (p) => path.parse(path.resolve(p)).root.toLowerCase();
const linkType = process.platform === 'win32' ? 'junction' : 'dir';

/** The shared folder for a model type: the first of that type's folders (in the library's layout) that exists. null when none. */
export function sharedFolder(modelsRoot, layout, key) {
  const names = (FOLDER_MAP[layout] || FOLDER_MAP.stability)[key] || [];
  return names.map((n) => path.join(modelsRoot, ...n.split('/'))).find(isDir) || null;
}

/** What each link would be, or is. Reads only. state: linked | ready | has-files | no-shared-folder | wrong-link */
export function linkStatus(inst, recipe, settings) {
  const links = recipe.models?.links || {};
  return Object.entries(links).map(([key, rel]) => {
    const app = path.join(inst.dir, ...rel.split('/'));
    const target = sharedFolder(settings.modelsRoot, settings.modelsLayout, key);
    const row = { key, app, target, state: 'ready', files: 0 };
    if (!target) return { ...row, state: 'no-shared-folder' };
    const st = lstat(app);
    if (st?.isSymbolicLink()) return { ...row, state: same(app, target) ? 'linked' : 'wrong-link' };
    if (st?.isDirectory()) {
      row.files = fs.readdirSync(app).filter((n) => !isPlaceholder(n)).length;
      if (row.files) row.state = 'has-files';
    }
    return row;
  });
}

/** Make the app's model folders point at the shared ones. Returns the status rows after, with what was done in `did`. */
export function applyLinks(inst, recipe, settings, say = () => {}) {
  const out = [];
  for (const row of linkStatus(inst, recipe, settings)) {
    if (row.state !== 'ready') { if (row.state !== 'linked') say(`models: ${row.key}: ${row.state}${row.state === 'has-files' ? ` (${row.files} items; bring them over to share them)` : ''}`); out.push({ ...row, did: 'nothing' }); continue; }
    if (lstat(row.app)?.isDirectory()) {
      if (lstat(row.app + ASIDE)) { say(`models: ${row.key}: ${row.app + ASIDE} already exists, left alone`); out.push({ ...row, state: 'wrong-link', did: 'nothing' }); continue; }
      fs.renameSync(row.app, row.app + ASIDE);
    } else fs.mkdirSync(path.dirname(row.app), { recursive: true });
    fs.symlinkSync(row.target, row.app, linkType);
    say(`models: ${row.key}: ${row.app} now points at ${row.target}`);
    out.push({ ...row, state: 'linked', did: 'linked' });
  }
  return out;
}

/** Take the links away and put each original folder back. Only links this module made (a link, or a link with an original beside it). */
export function removeLinks(inst, recipe, say = () => {}) {
  const done = [];
  for (const [key, rel] of Object.entries(recipe.models?.links || {})) {
    const app = path.join(inst.dir, ...rel.split('/'));
    if (!lstat(app)?.isSymbolicLink()) continue;
    fs.rmdirSync(app);                                  // removes the link, never what it points at
    if (lstat(app + ASIDE)) fs.renameSync(app + ASIDE, app);
    say(`models: ${key}: link removed`); done.push(key);
  }
  return done;
}

/** Move whatever is inside `from` into `to` (same drive only), never overwriting; leaves placeholders. Returns the names moved. */
export function moveContents(from, to) {
  if (drive(from) !== drive(to)) throw new Error(`${from} and ${to} are on different drives, so the files cannot be moved safely. Use "Settings" sharing for this app.`);
  fs.mkdirSync(to, { recursive: true });
  const moved = [];
  for (const name of fs.readdirSync(from)) {
    if (isPlaceholder(name)) continue;
    let dest = path.join(to, name);
    const ext = path.extname(name); const stem = name.slice(0, name.length - ext.length);
    for (let n = 2; lstat(dest); n++) dest = path.join(to, `${stem} (${n})${ext}`);
    fs.renameSync(path.join(from, name), dest); moved.push(name);
  }
  return moved;
}

/** Bring the real files of every `has-files` model folder into the shared folder, then link. */
export function bringModelsOver(inst, recipe, settings, say = () => {}) {
  let moved = 0;
  for (const row of linkStatus(inst, recipe, settings)) {
    if (row.state !== 'has-files') continue;
    const n = moveContents(row.app, row.target).length; moved += n;
    say(`models: ${row.key}: moved ${n} item(s) into ${row.target}`);
  }
  return { moved, rows: applyLinks(inst, recipe, settings, say) };
}

// ---------- pictures ----------
export const IMAGE = /\.(png|jpe?g|webp|gif|bmp)$/i;

/** Where this app's pictures go right now. */
export function pictureDir(inst, recipe, settings) {
  const o = recipe.outputs || {};
  if (o.mode === 'none' || !o.mode) return { dir: null, shared: false };
  const target = path.join(settings.outputsRoot, inst.id);
  if (inst.shared?.outputs) return { dir: target, shared: true };
  return { dir: path.join(inst.dir, o.mode === 'junction' ? o.folder : 'output'), shared: false };
}

/** Image files under `dir`, newest first, bounded (depth and count) so a huge folder cannot hang the window. */
export function scanPictures(dir, { limit = 60, maxEntries = 30000, source = '' } = {}) {
  const found = []; let seen = 0; let total = 0;
  const walk = (d, depth) => {
    let ents; try { ents = fs.readdirSync(d, { withFileTypes: true }); } catch { return; }
    for (const e of ents) {
      if (++seen > maxEntries) return;
      const p = path.join(d, e.name);
      if (e.isDirectory()) { if (depth < 4 && !/^(temp|\.thumbnails?)$/i.test(e.name)) walk(p, depth + 1); continue; }
      if (!IMAGE.test(e.name)) continue;
      total++;
      try { const st = fs.statSync(p); found.push({ path: p, name: e.name, mtime: st.mtimeMs, size: st.size, source }); } catch { /* vanished */ }
    }
  };
  walk(dir, 0);
  found.sort((a, b) => b.mtime - a.mtime);
  return { total, truncated: seen > maxEntries, newest: found.slice(0, limit) };
}

/**
 * Every place pictures are, de-duplicated by real path: the shared folder's per-app subfolders, each app's own folder, and any Stability
 * Matrix picture folders that were imported. A link shows once, under the shared name.
 */
export function pictureSources({ instances, recipes, settings }) {
  const out = []; const seen = new Set();
  const add = (label, dir, extra = {}) => {
    if (!dir || !isDir(dir)) return;
    let key; try { key = fs.realpathSync(dir).toLowerCase(); } catch { return; }
    if (seen.has(key)) return;
    const s = scanPictures(dir, { limit: 0 });
    if (extra.skipEmpty && !s.total) return;
    seen.add(key);
    out.push({ label, dir, count: s.total, truncated: s.truncated, ...extra });
  };
  for (const inst of instances) {
    const r = recipes[inst.recipe]; if (!r) continue;
    const p = pictureDir(inst, r, settings); const junction = r.outputs?.mode === 'junction';
    add(inst.name, p.dir, { id: inst.id, shared: p.shared, sharing: !!inst.shared?.outputs, canBring: junction && !p.shared });
    // The app's own folder as well, so pictures it made before sharing stay visible (and can be brought over) until they are moved.
    if (r.outputs?.mode && r.outputs.mode !== 'none') add(`${inst.name} (own folder)`, path.join(inst.dir, junction ? r.outputs.folder : 'output'), { id: inst.id, shared: false, sharing: !!inst.shared?.outputs, canBring: junction, skipEmpty: true });
  }
  if (isDir(settings.outputsRoot)) for (const n of fs.readdirSync(settings.outputsRoot)) add(`${n} (shared folder)`, path.join(settings.outputsRoot, n), { shared: true });
  for (const o of settings.imported?.outputs || []) add(o.label, o.dir, { imported: true });
  return out;
}

/** Newest pictures across some folders. */
export function recentPictures(dirs, limit = 48) {
  const all = [];
  for (const { dir, label } of dirs) all.push(...scanPictures(dir, { limit, source: label }).newest);
  return all.sort((a, b) => b.mtime - a.mtime).slice(0, limit);
}
