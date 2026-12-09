// Will this model fit? Checks a set of files against the two reference machines in hardware-targets.json
// (RTX 3060 12 GB, RTX 4080 SUPER 16 GB), and detects what the local ComfyUI is running on.
//
//   import { fit, detectLocal, matchTarget } from './fit.mjs'
//   fit([{ name: 'transformer', sizeGB: 4.2, precision: 'int4' }, { name: 'text encoder', sizeGB: 6.3, precision: 'int8' }, { name: 'vae', sizeGB: 0.7 }])
//
// Verdict per target: 'resident' (everything fits in VRAM with room for activations), 'offload' (fits in system RAM,
// runs with CPU offload: slower), or 'no'. Zero dependencies (Node 22+). Rule and background: docs/HARDWARE-TARGETS.md in vnet-setup-hub.
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
export const targets = () => JSON.parse(readFileSync(join(here, 'hardware-targets.json'), 'utf8')).targets;

const HEADROOM_GB = 2; // activations, VAE decode and the driver

/**
 * parts: [{ name, sizeGB, precision?: 'fp8'|'nvfp4'|'int8'|'int4'|'bf16'|'gguf', bf16GB? }]
 * fp8 and nvfp4 need tensor cores the 3060 does not have: they are widened to bf16 there (bf16GB, else 2x for fp8, 4x for nvfp4).
 * Returns [{ target, verdict, neededGB, notes[] }].
 */
export function fit(parts, { activationsGB = HEADROOM_GB, list = targets() } = {}) {
  return list.map((t) => {
    const notes = [];
    let needed = 0;
    for (const p of parts) {
      let gb = p.sizeGB;
      if ((p.precision === 'fp8' && !t.fp8) || (p.precision === 'nvfp4' && !t.fp8)) {
        gb = p.bf16GB ?? p.sizeGB * (p.precision === 'nvfp4' ? 4 : 2);
        notes.push(`${p.name}: ${p.precision} needs tensor cores ${t.id} lacks, widens to about ${gb.toFixed(1)} GB`);
      }
      needed += gb;
    }
    let verdict = 'no';
    if (needed + activationsGB <= t.vramGB) verdict = 'resident';
    else if (t.ramGB == null) { verdict = 'unknown'; notes.push(`${t.id}: system RAM not recorded, cannot judge offload`); }
    else if (needed <= t.ramGB * 0.6) verdict = 'offload';
    return { target: t.id, verdict, neededGB: Math.round(needed * 10) / 10, notes };
  });
}

/** What the running ComfyUI is on, from /system_stats. Any vendor; never assumes CUDA. */
export async function detectLocal(comfyUrl = 'http://127.0.0.1:8188') {
  const r = await fetch(`${comfyUrl}/system_stats`, { signal: AbortSignal.timeout(8000) });
  const j = await r.json();
  const d = j.devices?.[0] ?? {};
  const name = d.name ?? 'unknown';
  const type = d.type ?? '';
  const vendor = /AMD|Radeon|\bhip\b/i.test(`${name} ${type}`) ? 'amd' : /NVIDIA|GeForce|RTX|\bcuda\b/i.test(`${name} ${type}`) ? 'nvidia' : /Intel|Arc/i.test(name) ? 'intel' : /mps|Apple/i.test(`${name} ${type}`) ? 'apple' : 'unknown';
  // fp8 tensor cores: Ada (RTX 40xx) and newer. Name-based, so a guess for cards we have not seen.
  const fp8 = vendor === 'nvidia' && /RTX\s*(4\d{3}|5\d{3})|\b(L4|L40|H100|H200|B200)\b/i.test(name);
  return {
    vendor, name, vramGB: Math.round(((d.vram_total ?? 0) / 2 ** 30) * 10) / 10,
    ramGB: Math.round(((j.system?.ram_total ?? 0) / 2 ** 30) * 10) / 10,
    fp8, os: j.system?.os, comfyui: j.system?.comfyui_version,
  };
}

/** Which reference machine a detected card is closest to: at or under 12 GB is the consumer floor. */
export function matchTarget(detected) {
  if (detected.vendor !== 'nvidia') return { id: null, note: `${detected.vendor}: no reference machine; use the portable (GGUF) route and test on this card before claiming support` };
  return { id: detected.vramGB <= 12.5 ? 'rtx3060-12gb' : 'rtx4080s-16gb', note: '' };
}
