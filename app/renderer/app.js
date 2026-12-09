// Violifuse Hub screens. Plain DOM over window.hub (preload.js); no framework.
'use strict';
const call = (name, ...args) => window.hub.call(name, ...args);

function el(tag, props = {}, ...kids) {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (k === 'class') n.className = v;
    else if (k in n && k !== 'list') n[k] = v;
    else n.setAttribute(k, v === true ? '' : v);
  }
  for (const c of kids.flat()) if (c !== null && c !== undefined && c !== false) n.append(c.nodeType ? c : document.createTextNode(String(c)));
  return n;
}
let browseNote = null;   // the browser pane is drawn above the page, so toasts would be hidden under it: say it in the bar instead
function toast(msg, bad) {
  if (current === 'browse' && browseNote) { browseNote.textContent = msg; browseNote.className = 'small ' + (bad ? 'err' : 'ok'); return; }
  VioletUI.toast(msg, { kind: bad ? 'err' : 'ok' });
}
async function guard(btn, fn) {
  if (btn) btn.disabled = true;
  try { return await fn(); } catch (e) { toast(String(e.message || e).replace(/^Error invoking remote method 'hub': Error: /, ''), true); } finally { if (btn) btn.disabled = false; }
}

// ---------- terminal drawer (one shell per app, kept while the Hub is open) ----------
const termText = new Map(); const termHist = []; let termFor = null; let histAt = 0;
const byId = (id) => document.getElementById(id);
const termPaint = () => { const pre = byId('term-body'); pre.textContent = termText.get(termFor) || ''; pre.scrollTop = pre.scrollHeight; };
async function showTerm(i) {
  termFor = i.id; byId('term').hidden = false; byId('log').hidden = true; logFor = null;
  byId('term-title').textContent = `Terminal: ${i.name}`;
  await guard(null, () => call('termOpen', i.id)); termPaint(); byId('term-input').focus();
}
window.hub.onTerm((id, text) => { termText.set(id, ((termText.get(id) || '') + text.replace(/\x1b\[[0-9;?]*[A-Za-z]/g, '')).slice(-60000)); if (id === termFor) termPaint(); });
byId('term-input').addEventListener('keydown', (e) => {
  if (e.key === 'Enter') { const v = e.target.value; e.target.value = ''; if (v) termHist.push(v); histAt = termHist.length; termText.set(termFor, (termText.get(termFor) || '') + v + '\n'); termPaint(); guard(null, async () => { await call('termOpen', termFor); await call('termSend', termFor, v); }); }
  else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') { e.preventDefault(); histAt = Math.max(0, Math.min(termHist.length, histAt + (e.key === 'ArrowUp' ? -1 : 1))); e.target.value = termHist[histAt] || ''; }
});
byId('term-window').onclick = () => guard(null, () => call('termWindow', termFor));
byId('term-stop').onclick = () => guard(null, async () => { await call('termClose', termFor); await call('termOpen', termFor); });
byId('term-close').onclick = () => { byId('term').hidden = true; termFor = null; };

// ---------- package manager ----------
const pkgOpen = new Set();
function packagePanel(i) {
  return el('div', { class: 'stackmini' }, el('b', { class: 'small' }, 'Python packages (uv)'), pyPanel(i), npmPanel(i));
}
function pyPanel(i) {
  const box = el('div', { class: 'stackmini' });
  const filter = el('input', { type: 'text', placeholder: 'filter' });
  const spec = el('input', { type: 'text', placeholder: 'add: name or name==1.2 (several allowed)' });
  const index = el('input', { type: 'text', placeholder: 'index address (only if not PyPI)' });
  const rows = el('div', { class: 'pkgs' });
  const note = el('div', { class: 'small dim' }, 'reading');
  let list = []; let newer = {};
  const paint = () => rows.replaceChildren(...list.filter((p) => p.name.toLowerCase().includes(filter.value.toLowerCase())).map((p) => el('div', { class: 'row small' },
    el('span', { class: 'mono' }, p.name), el('span', { class: 'dim' }, p.version), newer[p.name] ? el('span', { class: 'warn' }, `newest ${newer[p.name]}`) : null, el('span', { class: 'spacer' }),
    newer[p.name] ? el('button', { class: 'btn small', disabled: i.running, onclick: (e) => change(e.target, () => call('packageInstall', i.id, p.name, { upgrade: true })) }, 'Upgrade') : null,
    el('button', { class: 'btn small', disabled: i.running, onclick: (e) => { if (confirm(`Remove ${p.name} from ${i.name}? The app may stop working without it.`)) change(e.target, () => call('packageUninstall', i.id, p.name)); } }, 'Remove'))));
  async function load() {
    try { list = await call('packageList', i.id); note.textContent = `${list.length} packages${i.running ? '. Stop the app to change them.' : ''}`; paint(); }
    catch (e) { note.textContent = lastLine(e); }
  }
  function change(btn, fn) { return guard(btn, async () => { note.textContent = 'working, see the log'; try { await fn(); toast(`${i.name}: packages updated`); } finally { await load(); } }); }
  filter.oninput = paint;
  box.append(
    el('div', { class: 'field-row' }, spec, el('button', { class: 'btn small primary', disabled: i.running, onclick: (e) => change(e.target, () => call('packageInstall', i.id, spec.value, { indexUrl: index.value.trim() })) }, 'Install')),
    index,
    el('div', { class: 'field-row' }, filter, el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => {
      note.textContent = 'asking the index'; newer = await call('packageOutdated', i.id); note.textContent = `${Object.keys(newer).length} have a newer version`;
      list.sort((a, b) => !!newer[b.name] - !!newer[a.name] || a.name.localeCompare(b.name)); paint();
    }) }, 'Check for newer')),
    note, rows);
  load();
  return box;
}

// ---------- log drawer ----------
let logFor = null;
async function showLog(id, title) {
  logFor = id;
  byId('term').hidden = true; termFor = null;
  document.getElementById('log').hidden = false;
  document.getElementById('log-title').textContent = `Log: ${title}`;
  const pre = document.getElementById('log-body');
  pre.textContent = await call('tail', id, 400);
  pre.scrollTop = pre.scrollHeight;
}
document.getElementById('log-close').onclick = () => { document.getElementById('log').hidden = true; logFor = null; };
window.hub.onLog((id, line) => {
  if (id !== logFor) return;
  const pre = document.getElementById('log-body');
  const atEnd = pre.scrollTop + pre.clientHeight >= pre.scrollHeight - 8;
  pre.textContent += line + '\n';
  if (atEnd) pre.scrollTop = pre.scrollHeight;
});

// ---------- screens ----------
const SCREENS = {
  apps: { icon: '▣', title: 'My apps', sub: 'Start, stop and open every image app on this computer.', render: renderApps },
  install: { icon: '+', title: 'Install', sub: 'Each app installs from its own official source, into its own folder, with its own Python.', render: renderInstall },
  find: { icon: '⌕', title: 'Find installs', sub: 'Apps already on this computer. Adding one changes nothing in its folder.', render: renderFind },
  import: { icon: '⇩', short: 'Stability Matrix', title: 'Import Stability Matrix', sub: 'Bring your Stability Matrix packages, models and picture folders over. Nothing in it is changed, moved or copied.', render: renderImport },
  memory: { icon: '▤', title: 'Memory', sub: 'ComfyRAM Manager: watch VRAM and RAM, free them, and check running processes.', render: renderMemory },
  agent: { icon: '✦', title: 'Hub agent', sub: 'Ask about the apps, or why an install or an environment is not working.', render: renderAgent },
  browse: { icon: '◎', title: 'Browser', sub: 'CivitAI, Hugging Face and Tensor.art. What you download goes straight into your model folders.', render: renderBrowse },
  extension: { icon: '⧉', title: 'Browser extension', sub: 'Chrome and Firefox: models you download there are filed into the same folders.', render: renderExtension },
  pictures: { icon: '▦', title: 'Pictures', sub: 'Everything your apps have made, in one place.', render: renderPictures },
  downloads: { icon: '↧', title: 'Downloads', sub: 'Everything being installed, updated or downloaded, and what has been filed.', render: renderDownloads },
  deps: { icon: '⚒', title: 'Dependencies', sub: 'Versions, scan, update and fix for the Hub and for each installed app.', render: renderDeps },
  remote: { icon: '☁', title: 'Remote GPUs', sub: 'Servers you can use for more graphics power, from the VNet setup hub list.', render: renderRemote },
  trainers: { icon: '◈', title: 'Trainers', sub: 'The training engines behind the Violet trainer, who wrote them and what they are licensed under.', render: renderTrainers },
  settings: { icon: '⚙', title: 'Settings', sub: 'One model folder and one pictures folder for every app.', render: renderSettings },
};
let current = location.hash.slice(1) in SCREENS ? location.hash.slice(1) : 'apps';
const busy = new Set();

function nav() {
  const n = document.getElementById('nav');
  n.replaceChildren(...Object.entries(SCREENS).map(([key, s]) => el('button', {
    'aria-current': key === current ? 'page' : null, onclick: () => { current = key; location.hash = key; draw(); },
  }, el('span', { class: 'ic' }, s.icon), s.short || s.title, key === 'downloads' && activeDownloads() ? el('span', { class: 'badge' }, activeDownloads()) : null)));
}
async function draw() {
  nav();
  const s = SCREENS[current];
  document.getElementById('screen-title').textContent = s.title;
  document.getElementById('screen-sub').textContent = s.sub;
  const box = document.getElementById('screen');
  box.className = 'screen' + (current === 'browse' ? ' fill' : '') + (current === 'memory' ? ' slim' : '');
  showGuardian(current === 'memory');
  slotObserver?.disconnect(); browseNote = null;
  if (current !== 'browse') window.hub.browser('hide').catch(() => {});
  try { box.replaceChildren(await s.render()); } catch (e) { box.replaceChildren(el('div', { class: 'empty' }, String(e.message || e))); }
}
window.hub.onChanged(() => { if (current === 'apps' && !document.querySelector('details.tools[open]')) draw(); else if (current === 'deps' || current === 'downloads') { if (current === 'deps') draw(); else drawDownloadsBody(); } });
let slotObserver = null; let dlBox = null; const liveDl = new Map();

