// The package manager of one app: what is in its own environment, and add, upgrade or remove packages there. Everything goes through uv,
// pointed at that app's Python, so nothing outside the app can change.
import { torchSteps } from './lifecycle.mjs';

const NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// a requirement ("torch==2.1", "numpy>=1,<2", "invokeai[cuda]") or an https / git+https address; never something that starts like an option
const SPEC = /^(?:[A-Za-z0-9][A-Za-z0-9._-]*(?:\[[A-Za-z0-9,._-]+\])?(?:(?:==|>=|<=|~=|!=|<|>)[A-Za-z0-9.*+!_-]+(?:,(?:==|>=|<=|~=|!=|<|>)[A-Za-z0-9.*+!_-]+)*)?|(?:git\+)?https:\/\/\S+)$/;
const TORCH = ['torch', 'torchvision', 'torchaudio'];

const need = (ctx) => { if (!ctx.inst.python) throw new Error(`${ctx.inst.name} has no Python environment of its own`); return ctx.inst.python; };
async function uv(ctx, args, timeout = 30 * 60 * 1000) {
  const x = await ctx.run('uv', ['pip', ...args, '--python', need(ctx)], { cwd: ctx.inst.dir, timeout });
  if (x.code !== 0) throw new Error(x.out.split(/\r?\n/).filter(Boolean).slice(-4).join('\n') || `uv pip ${args[0]} failed`);
  return x.out;
}
const json = (out) => { const l = out.split(/\r?\n/).find((s) => s.startsWith('[')); if (!l) throw new Error('could not read the package list'); return JSON.parse(l); };

export const list = async (ctx) => json(await uv(ctx, ['list', '--format', 'json'], 120000));
/** { name: newest version } for everything that has a newer one on the index. */
export const outdated = async (ctx) => Object.fromEntries(json(await uv(ctx, ['list', '--outdated', '--format', 'json'], 300000)).map((p) => [p.name, p.latest_version]));

/** PyTorch comes from its own index; upgrading it from PyPI would quietly swap in the CPU build. */
function indexFor(ctx, specs, indexUrl) {
  if (indexUrl) { if (!/^https:\/\/\S+$/.test(indexUrl)) throw new Error('the index address must start with https://'); return ['--index-url', indexUrl]; }
  if (!specs.every((s) => TORCH.includes(s.split(/[=<>~![]/)[0].toLowerCase()))) return [];
  const step = torchSteps(ctx.r, ctx.inst.torch).flat(); const at = step.indexOf('--index-url');
  return at >= 0 ? ['--index-url', step[at + 1]] : [];
}
export async function install(ctx, text, { indexUrl, upgrade = false } = {}) {
  const specs = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (!specs.length) throw new Error('name a package');
  const bad = specs.find((s) => !SPEC.test(s));
  if (bad) throw new Error(`"${bad}" is not a package name or version`);
  await uv(ctx, ['install', ...(upgrade ? ['--upgrade'] : []), ...specs, ...indexFor(ctx, specs, indexUrl)]);
}
export async function uninstall(ctx, name) {
  if (!NAME.test(name || '')) throw new Error('not a package name');
  await uv(ctx, ['uninstall', name]);
}
