// The disks an app can be installed on, with their free space.
import fs from 'node:fs';
import path from 'node:path';

export function disks({ platform = process.platform, statfs = fs.statfsSync, readdir = fs.readdirSync } = {}) {
  let roots;
  if (platform === 'win32') roots = [...'CDEFGHIJKLMNOPQRSTUVWXYZ'].map((l) => `${l}:\\`);
  else {
    roots = ['/'];
    const under = (d) => { try { return readdir(d).map((n) => path.posix.join(d, n)); } catch { return []; } };
    roots.push(...under('/mnt'), ...under('/media').flatMap(under));
  }
  const out = [];
  for (const root of roots) {
    try {
      const s = statfs(root);
      if (!s.blocks || s.bavail * s.bsize < 1e9) continue;   // full or read-only discs are no place to install
      out.push({ root, free: s.bavail * s.bsize, total: s.blocks * s.bsize, folder: (platform === 'win32' ? path.win32 : path.posix).join(root, 'Violifuse', 'Packages') });
    } catch { /* no disk in that drive */ }
  }
  return out;
}