const activeDownloads = () => [...liveDl.values()].filter((d) => d.state === 'downloading').length;
function statusPill(i) {
  if (i.op) return el('span', { class: 'pill run' }, i.op);
  if (busy.has(i.id)) return el('span', { class: 'pill run' }, 'working');
  if (i.ready) return el('span', { class: 'pill ok' }, i.external ? 'running (started outside the Hub)' : 'running');
  if (i.running) return el('span', { class: 'pill run' }, 'starting');
  return el('span', { class: 'pill' }, 'stopped');
}

const openImport = () => { current = 'import'; location.hash = 'import'; draw(); };
const smButton = () => el('button', { class: 'btn', onclick: openImport }, 'Import Stability Matrix');

async function renderApps() {
  const list = await call('list');
  const links = await Promise.all(list.map((i) => (i.canLink && i.shared?.method === 'link' ? call('modelLinks', i.id).catch(() => []) : null)));
  if (!list.length) {
    return el('div', { class: 'empty' }, 'No apps yet. ',
      el('button', { class: 'btn', onclick: () => { current = 'install'; draw(); } }, 'Install one'), ' or ',
      el('button', { class: 'btn', onclick: () => { current = 'find'; draw(); } }, 'find the ones you have'), ' or ', smButton());
  }
  return el('div', { class: 'stack' }, el('div', { class: 'row' }, el('span', { class: 'spacer' }), smButton()), el('div', { class: 'grid' }, list.map((i, n) => {
    const startBtn = el('button', { class: 'btn primary', disabled: i.running || busy.has(i.id), onclick: (e) => run(e.target, i, 'start') }, 'Start');
    const stopBtn = el('button', { class: 'btn', disabled: !i.running, onclick: (e) => run(e.target, i, 'stop') }, 'Stop');
    const openBtn = el('button', { class: 'btn', disabled: !i.ready, onclick: () => window.hub.openApp(i.url + '/', i.name, i.id) }, 'Open');
    const share = (key, label) => el('label', { class: 'check' },
      el('input', { type: 'checkbox', checked: !!i.shared?.[key], disabled: i.running,
        onchange: (e) => guard(null, async () => { await call('update', i.id, { shared: { ...i.shared, [key]: e.target.checked } }); draw(); }) }), label);
    return el('div', { class: 'card' },
      el('div', { class: 'row' }, el('h2', {}, i.name), el('span', { class: 'spacer' }), statusPill(i)),
      el('div', { class: 'dim small' }, `${i.recipe}${i.ref ? ' ' + i.ref : ''}${i.adopted ? ' · added from this computer' : ''}${i.torch === 'cpu' ? ' · CPU' : ''}${i.port ? ' · port ' + i.port : ''}`),
      el('div', { class: 'mono dim' }, i.dir),
      versionLine(i),
      el('div', { class: 'row' }, share('models', 'Shared models'), share('outputs', 'Shared pictures')),
      modelSharing(i, links[n]),
      el('details', { class: 'tools', open: toolsOpen.has(i.id), ontoggle: (e) => (e.target.open ? toolsOpen.add(i.id) : toolsOpen.delete(i.id)) }, el('summary', { class: 'small' }, 'Tools: packages, terminal, scan, update, backup, copy'), appTools(i)),
      i.comfyDesktop ? el('div', { class: 'small dim' }, `Comfy Desktop install "${i.comfyDesktop.name}"${i.comfyDesktop.version ? ' · ' + i.comfyDesktop.version : ''}. Starts with Desktop's own options, folders and port.`) : null,
      el('div', { class: 'row' }, startBtn, stopBtn, openBtn,
        i.comfyDesktop?.canOpen ? el('button', { class: 'btn', onclick: (e) => guard(e.target, () => call('openComfyDesktop')) }, 'Open Comfy Desktop') : null,
        el('span', { class: 'spacer' }),
        el('button', { class: 'btn small', onclick: () => showLog(i.id, i.name) }, 'Log'),
        el('button', { class: 'btn small', onclick: () => window.hub.openFolder(i.dir) }, 'Folder'),
        el('button', { class: 'btn small', disabled: i.running, onclick: (e) => guard(e.target, async () => {
          if (!confirm(`Remove ${i.name} from the list? Its folder stays where it is.`)) return;
          await call('forget', i.id); draw();
        }) }, 'Remove')));
  })));
}
async function run(btn, i, what) {
  if (what === 'stop' && i.external && !confirm(`${i.name} was started outside the Hub. Stop it anyway? Anything it is generating is lost.`)) return;
  busy.add(i.id); draw();
  if (what === 'start') showLog(i.id, i.name);
  await guard(btn, async () => {
    const s = await call(what, i.id);
    if (what === 'start') toast(`${i.name} is running on port ${s.port}`);
  });
  busy.delete(i.id); draw();
}

async function renderInstall() {
  const [recipes, settings, tools, drives] = await Promise.all([call('recipes'), call('settings'), call('tools'), call('disks')]);
  const missing = ['git', 'uv'].filter((t) => !tools[t]);
  const head = missing.length ? el('div', { class: 'empty' }, `Needs ${missing.join(' and ')} before anything can install.`) : null;
  const order = { tested: 0, untested: 1, unsupported: 2 };
  const cards = Object.values(recipes).sort((a, b) => order[a.status] - order[b.status] || a.name.localeCompare(b.name)).map((r) => {
    const name = el('input', { type: 'text', value: r.name });
    const dir = el('input', { type: 'text', placeholder: `${settings.installRoot}\\<name>` });
    const torch = el('select', {}, el('option', { value: 'cuda', selected: settings.torch === 'cuda' }, 'NVIDIA GPU'), el('option', { value: 'cpu', selected: settings.torch === 'cpu' }, 'CPU only'));
    const src = el('select', {}, ...SOURCE_OPTS.map(([v, l]) => el('option', { value: v, selected: settings.runtime === v }, l.replace(/ \(.*/, ''))));
    const badge = { tested: el('span', { class: 'pill ok' }, 'ready'), untested: el('span', { class: 'pill warn' }, 'not tested yet'), unsupported: el('span', { class: 'pill err' }, 'coming later') }[r.status];
    const disk = diskSelect(drives, (d) => { dir.value = d ? `${d.folder}\\${r.id}` : ''; });
    const go = el('button', { class: 'btn primary', disabled: r.status === 'unsupported' || missing.length > 0, onclick: (e) => guard(e.target, async () => {
      if (r.status === 'untested' && !confirm(`${r.name} has not been tested in Violifuse Hub yet. Install anyway?`)) return;
      toast(`Installing ${name.value}. This downloads a few GB and can take a while.`);
      e.target.textContent = 'Installing…';
      const inst = await call('install', r.id, { name: name.value.trim() || r.name, dir: dir.value.trim() || undefined, torch: torch.value, runtime: src.value });
      toast(`${inst.name} is installed`);
      current = 'apps'; draw();
    }) }, 'Install');
    const drop = r.local ? el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { await call('pinokioRemove', r.id); toast(`${r.name} removed from the list`); draw(); }) }, 'Remove') : null;
    const ref = r.ref && /^[0-9a-f]{40}$/.test(r.ref) ? r.ref.slice(0, 10) : r.ref;
    return el('div', { class: 'card' },
      el('div', { class: 'row' }, el('h2', {}, r.name), el('span', { class: 'spacer' }), r.kind ? el('span', { class: 'pill' }, r.kind) : null, badge),
      el('div', { class: 'dim' }, r.blurb || ''),
      el('div', { class: 'dim small' }, `Licence ${r.license}${ref ? ' · version ' + ref : ''}${r.python ? ' · Python ' + r.python : ''}${r.runtime === 'dotnet' ? ' · .NET ' + r.dotnet : ''}`),
      r.notes ? el('div', { class: 'small warn' }, r.notes) : null,
      r.status === 'unsupported' ? null : el('div', { class: 'row' },
        el('label', { class: 'field', style: 'flex:1' }, 'Name', name),
        r.torch ? el('label', { class: 'field' }, 'Runs on', torch) : null,
        el('label', { class: 'field' }, 'Python from', src)),
      r.status === 'unsupported' ? null : el('label', { class: 'field' }, 'Disk', disk),
      r.status === 'unsupported' ? null : el('label', { class: 'field' }, 'Folder (empty = default)',
        el('div', { class: 'field-row' }, dir, el('button', { class: 'btn small', onclick: async () => { const d = await window.hub.pickFolder(); if (d) dir.value = d; } }, 'Choose'))),
      el('div', { class: 'row' }, go, drop),
      r.status === 'unsupported' ? null : migratePanel(r, drives));
  });
  return el('div', {}, head, el('div', { class: 'grid' }, pinokioCard(), cards));
}

// A Pinokio app's repository, read (never run) and turned into a recipe: its app code and Python packages only, no Node, no
// Conda, no per-app copy of torch. Anything the converter cannot vouch for is listed and nothing is written.
function pinokioCard() {
  const url = el('input', { type: 'text', placeholder: 'https://github.com/pinokiofactory/<app>' });
  const out = el('div', { class: 'stackmini' });
  const go = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
    if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+/.test(url.value.trim())) throw new Error('give the GitHub address of a Pinokio app');
    e.target.textContent = 'Reading…';
    try {
      const r = await call('pinokioConvert', url.value.trim());
      if (r.problems) { out.replaceChildren(el('div', { class: 'small err' }, 'Cannot be installed without Pinokio\'s extra tools:'), ...r.problems.map((p) => el('div', { class: 'small' }, '• ' + p))); return; }
      toast(`${r.recipe.name} added to the list below`); draw();
    } finally { e.target.textContent = 'Convert'; }
  }) }, 'Convert');
  return el('div', { class: 'card' },
    el('div', { class: 'row' }, el('h2', {}, 'Pinokio app'), el('span', { class: 'spacer' }), el('span', { class: 'pill' }, 'pinokio')),
    el('div', { class: 'small dim' }, 'Paste the GitHub address of a Pinokio app. Its install script is read, not run: the app\'s code and Python packages are kept, Pinokio\'s Node, Conda and extra copies of torch are left out. It then installs like any other app.'),
    el('div', { class: 'field-row' }, url, go), out);
}

