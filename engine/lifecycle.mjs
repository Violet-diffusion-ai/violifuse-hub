// Looking after an installed app: version, scan, fix, update, rebuild, copy and back up. Pure of the Hub's own state: every function takes a
// `ctx` = { inst, r (the recipe), say(line), run(cmd, args, opts) -> { code, out } } so tests can use a fake runner and the Hub wires the real one.
//
// What is never done: nothing is deleted outside the app's own folder; a link (folder junction or symlink) is removed as a link and never
// followed; models and pictures that live in shared folders are never copied or deleted; a whole-app delete is refused for an app the
// Hub did not install, and always takes a backup first.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { MODEL_EXT } from '../shared/model-kind.mjs';

const WIN = process.platform === 'win32';
const lstat = (p) => { try { return fs.lstatSync(p); } catch { return null; } };
const exists = (p) => !!lstat(p);
const inside = (child, parent) => { const rel = path.relative(path.resolve(parent), path.resolve(child)); return !!rel && !rel.startsWith('..') && !path.isAbsolute(rel); };
export const pythonIn = (venv) => path.join(venv, ...(WIN ? ['Scripts', 'python.exe'] : ['bin', 'python']));
const VENVS = ['.venv', 'venv'];

/** Run a program with fixed arguments (never a shell string), stream each line to onLine, never throw. Resolves { code, out }. */
export function runCapture(cmd, args = [], { cwd, env, timeout = 20 * 60 * 1000, onLine = () => {} } = {}) {
  return new Promise((resolve) => {
    let out = ''; let buf = ''; let settled = false;
    const done = (code) => { if (settled) return; settled = true; clearTimeout(timer); if (buf.trim()) onLine(buf); resolve({ code, out: out.trim() }); };
    let p;
    try { p = spawn(cmd, args, { cwd, env: { ...process.env, ...env }, windowsHide: true }); } catch (e) { return resolve({ code: 127, out: String(e.message || e) }); }
    const timer = setTimeout(() => { try { p.kill(); } catch { /* gone */ } out += '\n(timed out)'; done(124); }, timeout);
    const feed = (d) => { const s = String(d); out += s; buf += s; const parts = buf.split(/\r?\n|\r/); buf = parts.pop(); for (const l of parts) if (l.trim()) onLine(l); };
    p.stdout.on('data', feed); p.stderr.on('data', feed);
    p.on('error', (e) => { out += String(e.message || e); done(127); });
    p.on('close', (code) => done(code ?? 1));
  });
}

/** Remove a folder without ever following a link: a junction or symlink is unlinked, and what it points at is left alone. */
export function removeTree(p) {
  const st = lstat(p);
  if (!st) return;
  if (st.isSymbolicLink()) { try { fs.rmdirSync(p); } catch { fs.unlinkSync(p); } return; }
  if (st.isDirectory()) { for (const n of fs.readdirSync(p)) removeTree(path.join(p, n)); fs.rmdirSync(p); return; }
  fs.unlinkSync(p);
}

/** The folder the app's code runs in: the clone itself, or a sub-folder of it (Pinokio apps keep theirs in app/). */
export const appDir = (inst, r) => path.join(inst.dir, (r && r.subdir) || '');
/** Where one install step runs: the app folder, or a folder inside it the recipe names (a requirements file with "-e ." in a sub-repository). */
const stepDir = (ctx, step) => { const d = step.cwd ? path.join(ctx.inst.dir, step.cwd) : appDir(ctx.inst, ctx.r); if (step.cwd && !inside(d, ctx.inst.dir) && path.resolve(d) !== path.resolve(ctx.inst.dir)) throw new Error('install step folder is outside the app'); return d; };
const venvOf = (inst) => VENVS.map((v) => path.join(inst.dir, v)).find((v) => exists(v)) || null;

