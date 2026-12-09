// Screens and panels added on top of app.js: disks, "find and migrate", the npm side of packages, the memory screen and the Hub agent.
'use strict';
const gb = (n) => (n / 1e9).toFixed(0) + ' GB';
function diskSelect(drives, onPick) {
  const sel = el('select', {}, el('option', { value: '' }, 'Default'), ...drives.map((d) => el('option', { value: d.root }, `${d.root} (${gb(d.free)} free of ${gb(d.total)})`)));
  sel.onchange = () => onPick(drives.find((d) => d.root === sel.value) || null);
  return sel;
}

function migratePanel(r, drives) {
  const out = el('div', { class: 'stackmini' });
  let root;
  const bring = (btn, dir, copy) => guard(btn, async () => {
    btn.textContent = copy ? 'Copying…' : 'Adding…';
    const x = await call('migrate', r.id, dir, { copy, root });
    toast(`${x.instance.name} is in My apps`); current = 'apps'; draw();
  });
  const find = (pick) => (e) => guard(e.target, async () => {
    const picked = await pick(); if (!picked) return;
    const found = await call('locate', r.id, picked);
    if (!found.length) { out.replaceChildren(el('div', { class: 'small err' }, `No ${r.name} install found there.`)); return; }
    out.replaceChildren(el('label', { class: 'field' }, 'Disk for a copy', diskSelect(drives, (d) => { root = d?.folder; })),
      ...found.map((f) => el('div', { class: 'stackmini' }, el('div', { class: 'mono dim' }, f.dir),
        f.added ? el('div', { class: 'small dim' }, 'Already in My apps.') : !f.python ? el('div', { class: 'small warn' }, 'No Python environment found next to it.') : el('div', { class: 'row' },
          el('button', { class: 'btn small primary', onclick: (ev) => bring(ev.target, f.dir, false) }, 'Use it where it is'),
          el('button', { class: 'btn small', title: 'Copies the program, add-ons and settings and builds it a fresh environment', onclick: (ev) => bring(ev.target, f.dir, true) }, 'Copy into the Hub')))),
      el('div', { class: 'small dim' }, 'A copy leaves models and pictures in the old folder: move those into the model folder before deleting it.'));
  });
  return el('div', { class: 'stackmini' },
    el('div', { class: 'row' }, el('span', { class: 'small dim' }, 'Already have it? Find and migrate:'),
      el('button', { class: 'btn small', onclick: find(() => window.hub.pickFolder()) }, 'From a folder'),
      el('button', { class: 'btn small', onclick: find(() => window.hub.pickFile()) }, 'From its .exe')),
    out);
}

function npmPanel(i) {
  const box = el('div', { class: 'stackmini' });
  call('npmProjects', i.id).then((projects) => {
    if (!projects.length) return;
    const project = el('select', {}, ...projects.map((p) => el('option', { value: p }, p === '.' ? 'app folder' : p)));
    const spec = el('input', { type: 'text', placeholder: 'add: name or name@1.2 (empty = install what the app asks for)' });
    const rows = el('div', { class: 'pkgs' }); const note = el('div', { class: 'small dim' });
    let list = []; let newer = {};
    const change = (btn, fn) => guard(btn, async () => { note.textContent = 'working, see the log'; try { await fn(); toast(`${i.name}: packages updated`); } finally { await load(); } });
    const old = (p) => newer[p.name] && newer[p.name] !== p.version;
    const paint = () => rows.replaceChildren(...list.map((p) => el('div', { class: 'row small' }, el('span', { class: 'mono' }, p.name), el('span', { class: 'dim' }, p.version || `not installed (${p.wanted})`),
      old(p) ? el('span', { class: 'warn' }, `newest ${newer[p.name]}`) : null, el('span', { class: 'spacer' }),
      old(p) ? el('button', { class: 'btn small', disabled: i.running, onclick: (e) => change(e.target, () => call('npmInstall', i.id, project.value, `${p.name}@${newer[p.name]}`)) }, 'Upgrade') : null,
      el('button', { class: 'btn small', disabled: i.running, onclick: (e) => { if (confirm(`Remove ${p.name} from ${i.name}?`)) change(e.target, () => call('npmUninstall', i.id, project.value, p.name)); } }, 'Remove'))));
    async function load() { try { list = await call('npmList', i.id, project.value); note.textContent = `${list.length} packages`; paint(); } catch (e) { note.textContent = lastLine(e); } }
    project.onchange = () => { newer = {}; load(); };
    box.append(el('b', { class: 'small' }, 'Node packages (npm)'), project,
      el('div', { class: 'field-row' }, spec, el('button', { class: 'btn small primary', disabled: i.running, onclick: (e) => change(e.target, () => call('npmInstall', i.id, project.value, spec.value)) }, 'Install')),
      el('div', { class: 'row' }, el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { note.textContent = 'asking npm'; newer = await call('npmOutdated', i.id, project.value); note.textContent = `${Object.keys(newer).length} have a newer version`; paint(); }) }, 'Check for newer'), note),
      rows);
    load();
  }).catch(() => {});
  return box;
}