async function renderFind() {
  const found = await call('scan');
  const manual = el('div', { class: 'card' }, el('h2', {}, 'Add a folder'),
    el('div', { class: 'dim small' }, 'Pick the folder of an app you installed some other way.'),
    el('div', { class: 'row' }, el('button', { class: 'btn', onclick: (e) => guard(e.target, async () => {
      const d = await window.hub.pickFolder(); if (!d) return;
      const i = await call('adopt', d); toast(`${i.name} added`); current = 'apps'; draw();
    }) }, 'Choose folder')));
  const cards = found.map((f) => el('div', { class: 'card' },
    el('div', { class: 'row' }, el('h2', {}, f.name), el('span', { class: 'spacer' }), el('span', { class: 'pill' }, f.source)),
    el('div', { class: 'dim small' }, f.recipeName), el('div', { class: 'mono dim' }, f.dir),
    f.python ? null : el('div', { class: 'small warn' }, 'No Python environment found next to it, so it cannot be started from here.'),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', disabled: !f.python, onclick: (e) => guard(e.target, async () => {
      const i = await call('adopt', f.dir, { name: f.name }); toast(`${i.name} added`); draw();
    }) }, 'Add'))));
  const sm = el('div', { class: 'card' }, el('h2', {}, 'Stability Matrix'),
    el('div', { class: 'dim small' }, 'Bring its packages, models and picture folders over in one go.'),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => { current = 'import'; location.hash = 'import'; draw(); } }, 'Import Stability Matrix setup')));
  return el('div', { class: 'grid' }, sm, manual, cards.length ? cards : el('div', { class: 'empty' }, 'Nothing new found.'));
}

async function renderSettings() {
  const depsBox = el('div'); drawDeps(depsBox);
  const accountBox = el('div');
  import('./account-ui.mjs').then((m) => m.mountAccount(accountBox, {
    status: () => window.hub.account('status'), login: (b) => window.hub.account('login', b), logout: () => window.hub.account('logout'),
    devices: () => window.hub.account('devices'), revokeDevice: (id) => window.hub.account('revokeDevice', id), revokeOthers: () => window.hub.account('revokeOthers'),
    google: { providers: () => window.hub.account('providers'), begin: () => window.hub.account('googleBegin'), status: () => window.hub.account('googleStatus') },
  })).catch((e) => { accountBox.textContent = 'The account could not be loaded: ' + (e.message || e); });
  const [s, tools, data] = await Promise.all([call('settings'), call('tools'), call('dataDir')]);
  const field = (key, label, hint) => {
    const inp = el('input', { type: 'text', value: s[key] });
    const pick = el('button', { class: 'btn small', onclick: async () => { const d = await window.hub.pickFolder(); if (d) inp.value = d; } }, 'Choose');
    return el('label', { class: 'field', 'data-key': key }, label, el('div', { class: 'field-row' }, inp, pick), hint ? el('span', { class: 'small' }, hint) : null);
  };
  const fields = [
    field('modelsRoot', 'Model folder', 'Every app reads checkpoints, LoRAs and VAEs from here (folder names as in Stability Matrix).'),
    field('outputsRoot', 'Pictures folder', 'Each app saves into its own subfolder here.'),
    field('installRoot', 'Where new apps install'),
  ];
  const torch = el('select', {}, el('option', { value: 'cuda', selected: s.torch === 'cuda' }, 'NVIDIA GPU'), el('option', { value: 'cpu', selected: s.torch === 'cpu' }, 'CPU only'));
  const drives = await call('disks');
  const save = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
    const patch = { torch: torch.value };
    for (const f of fields) patch[f.dataset.key] = f.querySelector('input').value.trim();
    await call('setSettings', patch); toast('Saved');
  }) }, 'Save');
  return el('div', { class: 'grid' },
    el('div', { class: 'card' }, el('h2', {}, 'Folders'), fields, el('label', { class: 'field' }, 'Disk for new apps', diskSelect(drives, (d) => { if (d) fields[2].querySelector('input').value = d.folder; })), el('label', { class: 'field' }, 'New apps run on', torch), el('div', { class: 'row' }, save)),
    await runtimeCard(s),
    el('div', { class: 'card' }, el('h2', {}, 'Tools'), depsBox,
      el('div', { class: 'dim small' }, 'Hub data: ', el('span', { class: 'mono' }, data))),
    el('div', { class: 'card' }, el('h2', {}, 'Account'), accountBox));
}

// Where every app's Python, package cache and .NET come from, and the variables every app starts with. Each app keeps its own
// packages in its own folder either way; this only decides whose interpreter and download cache they are built from.
const SOURCE_OPTS = [['violifuse', 'Violifuse runtimes (own Python, shared cache)'], ['system', 'This computer (Python already installed)']];
async function runtimeCard(s) {
  const info = await call('runtimeInfo');
  const src = el('select', {}, ...SOURCE_OPTS.map(([v, l]) => el('option', { value: v, selected: s.runtime === v }, l)));
  const dirIn = (v) => el('input', { type: 'text', value: v });
  const rootIn = dirIn(s.runtimesRoot), hfIn = dirIn(s.hfHome);
  const pick = (inp) => el('button', { class: 'btn small', onclick: async () => { const d = await window.hub.pickFolder(); if (d) inp.value = d; } }, 'Choose');
  const env = el('textarea', { rows: 4, class: 'mono', placeholder: 'NAME=value, one per line. An app\'s own variables win over these.', value: await call('envText', s.env) });
  const sizes = el('span', { class: 'small dim' });
  const save = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
    await call('setSettings', { runtime: src.value, runtimesRoot: rootIn.value.trim(), hfHome: hfIn.value.trim(), env: env.value });
    toast('Saved. Apps use it the next time they start or install.'); draw();
  }) }, 'Save');
  const measure = el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => {
    const r = await call('runtimeInfo', { sizes: true });
    sizes.textContent = `Pythons ${fmtBytes(r.sizes.python)} · package cache ${fmtBytes(r.sizes.uvCache)} · .NET ${fmtBytes(r.sizes.dotnet)}`;
  }) }, 'Measure');
  const clear = el('button', { class: 'btn small', title: 'Delete downloaded packages kept for reuse. Installed apps keep working.', onclick: (e) => guard(e.target, async () => {
    if (!confirm('Clear the shared download cache?\n\nInstalled apps keep working. The next install downloads its packages again.')) return;
    toast('Cache: ' + await call('clearCache')); sizes.textContent = '';
  }) }, 'Clear download cache');
  return el('div', { class: 'card' }, el('h2', {}, 'Runtimes'),
    el('div', { class: 'small dim' }, 'Every app keeps its own packages sealed in its own folder. This picks where the Python itself and the download cache come from. An app can choose differently under its Tools.'),
    el('label', { class: 'field' }, 'Python and .NET from', src),
    el('label', { class: 'field' }, 'Runtimes folder (keep it on the same drive as the apps, so the cache can hard-link)', el('div', { class: 'field-row' }, rootIn, pick(rootIn))),
    el('label', { class: 'field' }, 'Hugging Face download cache (one for every app)', el('div', { class: 'field-row' }, hfIn, pick(hfIn))),
    el('label', { class: 'field' }, 'Variables for every app', env),
    el('div', { class: 'small dim' }, '.NET: ', el('span', { class: 'mono' }, info.dotnet || 'not installed (downloaded when an app needs it)')),
    el('div', { class: 'row' }, save, measure, clear, el('button', { class: 'btn small', onclick: () => window.hub.openFolder(info.root) }, 'Open'), sizes));
}

// What the hub needs (git, uv, Python): listed with an Install button for each one that is missing
async function drawDeps(box) {
  let rows;
  try { rows = await window.hub.deps('check'); } catch (e) { box.textContent = 'Could not check: ' + (e.message || e); return; }
  box.replaceChildren(...rows.map((d) => el('div', { class: 'row' }, el('span', { class: 'small' }, d.label + ': ', el('span', { class: d.ok ? 'ok' : 'err' }, d.ok ? (d.version || 'found') : 'not found')),
    d.ok ? null : el('button', { class: 'btn small primary', onclick: (e) => guard(e.target, async () => { const r = await window.hub.deps('install', d.id); toast(r.ok ? d.label + ' installed' : (r.message || 'Not installed')); await drawDeps(box); }) }, 'Install'))));
}

/*
 * Trainers. The Violet trainer does not train by itself: it drives two third-party engines behind one
 * job schema. Their names were taken out of our own identifiers, folders and settings so the product
 * reads as ours, which makes a page that says plainly whose work it is the right place for the credit
 * rather than a thing that went missing. Both are vendored at a pinned commit, never forked.
 */
const TRAINERS = [
  {
    name: 'Fizgig', by: 'Peter Neill', licence: 'Apache-2.0', repo: 'https://github.com/shootthesound/Fizgig',
    ours: 'violet_dit', pin: '88710c6', vendored: '2026-11-08',
    does: 'The DiT engine. Trains Flux.2 Klein, Krea 2 and MiniMax-H3 with its own purpose-built scripts, and supplies the ConvRot int8 dequantiser the quantizer reads.',
    // Read from the vendored NOTICE, not from the badge on the repository page. The headline
    // licence is Apache-2.0, but the project carries parts under other licences and says so, and
    // GPL-3.0 is not something a permissive headline licence absorbs.
    inside: [
      ['musubi-tuner (kohya-ss)', 'Apache-2.0'], ['ai-toolkit (Ostris, LLC)', 'MIT'],
      ['Diffusers / Qwen-Image VAE (HuggingFace)', 'Apache-2.0'],
      ['Z-Image (Tongyi-MAI / Alibaba)', 'Apache-2.0'], ['CLIP tokenizer (OpenAI)', 'MIT'],
      ['ComfyUI — MiniMax H3 model, VAE, sampler; SAM 3.1 segmentation', 'GPL-3.0'],
      ['comfyui-rocm — detect_gpu.py', 'GPL-3.0'],
    ],
  },
  {
    name: 'ai-toolkit', by: 'Ostris, LLC', licence: 'MIT', repo: 'https://github.com/ostris/ai-toolkit',
    ours: 'ai_toolkit', pin: 'beb9482', vendored: '2026-11-08',
    does: 'The broad-coverage engine. Everything the DiT engine does not have a native trainer for.',
    inside: [],
  },
];

