// Ports and instances: the one tiny thing every VIOLINET app can use so many sessions, CLIs and installs never fight over a port.
// Zero dependencies (Node 22+). Spec and wiring: docs/PORTS-AND-INSTANCES.md.
//
//   acquire({ id, kind, policy })   lease a free port ('random' each open, or 'sticky': the same port for the same id when it is free)
//   release(id) / list(kind) / findComfy()   give it back, see who holds what, find running ComfyUI instances
//   saveSession(key, info) / lastSession(key)   remember the last session of an instance so the next open can restore it
//
// A lease is {id, kind, port, pid, since, meta}. A lease whose process is gone is dropped the next time anyone looks, so a crash never
// strands a port. The registry is one JSON file written atomically under a lock file; it lives in the user's own data folder, never
// in a repo.
import fs from 'node:fs';
import net from 'node:net';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';

export function dataDir() {
  if (process.env.VIOLINET_DATA_DIR) return process.env.VIOLINET_DATA_DIR;
  const base = process.env.LOCALAPPDATA || (process.platform === 'darwin' ? path.join(os.homedir(), 'Library', 'Application Support') : path.join(os.homedir(), '.local', 'share'));
  return path.join(base, 'VIOLINET');
}
const registryFile = () => process.env.VIOLINET_PORTS_FILE || path.join(dataDir(), 'ports.json');

export function pidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

export function isFree(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', () => resolve(false));
    s.once('listening', () => s.close(() => resolve(true)));
    s.listen(port, host);
  });
}
export function freePort(host = '127.0.0.1') {
  return new Promise((resolve, reject) => {
    const s = net.createServer();
    s.once('error', reject);
    s.listen(0, host, () => { const { port } = s.address(); s.close(() => resolve(port)); });
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function withLock(file, fn) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const lock = file + '.lock';
  const until = Date.now() + 3000;
  for (;;) {
    try { fs.closeSync(fs.openSync(lock, 'wx')); break; } catch (e) {
      if (e.code !== 'EEXIST') throw e;
      try { if (Date.now() - fs.statSync(lock).mtimeMs > 10000) fs.rmSync(lock, { force: true }); } catch { /* raced with another cleaner */ }
      if (Date.now() > until) throw new Error('ports registry is locked by another process');
      await sleep(15 + Math.random() * 25);
    }
  }
  try { return await fn(); } finally { fs.rmSync(lock, { force: true }); }
}
function readLeases(file) {
  try {
    const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    return (Array.isArray(j.leases) ? j.leases : []).filter((l) => l && pidAlive(l.pid));
  } catch { return []; }
}
function writeLeases(file, leases) {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify({ leases }, null, 2));
  fs.renameSync(tmp, file);
}

function hashId(id) { let h = 2166136261; for (const c of id) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; }

/**
 * Lease a port. `id` names the thing ("idea-lab", "comfyui:<install folder>") and is idempotent for a live process: asking again
 * returns the same lease. `policy` 'random' picks a new free port every open (ComfyUI instances); 'sticky' starts from a port derived
 * from the id and walks up until one is free, so a UI host keeps the same address (and its saved settings) whenever it can.
 */
export async function acquire({ id, kind = 'app', policy = 'random', range = [20000, 45000], pid = process.pid, meta = {} }) {
  if (!id) throw new Error('acquire needs an id');
  const file = registryFile();
  return withLock(file, async () => {
    const leases = readLeases(file);
    const mine = leases.find((l) => l.id === id && l.pid === pid);
    if (mine) return mine;
    const taken = new Set(leases.map((l) => l.port));
    const span = range[1] - range[0];
    let port = 0;
    for (let i = 0; i < 400 && !port; i++) {
      const cand = policy === 'sticky' ? range[0] + ((hashId(id) + i) % span) : range[0] + Math.floor(Math.random() * span);
      if (!taken.has(cand) && (await isFree(cand))) port = cand;
    }
    if (!port) port = await freePort();
    const lease = { id, kind, port, pid, since: new Date().toISOString(), meta };
    writeLeases(file, [...leases.filter((l) => l.id !== id), lease]);
    return lease;
  });
}
export async function release(id, pid) {
  const file = registryFile();
  return withLock(file, async () => {
    const before = readLeases(file);
    const after = before.filter((l) => !(l.id === id && (pid === undefined || l.pid === pid)));
    writeLeases(file, after);
    return before.length - after.length;
  });
}
export async function list(kind) {
  const file = registryFile();
  return withLock(file, async () => { const l = readLeases(file); writeLeases(file, l); return kind ? l.filter((x) => x.kind === kind) : l; });
}

function getJson(url, timeoutMs) {
  return new Promise((resolve) => {
    const req = http.get(url, { timeout: timeoutMs }, (res) => {
      let body = '';
      res.on('data', (c) => { body += c; if (body.length > 1e6) req.destroy(); });
      res.on('end', () => { try { resolve(res.statusCode === 200 ? JSON.parse(body) : null); } catch { resolve(null); } });
    });
    req.on('timeout', () => { req.destroy(); resolve(null); });
    req.on('error', () => resolve(null));
  });
}
/**
 * Running ComfyUI instances: every lease of kind 'comfyui' plus the usual ports, each confirmed by asking /system_stats.
 * Known ports: 8188 Desktop, 2424 CLI, 8288 VD Nodes, 3333 the owner's own, 4444 the 4080 PC's second ComfyUI (2026-12-01).
 * Nothing is assumed to be on 8188. Returns [{url, port, source, version, device, id?, pid?}].
 */
export async function findComfy({ probe = [8188, 2424, 8288, 3333, 4444, 8718, 8000], timeoutMs = 800, host = '127.0.0.1' } = {}) {
  const leased = await list('comfyui');
  const seen = new Map();
  for (const l of leased) seen.set(l.port, { port: l.port, source: 'lease', id: l.id, pid: l.pid });
  for (const p of probe) if (!seen.has(p)) seen.set(p, { port: p, source: 'probe' });
  const out = [];
  await Promise.all([...seen.values()].map(async (c) => {
    const stats = await getJson(`http://${host}:${c.port}/system_stats`, timeoutMs);
    if (stats && stats.system) out.push({ ...c, url: `http://${host}:${c.port}`, version: stats.system.comfyui_version || null, device: stats.devices?.[0]?.name || null });
  }));
  return out.sort((a, b) => a.port - b.port);
}

const sessionsDir = () => path.join(dataDir(), 'sessions');
const safeKey = (k) => String(k).replace(/[^A-Za-z0-9._-]+/g, '_').slice(0, 120);
export function saveSession(key, info) {
  fs.mkdirSync(sessionsDir(), { recursive: true });
  const file = path.join(sessionsDir(), `${safeKey(key)}.json`);
  fs.writeFileSync(file, JSON.stringify({ time: new Date().toISOString(), ...info }, null, 2));
  return file;
}
export function lastSession(key) {
  try { return JSON.parse(fs.readFileSync(path.join(sessionsDir(), `${safeKey(key)}.json`), 'utf8')); } catch { return null; }
}
