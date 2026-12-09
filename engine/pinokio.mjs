// Pinokio app -> Violifuse recipe. Reads a Pinokio app's install.js / start.js / torch.js as text and writes a plain recipe the Hub installs
// with its own uv and runtimes, so the app needs none of Pinokio's bundle (its Node, Conda, ffmpeg, its own copy of PyTorch per app).
//
// Nothing from the Pinokio app is ever run here. The scripts are parsed as data (object and array literals); a step, command or template
// this file does not understand makes the whole app "cannot convert", with the reasons, and nothing is written. Never half-converted.
//
//   parseScript(text)               -> the literal the script exports (functions and other code come back as { expr })
//   convertFolder(dir, {repo, ref}) -> { recipe } or { problems: [...] }
//   convertRepo(url, {workDir})     -> same, after a shallow clone of the Pinokio script repository (read, never executed)
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

// ---------- a reader for JavaScript object literals ----------
export function parseScript(src) {
  const text = String(src);
  const consts = {}; let portVar = null;
  for (const m of text.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*(['"])((?:[^'"\\]|\\.)*)\2/g)) consts[m[1]] = m[3];
  const pm = /(?:const|let|var)\s+(\w+)\s*=\s*await\s+kernel\.port\(\s*\)/.exec(text); if (pm) portVar = pm[1];
  const at = text.search(/module\.exports\s*=/);
  if (at < 0) throw new Error('no module.exports');
  let i = text.indexOf('=', at) + 1;
  while (/\s/.test(text[i])) i++;
  if (text[i] !== '{') {   // module.exports = async (kernel) => { ... return { ... } }
    const r = /\breturn\s*\{/g; r.lastIndex = i;
    const m = r.exec(text); if (!m) throw new Error('module.exports is code with no returned object');
    i = m.index + m[0].length - 1;
  }
  const p = { s: text, i };
  const value = readValue(p);
  return { value, consts, portVar };
}
function skip(p) {
  for (;;) {
    while (p.i < p.s.length && /\s/.test(p.s[p.i])) p.i++;
    if (p.s.startsWith('//', p.i)) { const n = p.s.indexOf('\n', p.i); p.i = n < 0 ? p.s.length : n; continue; }
    if (p.s.startsWith('/*', p.i)) { const n = p.s.indexOf('*/', p.i + 2); p.i = n < 0 ? p.s.length : n + 2; continue; }
    return;
  }
}
function readString(p) {
  const q = p.s[p.i++]; let out = '';
  while (p.i < p.s.length && p.s[p.i] !== q) {
    if (p.s[p.i] === '\\') { const c = p.s[p.i + 1]; out += c === 'n' ? '\n' : c === 't' ? '\t' : c; p.i += 2; continue; }
    out += p.s[p.i++];
  }
  p.i++;
  return q === '`' ? { tpl: out } : out;
}
function readExpr(p) {   // anything that is not a literal: read to the next , } or ] at this depth
  const start = p.i; let depth = 0;
  while (p.i < p.s.length) {
    const c = p.s[p.i];
    if (c === '"' || c === "'" || c === '`') { readString(p); continue; }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) { if (depth === 0) break; depth--; }
    else if (c === ',' && depth === 0) break;
    p.i++;
  }
  return { expr: p.s.slice(start, p.i).trim() };
}
function readValue(p) {
  skip(p);
  const c = p.s[p.i];
  if (c === '{') {
    p.i++; const o = {};
    for (;;) {
      skip(p); if (p.s[p.i] === '}') { p.i++; return o; }
      let key;
      if (p.s[p.i] === '"' || p.s[p.i] === "'") key = readString(p);
      else { const m = /^[A-Za-z_$][\w$]*/.exec(p.s.slice(p.i)); if (!m) { o['…'] = readExpr(p); if (p.s[p.i] === ',') p.i++; continue; } key = m[0]; p.i += key.length; }
      skip(p);
      if (p.s[p.i] === ':') { p.i++; o[key] = readValue(p); }
      else if (p.s[p.i] === '(') { o[key] = readExpr(p); }          // method shorthand: menu(kernel) { ... }
      else o[key] = { expr: key };                                    // { port } shorthand
      skip(p); if (p.s[p.i] === ',') p.i++;
    }
  }
  if (c === '[') {
    p.i++; const a = [];
    for (;;) { skip(p); if (p.s[p.i] === ']') { p.i++; return a; } a.push(readValue(p)); skip(p); if (p.s[p.i] === ',') p.i++; }
  }
  if (c === '"' || c === "'" || c === '`') { const v = readString(p); return v; }
  const lit = /^(true|false|null|-?\d+(\.\d+)?)(?![\w$])/.exec(p.s.slice(p.i));
  if (lit) { p.i += lit[0].length; return JSON.parse(lit[1]); }
  return readExpr(p);
}

// ---------- {{ }} templates and `when` conditions ----------
const STR = /'(?:[^'\\]|\\.)*'|"(?:[^"\\]|\\.)*"/g;
/** Evaluate a Pinokio {{ }} expression that only uses platform, arch, gpu, args (always empty: we take the defaults) and port. Else throw. */
export function evalTemplateExpr(expr, { platform, gpu, arch = 'x64' }) {
  const bare = expr.replace(STR, "''");
  if (/[`;]/.test(expr) || !/^(?:\s|platform|arch|gpu|port|args(?:\.\w+)?|&&|\|\||!==?|===?|[?:()!]|''|\d+)*$/.test(bare)) throw new Error(`template not understood: {{${expr}}}`);
  if (/\bport\b/.test(bare) && bare.trim() !== 'port') throw new Error(`template not understood: {{${expr}}}`);
  if (bare.trim() === 'port') return '{port}';
  // eslint-disable-next-line no-new-func -- the whitelist above leaves only names we pass in, string literals and operators
  return new Function('platform', 'arch', 'gpu', 'args', `return (${expr});`)(platform, arch, gpu, undefined);
}
function fill(s, ctx) {
  if (typeof s === 'object' && s?.tpl !== undefined) {
    s = s.tpl.replace(/\$\{\s*(\w+)\s*\}/g, (m, v) => {
      if (v === ctx.portVar || v === 'port') return '{port}';
      if (v in ctx.consts) return ctx.consts[v];
      throw new Error(`\${${v}} in a command is not a fixed value`);
    });
  }
  if (typeof s !== 'string') throw new Error(`not a plain text value: ${JSON.stringify(s).slice(0, 80)}`);
  return s.replace(/\{\{([\s\S]*?)\}\}/g, (m, e) => { const v = evalTemplateExpr(e.trim(), ctx); return v === undefined || v === null || v === false ? '' : String(v); }).replace(/\s+/g, ' ').trim();
}
const when = (step, ctx) => (step.when === undefined ? true : !!evalTemplateExpr(String(step.when).replace(/^\{\{|\}\}$/g, '').trim(), ctx));

// ---------- commands ----------
export function splitCommand(cmd) {
  if (/[|;<>%]|&&|\$\(|`/.test(cmd.replace(STR, ''))) throw new Error(`shell syntax is not supported: ${cmd}`);
  const out = []; for (const m of cmd.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]);
  return out;
}
const SPEC = /^[A-Za-z0-9_.-]+(\[[A-Za-z0-9_,.-]+\])?(\s*[<>=!~]=?\s*[A-Za-z0-9_.*+-]+(\s*,\s*[<>=!~]=?\s*[A-Za-z0-9_.*+-]+)*)?$/;
const URLPKG = /^(git\+)?https:\/\/[^\s]+$/;
const LOCALREL = (f) => !path.isAbsolute(f) && !f.split(/[\\/]/).includes('..');
const PIP_FLAGS = new Set(['--force-reinstall', '--no-deps', '-U', '--upgrade', '--pre', '--no-build-isolation']);
const PIP_DROP = new Set(['--no-cache-dir', '--no-cache', '-q', '--quiet']);
/** Validate `pip install` arguments; returns the list to pass to `uv pip install`. */
export function pipArgs(args) {
  const out = [];
  for (let k = 0; k < args.length; k++) {
    const a = args[k];
    if (a === '-r' || a === '--requirement') { const f = args[++k]; if (!f || !LOCALREL(f)) throw new Error(`requirements file not allowed: ${f}`); out.push('-r', f); }
    else if (a === '-e' || a === '--editable') { const f = args[++k]; if (f !== '.' && !(f && LOCALREL(f))) throw new Error(`editable install not allowed: ${f}`); out.push('-e', f); }
    else if (['--index-url', '-i', '--extra-index-url'].includes(a)) { const u = args[++k]; if (!/^https:\/\//.test(u || '')) throw new Error(`package index must be https: ${u}`); out.push(a === '-i' ? '--index-url' : a, u); }
    else if (PIP_FLAGS.has(a)) out.push(a);
    else if (PIP_DROP.has(a)) continue;
    else if (a.startsWith('-')) throw new Error(`pip option not supported: ${a}`);
    else if (SPEC.test(a) || URLPKG.test(a)) out.push(a);
    else throw new Error(`not a package name: ${a}`);
  }
  if (!out.length) throw new Error('pip install with nothing to install');
  return out;
}
function classify(cmd) {
  const t = splitCommand(cmd);
  if (t[0] === 'git' && t[1] === 'clone') {
    const rest = t.slice(2); let branch = null; const pos = [];
    for (let k = 0; k < rest.length; k++) { if (rest[k] === '-b' || rest[k] === '--branch') branch = rest[++k]; else if (rest[k] === '--depth' || rest[k] === '--recursive' || rest[k] === '--recurse-submodules') { if (rest[k] === '--depth') k++; } else if (rest[k].startsWith('-')) throw new Error(`git clone option not supported: ${rest[k]}`); else pos.push(rest[k]); }
    if (!/^https:\/\/[^\s]+$/.test(pos[0] || '')) throw new Error(`git clone needs an https address: ${pos[0]}`);
    return { kind: 'clone', url: pos[0].replace(/\.git$/, ''), dest: pos[1] || path.basename(pos[0]).replace(/\.git$/, ''), branch };
  }
  if ((t[0] === 'copy' && t[1] && /^\/y$/i.test(t[1])) || (t[0] === 'cp' && t[1] === '-f')) {
    const [from, to] = t.slice(2);
    if (!from || !to || t.length !== 4 || !LOCALREL(from) || !LOCALREL(to)) throw new Error(`copy not supported: ${cmd}`);
    return { kind: 'copy', from, to };
  }
  const pipAt = t[0] === 'uv' && t[1] === 'pip' && t[2] === 'install' ? 3 : t[0] === 'pip' && t[1] === 'install' ? 2 : t[0] === 'python' && t[1] === '-m' && t[2] === 'pip' && t[3] === 'install' ? 4 : -1;
  if (pipAt > 0) return { kind: 'pip', args: pipArgs(t.slice(pipAt)) };
  if (t[0] === 'python' || t[0] === 'python3') {
    if (!t[1]) throw new Error('python with nothing to run');
    if (t[1] === '-m') { if (!/^[\w.]+$/.test(t[2] || '')) throw new Error(`python -m ${t[2]} not supported`); return { kind: 'python', entry: '-m', args: t.slice(2) }; }
    if (!/\.py$/.test(t[1]) || !LOCALREL(t[1])) throw new Error(`python ${t[1]} not supported`);
    return { kind: 'python', entry: t[1], args: t.slice(2) };
  }
  throw new Error(`command not supported: ${t[0]}${t[1] ? ' ' + t[1] : ''}`);
}

// ---------- scripts -> recipe ----------
const IGNORED = new Set(['input', 'notify', 'local.set', 'log', 'json.set', 'web.open', 'fs.link', 'jump']);
const read = (dir, name) => { for (const n of [name + '.js', name + '.json']) { const f = path.join(dir, n); if (fs.existsSync(f)) return { file: n, ...(n.endsWith('.json') ? { value: JSON.parse(fs.readFileSync(f, 'utf8')), consts: {}, portVar: null } : parseScript(fs.readFileSync(f, 'utf8'))) }; } return null; };
const asList = (m) => (Array.isArray(m) ? m : m === undefined ? [] : [m]);

/** Walk one script's steps for one machine (platform, gpu); returns the commands in order with their path/venv/env. */
function stepsOf(script, dir, ctx, problems, depth = 0) {
  const out = [];
  const run = script?.value?.run;
  if (!Array.isArray(run)) { problems.push(`${script?.file || 'script'}: no run list`); return out; }
  let stopped = false;
  run.forEach((step, n) => {
    const where = `${script.file} step ${n + 1}`;
    if (stopped) return;
    try {
      if (!when(step, { ...ctx, consts: script.consts, portVar: script.portVar })) return;
      if (step.next === null) stopped = true;   // Pinokio: "next: null" ends the script after this step
      if (IGNORED.has(step.method)) return;
      if (step.method === 'script.start') {
        const uri = step.params?.uri;
        if (typeof uri !== 'string' || !/^[\w.-]+\.js(on)?$/.test(uri) || depth > 1) throw new Error(`script.start ${uri} not supported`);
        const sub = read(dir, uri.replace(/\.js(on)?$/, ''));
        if (!sub) throw new Error(`${uri} not found`);
        for (const s of stepsOf(sub, dir, ctx, problems, depth + 1)) out.push({ ...s, path: s.path === '.' || s.path === undefined ? step.params?.params?.path : s.path, from: uri });
        return;
      }
      if (step.method === 'fs.copy') {
        const c = { ...ctx, consts: script.consts, portVar: script.portVar };
        const from = fill(step.params?.src, c); const to = fill(step.params?.dest, c);
        if (!LOCALREL(from) || !LOCALREL(to)) throw new Error('fs.copy outside the app folder');
        out.push({ copy: { from, to }, where });
        return;
      }
      if (step.method !== 'shell.run') throw new Error(`${step.method || 'step'} is not supported`);
      const c = { ...ctx, consts: script.consts, portVar: script.portVar };
      const p = step.params || {};
      const tryFill = (v) => { try { return fill(v, c); } catch { return undefined; } };
      const stepPath = tryFill(p.path) ?? undefined; const venv = tryFill(p.venv) || null;
      const env = {};
      for (const [k, v] of Object.entries(p.env && typeof p.env === 'object' && !p.env.expr ? p.env : {})) env[k] = fill(v, c);
      for (const m of asList(p.message)) { const cmd = fill(m, c); if (cmd) out.push({ cmd, path: stepPath === 'null' ? undefined : stepPath, venv, env, where }); }
    } catch (e) { problems.push(`${where}: ${e.message}`); }
  });
  return out;
}

/** Turn a Pinokio app folder into a recipe. `repo`/`ref`: where that folder came from (used when the app code lives inside it). */
export function convertFolder(dir, { repo, ref, license = 'unknown (see the repository)', slug } = {}) {
  const problems = [];
  const meta = read(dir, 'pinokio');
  const install = read(dir, 'install'); const start = read(dir, 'start');
  if (!install) problems.push('no install.js or install.json');
  if (!start) problems.push('no start.js or start.json');
  if (problems.length) return { problems };
  const win = { platform: 'win32', gpu: 'nvidia' }; const cpu = { platform: 'win32', gpu: 'none' };
  const inst = stepsOf(install, dir, win, problems);
  const instCpu = stepsOf(install, dir, cpu, []);
  const st = stepsOf(start, dir, win, problems);
  // The app keeps Pinokio's own folder shape (the script repository, with the app cloned inside it), so every path in the scripts means
  // the same thing here; only Pinokio itself, its Conda and its per-app environments are gone (one .venv at the top).
  const clones = []; const copies = []; const pip = []; const torch = { cuda: [], cpu: [] };
  const rel = (p) => { const v = p && p !== '.' ? path.posix.normalize(String(p).replace(/\\/g, '/')) : ''; if (v.startsWith('..') || path.isAbsolute(v)) throw new Error(`folder outside the app: ${p}`); return v; };
  for (const s of inst) {
    try {
      if (s.copy) { copies.push(s.copy); continue; }
      const c = classify(s.cmd);
      const at = rel(s.path);
      if (c.kind === 'clone') { clones.push({ repo: c.url, ref: c.branch, dest: path.posix.join(at, c.dest) }); continue; }
      if (c.kind === 'copy') { const to = path.posix.join(at, c.to); copies.push({ from: path.posix.join(at, c.from), to: /\.\w+$/.test(c.to) ? to : path.posix.join(to, path.posix.basename(c.from)) }); continue; }
      if (c.kind !== 'pip') throw new Error(`${c.kind} during install is not supported`);
      if (s.from === 'torch.js') torch.cuda.push(c.args); else pip.push({ pip: c.args, ...(at ? { cwd: at } : {}) });
    } catch (e) { problems.push(`${s.where}: ${e.message}`); }
  }
  for (const s of instCpu) { if (s.from !== 'torch.js') continue; try { const c = classify(s.cmd); if (c.kind === 'pip') torch.cpu.push(c.args); } catch (e) { problems.push(`${s.where} (CPU): ${e.message}`); } }
  let launch = null;
  for (const s of st) {
    try {
      const c = classify(s.cmd);
      if (c.kind !== 'python') throw new Error('start must be one python command');
      if (launch) throw new Error('more than one command in start');
      launch = { entry: c.entry, args: c.args, env: s.env, cwd: rel(s.path) };
    } catch (e) { problems.push(`${s.where}: ${e.message}`); }
  }
  if (!launch) problems.push('start.js runs no python command');
  else if (launch.cwd) for (const p of pip) p.cwd = p.cwd || '.';   // the app runs in a sub-folder; these steps ran at the top
  for (const c of copies) if (!clones.some((k) => c.to.startsWith(k.dest + '/')) && !fs.existsSync(path.join(dir, path.dirname(c.to)))) problems.push(`copy target ${c.to} is in no folder the app has`);
  for (const c of copies) if (!fs.existsSync(path.join(dir, c.from))) problems.push(`copy source ${c.from} is not in the Pinokio repository`);
  if (problems.length) return { problems };

  const title = typeof meta?.value?.title === 'string' ? meta.value.title : path.basename(dir);
  const env = { ...launch.env };
  if (!launch.args.some((a) => a.includes('{port}'))) Object.assign(env, { GRADIO_SERVER_PORT: '{port}', GRADIO_SERVER_NAME: '127.0.0.1' });
  const id = 'pinokio-' + String(slug || title).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  const recipe = {
    id, name: title, kind: 'pinokio', status: 'untested',
    blurb: typeof meta?.value?.description === 'string' ? meta.value.description : 'Converted from a Pinokio app.',
    repo, ref, ...(launch.cwd ? { subdir: launch.cwd } : {}), ...(clones.length ? { clones } : {}), ...(copies.length ? { copies } : {}),
    license, python: '3.10',
    torch: torch.cuda.length || torch.cpu.length ? { cuda: torch.cuda, cpu: torch.cpu } : null, torchAfter: true,
    install: pip,
    launch: { entry: launch.entry, args: launch.args, env, health: '/', ready_seconds: 900 },
    models: { mode: 'none' }, outputs: { mode: 'none' },
    source: { pinokio: repo, commit: ref },
    notes: 'Converted from a Pinokio app: runs on the Hub\'s own Python and package cache, without Pinokio, Conda or Node. Downloads its own model files on first start.',
  };
  return { recipe };
}

// ---------- from a repository address ----------
const git = (args, cwd) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8', windowsHide: true, timeout: 120000 }); if (r.status !== 0) throw new Error(`git ${args[0]} failed: ${(r.stderr || '').trim().split('\n').pop()}`); return r.stdout.trim(); };
export function headOf(url) { const out = git(['ls-remote', url, 'HEAD']); const sha = out.split(/\s+/)[0]; if (!/^[0-9a-f]{40}$/.test(sha)) throw new Error(`could not read ${url}`); return sha; }
export async function licenseOf(url, fetchImpl = fetch) {
  const m = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+?)(\.git)?\/?$/.exec(url); if (!m) return 'unknown (see the repository)';
  try { const r = await fetchImpl(`https://api.github.com/repos/${m[1]}/${m[2]}/license`, { headers: { 'User-Agent': 'violifuse-hub' } }); if (!r.ok) return 'none stated'; const j = await r.json(); return j?.license?.spdx_id && j.license.spdx_id !== 'NOASSERTION' ? j.license.spdx_id : j?.license?.name || 'unknown'; } catch { return 'unknown (could not check)'; }
}
/** Clone a Pinokio app's script repository (shallow, read only) and convert it. Pins the app code to its current commit. */
export async function convertRepo(url, { workDir, fetchImpl = fetch } = {}) {
  url = String(url).trim().replace(/\/$/, '').replace(/\.git$/, '');
  if (!/^https:\/\/(github\.com|gitlab\.com|huggingface\.co)\/[\w.-]+\/[\w.-]+$/.test(url)) throw new Error('give the https address of the Pinokio app repository (GitHub, GitLab or Hugging Face)');
  const slug = url.split('/').pop().replace(/[._-]?pinokio$/i, '') || 'app';
  const dir = path.join(workDir, slug);
  fs.rmSync(dir, { recursive: true, force: true });
  fs.mkdirSync(workDir, { recursive: true });
  git(['clone', '--depth', '1', url, dir], workDir);
  const sha = git(['rev-parse', 'HEAD'], dir);
  const res = convertFolder(dir, { repo: url, ref: sha, slug });
  if (!res.recipe) return res;
  const r = res.recipe;
  for (const c of r.clones || []) c.ref = c.ref || headOf(c.repo);            // pin every cloned app to the commit it is at today
  const app = r.clones?.[0]?.repo || url;
  r.license = await licenseOf(app, fetchImpl);
  if (app !== url) r.source.app = app;
  return res;
}
