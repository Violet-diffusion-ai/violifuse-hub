// A shell inside one app: its folder, its environment first on PATH. The Hub's own view is a plain shell over pipes (commands and their
// output; programs that need a real console, such as a prompt with arrow keys, belong in the window `external` opens).
import { spawn, spawnSync } from 'node:child_process';

const WIN = process.platform === 'win32';
const shells = new Map();   // id -> child

export const isOpen = (id) => shells.has(id);
export function open(id, { cwd, env, onData }) {
  if (shells.has(id)) return;
  const child = WIN ? spawn('cmd.exe', ['/Q', '/K', 'chcp 65001>nul'], { cwd, env: { ...env, PROMPT: '$P$G' }, windowsHide: true })
    : spawn('bash', ['--noprofile', '--norc'], { cwd, env, detached: true });
  const feed = (d) => onData(String(d));
  child.stdout.on('data', feed); child.stderr.on('data', feed);
  child.on('error', (e) => onData(`\n${e.message}\n`));
  child.on('close', () => { if (shells.get(id) === child) { shells.delete(id); onData('\n[shell closed]\n'); } });
  shells.set(id, child);
}
export function send(id, line) {
  const c = shells.get(id);
  if (!c) throw new Error('the terminal is not open');
  c.stdin.write(`${String(line).replace(/[\r\n]+/g, ' ')}\n`);
}
/** Kill the shell and whatever it is running (this is also "stop that command"). */
export function close(id) {
  const c = shells.get(id);
  if (!c) return;
  shells.delete(id);
  if (WIN) spawnSync('taskkill', ['/PID', String(c.pid), '/T', '/F'], { windowsHide: true });
  else { try { process.kill(-c.pid, 'SIGTERM'); } catch { c.kill(); } }
}
export const closeAll = () => [...shells.keys()].forEach(close);
/** A real console window of its own, with the same environment. */
export function external({ cwd, env }) {
  const child = WIN ? spawn('cmd.exe', ['/K'], { cwd, env, detached: true, stdio: 'ignore' })
    : spawn('x-terminal-emulator', [], { cwd, env, detached: true, stdio: 'ignore' });
  child.on('error', () => {});
  child.unref();
}
