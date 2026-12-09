// Remote compute for every VIOLINET app, one module: which GPU services there are, how far each can be driven, and the one contract an app
// needs from any of them: an engine address (url + optional bearer key). Ported from violet-os/src/main/compute (providers.ts, targets.ts).
// Pure ESM, global fetch, no storage: the caller keeps keys in its own vault and passes them in. Docs: docs/COMPUTE-ENGINES.md.
//
//   access: 'connectable'  an endpoint an app sends work to (RunPod, Lightning over SSH, Hugging Face)
//           'pushable'     no inbound address, but an API that accepts a notebook and runs it (Kaggle, see kaggle.mjs)
//           'notebook'     browser only (Colab): the app can only hand over a setup cell
//
//   const eng = engineFor('kaggle', workspace)   -> { url, key, via } or null     // what an app's engine setting is filled with
//   engineScript({ repo, port, extra })           -> python for Kaggle's "script" preset / a Colab cell: starts the engine on $PORT

export const PROVIDERS = [
  { id: 'runpod', label: 'RunPod', access: 'connectable', capabilities: ['training', 'inference', 'media'], module: 'runpod.mjs',
    what: 'Rented GPU pods and serverless endpoints, billed by the second.',
    freeTier: 'No standing free tier: new accounts usually get $5 to 10 in credit, roughly 25 to 50 hours on a spot instance.',
    consoleUrl: 'https://www.runpod.io/console/pods', tokenUrl: 'https://www.runpod.io/console/user/settings', docsUrl: 'https://docs.runpod.io/',
    caveat: 'Spot pods can be reclaimed mid-run. Checkpoint often, or pay for on-demand.' },
  { id: 'lightning', label: 'Lightning AI', access: 'connectable', capabilities: ['training', 'inference'], module: null,
    what: 'Persistent cloud dev environments (Studios) with a GPU attached.',
    freeTier: '15 credits a month: about 22 hours on a T4, or about 8 on an A10G.',
    consoleUrl: 'https://lightning.ai/', tokenUrl: 'https://lightning.ai/settings/api-keys', docsUrl: 'https://lightning.ai/docs/',
    caveat: 'Reached over SSH, not a REST endpoint: register it as an ssh target and run the engine script there.' },
  { id: 'huggingface', label: 'Hugging Face', access: 'connectable', capabilities: ['inference', 'media'], module: 'hf-spaces.mjs',
    what: 'Inference Providers for hosted models, and Spaces for hosting your own.',
    freeTier: 'A small monthly inference credit; Spaces run free on CPU. ZeroGPU (H200, time-sliced) needs PRO.',
    consoleUrl: 'https://huggingface.co/spaces', tokenUrl: 'https://huggingface.co/settings/tokens', docsUrl: 'https://huggingface.co/docs/inference-providers',
    caveat: 'Best for inference. Not a place to run a long fine-tune on the free tier.' },
  { id: 'colab', label: 'Google Colab', access: 'notebook', capabilities: ['training', 'inference'], module: null,
    what: 'Hosted notebooks with a free GPU, run in the browser.',
    freeTier: 'A T4 for up to 12 hours a session, roughly 15 to 30 hours a week.',
    consoleUrl: 'https://colab.research.google.com/', docsUrl: 'https://research.google.com/colaboratory/faq.html',
    caveat: 'No inbound address and no official run API: the app gives you a cell to paste, and you paste the printed address back. The GPU is not guaranteed.' },
  { id: 'kaggle', label: 'Kaggle', access: 'pushable', capabilities: ['training', 'inference'], module: 'kaggle.mjs',
    what: 'Hosted notebooks with the most generous standing free GPU allowance, and an API that can push and run one.',
    freeTier: '30 hours a week of GPU, sessions capped around 12 hours.',
    consoleUrl: 'https://www.kaggle.com/code', tokenUrl: 'https://www.kaggle.com/settings', docsUrl: 'https://www.kaggle.com/docs/api',
    caveat: 'Ask for the T4, not the P100: the free P100 has no kernels in Kaggle\'s stock PyTorch.' },
  { id: 'viofrence', label: 'Viofrence GPU', access: 'connectable', capabilities: ['training', 'inference', 'image'], module: 'viofrence-gpu/viofrence.mjs',
    what: 'The VIOLINET GPU engine on this PC or another PC of yours.', freeTier: 'Your own hardware.', consoleUrl: '', caveat: 'Plans training, language-model and picture jobs across the cards of both PCs.' },
  { id: 'ssh', label: 'Any SSH box', access: 'connectable', capabilities: ['training', 'inference', 'media'], module: null,
    what: 'A rented box or VPS you can reach over SSH (Vast.ai, Modal-style hosts, a friend\'s PC).', freeTier: 'Whatever the host charges.', consoleUrl: '', caveat: 'Run the engine script there and give the app the tunnelled address.' },
];