async function renderTrainers() {
  const apps = Object.values(await call('recipes')).filter((r) => r.kind === 'trainer');
  const installable = apps.map((r) => el('div', { class: 'card' },
    el('div', { class: 'row' }, el('h2', {}, r.name), el('span', { class: 'spacer' }), el('span', { class: 'pill' + (r.status === 'tested' ? ' ok' : '') }, r.status === 'tested' ? 'tested' : 'not tested yet')),
    el('div', { class: 'small dim' }, r.blurb), el('div', { class: 'small dim' }, 'Licence ', r.license),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => { current = 'install'; location.hash = 'install'; draw(); } }, 'Install'))));
  return el('div', { class: 'grid' }, ...installable, ...TRAINERS.map((t) => el('div', { class: 'card' },
    el('h2', {}, t.name),
    el('p', { class: 'small' }, t.does),
    el('div', { class: 'row' },
      el('span', { class: 'small' }, 'By ', el('b', {}, t.by)),
      el('span', { class: 'small' }, 'Licence ', el('b', {}, t.licence)),
      el('span', { class: 'small' }, 'Vendored ', el('b', {}, t.pin), ' on ', t.vendored)),
    el('p', { class: 'small' }, 'Inside Violet this engine is called ', el('b', {}, t.ours),
      '. The name on this card is the upstream project, which is what the licence is held against.'),
    t.inside && t.inside.length ? el('div', {},
      el('p', { class: 'small' }, el('b', {}, 'Licences inside it'), ', from its own NOTICE. The headline licence above does not cover these:'),
      el('ul', { class: 'small' }, ...t.inside.map(([what, lic]) =>
        el('li', {}, what, ' — ', el('b', { class: lic === 'GPL-3.0' ? 'err' : null }, lic))))) : null,
    el('div', { class: 'row' }, el('a', { class: 'btn small', href: t.repo, target: '_blank', rel: 'noreferrer' }, 'Upstream')))),
  el('div', { class: 'card' },
    el('h2', {}, 'How they are used'),
    el('p', { class: 'small' }, 'Both are vendored: a trimmed copy of the upstream source at a pinned commit, rebuilt by the backend’s own revendor script. Neither is forked, and no Violet change is made inside either copy, so a newer upstream commit is a re-vendor rather than a merge.'),
    el('p', { class: 'small' }, 'A job names a model family; the router picks the engine from that and nothing else. Full licence text ships beside each vendored copy.')));
}

// ---------- Import Stability Matrix ----------
const fmtBytes = (n) => (n >= 1e9 ? (n / 1e9).toFixed(1) + ' GB' : n >= 1e6 ? (n / 1e6).toFixed(0) + ' MB' : n >= 1e3 ? (n / 1e3).toFixed(0) + ' KB' : n + ' B');
const STATUS = {
  ready: ['ok', 'will be added'], 'already-added': ['', 'already added'],
  'not-recognised': ['warn', 'no recipe yet'], 'no-python': ['warn', 'no Python next to it'],
};
let pickedLibs = []; let lastImport = null;

async function renderImport() {
  const [s, found] = await Promise.all([call('settings'), call('smFind')]);
  const dirs = [...new Set([...found, ...pickedLibs])];
  const pick = el('button', { class: 'btn', onclick: (e) => guard(e.target, async () => {
    const d = await window.hub.pickFolder(); if (!d) return;
    const hit = await call('smFind', d);
    if (!hit.length) return toast('That folder is not a Stability Matrix library. Pick the folder called Data, or the folder that holds it.', true);
    pickedLibs = [...new Set([...pickedLibs, ...hit])]; draw();
  }) }, 'Choose the Stability Matrix folder');

  const done = lastImport ? el('div', { class: 'card ok-card' }, el('h2', {}, 'Imported'),
    lastImport.adopted.length ? el('div', { class: 'small' }, 'Added to My apps: ', el('b', {}, lastImport.adopted.join(', '))) : el('div', { class: 'small dim' }, 'No new packages were added.'),
    ...lastImport.skipped.map((k) => el('div', { class: 'small dim' }, `Left out ${k.name}: ${k.why}`)),
    lastImport.modelsRoot ? el('div', { class: 'small' }, 'Model folder is now ', el('span', { class: 'mono' }, lastImport.modelsRoot), ` (${lastImport.modelFiles.toLocaleString()} model files, used where they are).`) : null,
    el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: () => { current = 'apps'; location.hash = 'apps'; draw(); } }, 'See My apps'))) : null;

  const cards = [];
  for (const dir of dirs) {
    const p = await call('smPreview', dir);
    const top = p.models ? Object.entries(p.models.folders).filter(([, v]) => v.files).sort((a, b) => b[1].files - a[1].files) : [];
    const go = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
      e.target.textContent = 'Importing…';
      lastImport = await call('smImport', dir);
      toast(`Imported ${lastImport.adopted.length} package(s) and the model folder`); draw();
    }) }, 'Import everything');
    cards.push(el('div', { class: 'card' },
      el('div', { class: 'row' }, el('h2', {}, 'Stability Matrix library'), el('span', { class: 'spacer' }), el('span', { class: 'pill' }, `${p.packages.length} package${p.packages.length === 1 ? '' : 's'}`)),
      el('div', { class: 'mono dim' }, dir),
      el('div', {}, el('b', { class: 'small' }, 'Packages'),
        ...(p.packages.length ? p.packages.map((k) => el('div', { class: 'row small' }, el('span', {}, k.name), el('span', { class: 'dim' }, k.recipe ? `· ${k.recipe}` : ''), el('span', { class: 'spacer' }), el('span', { class: 'pill ' + STATUS[k.status][0] }, STATUS[k.status][1]))) : [el('div', { class: 'small dim' }, 'None found.')])),
      el('div', {}, el('b', { class: 'small' }, 'Models and LoRAs'),
        p.models ? el('div', {}, el('div', { class: 'small' }, `${p.models.files.toLocaleString()} model files · ${fmtBytes(p.models.bytes)}${p.models.truncated ? ' (counted the first part only)' : ''}`),
          el('div', { class: 'row' }, ...top.slice(0, 8).map(([n, v]) => el('span', { class: 'pill' }, `${n} ${v.files.toLocaleString()}`))),
          el('div', { class: 'small dim' }, 'Used where they are: the Hub points every app at this folder, so nothing is copied and no extra disk space is used.'))
          : el('div', { class: 'small dim' }, 'No Models folder in this library.')),
      el('div', {}, el('b', { class: 'small' }, 'Picture folders'),
        ...(p.outputs.length ? p.outputs.map((o) => el('div', { class: 'row small' }, el('span', {}, o.label), el('span', { class: 'mono dim' }, o.dir), el('span', { class: 'spacer' }), el('button', { class: 'btn small', onclick: () => window.hub.openFolder(o.dir) }, 'Open'))) : [el('div', { class: 'small dim' }, 'None found.')])),
      el('div', { class: 'row' }, go, el('span', { class: 'small dim' }, 'Reads Stability Matrix only; it is never changed.'))));
  }
  const already = s.imported && !lastImport ? el('div', { class: 'card' }, el('h2', {}, 'Imported before'),
    el('div', { class: 'small dim' }, `From ${s.imported.dataDir}, ${new Date(s.imported.at).toLocaleString()}. Importing again adds only what is new.`)) : null;
  return el('div', { class: 'stack' }, done, already,
    dirs.length ? cards : el('div', { class: 'empty' }, 'No Stability Matrix library found on this computer. ', pick),
    dirs.length ? el('div', { class: 'row' }, pick) : null);
}

// ---------- downloads list (Browser and Browser extension screens) ----------
const FOLDERS = ['StableDiffusion', 'Lora', 'LyCORIS', 'VAE', 'ControlNet', 'Embeddings', 'TextEncoders', 'DiffusionModels', 'ESRGAN', 'ClipVision', 'IpAdapter', 'Hypernetwork'];
async function fillDownloads(only) {
  if (!dlBox) return;
  let rec = await call('downloads'); if (only) rec = rec.filter((d) => d.source === only);
  const live = [...liveDl.values()].filter((d) => d.state !== 'done');
  const rows = [
    ...live.map((d) => el('div', { class: 'dl' }, el('span', { class: 'dl-name' }, d.name),
      d.state === 'failed' ? el('span', { class: 'err small' }, d.error) : el('span', { class: 'small dim' }, d.total > 0 ? `${Math.floor(100 * d.received / d.total)}% of ${fmtBytes(d.total)}` : fmtBytes(d.received)))),
    ...rec.slice(0, 6).map((d) => el('div', { class: 'dl' }, el('span', { class: 'dl-name' }, d.name),
      el('span', { class: 'pill ' + (d.folder === '_incoming' ? 'warn' : 'ok') }, d.folder === '_incoming' ? 'not sure where' : d.folder),
      el('span', { class: 'small dim' }, d.label), el('span', { class: 'spacer' }),
      el('select', { onchange: (e) => e.target.value && guard(null, async () => { await call('sortDownload', d.id, e.target.value); toast(`Moved to ${e.target.value}`); }) },
        el('option', { value: '' }, 'Move to…'), ...FOLDERS.filter((f) => f !== d.folder).map((f) => el('option', { value: f }, f))))),
  ];
  dlBox.replaceChildren(...(rows.length ? rows : [el('div', { class: 'small dim' }, 'Nothing downloaded yet.')]));
}
window.hub.onDownloads(() => fillDownloads(current === 'extension' ? 'extension' : undefined));
window.hub.onBrowser((ev) => {
  if (ev.type === 'state' && current === 'browse') {
    const a = document.getElementById('addr'); if (a) a.textContent = ev.url;
    for (const [id, on] of [['b-back', ev.back], ['b-fwd', ev.forward]]) { const b = document.getElementById(id); if (b) b.disabled = !on; }
  } else if (ev.type === 'download') {
    liveDl.set(ev.id, ev); if (ev.state === 'done') setTimeout(() => { liveDl.delete(ev.id); fillDownloads(); }, 800); else fillDownloads();
  }
});

