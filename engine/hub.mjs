// Violifuse Hub engine: install, start, stop and adopt image apps from JSON recipes (recipes/*.json).
// Zero dependencies (Node 22+). Tools it uses: git and uv. Nothing is added to PATH or the registry; every app's packages live in its own folder,
// and its process starts in a sealed environment (engine/runtime.mjs). Pythons, the shared package cache and .NET come from the Hub's own
// runtimes folder or from the system, per the Settings choice (per app if changed there).
//
//   loadRecipes()                        every recipe, checked
//   install(recipeId, {dir, name, torch}) clone at the pinned ref, own Python from uv, PyTorch, requirements
//   adopt(dir) / scan()                  take an install you already have; changes nothing in it
//   start(id) / stop(id) / status(id)    start on a leased port, wait for its health address, stop the exact process tree
//   forget(id)                           drop it from the list; never deletes a file
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import http from 'node:http';
import { spawn, spawnSync } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { fileURLToPath } from 'node:url';
import * as ports from '../shared/ports.mjs';
import { detectStabilityMatrix, currentEnv, FOLDER_MAP } from '../shared/detect-stability-matrix.mjs';
import * as ingest from './ingest.mjs';
import * as share from './share.mjs';
import * as life from './lifecycle.mjs';
import { createReadiness } from './readiness.mjs';
import { INCOMING } from '../shared/model-kind.mjs';
import * as runtime from './runtime.mjs';
import * as pinokio from './pinokio.mjs';
import { writeConfig } from './appconfig.mjs';
import * as desktop from './comfydesktop.mjs';
import * as flagLib from './flags.mjs';
import * as npmPkgs from './npm.mjs';
import * as agentCore from './agent.mjs';
import { disks as listDisks } from './disks.mjs';
import { locate as locateIn, matches } from './locate.mjs';
import * as packages from './packages.mjs';
import * as terminal from './terminal.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const RECIPES_DIR = process.env.VIOLIFUSE_RECIPES || path.join(here, '..', 'recipes');
export const events = new EventEmitter(); // 'log' (id, line), 'changed' ()
const WIN = process.platform === 'win32';

