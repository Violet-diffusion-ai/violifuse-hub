import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { parseScript, convertFolder, evalTemplateExpr, pipArgs, splitCommand } from './pinokio.mjs';

const app = (files) => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'vfh-pk-')); for (const [n, t] of Object.entries(files)) { fs.mkdirSync(path.dirname(path.join(d, n)), { recursive: true }); fs.writeFileSync(path.join(d, n), t); } return d; };
const TORCH = `module.exports = { run: [
  { "when": "{{gpu === 'nvidia' && platform === 'win32'}}", "method": "shell.run", "params": { "venv": "{{args && args.venv ? args.venv : null}}", "path": "{{args && args.path ? args.path : '.'}}",
    "message": "uv pip install torch==2.7.0 torchvision==0.22.0 {{args && args.xformers ? 'xformers==0.0.30' : ''}} --index-url https://download.pytorch.org/whl/cu128 --force-reinstall --no-deps" }, "next": null },
  { "when": "{{platform === 'darwin' && arch === 'arm64'}}", "method": "shell.run", "params": { "message": "uv pip install torch" }, "next": null },
  { "when": "{{platform === 'win32' && gpu !== 'nvidia'}}", "method": "shell.run", "params": { "message": "uv pip install torch==2.7.0 --index-url https://download.pytorch.org/whl/cpu" } }
] }`;
const PINOKIO = 'const path = require("path")\nmodule.exports = { version: "3.7", title: "Image Thing", description: "Makes images.", icon: "icon.png", menu: async (kernel, info) => { return [] } }';

test('reads object literals, comments, templates and code values without running anything', () => {
  const s = parseScript(`// top\nconst x = "demo.py"\nmodule.exports = async (kernel) => {\n const port = await kernel.port()\n return { daemon: true, /* c */ run: [{ method: "shell.run", params: { message: [\`python \${x} --port \${port}\`] }, on: [{ event: "/http:\\/\\/\\\\S+/", done: true }] }], menu: info.x() } }`);
  assert.equal(s.value.daemon, true);
  assert.deepEqual(s.value.run[0].params.message[0], { tpl: 'python ${x} --port ${port}' });
  assert.equal(s.consts.x, 'demo.py'); assert.equal(s.portVar, 'port');
  assert.ok(s.value.menu.expr);
});

test('templates: only platform, arch, gpu, args and port; anything else refused', () => {
  const m = { platform: 'win32', gpu: 'nvidia' };
  assert.equal(evalTemplateExpr("platform === 'win32' && gpu === 'nvidia'", m), true);
  assert.equal(evalTemplateExpr("args && args.model ? args.model : 'base'", m), 'base');
  assert.equal(evalTemplateExpr('port', m), '{port}');
  assert.throws(() => evalTemplateExpr('process.exit()', m), /not understood/);
  assert.throws(() => evalTemplateExpr("require('fs')", m), /not understood/);
  assert.throws(() => evalTemplateExpr('input.event[0]', m), /not understood/);
});

test('pip arguments are checked; shell syntax is refused', () => {
  assert.deepEqual(pipArgs(['-r', 'requirements.txt', '--no-cache-dir']), ['-r', 'requirements.txt']);
  assert.throws(() => pipArgs(['-r', '../../etc/x']), /not allowed/);
  assert.throws(() => pipArgs(['--index-url', 'http://plain']), /https/);
  assert.throws(() => pipArgs(['--target', 'C:\\Windows']), /not supported/);
  assert.throws(() => splitCommand('pip install x && del /s C:\\'), /shell syntax/);
  assert.deepEqual(splitCommand('uv pip install "pydantic>=2.0,<2.11.0"'), ['uv', 'pip', 'install', 'pydantic>=2.0,<2.11.0']);
});

