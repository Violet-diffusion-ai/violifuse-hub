#!/usr/bin/env node
// Violifuse Hub from a terminal. Same engine as the app.
//   node engine/cli.mjs recipes | tools | settings [key=value ...] | list | scan
//   node engine/cli.mjs install <recipe> [--dir D] [--name N] [--cpu]
//   node engine/cli.mjs adopt <dir> [--name N] | start <id> | stop <id> | status <id> | log <id> | forget <id>
import * as hub from './hub.mjs';

const [cmd, ...rest] = process.argv.slice(2);
const flag = (n) => { const i = rest.indexOf(`--${n}`); return i < 0 ? undefined : rest[i + 1]; };
const has = (n) => rest.includes(`--${n}`);
const show = (v) => console.log(typeof v === 'string' ? v : JSON.stringify(v, null, 2));
if (has('verbose')) hub.events.on('log', (id, line) => console.log(`[${id}] ${line}`));

const cmds = {
  recipes: () => Object.values(hub.loadRecipes()).map((r) => `${r.id.padEnd(14)} ${r.status.padEnd(11)} ${r.name} (${r.license})`).join('\n'),
  tools: () => hub.tools(),
  settings: () => (rest.length ? hub.setSettings(Object.fromEntries(rest.map((kv) => kv.split(/=(.*)/s).slice(0, 2)))) : hub.getSettings()),
  list: async () => (await hub.listInstances()).map((i) => `${i.id.padEnd(20)} ${i.recipe.padEnd(10)} ${i.running ? (i.ready ? `ready  ${i.url}` : 'starting') : 'stopped'}  ${i.dir}`).join('\n') || '(none)',
  scan: () => hub.scan(),
  install: () => hub.install(rest[0], { dir: flag('dir'), name: flag('name'), torch: has('cpu') ? 'cpu' : undefined }),
  adopt: () => hub.adopt(rest[0], { name: flag('name') }),
  start: () => hub.start(rest[0]),
  stop: () => hub.stop(rest[0]).then(() => 'stopped'),
  status: () => hub.status(rest[0]),
  log: () => hub.tail(rest[0], Number(flag('lines') || 60)),
  forget: () => { hub.forget(rest[0]); return 'forgotten (no files deleted)'; },
};
if (!cmds[cmd]) { console.log('commands: ' + Object.keys(cmds).join(', ')); process.exit(cmd ? 2 : 0); }
try { const v = await cmds[cmd](); if (v !== undefined) show(v); }
catch (e) { console.error(e.message); process.exit(1); }