// ---------- Browser ----------
async function renderBrowse() {
  const tabs = await window.hub.browser('tabs');
  const nb = (id, label, what, title) => el('button', { id, class: 'btn small', title, disabled: what === 'back' || what === 'forward', onclick: () => window.hub.browser('nav', what) }, label);
  const slot = el('div', { class: 'slot' });
  dlBox = el('div', { class: 'dlstrip' });
  browseNote = el('span', { class: 'small dim' }, 'Sign in with an email address here; some providers block sign-in inside other apps.');
  const send = (cmd) => { const r = slot.getBoundingClientRect(); return window.hub.browser(cmd, { rect: { x: r.x, y: r.y, width: r.width, height: r.height }, url: tabs[0].url }); };
  const root = el('div', { class: 'browse' },
    el('div', { class: 'row' }, ...tabs.map((t) => el('button', { class: 'btn small', onclick: () => window.hub.browser('go', t.url).catch((e) => toast(e.message, true)) }, t.label)),
      el('span', { class: 'spacer' }), nb('b-back', '‹', 'back', 'Back'), nb('b-fwd', '›', 'forward', 'Forward'), nb('b-rel', '⟳', 'reload', 'Reload'), nb('b-ext', 'Open in my browser', 'external')),
    el('div', { class: 'row' }, el('span', { id: 'addr', class: 'mono dim addr' }, ''), el('span', { class: 'spacer' }), browseNote),
    slot, dlBox);
  setTimeout(() => {   // not requestAnimationFrame: that never fires in a hidden window, which is how the screenshot test runs
    send('show').catch((e) => toast(String(e.message || e), true));
    slotObserver = new ResizeObserver(() => send('bounds').catch(() => {})); slotObserver.observe(slot);
    fillDownloads();
  }, 50);
  return root;
}

// ---------- Browser extension ----------
async function renderExtension() {
  const st = await call('extStatus');
  const copy = (text) => el('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(text); toast('Copied'); } catch { toast('Could not copy; type it in the address bar', true); } } }, 'Copy');
  dlBox = el('div', { class: 'dlstrip' }); fillDownloads('extension');
  const step = (n, ...kids) => el('div', { class: 'row small', style: 'flex-wrap: nowrap; align-items: flex-start' }, el('span', { class: 'pill' }, n), el('span', {}, ...kids));
  return el('div', { class: 'grid' },
    el('div', { class: 'card' }, el('h2', {}, 'Connection'),
      st.running ? el('div', { class: 'small' }, el('span', { class: 'ok' }, 'Listening'), ` for the extension on this computer, port ${st.port}.`) : el('div', { class: 'small err' }, 'Could not start. Ports 47831 to 47835 are all in use.'),
      el('div', { class: 'small dim' }, 'Your browser does the downloading, with your own CivitAI, Hugging Face and Tensor.art sign-in. When a model file finishes, the extension tells the Hub, and the Hub moves it into the right model folder. Only files from those three sites, and only from your Downloads folder, are touched.')),
    el('div', { class: 'card' }, el('h2', {}, 'Chrome'),
      step('1', 'Open ', el('span', { class: 'mono' }, 'chrome://extensions'), ' ', copy('chrome://extensions')),
      step('2', 'Turn on Developer mode (top right).'),
      step('3', 'Click Load unpacked and choose this folder:'),
      el('div', { class: 'mono dim' }, st.chrome),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => window.hub.openFolder(st.chrome) }, 'Open the Chrome folder'))),
    el('div', { class: 'card' }, el('h2', {}, 'Firefox'),
      step('1', 'Open ', el('span', { class: 'mono' }, 'about:debugging#/runtime/this-firefox'), ' ', copy('about:debugging#/runtime/this-firefox')),
      step('2', 'Click Load Temporary Add-on and choose manifest.json in this folder:'),
      el('div', { class: 'mono dim' }, st.firefox),
      el('div', { class: 'small warn' }, 'Firefox removes a temporary add-on when it closes, so do this again after a restart. A permanent one needs Mozilla to sign it, which has not been done.'),
      el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: () => window.hub.openFolder(st.firefox) }, 'Open the Firefox folder'))),
    el('div', { class: 'card', style: 'grid-column: 1 / -1' }, el('h2', {}, 'Filed by the extension'), dlBox));
}

// ---------- shared models: settings or links ----------
const STATE_TEXT = { linked: 'linked', ready: 'will link at start', 'has-files': 'has its own files', 'no-shared-folder': 'no shared folder yet', 'wrong-link': 'points somewhere else' };
function modelSharing(i, rows) {
  if (!i.canLink) return el('div', { class: 'small dim' }, 'Models are shared through the app’s own settings.');
  const method = i.shared?.method === 'link' ? 'link' : 'config';
  const sel = el('select', { disabled: i.running || !i.shared?.models, onchange: (e) => guard(null, async () => { await call('update', i.id, { shared: { ...i.shared, method: e.target.value } }); draw(); }) },
    el('option', { value: 'config', selected: method === 'config' }, 'Settings (the app’s folders are not touched)'),
    el('option', { value: 'link', selected: method === 'link' }, 'Links (its model folders point at the shared ones)'));
  const act = (what, label, primary) => el('button', { class: 'btn small' + (primary ? ' primary' : ''), disabled: i.running, onclick: (e) => guard(e.target, async () => {
    if (what === 'undo' && !confirm('Remove the links and put the original folders back? Your shared files stay where they are.')) return;
    const r = await call('shareAction', i.id, what);
    toast(what === 'bring' ? `Moved ${r.moved} item(s) into the shared folder` : what === 'undo' ? 'Links removed' : 'Linked'); draw();
  }) }, label);
  const hasFiles = (rows || []).some((r) => r.state === 'has-files');
  return el('div', { class: 'stackmini' },
    el('label', { class: 'field' }, 'Share models by', sel),
    method === 'link' && rows ? el('div', { class: 'row small' },
      ...rows.filter((r) => r.state !== 'no-shared-folder').map((r) => el('span', { class: 'pill ' + (r.state === 'linked' ? 'ok' : r.state === 'has-files' || r.state === 'wrong-link' ? 'warn' : ''), title: r.app }, `${r.key}: ${STATE_TEXT[r.state]}${r.state === 'has-files' ? ` (${r.files})` : ''}`)),
      rows.some((r) => r.state === 'no-shared-folder') ? el('span', { class: 'dim' }, `${rows.filter((r) => r.state === 'no-shared-folder').length} other types have no folder in the shared models yet`) : null) : null,
    method === 'link' ? el('div', { class: 'row' }, act('link', 'Link now'), hasFiles ? act('bring', 'Bring my files over', true) : null, act('undo', 'Undo links')) : null,
    method === 'link' && hasFiles ? el('div', { class: 'small dim' }, 'Moving works on the same drive only. Nothing is overwritten; a clash gets a number added.') : null);
}

// ---------- Pictures ----------
let picFilter = null;   // folder path or null for all
let picApp = null;      // app id: only pictures made with that app (set by "Show images")
async function renderPictures() {
  const [s, sources] = await Promise.all([call('settings'), call('pictureSources')]);
  const shown = sources.filter((x) => (picApp ? x.id === picApp : !picFilter || x.dir === picFilter));
  const appName = picApp && (sources.find((x) => x.id === picApp)?.label || picApp).replace(/ \(own folder\)$/, '');
  const only = picApp ? el('div', { class: 'card ok-card' }, el('div', { class: 'row' }, el('b', {}, `Only pictures made with ${appName}`), el('span', { class: 'spacer' }), el('button', { class: 'btn small', onclick: () => { picApp = null; draw(); } }, 'Show every app'))) : null;
  const grid = el('div', { class: 'pics' }, el('div', { class: 'small dim' }, 'Loading…'));
  const root = el('input', { type: 'text', value: s.outputsRoot });
  const top = el('div', { class: 'card' }, el('h2', {}, 'Shared pictures folder'),
    el('div', { class: 'small dim' }, 'Apps that have “Shared pictures” ticked save into a folder of their own name in here, and the pictures from every app show on this page.'),
    el('div', { class: 'field-row' }, root, el('button', { class: 'btn small', onclick: async () => { const d = await window.hub.pickFolder(); if (d) root.value = d; } }, 'Choose'),
      el('button', { class: 'btn small primary', onclick: (e) => guard(e.target, async () => { await call('setSettings', { outputsRoot: root.value.trim() }); toast('Saved. Apps use it the next time they start.'); draw(); }) }, 'Save'),
      el('button', { class: 'btn small', onclick: () => window.hub.openFolder(root.value) }, 'Open')));
  const rows = el('div', { class: 'card' }, el('h2', {}, 'Where pictures are'),
    ...(sources.length ? sources.map((x) => el('div', { class: 'row small' },
      el('button', { class: 'btn small' + (picFilter === x.dir ? ' primary' : ''), onclick: () => { picFilter = picFilter === x.dir ? null : x.dir; picApp = null; draw(); } }, x.label),
      el('span', { class: 'pill ' + (x.shared ? 'ok' : '') }, x.shared ? 'shared' : x.imported ? 'imported' : 'own folder'),
      el('span', { class: 'dim' }, `${x.count.toLocaleString()} picture${x.count === 1 ? '' : 's'}${x.truncated ? '+' : ''}`),
      el('span', { class: 'mono dim' }, x.dir), el('span', { class: 'spacer' }),
      x.id && !x.shared && !x.sharing ? el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { const inst = (await call('list')).find((k) => k.id === x.id); await call('update', x.id, { shared: { ...inst.shared, outputs: true } }); toast(`${x.label} will save into the shared folder`); draw(); }) }, 'Share') : null,
      x.canBring && x.id ? el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { const r = await call('bringPictures', x.id); toast(r.moved ? `Moved ${r.moved} item(s) into the shared folder` : 'Nothing to move'); draw(); }) }, 'Bring old pictures over') : null,
      el('button', { class: 'btn small', onclick: () => window.hub.openFolder(x.dir) }, 'Open')))
      : [el('div', { class: 'small dim' }, 'No picture folders yet. They appear once an app has made a picture.')]));
  // thumbnails, four at a time
  (async () => {
    const pics = await call('pictures', shown.map((x) => x.dir), picApp ? 120 : 48);
    grid.replaceChildren(...(pics.length ? [] : [el('div', { class: 'small dim' }, 'No pictures yet.')]));
    const cells = pics.map((p) => { const img = el('img', { alt: p.name, title: p.path, loading: 'lazy' }); const c = el('button', { class: 'pic', onclick: () => openViewer(p) }, img, el('span', {}, p.name)); grid.append(c); return [p, img]; });
    let next = 0;
    const worker = async () => { for (; next < cells.length;) { const [p, img] = cells[next++]; try { img.src = await window.hub.thumb(p.path); } catch { img.replaceWith(el('div', { class: 'small dim' }, 'no preview')); } } };
    await Promise.all([worker(), worker(), worker(), worker()]);
  })();
  return el('div', { class: 'stack' }, only, picApp ? null : top, picApp ? null : rows, el('div', { class: 'card' }, el('h2', {}, picApp ? `Pictures from ${appName}` : picFilter ? 'Newest from this folder' : 'Newest from every app'), grid));
}