// ---------- Memory: ComfyRAM Manager in a frame that stays loaded once opened ----------
function showGuardian(on) {
  const f = document.getElementById('guardian');
  if (on && !f.getAttribute('src')) f.src = '../../comfyram/index.html';
  f.hidden = !on;
}
async function renderMemory() { return el('div'); }

// ---------- Hub agent ----------
/** Reply text with **bold** shown as bold (nothing else is interpreted, and no HTML is ever inserted). */
const rich = (text) => String(text || "").split(/\*\*(.+?)\*\*/g).map((part, k) => (k % 2 ? el("strong", {}, part) : part));
const talk = [];
let agentApp = '';
async function renderAgent() {
  const [view, brain, apps] = await Promise.all([call('agentSettings'), call('agentBrain'), call('list')]);
  const s = view.settings;
  const save = async (patch) => { await call('agentSave', patch); draw(); };
  const provider = el('select', { onchange: (e) => save({ provider: e.target.value, model: '' }) }, ...view.providers.map((p) => el('option', { value: p.id, selected: p.id === s.provider }, p.label)));
  const model = el('select', {}, el('option', { value: s.model }, s.model || 'loading…'));
  const modelNote = el('div', { class: 'small dim' });
  const pull = el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { e.target.textContent = 'Downloading… (several GB)'; await call('agentPull', model.value); draw(); }) }, 'Download this model');
  pull.hidden = true;
  call('agentModels').then(async ({ models, live, error }) => {
    if (!models.length) { model.replaceChildren(el('option', { value: '' }, 'no models')); modelNote.textContent = error || ''; return; }
    const pick = models.some((m) => m.id === s.model) ? s.model : (models.find((m) => m.installed !== false) || models[0]).id;
    model.replaceChildren(...models.map((m) => el('option', { value: m.id, selected: m.id === pick }, `${m.label || m.id}${m.installed === false ? ' (not downloaded)' : m.free ? ' (free)' : ''}`)));
    pull.hidden = !(s.provider === 'ollama' && models.find((m) => m.id === pick)?.installed === false);
    if (!live) modelNote.textContent = `Could not ask the provider: ${error}`;
    if (pick !== s.model) await call('agentSave', { model: pick });
  }).catch((e) => { modelNote.textContent = lastLine(e); });
  model.onchange = () => save({ model: model.value });
  const creativity = el('input', { type: 'range', min: 0, max: 1, step: 0.1, value: s.creativity, onchange: (e) => call('agentSave', { creativity: Number(e.target.value) }) });
  const effort = view.effort ? el('label', { class: 'field' }, 'Effort', el('select', { onchange: (e) => call('agentSave', { effort: e.target.value }) }, ...['low', 'medium', 'high'].map((v) => el('option', { value: v, selected: v === s.effort }, v)))) : null;
  const chosen = view.providers.find((p) => p.id === s.provider);
  const key = el('input', { type: 'password', placeholder: chosen.hasKey ? 'a key is saved' : 'paste your own key' });
  const keyRow = chosen.local ? null : el('div', { class: 'field-row' }, key, el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { await call('agentKey', s.provider, key.value); toast('Saved in the system key store'); draw(); }) }, 'Save key'));
  const app = el('select', {}, el('option', { value: '' }, 'No particular app'), ...apps.map((i) => el('option', { value: i.id, selected: i.id === agentApp }, i.name)));
  app.onchange = () => { agentApp = app.value; };
  const withReport = el('input', { type: 'checkbox', checked: view.local });
  const log = el('div', { class: 'chat' }, ...talk.map((m) => el('div', { class: 'msg' + (m.role === 'user' ? ' me' : '') }, ...rich(m.content), m.sources?.length ? el('div', { class: 'small dim' }, `From: ${m.sources.join(', ')}`) : null)));
  const box = el('textarea', { rows: 3, placeholder: 'e.g. Forge Neo will not start. What is wrong?' });
  const send = el('button', { class: 'btn primary', onclick: (e) => guard(e.target, async () => {
    const question = box.value.trim(); if (!question) return;
    e.target.textContent = 'Thinking…';
    try {
      const r = await call('agentAsk', { question, app: app.value || null, withReport: withReport.checked, history: talk.map(({ role, content }) => ({ role, content })) });
      talk.push({ role: 'user', content: question }, { role: 'assistant', content: r.answer, sources: r.sources }); draw();
    } finally { e.target.textContent = 'Ask'; }
  }) }, 'Ask');
  return el('div', { class: 'stack' },
    el('div', { class: 'card' }, el('div', { class: 'row' }, el('label', { class: 'field' }, 'Provider', provider), el('label', { class: 'field', style: 'flex:1' }, 'Model', model), pull),
      keyRow, el('div', { class: 'row' }, el('label', { class: 'field' }, 'Creativity', creativity), effort), modelNote,
      el('div', { class: 'row' }, el('span', { class: 'small dim' }, brain ? `Brain: ${brain.apps} read-me files, built ${new Date(brain.builtAt).toLocaleDateString()}${brain.missing.length ? `; none found for ${brain.missing.join(', ')}` : ''}` : 'Brain not built yet (it builds on the first question).'), el('span', { class: 'spacer' }),
        el('button', { class: 'btn small', onclick: (e) => guard(e.target, async () => { e.target.textContent = 'Reading…'; await call('agentBuild'); draw(); }) }, brain ? 'Rebuild brain' : 'Build brain'))),
    el('div', { class: 'card' }, log,
      el('div', { class: 'row' }, el('label', { class: 'field' }, 'About', app), el('label', { class: 'check' }, withReport, 'Include its log and environment report')),
      view.local ? null : el('div', { class: 'small warn' }, 'This provider is online: your question, read-me passages and, if ticked, the report are sent to it. Keys and your home folder name are removed from the report.'),
      box, el('div', { class: 'row' }, send, talk.length ? el('button', { class: 'btn small', onclick: () => { talk.length = 0; draw(); } }, 'Clear') : null)));
}