export const providerById = (id) => PROVIDERS.find((p) => p.id === id) ?? null;
export const byAccess = (access) => PROVIDERS.filter((p) => p.access === access);

/** Where an app sends engine work. url is the base the engine answers on; key (if any) goes out as `Authorization: Bearer <key>`. */
export function engineFor(provider, info = {}) {
  const u = String(info.url ?? '').trim();
  if (!/^https?:\/\//i.test(u)) return null;
  return { url: u.replace(/\/+$/, ''), key: info.accessKey || info.key || '', via: provider };
}

/** Headers for a request to a remote engine. */
export const engineHeaders = (eng, extra = {}) => ({ ...(eng && eng.key ? { Authorization: 'Bearer ' + eng.key } : {}), ...extra });

/**
 * The Python that starts an engine inside a hosted notebook: Kaggle's "script" preset runs it with PORT set and puts the auth proxy and tunnel in front;
 * Colab runs it as a cell. repo is a git URL (a private repo needs a token in the URL: the caller decides, nothing here stores one).
 */
export function engineScript({ repo, port = 7860, entry = 'uvicorn app:app', packages = [], extra = '' } = {}) {
  if (!/^https:\/\/[^\s'"]+$/.test(String(repo ?? ''))) throw new Error('engineScript needs an https git URL for the engine repo');
  const pk = packages.map((p) => String(p)).filter((p) => /^[\w.\-=<>!\[\],]+$/.test(p));
  return [
    'import os, subprocess, sys',
    `PORT = os.environ.get("PORT", "${Number(port) || 7860}")`,
    `REPO = ${JSON.stringify(String(repo))}`,
    'WORK = os.path.join(os.getcwd(), "engine")',
    'if not os.path.isdir(WORK): subprocess.check_call(["git", "clone", "--depth", "1", REPO, WORK])',
    pk.length ? `subprocess.check_call([sys.executable, "-m", "pip", "-q", "install", ${pk.map((p) => JSON.stringify(p)).join(', ')}])` : '',
    'req = os.path.join(WORK, "requirements.txt")',
    'if os.path.exists(req): subprocess.check_call([sys.executable, "-m", "pip", "-q", "install", "-r", req])',
    extra,
    `os.chdir(WORK); os.execvp(sys.executable, [sys.executable, "-m", ${JSON.stringify(entry.split(' ')[0])}, ${JSON.stringify(entry.split(' ')[1] ?? '')}, "--host", "0.0.0.0", "--port", PORT])`,
  ].filter(Boolean).join('\n') + '\n';
}

/** Colab cell: the setup snippet plus the engine script, with the address to paste back. Colab has no run API, so this is all an app can do. */
export function colabCell({ repo, port = 7860, packages = [] } = {}) {
  return [
    '# VIOLINET engine on Colab: Runtime > Change runtime type > T4 GPU, then run this cell.',
    '!pip -q install pyngrok 2>/dev/null; pip -q install cloudflared 2>/dev/null',
    'import subprocess, threading, re, time',
    'def _tunnel():',
    `    p = subprocess.Popen(["cloudflared", "tunnel", "--url", "http://127.0.0.1:${Number(port) || 7860}"], stderr=subprocess.PIPE, text=True)`,
    '    for line in p.stderr:',
    '        m = re.search(r"https://[\\w-]+\\.trycloudflare\\.com", line)',
    '        if m: print("VIOLET-ENGINE-URL", m.group(0)); break',
    'threading.Thread(target=_tunnel, daemon=True).start()',
    engineScript({ repo, port, packages }),
  ].join('\n');
}
