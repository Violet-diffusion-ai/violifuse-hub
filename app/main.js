// Violifuse Hub desktop shell. The engine (../engine/hub.mjs) runs in this main process; the window talks to it over one IPC channel.
// Test mode: --screenshot out.png [--screen apps] [--wait ms] starts, waits, writes a picture and quits.
const { app, BrowserWindow, ipcMain, dialog, shell, safeStorage, nativeImage, globalShortcut } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const { pathToFileURL } = require('node:url');

let hub = null;
let win = null;
let rcv = null;          // the local door for the Chrome/Firefox extension (engine/receiver.mjs)
let pane = null;
const liveDownloads = new Map();   // id -> latest event, so a window opened later (the pop-out) can show what is already running
function broadcastBrowser(ev) {
  if (ev.type === 'download') { liveDownloads.set(ev.id, ev); if (ev.state === 'done') setTimeout(() => liveDownloads.delete(ev.id), 3000); }
  for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents.getURL().startsWith('file:')) w.webContents.send('browser:event', ev);
}         // the Hub's own browser pane (app/browser.js)
const lib = () => import(pathToFileURL(path.join(__dirname, '..', 'engine', 'library.mjs')).href);
let remoteApi = null;
async function remote() {
  if (remoteApi) return remoteApi;
  const { createRemote } = await import(pathToFileURL(path.join(__dirname, '..', 'engine', 'remote.mjs')).href);
  const dir = (await engine()).dataDir(); const keyFile = path.join(dir, 'remote-keys.bin');
  const read = () => { try { const raw = fs.readFileSync(keyFile); return JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')); } catch { return {}; } };
  const write = (m) => { fs.mkdirSync(dir, { recursive: true }); const j = JSON.stringify(m); fs.writeFileSync(keyFile, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : j, { mode: 0o600 }); };
  if (!safeStorage.isEncryptionAvailable()) console.error('system key store unavailable: remote access keys are not saved');
  const keys = { get: (id) => read()[id] || '', set: (id, k) => { if (safeStorage.isEncryptionAvailable()) { const m = read(); m[id] = k; write(m); } }, del: (id) => { const m = read(); delete m[id]; write(m); } };
  return (remoteApi = createRemote({ file: path.join(dir, 'remote.json'), keys }));
}
// the agent's model setup: kit/llm.mjs with this app's own key store (the system key store); dev builds also take the owner's dev keys, in memory only
let agentApi = null;
async function agentSetup() {
  if (agentApi) return agentApi;
  const load = (f) => import(pathToFileURL(path.join(__dirname, '..', 'shared', f)).href);
  const { createLLM, cleanSettings, PROVIDERS, supportsEffort } = await load('llm.mjs');
  const dir = (await engine()).dataDir();
  const settingsFile = path.join(dir, 'agent.json'); const keyFile = path.join(dir, 'agent-keys.bin');
  const IDS = ['ollama', 'lmstudio', 'omniroute', 'openrouter', 'openai', 'gemini', 'nvidia', 'anthropic'];
  const settings = () => { try { return cleanSettings(JSON.parse(fs.readFileSync(settingsFile, 'utf8'))); } catch { return cleanSettings({}); } };
  const stored = () => { try { return JSON.parse(safeStorage.decryptString(fs.readFileSync(keyFile))); } catch { return {}; } };
  const getKey = (p) => stored()[p] || '';
  const up = async () => { try { return (await fetch('http://127.0.0.1:11434/api/tags', { signal: AbortSignal.timeout(1500) })).ok; } catch { return false; } };
  const startOllama = async () => {
    const { spawn } = require('node:child_process');
    const child = spawn('ollama', ['serve'], { detached: true, stdio: 'ignore', windowsHide: true }); let failed = false;
    child.on('error', () => { failed = true; }); child.unref();
    for (let i = 0; i < 20 && !failed; i++) { await new Promise((r) => setTimeout(r, 500)); if (await up()) return true; }
    return false;
  };
  // a local model that thinks first can take minutes on a long question: answers get ten, model lists keep the kit's own limit
  // Ollama's thinking models can spend the whole answer thinking and send nothing back, so thinking is turned off for them.
  const patient = async (url, init = {}) => {
    if (init.method !== 'POST') return fetch(url, init);
    const send = (body) => fetch(url, { ...init, body, signal: AbortSignal.timeout(600000) });
    if (settings().provider !== 'ollama') return send(init.body);
    const r = await send(JSON.stringify({ ...JSON.parse(init.body), reasoning_effort: 'none' }));
    return r.status === 400 ? send(init.body) : r;
  };
  const llm = createLLM({ getKey, startOllama, fetch: patient });
  const view = () => { const s = settings(); return { settings: s, providers: IDS.map((id) => ({ id, label: PROVIDERS[id].label, local: PROVIDERS[id].local, hasKey: !!getKey(id) })), local: PROVIDERS[s.provider].local, effort: supportsEffort(s.provider, s.model) }; };
  return (agentApi = {
    llm, settings, view,
    save: (patch) => { fs.mkdirSync(dir, { recursive: true }); const next = cleanSettings({ ...settings(), ...patch }); if (!IDS.includes(next.provider)) next.provider = 'ollama'; fs.writeFileSync(settingsFile, JSON.stringify(next, null, 2)); return view(); },
    setKey: (provider, key) => {
      if (!IDS.includes(provider)) throw new Error('unknown provider');
      if (!safeStorage.isEncryptionAvailable()) throw new Error('this computer has no key store, so the key is not saved');
      const m = stored(); if (key) m[provider] = key.trim(); else delete m[provider];
      fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(keyFile, safeStorage.encryptString(JSON.stringify(m)), { mode: 0o600 });
      llm.clear(); return view();
    },
    models: () => llm.models(settings()),
    pull: async (model) => {
      if (!/^[\w./:-]{1,100}$/.test(model)) throw new Error('not a model name');
      const r = await fetch('http://127.0.0.1:11434/api/pull', { method: 'POST', body: JSON.stringify({ name: model, stream: false }), signal: AbortSignal.timeout(60 * 60 * 1000) });
      if (!r.ok) throw new Error('Ollama could not download it');
      llm.clear(); return true;
    },
  });
}
const engine = async () => (hub ||= await import(pathToFileURL(path.join(__dirname, '..', 'engine', 'hub.mjs')).href));
const arg = (name) => { const i = process.argv.indexOf(`--${name}`); return i < 0 ? undefined : process.argv[i + 1]; };

const calls = {
  recipes: (h) => h.loadRecipes(),
  tools: (h) => h.tools(),
  settings: (h) => h.getSettings(),
  readiness: (h) => h.readiness(),
  readinessUpdates: (h) => h.readinessUpdates(),
  readinessFix: (h, what) => h.readinessFix(what),
  setSettings: (h, patch) => h.setSettings(patch),
  list: (h) => h.listInstances(),
  scan: (h) => h.scan(),
  install: (h, recipeId, opts) => h.install(recipeId, opts),
  adopt: (h, dir, opts) => h.adopt(dir, opts),
  update: (h, id, patch) => h.update(id, patch),
  start: (h, id) => h.start(id),
  stop: (h, id) => h.stop(id),
  forget: (h, id) => h.forget(id),
  tail: (h, id, lines) => h.tail(id, lines),
  dataDir: (h) => h.dataDir(),
  // Stability Matrix import (engine/library.mjs)
  smFind: async (_h, dir) => (await lib()).findLibraries(dir),
  smPreview: async (h, dir) => (await lib()).previewLibrary(h, dir),
  smImport: async (h, dir) => (await lib()).importLibrary(h, dir),
  // downloads from the Hub browser and the extension
  downloads: (h) => h.listDownloads(),
  sortDownload: (h, id, folder) => h.sortDownload(id, folder),
  // shared models (links) and pictures
  modelLinks: (h, id) => h.modelLinks(id),
  shareAction: (h, id, what) => h.shareAction(id, what),
  bringPictures: (h, id) => h.bringPicturesOver(id),
  pictureSources: (h) => h.pictureSources(),
  pictures: (h, labels, limit) => { const src = h.pictureSources().filter((s) => !labels || labels.includes(s.dir)); return h.recentPictures(src.map((s) => ({ dir: s.dir, label: s.label })), Math.min(Number(limit) || 48, 120)); },
  // looking after apps
  hubVersion: () => ({ hub: app.getVersion(), electron: process.versions.electron, node: process.versions.node }),
  appVersion: (h, id) => h.appVersion(id),
  appScan: (h, id) => h.appScan(id),
  appFix: (h, id) => h.appFix(id),
  appUpdate: (h, id) => h.appUpdate(id),
  appRebuild: (h, id) => h.appRebuild(id),
  appReinstall: (h, id) => h.appReinstall(id),
  appBackup: (h, id) => h.appBackup(id),
  appBackups: (h, id) => h.appBackups(id),
  appCopy: (h, id, o) => h.appCopy(id, o),
  updateTool: (h, id) => h.updateTool(id),
  // where Python, the package cache and .NET come from (engine/runtime.mjs), and Pinokio apps converted into recipes (engine/pinokio.mjs)
  runtimeInfo: (h, o) => h.runtimeInfo({ sizes: !!o?.sizes }),
  envText: async (_h, obj) => (await import(pathToFileURL(path.join(__dirname, '..', 'engine', 'runtime.mjs')).href)).formatEnv(obj),
  packageList: (h, id) => h.packageList(id),
  packageOutdated: (h, id) => h.packageOutdated(id),
  packageInstall: (h, id, specs, o) => h.packageInstall(id, String(specs), { indexUrl: o?.indexUrl ? String(o.indexUrl) : undefined, upgrade: !!o?.upgrade }),
  packageUninstall: (h, id, name) => h.packageUninstall(id, String(name)),
  termOpen: (h, id) => h.termOpen(id),
  termSend: (h, id, line) => h.termSend(id, String(line)),
  termClose: (h, id) => h.termClose(id),
  termWindow: (h, id) => h.termWindow(id),
  clearCache: (h) => h.clearCache(),
  openComfyDesktop: (h) => h.openComfyDesktop(),
  flagsGet: (h, id) => h.flagsGet(String(id)),
  flagsPick: (h, id, group, index) => h.flagsPick(String(id), String(group), Number(index)),
  flagsDrop: (h, id, text) => h.flagsDrop(String(id), String(text)),
  flagsAdd: (h, id, text) => h.flagsAdd(String(id), String(text)),
  flagsClear: (h, id) => h.flagsClear(String(id)),
  flagsSync: (h, id, how) => h.flagsSync(String(id), String(how)),
  desktopInstalls: (h) => h.desktopInstalls(),
  desktopConnect: (h, ids) => h.desktopConnect(Array.isArray(ids) ? ids.map(String) : undefined),
  comfyDesktopApp: (h) => h.comfyDesktopApp(),
  npmProjects: (h, id) => h.npmProjects(id),
  npmList: (h, id, p) => h.npmList(id, String(p)),
  npmOutdated: (h, id, p) => h.npmOutdated(id, String(p)),
  npmInstall: (h, id, p, specs) => h.npmInstall(id, String(p), String(specs || '')),
  npmUninstall: (h, id, p, name) => h.npmUninstall(id, String(p), String(name)),
  disks: (h) => h.disks(),
  locate: (h, recipeId, picked) => h.locate(String(recipeId), String(picked)),
  migrate: (h, recipeId, dir, o) => h.migrate(String(recipeId), String(dir), { copy: !!o?.copy, root: o?.root ? String(o.root) : undefined }),
  agentBrain: (h) => h.agentBrain(),
  agentBuild: (h) => h.agentBuild(),
  agentSettings: async () => (await agentSetup()).view(),
  agentSave: async (_h, patch) => (await agentSetup()).save(patch),
  agentKey: async (_h, provider, key) => (await agentSetup()).setKey(String(provider), String(key || '')),
  agentModels: async () => (await agentSetup()).models(),
  agentPull: async (_h, model) => (await agentSetup()).pull(String(model)),
  agentAsk: async (h, o) => { const a = await agentSetup(); return h.agentAsk({ question: String(o?.question || ''), history: Array.isArray(o?.history) ? o.history : [], app: o?.app ? String(o.app) : null, withReport: !!o?.withReport, llm: a.llm, settings: a.settings() }); },
  comfyDesktopManage: (h, action) => h.comfyDesktopManage(String(action)),
  pinokioConvert: (h, url) => h.pinokioConvert(String(url)),
  pinokioRemove: (h, id) => h.pinokioRemove(String(id)),
  // remote GPU servers (engine/remote.mjs, provider list from shared/compute.mjs); keys live in the system key store, never in the list
  remoteProviders: async () => (await remote()).providers(),
  remoteList: async () => (await remote()).list(),
  remoteAdd: async (_h, o) => (await remote()).add(o),
  remoteRemove: async (_h, id) => (await remote()).remove(id),
  remoteTest: async (_h, id) => (await remote()).test(id),
  extStatus: () => ({ running: !!rcv, port: rcv?.port || null, chrome: path.join(__dirname, '..', 'extension', 'dist', 'chrome'), firefox: path.join(__dirname, '..', 'extension', 'dist', 'firefox') }),
};
ipcMain.handle('hub', async (_e, name, ...args) => {
  const h = await engine();
  if (!Object.hasOwn(calls, name)) throw new Error(`unknown call ${name}`);
  return calls[name](h, ...args);
});
// ---- VIOLINET Tech account (shared/account.mjs) and what the apps need (shared/deps.mjs). The sign-in token is kept encrypted with the
// system key store (safeStorage) in the hub's data folder, and never goes to the window.
const shared = (f) => import(pathToFileURL(path.join(__dirname, '..', 'shared', f)).href);
let account = null;
async function getAccount() {
  if (account) return account;
  const { Account, defaultDeviceName } = await shared('account.mjs');
  const file = path.join((await engine()).dataDir(), 'account.json');
  let cur = {};
  try { const raw = fs.readFileSync(file); cur = JSON.parse(safeStorage.isEncryptionAvailable() ? safeStorage.decryptString(raw) : raw.toString('utf8')); } catch { cur = {}; }
  const store = {
    get: () => cur, set: (a) => { cur = a; },
    save: async () => { const j = JSON.stringify(cur); fs.writeFileSync(file, safeStorage.isEncryptionAvailable() ? safeStorage.encryptString(j) : j, { mode: 0o600 }); },
  };
  account = new Account(store, { deviceName: defaultDeviceName(require('node:os')), clientName: 'Violifuse Hub' });
  return account;
}
const accountCalls = {
  status: (a) => a.status(), login: (a, b) => a.login(b), logout: (a) => a.logout(), devices: (a) => a.devices(),
  revokeDevice: (a, id) => a.revokeDevice(id), revokeOthers: (a) => a.revokeOthers(),
  providers: (a) => a.providers(), googleBegin: (a) => a.googleBegin(), googleStatus: (a) => a.googleStatus(),
};
ipcMain.handle('account', async (_e, name, ...args) => {
  if (!Object.hasOwn(accountCalls, name)) throw new Error(`unknown call ${name}`);
  const a = await getAccount();
  if (name === 'status') await a.verify();
  return accountCalls[name](a, ...args);
});
ipcMain.handle('deps', async (_e, name, id) => {
  const d = await shared('deps.mjs');
  if (name === 'check') return d.checkDeps(['git', 'uv', 'node', 'python']);
  if (name === 'install' && d.DEPS[String(id)]) return d.installDep(String(id));
  throw new Error('unknown call');
});
// Thumbnails and "show in folder" only for pictures inside a folder the Hub lists as a picture source.
const thumbCache = new Map();
async function pictureOk(file) {
  const h = await engine(); const f = path.resolve(String(file)).toLowerCase();
  if (!/\.(png|jpe?g|webp|gif|bmp)$/.test(f)) return false;
  return h.pictureSources().some((s) => { const d = path.resolve(s.dir).toLowerCase() + path.sep; return f.startsWith(d); });
}
ipcMain.handle('thumb', async (_e, file) => {
  if (!(await pictureOk(file))) throw new Error('not a picture in a Hub picture folder');
  const key = `${file}|${fs.statSync(file).mtimeMs}`;
  if (!thumbCache.has(key)) {
    const img = await nativeImage.createThumbnailFromPath(file, { width: 240, height: 240 });
    thumbCache.set(key, img.toDataURL());
    if (thumbCache.size > 400) thumbCache.delete(thumbCache.keys().next().value);
  }
  return thumbCache.get(key);
});
ipcMain.handle('reveal', async (_e, file) => { if (await pictureOk(file)) shell.showItemInFolder(path.resolve(file)); });
// The shared output library (SVIG style): view one picture full size, and crop it into a new PNG beside it. The original is never
// changed; a PNG's text chunks (prompt, workflow, parameters) are carried into the crop.
const pngtext = () => import(pathToFileURL(path.join(__dirname, '..', 'engine', 'pngtext.mjs')).href);
const MIME = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif', bmp: 'image/bmp' };
ipcMain.handle('picture', async (_e, file) => {
  if (!(await pictureOk(file))) throw new Error('not a picture in a Hub picture folder');
  const buf = fs.readFileSync(file);
  const img = nativeImage.createFromBuffer(buf); const { width, height } = img.getSize();
  return { src: `data:${MIME[path.extname(file).slice(1).toLowerCase()]};base64,${buf.toString('base64')}`, width, height, keys: (await pngtext()).textKeys(buf) };
});
ipcMain.handle('crop', async (_e, file, box) => {
  if (!(await pictureOk(file))) throw new Error('not a picture in a Hub picture folder');
  const buf = fs.readFileSync(file);
  const img = nativeImage.createFromBuffer(buf); const { width, height } = img.getSize();
  if (!width) throw new Error('this picture cannot be opened for cropping');
  const x = Math.max(0, Math.round(box?.x)), y = Math.max(0, Math.round(box?.y));
  const w = Math.min(width - x, Math.round(box?.width)), h = Math.min(height - y, Math.round(box?.height));
  if (!(w >= 8 && h >= 8)) throw new Error('the crop is too small');
  const t = await pngtext();
  const out = t.cropName(path.resolve(file), (f) => fs.existsSync(f));
  fs.writeFileSync(out, t.carryText(buf, img.crop({ x, y, width: w, height: h }).toPNG()), { flag: 'wx' });
  return { file: out, width: w, height: h, keys: t.textKeys(fs.readFileSync(out)) };
});
ipcMain.handle('liveDownloads', () => [...liveDownloads.values()]);
ipcMain.handle('openUrl', (_e, url) => { if (!/^https:\/\//.test(String(url))) throw new Error('only https addresses open here'); return shell.openExternal(url); });
let popout = null;
ipcMain.handle('popoutDownloads', () => {
  if (popout && !popout.isDestroyed()) { popout.focus(); return; }
  popout = new BrowserWindow({ width: 480, height: 600, minWidth: 360, minHeight: 300, backgroundColor: '#070B24', title: 'Violifuse Hub: downloads', autoHideMenuBar: true, alwaysOnTop: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  popout.loadFile(path.join(__dirname, 'renderer', 'index.html'), { hash: 'downloads', query: { popout: '1' } });
});
ipcMain.handle('pickFolder', async () => (await dialog.showOpenDialog(win, { properties: ['openDirectory', 'createDirectory'] })).filePaths[0] || null);
ipcMain.handle('pickFile', async () => (await dialog.showOpenDialog(win, { properties: ['openFile'], filters: process.platform === 'win32' ? [{ name: 'Programs', extensions: ['exe', 'bat', 'cmd'] }] : [] })).filePaths[0] || null);
ipcMain.handle('openFolder', (_e, dir) => (fs.existsSync(dir) ? shell.openPath(dir) : 'missing'));
ipcMain.handle('openApp', (_e, url, title, id) => {
  if (!/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(url)) throw new Error('only local apps open here');
  const w = new BrowserWindow({ width: 1400, height: 900, backgroundColor: '#070B24', title, autoHideMenuBar: true,
    webPreferences: { partition: `persist:app-${id}`, contextIsolation: true, sandbox: true } });
  w.loadURL(url);
  w.webContents.setWindowOpenHandler(({ url: u }) => { if (/^https?:/.test(u)) shell.openExternal(u); return { action: 'deny' }; });
});

// taskbar identity: groups the window under one icon and lets a pinned shortcut keep the Hub's icon
if (process.platform === 'win32') app.setAppUserModelId('ai.violinettech.violifusehub');
app.whenReady().then(async () => {
  const h = await engine();
  win = new BrowserWindow({ width: 1240, height: 820, minWidth: 900, minHeight: 600, backgroundColor: '#070B24', icon: path.join(__dirname, 'icon.png'), title: 'Violifuse Hub', autoHideMenuBar: true,
    show: !arg('screenshot') || arg('screen') === 'browse',   // the browser pane only paints in a window that is on screen
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true } });
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  require('./comfyram').setup({ ipcMain, app, globalShortcut, send: (name, data) => { if (win && !win.isDestroyed()) win.webContents.send(`guardian:${name}`, data); } });
  pane = require('./browser').setup({ ipcMain, getWin: () => win, incomingDir: path.join(h.dataDir(), 'incoming'), onFile: (i) => h.ingestFile(i), send: broadcastBrowser });
  try {
    const { startReceiver } = await import(pathToFileURL(path.join(__dirname, '..', 'engine', 'receiver.mjs')).href);
    rcv = await startReceiver({ version: app.getVersion(), onFile: (i) => h.ingestFile(i) });
  } catch (e) { console.error('browser-extension door not started:', e.message); }
  h.events.on('downloads', () => { for (const w of BrowserWindow.getAllWindows()) if (!w.isDestroyed() && w.webContents.getURL().startsWith('file:')) w.webContents.send('hub:downloads'); });
  h.events.on('log', (id, line) => win?.webContents.send('hub:log', id, line));
  h.events.on('changed', () => win?.webContents.send('hub:changed'));
  h.events.on('term', (id, text) => win?.webContents.send('hub:term', id, text));
  await win.loadFile(path.join(__dirname, 'renderer', 'index.html'), { hash: arg('screen') || '' });
  if (arg('screenshot')) {
    if (arg('eval')) await new Promise((r) => setTimeout(r, 800)).then(() => win.webContents.executeJavaScript(arg('eval')).catch((e) => console.error('eval failed:', e.message)));   // test only: e.g. click a button first
    await new Promise((r) => setTimeout(r, Number(arg('wait') || 2500)));
    fs.writeFileSync(arg('screenshot'), (await win.webContents.capturePage()).toPNG());
    // The browser pane is a separate surface, so it is not in the window picture; save it and where it sits, to be laid over it.
    if (pane?.view && pane.view.getBounds().width > 1) {
      const wc = pane.view.webContents;
      fs.writeFileSync(arg('screenshot') + '.view.txt', JSON.stringify({ url: wc.getURL(), title: wc.getTitle(), loading: wc.isLoading(), bounds: pane.view.getBounds() }));
      const img = await Promise.race([wc.capturePage().catch(() => null), new Promise((r) => setTimeout(() => r(null), 8000))]);   // never hang the test
      if (img) { fs.writeFileSync(arg('screenshot') + '.view.png', img.toPNG()); fs.writeFileSync(arg('screenshot') + '.view.json', JSON.stringify(pane.view.getBounds())); }
    }
    app.quit();
  }
});
app.on('window-all-closed', () => { rcv?.close(); hub?.closeTerminals(); app.quit(); });