// ---------- Launch options as buttons, in step with Comfy Desktop ----------
const flagsOpen = new Set();
function flagsPanel(i) {
  const box = el('div', { class: 'stackmini' }, el('div', { class: 'small dim' }, 'loading…'));
  const show = (s) => {
    const dk = s.desktop;
    const setNow = (fn) => (e) => guard(e.target, async () => { const n = await fn(); if (n.note) toast(n.note, /Saved here|open/i.test(n.note)); show(n); });
    const rows = s.groups.map((g) => el('div', { class: 'stackmini' }, el('div', { class: 'small dim' }, g.label + (g.multi ? ' (any)' : '')),
      el('div', { class: 'row wrap' }, ...g.options.map((o, n) => el('button', { class: 'btn small' + (o.on ? ' primary' : ''), title: o.hint || '', onclick: setNow(() => call('flagsPick', i.id, g.id, n)) }, o.label)))));
    const custom = el('input', { type: 'text', class: 'mono', placeholder: '--option value' });
    box.replaceChildren(...[
      dk ? el('div', { class: 'stackmini' },
        el('div', { class: 'row' }, el('span', { class: 'small' }, `Comfy Desktop starts "${dk.name}" with: `), el('span', { class: 'mono small' }, dk.theirs || 'nothing extra'), el('span', { class: 'spacer' }),
          !dk.synced ? el('span', { class: 'pill' }, 'not in step') : dk.inSync ? el('span', { class: 'pill ok' }, 'in step') : el('span', { class: 'pill warn' }, 'differs')),
        dk.open ? el('div', { class: 'small warn' }, 'Comfy Desktop is open: close it to send options to it.') : null,
        el('div', { class: 'row' },
          !dk.synced ? el('button', { class: 'btn small primary', title: "Use Comfy Desktop's options here and keep both the same from now on.", onclick: setNow(() => call('flagsSync', i.id, 'pull')) }, 'Sync with Comfy Desktop') : null,
          dk.synced ? el('button', { class: 'btn small', title: "Take Comfy Desktop's options.", onclick: setNow(() => call('flagsSync', i.id, 'pull')) }, 'Get from Comfy Desktop') : null,
          dk.synced ? el('button', { class: 'btn small', title: 'Write these options into Comfy Desktop.', onclick: setNow(() => call('flagsSync', i.id, 'push')) }, 'Send to Comfy Desktop') : null,
          dk.synced ? el('button', { class: 'btn small', title: 'Stop keeping them the same: Comfy Desktop keeps its own, these are added on top.', onclick: setNow(() => call('flagsSync', i.id, 'stop')) }, 'Stop syncing') : null)) : null,
      s.hasButtons ? null : el('div', { class: 'small dim' }, 'No ready-made buttons for this app yet. Add an option below if it needs one.'),
      ...rows,
      s.other.length ? el('div', { class: 'stackmini' }, el('div', { class: 'small dim' }, 'Other options (press to remove)'),
        el('div', { class: 'row wrap' }, ...s.other.map((t) => el('button', { class: 'btn small', title: 'Remove', onclick: setNow(() => call('flagsDrop', i.id, t)) }, `✕ ${t}`)))) : null,
      el('details', {}, el('summary', { class: 'small' }, 'Add another option'),
        el('div', { class: 'row' }, custom, el('button', { class: 'btn small', onclick: setNow(async () => { const n = await call('flagsAdd', i.id, custom.value); custom.value = ''; return n; }) }, 'Add'))),
      el('div', { class: 'row' }, el('span', { class: 'small dim' }, 'Used the next time it starts.'), el('span', { class: 'spacer' }),
        s.args ? el('button', { class: 'btn small', onclick: setNow(() => call('flagsClear', i.id)) }, 'Clear all') : null),
    ].filter(Boolean));
  };
  call('flagsGet', i.id).then(show).catch((e) => box.replaceChildren(el('div', { class: 'small err' }, lastLine(e))));
  return box;
}

