// node --test engine/readiness.test.mjs   (isolated data folder; no network except the update check, which has no apps to ask)
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'violifuse-ready-'));
process.env.VIOLIFUSE_DATA_DIR = tmp;
const h = await import('./hub.mjs');
h.setSettings({ modelsRoot: path.join(tmp, 'Models0'), outputsRoot: path.join(tmp, 'Pictures0') });   // fixed folders: the test must not depend on what drives this computer has
test('readiness: every row has an id, a label and a known state', async () => {
  const rows = await h.readiness();
  assert.deepEqual(rows.map((r) => r.id), ['git', 'uv', 'python', 'models', 'pictures', 'apps']);
  for (const r of rows) { assert.ok(r.label && ['ok', 'warn', 'missing'].includes(r.state)); assert.equal(typeof r.detail, 'string'); }
});
test('the folders fix creates the two folders, and the next scan sees them', async () => {
  h.setSettings({ modelsRoot: path.join(tmp, 'M'), outputsRoot: path.join(tmp, 'P') });
  assert.equal((await h.readiness()).find((r) => r.id === 'models').fix.name, 'folders');
  await h.readinessFix('folders');
  const rows = await h.readiness();
  assert.equal(rows.find((r) => r.id === 'models').state, 'ok'); assert.equal(rows.find((r) => r.id === 'pictures').fix, null);
});
test('no apps: the update row says so; an unknown fix is refused; the launch setting persists', async () => {
  assert.match((await h.readinessUpdates()).detail, /no apps/);
  await assert.rejects(h.readinessFix('rm -rf'), /nothing to run/);
  assert.equal(h.getSettings().showLauncher, true); h.setSettings({ showLauncher: false }); assert.equal(h.getSettings().showLauncher, false);
});
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
