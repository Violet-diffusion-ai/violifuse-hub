// The Node side of an app's package manager: for apps that carry a web interface with its own package.json.
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const SKIP = new Set(['node_modules', '.venv', 'venv', '.git', 'models', 'custom_nodes', 'output', 'outputs', 'python_embeded']);
const SPEC = /^(?:@[a-z0-9~][a-z0-9._~-]*\/)?[a-z0-9~][a-z0-9._~-]*(?:@[\w.^~*-]+)?$/i;
const has = (d) => fs.existsSync(path.join(d, 'package.json'));

/** Folders of an app that have a package.json: itself, or one level in. Relative names, '.' for the app folder. */
export function projects(dir) {
  let subs = [];
  try { subs = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory() && !SKIP.has(e.name)).map((e) => e.name); } catch { return []; }
  return ['.', ...subs].filter((s) => has(path.join(dir, s)));
}
/** node and its npm script, run directly: npm.cmd would need a shell. */
export function findNpm() {
  const r = spawnSync(process.platform === 'win32' ? 'where' : 'which', ['node'], { encoding: 'utf8', windowsHide: true });
  const node = r.status === 0 ? r.stdout.split(/\r?\n/)[0].trim() : '';
  if (!node) throw new Error('Node.js is not installed (see Dependencies)');
  const cli = [path.join(path.dirname(node), 'node_modules', 'npm', 'bin', 'npm-cli.js'), path.join(path.dirname(node), '..', 'lib', 'node_modules', 'npm', 'bin', 'npm-cli.js')].find((f) => fs.existsSync(f));
  if (!cli) throw new Error('npm was not found next to Node.js');
  return { node, cli };
}
function folder(ctx, project) {
  const root = ctx.appDir;
  if (!projects(root).includes(project)) throw new Error('that folder has no package.json');
  return path.join(root, project);
}
async function npm(ctx, project, args, { timeout = 30 * 60 * 1000, anyCode = false } = {}) {
  const { node, cli } = (ctx.find || findNpm)();
  const x = await ctx.run(node, [cli, ...args], { cwd: folder(ctx, project), timeout });
  if (x.code !== 0 && !anyCode) throw new Error(x.out.split(/\r?\n/).filter(Boolean).slice(-4).join('\n') || `npm ${args[0]} failed`);
  return x.out;
}
const json = (out) => { try { return JSON.parse(out.slice(out.indexOf('{'), out.lastIndexOf('}') + 1)); } catch { return {}; } };

/** [{ name, wanted, version }] from package.json, with the installed version where there is one. */
export function list(ctx, project) {
  const dir = folder(ctx, project);
  const pkg = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8'));
  return Object.entries({ ...pkg.dependencies, ...pkg.devDependencies }).map(([name, wanted]) => {
    let version = null;
    try { version = JSON.parse(fs.readFileSync(path.join(dir, 'node_modules', name, 'package.json'), 'utf8')).version; } catch { /* not installed */ }
    return { name, wanted, version };
  }).sort((a, b) => a.name.localeCompare(b.name));
}
/** { name: newest version }. npm exits 1 when something is out of date. */
export const outdated = async (ctx, project) => Object.fromEntries(Object.entries(json(await npm(ctx, project, ['outdated', '--json'], { timeout: 300000, anyCode: true }))).map(([n, v]) => [n, v.latest]).filter(([, v]) => v));
/** No names: install what package.json asks for. */
export async function install(ctx, project, text) {
  const specs = String(text || '').trim().split(/\s+/).filter(Boolean);
  const bad = specs.find((s) => !SPEC.test(s));
  if (bad) throw new Error(`"${bad}" is not a package name or version`);
  await npm(ctx, project, ['install', '--no-audit', '--no-fund', ...specs]);
}
export async function uninstall(ctx, project, name) {
  if (!SPEC.test(name || '')) throw new Error('not a package name');
  await npm(ctx, project, ['uninstall', name]);
}
