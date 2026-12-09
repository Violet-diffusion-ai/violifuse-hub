// Comfy Desktop's own installs, read from its files so an adopted one behaves here as it does there: same Python, same launch arguments,
// same model paths, input and output folders, same port. Its files are only read, with one exception: launch options can be sent back to it
// (installations.json), never while it is open, after a one-time backup. ComfyUI versions inside an install stay Comfy Desktop's
// job (it keeps snapshots); the Comfy Desktop program itself can be installed and updated from here, through the Windows Package Manager.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { execRun } from '../shared/deps.mjs';

const WIN = process.platform === 'win32';
const dataDir = () => process.env.VIOLIFUSE_COMFY_DESKTOP || path.join(process.env.APPDATA || '', 'Comfy Desktop');
const read = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(dataDir(), f), 'utf8')); } catch { return d; } };
const same = (a, b) => path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();

export const installs = () => { const l = read('installations.json', []); return Array.isArray(l) ? l.filter((i) => i?.installPath) : []; };
/** The Desktop install this app folder belongs to, or null. */
export const match = (dir) => installs().find((i) => same(path.join(i.installPath, 'ComfyUI'), dir) || same(i.installPath, dir)) || null;

/** 'a --b "c d"' -> ['a', '--b', 'c d'] */
export const splitArgs = (text) => [...String(text || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);

/** Desktop's launch options for this install without the port. */
export const flags = (rec) => { const a = splitArgs(rec.launchArgs); const at = a.indexOf('--port'); if (at >= 0) a.splice(at, 2); return a; };

/** What Desktop starts this install with: its arguments without the port, and the port. */
export function launch(rec, { flags = true } = {}) {
  const all = splitArgs(rec.launchArgs); let port = 8188;
  const at = all.indexOf('--port');
  if (at >= 0) { port = Number(all[at + 1]) || port; all.splice(at, 2); }
  const args = flags ? all : [];
  const s = read('settings.json', {});
  const yaml = path.join(dataDir(), 'instance-model-paths', `${rec.id}.yaml`);
  if (fs.existsSync(yaml)) args.push('--extra-model-paths-config', yaml);
  if (s.inputDir && !args.includes('--input-directory')) args.push('--input-directory', s.inputDir);
  if (s.outputDir && !args.includes('--output-directory')) args.push('--output-directory', s.outputDir);
  return { args, port };
}

const owners = new Map();   // pid -> command line (asking Windows takes half a second)
/** Is the process with this pid running out of that install? */
export function owns(rec, pid) {
  if (!pid) return false;
  if (!owners.has(pid)) {
    const r = WIN ? spawnSync('powershell', ['-NoProfile', '-Command', `(Get-CimInstance Win32_Process -Filter "ProcessId=${Number(pid)}").CommandLine`], { encoding: 'utf8', windowsHide: true, timeout: 15000 })
      : spawnSync('ps', ['-o', 'command=', '-p', String(Number(pid))], { encoding: 'utf8' });
    owners.set(pid, (r.stdout || '').toLowerCase());
    if (owners.size > 50) owners.delete(owners.keys().next().value);
  }
  return owners.get(pid).includes(path.resolve(rec.installPath).toLowerCase() + path.sep);
}
export const forgetOwner = (pid) => owners.delete(pid);

/** Is the Comfy Desktop program open? (It keeps its install list in memory and writes it back, so a file edited under it is lost.) */
export function appOpen() {
  const f = exe();
  if (!f || !WIN) return false;
  const r = spawnSync('tasklist', ['/FI', `IMAGENAME eq ${path.basename(f)}`, '/NH'], { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  return (r.stdout || '').toLowerCase().includes(path.basename(f).toLowerCase());
}
const quote = (t) => (/\s/.test(t) ? `"${t}"` : t);
/** Send launch options to Desktop's own list. Keeps its port, keeps a one-time backup, refuses while it is open. */
export function writeFlags(rec, list, { open = appOpen } = {}) {
  if (open()) throw new Error('Comfy Desktop is open: close it, then send the options');
  const file = path.join(dataDir(), 'installations.json');
  const all = JSON.parse(fs.readFileSync(file, 'utf8'));
  const mine = all.find((i) => i.id === rec.id);
  if (!mine) throw new Error('Comfy Desktop no longer lists this install');
  const old = splitArgs(mine.launchArgs); const at = old.indexOf('--port');
  const port = at >= 0 ? old[at + 1] : null;
  mine.launchArgs = [...list.filter((t) => t !== '--port'), ...(port ? ['--port', port] : [])].map(quote).join(' ');
  const backup = `${file}.violifuse-backup`;
  if (!fs.existsSync(backup)) fs.copyFileSync(file, backup);
  fs.writeFileSync(`${file}.tmp`, JSON.stringify(all, null, 2));
  fs.renameSync(`${file}.tmp`, file);
  return mine.launchArgs;
}

/** The Comfy Desktop program itself, or null. */
export function exe() {
  const f = process.env.VIOLIFUSE_COMFY_DESKTOP_EXE || path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Comfy Desktop', 'Comfy Desktop.exe');
  return fs.existsSync(f) ? f : null;
}

// ---------- the Comfy Desktop program: version, newer version, install, update ----------
export const APP_ID = 'Comfy.ComfyUI-Desktop';
const parts = (v) => String(v || '').split('.').map((n) => parseInt(n, 10) || 0);
/** Is version a newer than b? */
export function newer(a, b) {
  if (!a || !b) return false;
  const x = parts(a), y = parts(b);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
  return false;
}
async function version(file, run) {
  const r = await run('powershell', ['-NoProfile', '-Command', `(Get-Item -LiteralPath '${file.replace(/'/g, "''")}').VersionInfo.ProductVersion`]);
  return /\d+\.\d+\.\d+/.exec(r.code === 0 ? r.out : '')?.[0] || null;
}
const isRunning = async (file, run) => (await run('tasklist', ['/FI', `IMAGENAME eq ${path.basename(file)}`, '/NH'])).out.toLowerCase().includes(path.basename(file).toLowerCase());
/** The newest release, from the same feed the program updates itself from; null when it cannot be read. */
async function latest(file, fetcher) {
  try {
    const url = /^url:\s*(https:\/\/\S+)/m.exec(fs.readFileSync(path.join(path.dirname(file), 'resources', 'app-update.yml'), 'utf8'))?.[1];
    if (!url) return null;
    const res = await fetcher(`${url.replace(/\/$/, '')}/latest.yml`, { signal: AbortSignal.timeout(15000) });
    return res.ok ? /^version:\s*['"]?([\d.]+)/m.exec(await res.text())?.[1] || null : null;
  } catch { return null; }
}
/** { supported, installed, version, latest, updateAvailable, downloaded, running } */
export async function appState({ run = execRun, fetcher = fetch, platform = process.platform } = {}) {
  const f = exe();
  if (platform !== 'win32') return { supported: false, installed: !!f };
  if (!f) return { supported: true, installed: false };
  const [v, running, newest] = await Promise.all([version(f, run), isRunning(f, run), latest(f, fetcher)]);
  const pending = read('settings.json', {}).pendingDownloadedUpdateVersion || null;
  return { supported: true, installed: true, version: v, latest: newest, updateAvailable: newer(newest, v), downloaded: newer(pending, v) ? pending : null, running };
}
/** Install or update Comfy Desktop with winget. The person has said yes in the window. Never while it is open: the installer would close it. */
export async function manageApp(action, { run = execRun, platform = process.platform } = {}) {
  if (platform !== 'win32') throw new Error('Comfy Desktop can only be installed from here on Windows');
  if (action !== 'install' && action !== 'update') throw new Error('unknown action');
  const f = exe();
  if (action === 'install' && f) throw new Error('Comfy Desktop is already installed');
  if (action === 'update' && !f) throw new Error('Comfy Desktop is not installed');
  if (f && await isRunning(f, run)) throw new Error('close Comfy Desktop first, then update it');
  const before = f ? await version(f, run) : null;
  const r = await run('winget', [action === 'update' ? 'upgrade' : 'install', '-e', '--id', APP_ID, '--source', 'winget', '--silent', '--accept-package-agreements', '--accept-source-agreements'], { timeout: 20 * 60 * 1000 });
  const now = exe() ? await version(exe(), run) : null;
  if (r.code !== 0 || !now || (action === 'update' && !newer(now, before))) {
    throw new Error(r.out.split(/\r?\n/).map((l) => l.trim()).filter((l) => /[a-z]{3}/i.test(l)).pop() || 'Windows Package Manager did not install it');
  }
  return { version: now };
}
