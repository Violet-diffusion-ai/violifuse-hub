// Disks, find-and-migrate, npm and the Hub agent. Nothing here installs, copies or goes online.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { disks } from './disks.mjs';
import { locate } from './locate.mjs';
import * as npm from './npm.mjs';
import * as agent from './agent.mjs';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vf-more-'));
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
const put = (text, ...p) => { const f = path.join(tmp, ...p); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, text); return f; };
const recipe = { id: 'x', detect: { files: ['launch.py', 'modules'] } };

test('disks lists only drives that answer, with a folder to install into', () => {
  const d = disks({ platform: 'win32', statfs: (r) => { if (!r.startsWith('E')) throw new Error('empty'); return { blocks: 100, bavail: 40, bsize: 1e9 }; } });
  assert.equal(d.length, 1);
  assert.deepEqual([d[0].free, d[0].total], [40e9, 100e9]);
  assert.match(d[0].folder, /^E:\\Violifuse\\Packages$/);
});

test('an install is found from a folder above it, from its program file, or from inside it', () => {
  put('', 'portable', 'App_windows', 'App', 'launch.py');
  put('', 'portable', 'App_windows', 'App', 'modules', 'a.py');
  const app = path.join(tmp, 'portable', 'App_windows', 'App');
  const exe = put('', 'portable', 'App_windows', 'run.exe');
  assert.deepEqual(locate(recipe, path.join(tmp, 'portable')), [app]);
  assert.deepEqual(locate(recipe, exe), [app]);
  assert.deepEqual(locate(recipe, path.join(app, 'modules')), [app]);
  assert.deepEqual(locate({ id: 'y', detect: { files: ['nothing.py'] } }, path.join(tmp, 'portable')), []);
});

test('npm: projects, the installed versions, and no options smuggled in', async () => {
  const dir = path.join(tmp, 'web');
  put(JSON.stringify({ dependencies: { left: '^1.0.0', gone: '2' } }), 'web', 'ui', 'package.json');
  put(JSON.stringify({ version: '1.2.0' }), 'web', 'ui', 'node_modules', 'left', 'package.json');
  const ctx = { appDir: dir, find: () => ({ node: 'node', cli: 'npm-cli.js' }), run: async () => ({ code: 1, out: '{"left":{"latest":"2.0.0"}}' }) };
  assert.deepEqual(npm.projects(dir), ['ui']);
  assert.deepEqual(npm.list(ctx, 'ui').map((p) => [p.name, p.version]), [['gone', null], ['left', '1.2.0']]);
  assert.deepEqual(await npm.outdated(ctx, 'ui'), { left: '2.0.0' });
  await assert.rejects(npm.install(ctx, 'ui', '--global thing'), /not a package/);
  await assert.rejects(npm.install(ctx, '..', 'left'), /no package.json/);
});

test('agent: brain from read-me files, the right passage, no secrets in the report', async () => {
  put('# Install\nIf torch fails with CUDA out of memory use --lowvram.', 'apps', 'one', 'README.md');
  const rec = (id) => ({ id, name: id.toUpperCase(), repo: `https://github.com/a/${id}`, status: 'tested' });
  const brain = await agent.buildBrain({ dir: path.join(tmp, 'brain'), recipes: { one: rec('one'), two: rec('two') },
    apps: [{ recipe: 'one', dir: path.join(tmp, 'apps', 'one') }], fetcher: async (u) => { assert.match(u, /a\/two/); return { ok: false }; } });
  assert.deepEqual(brain.missing, ['TWO']);
  assert.equal(agent.search(brain, 'CUDA out of memory')[0].app, 'one');
  const home = os.homedir();
  const fake = ['sk', 'abcdefghijk'].join('-');
  const clean = agent.redact(`HF_TOKEN=abcdef123456 key ${fake} at ${home}`);
  assert.doesNotMatch(clean, /abcdef/);
  assert.ok(!clean.includes(home));
  let sent;
  const llm = { chat: async (m) => { sent = m; return 'Use --lowvram.'; } };
  const r = await agent.ask({ question: 'torch out of memory', brain, report: 'log: password=hunter2222', llm, settings: {} });
  assert.deepEqual([r.answer, r.sources[0]], ['Use --lowvram.', 'ONE']);
  assert.doesNotMatch(sent.at(-1).content, /hunter2222/);
});
