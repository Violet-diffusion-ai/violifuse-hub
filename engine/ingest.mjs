// A model file has just been downloaded (by the Hub's own browser, or by Chrome or Firefox through the extension).
// Decide which model folder it belongs in and move it there. One path for both sources.
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { folderForCivitaiType, folderFromWords, hasModelExt, safeFolder, INCOMING } from '../shared/model-kind.mjs';

// Only these sites are trusted to describe a file. A request naming any other site is refused, so a page on the web cannot
// make the Hub file things on its behalf.
export const SITES = [/(^|\.)civitai\.(com|red|blue)$/i, /(^|\.)huggingface\.co$/i, /(^|\.)hf\.co$/i, /(^|\.)tensor\.art$/i];
export const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
export const trustedSite = (u) => SITES.some((re) => re.test(hostOf(u)));

/** Name a file can safely have inside a model folder: no folders, no reserved characters. */
export function cleanName(name) {
  const base = path.basename(String(name || 'model').replace(/\\/g, '/')).replace(/[<>:"|?*\u0000-\u001f]/g, '_').replace(/^\.+/, '').trim();
  return base || 'model';
}

/**
 * Work out the folder. `info` = { url, finalUrl, referrer, filename }. `fetchJson` is injected so tests need no network.
 * CivitAI file addresses carry a version number; its public page data says what kind of model that is.
 */
export async function classify(info, { fetchJson = defaultFetchJson } = {}) {
  const urls = [info.url, info.finalUrl, info.referrer].filter(Boolean);
  for (const u of urls) {
    const m = /\/api\/download\/models\/(\d+)/.exec(u);
    if (m && trustedSite(u)) {
      try {
        const v = await fetchJson(`https://${hostOf(u)}/api/v1/model-versions/${m[1]}`);
        const folder = folderForCivitaiType(v?.model?.type);
        if (folder) return { folder, label: `CivitAI ${v.model.type}: ${v.model.name || m[1]}`, how: 'civitai' };
      } catch { /* offline or blocked: fall through to the words */ }
    }
  }
  const hf = urls.find((u) => /(^|\.)(huggingface|hf)\.co$/i.test(hostOf(u)));
  const words = folderFromWords([hf ? decodeURIComponent(new URL(hf).pathname) : '', info.filename].join(' '));
  if (words) return { folder: words, label: `matched by name: ${words}`, how: 'name' };
  return { folder: INCOMING, label: 'not sure which folder', how: 'unknown' };
}

async function defaultFetchJson(url) {
  const r = await fetch(url, { signal: AbortSignal.timeout(6000), headers: { accept: 'application/json' } });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

/** Move `src` into `<modelsRoot>/<folder>` without overwriting anything. Returns the new path. */
export function place(src, modelsRoot, folder, filename) {
  const dir = path.join(modelsRoot, ...safeFolder(folder).split('/'));
  fs.mkdirSync(dir, { recursive: true });
  const ext = path.extname(cleanName(filename));
  const stem = cleanName(filename).slice(0, cleanName(filename).length - ext.length);
  let dest = path.join(dir, stem + ext);
  for (let n = 2; fs.existsSync(dest); n++) dest = path.join(dir, `${stem} (${n})${ext}`);
  try { fs.renameSync(src, dest); } catch (e) {
    if (e.code !== 'EXDEV') throw e;                    // another drive: copy, then remove the original only after the copy worked
    fs.copyFileSync(src, dest); fs.unlinkSync(src);
  }
  return dest;
}

/** Folders a browser may hand the Hub a finished file from. Anything else is refused. */
export function downloadsDirs(env = process.env) {
  const home = env.USERPROFILE || env.HOME || os.homedir();
  const out = [path.join(home, 'Downloads')];
  if (env.OneDrive) out.push(path.join(env.OneDrive, 'Downloads'));
  if (env.VIOLIFUSE_WATCH) out.push(...env.VIOLIFUSE_WATCH.split(path.delimiter).filter(Boolean));
  return out;
}
export function insideAny(file, dirs) {
  let real; try { real = fs.realpathSync(file); } catch { return false; }
  return dirs.some((d) => { try { const r = fs.realpathSync(d); const rel = path.relative(r, real); return rel && !rel.startsWith('..') && !path.isAbsolute(rel); } catch { return false; } });
}

/**
 * The whole step. Throws with a plain sentence when the file is not something to file.
 * `info.src` is the finished file; `dirs` limits where a source may come from (the browser extension path).
 */
export async function accept(info, { modelsRoot, dirs, fetchJson } = {}) {
  if (!info?.src || !fs.statSync(info.src, { throwIfNoEntry: false })?.isFile()) throw new Error('the downloaded file is not there');
  if (dirs && !insideAny(info.src, dirs)) throw new Error('that file is outside the Downloads folder, so the Hub will not touch it');
  const filename = cleanName(info.filename || path.basename(info.src));
  if (!hasModelExt(filename)) throw new Error(`${filename} is not a model file (.safetensors, .ckpt, .pt, .pth, .bin, .gguf)`);
  if (![info.url, info.finalUrl, info.referrer].some((u) => u && trustedSite(u))) throw new Error('that download did not come from CivitAI, Hugging Face or Tensor.art');
  const c = await classify({ ...info, filename }, { fetchJson });
  const dest = place(info.src, modelsRoot, c.folder, filename);
  return { name: path.basename(dest), folder: c.folder, dest, label: c.label, how: c.how, size: fs.statSync(dest).size, at: new Date().toISOString() };
}
