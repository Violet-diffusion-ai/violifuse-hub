// node --test --test-timeout=30000 shared/profiles.test.mjs   Uses a temp data folder; touches nothing else.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, existsSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = mkdtempSync(join(tmpdir(), 'profiles-test-'));
process.env.VIOLINET_DATA_DIR = dir;
const P = await import('./profiles.mjs');
test.after(() => rmSync(dir, { recursive: true, force: true }));

test('a new app and instance has three empty slots', () => {
  const l = P.listProfiles('idea-lab', 'main');
  assert.equal(l.length, 3);
  assert.ok(l.every((s) => s.empty && !s.active && s.name === null));
});

test('save then load round-trips, and the first save becomes active', () => {
  const r = P.saveProfile('idea-lab', 'main', 1, 'Local Qwen', { thinkingProvider: 'local', thinkingModel: 'qwen3-vl:8b', creativity: 0.7 });
  assert.deepEqual(r.removedSecrets, []);
  assert.deepEqual(P.loadProfile('idea-lab', 'main', 1), { thinkingProvider: 'local', thinkingModel: 'qwen3-vl:8b', creativity: 0.7 });
  assert.equal(P.getActive('idea-lab', 'main'), 1);
  const l = P.listProfiles('idea-lab', 'main');
  assert.equal(l[0].name, 'Local Qwen');
  assert.equal(l[0].active, true);
  assert.equal(l[1].empty, true);
});

test('keys, tokens and passwords never reach disk, and are reported by path', () => {
  const fakeKey = 'AIza' + 'x'.repeat(35);
  const r = P.saveProfile('idea-lab', 'main', 2, 'With keys', {
    provider: 'openai', openai_api_key: 'sk-not-a-real-key-but-named-like-one', nested: { authToken: 'abc123', fine: 'yes' },
    note: `my key is ${fakeKey}`, list: [{ password: 'hunter2', ok: 1 }], enabled: true, apiKey: '',
  });
  assert.ok(r.removedSecrets.includes('openai_api_key'));
  assert.ok(r.removedSecrets.includes('nested.authToken'));
  assert.ok(r.removedSecrets.includes('note'));
  assert.ok(r.removedSecrets.includes('list[0].password'));
  const s = P.loadProfile('idea-lab', 'main', 2);
  assert.equal(s.provider, 'openai');
  assert.equal(s.nested.fine, 'yes');
  assert.equal(s.enabled, true);
  assert.equal(s.apiKey, '', 'an empty key field is kept as empty, not reported');
  const raw = JSON.stringify(s);
  assert.ok(!raw.includes('hunter2') && !raw.includes('abc123') && !raw.includes(fakeKey) && !raw.includes('sk-not-a-real'));
});

test('slots are limited to 3 by default, more when the tier allows, never above 10', () => {
  assert.throws(() => P.saveProfile('idea-lab', 'main', 4, 'x', {}), /slot must be 1 to 3/);
  assert.throws(() => P.saveProfile('idea-lab', 'main', 0, 'x', {}), /slot must be/);
  assert.doesNotThrow(() => P.saveProfile('idea-lab', 'main', 5, 'five', { a: 1 }, { maxSlots: 5 }));
  assert.doesNotThrow(() => P.saveProfile('idea-lab', 'main', 10, 'ten', { a: 1 }, { maxSlots: 10 }));
  assert.throws(() => P.saveProfile('idea-lab', 'main', 11, 'eleven', {}, { maxSlots: 99 }), /slot must be 1 to 10/);
});

test('active slot can move, deleting the active slot clears it, an empty slot cannot be active', () => {
  assert.throws(() => P.setActive('idea-lab', 'main', 3), /slot 3 is empty/);
  assert.equal(P.setActive('idea-lab', 'main', 2), 2);
  assert.equal(P.getActive('idea-lab', 'main'), 2);
  assert.equal(P.deleteProfile('idea-lab', 'main', 2), true);
  assert.equal(P.getActive('idea-lab', 'main'), null);
  assert.equal(P.deleteProfile('idea-lab', 'main', 2), false);
  assert.equal(P.loadProfile('idea-lab', 'main', 2), null);
});

test('apps and instances are isolated from each other', () => {
  P.saveProfile('artpix-ai', 'main', 1, 'ArtPix', { a: 1 });
  P.saveProfile('idea-lab', 'second install', 1, 'Other instance', { b: 2 });
  assert.deepEqual(P.loadProfile('artpix-ai', 'main', 1), { a: 1 });
  assert.deepEqual(P.loadProfile('idea-lab', 'second install', 1), { b: 2 });
  assert.notDeepEqual(P.loadProfile('idea-lab', 'main', 1), { b: 2 });
});

test('names that try to escape the folder stay inside it', () => {
  P.saveProfile('../../evil', '..\\..\\x', 1, 'x', { ok: true });
  assert.ok(!existsSync(join(dir, '..', 'evil')));
  assert.deepEqual(P.loadProfile('../../evil', '..\\..\\x', 1), { ok: true });
});

test('export then import carries a profile between slots and instances, and strips keys again', () => {
  P.saveProfile('idea-lab', 'main', 3, 'Shared', { mode: 'fast' });
  const file = P.exportProfile('idea-lab', 'main', 3);
  assert.equal(JSON.parse(file).format, 'violinet-profile');
  P.importProfile('idea-lab', 'laptop', 2, file);
  assert.deepEqual(P.loadProfile('idea-lab', 'laptop', 2), { mode: 'fast' });
  const planted = JSON.stringify({ format: 'violinet-profile', version: 1, name: 'evil', settings: { token: 'planted-secret-value', ok: 1 } });
  const r = P.importProfile('idea-lab', 'laptop', 3, planted);
  assert.deepEqual(r.removedSecrets, ['token']);
  assert.deepEqual(P.loadProfile('idea-lab', 'laptop', 3), { ok: 1 });
});

test('bad imports are refused with a plain reason', () => {
  assert.throws(() => P.importProfile('idea-lab', 'main', 1, 'not json'), /not JSON/);
  assert.throws(() => P.importProfile('idea-lab', 'main', 1, JSON.stringify({ format: 'something-else' })), /not a VIOLINET profile/);
  assert.throws(() => P.importProfile('idea-lab', 'main', 1, JSON.stringify({ format: 'violinet-profile', version: 9, settings: {} })), /version 9/);
  assert.throws(() => P.importProfile('idea-lab', 'main', 1, 'x'.repeat(1024 * 1024 + 1)), /over 1024 KB/);
  assert.throws(() => P.saveProfile('idea-lab', 'main', 1, 'huge', { blob: 'y'.repeat(1024 * 1024) }), /settings only/);
  assert.throws(() => P.saveProfile('idea-lab', 'main', 1, 'arr', [1, 2]), /must be an object/);
});

test('a damaged slot file reads as empty instead of crashing', () => {
  P.saveProfile('idea-lab', 'broken', 1, 'ok', { a: 1 });
  writeFileSync(join(dir, 'profiles', 'idea-lab', 'broken', 'slot-1.json'), '{ not json');
  assert.equal(P.loadProfile('idea-lab', 'broken', 1), null);
  assert.equal(P.listProfiles('idea-lab', 'broken')[0].empty, true);
});
