// Carry a PNG's text chunks (ComfyUI "prompt"/"workflow", A1111 "parameters") from one PNG into another, so a crop keeps
// how the picture was made. The chunk walk is SVIG's own (svig/src/gm/png.js, MIT, our code); chunks are copied whole with
// their CRC, so nothing is re-encoded.
const SIG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const TEXT_TYPES = new Set(['tEXt', 'zTXt', 'iTXt']);

export const isPng = (buf) => buf.length > 8 && buf.subarray(0, 8).equals(SIG);

/** [{type, raw}] where raw is the whole chunk (length, type, data, crc). */
export function splitChunks(buf) {
  if (!isPng(buf)) throw new Error('not a PNG');
  const list = [];
  let pos = 8;
  while (pos + 12 <= buf.length) {
    const len = buf.readUInt32BE(pos);
    const type = buf.toString('latin1', pos + 4, pos + 8);
    list.push({ type, raw: buf.subarray(pos, pos + 12 + len) });
    pos += 12 + len;
    if (type === 'IEND') break;
  }
  return list;
}
const join = (list) => Buffer.concat([SIG, ...list.map((c) => c.raw)]);

/** The text chunks of `from`, placed right after IHDR in `to`. `to` loses any text chunks of its own. Non-PNG `from`: `to` unchanged. */
export function carryText(from, to) {
  if (!isPng(from)) return to;
  const text = splitChunks(from).filter((c) => TEXT_TYPES.has(c.type));
  if (!text.length) return to;
  const [ihdr, ...rest] = splitChunks(to);
  return join([ihdr, ...text, ...rest.filter((c) => !TEXT_TYPES.has(c.type))]);
}

/** Keys of the text chunks (tEXt and iTXt keyword, zTXt keyword), for a quick "keeps: prompt, workflow" note. */
export function textKeys(buf) {
  if (!isPng(buf)) return [];
  return splitChunks(buf).filter((c) => TEXT_TYPES.has(c.type)).map((c) => { const d = c.raw.subarray(8, c.raw.length - 4); const z = d.indexOf(0); return d.toString('latin1', 0, z < 0 ? Math.min(d.length, 79) : z); });
}

/** A free name beside `file`: name-crop.png, name-crop-2.png, ... */
export function cropName(file, exists) {
  const m = /^(.*?)(\.[^.\\/]+)?$/.exec(file);
  for (let n = 1; ; n++) { const f = `${m[1]}-crop${n > 1 ? '-' + n : ''}.png`; if (!exists(f)) return f; }
}
