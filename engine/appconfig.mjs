// Writing an app's own settings file, for apps that take their model and picture folders from a file instead of a launch flag
// (Fooocus: config.txt, JSON; SwarmUI: Data/Settings.fds). Only the keys we set change; everything else the app or the user put there stays.
import fs from 'node:fs';
import path from 'node:path';

/** Read a FreneticDataSyntax file (SwarmUI) into a nested object. Comments are dropped; SwarmUI writes them back itself. */
export function parseFds(text) {
  const root = {}; const stack = [{ indent: -1, obj: root }];
  for (const raw of String(text).split(/\r?\n/)) {
    if (!raw.trim() || raw.trim().startsWith('#')) continue;
    const indent = raw.length - raw.trimStart().length;
    const line = raw.trim();
    const m = /^([^:]+):\s?(.*)$/.exec(line); if (!m) continue;
    while (stack.length > 1 && stack[stack.length - 1].indent >= indent) stack.pop();
    const parent = stack[stack.length - 1].obj;
    if (m[2] === '') { parent[m[1]] = parent[m[1]] && typeof parent[m[1]] === 'object' ? parent[m[1]] : {}; stack.push({ indent, obj: parent[m[1]] }); }
    else parent[m[1]] = m[2];
  }
  return root;
}
export function formatFds(obj, depth = 0) {
  const pad = '    '.repeat(depth); let out = '';
  for (const [k, v] of Object.entries(obj)) {
    if (v && typeof v === 'object') out += `${pad}${k}:\n${formatFds(v, depth + 1)}`;
    else out += `${pad}${k}: ${v}\n`;
  }
  return out;
}
function setPath(obj, dotted, value) {
  const parts = dotted.split('.'); let o = obj;
  for (const p of parts.slice(0, -1)) { if (!o[p] || typeof o[p] !== 'object') o[p] = {}; o = o[p]; }
  o[parts[parts.length - 1]] = value;
}

/** Set `values` ({ 'Paths.ModelRoot': 'F:/x', path_outputs: 'D:/y' }) in the app's settings file, creating it if needed. Returns the file. */
export function writeConfig(dir, { format, file }, values) {
  const f = path.join(dir, file);
  const rel = path.relative(dir, f); if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('settings file outside the app folder');
  let data = {};
  if (fs.existsSync(f)) {
    const text = fs.readFileSync(f, 'utf8');
    if (format === 'json') { try { data = JSON.parse(text); } catch { throw new Error(`${file} is not valid JSON; fix or delete it`); } }
    else if (format === 'fds') data = parseFds(text);
  }
  for (const [k, v] of Object.entries(values)) setPath(data, k, v);
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f, format === 'json' ? JSON.stringify(data, null, 4) + '\n' : formatFds(data));
  return f;
}
