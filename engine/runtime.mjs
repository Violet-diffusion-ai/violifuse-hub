// Where the tools an app runs on come from, and the sealed environment each app runs in.
//
// Two sources, chosen once for the Hub (Settings) and overridable per app:
//   'violifuse'  the Hub's own: Pythons fetched by uv into <runtimes>/python, one package cache at <runtimes>/uv-cache shared by every app
//                (hard-linked, so ten apps on the same PyTorch keep one copy on disk), and a private .NET SDK for SwarmUI. Nothing on PATH.
//   'system'     what is already on this computer: Python from PATH or the py launcher, uv's own default cache, a system-wide dotnet.
// Either way every app keeps its own packages inside its own folder (<app>/.venv): nothing an app installs can reach another app or Windows.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { spawnSync } from 'node:child_process';

const WIN = process.platform === 'win32';
export const SOURCES = ['violifuse', 'system'];

export function paths(root) {
  return { root, python: path.join(root, 'python'), uvCache: path.join(root, 'uv-cache'), dotnet: path.join(root, 'dotnet'), hf: path.join(root, 'huggingface') };
}

/** Variables for uv itself (installing, building environments). */
export function uvEnv(source, root) {
  if (source === 'system') return { UV_PYTHON_PREFERENCE: 'only-system' };
  const p = paths(root);
  return { UV_PYTHON_PREFERENCE: 'only-managed', UV_PYTHON_INSTALL_DIR: p.python, UV_CACHE_DIR: p.uvCache, UV_LINK_MODE: 'hardlink' };
}

// Inherited variables that would let an app reach outside its own environment: another Python's packages, a conda or venv that is active
// in the shell the Hub was started from, a user-wide site-packages, or pip settings that point somewhere else.
const LEAKS = [/^PYTHON(PATH|HOME|STARTUP|USERBASE)$/i, /^CONDA_/i, /^VIRTUAL_ENV/i, /^PIP_/i, /^UV_/i, /^_OLD_VIRTUAL_/i];

/** The environment an app process starts with. Order: clean inherited env, sandbox, shared HF cache, Hub-wide variables, the app's own variables. */
export function appEnv({ base = process.env, venv, source = 'violifuse', root, extraPath = [], hfHome, globalEnv = {}, ownEnv = {} } = {}) {
  const env = {};
  for (const [k, v] of Object.entries(base)) if (!LEAKS.some((re) => re.test(k))) env[k] = v;
  const pathKey = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
  const bin = venv ? [path.join(venv, WIN ? 'Scripts' : 'bin')] : [];
  env[pathKey] = [...bin, ...extraPath, env[pathKey] || ''].filter(Boolean).join(path.delimiter);
  if (venv) env.VIRTUAL_ENV = venv;
  Object.assign(env, uvEnv(source, root), { PYTHONNOUSERSITE: '1', PYTHONUNBUFFERED: '1', PYTHONIOENCODING: 'utf-8', DOTNET_CLI_TELEMETRY_OPTOUT: '1' });
  if (hfHome) env.HF_HOME = hfHome;
  for (const [k, v] of [...Object.entries(globalEnv || {}), ...Object.entries(ownEnv || {})]) {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k)) throw new Error(`"${k}" is not a variable name`);
    if (v === null || v === '') delete env[k]; else env[k] = String(v);
  }
  return env;
}

/** "A=1\nB=two" -> { A: '1', B: 'two' }; blank lines and # comments are skipped. */
export function parseEnv(text) {
  const out = {};
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim(); if (!line || line.startsWith('#')) continue;
    const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (!m) throw new Error(`"${line}" is not NAME=value`);
    out[m[1]] = m[2];
  }
  return out;
}
export const formatEnv = (o) => Object.entries(o || {}).map(([k, v]) => `${k}=${v}`).join('\n');

// ---------- .NET (SwarmUI) ----------
const dotnetExe = (dir) => path.join(dir, WIN ? 'dotnet.exe' : 'dotnet');
/** The dotnet to use, or null. Violifuse: its private copy. System: whatever answers on PATH. */
export function findDotnet(source, root) {
  if (source === 'system') { const r = spawnSync('dotnet', ['--list-sdks'], { encoding: 'utf8', windowsHide: true }); return r.status === 0 && r.stdout.trim() ? 'dotnet' : null; }
  const exe = dotnetExe(paths(root).dotnet);
  return fs.existsSync(exe) ? exe : null;
}
/**
 * Put a private .NET SDK of `channel` (e.g. "8.0") under <runtimes>/dotnet. Uses Microsoft's own release list and checks the download
 * against the SHA-512 that list gives; nothing is run from the download except dotnet itself afterwards, and nothing goes on PATH.
 */
export async function ensureDotnet(root, channel, { say = () => {}, fetchImpl = fetch } = {}) {
  const dir = paths(root).dotnet;
  if (fs.existsSync(dotnetExe(dir))) return dotnetExe(dir);
  const rid = `${WIN ? 'win' : process.platform === 'darwin' ? 'osx' : 'linux'}-${os.arch() === 'arm64' ? 'arm64' : 'x64'}`;
  const meta = await (await fetchImpl(`https://builds.dotnet.microsoft.com/dotnet/release-metadata/${channel}/releases.json`)).json();
  const sdk = meta.releases?.[0]?.sdk;
  const file = sdk?.files?.find((f) => f.rid === rid && /\.(zip|tar\.gz)$/.test(f.name));
  if (!file) throw new Error(`no .NET ${channel} SDK download for ${rid}`);
  say(`downloading .NET SDK ${sdk.version} (${rid})`);
  const res = await fetchImpl(file.url);
  if (!res.ok) throw new Error(`.NET download failed: HTTP ${res.status}`);
  const buf = Buffer.from(await res.arrayBuffer());
  const got = crypto.createHash('sha512').update(buf).digest('hex');
  if (got.toLowerCase() !== String(file.hash).toLowerCase()) throw new Error('.NET download does not match its published checksum; not installed');
  fs.mkdirSync(dir, { recursive: true });
  const arc = path.join(root, path.basename(new URL(file.url).pathname));
  fs.writeFileSync(arc, buf);
  // Windows' own tar (bsdtar, reads .zip): a GNU tar earlier on PATH (Git for Windows) takes "D:" for a remote host
  const tar = WIN ? path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'tar.exe') : 'tar';
  const x = spawnSync(tar, ['-xf', arc, '-C', dir], { windowsHide: true, encoding: 'utf8' });
  fs.rmSync(arc, { force: true });
  if (x.status !== 0) throw new Error(`could not unpack .NET: ${(x.stderr || '').trim()}`);
  say(`.NET SDK ${sdk.version} is in ${dir}`);
  return dotnetExe(dir);
}

/** Bytes used by each part of the runtimes folder (what the shared cache saves shows in the apps' own folders being small). */
export function sizes(root) {
  const du = (d) => { let n = 0; const walk = (p) => { let ents; try { ents = fs.readdirSync(p, { withFileTypes: true }); } catch { return; } for (const e of ents) { const q = path.join(p, e.name); if (e.isDirectory()) walk(q); else if (e.isFile()) { try { n += fs.statSync(q).size; } catch { /* gone */ } } } }; walk(d); return n; };
  const p = paths(root);
  return { python: du(p.python), uvCache: du(p.uvCache), dotnet: du(p.dotnet) };
}