// ---------- version ----------
export async function versionOf(ctx) {
  const { inst, r } = ctx; const cwd = inst.dir;
  const git = await ctx.run('git', ['rev-parse', '--short', 'HEAD'], { cwd, timeout: 15000 });
  const isGit = git.code === 0;
  const one = async (args) => { const x = await ctx.run('git', args, { cwd, timeout: 15000 }); return x.code === 0 ? x.out.split(/\r?\n/)[0] : null; };
  const py = inst.python && exists(inst.python) ? await ctx.run(inst.python, ['--version'], { timeout: 15000 }) : null;
  return {
    isGit, commit: isGit ? git.out : null, describe: isGit ? await one(['describe', '--tags', '--always', '--dirty']) : null,
    branch: isGit ? await one(['symbolic-ref', '--short', '-q', 'HEAD']) : null, pinned: inst.ref || r.ref || null,
    python: py && py.code === 0 ? py.out.replace(/^Python\s+/i, '') : null, label: inst.versionLabel || null,
  };
}

// ---------- scan ----------
const semver = (t) => (/(\d+)\.(\d+)(?:\.(\d+))?/.exec(t || '') || []).slice(1).map((n) => +(n || 0));
const newer = (a, b) => { const x = semver(a); const y = semver(b); for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); return false; };

/** Is a newer version of the app's code available? { available: true|false|null, latest?, how } ; null when the network could not say. */
export async function checkUpdate(ctx) {
  const cwd = ctx.inst.dir; const v = await versionOf(ctx);
  if (!v.isGit) return { available: null, how: 'not a git folder' };
  if (v.branch) {
    const f = await ctx.run('git', ['fetch', '--depth', '1', 'origin', v.branch], { cwd, timeout: 60000 });
    if (f.code !== 0) return { available: null, how: 'could not reach the remote' };
    const a = (await ctx.run('git', ['rev-parse', 'HEAD'], { cwd })).out; const b = (await ctx.run('git', ['rev-parse', 'FETCH_HEAD'], { cwd })).out;
    return { available: a !== b, latest: b.slice(0, 8), how: 'branch' };
  }
  const ls = await ctx.run('git', ['ls-remote', '--tags', '--refs', 'origin'], { cwd, timeout: 60000 });
  if (ls.code !== 0) return { available: null, how: 'could not reach the remote' };
  const tags = ls.out.split(/\r?\n/).map((l) => l.split('refs/tags/')[1]).filter((t) => t && /^v?\d+\.\d+/.test(t) && !/-(rc|alpha|beta|pre)/i.test(t));
  const latest = tags.sort((a, b) => (newer(a, b) ? -1 : newer(b, a) ? 1 : 0))[0];
  const cur = v.describe && !/^[0-9a-f]{7,}/.test(v.describe) ? v.describe.replace(/-dirty$/, '') : null;
  return { available: latest && cur ? newer(latest, cur) : null, latest, how: 'tag' };
}

/** Everything wrong that can be found, and whether each is something Fix can mend. */
export async function scan(ctx, { network = true } = {}) {
  const { inst, r } = ctx; const issues = []; const out = { issues, fixable: false };
  out.version = await versionOf(ctx);
  if (!inst.python || !exists(inst.python) || !out.version.python) { issues.push({ what: 'The Python environment is missing or does not start.', fix: true }); out.python = false; }
  else {
    out.python = true;
    const chk = await ctx.run('uv', ['pip', 'check', '--python', inst.python], { cwd: inst.dir, timeout: 120000 });
    out.pipCheck = chk.code === 0 ? [] : chk.out.split(/\r?\n/).filter((l) => l.trim() && !/^Checked \d+/.test(l));
    for (const l of out.pipCheck.slice(0, 8)) issues.push({ what: `Package problem: ${l.trim()}`, fix: true });
    const missing = [];
    for (const step of r.install || []) {
      if (step.torch && step.torch !== inst.torch) continue;
      const dry = await ctx.run('uv', ['pip', 'install', '--dry-run', '--python', inst.python, ...step.pip], { cwd: stepDir(ctx, step), timeout: 180000 });
      if (dry.code !== 0) { out.requirementsNote = 'Could not check the requirements (offline, or a file is missing).'; continue; }
      for (const l of dry.out.split(/\r?\n/)) { const m = /^\s*\+\s+(\S+)/.exec(l); if (m) missing.push(m[1]); }
    }
    out.missing = missing;
    if (missing.length) issues.push({ what: `${missing.length} required package(s) missing or out of date: ${missing.slice(0, 6).join(', ')}${missing.length > 6 ? '...' : ''}`, fix: true });
  }
  if (network) {
    out.update = await checkUpdate(ctx);
    if (out.update.available) issues.push({ what: `A newer version is available${out.update.latest ? ` (${out.update.latest})` : ''}.`, fix: false, update: true });
  }
  out.ok = issues.every((i) => i.update);
  out.fixable = issues.some((i) => i.fix);
  return out;
}