// One picture full size, with a crop box. Saving writes name-crop.png beside it; the original is never changed.
const ASPECTS = [['Free', 0], ['1:1', 1], ['4:3', 4 / 3], ['3:2', 3 / 2], ['16:9', 16 / 9], ['2:3', 2 / 3], ['9:16', 9 / 16]];
async function openViewer(p) {
  let pic;
  try { pic = await window.hub.picture(p.path); } catch (e) { toast(lastLine(e), true); return; }
  const W = pic.width, H = pic.height;
  let box = { x: 0, y: 0, width: W, height: H }, aspect = 0;
  const img = el('img', { src: pic.src, alt: p.name, draggable: false });
  const frame = el('div', { class: 'crop-box' }, ...['nw', 'ne', 'sw', 'se'].map((h) => el('i', { 'data-h': h })));
  const stage = el('div', { class: 'viewer-stage' }, img, frame);
  const size = el('span', { class: 'mono small' });
  const scale = () => img.clientWidth / W;   // picture pixels -> screen pixels
  const place = () => {
    const k = scale();
    Object.assign(frame.style, { left: `${img.offsetLeft + box.x * k}px`, top: `${img.offsetTop + box.y * k}px`, width: `${box.width * k}px`, height: `${box.height * k}px` });
    size.textContent = `${Math.round(box.width)} × ${Math.round(box.height)} of ${W} × ${H}`;
  };
  const fit = (a) => {   // the largest box of that shape, centred
    aspect = a;
    if (!a) box = { x: 0, y: 0, width: W, height: H };
    else { const w = Math.min(W, H * a), h = w / a; box = { x: (W - w) / 2, y: (H - h) / 2, width: w, height: h }; }
    place();
  };
  // drag the box to move it, drag a corner to resize it (keeping the shape when one is picked)
  frame.addEventListener('pointerdown', (e) => {
    e.preventDefault(); frame.setPointerCapture(e.pointerId);
    const h = e.target.dataset.h, k = scale(), start = { ...box }, sx = e.clientX, sy = e.clientY;
    const move = (ev) => {
      const dx = (ev.clientX - sx) / k, dy = (ev.clientY - sy) / k;
      if (!h) { box.x = Math.min(Math.max(0, start.x + dx), W - start.width); box.y = Math.min(Math.max(0, start.y + dy), H - start.height); return place(); }
      const left = h.includes('w'), up = h.includes('n');
      const ax = left ? start.x + start.width : start.x, ay = up ? start.y + start.height : start.y;   // the fixed corner
      let w = Math.max(16, (left ? -1 : 1) * (dx) + start.width), hh = Math.max(16, (up ? -1 : 1) * (dy) + start.height);
      w = Math.min(w, left ? ax : W - ax); hh = Math.min(hh, up ? ay : H - ay);
      if (aspect) { if (w / hh > aspect) w = hh * aspect; else hh = w / aspect; }
      box = { x: left ? ax - w : ax, y: up ? ay - hh : ay, width: w, height: hh };
      place();
    };
    const end = () => { frame.removeEventListener('pointermove', move); frame.removeEventListener('pointerup', end); };
    frame.addEventListener('pointermove', move); frame.addEventListener('pointerup', end);
  });
  const shapes = el('div', { class: 'row' }, ...ASPECTS.map(([label, a]) => el('button', { class: 'btn small' + (a === aspect ? ' primary' : ''), onclick: (e) => { for (const b of shapes.children) b.classList.remove('primary'); e.target.classList.add('primary'); fit(a); } }, label)));
  const close = () => { overlay.remove(); removeEventListener('resize', place); removeEventListener('keydown', onKey); };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  const save = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
    const r = await window.hub.crop(p.path, box);
    toast(`Saved ${r.file.split(/[\\/]/).pop()} (${r.width} × ${r.height})${r.keys.length ? ', keeps ' + r.keys.join(', ') : ''}`);
    close(); if (current === 'pictures') draw();
  }) }, 'Save crop');
  const overlay = el('div', { class: 'viewer', onclick: (e) => { if (e.target === overlay) close(); } },
    el('div', { class: 'viewer-panel' },
      el('div', { class: 'row' }, el('b', {}, p.name), el('span', { class: 'spacer' }), size),
      stage,
      el('div', { class: 'row' }, shapes, el('span', { class: 'spacer' }),
        pic.keys.length ? el('span', { class: 'small dim' }, `keeps ${pic.keys.join(', ')}`) : null,
        el('button', { class: 'btn small', onclick: () => window.hub.reveal(p.path) }, 'Show in folder'),
        el('button', { class: 'btn', onclick: close }, 'Close'), save)));
  document.body.append(overlay);
  addEventListener('resize', place); addEventListener('keydown', onKey);
  if (img.complete) place(); else img.onload = place;
}

// ---------- looking after apps: tools shown on My apps and on the Dependencies screen ----------
const scanResults = new Map();   // app id -> last scan, kept while the window is open
const lastBackup = new Map();    // app id -> last backup made in this window
const toolsOpen = new Set();     // apps whose Tools section is open, so a redraw after an action does not hide the result
const lastLine = (e) => String(e.message || e).replace(/^Error invoking remote method 'hub': Error: /, '');

function versionLine(i) {
  const span = el('span', { class: 'small dim' }, 'version: …');
  call('appVersion', i.id).then((v) => {
    span.textContent = `version ${v.describe || (v.isGit ? v.commit : 'not a git folder')}${v.label ? ' · ' + v.label : ''}${v.pinned && v.describe !== v.pinned ? ` (recipe pins ${v.pinned})` : ''} · ${v.dotnet ? v.dotnet : 'Python ' + (v.python || 'not found')}`;
  }).catch(() => { span.textContent = 'version unknown'; });
  return span;
}

function scanReport(r) {
  const v = r.version || {};
  return el('div', { class: 'stackmini' },
    el('div', { class: 'small' }, el('b', {}, r.ok ? 'No problems found.' : `${r.issues.filter((x) => !x.update).length} problem(s) found.`),
      ` Version ${v.describe || 'unknown'}, Python ${v.python || 'missing'}.`),
    ...r.issues.map((x) => el('div', { class: 'small' }, el('span', { class: 'pill ' + (x.update ? '' : x.fix ? 'warn' : 'err') }, x.update ? 'update' : x.fix ? 'Fix can mend' : 'needs you'), ' ', x.what)),
    r.requirementsNote ? el('div', { class: 'small dim' }, r.requirementsNote) : null,
    r.update && r.update.available === false ? el('div', { class: 'small dim' }, 'Code is the newest version.') : null,
    r.update && r.update.available === null ? el('div', { class: 'small dim' }, `Could not check for a newer version (${r.update.how}).`) : null);
}

