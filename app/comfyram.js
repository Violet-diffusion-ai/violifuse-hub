// ComfyRAM Manager's main process (comfyram-manager/main.js), inside the Hub: same actions, config, polling and hotkey.
// Nothing runs until the Memory screen has been opened once.
const { execFile } = require('node:child_process');
const path = require('node:path');

const CONFIG = { pollMs: 4000, vramThreshold: 85, autoGuardian: true, cooldownMs: 15000 };
const ACTIONS = { 'get-status': 'Status', 'free-vram': 'Free', 'clear-ram': 'ClearRam', 'detect-comfy': 'Detect', 'kill-all': 'KillAll', 'scan-security': 'SecurityScan' };

function setup({ ipcMain, app, globalShortcut, send }) {
  const dir = path.join(__dirname, '..', 'comfyram', 'scripts').replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  const script = path.join(dir, 'actions.ps1');
  let timer = null; let lastAutoCleanAt = 0; let busy = false;

  const runAction = (action) => new Promise((resolve, reject) => {
    if (process.platform !== 'win32') return reject(new Error('the memory tools work on Windows only'));
    const timeout = action === 'SecurityScan' ? 45000 : 20000;
    execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, '-Action', action], { timeout, windowsHide: true }, (err, stdout, stderr) => {
      if (err) return reject(new Error(stderr || err.message));
      try { resolve(JSON.parse(stdout.trim())); } catch { reject(new Error(`Bad JSON from ${action}: ${stdout}`)); }
    });
  });

  function start() {
    if (timer || process.platform !== 'win32') return;
    timer = setInterval(async () => {
      if (busy) return;
      busy = true;
      try {
        const status = await runAction('Status');
        send('status-update', status);
        const now = Date.now();
        if (CONFIG.autoGuardian && status.vram && status.vram.percent >= CONFIG.vramThreshold && now - lastAutoCleanAt > CONFIG.cooldownMs) {
          lastAutoCleanAt = now;
          send('auto-clean', await runAction('Free'));
        }
      } catch (e) { send('backend-error', String(e)); } finally { busy = false; }
    }, CONFIG.pollMs);
    globalShortcut.register('Control+Alt+F', async () => {
      try { send('hotkey-clean', await runAction('Free')); } catch (e) { send('backend-error', String(e)); }
    });
    app.on('will-quit', () => { clearInterval(timer); globalShortcut.unregister('Control+Alt+F'); });
  }

  ipcMain.handle('guardian', (_e, name, arg) => {
    if (name === 'get-config') return CONFIG;
    if (name === 'set-auto-guardian') { CONFIG.autoGuardian = !!arg; return CONFIG; }
    if (!Object.hasOwn(ACTIONS, name)) throw new Error(`unknown call ${name}`);
    if (name === 'get-status') start();
    return runAction(ACTIONS[name]);
  });
}
module.exports = { setup };
