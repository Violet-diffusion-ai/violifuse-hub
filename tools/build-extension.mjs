// node tools/build-extension.mjs   -> extension/dist/chrome, extension/dist/firefox (loadable folders) and a .zip of each.
// Same source for both browsers; only the manifest differs (Chrome wants a service worker, Firefox wants background scripts).
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'extension');
const src = path.join(root, 'src');
export function build() {
  const out = {};
  for (const target of ['chrome', 'firefox']) {
    const dir = path.join(root, 'dist', target);
    fs.rmSync(dir, { recursive: true, force: true });
    fs.cpSync(src, dir, { recursive: true });
    const manifest = JSON.parse(fs.readFileSync(path.join(root, `manifest.${target}.json`), 'utf8'));
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
    // every file the manifest names must exist, or the browser refuses it with a vague message
    const named = [manifest.action.default_popup, manifest.background.service_worker, ...(manifest.background.scripts || []), ...Object.values(manifest.icons)].filter(Boolean);
    for (const f of named) if (!fs.existsSync(path.join(dir, f))) throw new Error(`${target}: manifest names ${f} but it is not in the package`);
    const zip = path.join(root, 'dist', `violifuse-hub-sender-${target}.zip`);
    fs.rmSync(zip, { force: true });
    const tar = process.platform === 'win32' ? path.join(process.env.SystemRoot || 'C:\Windows', 'System32', 'tar.exe') : 'tar';   // Windows' own bsdtar; Git's GNU tar cannot write zips
    const r = spawnSync(tar, ['-a', '-c', '-f', zip, '-C', dir, '.'], { encoding: 'utf8' });   // bsdtar writes zip from the extension
    if (r.status !== 0) throw new Error(`could not zip ${target}: ${r.stderr}`);
    out[target] = { dir, zip };
  }
  return out;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(build());
