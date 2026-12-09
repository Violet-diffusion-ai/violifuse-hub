// Launch options as buttons. Each family of apps has groups of options; a group is either "one of" (VRAM mode) or "any of" (switches).
// The saved form stays what the app itself takes: a list of arguments. Anything the buttons do not know is kept and shown as a chip.
// Every option below was checked against the app's own argument parser (ComfyUI: comfy/cli_args.py in the installed copy).

const opt = (label, args = [], hint = '') => ({ label, args, hint });
const one = (id, label, options) => ({ id, label, multi: false, options });
const any = (id, label, options) => ({ id, label, multi: true, options });

const comfy = [
  one('vram', 'Video memory', [opt('Automatic'), opt('High', ['--highvram'], 'Keep models in video memory'), opt('Low', ['--lowvram'], 'Split models so smaller cards cope'), opt('None', ['--novram'], 'Use system memory as much as possible'), opt('GPU only', ['--gpu-only'], 'Keep everything on the graphics card'), opt('CPU only', ['--cpu'], 'No graphics card; very slow')]),
  one('keep', 'Keep video memory free', [opt('Off'), opt('1 GB', ['--reserve-vram', '1'], 'Leave 1 GB for Windows and other programs'), opt('2 GB', ['--reserve-vram', '2']), opt('4 GB', ['--reserve-vram', '4'])]),
  one('attention', 'Attention', [opt('Automatic'), opt('PyTorch', ['--use-pytorch-cross-attention']), opt('Sage', ['--use-sage-attention'], 'Faster on supported cards when SageAttention is installed'), opt('Flash', ['--use-flash-attention']), opt('Split', ['--use-split-cross-attention'], 'Least memory'), opt('Quad', ['--use-quad-cross-attention'])]),
  one('precision', 'Precision', [opt('Automatic'), opt('FP16', ['--force-fp16']), opt('FP32', ['--force-fp32'], 'Slowest, for cards that make black pictures')]),
  one('vae', 'VAE', [opt('Automatic'), opt('FP16', ['--fp16-vae']), opt('BF16', ['--bf16-vae']), opt('FP32', ['--fp32-vae'], 'Fixes black or noisy pictures on some cards')]),
  one('preview', 'Preview while it renders', [opt('Off'), opt('Fast', ['--preview-method', 'latent2rgb']), opt('Sharper', ['--preview-method', 'taesd'], 'Needs the TAESD files'), opt('Automatic', ['--preview-method', 'auto'])]),
  one('cache', 'Result cache', [opt('Default'), opt('Small', ['--cache-lru', '10'], 'Keep the last 10 results'), opt('None', ['--cache-none'], 'Keep nothing: least memory, reruns everything')]),
  any('switches', 'Switches', [opt('Async offload', ['--async-offload'], 'Move model parts in the background'), opt('Faster, riskier', ['--fast'], 'Untested speed-ups'), opt('No smart memory', ['--disable-smart-memory'], 'Free models after every run'), opt('No Cuda malloc', ['--disable-cuda-malloc']), opt('No xformers', ['--disable-xformers']), opt('No cloud nodes', ['--disable-api-nodes'], 'Hide the nodes that call paid web services'), opt('No browser tab', ['--disable-auto-launch']), opt('Quiet', ['--dont-print-server'])]),
];

const webui = [
  one('vram', 'Video memory', [opt('Automatic'), opt('Medium', ['--medvram']), opt('Medium (SDXL only)', ['--medvram-sdxl']), opt('Low', ['--lowvram'])]),
  one('attention', 'Attention', [opt('Automatic'), opt('xformers', ['--xformers']), opt('SDP', ['--opt-sdp-attention']), opt('SDP, no memory', ['--opt-sdp-no-mem-attention']), opt('Split', ['--opt-split-attention'])]),
  one('precision', 'Precision', [opt('Automatic'), opt('Half off', ['--no-half'], 'Slow, for cards that make black pictures'), opt('VAE half off', ['--no-half-vae'], 'Fixes black pictures on some cards'), opt('Upcast', ['--upcast-sampling'])]),
  any('switches', 'Switches', [opt('API', ['--api'], 'Lets other programs call it'), opt('Open browser', ['--autolaunch']), opt('Dark theme', ['--theme', 'dark']), opt('Extension access', ['--enable-insecure-extension-access'], 'Lets extensions install from the page'), opt('Skip GPU check', ['--skip-torch-cuda-test'])]),
];

