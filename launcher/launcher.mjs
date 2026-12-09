// Starts Violifuse Hub from this source folder: installs what is missing (npm install on first run), then opens the window.
// The window itself opens on the launch check (Git, uv, Python, folders, updates). Run: npm run launch
import { existsSync } from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const electron = path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe');
if (!existsSync(electron)) {
  console.log('First run: installing the Hub dependencies (a few minutes)...');
  const r = spawnSync('npm', ['install', '--no-audit', '--no-fund'], { cwd: root, stdio: 'inherit', shell: true });
  if (r.status !== 0 || !existsSync(electron)) { console.error('Install failed.'); process.exit(1); }
}
const child = spawn(electron, ['.'], { cwd: root, detached: true, stdio: 'ignore' });
child.unref();
console.log('Violifuse Hub started.');