// ---------- environment ----------
/** The PyTorch install for this app as a list of pip argument lists (a recipe may give one list or several). */
export function torchSteps(r, torch) {
  const t = r.torch && r.torch[torch];
  if (!t || !t.length) return [];
  return Array.isArray(t[0]) ? t : [t];
}
async function must(ctx, cmd, args, opts) {
  const x = await ctx.run(cmd, args, opts);
  if (x.code !== 0) throw new Error(`${cmd} ${args.slice(0, 3).join(' ')} failed (code ${x.code}): ${x.out.split(/\r?\n/).filter(Boolean).slice(-1)[0] || ''}`);
  return x;
}

/** Install the recipe's packages into the app's environment (idempotent; what is there stays, what is missing is added). */
export async function installPackages(ctx, { withTorch = false } = {}) {
  const py = ctx.inst.python; const cwd = appDir(ctx.inst, ctx.r);
  const torchNow = async () => { if (withTorch) for (const t of torchSteps(ctx.r, ctx.inst.torch)) await must(ctx, 'uv', ['pip', 'install', '--python', py, ...t], { cwd }); };
  // torchAfter: the packages first, then PyTorch over them (converted Pinokio apps: their torch step reinstalls without dependencies)
  if (!ctx.r.torchAfter) await torchNow();
  for (const step of ctx.r.install || []) if (!step.torch || step.torch === ctx.inst.torch) await must(ctx, 'uv', ['pip', 'install', '--python', py, ...step.pip], { cwd: stepDir(ctx, step) });
  if (ctx.r.torchAfter) await torchNow();
}

/** Create a fresh environment inside the app folder and fill it. Sets and returns the new python path. */
export async function buildEnv(ctx) {
  const venv = path.join(ctx.inst.dir, '.venv');
  // seed: put pip into the environment, for apps whose own launcher installs packages with "python -m pip" (the Automatic1111 family)
  await must(ctx, 'uv', ['venv', ...(ctx.r.venv?.seed ? ['--seed'] : []), '--python', ctx.inst.pythonVersion || ctx.r.python, venv], { cwd: ctx.inst.dir });
  ctx.inst.python = pythonIn(venv);
  await installPackages(ctx, { withTorch: true });
  return ctx.inst.python;
}

/**
 * Everything after the code is in place: extra repositories the app expects inside its folder, then either its .NET build (ctx.dotnet is
 * the dotnet to use) or its own Python environment.
 */
export async function prepare(ctx) {
  for (const c of ctx.r.clones || []) {
    const dest = path.join(ctx.inst.dir, c.dest);
    if (!inside(dest, ctx.inst.dir)) throw new Error(`clone target ${c.dest} is outside the app folder`);
    if (!exists(dest)) await cloneAt(ctx, { repo: c.repo, ref: c.ref, dir: dest });
  }
  for (const c of ctx.r.copies || []) {   // files the recipe's own repository puts into a cloned app (converted Pinokio apps)
    const from = path.join(ctx.inst.dir, c.from); const to = path.join(ctx.inst.dir, c.to);
    if (!inside(from, ctx.inst.dir) || !inside(to, ctx.inst.dir)) throw new Error('copy outside the app folder');
    fs.mkdirSync(path.dirname(to), { recursive: true }); fs.copyFileSync(from, to);
  }
  if (ctx.r.runtime === 'dotnet') {
    if (!ctx.dotnet) throw new Error('.NET is not available');
    // no compiler or MSBuild servers left running after the build (they would outlive the install by minutes)
    for (const b of ctx.r.build || []) await must(ctx, ctx.dotnet, b[0] === 'build' ? [...b, '--disable-build-servers', '-p:UseSharedCompilation=false'] : b, { cwd: ctx.inst.dir, timeout: 30 * 60 * 1000 });
    return null;
  }
  return buildEnv(ctx);
}

