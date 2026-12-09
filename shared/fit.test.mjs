import test from 'node:test';
import assert from 'node:assert/strict';
import { fit, matchTarget, targets } from './fit.mjs';

test('the two reference machines are present and the 3060 has no fp8', () => {
  const t = targets();
  assert.equal(t.length, 2);
  assert.equal(t.find((x) => x.id === 'rtx3060-12gb').fp8, false);
  assert.equal(t.find((x) => x.id === 'rtx4080s-16gb').fp8, true);
});

test('Qwen 2.1 INT4 + 8-bit text encoder + VAE: resident on the 4080, offload on the 3060', () => {
  const r = fit([{ name: 'transformer', sizeGB: 4.2, precision: 'int4' }, { name: 'text encoder', sizeGB: 6.3, precision: 'int8' }, { name: 'vae', sizeGB: 0.7 }]);
  assert.equal(r.find((x) => x.target === 'rtx4080s-16gb').verdict, 'resident');
  assert.equal(r.find((x) => x.target === 'rtx3060-12gb').verdict, 'offload');
});

test('fp8 widens on the 3060 (Krea 2: 13 GB fp8 becomes about 24 GB)', () => {
  const r = fit([{ name: 'krea2', sizeGB: 13, precision: 'fp8', bf16GB: 23.9 }]);
  const a = r.find((x) => x.target === 'rtx3060-12gb');
  assert.equal(a.neededGB, 23.9);
  assert.match(a.notes[0], /widens/);
  assert.equal(r.find((x) => x.target === 'rtx4080s-16gb').neededGB, 13);
});

test('too big for system RAM is a no, and unknown RAM is not guessed', () => {
  const r = fit([{ name: 'huge', sizeGB: 40 }]);
  assert.equal(r.find((x) => x.target === 'rtx3060-12gb').verdict, 'no');
  assert.equal(r.find((x) => x.target === 'rtx4080s-16gb').verdict, 'unknown');
});

test('a non-NVIDIA card has no reference machine', () => {
  assert.equal(matchTarget({ vendor: 'amd', vramGB: 16 }).id, null);
  assert.equal(matchTarget({ vendor: 'nvidia', vramGB: 12 }).id, 'rtx3060-12gb');
  assert.equal(matchTarget({ vendor: 'nvidia', vramGB: 16 }).id, 'rtx4080s-16gb');
});