/** The buttons for one installed app. Used on My apps and on Dependencies, so both always do the same thing. */
function appTools(i) {
  const noteOf = (n) => el('div', { class: 'small' }, `Backup saved (${fmtBytes(n.bytes)}, version ${n.version || 'unknown'}). `, el('button', { class: 'btn small', onclick: () => window.hub.openFolder(n.dir) }, 'Open it'));
  const out = el('div', { class: 'stackmini' }, lastBackup.has(i.id) ? noteOf(lastBackup.get(i.id)) : null, scanResults.has(i.id) ? scanReport(scanResults.get(i.id)) : null);
  const form = el('div', { hidden: true });
  const busy = !!i.op;
  const stopped = !i.running;
  const act = (label, title, fn, { primary = false, needStop = true, off = false } = {}) => el('button', { class: 'btn small' + (primary ? ' primary' : ''), title,
    disabled: busy || off || (needStop && !stopped), onclick: (e) => guard(e.target, async () => { try { await fn(e.target); } finally { draw(); } }) }, label);

  const scan = act('Scan', 'Look for a broken environment, missing packages and a newer version. Changes nothing.', async () => {
    const r = await call('appScan', i.id); scanResults.set(i.id, r); toast(r.ok ? `${i.name}: no problems` : `${i.name}: ${r.issues.filter((x) => !x.update).length} problem(s)`);
  }, { needStop: false, primary: true });
  const update = act('Update', 'Move the code to the newest version and bring its packages in line.', async () => { const r = await call('appUpdate', i.id); scanResults.delete(i.id); toast(`${i.name}: ${r.message}`); }, { off: !!i.comfyDesktop });
  const fixBtn = act('Fix errors', 'Rebuild a broken environment or install missing packages, then check again.', async () => {
    const r = await call('appFix', i.id); scanResults.delete(i.id);
    toast(r.ok ? `${i.name}: fixed (${r.steps.join(', ') || 'nothing needed'})` : `${i.name}: still has ${r.after.length} problem(s). See the log.`, !r.ok);
  });
  const rebuild = act('Rebuild environment', 'Delete the Python environment and build a new one. Code, models and pictures are not touched.', async () => {
    if (!confirm(`Delete ${i.name}'s Python environment and build a new one?\n\nIts code, custom nodes, models and pictures are not touched. This downloads packages and can take several minutes.`)) return;
    await call('appRebuild', i.id); scanResults.delete(i.id); toast(`${i.name}: environment rebuilt`);
  }, { off: !!i.comfyDesktop });
  const reinstall = act('Delete and reinstall', i.adopted ? 'This app was not installed by the Hub, so the Hub will not delete its folder. Use Rebuild environment.' : 'Back up, delete the app folder and install it again at its pinned version.', async () => {
    if (!confirm(`Delete ${i.name} and install it again?\n\nA backup of its code, custom nodes and settings is taken first and put back over the fresh install. Its environment is rebuilt (downloads packages). Models and pictures kept in shared folders are not touched.\n\nFolder: ${i.dir}`)) return;
    const r = await call('appReinstall', i.id); scanResults.delete(i.id); toast(`${i.name} reinstalled. Backup kept in ${r.backup}`);
  }, { off: !!i.adopted });
  const backup = act('Backup', 'Copy its code, custom nodes and settings, with a note of the exact version and packages. Environment, weights and pictures are left out.', async () => {
    const r = await call('appBackup', i.id);
    lastBackup.set(i.id, r);
    toast(`${i.name}: backup saved`);
  }, { needStop: false });
  const openBackups = el('button', { class: 'btn small', onclick: async () => { const l = await call('appBackups', i.id); if (!l.length) toast('No backups of this app yet'); else window.hub.openFolder(l[0].replace(/[\\/][^\\/]+$/, '')); } }, 'Backups');
  const copy = el('button', { class: 'btn small', disabled: busy || !!i.comfyDesktop, title: 'Copy this app as a new one, for another version or to try something safely.', onclick: () => { form.hidden = !form.hidden; } }, 'Make a copy');
  const images = el('button', { class: 'btn small', onclick: () => { picApp = i.id; picFilter = null; current = 'pictures'; location.hash = 'pictures'; draw(); } }, 'Show images');

  // its own runtime choice and variables (sealed to this app; they win over the Hub-wide ones in Settings)
  const envForm = el('div', { hidden: true });
  const envBtn = el('button', { class: 'btn small', disabled: busy, title: 'Where its Python comes from, and variables only this app starts with.', onclick: async () => {
    if (envForm.hidden && !envForm.childElementCount) {
      const rt = el('select', {}, el('option', { value: '', selected: !i.runtime }, 'Same as the Hub'), ...SOURCE_OPTS.map(([v, l]) => el('option', { value: v, selected: i.runtime === v }, l)));
      const ta = el('textarea', { rows: 4, class: 'mono', placeholder: 'NAME=value, one per line. NAME= with nothing after it removes a Hub-wide one for this app.', value: await call('envText', i.env) });
      const py = el('select', {}, el('option', { value: '' }, "The app's recommended version"), ...['3.10', '3.11', '3.12', '3.13'].map((v) => el('option', { value: v, selected: i.pythonVersion === v }, `Python ${v}`)));
      envForm.append(el('div', { class: 'stackmini' },
        el('label', { class: 'field' }, 'Python from', rt), el('label', { class: 'field' }, 'Python version', py), el('label', { class: 'field' }, 'Variables', ta),
        el('div', { class: 'small dim' }, 'Used the next time it starts. A different Python only takes effect after Rebuild environment.'),
        el('div', { class: 'row' }, act('Save', '', async () => { await call('update', i.id, { runtime: rt.value, env: ta.value, pythonVersion: py.value }); toast(`${i.name}: saved`); }, { primary: true, needStop: false }))));
    }
    envForm.hidden = !envForm.hidden;
  } }, 'Runtime, options and variables');
  const pkgBox = el('div', {}, pkgOpen.has(i.id) ? packagePanel(i) : null);
  const pkgBtn = el('button', { class: 'btn small', disabled: busy, title: 'Everything in its Python environment: add, upgrade, remove.', onclick: () => {
    if (pkgOpen.has(i.id)) { pkgOpen.delete(i.id); pkgBox.replaceChildren(); } else { pkgOpen.add(i.id); pkgBox.replaceChildren(packagePanel(i)); }
  } }, 'Packages');
  const flagBox = el('div', {}, flagsOpen.has(i.id) ? flagsPanel(i) : null);
  const flagBtn = el('button', { class: 'btn small', disabled: busy, title: 'Launch options as buttons. For a Comfy Desktop install they stay the same as in Comfy Desktop.', onclick: () => {
    if (flagsOpen.has(i.id)) { flagsOpen.delete(i.id); flagBox.replaceChildren(); } else { flagsOpen.add(i.id); flagBox.replaceChildren(flagsPanel(i)); }
  } }, 'Launch options');
  const termBtn = el('button', { class: 'btn small', title: 'A shell in its folder with its Python and packages.', onclick: () => showTerm(i) }, 'Terminal');
  const nm = el('input', { type: 'text', value: `${i.name} (copy)` });
  const ref = el('input', { type: 'text', placeholder: 'empty = same version, or a tag such as v0.42.4' });
  form.append(el('div', { class: 'stackmini' },
    el('div', { class: 'small dim' }, 'Copies its code, custom nodes and settings. Models and pictures stay shared, not copied. It gets its own environment, which downloads packages.'),
    el('label', { class: 'field' }, 'Name', nm), el('label', { class: 'field' }, 'Version', ref),
    el('div', { class: 'row' }, act('Create the copy', '', async () => {
      toast('Copying. Building its environment can take several minutes.');
      const r = await call('appCopy', i.id, { name: nm.value.trim(), ref: ref.value.trim() || undefined });
      toast(r.note || `${r.instance.name} created`, !!r.note); current = 'apps'; location.hash = 'apps';
    }, { primary: true, needStop: false }))));
  return el('div', { class: 'stackmini' },
    el('div', { class: 'row' }, scan, update, fixBtn, rebuild, reinstall),
    el('div', { class: 'row' }, flagBtn, pkgBtn, termBtn, envBtn),
    el('div', { class: 'row' }, backup, openBackups, copy, images),
    flagBox, pkgBox, form, envForm, out);
}

// ---------- Dependencies ----------
// Comfy Desktop, the program itself: its version, a newer one, install and update. ComfyUI inside an install is updated by Comfy Desktop.
async function drawDesktop(box) {
  box.replaceChildren(el('h2', {}, 'Comfy Desktop'), el('div', { class: 'small dim' }, 'checking…'));
  let s;
  try { s = await call('comfyDesktopApp'); } catch (e) { box.replaceChildren(el('h2', {}, 'Comfy Desktop'), el('div', { class: 'small err' }, lastLine(e))); return; }
  const manage = (action, label, ask) => el('button', { class: 'btn small primary', disabled: !!s.running, onclick: async (e) => {
    const btn = e.target;
    if (!confirm(ask)) return;
    btn.textContent = 'Working…';
    await guard(btn, async () => { const r = await call('comfyDesktopManage', action); toast(`Comfy Desktop ${r.version} is installed`); });
    drawDesktop(box);
  } }, label);
  const how = ' with Windows Package Manager (a download of a few hundred MB, accepting the package terms)?';
  const pill = !s.installed ? el('span', { class: 'pill' }, 'not installed') : s.running ? el('span', { class: 'pill ok' }, 'open') : el('span', { class: 'pill' }, 'closed');
  box.replaceChildren(...[
    el('div', { class: 'row' }, el('h2', {}, 'Comfy Desktop'), el('span', { class: 'spacer' }), pill),
    s.installed ? el('div', { class: 'small' }, `Version ${s.version || 'unknown'}`, s.updateAvailable ? el('span', { class: 'warn' }, ` · ${s.latest} is available`) : el('span', { class: 'dim' }, s.latest ? ' · up to date' : ' · could not check for a newer one')) : null,
    s.downloaded ? el('div', { class: 'small dim' }, `Comfy Desktop has already downloaded ${s.downloaded} and will install it itself.`) : null,
    s.running && s.updateAvailable ? el('div', { class: 'small warn' }, 'Close Comfy Desktop to update it from here.') : null,
    s.supported ? null : el('div', { class: 'small dim' }, 'Installing and updating it from here works on Windows only.'),
    el('div', { class: 'row' },
      s.supported && !s.installed ? manage('install', 'Install', 'Install Comfy Desktop' + how) : null,
      s.updateAvailable ? manage('update', `Update to ${s.latest}`, `Update Comfy Desktop to ${s.latest}` + how) : null,
      s.installed ? el('button', { class: 'btn small', onclick: (e) => guard(e.target, () => call('openComfyDesktop')) }, 'Open') : null,
      el('button', { class: 'btn small', onclick: () => drawDesktop(box) }, 'Check again')),
    s.installed ? desktopInstallsList(() => draw()) : null,
  ].filter(Boolean));
}

async function renderDeps() {
  const [list, info, deps] = await Promise.all([call('list'), call('hubVersion'), window.hub.deps('check').catch(() => [])]);
  const bad = deps.filter((d) => !d.ok);
  const toolBtn = (label, title, fn, primary) => el('button', { class: 'btn small' + (primary ? ' primary' : ''), title, onclick: (e) => guard(e.target, async () => { await fn(); draw(); }) }, label);
  const hubCard = el('div', { class: 'card' }, el('h2', {}, 'Violifuse Hub'),
    el('div', { class: 'small dim' }, `Version ${info.hub} · Electron ${info.electron} · Node ${info.node}`),
    ...deps.map((d) => el('div', { class: 'row small' }, el('span', {}, d.label), el('span', { class: d.ok ? 'ok' : 'err' }, d.ok ? (d.version || 'found') : 'not found'))),
    el('div', { class: 'row' },
      toolBtn('Scan', 'Look again at what is installed.', async () => toast(bad.length ? `${bad.length} tool(s) missing` : 'Everything the Hub needs is there'), true),
      toolBtn('Fix errors', 'Install what is missing.', async () => { for (const d of bad) { const r = await window.hub.deps('install', d.id); toast(r.ok ? `${d.label} installed` : (r.message || 'Not installed'), !r.ok); } }),
      toolBtn('Update', 'Update uv, Git and Node.js. Python is left alone: each app has its own.', async () => {
        if (!confirm('Update uv, Git and Node.js for this whole computer?')) return;
        for (const id of ['uv', 'git', 'node']) if (deps.find((d) => d.id === id && d.ok)) { const r = await call('updateTool', id); toast(`${id}: ${r.message || (r.ok ? 'up to date' : 'not updated')}`, !r.ok); }
      })),
    el('div', { class: 'small dim' }, 'Tools are not deleted and reinstalled from here: every app depends on them.'));
  const apps = list.map((i) => el('div', { class: 'card' },
    el('div', { class: 'row' }, el('h2', {}, i.name), el('span', { class: 'spacer' }), i.op ? el('span', { class: 'pill run' }, i.op) : i.running ? el('span', { class: 'pill ok' }, 'running') : el('span', { class: 'pill' }, 'stopped')),
    versionLine(i), el('div', { class: 'mono dim' }, i.dir),
    i.running ? el('div', { class: 'small warn' }, 'Running. Scan and Backup work now; stop it to update, fix, rebuild or reinstall.') : null,
    appTools(i)));
  const scanAll = el('button', { class: 'btn', onclick: (e) => guard(e.target, async () => { for (const i of list) { try { scanResults.set(i.id, await call('appScan', i.id)); } catch (err) { toast(`${i.name}: ${lastLine(err)}`, true); } } draw(); }) }, 'Scan all apps');
  const desk = el('div', { class: 'card' }); drawDesktop(desk);
  return el('div', { class: 'stack' }, hubCard, desk, list.length ? el('div', { class: 'row' }, scanAll) : null, ...(apps.length ? apps : [el('div', { class: 'empty' }, 'No apps installed yet.')]));
}

