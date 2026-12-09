// "I already have it": from a folder or a program file the person picks, find the install of one app. Only reads.
import fs from 'node:fs';
import path from 'node:path';

const SKIP = new Set(['node_modules', '.git', '.venv', 'venv', 'models', 'Models', '__pycache__', 'site-packages', 'python_embeded', 'output', 'outputs']);
const exists = (p) => fs.existsSync(p);
export const matches = (recipe, dir) => !!recipe.detect?.files?.length && recipe.detect.files.every((f) => exists(path.join(dir, f)));

/** Folders that hold this app: the picked place, up to four levels inside it, or one of the two folders above it. */
export function locate(recipe, picked, { desktopInstalls = [], maxDirs = 4000 } = {}) {
  let start = path.resolve(picked);
  if (!exists(start)) throw new Error('that place does not exist');
  const isFile = fs.statSync(start).isFile();
  const name = path.basename(start).toLowerCase();
  if (isFile) start = path.dirname(start);
  if (isFile && name === 'comfy desktop.exe') return desktopInstalls.map((i) => path.join(i.installPath, 'ComfyUI')).filter((d) => matches(recipe, d));

  const found = [];
  const queue = [[start, 0]];
  for (let n = 0; queue.length && n < maxDirs; n++) {
    const [dir, depth] = queue.shift();
    if (matches(recipe, dir)) { found.push(dir); continue; }
    if (depth >= 4) continue;
    try { for (const e of fs.readdirSync(dir, { withFileTypes: true })) if (e.isDirectory() && !SKIP.has(e.name)) queue.push([path.join(dir, e.name), depth + 1]); } catch { /* no access */ }
  }
  if (!found.length) for (let d = path.dirname(start), i = 0; i < 2 && d !== path.dirname(d); i++, d = path.dirname(d)) if (matches(recipe, d)) { found.push(d); break; }
  return found.slice(0, 20);
}