/** Mend what a scan found: rebuild a broken environment, or install what is missing, then check again. */
export async function fix(ctx) {
  const before = await scan(ctx, { network: false });
  const steps = [];
  if (!before.python) {
    if (ctx.keepEnv) throw new Error('Comfy Desktop owns this environment; repair it there.');
    const old = venvOf(ctx.inst); if (old) { ctx.say(`removing the broken environment ${old}`); removeTree(old); }
    await buildEnv(ctx); steps.push('rebuilt the Python environment');
  } else if (before.issues.some((i) => i.fix)) { await installPackages(ctx); steps.push('installed the missing packages'); }
  const after = await scan(ctx, { network: false });
  return { before: before.issues.map((i) => i.what), after: after.issues.map((i) => i.what), steps, ok: after.ok };
}

/** Update the app's code (branch: pull; pinned tag: move to the newest tag), then bring its packages in line. */
export async function update(ctx) {
  const cwd = ctx.inst.dir; const v = await versionOf(ctx);
  if (!v.isGit) throw new Error('This folder is not a git checkout, so there is nothing to update from.');
  if (v.describe?.endsWith('-dirty')) throw new Error('This app has changes of its own in its folder. Make a backup or copy first, then update would risk them.');
  const u = await checkUpdate(ctx);
  if (u.available === null) throw new Error(`Could not check for an update (${u.how}).`);
  if (!u.available) return { updated: false, message: 'Already the newest version.', version: v };
  if (v.branch) await must(ctx, 'git', ['merge', '--ff-only', 'FETCH_HEAD'], { cwd });
  else { await must(ctx, 'git', ['fetch', '--depth', '1', 'origin', 'tag', u.latest], { cwd }); await must(ctx, 'git', ['checkout', u.latest], { cwd }); }
  if (ctx.inst.python && exists(ctx.inst.python)) await installPackages(ctx);
  return { updated: true, message: `Updated to ${u.latest}.`, version: await versionOf(ctx) };
}

/** Clone `repo` into `dir` at a tag or branch, or at an exact commit (40 hex digits). Shallow. */
export async function cloneAt(ctx, { repo, ref, dir, submodules = false }) {
  const parent = path.dirname(dir); fs.mkdirSync(parent, { recursive: true });
  const sub = submodules ? ['--recurse-submodules', '--shallow-submodules'] : [];
  if (ref && /^[0-9a-f]{40}$/.test(ref)) {
    await must(ctx, 'git', ['init', '-q', dir], { cwd: parent });
    await must(ctx, 'git', ['config', 'core.longpaths', 'true'], { cwd: dir });
    await must(ctx, 'git', ['remote', 'add', 'origin', repo], { cwd: dir });
    await must(ctx, 'git', ['fetch', '--depth', '1', 'origin', ref], { cwd: dir, timeout: 30 * 60 * 1000 });
    await must(ctx, 'git', ['checkout', '-q', 'FETCH_HEAD'], { cwd: dir });
    if (submodules) await must(ctx, 'git', ['submodule', 'update', '--init', '--depth', '1'], { cwd: dir, timeout: 30 * 60 * 1000 });
    return;
  }
  await must(ctx, 'git', ['clone', '-c', 'core.longpaths=true', '--depth', '1', ...sub, ...(ref ? ['--branch', ref] : []), repo, dir], { cwd: parent, timeout: 30 * 60 * 1000 });
}

// ---------- copy and backup ----------
const KEEP_OUT = new Set(['.venv', 'venv', 'output', 'outputs', 'temp', 'input']);
const isModelFile = (n) => MODEL_EXT.includes(path.extname(n).toLowerCase());
/** What a copy or backup leaves behind: environments, pictures, inputs, link folders, weights and caches. The code, custom nodes, settings and the small model-folder files stay. */
export function copyFilter(root, { git = true } = {}) {
  return (src) => {
    const rel = path.relative(root, src);
    if (!rel) return true;
    const parts = rel.split(path.sep);
    if (KEEP_OUT.has(parts[0]) || (!git && parts[0] === '.git') || parts.includes('__pycache__')) return false;
    if (lstat(src)?.isSymbolicLink()) return false;
    if (parts[0] === 'models' && isModelFile(src)) return false;
    return true;
  };
}