// ---------- Downloads ----------
window.hub.liveDownloads().then((l) => { for (const e of l) liveDl.set(e.id, e); }).catch(() => {});
window.hub.onBrowser((ev) => { if (ev.type === 'download' && current === 'downloads') drawDownloadsBody(); });
window.hub.onDownloads(() => { if (current === 'downloads') drawDownloadsBody(); });
let dlBody = null;
async function drawDownloadsBody() {
  if (!dlBody) return;
  const [rec, apps] = await Promise.all([call('downloads'), call('list')]);
  const live = [...liveDl.values()];
  const working = apps.filter((a) => a.op || busy.has(a.id));
  dlBody.replaceChildren(
    el('div', { class: 'card' }, el('h2', {}, 'Working on'),
      ...(working.length ? working.map((a) => el('div', { class: 'row small' }, el('b', {}, a.name), el('span', { class: 'pill run' }, a.op || 'working'), el('span', { class: 'spacer' }), el('button', { class: 'btn small', onclick: () => showLog(a.id, a.name) }, 'Log'))) : [el('div', { class: 'small dim' }, 'No installs, updates or backups running.')])),
    el('div', { class: 'card' }, el('h2', {}, 'Downloading'),
      ...(live.length ? live.map((d) => {
        const pct = d.total > 0 ? Math.floor(100 * d.received / d.total) : null;
        return el('div', { class: 'stackmini' }, el('div', { class: 'row small' }, el('b', { class: 'dl-name' }, d.name),
          d.state === 'failed' ? el('span', { class: 'err' }, d.error) : d.state === 'done' ? el('span', { class: 'ok' }, `done: ${d.folder}`) : el('span', { class: 'dim' }, `${pct === null ? fmtBytes(d.received) : pct + '% of ' + fmtBytes(d.total)}`),
          el('span', { class: 'spacer' }), d.state === 'failed' ? el('button', { class: 'btn small', onclick: () => { liveDl.delete(d.id); drawDownloadsBody(); } }, 'Dismiss') : null),
          el('div', { class: 'bar' }, el('i', { class: d.state === 'failed' ? 'bad' : '', style: `width:${d.state === 'done' ? 100 : pct ?? 8}%` })));
      }) : [el('div', { class: 'small dim' }, 'Nothing downloading. Downloads from the Browser screen and from Chrome or Firefox appear here.')])),
    el('div', { class: 'card' }, el('h2', {}, 'Filed'),
      ...(rec.length ? rec.slice(0, 30).map((d) => el('div', { class: 'dl' }, el('span', { class: 'dl-name' }, d.name),
        el('span', { class: 'pill ' + (d.folder === '_incoming' ? 'warn' : 'ok') }, d.folder === '_incoming' ? 'not sure where' : d.folder),
        el('span', { class: 'small dim' }, `${fmtBytes(d.size || 0)} · ${d.source === 'extension' ? 'browser extension' : 'Hub browser'} · ${new Date(d.at).toLocaleString()}`),
        el('span', { class: 'spacer' }), el('button', { class: 'btn small', onclick: () => window.hub.openFolder(d.dest.replace(/[\\/][^\\/]+$/, '')) }, 'Open folder'))) : [el('div', { class: 'small dim' }, 'Nothing filed yet.')])));
}
async function renderDownloads() {
  dlBody = el('div', { class: 'stack' });
  drawDownloadsBody();
  const pop = location.search.includes('popout=1') ? null : el('button', { class: 'btn small', onclick: () => window.hub.popoutDownloads() }, 'Open in its own window');
  return el('div', { class: 'stack' }, pop ? el('div', { class: 'row' }, pop) : null, dlBody);
}

// ---------- Remote GPUs ----------
async function renderRemote() {
  const [provs, servers] = await Promise.all([call('remoteProviders'), call('remoteList')]);
  const conn = provs.filter((p) => p.access === 'connectable');
  const label = (id) => provs.find((p) => p.id === id)?.label || id;
  const prov = el('select', {}, ...conn.map((p) => el('option', { value: p.id }, p.label)));
  const name = el('input', { type: 'text', placeholder: 'My RunPod 4090' });
  const url = el('input', { type: 'text', placeholder: 'https://… the engine address the provider gives you' });
  const key = el('input', { type: 'password', placeholder: 'optional', autocomplete: 'off' });
  const add = el('div', { class: 'card' }, el('h2', {}, 'Add a server'),
    el('div', { class: 'small dim' }, 'An address, and a key if it has one. The key goes to this computer’s key store and is never shown or saved in a file again. A key is only sent over https, or to this computer.'),
    el('div', { class: 'row' }, el('label', { class: 'field' }, 'Provider', prov), el('label', { class: 'field', style: 'flex:1' }, 'Name', name)),
    el('label', { class: 'field' }, 'Address', url), el('label', { class: 'field' }, 'Access key', key),
    el('div', { class: 'row' }, el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => { await call('remoteAdd', { name: name.value.trim(), provider: prov.value, url: url.value.trim(), key: key.value }); key.value = ''; toast('Server added'); draw(); }) }, 'Add')));
  const cards = servers.map((s) => {
    const t = s.lastTest;
    return el('div', { class: 'card' },
      el('div', { class: 'row' }, el('h2', {}, s.name), el('span', { class: 'spacer' }), el('span', { class: 'pill' }, label(s.provider)), s.hasKey ? el('span', { class: 'pill ok' }, 'key saved') : null),
      el('div', { class: 'mono dim' }, s.url),
      t ? el('div', { class: 'small' }, el('span', { class: 'pill ' + (t.ok ? 'ok' : 'err') }, t.ok ? 'reachable' : 'not working'), ' ',
        t.ok ? `${t.gpu ? t.gpu + (t.vramGB ? `, ${t.vramGB} GB` : '') : t.note || 'answered'} · ${t.ms} ms` : t.error, el('span', { class: 'dim' }, ` · ${new Date(t.at).toLocaleString()}`)) : el('div', { class: 'small dim' }, 'Not tested yet.'),
      el('div', { class: 'row' },
        el('button', { class: 'btn small primary', onclick: (e) => guard(e.target, async () => { await call('remoteTest', s.id); draw(); }) }, 'Test'),
        el('button', { class: 'btn small', onclick: async () => { try { await navigator.clipboard.writeText(s.url); toast('Address copied'); } catch { toast('Could not copy', true); } } }, 'Copy address'),
        /^https:/.test(s.url) ? el('button', { class: 'btn small', onclick: () => window.hub.openUrl(s.url) }, 'Open in my browser') : null,
        el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { if (!confirm(`Forget ${s.name}? Its saved key is removed too.`)) return; await call('remoteRemove', s.id); draw(); }) }, 'Remove')));
  });
  const kinds = { connectable: 'has an address', pushable: 'starts from its API', notebook: 'browser only' };
  const catalog = el('div', { class: 'card' }, el('h2', {}, 'Where to get a GPU'),
    el('div', { class: 'small dim' }, 'From the VNet setup hub’s compute list. Start a server on the provider, then add the address it gives you above.'),
    ...provs.map((p) => el('div', { class: 'stackmini' }, el('div', { class: 'row' }, el('b', {}, p.label), el('span', { class: 'pill' }, kinds[p.access] || p.access), el('span', { class: 'spacer' }),
      p.consoleUrl ? el('button', { class: 'btn small', onclick: () => window.hub.openUrl(p.consoleUrl) }, 'Open console') : null,
      p.tokenUrl ? el('button', { class: 'btn small', onclick: () => window.hub.openUrl(p.tokenUrl) }, 'Get a key') : null),
      el('div', { class: 'small' }, p.what), p.freeTier ? el('div', { class: 'small dim' }, 'Free: ' + p.freeTier) : null, p.caveat ? el('div', { class: 'small warn' }, p.caveat) : null)));
  return el('div', { class: 'stack' },
    el('div', { class: 'small dim' }, 'Nothing here sends an app’s work to a server yet: this is where servers are kept and tested. A pod you start on a provider bills until you stop it there.'),
    ...(cards.length ? cards : [el('div', { class: 'empty' }, 'No servers yet. Add one below.')]), add, catalog);
}

if (location.search.includes('popout=1')) document.body.classList.add('popout');

draw();
setInterval(() => { if (current === 'apps' && !document.hidden && !document.querySelector('details.tools[open]')) draw(); }, 5000);   // not while Tools is open: a redraw would wipe what is being typed

// ---------- launch window (shared kit: launcher/violet-ui.js + launch.js). Not a gate: Enter is always there. ----------
VioletUI.neural(document.getElementById('neural'));
(async () => {
  const tl = await call('tools').catch(() => ({}));
  await VioletLaunch.start({
    root: document.getElementById('launch'), title: 'Violifuse Hub', skip: document.body.classList.contains('popout') || (location.hash && location.hash !== '#launch'),
    subtitle: 'One place to install, start and look after every image app, with one model folder and one pictures folder.',
    version: `HUB 0.1.0 · ${tl.git ? 'git ' + tl.git.replace(/^git version\s*/, '') : 'git missing'} · ${tl.uv ? 'uv ' + tl.uv.replace(/^uv\s*/, '').split(' ')[0] : 'uv missing'}`,
    bridge: { readiness: () => call('readiness'), updates: () => call('readinessUpdates'), fix: (n) => call('readinessFix', n), openUrl: (u) => window.hub.openUrl(u),
      getShow: async () => (await call('settings')).showLauncher, setShow: (on) => call('setSettings', { showLauncher: on }) },
  });
  const root = document.getElementById('launch');
  root.querySelector('.vl-foot .vl-enter')?.before(el('button', { class: 'btn', onclick: () => { root.hidden = true; openImport(); } }, 'Import Stability Matrix'));
})();
