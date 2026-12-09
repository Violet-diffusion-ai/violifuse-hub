import test from 'node:test';
import assert from 'node:assert/strict';
import zlib from 'node:zlib';
import { carryText, textKeys, cropName, splitChunks } from './pngtext.mjs';

const crcTable = Array.from({ length: 256 }, (_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c >>> 0; });
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = crcTable[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const body = Buffer.concat([Buffer.from(type, 'latin1'), data]); const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(body)); return Buffer.concat([len, body, crc]); };
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
function png(texts = {}) {
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(1, 0); ihdr.writeUInt32BE(1, 4); ihdr[8] = 8; ihdr[9] = 0;
  const idat = zlib.deflateSync(Buffer.from([0, 0]));
  return Buffer.concat([SIG, chunk('IHDR', ihdr), ...Object.entries(texts).map(([k, v]) => chunk('tEXt', Buffer.from(`${k}\0${v}`, 'latin1'))), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

test('carryText moves prompt and workflow into the cropped PNG, after IHDR', () => {
  const out = carryText(png({ prompt: '{"1":{}}', workflow: '{"nodes":[]}' }), png({ Software: 'electron' }));
  assert.deepEqual(textKeys(out), ['prompt', 'workflow']);
  assert.deepEqual(splitChunks(out).map((c) => c.type), ['IHDR', 'tEXt', 'tEXt', 'IDAT', 'IEND']);
});
test('carryText leaves the crop alone when the source is not a PNG or has no text', () => {
  const to = png();
  assert.equal(carryText(Buffer.from('JFIF....'), to), to);
  assert.equal(carryText(png(), to), to);
});
test('cropName never overwrites', () => {
  const taken = new Set(['D:/p/a-crop.png', 'D:/p/a-crop-2.png']);
  assert.equal(cropName('D:/p/a.jpg', (f) => taken.has(f)), 'D:/p/a-crop-3.png');
  assert.equal(cropName('D:/p/b.png', () => false), 'D:/p/b-crop.png');
});