/** Copy the app's code and settings into a new folder and build it a fresh environment. Weights and pictures stay shared, not copied. */
export async function copyApp(ctx, { newInst, ref }) {
  if (exists(newInst.dir) && fs.readdirSync(newInst.dir).length) throw new Error(`${newInst.dir} is not empty`);
  fs.cpSync(ctx.inst.dir, newInst.dir, { recursive: true, filter: copyFilter(ctx.inst.dir), dereference: false });
  const sub = { ...ctx, inst: newInst };
  let note = null;
  if (ref) {
    const f = await ctx.run('git', ['fetch', '--depth', '1', 'origin', ref], { cwd: newInst.dir, timeout: 120000 });
    if (f.code === 0 && (await ctx.run('git', ['checkout', 'FETCH_HEAD'], { cwd: newInst.dir })).code === 0) newInst.ref = ref;
    else note = `Could not switch the copy to ${ref}; it stays at the copied version.`;
  }
  await buildEnv(sub);
  return { note, python: newInst.python };
}

/** A restorable copy of the app's code and settings, with a note of the exact version and packages. Environments, weights and pictures are not in it. */
export async function backupApp(ctx, { root }) {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
  const dest = path.join(root, ctx.inst.id, stamp);
  fs.mkdirSync(dest, { recursive: true });
  const files = path.join(dest, 'files');
  fs.cpSync(ctx.inst.dir, files, { recursive: true, filter: copyFilter(ctx.inst.dir, { git: false }), dereference: false });
  const v = await versionOf(ctx);
  const remote = (await ctx.run('git', ['remote', 'get-url', 'origin'], { cwd: ctx.inst.dir, timeout: 15000 })).out;
  let packages = null;
  if (ctx.inst.python && exists(ctx.inst.python)) { const fz = await ctx.run('uv', ['pip', 'freeze', '--python', ctx.inst.python], { cwd: ctx.inst.dir, timeout: 60000 }); if (fz.code === 0) packages = fz.out.split(/\r?\n/).filter(Boolean); }
  const note = { app: ctx.inst.name, recipe: ctx.inst.recipe, folder: ctx.inst.dir, at: new Date().toISOString(), version: v, remote: remote || null, packages,
    leftOut: ['environment (.venv)', 'model weights', 'pictures', 'inputs', 'the .git folder (the exact commit is above)'] };
  fs.writeFileSync(path.join(dest, 'violifuse-backup.json'), JSON.stringify(note, null, 2));
  let bytes = 0; const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else { try { bytes += fs.statSync(p).size; } catch { /* gone */ } } } };
  walk(files);
  return { dir: dest, bytes, version: v.describe, packages: packages ? packages.length : null };
}

export const backupsOf = (root, id) => { try { return fs.readdirSync(path.join(root, id)).sort().reverse().map((n) => path.join(root, id, n)); } catch { return []; } };

/** Delete the whole app folder (links unlinked, never followed) and clone it again at its pinned version. Hub-installed apps only. */
export async function reinstallApp(ctx, { backupRoot }) {
  const { inst, r } = ctx;
  if (inst.adopted) throw new Error(`${inst.name} was not installed by the Hub, so the Hub will not delete its folder. Rebuild its environment instead.`);
  if (!r.repo || !r.ref) throw new Error('This recipe has no repository to reinstall from.');
  const b = await backupApp(ctx, { root: backupRoot });
  ctx.say(`backup first: ${b.dir}`);
  removeTree(inst.dir);
  fs.mkdirSync(path.dirname(inst.dir), { recursive: true });
  await cloneAt(ctx, { repo: r.repo, ref: inst.ref || r.ref, dir: inst.dir, submodules: r.submodules });
  // put back what was kept: custom nodes and settings, over the fresh checkout
  fs.cpSync(path.join(b.dir, 'files'), inst.dir, { recursive: true, force: false, errorOnExist: false });
  await prepare(ctx);
  return { backup: b.dir };
}

/** Rebuild only the Python environment; the code, custom nodes, models and pictures are untouched. */
export async function rebuildEnv(ctx) {
  const old = venvOf(ctx.inst);
  if (old) { if (!inside(old, ctx.inst.dir)) throw new Error('the environment is outside the app folder; not touching it'); removeTree(old); }
  await buildEnv(ctx);
  return { python: ctx.inst.python };
}
