// What the Violet apps need on a computer, found and installed: Python 3.10 or newer (and its aiohttp package), Git, and uv.
// Nothing is installed without the person saying yes: the app shows the list, then calls installDep() for each one they accept.
// Windows uses winget (the Windows Package Manager that ships with Windows 10 and 11), macOS uses Homebrew. On Linux the package
// manager needs administrator rights, so the exact command is returned for the person to run instead.
//
//   const missing = (await checkDeps(['python', 'aiohttp', 'git'])).filter((d) => !d.ok);
//   for (const d of missing) await installDep(d.id, { onLine: console.log });
import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

export const DEPS = {
  python: { label: 'Python 3.10 or newer', winget: 'Python.Python.3.12', brew: 'python@3.12', apt: 'python3 python3-pip python3-venv' },
  aiohttp: { label: 'the aiohttp Python package', pip: 'aiohttp' },
  git: { label: 'Git', winget: 'Git.Git', brew: 'git', apt: 'git' },
  uv: { label: 'uv (installs Python for each app)', winget: 'astral-sh.uv', brew: 'uv', pip: 'uv' },
  node: { label: 'Node.js and npm (apps with a web interface)', winget: 'OpenJS.NodeJS.LTS', brew: 'node', apt: 'nodejs npm' },
};

/** Run a program with fixed arguments (never a shell string). Resolves { code, out } and never throws. */
export function execRun(cmd, args = [], { timeout = 20000 } = {}) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, windowsHide: true, maxBuffer: 8 << 20 }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : 1) : 0, out: `${stdout || ''}${stderr || ''}`.trim() });
    });
  });
}

const parse = (s) => { const m = /(\d+)\.(\d+)(?:\.(\d+))?/.exec(s || ''); return m ? [+m[1], +m[2], +(m[3] || 0)] : null; };
const atLeast = (v, min) => !!v && (v[0] > min[0] || (v[0] === min[0] && v[1] >= min[1]));

function pythonCandidates(platform, env) {
  const out = platform === 'win32' ? [['py', ['-3']], ['python', []], ['python3', []]] : [['python3', []], ['python', []]];
  if (platform === 'win32') {
    const roots = [env.LOCALAPPDATA && path.join(env.LOCALAPPDATA, 'Programs', 'Python'), env.ProgramFiles && path.join(env.ProgramFiles, 'Python')].filter(Boolean);
    for (const r of roots) {
      try { for (const d of fs.readdirSync(r).sort().reverse()) if (/^Python3\d+$/i.test(d)) out.push([path.join(r, d, 'python.exe'), []]); } catch { /* none there */ }
    }
  }
  return out;
}

/** The first Python of 3.10 or newer: { cmd, args, version } or null. Also finds one a moment ago installed, before PATH has it. */
export async function findPython({ run = execRun, platform = process.platform, env = process.env } = {}) {
  for (const [cmd, pre] of pythonCandidates(platform, env)) {
    const r = await run(cmd, [...pre, '--version']);
    const v = r.code === 0 ? parse(r.out) : null;
    if (atLeast(v, [3, 10])) return { cmd, args: pre, version: v.join('.') };
  }
  return null;
}

/** Each need as { id, label, ok, version?, detail }. Needs: 'python', 'aiohttp', 'git', 'uv'. */
export async function checkDeps(need = ['python', 'aiohttp', 'git'], { run = execRun, platform = process.platform, env = process.env } = {}) {
  const out = [];
  let py;
  const getPy = async () => (py === undefined ? (py = await findPython({ run, platform, env })) : py);
  for (const id of need) {
    const d = DEPS[id];
    if (!d) continue;
    if (id === 'python') { const p = await getPy(); out.push({ id, label: d.label, ok: !!p, version: p && p.version, detail: p ? `Found ${p.version}` : 'Not found' }); }
    else if (id === 'aiohttp') {
      const p = await getPy();
      const ok = !!p && (await run(p.cmd, [...p.args, '-c', 'import aiohttp'])).code === 0;
      out.push({ id, label: d.label, ok, detail: ok ? 'Installed' : p ? 'Not installed' : 'Needs Python first' });
    } else {
      const r = await run(id, ['--version']);
      const v = r.code === 0 ? parse(r.out) : null;
      out.push({ id, label: d.label, ok: !!v, version: v && v.join('.'), detail: v ? `Found ${v.join('.')}` : 'Not found' });
    }
  }
  return out;
}

/** How a dependency gets installed on this system. kind is winget, brew, pip, or manual (the command text is for the person to run). */
export function installPlan(id, platform = process.platform) {
  const d = DEPS[id];
  if (!d) return null;
  if (id === 'aiohttp') return { kind: 'pip', args: ['-m', 'pip', 'install', '--user', 'aiohttp'] };
  if (platform === 'win32' && d.winget) return { kind: 'winget', cmd: 'winget', args: ['install', '-e', '--id', d.winget, '--silent', '--accept-package-agreements', '--accept-source-agreements'] };
  if (platform === 'darwin' && d.brew) return { kind: 'brew', cmd: 'brew', args: ['install', d.brew] };
  if (d.apt) return { kind: 'manual', manual: `sudo apt install ${d.apt}` };
  if (d.pip) return { kind: 'pip', args: ['-m', 'pip', 'install', '--user', d.pip] };
  return { kind: 'manual', manual: `Install ${d.label} from its website.` };
}

/**
 * Install one dependency. Resolves { ok, kind, manual?, message }. Windows may show its own approval window for the package.
 * Git and Python need a new look at the folders they install into, so call checkDeps again afterwards.
 */
export async function installDep(id, { run = execRun, platform = process.platform, env = process.env, onLine = () => {} } = {}) {
  const plan = installPlan(id, platform);
  if (!plan) return { ok: false, kind: 'none', message: 'Unknown dependency' };
  if (plan.kind === 'manual') return { ok: false, kind: 'manual', manual: plan.manual, message: `Run this in a terminal: ${plan.manual}` };
  let cmd = plan.cmd, args = plan.args;
  if (plan.kind === 'pip') {
    const p = await findPython({ run, platform, env });
    if (!p) return { ok: false, kind: 'pip', message: 'Install Python first.' };
    cmd = p.cmd; args = [...p.args, ...plan.args];
  } else if ((await run(cmd, ['--version'])).code !== 0) {
    return { ok: false, kind: plan.kind, message: platform === 'win32' ? 'The Windows Package Manager (winget) was not found. Install "App Installer" from the Microsoft Store, or install it by hand.' : 'Homebrew was not found. Install it from brew.sh, then try again.' };
  }
  onLine(`${cmd} ${args.join(' ')}`);
  const r = await run(cmd, args, { timeout: 15 * 60 * 1000 });
  for (const line of r.out.split(/\r?\n/).filter(Boolean).slice(-12)) onLine(line);
  // winget exits 0x8A15002B (no newer version) when the package is already there: that is fine
  const fine = r.code === 0 || (plan.kind === 'winget' && /already installed|no available upgrade|no newer/i.test(r.out));
  return { ok: fine, kind: plan.kind, message: fine ? 'Installed' : `The install did not finish (code ${r.code}). ${r.out.split(/\r?\n/).filter(Boolean).slice(-1)[0] || ''}`.trim() };
}
