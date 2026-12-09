const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('hub', {
  call: (name, ...args) => ipcRenderer.invoke('hub', name, ...args),
  pickFolder: () => ipcRenderer.invoke('pickFolder'),
  pickFile: () => ipcRenderer.invoke('pickFile'),
  account: (name, ...args) => ipcRenderer.invoke('account', name, ...args),
  deps: (name, id) => ipcRenderer.invoke('deps', name, id),
  openFolder: (dir) => ipcRenderer.invoke('openFolder', dir),
  openApp: (url, title, id) => ipcRenderer.invoke('openApp', url, title, id),
  onLog: (fn) => ipcRenderer.on('hub:log', (_e, id, line) => fn(id, line)),
  onTerm: (fn) => ipcRenderer.on('hub:term', (_e, id, text) => fn(id, text)),
  onChanged: (fn) => ipcRenderer.on('hub:changed', () => fn()),
  liveDownloads: () => ipcRenderer.invoke('liveDownloads'),
  popoutDownloads: () => ipcRenderer.invoke('popoutDownloads'),
  openUrl: (url) => ipcRenderer.invoke('openUrl', url),
  thumb: (file) => ipcRenderer.invoke('thumb', file),
  reveal: (file) => ipcRenderer.invoke('reveal', file),
  picture: (file) => ipcRenderer.invoke('picture', file),
  crop: (file, box) => ipcRenderer.invoke('crop', file, box),
  onDownloads: (fn) => ipcRenderer.on('hub:downloads', () => fn()),
  browser: (name, arg) => ipcRenderer.invoke('browser', name, arg),
  onBrowser: (fn) => ipcRenderer.on('browser:event', (_e, ev) => fn(ev)),
});

// ComfyRAM Manager's own bridge, same names as in the standalone app (comfyram/ is shown in a frame of this window).
contextBridge.exposeInMainWorld('guardian', {
  getStatus: () => ipcRenderer.invoke('guardian', 'get-status'),
  freeVram: () => ipcRenderer.invoke('guardian', 'free-vram'),
  clearRam: () => ipcRenderer.invoke('guardian', 'clear-ram'),
  detectComfy: () => ipcRenderer.invoke('guardian', 'detect-comfy'),
  killAll: () => ipcRenderer.invoke('guardian', 'kill-all'),
  scanSecurity: () => ipcRenderer.invoke('guardian', 'scan-security'),
  getConfig: () => ipcRenderer.invoke('guardian', 'get-config'),
  setAutoGuardian: (enabled) => ipcRenderer.invoke('guardian', 'set-auto-guardian', enabled),
  onStatusUpdate: (cb) => ipcRenderer.on('guardian:status-update', (_e, d) => cb(d)),
  onAutoClean: (cb) => ipcRenderer.on('guardian:auto-clean', (_e, d) => cb(d)),
  onHotkeyClean: (cb) => ipcRenderer.on('guardian:hotkey-clean', (_e, d) => cb(d)),
  onBackendError: (cb) => ipcRenderer.on('guardian:backend-error', (_e, d) => cb(d)),
});
