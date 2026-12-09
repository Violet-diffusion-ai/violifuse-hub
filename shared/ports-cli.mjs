#!/usr/bin/env node
// node shared/ports-cli.mjs acquire --id idea-lab [--kind app] [--policy random|sticky] [--meta '{"k":1}']
//                                release --id idea-lab | list [--kind comfyui] | find-comfy
//                                session-save --key <instance> --json '{"workflow":"x.json"}' | session-last --key <instance>
// Prints JSON. A process that acquires a port should keep running: the lease is tied to the process id of the caller
// (override with --pid when the launcher starts the real process afterwards), and is dropped when that process is gone.
import { acquire, release, list, findComfy, saveSession, lastSession } from './ports.mjs';

const argv = process.argv.slice(2);
const cmd = argv[0];
const arg = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d; };
const out = (v) => console.log(JSON.stringify(v, null, 2));

try {
  if (cmd === 'acquire') out(await acquire({ id: arg('--id'), kind: arg('--kind', 'app'), policy: arg('--policy', 'random'), pid: arg('--pid') ? Number(arg('--pid')) : process.ppid || process.pid, meta: JSON.parse(arg('--meta', '{}')) }));
  else if (cmd === 'release') out({ released: await release(arg('--id'), arg('--pid') ? Number(arg('--pid')) : undefined) });
  else if (cmd === 'list') out(await list(arg('--kind')));
  else if (cmd === 'find-comfy') out(await findComfy());
  else if (cmd === 'session-save') out({ saved: saveSession(arg('--key'), JSON.parse(arg('--json', '{}'))) });
  else if (cmd === 'session-last') out(lastSession(arg('--key')));
  else { console.log('usage: ports-cli.mjs acquire|release|list|find-comfy|session-save|session-last (see the header)'); process.exit(cmd ? 2 : 0); }
} catch (e) {
  console.error(e instanceof Error ? e.message : String(e));
  process.exit(1);
}
