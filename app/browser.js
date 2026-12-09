// The Hub's own browser: CivitAI, Hugging Face and Tensor.art in a pane inside the window. Anything you download there is filed into
// the model folders the same way the Chrome and Firefox extension does it (engine/ingest.mjs).
//
// The pane shows web pages, so it gets no Node and no preload. It stays on those sites (plus the sign-in providers they use); any other
// address opens in your normal browser. It has its own cookie store, so signing in here never touches your other browsers.
'use strict';
const { WebContentsView, session, shell } = require('electron');
const path = require('node:path');
const fs = require('node:fs');

const TABS = [
  { id: 'civitai', label: 'CivitAI', url: 'https://civitai.com/' },
  { id: 'huggingface', label: 'Hugging Face', url: 'https://huggingface.co/models' },
  { id: 'tensorart', label: 'Tensor.art', url: 'https://tensor.art/models' },
];
const SITES = [/(^|\.)civitai\.(com|red|blue)$/i, /(^|\.)huggingface\.co$/i, /(^|\.)hf\.co$/i, /(^|\.)tensor\.art$/i];
const SIGN_IN = [/^accounts\.google\.com$/i, /(^|\.)github\.com$/i, /(^|\.)discord\.com$/i, /(^|\.)reddit\.com$/i];
const hostOf = (u) => { try { return new URL(u).hostname; } catch { return ''; } };
const allowed = (u) => /^https:/.test(u) && [...SITES, ...SIGN_IN].some((re) => re.test(hostOf(u)));

function setup({ ipcMain, getWin, incomingDir, onFile, send }) {
  let view = null;
  const ensure = () => {
    if (view) return view;
    const win = getWin();
    view = new WebContentsView({ webPreferences: { partition: 'persist:violifuse-browse', sandbox: true, contextIsolation: true, nodeIntegration: false } });
    win.contentView.addChildView(view);
    view.setVisible(false);
    const wc = view.webContents;
    const state = () => send({ type: 'state', url: wc.getURL(), title: wc.getTitle(), back: wc.navigationHistory.canGoBack(), forward: wc.navigationHistory.canGoForward(), loading: wc.isLoading() });
    for (const e of ['did-navigate', 'did-navigate-in-page', 'page-title-updated', 'did-start-loading', 'did-stop-loading']) wc.on(e, state);
    const guard = (e, url) => { if (!allowed(url)) { e.preventDefault(); if (/^https:/.test(url)) shell.openExternal(url); } };
    wc.on('will-navigate', guard); wc.on('will-redirect', guard);
    wc.setWindowOpenHandler(({ url }) => { if (allowed(url)) wc.loadURL(url); else if (/^https:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });

    session.fromPartition('persist:violifuse-browse').on('will-download', (_e, item) => {
      const id = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 5)}`;
      fs.mkdirSync(incomingDir, { recursive: true });
      const part = path.join(incomingDir, `${id}.part`);
      item.setSavePath(part);                                   // set now: Electron would otherwise open a save dialog
      const name = item.getFilename() || path.basename(new URL(item.getURL()).pathname) || 'model';
      const base = { type: 'download', id, name, total: item.getTotalBytes() };
      send({ ...base, state: 'downloading', received: 0 });
      let last = 0;
      item.on('updated', () => { if (Date.now() - last > 400) { last = Date.now(); send({ ...base, state: 'downloading', received: item.getReceivedBytes(), total: item.getTotalBytes() }); } });
      item.once('done', async (_ev, st) => {
        if (st !== 'completed') { fs.rmSync(part, { force: true }); return send({ ...base, state: 'failed', error: st === 'cancelled' ? 'cancelled' : 'the download was interrupted' }); }
        try {
          const rec = await onFile({ src: part, filename: name, url: item.getURL(), finalUrl: (item.getURLChain().at(-1) || ''), referrer: wc.getURL() });
          send({ ...base, state: 'done', folder: rec.folder, label: rec.label, dest: rec.dest });
        } catch (e) { fs.rmSync(part, { force: true }); send({ ...base, state: 'failed', error: String(e.message || e) }); }
      });
    });
    return view;
  };

  const calls = {
    tabs: () => TABS,
    show: ({ rect, url }) => {
      const v = ensure(); v.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) });
      v.setVisible(true);
      if (url && !v.webContents.getURL()) v.webContents.loadURL(url);
    },
    bounds: ({ rect }) => { if (view) view.setBounds({ x: Math.round(rect.x), y: Math.round(rect.y), width: Math.max(1, Math.round(rect.width)), height: Math.max(1, Math.round(rect.height)) }); },
    hide: () => { if (view) view.setVisible(false); },
    go: (url) => { if (!allowed(url)) throw new Error('that address is not one of the Hub browser sites'); ensure().webContents.loadURL(url); },
    nav: (what) => {
      const wc = ensure().webContents;
      if (what === 'back') wc.navigationHistory.goBack(); else if (what === 'forward') wc.navigationHistory.goForward();
      else if (what === 'reload') wc.reload(); else if (what === 'stop') wc.stop();
      else if (what === 'external') { const u = wc.getURL(); if (/^https:/.test(u)) shell.openExternal(u); }
    },
  };
  ipcMain.handle('browser', (_e, name, arg) => { if (!Object.hasOwn(calls, name)) throw new Error(`unknown call ${name}`); return calls[name](arg); });
  return { get view() { return view; }, allowed };
}
module.exports = { setup, TABS, allowed };
