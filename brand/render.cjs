// Renders brand/logo-mark.svg to PNGs at icon sizes and packs them into brand/icon.ico (PNG-compressed entries).
// Needs sharp: set SHARP to a sharp install (default: the one in ../solar-violet-2/node_modules). Run: node brand/render.cjs
const fs = require('node:fs');
const path = require('node:path');
const here = __dirname;
const sharp = require(process.env.SHARP || path.join(here, '..', '..', 'solar-violet-2', 'node_modules', 'sharp'));
const SIZES = [16, 24, 32, 48, 64, 128, 256, 512, 1024];

function ico(pngs) {
  const head = Buffer.alloc(6); head.writeUInt16LE(1, 2); head.writeUInt16LE(pngs.length, 4);
  let offset = 6 + 16 * pngs.length; const dir = []; const body = [];
  for (const { size, png } of pngs) {
    const e = Buffer.alloc(16);
    e[0] = size >= 256 ? 0 : size; e[1] = size >= 256 ? 0 : size; e.writeUInt16LE(1, 4); e.writeUInt16LE(32, 6);
    e.writeUInt32LE(png.length, 8); e.writeUInt32LE(offset, 12); offset += png.length; dir.push(e); body.push(png);
  }
  return Buffer.concat([head, ...dir, ...body]);
}

(async () => {
  const svg = fs.readFileSync(path.join(here, 'logo-mark.svg'));
  const out = [];
  for (const s of SIZES) {
    const png = await sharp(svg, { density: Math.max(72, (s / 1024) * 72 * 4) }).resize(s, s).png().toBuffer();
    fs.writeFileSync(path.join(here, `icon-${s}.png`), png);
    if (s <= 256) out.push({ size: s, png });
  }
  fs.writeFileSync(path.join(here, 'icon.ico'), ico(out));
  fs.copyFileSync(path.join(here, 'icon-512.png'), path.join(here, 'icon.png'));

  // lockup: the mark plus a VFH monogram drawn as strokes (no font needed)
  const inner = svg.toString().replace(/^[\s\S]*?<title>.*?<\/title>/, '').replace(/<\/svg>\s*$/, '');
  const lockup = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1360 480" width="1360" height="480" role="img" aria-label="VFH, Violifuse Hub">
  <title>VFH, Violifuse Hub</title>
  <defs><linearGradient id="vfh" x1="0" y1="0" x2="1" y2="0"><stop offset="0" stop-color="#FF4FA3"/><stop offset="0.55" stop-color="#C77DFF"/><stop offset="1" stop-color="#27E8FF"/></linearGradient></defs>
  <g transform="translate(40,40) scale(0.390625)">${inner}</g>
  <g fill="none" stroke="url(#vfh)" stroke-width="44" stroke-linecap="round" stroke-linejoin="round">
    <path d="M540 130 L620 350 L700 130"/>
    <path d="M780 350 V130 H900 M780 240 H880"/>
    <path d="M980 130 V350 M1120 130 V350 M980 240 H1120"/>
  </g>
</svg>
`;
  fs.writeFileSync(path.join(here, 'logo-vfh.svg'), lockup);
  fs.writeFileSync(path.join(here, 'logo-vfh.png'), await sharp(Buffer.from(lockup), { density: 144 }).png().toBuffer());
  console.log('rendered', SIZES.join(','));
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