export function dataDir() {
  return process.env.VIOLIFUSE_DATA_DIR || path.join(process.env.APPDATA || path.join(os.homedir(), '.config'), 'Violifuse Hub');
}
const file = (...p) => path.join(dataDir(), ...p);
function readJson(f, fallback) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return fallback; } }
function writeJson(f, v) {
  fs.mkdirSync(path.dirname(f), { recursive: true });
  const tmp = `${f}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(v, null, 2));
  fs.renameSync(tmp, f);
}
const isDir = (p) => { try { return fs.statSync(p).isDirectory(); } catch { return false; } };
const exists = (p) => fs.existsSync(p);

// ---------- recipes ----------
const STATUSES = ['tested', 'untested', 'unsupported'];
export function checkRecipe(r) {
  const bad = [];
  if (!r || typeof r.id !== 'string' || !/^[a-z0-9-]+$/.test(r.id)) bad.push('id must be lower-case letters, digits and dashes');
  if (!r?.name) bad.push('name missing');
  if (!STATUSES.includes(r?.status)) bad.push(`status must be one of ${STATUSES.join(', ')}`);
  if (!/^https:\/\//.test(r?.repo || '')) bad.push('repo must be an https address');
  if (!r?.license) bad.push('license missing');
  if (r?.status !== 'unsupported') {
    if (!r?.launch?.entry) bad.push('launch.entry missing');
    if (!Array.isArray(r?.launch?.args)) bad.push('launch.args must be a list');
    if (r?.runtime === 'dotnet') { if (!r?.dotnet) bad.push('dotnet channel missing'); }
    else if (!r?.python) bad.push('python version missing');
    if (!r?.ref && !r?.pipOnly) bad.push('ref (pinned tag, branch or commit) missing');
  }
  if (r?.runtime && !['python', 'dotnet'].includes(r.runtime)) bad.push('runtime must be python or dotnet');
  if (r?.models && !['comfy-yaml', 'flags', 'config', 'none'].includes(r.models.mode)) bad.push('models.mode must be comfy-yaml, flags, config or none');
  if (r?.outputs && !['flag', 'junction', 'config', 'none'].includes(r.outputs.mode)) bad.push('outputs.mode must be flag, junction, config or none');
  if ((r?.models?.mode === 'config' || r?.outputs?.mode === 'config') && !['json', 'fds'].includes(r?.config?.format)) bad.push('config.format must be json or fds');
  if (r?.subdir && (path.isAbsolute(r.subdir) || r.subdir.split(/[\\/]/).includes('..'))) bad.push('subdir must stay inside the app folder');
  for (const step of r?.install || []) if (!Array.isArray(step.pip)) bad.push('each install step needs a pip list');
  return bad;
}
/** Recipes shipped with the Hub, then the ones made on this computer (converted Pinokio apps) from <data>/recipes. */
export const userRecipesDir = () => file('recipes');
export function loadRecipes(dir = RECIPES_DIR) {
  const out = {};
  const dirs = [dir, ...(dir === RECIPES_DIR && isDir(userRecipesDir()) ? [userRecipesDir()] : [])];
  for (const d of dirs) for (const f of fs.readdirSync(d).filter((n) => n.endsWith('.json')).sort()) {
    const r = JSON.parse(fs.readFileSync(path.join(d, f), 'utf8'));
    const bad = checkRecipe(r);
    if (bad.length) throw new Error(`${path.basename(d)}/${f}: ${bad.join('; ')}`);
    if (out[r.id]) throw new Error(`${path.basename(d)}/${f}: duplicate id ${r.id}`);
    out[r.id] = d === dir ? r : { ...r, local: true };
  }
  return out;
}
const recipe = (id) => { const r = loadRecipes()[id]; if (!r) throw new Error(`no recipe "${id}"`); return r; };

// ---------- settings ----------
let detectedCache = null;   // looking at every drive letter can stall on a busy or sleeping drive, so it is done at most once a minute
function detectedModelsRoot() {
  if (detectedCache && Date.now() - detectedCache.at < 60000) return detectedCache.dir;
  let dir = null;
  try { dir = detectStabilityMatrix(currentEnv()).find((l) => l.models)?.models.dir || null; } catch { /* nothing found */ }
  detectedCache = { at: Date.now(), dir };
  return dir;
}
export function getSettings() {
  const s = readJson(file('settings.json'), {});
  const installRoot = s.installRoot || path.join(os.homedir(), 'Violifuse', 'Packages');
  const runtimesRoot = s.runtimesRoot || path.join(path.dirname(installRoot), 'Runtimes');   // beside the apps: same drive, so the shared cache can hard-link
  return {
    modelsRoot: s.modelsRoot || detectedModelsRoot() || file('Models'),
    modelsLayout: s.modelsLayout || 'stability',
    outputsRoot: s.outputsRoot || path.join(os.homedir(), 'Pictures', 'Violifuse'),
    installRoot, runtimesRoot,
    runtime: s.runtime || 'violifuse',                         // where Python, the package cache and .NET come from: violifuse | system
    hfHome: s.hfHome || runtime.paths(runtimesRoot).hf,       // one Hugging Face download cache for every app
    env: s.env || {},                                          // variables every app starts with (an app's own win)
    torch: s.torch || 'cuda',
    imported: s.imported || null,
    showLauncher: s.showLauncher !== false,
  };
}
export function setSettings(patch) {
  const keep = ['modelsRoot', 'modelsLayout', 'outputsRoot', 'installRoot', 'runtimesRoot', 'runtime', 'hfHome', 'env', 'torch', 'imported', 'showLauncher'];
  const s = readJson(file('settings.json'), {});
  if (typeof patch.env === 'string') patch = { ...patch, env: runtime.parseEnv(patch.env) };
  for (const k of keep) if (patch[k] !== undefined) s[k] = patch[k] === '' && k !== 'env' ? undefined : patch[k];
  if (s.torch && !['cuda', 'cpu'].includes(s.torch)) throw new Error('torch must be cuda or cpu');
  if (s.runtime && !runtime.SOURCES.includes(s.runtime)) throw new Error('runtime must be violifuse or system');
  writeJson(file('settings.json'), s);
  events.emit('changed');
  return getSettings();
}

// ---------- instances ----------
const ops = new Map();   // app id -> what is being done to it right now
const loadInstances = () => readJson(file('instances.json'), []);
export const loadInstancesSync = loadInstances;
const saveInstances = (l) => { writeJson(file('instances.json'), l); events.emit('changed'); };
const loadRuntime = () => readJson(file('runtime.json'), {});
const saveRuntime = (r) => writeJson(file('runtime.json'), r);
function instance(id) { const i = loadInstances().find((x) => x.id === id); if (!i) throw new Error(`no instance "${id}"`); return i; }
function newId(base, { root } = {}) {
  const taken = new Set(loadInstances().map((i) => i.id));
  const slug = String(base).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'app';
  // with a root, also skip names whose folder is already there (an earlier install that failed part-way keeps its folder for its log)
  const used = (id) => taken.has(id) || (root && exists(path.join(root, id)) && fs.readdirSync(path.join(root, id)).length > 0);
  let id = slug; for (let n = 2; used(id); n++) id = `${slug}-${n}`;
  return id;
}
export async function listInstances() {
  const rt = loadRuntime();
  const recipes = loadRecipes();
  return Promise.all(loadInstances().map(async (i) => { const d = desktopOf(i); return { ...i, canLink: !!recipes[i.recipe]?.models?.links, op: ops.get(i.id) || null,
    comfyDesktop: d ? { name: d.name, version: d.comfyVersion?.baseTag || d.comfyVersionTag || d.version || null, canOpen: !!desktop.exe() } : null, ...(await status(i.id, { inst: i, rt })) }; }));
}

// ---------- logs and processes ----------
export const logFile = (id) => file('logs', `${id}.log`);
function log(id, line) {
  fs.mkdirSync(path.dirname(logFile(id)), { recursive: true });
  fs.appendFileSync(logFile(id), line.endsWith('\n') ? line : line + '\n');
  events.emit('log', id, line);
}
export function tail(id, lines = 200) {
  try { return fs.readFileSync(logFile(id), 'utf8').split(/\r?\n/).slice(-lines).join('\n'); } catch { return ''; }
}
export function tools() {
  const ver = (cmd) => { const r = spawnSync(cmd, ['--version'], { encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim().split('\n')[0] : null; };
  return { git: ver('git'), uv: ver('uv') };
}
export function pythonOf(dir) {
  const rel = WIN ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  for (const v of [path.join(dir, '.venv'), path.join(dir, 'venv'), path.join(path.dirname(dir), '.venv'), path.join(path.dirname(dir), 'venv')]) {
    const p = path.join(v, ...rel);
    if (exists(p)) return p;
  }
  const embedded = path.join(path.dirname(dir), 'python_embeded', 'python.exe');
  return exists(embedded) ? embedded : null;
}
function pidAlive(pid) { return ports.pidAlive(pid); }
function httpOk(url, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => { res.resume(); resolve(res.statusCode < 500); });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}
/** The process listening on 127.0.0.1:port, or null. */
export function pidOnPort(port) {
  if (WIN) {
    const r = spawnSync('netstat', ['-ano', '-p', 'TCP'], { encoding: 'utf8', windowsHide: true });
    for (const line of (r.stdout || '').split(/\r?\n/)) {
      const m = line.trim().split(/\s+/);
      if (m[3] === 'LISTENING' && /:(\d+)$/.exec(m[1])?.[1] === String(port)) return Number(m[4]);
    }
    return null;
  }
  const r = spawnSync('lsof', ['-t', `-iTCP:${port}`, '-sTCP:LISTEN'], { encoding: 'utf8' });
  return Number((r.stdout || '').trim().split('\n')[0]) || null;
}
function killTree(pid) {
  if (WIN) spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-pid, 'SIGTERM'); } catch { try { process.kill(pid, 'SIGTERM'); } catch { /* already gone */ } } }
}

// ---------- runtimes and the sealed environment ----------
const sourceOf = (inst, s = getSettings()) => inst?.runtime || s.runtime;
const venvDir = (py) => (py ? path.dirname(path.dirname(py)) : null);
/** Variables for the Hub's own uv and git calls on this app (installing, fixing): the chosen runtimes, nothing from the shell. */
function toolEnv(inst, s = getSettings()) { return runtime.uvEnv(sourceOf(inst, s), s.runtimesRoot); }
/** The environment the app process itself starts with. */
export function envFor(inst, port, s = getSettings()) {
  const r = recipe(inst.recipe);
  const src = sourceOf(inst, s);
  const dn = r.runtime === 'dotnet' ? runtime.findDotnet(src, s.runtimesRoot) : null;
  const env = runtime.appEnv({ venv: venvDir(inst.python), source: src, root: s.runtimesRoot, hfHome: s.hfHome, globalEnv: s.env, ownEnv: inst.env,
    extraPath: dn && dn !== 'dotnet' ? [path.dirname(dn)] : [] });
  for (const [k, v] of Object.entries(r.launch?.env || {})) if (!(inst.env && k in inst.env)) env[k] = String(v).replace('{port}', String(port));
  if (dn && dn !== 'dotnet') env.DOTNET_ROOT = path.dirname(dn);
  return env;
}
/** What the runtimes folder holds, and the choice in force. */
export function runtimeInfo({ sizes = false } = {}) {   // sizes walks the package cache: only on request
  const s = getSettings();
  return { source: s.runtime, root: s.runtimesRoot, hfHome: s.hfHome, paths: runtime.paths(s.runtimesRoot), sizes: sizes ? runtime.sizes(s.runtimesRoot) : null, dotnet: runtime.findDotnet(s.runtime, s.runtimesRoot) };
}

// ---------- shared models and outputs ----------
const posix = (p) => p.replace(/\\/g, '/');
export function comfyModelsYaml(inst, s = getSettings()) {
  const table = FOLDER_MAP[s.modelsLayout] || FOLDER_MAP.stability;
  const lines = ['violifuse:', `  base_path: ${posix(s.modelsRoot)}`];
  for (const [key, names] of Object.entries(table)) {
    const found = isDir(s.modelsRoot) ? names.filter((n) => isDir(path.join(s.modelsRoot, n))) : names;
    if (!found.length) continue;
    lines.push(`  ${key}: |`, ...found.map((n) => `    ${n}`));
  }
  const f = file('models', `${inst.id}.yaml`);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, lines.join('\n') + '\n');
  return f;
}
function modelFlags(r, s) {
  const out = [];
  const table = FOLDER_MAP[s.modelsLayout] || FOLDER_MAP.stability;
  for (const [key, flag] of Object.entries(r.models.flags || {})) {
    const dir = (table[key] || []).map((n) => path.join(s.modelsRoot, n)).find(isDir);
    if (dir) out.push(flag, dir);
  }
  return out;
}
/** Apps that read their folders from their own settings file: set the model folders and/or the pictures folder in it. */
function configFolders(inst, r, s, { models, outputs }) {
  const table = FOLDER_MAP[s.modelsLayout] || FOLDER_MAP.stability;
  const vals = {};
  if (models && r.models?.mode === 'config') {
    if (r.models.root) vals[r.models.root] = posix(s.modelsRoot);
    for (const [key, setting] of Object.entries(r.models.keys || {})) {
      const names = (table[key] || []).filter((n) => isDir(path.join(s.modelsRoot, n)));
      if (!names.length) continue;
      vals[setting] = r.models.value === 'name' ? names.join(';') : posix(path.join(s.modelsRoot, names[0]));
    }
    Object.assign(vals, Object.fromEntries(Object.entries(r.config.set || {}).map(([k, v]) => [k, v === '{today}' ? new Date().toISOString().slice(0, 10) : v])));
  }
  if (outputs && r.outputs?.mode === 'config') vals[r.outputs.key] = posix(outputs);
  if (!Object.keys(vals).length) return;
  const f = writeConfig(inst.dir, r.config, vals);
  log(inst.id, `settings: ${Object.keys(vals).join(', ')} written to ${f}`);
}
function linkOutputs(inst, r, target) {
  const own = path.join(inst.dir, r.outputs.folder);
  if (exists(own) && fs.readdirSync(own).length) { log(inst.id, `outputs: ${own} already has files, left in place`); return; }
  if (exists(own)) fs.rmdirSync(own);
  fs.symlinkSync(target, own, 'junction');
  log(inst.id, `outputs: ${own} now points at ${target}`);
}
const desktopOf = (inst) => (inst.recipe === 'comfyui' ? desktop.match(inst.dir) : null);
export function launchArgs(inst, port, s = getSettings()) {
  const r = recipe(inst.recipe);
  const d = desktopOf(inst);
  const synced = !!(d && inst.syncArgs);   // synced: the Hub's list of options is Desktop's list, so Desktop's own copy is not added a second time
  const args = d ? [r.launch.entry, ...desktop.launch(d, { flags: !synced }).args, '--port', String(port)] : [r.launch.entry, ...r.launch.args.map((a) => a.replace('{port}', String(port)))];
  if (inst.torch === 'cpu') args.push(...(r.launch.cpu_args || []));
  let viaConfig = false;
  if (inst.shared?.models) {
    if (inst.shared.method === 'link' && r.models?.links) share.applyLinks(inst, r, s, (m) => log(inst.id, m));   // folders point at the shared ones; no settings needed
    else if (r.models?.mode === 'comfy-yaml') args.push(r.models.flag, comfyModelsYaml(inst, s));
    else if (r.models?.mode === 'flags') args.push(...modelFlags(r, s));
    else if (r.models?.mode === 'config') viaConfig = true;
  }
  let outTarget = null;
  if (inst.shared?.outputs && r.outputs?.mode && r.outputs.mode !== 'none') {
    outTarget = path.join(s.outputsRoot, inst.id);
    fs.mkdirSync(outTarget, { recursive: true });
    if (r.outputs.mode === 'flag') args.push(r.outputs.flag, outTarget);
    if (r.outputs.mode === 'junction') linkOutputs(inst, r, outTarget);
  }
  if (viaConfig || (outTarget && r.outputs.mode === 'config')) configFolders(inst, r, s, { models: viaConfig, outputs: r.outputs?.mode === 'config' ? outTarget : null });
  return [...args, ...flagLib.withoutPort(inst.extraArgs || []).args];
}

// ---------- install, adopt ----------
/**
 * Install a package: its code at the pinned version (or, for pip-only packages, an empty folder), the repositories it expects inside it,
 * then its own environment (Python) or its build (.NET). `dir` is where it goes (default <installRoot>/<id>); `runtime` overrides the
 * Hub-wide choice of Python and package cache for this app. A failed install leaves its folder for the log to explain, and is not listed.
 */
export async function install(recipeId, { dir, name, torch, runtime: src } = {}) {
  const r = recipe(recipeId);
  if (r.status === 'unsupported') throw new Error(`${r.name} cannot be installed yet: ${r.notes || 'unsupported'}`);
  const s = getSettings();
  if (src && !runtime.SOURCES.includes(src)) throw new Error('runtime must be violifuse or system');
  const id = newId(name || r.id, { root: dir ? null : s.installRoot });
  dir = path.resolve(dir || path.join(s.installRoot, id));
  if (exists(dir) && fs.readdirSync(dir).length) throw new Error(`${dir} is not empty; pick an empty folder or use Adopt`);
  const t = tools();
  if (!t.git) throw new Error('git was not found');
  if (!t.uv && r.runtime !== 'dotnet') throw new Error('uv was not found');
  torch = torch || s.torch;
  fs.rmSync(logFile(id), { force: true });
  const inst = { id, recipe: r.id, name: name || r.name, dir, python: null, ref: r.ref || null, torch, adopted: false, ...(src && src !== s.runtime ? { runtime: src } : {}),
    shared: { models: (r.models?.mode || 'none') !== 'none', outputs: (r.outputs?.mode || 'none') !== 'none' }, installedAt: new Date().toISOString() };
  const source = sourceOf(inst, s);
  log(id, `install ${r.name} ${r.ref || '(from pip)'} into ${dir} (${torch}; runtimes: ${source === 'system' ? 'this computer' : s.runtimesRoot})`);
  if (ops.has(id)) throw new Error('already installing');
  ops.set(id, 'install');
  try {
    const c = { inst, r, say: (l) => log(id, l), run: (cmd, args, o = {}) => life.runCapture(cmd, args, { cwd: o.cwd || dir, timeout: o.timeout || 60 * 60 * 1000, env: toolEnv(inst, s), onLine: (l) => log(id, l) }) };
    if (r.pipOnly) fs.mkdirSync(dir, { recursive: true });
    else await life.cloneAt(c, { repo: r.repo, ref: r.ref, dir, submodules: r.submodules });
    if (r.runtime === 'dotnet') c.dotnet = source === 'system' ? runtime.findDotnet('system') : await runtime.ensureDotnet(s.runtimesRoot, r.dotnet, { say: c.say });
    if (!c.dotnet && r.runtime === 'dotnet') throw new Error(`.NET ${r.dotnet} SDK was not found on this computer`);
    await life.prepare(c);
    saveInstances([...loadInstances(), inst]);
    log(id, `installed: ${inst.name}`);
    return inst;
  } finally { ops.delete(id); events.emit('changed'); }
}
export function detectRecipe(dir) {
  // Several recipes can match one folder (SD.Next has everything AUTOMATIC1111 has, and more): take the one that asked for the most files.
  const hits = Object.values(loadRecipes()).filter((r) => r.detect?.files?.length && r.detect.files.every((f) => exists(path.join(dir, f))));
  return hits.sort((x, y) => y.detect.files.length - x.detect.files.length)[0] || null;
}
/** Installs found on this computer that are not in the list yet. Read-only. */
export function scan() {
  const known = new Set(loadInstances().map((i) => path.resolve(i.dir).toLowerCase()));
  const found = [];
  const add = (dir, source, name) => {
    dir = path.resolve(dir);
    if (!isDir(dir) || known.has(dir.toLowerCase()) || found.some((f) => f.dir.toLowerCase() === dir.toLowerCase())) return;
    const r = detectRecipe(dir);
    if (r) found.push({ dir, source, name, recipe: r.id, recipeName: r.name, python: pythonOf(dir) });
  };
  try {
    for (const lib of detectStabilityMatrix(currentEnv())) for (const p of lib.packages) add(p.dir, 'Stability Matrix', p.name);
  } catch { /* no library */ }
  const desk = readJson(path.join(process.env.APPDATA || '', 'Comfy Desktop', 'installations.json'), []);
  for (const d of Array.isArray(desk) ? desk : []) {
    if (!d?.installPath) continue;
    add(path.join(d.installPath, 'ComfyUI'), 'Comfy Desktop', d.name);
    add(d.installPath, 'Comfy Desktop', d.name);
  }
  return found;
}
export function adopt(dir, { name, recipe: wanted } = {}) {
  dir = path.resolve(dir);
  // the person picked the app themselves ("find and migrate"): its own files only have to be there
  const r = wanted && matches(recipe(wanted), dir) ? recipe(wanted) : detectRecipe(dir);
  if (!r) throw new Error(`${dir} does not look like any package the Hub knows`);
  if (loadInstances().some((i) => path.resolve(i.dir).toLowerCase() === dir.toLowerCase())) throw new Error('already in the list');
  const py = pythonOf(path.join(dir, r.subdir || ''));
  if (!py && r.runtime !== 'dotnet') throw new Error(`no Python environment found next to ${dir}`);
  const inst = { id: newId(name || path.basename(dir)), recipe: r.id, name: name || path.basename(dir), dir, python: py, adopted: true,
    torch: 'cuda', shared: { models: false, outputs: false }, installedAt: new Date().toISOString() };
  const dk = r.id === 'comfyui' ? desktop.match(dir) : null;
  if (dk) { inst.syncArgs = true; inst.extraArgs = desktop.flags(dk); }   // connected to Comfy Desktop: same launch options as there
  saveInstances([...loadInstances(), inst]);
  return inst;
}
export function update(id, patch) {
  const list = loadInstances();
  const i = list.find((x) => x.id === id);
  if (!i) throw new Error(`no instance "${id}"`);
  if (patch.name) i.name = String(patch.name);
  if (patch.shared) {
    const method = patch.shared.method ?? i.shared?.method ?? 'config';
    if (!['config', 'link'].includes(method)) throw new Error('method must be config or link');
    if (method === 'link' && !recipe(i.recipe).models?.links) throw new Error(`${recipe(i.recipe).name} has no verified folder layout for links yet; use settings`);
    i.shared = { models: !!patch.shared.models, outputs: !!patch.shared.outputs, method };
  }
  if (Array.isArray(patch.extraArgs)) i.extraArgs = patch.extraArgs.map(String);
  if (patch.env !== undefined) { const e = typeof patch.env === 'string' ? runtime.parseEnv(patch.env) : patch.env || {}; if (Object.keys(e).length) i.env = e; else delete i.env; }
  if (patch.runtime !== undefined) { if (patch.runtime && !runtime.SOURCES.includes(patch.runtime)) throw new Error('runtime must be violifuse or system'); if (patch.runtime) i.runtime = patch.runtime; else delete i.runtime; }
  if (patch.torch) i.torch = patch.torch === 'cpu' ? 'cpu' : 'cuda';
  if (patch.pythonVersion !== undefined) { if (patch.pythonVersion && !/^3\.\d{1,2}$/.test(patch.pythonVersion)) throw new Error('a Python version looks like 3.12'); if (patch.pythonVersion) i.pythonVersion = patch.pythonVersion; else delete i.pythonVersion; }
  saveInstances(list);
  return i;
}
// ---------- launch options as buttons, kept the same as Comfy Desktop's ----------
function flagState(id, note) {
  const inst = instance(id), groups = flagLib.groupsFor(inst.recipe), d = desktopOf(inst);
  const args = (inst.extraArgs || []).map(String);
  const v = flagLib.view(args, groups);
  let deskInfo = null;
  if (d) {
    const theirs = desktop.flags(d);
    deskInfo = { name: d.name, synced: !!inst.syncArgs, theirs: theirs.join(' '), inSync: !!inst.syncArgs && flagLib.sameArgs(theirs, flagLib.withoutPort(args).args), open: desktop.appOpen() };
  }
  return { id, recipe: inst.recipe, hasButtons: !!groups, groups: v.groups, other: v.other, args: args.join(' '), desktop: deskInfo, note: note || null };
}
/** Save a new list of options for the app, and send it to Comfy Desktop too when this install is synced with it. */
function setFlags(id, args) {
  const inst = instance(id), d = desktopOf(inst);
  const clean = flagLib.withoutPort(args.map(String)).args;
  update(id, { extraArgs: clean });
  if (d && inst.syncArgs) {
    try { desktop.writeFlags(d, clean); } catch (e) { return flagState(id, `Saved here. ${e.message}. Press "Send to Comfy Desktop" when it is closed.`); }
  }
  return flagState(id);
}
export const flagsGet = (id) => flagState(id);
export const flagsPick = (id, group, index) => { const inst = instance(id); return setFlags(id, flagLib.pick(inst.extraArgs || [], flagLib.groupsFor(inst.recipe), group, Number(index))); };
export const flagsDrop = (id, text) => { const inst = instance(id); return setFlags(id, flagLib.dropOther(inst.extraArgs || [], null, String(text))); };
export const flagsAdd = (id, text) => setFlags(id, flagLib.add(instance(id).extraArgs || [], flagLib.parseCustom(text)));
export const flagsClear = (id) => setFlags(id, []);
/** 'pull': take Comfy Desktop's options and keep both the same from now on. 'push': send ours to it. 'stop': stop keeping them the same. */
export function flagsSync(id, how) {
  const inst = instance(id), d = desktopOf(inst);
  if (!d) throw new Error('this app is not an install of Comfy Desktop');
  const list = loadInstances(), i = list.find((x) => x.id === id);
  if (how === 'stop') { i.syncArgs = false; saveInstances(list); return flagState(id); }
  if (how === 'pull') { i.extraArgs = desktop.flags(d); i.syncArgs = true; saveInstances(list); return flagState(id); }
  if (how === 'push') {
    const clean = flagLib.withoutPort(i.extraArgs || []).args;
    desktop.writeFlags(d, clean);
    i.syncArgs = true; saveInstances(list);
    return flagState(id, 'Sent. Comfy Desktop will start it with these options.');
  }
  throw new Error('pull, push or stop');
}
/** Comfy Desktop's installs and whether each is in the Hub's list. */
export function desktopInstalls() {
  const mine = loadInstances().map((i) => path.resolve(i.dir).toLowerCase());
  return desktop.installs().map((d) => {
    const dir = [path.join(d.installPath, 'ComfyUI'), d.installPath].find((p) => isDir(p) && detectRecipe(p)?.id === 'comfyui') || null;
    return { id: d.id, name: d.name, dir, version: d.comfyVersion?.baseTag || d.comfyVersionTag || d.version || null, options: desktop.flags(d).join(' '), connected: !!dir && mine.includes(path.resolve(dir).toLowerCase()), found: !!dir };
  });
}
/** Bring every Comfy Desktop install that is not in the list into it, with Desktop's launch options. */
export function desktopConnect(ids) {
  const out = [];
  for (const d of desktopInstalls()) {
    if (d.connected || !d.dir || (ids && !ids.includes(d.id))) continue;
    try { out.push(adopt(d.dir, { name: d.name, recipe: 'comfyui' })); } catch (e) { out.push({ name: d.name, error: e.message }); }
  }
  return out;
}

export function forget(id) {
  if (loadRuntime()[id]) throw new Error('stop it first');
  saveInstances(loadInstances().filter((i) => i.id !== id));
}

// ---------- start, stop, status ----------
export async function status(id, { inst, rt } = {}) {
  inst = inst || instance(id);
  rt = rt || loadRuntime();
  const r = rt[id];
  if (!r) {
    // an install that belongs to Comfy Desktop may have been started there (or by hand): it counts if the process on its port is that install's
    const d = desktopOf(inst);
    const port = d && desktop.launch(d).port;
    const pid = port && pidOnPort(port);
    if (!pid || !desktop.owns(d, pid)) return { running: false, ready: false };
    return { running: true, ready: await httpOk(`http://127.0.0.1:${port}/system_stats`), external: true, port, pid, url: `http://127.0.0.1:${port}` };
  }
  if (!pidAlive(r.pid)) {
    // a launcher can hand over to another process; what counts is the process on our port
    const other = r.port && pidOnPort(r.port);
    if (!other) return { running: false, ready: false };
    r.pid = other;
    saveRuntime(rt);
  }
  const launch = recipe(inst.recipe).launch || {};
  if (launch.health === null) return { running: true, ready: true, desktop: true, pid: r.pid, startedAt: r.startedAt };   // a window of its own, not a web page
  const health = launch.health || '/';
  const url = `http://127.0.0.1:${r.port}`;
  return { running: true, ready: await httpOk(url + health), port: r.port, pid: r.pid, url, startedAt: r.startedAt };
}
export async function start(id, { wait = true } = {}) {
  const inst = instance(id);
  const r = recipe(inst.recipe);
  if (!r.launch) throw new Error(`${r.name} has no launch recipe yet`);
  const now = await status(id, { inst });
  if (now.running) return now;
  const s = getSettings();
  let exe = inst.python;
  if (r.runtime === 'dotnet') { exe = runtime.findDotnet(sourceOf(inst, s), s.runtimesRoot); if (!exe) throw new Error(`.NET was not found for ${inst.name}; reinstall it`); }
  else if (!inst.python || !exists(inst.python)) throw new Error(`Python not found for ${inst.name}`);
  const d = desktopOf(inst);
  const own = d && desktop.launch(d).port;   // a Comfy Desktop install keeps its own port
  if (own && pidOnPort(own)) throw new Error(`port ${own} (the one ${inst.name} uses in Comfy Desktop) is taken by another program`);
  const lease = own ? { port: own } : await ports.acquire({ id: `violifuse:${id}`, kind: r.id === 'comfyui' ? 'comfyui' : 'app', policy: 'sticky', meta: { name: inst.name, dir: inst.dir } });
  const args = launchArgs(inst, lease.port, s);
  log(id, `> ${exe} ${args.join(' ')}`);
  fs.mkdirSync(path.dirname(logFile(id)), { recursive: true });
  const out = fs.openSync(logFile(id), 'a');
  const child = spawn(exe, args, { cwd: life.appDir(inst, r), detached: true, windowsHide: true, stdio: ['ignore', out, out], env: envFor(inst, lease.port, s) });
  fs.closeSync(out);
  child.unref();
  const rt = loadRuntime();
  rt[id] = { pid: child.pid, port: lease.port, startedAt: new Date().toISOString() };
  saveRuntime(rt);
  events.emit('changed');
  return wait ? waitReady(id) : status(id);
}
export async function waitReady(id, seconds) {
  const inst = instance(id);
  const limit = Date.now() + 1000 * (seconds || recipe(inst.recipe).launch?.ready_seconds || 240);
  for (;;) {
    const s = await status(id, { inst });
    if (s.ready) { events.emit('changed'); return s; }
    if (!s.running) { await stop(id); throw new Error(`${inst.name} stopped while starting. Last lines:\n${tail(id, 15)}`); }
    if (Date.now() > limit) throw new Error(`${inst.name} did not answer on port ${s.port} in time; it is still running, see the log`);
    await new Promise((res) => setTimeout(res, 1500));
  }
}
export async function stop(id) {
  const rt = loadRuntime();
  const r = rt[id];
  if (!r) {   // started outside the Hub: only the exact process proven to be this install's
    const now = await status(id);
    if (now.external) { killTree(now.pid); desktop.forgetOwner(now.pid); log(id, `stopped (pid ${now.pid}, port ${now.port}, started outside the Hub)`); events.emit('changed'); }
    return;
  }
  if (r && pidAlive(r.pid)) { killTree(r.pid); log(id, `stopped (pid ${r.pid}, port ${r.port})`); }
  // only a process on our leased port that still answers like this app counts as ours
  const left = r && pidOnPort(r.port);
  const health = left && recipe(instance(id).recipe).launch?.health;
  if (left && health && (await httpOk(`http://127.0.0.1:${r.port}${health}`))) { killTree(left); log(id, `stopped (pid ${left} on port ${r.port})`); }
  delete rt[id];
  saveRuntime(rt);
  await ports.release(`violifuse:${id}`).catch(() => {});
  events.emit('changed');
}