test('converts an app whose code is in the Pinokio repository', () => {
  const d = app({
    'pinokio.js': PINOKIO, 'torch.js': TORCH, 'app/app.py': '', 'app/requirements.txt': 'gradio\n',
    'install.js': 'module.exports = { requires: { bundle: "ai" }, run: [ { method: "shell.run", params: { venv: "env", path: "app", message: ["uv pip install -r requirements.txt"] } }, { method: "script.start", params: { uri: "torch.js", params: { venv: "env", path: "app" } } }, { method: "input", params: { title: "done" } } ] }',
    'start.js': 'module.exports = { daemon: true, run: [ { method: "shell.run", params: { venv: "env", path: "app", env: { A: "1", M: "{{args && args.m ? args.m : \'base\'}}" }, message: ["python app.py --port {{port}}"] } }, { method: "local.set", params: { url: "{{input.event[0]}}" } } ] }',
  });
  const { recipe, problems } = convertFolder(d, { repo: 'https://github.com/x/thing.pinokio', ref: 'a'.repeat(40) });
  assert.equal(problems, undefined);
  assert.equal(recipe.name, 'Image Thing');
  assert.equal(recipe.subdir, 'app');
  assert.deepEqual(recipe.install, [{ pip: ['-r', 'requirements.txt'], cwd: 'app' }]);
  assert.deepEqual(recipe.torch.cuda, [['torch==2.7.0', 'torchvision==0.22.0', '--index-url', 'https://download.pytorch.org/whl/cu128', '--force-reinstall', '--no-deps']]);
  assert.deepEqual(recipe.torch.cpu, [['torch==2.7.0', '--index-url', 'https://download.pytorch.org/whl/cpu']]);
  assert.equal(recipe.torchAfter, true);
  assert.deepEqual(recipe.launch.args, ['--port', '{port}']);
  assert.deepEqual(recipe.launch.env, { A: '1', M: 'base' });
});

test('converts a cloned app with files copied into it; gradio port by environment', () => {
  const d = app({
    'pinokio.js': PINOKIO, 'torch.js': TORCH, 'extra.py': '',
    'install.js': 'module.exports = { run: [ { method: "shell.run", params: { message: ["git clone https://github.com/someone/App app"] } }, { method: "fs.copy", params: { src: "extra.py", dest: "app/demo/extra.py" } }, { method: "shell.run", params: { venv: "env", path: "app", message: ["uv pip install gradio devicetorch", "uv pip install -r requirements.txt"] } } ] }',
    'start.js': 'module.exports = { run: [ { method: "shell.run", params: { venv: "../env", path: "app/demo", message: ["python extra.py"] } } ] }',
  });
  const { recipe, problems } = convertFolder(d, { repo: 'https://github.com/x/app-pinokio', ref: 'b'.repeat(40) });
  assert.equal(problems, undefined);
  assert.deepEqual(recipe.clones, [{ repo: 'https://github.com/someone/App', ref: null, dest: 'app' }]);
  assert.deepEqual(recipe.copies, [{ from: 'extra.py', to: 'app/demo/extra.py' }]);
  assert.equal(recipe.subdir, 'app/demo');
  assert.deepEqual(recipe.install.map((s) => s.cwd), ['app', 'app']);
  assert.equal(recipe.launch.env.GRADIO_SERVER_PORT, '{port}');
});

test('anything not understood refuses the whole app, with reasons', () => {
  const d = app({
    'install.js': 'module.exports = { run: [ { method: "shell.run", params: { message: ["npm install", "conda install ffmpeg"] } }, { method: "hf.download", params: {} } ] }',
    'start.js': 'module.exports = { run: [ { method: "shell.run", params: { message: ["node server.js"] } } ] }',
  });
  const { recipe, problems } = convertFolder(d, { repo: 'https://github.com/x/y', ref: 'c'.repeat(40) });
  assert.equal(recipe, undefined);
  assert.ok(problems.some((p) => /npm/.test(p)));
  assert.ok(problems.some((p) => /conda/.test(p)));
  assert.ok(problems.some((p) => /hf\.download/.test(p)));
  assert.ok(problems.some((p) => /node/.test(p)));
});
