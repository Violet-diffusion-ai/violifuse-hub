// Standard launch-window checks for any app (engine side, Node ESM). Describe what the app needs; get back the calls the
// launch window uses. Copy into an app with kit/launcher/apply.mjs. Docs: docs/LAUNCHER.md.
//
//   const r = createReadiness({
//     tools:   [{ id: 'git', label: 'Git', cmd: 'git', url: 'https://git-scm.com/download/win', why: 'installs and updates apps' }],
//     python:  { version: '3.12' },                       // omit if the app has no Python; needs a tool with id 'uv'
//     folders: [{ id: 'models', label: 'Model folder', get: () => settings.modelsRoot }],
//     apps:    () => [{ name: 'ComfyUI' }],               // optional: an "Installed apps" row
//     updates: async () => ({ state: 'ok', detail: '...' }),   // optional: the slow row
//   });
//   r.readiness()  -> rows [{ id, label, state: ok|warn|missing, detail, fix?: { label, url? , name? } }]
//   r.updates()    -> one row (or null)       r.fix(name) -> runs 'folders' or 'python'; anything else is refused
// A fix with `url` is opened by the window (never installed silently); a fix with `name` is run by fix(name).
import fs from 'node:fs';
import os from 'node:os';
import { spawn, spawnSync } from 'node:child_process';

const isDir = (d) => { try { return fs.statSync(d).isDirectory(); } catch { return false; } };
const ver = (cmd, args) => { const r = spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true }); return r.status === 0 ? r.stdout.trim().split('\n')[0] : null; };

export function createReadiness({ tools = [], python, folders = [], apps, updates } = {}) {
  const have = new Set();
  return {
    async readiness() {
      const rows = []; have.clear();
      for (const t of tools) {
        const v = ver(t.cmd, t.args || ['--version']); if (v) have.add(t.id);
        rows.push({ id: t.id, label: t.label, state: v ? 'ok' : 'missing', detail: v || t.why || 'not found', fix: v || !t.url ? null : { label: 'Get it', url: t.url } });
      }
      if (python) {
        const hasUv = have.has('uv'); const r = hasUv ? spawnSync('uv', ['python', 'find', python.version], { encoding: 'utf8', windowsHide: true }) : null;
        const ok = r?.status === 0;
        rows.push({ id: 'python', label: `Python ${python.version}`, state: ok ? 'ok' : hasUv ? 'warn' : 'missing',
          detail: ok ? r.stdout.trim().split('\n')[0].replace(os.homedir(), '~') : hasUv ? 'not installed yet; most apps use it' : 'needs uv first', fix: ok || !hasUv ? null : { label: `Install Python ${python.version}`, name: 'python' } });
      }
      for (const f of folders) {
        const p = f.get(); const ok = isDir(p);
        rows.push({ id: f.id, label: f.label, state: ok ? 'ok' : 'warn', detail: p + (ok ? '' : ' (will be created)'), fix: ok ? null : { label: 'Create it', name: 'folders' } });
      }
      if (apps) {
        const a = apps();
        rows.push({ id: 'apps', label: 'Installed apps', state: a.length ? 'ok' : 'warn', detail: a.length ? `${a.length}: ${a.slice(0, 4).map((i) => i.name).join(', ')}${a.length > 4 ? '…' : ''}` : 'none yet' });
      }
      return rows;
    },
    async updates() { return updates ? updates() : null; },
    async fix(name) {
      if (name === 'folders') { for (const f of folders) fs.mkdirSync(f.get(), { recursive: true }); return { ok: true }; }
      if (name === 'python' && python) {
        const out = await new Promise((res) => {
          const p = spawn('uv', ['python', 'install', python.version], { cwd: os.homedir(), windowsHide: true }); let b = '';
          p.stdout.on('data', (d) => (b += d)); p.stderr.on('data', (d) => (b += d));
          p.on('error', (e) => res({ code: 1, b: e.message })); p.on('close', (code) => res({ code, b }));
        });
        if (out.code !== 0) throw new Error(`uv python install failed: ${out.b.split(/\r?\n/).filter(Boolean).slice(-1)[0] || out.code}`);
        return { ok: true };
      }
      throw new Error('nothing to run for that');
    },
  };
}