// Comfy Desktop's installs: which are connected to the Hub, and a button for the rest.
function desktopInstallsList(onChange) {
  const box = el('div', { class: 'stackmini' });
  call('desktopInstalls').then((list) => {
    if (!list.length) return;
    const todo = list.filter((d) => d.found && !d.connected);
    box.replaceChildren(...[el('div', { class: 'small dim' }, 'Its installs'),
      ...list.map((d) => el('div', { class: 'row small' }, el('span', {}, d.name), d.version ? el('span', { class: 'dim' }, d.version) : null, el('span', { class: 'spacer' }),
        !d.found ? el('span', { class: 'pill warn' }, 'folder missing') : d.connected ? el('span', { class: 'pill ok' }, 'connected')
          : el('button', { class: 'btn small primary', onclick: (e) => guard(e.target, async () => { const r = await call('desktopConnect', [d.id]); toast(r[0]?.error ? r[0].error : `${d.name} is in My apps`, !!r[0]?.error); onChange(); }) }, 'Connect'))),
      todo.length > 1 ? el('div', { class: 'row' }, el('button', { class: 'btn small primary', onclick: (e) => guard(e.target, async () => { const r = await call('desktopConnect'); toast(`${r.filter((x) => !x.error).length} connected`); onChange(); }) }, 'Connect all')) : null].filter(Boolean));
  }).catch(() => {});
  return box;
}
