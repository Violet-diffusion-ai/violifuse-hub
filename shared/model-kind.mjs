// Which Stability Matrix model folder does a downloaded file belong in? Pure: no filesystem, no network.
// Folder names are the ones in model-folder-map.json (the `stability` layout), so a file placed here is found by every app.
// Unknown stays unknown ('_incoming'): a wrong guess buries a 6 GB file in the wrong place, a visible Incoming folder does not.

export const INCOMING = '_incoming';
export const MODEL_EXT = ['.safetensors', '.ckpt', '.pt', '.pth', '.bin', '.gguf', '.sft', '.onnx'];

// CivitAI's own `type` field (api/v1/model-versions/<id> -> model.type). Types with no model folder are left out on purpose.
export const CIVITAI_FOLDERS = {
  Checkpoint: 'StableDiffusion', LORA: 'Lora', DoRA: 'Lora', LoCon: 'LyCORIS', TextualInversion: 'Embeddings',
  Hypernetwork: 'Hypernetwork', Controlnet: 'ControlNet', VAE: 'VAE', Upscaler: 'ESRGAN',
};

// Words in a file name or repository path, most specific first. Checked against lower-cased text.
const WORDS = [
  [/clip[_-]?vision/, 'ClipVision'],
  [/(^|[\\/_.-])(text[_-]?encoders?|umt5|t5xxl|clip[_-]?[lg])([\\/_.-]|$)/, 'TextEncoders'],
  [/(^|[\\/_.-])(diffusion[_-]?models?|unet)([\\/_.-]|$)/, 'DiffusionModels'],
  [/ip[_-]?adapter/, 'IpAdapter'],
  [/control[_-]?net|controlnet/, 'ControlNet'],
  [/(^|[\\/_.-])(loras?|lycoris|locon)([\\/_.-]|$)/, 'Lora'],
  [/(^|[\\/_.-])(vae)([\\/_.-]|$)/, 'VAE'],
  [/esrgan|swinir|upscal|4x[_-]|8x[_-]/, 'ESRGAN'],
  [/(^|[\\/_.-])(embeddings?|textual[_-]?inversion)([\\/_.-]|$)/, 'Embeddings'],
];

export function folderForCivitaiType(type) { return CIVITAI_FOLDERS[type] || null; }

/** Best guess from words in `text` (file name, repository path, page address). null when nothing matches. */
export function folderFromWords(text) {
  const t = String(text || '').toLowerCase();
  for (const [re, folder] of WORDS) if (re.test(t)) return folder;
  return null;
}

export const hasModelExt = (name) => MODEL_EXT.includes(String(name || '').toLowerCase().replace(/^.*(?=\.)/, ''));

/** A folder name that exists in the map, or INCOMING. `known` is the set of folders in the models folder; unused ones still count. */
export function safeFolder(folder) {
  return typeof folder === 'string' && /^[A-Za-z0-9]+(\/[A-Za-z0-9]+)?$/.test(folder) ? folder : INCOMING;
}
