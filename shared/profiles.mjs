// Local settings profiles for every VIOLINET app: a few named slots per app per instance, saved on this computer.
// Zero dependencies (Node 22+). Spec and the cloud half: docs/PROFILES-AND-CLOUD.md.
//
//   listProfiles(app, instance)                          the slots (3 by default), empty ones included
//   saveProfile(app, instance, slot, name, settings)     keys and tokens are removed first and reported, never stored
//   loadProfile / deleteProfile / setActive / getActive
//   exportProfile(...) / importProfile(app, instance, slot, json)   the same file a cloud push would carry
//
// Profiles hold settings only. API keys never go in a profile: they stay in the app's own vault, so a profile can be
// exported, shared or synced without leaking them.
import fs from 'node:fs';
import path from 'node:path';
import { dataDir } from './ports.mjs';

export const DEFAULT_SLOTS = 3;
export const MAX_SLOTS = 10; // the ceiling for any tier; the tier decides how many an app offers (free 3, up to 5; enterprise up to 10)
export const MAX_BYTES = 1024 * 1024;
const FORMAT = 'violinet-profile';
const VERSION = 1;

const KEY_NAME = /(api[_-]?key|apikey|access[_-]?token|auth[_-]?token|token|secret|password|passwd|authorization|bearer|credential|private[_-]?key)/i;
const KEY_VALUE = [/AIza[0-9A-Za-z_-]{35}/, /sk-ant-[A-Za-z0-9_-]{20,}/, /\bsk-[A-Za-z0-9]{32,}/, /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{20,}/, /\bhf_[A-Za-z0-9]{30,}/, /\bnvapi-[A-Za-z0-9_-]{20,}/, /\bAKIA[0-9A-Z]{16}\b/, /-----BEGIN [A-Z ]*PRIVATE KEY-----/];

const seg = (s) => String(s ?? '').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^\.+/, '').slice(0, 80) || 'default';
const dirFor = (app, instance) => path.join(dataDir(), 'profiles', seg(app), seg(instance || 'default'));
const slotFile = (dir, slot) => path.join(dir, `slot-${slot}.json`);
const activeFile = (dir) => path.join(dir, 'active.json');

function checkSlot(slot, maxSlots) {
  if (!Number.isInteger(slot) || slot < 1 || slot > Math.min(maxSlots, MAX_SLOTS)) throw new Error(`slot must be 1 to ${Math.min(maxSlots, MAX_SLOTS)}`);
}
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
}
const readJson = (file) => { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } };

/** Remove anything that looks like a key, token or password. Returns { settings, removed: ['path.to.key', ...] }. */
export function stripSecrets(value, prefix = '', removed = []) {
  if (Array.isArray(value)) return { settings: value.map((v, i) => stripSecrets(v, `${prefix}[${i}]`, removed).settings), removed };
  if (value && typeof value === 'object') {
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      const p = prefix ? `${prefix}.${k}` : k;
      if (KEY_NAME.test(k) && v !== null && v !== '' && typeof v !== 'boolean' && typeof v !== 'number') { removed.push(p); continue; }
      out[k] = stripSecrets(v, p, removed).settings;
    }
    return { settings: out, removed };
  }
  if (typeof value === 'string' && KEY_VALUE.some((re) => re.test(value))) { removed.push(prefix || '(value)'); return { settings: '', removed }; }
  return { settings: value, removed };
}

export function listProfiles(app, instance, { maxSlots = DEFAULT_SLOTS } = {}) {
  const dir = dirFor(app, instance);
  const active = readJson(activeFile(dir))?.slot ?? null;
  const out = [];
  for (let slot = 1; slot <= Math.min(maxSlots, MAX_SLOTS); slot++) {
    const p = readJson(slotFile(dir, slot));
    out.push({ slot, name: p?.name ?? null, savedAt: p?.savedAt ?? null, empty: !p, active: active === slot });
  }
  return out;
}

export function saveProfile(app, instance, slot, name, settings, { maxSlots = DEFAULT_SLOTS } = {}) {
  checkSlot(slot, maxSlots);
  if (!settings || typeof settings !== 'object' || Array.isArray(settings)) throw new Error('settings must be an object');
  const { settings: clean, removed } = stripSecrets(settings);
  const profile = { format: FORMAT, version: VERSION, app: seg(app), instance: seg(instance || 'default'), slot, name: String(name || `Profile ${slot}`).slice(0, 60), savedAt: new Date().toISOString(), settings: clean };
  const text = JSON.stringify(profile, null, 2);
  if (Buffer.byteLength(text) > MAX_BYTES) throw new Error(`profile is over ${MAX_BYTES / 1024} KB; profiles hold settings only`);
  const dir = dirFor(app, instance);
  writeAtomic(slotFile(dir, slot), text);
  if (readJson(activeFile(dir)) === null) writeAtomic(activeFile(dir), JSON.stringify({ slot }));
  return { slot, name: profile.name, savedAt: profile.savedAt, removedSecrets: removed };
}

export function loadProfile(app, instance, slot, { maxSlots = DEFAULT_SLOTS } = {}) {
  checkSlot(slot, maxSlots);
  const p = readJson(slotFile(dirFor(app, instance), slot));
  return p && p.format === FORMAT ? p.settings : null;
}
export function deleteProfile(app, instance, slot, { maxSlots = DEFAULT_SLOTS } = {}) {
  checkSlot(slot, maxSlots);
  const dir = dirFor(app, instance);
  const file = slotFile(dir, slot);
  const existed = fs.existsSync(file);
  fs.rmSync(file, { force: true });
  if (readJson(activeFile(dir))?.slot === slot) fs.rmSync(activeFile(dir), { force: true });
  return existed;
}
export function setActive(app, instance, slot, { maxSlots = DEFAULT_SLOTS } = {}) {
  checkSlot(slot, maxSlots);
  const dir = dirFor(app, instance);
  if (!fs.existsSync(slotFile(dir, slot))) throw new Error(`slot ${slot} is empty`);
  writeAtomic(activeFile(dir), JSON.stringify({ slot }));
  return slot;
}
export const getActive = (app, instance) => readJson(activeFile(dirFor(app, instance)))?.slot ?? null;

/** The file a cloud push would carry: the profile plus its header. */
export function exportProfile(app, instance, slot, opts = {}) {
  checkSlot(slot, opts.maxSlots ?? DEFAULT_SLOTS);
  const p = readJson(slotFile(dirFor(app, instance), slot));
  if (!p) throw new Error(`slot ${slot} is empty`);
  return JSON.stringify(p, null, 2);
}
export function importProfile(app, instance, slot, json, opts = {}) {
  if (typeof json !== 'string' || Buffer.byteLength(json) > MAX_BYTES) throw new Error(`profile is missing or over ${MAX_BYTES / 1024} KB`);
  let p;
  try { p = JSON.parse(json); } catch { throw new Error('not a profile file: it is not JSON'); }
  if (!p || p.format !== FORMAT) throw new Error('not a VIOLINET profile file');
  if (p.version !== VERSION) throw new Error(`profile version ${p.version} is not supported (this reads version ${VERSION})`);
  // An import is stripped again: a file from anywhere must never be able to plant a key.
  return saveProfile(app, instance, slot, p.name, p.settings, opts);
}