const forge = [
  one('vram', 'Video memory', [opt('Automatic'), opt('Low', ['--always-low-vram']), opt('High', ['--always-high-vram']), opt('GPU only', ['--always-gpu']), opt('CPU only', ['--always-cpu'])]),
  one('attention', 'Attention', [opt('Automatic'), opt('PyTorch', ['--attention-pytorch']), opt('Split', ['--attention-split']), opt('Quad', ['--attention-quad']), opt('xformers', ['--xformers'])]),
  any('switches', 'Switches', [opt('Pin shared memory', ['--pin-shared-memory']), opt('Cuda malloc', ['--cuda-malloc']), opt('API', ['--api']), opt('Open browser', ['--autolaunch']), opt('Dark theme', ['--theme', 'dark']), opt('Extension access', ['--enable-insecure-extension-access'])]),
];

const fooocus = [
  one('vram', 'Video memory', [opt('Automatic'), opt('Low', ['--always-low-vram']), opt('None', ['--always-no-vram']), opt('Normal', ['--always-normal-vram']), opt('High', ['--always-high-vram']), opt('GPU only', ['--always-gpu']), opt('CPU only', ['--always-cpu'])]),
  one('attention', 'Attention', [opt('Automatic'), opt('PyTorch', ['--attention-pytorch']), opt('Split', ['--attention-split']), opt('Quad', ['--attention-quad']), opt('No xformers', ['--disable-xformers'])]),
  one('preset', 'Preset', [opt('Default'), opt('Anime', ['--preset', 'anime']), opt('Realistic', ['--preset', 'realistic']), opt('LCM', ['--preset', 'lcm']), opt('Turbo', ['--preset', 'turbo'])]),
  one('theme', 'Theme', [opt('Default'), opt('Dark', ['--theme', 'dark']), opt('Light', ['--theme', 'light'])]),
  any('switches', 'Switches', [opt('Keep models in video memory', ['--disable-offload-from-vram']), opt('UNet in FP8', ['--unet-in-fp8-e4m3fn']), opt('VAE in FP16', ['--vae-in-fp16']), opt('VAE on CPU', ['--vae-in-cpu']), opt('Hide preset menu', ['--disable-preset-selection']), opt('Several users', ['--multi-user'])]),
];

const sdnext = [
  one('vram', 'Video memory', [opt('Automatic'), opt('Medium', ['--medvram']), opt('Low', ['--lowvram'])]),
  one('device', 'Graphics card type', [opt('Detect'), opt('NVIDIA', ['--use-cuda']), opt('AMD (ROCm)', ['--use-rocm']), opt('AMD (ZLUDA)', ['--use-zluda']), opt('Any (DirectML)', ['--use-directml'])]),
  any('switches', 'Switches', [opt('Open browser', ['--autolaunch']), opt('Debug log', ['--debug']), opt('Safe mode', ['--safe'], 'Start without extensions')]),
];

/** Which group list an app has. null when the Hub has no ready-made buttons for it (the custom field still works). */
export function groupsFor(recipeId) {
  const id = String(recipeId || '');
  if (id.startsWith('comfyui')) return comfy;
  if (/^(forge|reforge)/.test(id)) return forge;
  if (/^(automatic1111|webui-ux|voltaml)/.test(id)) return webui;
  if (/fooocus|simplesdxl/.test(id)) return fooocus;
  if (id === 'sdnext') return sdnext;
  return null;
}