// ---------- downloads: files that arrived from the Hub's browser or the Chrome/Firefox extension ----------
const loadDownloads = () => readJson(file('downloads.json'), []);
/** File one finished download into the model folders and remember it. `info.dirs` limits where the source may be (extension path). */
export async function ingestFile(info) {
  const r = await ingest.accept(info, { modelsRoot: getSettings().modelsRoot, dirs: info.dirs });
  const rec = { id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`, ...r, source: info.dirs ? 'extension' : 'browser' };
  writeJson(file('downloads.json'), [rec, ...loadDownloads()].slice(0, 100));
  events.emit('downloads');
  return rec;
}
export function listDownloads() { return loadDownloads(); }
/** Move a file the Hub was unsure about (or got wrong) to the folder the user picks. */
export function sortDownload(id, folder) {
  const list = loadDownloads();
  const rec = list.find((d) => d.id === id);
  if (!rec) throw new Error('that download is not in the list');
  if (!/^[A-Za-z0-9]+(\/[A-Za-z0-9]+)?$/.test(folder)) throw new Error('not a model folder');
  if (!exists(rec.dest)) throw new Error('the file is no longer where it was put');
  rec.dest = ingest.place(rec.dest, getSettings().modelsRoot, folder, rec.name);
  rec.folder = folder; rec.name = path.basename(rec.dest); rec.how = 'chosen'; rec.label = `moved to ${folder}`;
  writeJson(file('downloads.json'), list);
  events.emit('downloads');
  return rec;
}
export { INCOMING };

// ---------- sharing: links, bring-over, pictures ----------
function instAndRecipe(id) { const inst = instance(id); return [inst, recipe(inst.recipe)]; }
/** Per model folder: linked, ready, has-files, no-shared-folder or wrong-link. */
export function modelLinks(id) { const [i, r] = instAndRecipe(id); return share.linkStatus(i, r, getSettings()); }
/** Act on an app's links now (not only at start). what: link | undo | bring. Refused while the app runs. */
export async function shareAction(id, what) {
  const [i, r] = instAndRecipe(id);
  if ((await status(id, { inst: i })).running) throw new Error('stop the app first');
  if (!r.models?.links) throw new Error(`${r.name} has no verified folder layout for links yet`);
  const say = (m) => log(id, m); const s = getSettings();
  const out = what === 'undo' ? { removed: share.removeLinks(i, r, say) }
    : what === 'bring' ? share.bringModelsOver(i, r, s, say)
    : what === 'link' ? { rows: share.applyLinks(i, r, s, say) } : null;
  if (!out) throw new Error('what must be link, undo or bring');
  events.emit('changed');
  return out;
}
/** Bring the pictures an app already made into the shared pictures folder (only for apps whose folder is a link target, same drive). */
export async function bringPicturesOver(id) {
  const [i, r] = instAndRecipe(id);
  if ((await status(id, { inst: i })).running) throw new Error('stop the app first');
  if (r.outputs?.mode !== 'junction') throw new Error(`${r.name} writes pictures where the shared folder tells it to; nothing to bring over`);
  const own = path.join(i.dir, r.outputs.folder);
  if (fs.lstatSync(own, { throwIfNoEntry: false })?.isSymbolicLink()) return { moved: 0 };
  const target = path.join(getSettings().outputsRoot, i.id);
  const moved = share.moveContents(own, target).length;
  log(id, `outputs: moved ${moved} item(s) from ${own} into ${target}`);
  events.emit('changed');
  return { moved };
}
export function pictureSources() { return share.pictureSources({ instances: loadInstances(), recipes: loadRecipes(), settings: getSettings() }); }
export function recentPictures(dirs, limit) { return share.recentPictures(dirs, limit); }

// ---------- looking after an app: version, scan, fix, update, rebuild, reinstall, copy, backup ----------
const backupRoot = () => file('backups');
const saveInst = (inst) => saveInstances(loadInstances().map((x) => (x.id === inst.id ? { ...x, ...inst } : x)));
function ctxFor(id, { quiet = false } = {}) {
  const inst = { ...instance(id) }; const r = recipe(inst.recipe); const s = getSettings();
  return { inst, r, say: (l) => log(id, l), keepEnv: !!desktopOf(inst), dotnet: r.runtime === 'dotnet' ? runtime.findDotnet(sourceOf(inst, s), s.runtimesRoot) : null,
    run: (cmd, args, o = {}) => life.runCapture(cmd, args, { cwd: o.cwd || inst.dir, timeout: o.timeout, env: toolEnv(inst, s), onLine: quiet ? undefined : (l) => log(id, l) }) };
}
const DESKTOPS = new Set(['update', 'rebuild environment', 'delete and reinstall', 'copy']);
async function withOp(id, name, fn, { stopped = false } = {}) {
  if (DESKTOPS.has(name) && desktopOf(instance(id))) throw new Error("Comfy Desktop looks after this install's version and environment. Do this in Comfy Desktop; the package manager and terminal work here.");
  if (ops.has(id)) throw new Error(`${instance(id).name} is busy: ${ops.get(id)}`);
  if (stopped && (await status(id)).running) throw new Error('Stop the app first.');
  const t = tools(); if (!t.uv) throw new Error('uv was not found'); if (!t.git) throw new Error('git was not found');
  ops.set(id, name); events.emit('changed'); log(id, `== ${name}`);
  try { const out = await fn(); log(id, `== ${name}: done`); return out; }
  catch (e) { log(id, `== ${name}: FAILED: ${e.message}`); throw e; }
  finally { ops.delete(id); versions.delete(id); events.emit('changed'); }
}
const versions = new Map();
/** Version of the app's code and its Python. Cached for a minute (it runs git). */
export async function appVersion(id) {
  const hit = versions.get(id);
  if (hit && Date.now() - hit.at < 60000) return hit.v;
  const v = await life.versionOf(ctxFor(id, { quiet: true }));
  const c = ctxFor(id, { quiet: true }); if (c.r.runtime === 'dotnet') v.dotnet = '.NET ' + (c.dotnet ? c.r.dotnet : 'not found');   // a .NET app has no Python
  versions.set(id, { at: Date.now(), v });
  return v;
}
export const appScan = (id) => withOp(id, 'scan', () => life.scan(ctxFor(id, { quiet: true })));
export const appFix = (id) => withOp(id, 'fix errors', async () => { const c = ctxFor(id); const r = await life.fix(c); saveInst({ id, python: c.inst.python }); return r; }, { stopped: true });
export const appUpdate = (id) => withOp(id, 'update', async () => { const c = ctxFor(id); const r = await life.update(c); if (r.updated) saveInst({ id, ref: undefined }); return r; }, { stopped: true });
export const appRebuild = (id) => withOp(id, 'rebuild environment', async () => { const c = ctxFor(id); const r = await life.rebuildEnv(c); saveInst({ id, python: c.inst.python }); return r; }, { stopped: true });
export const appReinstall = (id) => withOp(id, 'delete and reinstall', async () => {
  const c = ctxFor(id);
  share.removeLinks(c.inst, c.r, (l) => log(id, l));                                       // links come off as links first
  try { const o = c.r.outputs; const own = o?.mode === 'junction' && path.join(c.inst.dir, o.folder); if (own && fs.lstatSync(own, { throwIfNoEntry: false })?.isSymbolicLink()) fs.rmdirSync(own); } catch { /* nothing */ }
  const r = await life.reinstallApp(c, { backupRoot: backupRoot() }); saveInst({ id, python: c.inst.python }); return r;
}, { stopped: true });
export const appBackup = (id) => withOp(id, 'backup', () => life.backupApp(ctxFor(id), { root: backupRoot() }));
export function appBackups(id) { return life.backupsOf(backupRoot(), id); }
/** Copy an installed app as a new one (a "version"): code, custom nodes and settings are copied, weights and pictures stay shared, and it gets its own environment. */
export const appCopy = (id, { name, ref, root, share } = {}) => withOp(id, 'copy', async () => {
  if (ref && !/^[A-Za-z0-9][\w./-]{0,79}$/.test(ref)) throw new Error('A version is a tag, branch or commit name, such as v0.42.5.');
  const c = ctxFor(id); const s = getSettings();
  const nid = newId(name || `${c.inst.name} copy`);
  const nn = { ...c.inst, id: nid, name: name || `${c.inst.name} (copy)`, dir: path.resolve(path.join(root || s.installRoot, nid)), adopted: false, ...(share ? { shared: { models: true, outputs: true } } : {}), copiedFrom: id,
    versionLabel: ref || undefined, installedAt: new Date().toISOString(), python: null };
  delete nn.extraArgs;
  log(id, `copying into ${nn.dir}`);
  const r = await life.copyApp(c, { newInst: nn, ref });
  saveInstances([...loadInstances(), nn]);
  return { instance: nn, note: r.note };
});
/** Update uv, Git or Node.js. Python is left alone: each app has its own. */
export async function updateTool(id) {
  const winget = (pkg) => life.runCapture('winget', ['upgrade', '-e', '--id', pkg, '--silent', '--accept-package-agreements', '--accept-source-agreements'], { timeout: 15 * 60 * 1000 });
  const last = (r) => r.out.split(/\r?\n/).filter(Boolean).slice(-1)[0] || '';
  if (id === 'uv') { const r = await life.runCapture('uv', ['self', 'update'], { timeout: 120000 }); if (r.code === 0) return { ok: true, message: last(r) }; const w = await winget('astral-sh.uv'); return { ok: w.code === 0 || /no (available|newer)/i.test(w.out), message: last(w) || last(r) }; }
  if (id === 'git') { const w = await winget('Git.Git'); return { ok: w.code === 0 || /no (available|newer)/i.test(w.out), message: last(w) }; }
  if (id === 'node') { const w = await winget('OpenJS.NodeJS.LTS'); return { ok: w.code === 0 || /no (available|newer)/i.test(w.out), message: last(w) }; }
  throw new Error('only uv, Git and Node.js are updated from here');
}


// ---------- packages, terminal, download cache, Comfy Desktop ----------
export const packageList = (id) => packages.list(ctxFor(id, { quiet: true }));
export const packageOutdated = (id) => packages.outdated(ctxFor(id, { quiet: true }));
export const packageInstall = (id, specs, o) => withOp(id, 'install packages', () => packages.install(ctxFor(id), specs, o), { stopped: true });
export const packageUninstall = (id, name) => withOp(id, 'remove a package', () => packages.uninstall(ctxFor(id), name), { stopped: true });

const npmCtx = (id, o) => { const c = ctxFor(id, o); return { ...c, appDir: life.appDir(c.inst, c.r) }; };
export const npmProjects = (id) => npmPkgs.projects(npmCtx(id, { quiet: true }).appDir);
export const npmList = (id, project) => npmPkgs.list(npmCtx(id, { quiet: true }), project);
export const npmOutdated = (id, project) => npmPkgs.outdated(npmCtx(id, { quiet: true }), project);
export const npmInstall = (id, project, specs) => withOp(id, 'install packages', () => npmPkgs.install(npmCtx(id), project, specs), { stopped: true });
export const npmUninstall = (id, project, name) => withOp(id, 'remove a package', () => npmPkgs.uninstall(npmCtx(id), project, name), { stopped: true });

// ---------- disks, and "I already have this app" ----------
export const disks = () => listDisks();
export function locate(recipeId, picked) {
  const known = new Set(loadInstances().map((i) => path.resolve(i.dir).toLowerCase()));
  const r = recipe(recipeId);
  return locateIn(r, picked, { desktopInstalls: desktop.installs() })
    .map((dir) => ({ dir, added: known.has(path.resolve(dir).toLowerCase()), python: r.runtime === 'dotnet' || !!pythonOf(path.join(dir, r.subdir || '')) }));
}
/** Use it where it is, or also copy it onto a Hub disk (code, add-ons and settings; models and pictures stay where they are). */
export async function migrate(recipeId, dir, { copy = false, root } = {}) {
  const inst = adopt(dir, { recipe: recipeId });
  if (!copy) return { instance: inst };
  const done = await appCopy(inst.id, { name: `${inst.name} (Hub)`, root, share: true });
  return { instance: done.instance, original: inst, note: done.note };
}

// ---------- the Hub agent ----------
const brainDir = () => file('brain');
export function agentBrain() { const b = agentCore.loadBrain(brainDir()); return b && { builtAt: b.builtAt, apps: b.docs.length, missing: b.missing }; }
export async function agentBuild() {
  await agentCore.buildBrain({ dir: brainDir(), recipes: loadRecipes(), apps: loadInstances().map((i) => ({ recipe: i.recipe, dir: life.appDir(i, recipe(i.recipe)) })), hubReadme: path.join(here, '..', 'README.md') });
  return agentBrain();
}
/** What the agent is told about one app: versions, what a scan finds, the main packages and the end of its log. */
export async function agentReport(id) {
  const inst = instance(id); const r = recipe(inst.recipe); const st = await status(id);
  const lines = [`App: ${inst.name} (${r.name}) at ${inst.dir}`, `Version ${inst.ref || 'unknown'}, torch ${inst.torch}, running: ${!!st.running}, adopted: ${!!inst.adopted}`, `System: ${os.type()} ${os.release()}, RAM ${Math.round(os.totalmem() / 1e9)} GB`];
  const gpu = await life.runCapture('nvidia-smi', ['--query-gpu=name,memory.total,memory.used,driver_version', '--format=csv,noheader'], { timeout: 15000 });
  lines.push(`GPU: ${gpu.code === 0 ? gpu.out.trim() : 'nvidia-smi not available'}`);
  try { const s = await life.scan(ctxFor(id, { quiet: true }), { network: false }); lines.push(`Python ${s.version?.python || 'not working'}`, ...(s.issues.length ? s.issues.map((i) => `Scan: ${i.what}`) : ['Scan: no problems found'])); } catch (e) { lines.push(`Scan failed: ${e.message}`); }
  try { const main = /^(torch|torchvision|torchaudio|numpy|transformers|diffusers|gradio|xformers|accelerate|onnxruntime.*|bitsandbytes)$/i; lines.push(`Packages: ${(await packageList(id)).filter((p) => main.test(p.name)).map((p) => `${p.name} ${p.version}`).join(', ')}`); } catch { /* no environment */ }
  lines.push('Last log lines:', String(tail(id, 60)).slice(-6000));
  return agentCore.redact(lines.join('\n'));
}
export async function agentAsk({ question, history, app, withReport, llm, settings }) {
  if (!agentCore.loadBrain(brainDir())) await agentBuild();
  const inst = app ? instance(app) : null;
  return agentCore.ask({ question, history, brain: agentCore.loadBrain(brainDir()), app: inst?.recipe, report: inst && withReport ? await agentReport(app) : null, llm, settings });
}

/** The app's sealed environment for a shell. `pip` always means this app's packages: an environment built without pip gets a stand-in. */
export function shellFor(id) {
  const inst = instance(id); const r = recipe(inst.recipe); const env = envFor(inst, 0);
  const bin = inst.python && path.dirname(inst.python);
  if (bin && !exists(path.join(bin, WIN ? 'pip.exe' : 'pip'))) {
    const dir = file('shims'); fs.mkdirSync(dir, { recursive: true });
    if (WIN) fs.writeFileSync(path.join(dir, 'pip.cmd'), '@uv pip %*\r\n'); else fs.writeFileSync(path.join(dir, 'pip'), '#!/bin/sh\nexec uv pip "$@"\n', { mode: 0o755 });
    const key = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') || 'PATH';
    env[key] = [bin, dir, env[key]].join(path.delimiter);
  }
  return { cwd: life.appDir(inst, r), env };
}
export function termOpen(id) { terminal.open(id, { ...shellFor(id), onData: (t) => events.emit('term', id, t) }); }
export const termSend = (id, line) => terminal.send(id, line);
export const termClose = (id) => terminal.close(id);
export const termWindow = (id) => terminal.external(shellFor(id));
export const closeTerminals = () => terminal.closeAll();

/** Empty the Hub's shared download cache (apps keep working: their files are hard links). The computer's own cache is left alone. */
export async function clearCache() {
  if (ops.size) throw new Error('wait until the running installs and updates finish');
  const x = await life.runCapture('uv', ['cache', 'clean'], { env: runtime.uvEnv('violifuse', getSettings().runtimesRoot), timeout: 10 * 60 * 1000 });
  if (x.code !== 0) throw new Error(x.out || 'could not clear the cache');
  return x.out.split(/\r?\n/).filter(Boolean).slice(-1)[0] || 'cleared';
}
export const comfyDesktopApp = () => desktop.appState();
let desktopBusy = false;
export async function comfyDesktopManage(action) {
  if (desktopBusy) throw new Error('Comfy Desktop is already being installed');
  desktopBusy = true;
  try { return await desktop.manageApp(action); } finally { desktopBusy = false; }
}
export function openComfyDesktop() {
  const f = desktop.exe();
  if (!f) throw new Error('Comfy Desktop is not installed on this computer');
  const child = spawn(f, [], { detached: true, stdio: 'ignore' }); child.on('error', () => {}); child.unref();
}

// ---------- Pinokio apps: converted once into a recipe of our own, then installed like any other ----------
/** Read a Pinokio app's repository and write a recipe for it into <data>/recipes. Returns { recipe } or { problems } (nothing written). */
export async function pinokioConvert(url) {
  const res = await pinokio.convertRepo(url, { workDir: file('pinokio-sources') });
  if (!res.recipe) return res;
  const bad = checkRecipe(res.recipe);
  if (bad.length) return { problems: bad };
  const have = loadRecipes()[res.recipe.id];
  if (have && !have.local) return { problems: [`${res.recipe.id} is already a built-in package`] };
  writeJson(path.join(userRecipesDir(), `${res.recipe.id}.json`), res.recipe);
  events.emit('changed');
  return res;
}
/** Drop a converted recipe (installed copies of it keep their folders but can no longer be started until it is converted again). */
export function pinokioRemove(id) {
  const f = path.join(userRecipesDir(), `${id}.json`);
  if (!/^pinokio-[a-z0-9-]+$/.test(id) || !exists(f)) throw new Error('not a converted Pinokio app');
  fs.rmSync(f); events.emit('changed');
}

// ---------- launch window (engine/readiness.mjs) ----------
const ready = createReadiness({
  tools: [
    { id: 'git', label: 'Git', cmd: 'git', url: 'https://git-scm.com/download/win', why: 'needed to install and update apps' },
    { id: 'uv', label: 'uv (Python and packages)', cmd: 'uv', url: 'https://docs.astral.sh/uv/getting-started/installation/', why: 'gives every app its own Python' },
  ],
  python: { version: '3.12' },
  folders: [{ id: 'models', label: 'Model folder', get: () => getSettings().modelsRoot }, { id: 'pictures', label: 'Pictures folder', get: () => getSettings().outputsRoot }],
  apps: () => loadInstances(),
  updates: async () => {
    const inst = loadInstances();
    if (!tools().git) return { state: 'warn', detail: 'needs Git to look' };
    if (!inst.length) return { state: 'ok', detail: 'no apps to check' };
    const res = await Promise.all(inst.map(async (i) => { try { return { name: i.name, ...(await life.checkUpdate(ctxFor(i.id, { quiet: true }))) }; } catch { return { name: i.name, available: null }; } }));
    const newer = res.filter((r) => r.available); const unknown = res.filter((r) => r.available === null).length;
    return newer.length ? { state: 'warn', detail: `newer version of ${newer.map((r) => r.name).join(', ')}; update under Dependencies` }
      : { state: 'ok', detail: unknown ? `up to date (${unknown} could not be checked)` : 'every app is up to date' };
  },
});
export const readiness = () => ready.readiness();
export const readinessUpdates = () => ready.updates();
export const readinessFix = (what) => ready.fix(what);