const isFlag = (t) => /^--?[A-Za-z]/.test(t);
/** ['--a', '1', '--b'] -> [{flag:'--a', value:'1'}, {flag:'--b', value:''}]; a leading value without a flag is kept as its own item. */
export function items(args) {
  const out = [];
  for (const t of (args || []).map(String)) {
    if (isFlag(t)) out.push({ flag: t, value: '' });
    else if (out.length && !out[out.length - 1].value) out[out.length - 1].value = t;
    else out.push({ flag: t, value: '' });
  }
  return out;
}
const flat = (list) => list.flatMap((x) => (x.value ? [x.flag, x.value] : [x.flag]));
const optionItems = (o) => items(o.args);
const has = (list, o) => o.args.length > 0 && optionItems(o).every((w) => list.some((x) => x.flag === w.flag && (!w.value || x.value === w.value)));
const flagsOfGroup = (g) => new Set(g.options.flatMap((o) => optionItems(o).map((w) => w.flag)));

/** What the buttons show: which option of each group is on, and the arguments no button explains. */
export function view(args, groups) {
  const list = items(args);
  const used = new Set();
  const shown = (groups || []).map((g) => {
    const options = g.options.map((o) => ({ label: o.label, hint: o.hint, on: false }));
    g.options.forEach((o, n) => { if (has(list, o)) { options[n].on = true; list.forEach((x, k) => { if (optionItems(o).some((w) => w.flag === x.flag)) used.add(k); }); } });
    if (!g.multi && !options.some((o) => o.on)) { const none = g.options.findIndex((o) => !o.args.length); if (none >= 0) options[none].on = true; }
    return { id: g.id, label: g.label, multi: g.multi, options };
  });
  return { groups: shown, other: list.filter((_, k) => !used.has(k)).map((x) => (x.value ? `${x.flag} ${x.value}` : x.flag)) };
}

/** Press a button: the new list of arguments. */
export function pick(args, groups, groupId, index) {
  const g = (groups || []).find((x) => x.id === groupId);
  const o = g?.options[index];
  if (!g || !o) throw new Error('unknown option');
  let list = items(args);
  const mine = flagsOfGroup(g);
  if (g.multi) {
    const flags = new Set(optionItems(o).map((w) => w.flag));
    list = has(list, o) ? list.filter((x) => !flags.has(x.flag)) : [...list.filter((x) => !flags.has(x.flag)), ...optionItems(o)];
  } else {
    list = [...list.filter((x) => !mine.has(x.flag)), ...optionItems(o)];
  }
  return flat(list);
}

/** Take away one unexplained argument (by its position in `view().other`). */
export function dropOther(args, groups, text) {
  return flat(items(args).filter((x) => (x.value ? `${x.flag} ${x.value}` : x.flag) !== text));
}

/** Text typed into the custom field -> arguments. Only things that look like options; nothing is ever run through a shell. */
export function parseCustom(text) {
  const t = [...String(text || '').matchAll(/"([^"]*)"|(\S+)/g)].map((m) => m[1] ?? m[2]);
  if (!t.length || !isFlag(t[0])) throw new Error('an option starts with --, like --lowvram');
  if (t.some((x) => /[;&|<>`$]/.test(x))) throw new Error('that contains characters an option never has');
  return t;
}

/** Add typed-in arguments, replacing the same flag if it is already there. */
export function add(args, extra) {
  const list = items(args), more = items(extra);
  return flat([...list.filter((x) => !more.some((w) => w.flag === x.flag)), ...more]);
}

/** Drop the port pair and return [rest, port] (the Hub gives each run a free port itself). */
export function withoutPort(args) {
  const out = []; let port = null;
  for (let k = 0; k < args.length; k++) { if (args[k] === '--port') { port = args[k + 1] ?? null; k++; } else out.push(args[k]); }
  return { args: out, port };
}

export const sameArgs = (a, b) => JSON.stringify(flat(items(a)).slice().sort()) === JSON.stringify(flat(items(b)).slice().sort());
