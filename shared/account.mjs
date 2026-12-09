// VIOLINET Tech account for every app: sign in, see who is signed in, list the account's sign-ins (devices) and end any of them.
// One module, no dependencies, plain fetch, so a desktop app (Electron main or Node server) and a Python-free page both use the same code.
// The password goes from this computer to the platform and is never stored; only the session token is kept, by the app's own store
// (an encrypted file from the system key store, a private settings file), and it is never sent to a page, a phone or a log.
//
//   const store = { get: () => settings.account || {}, set: (a) => { settings.account = a; }, save: async () => save() };
//   const account = new Account(store, { deviceName: 'Desk PC', clientName: 'VioletComfy OS' });
//   await account.login({ login, password });  account.status();  await account.devices();  await account.revokeDevice(id);
//
// Phone pair codes are not part of this module: signing in is the default and the only required path.

import http from 'node:http';

export const DEFAULT_BASE = 'https://api.violinettech.ai';
export const WEB_ACCOUNT = 'https://violinettech.ai';
const TIMEOUT = 15000;

export function cleanBase(b) {
  let u;
  try { u = new URL(String(b)); } catch { throw new Error('That platform address is not a web address'); }
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('The platform address must start with https://');
  return u.origin;
}

/** A label for this computer: the host name unless the app gives one. */
export function defaultDeviceName(os) {
  try { return String((os && os.hostname && os.hostname()) || 'This computer').slice(0, 60); } catch { return 'This computer'; }
}

export class Account {
  /** store: { get(): {base, token, user, email}, set(account), save(): Promise }   opts: { deviceName, clientName, fetch } */
  constructor(store, opts = {}) {
    this.store = store;
    this.deviceName = String(opts.deviceName || 'This computer').slice(0, 60);
    this.clientName = String(opts.clientName || 'VIOLINET app').slice(0, 60);
    this.fetch = opts.fetch || globalThis.fetch;
    this._checked = 0;
    this._g = { state: 'idle' };
    this._gServer = null;
  }

  get a() { return this.store.get() || {}; }
  get base() { return this.a.base || DEFAULT_BASE; }
  /** a stable lower-case key for this person's data on this computer; null when signed out */
  owner() { return this.a.token && this.a.user ? String(this.a.user).toLowerCase() : null; }

  async call(path, init = {}, token = this.a.token) {
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (token) headers.authorization = `Bearer ${token}`;
    let res;
    try { res = await this.fetch(this.base + path, { ...init, headers, redirect: 'error', signal: AbortSignal.timeout(TIMEOUT) }); }
    catch { throw new Error('Could not reach your VIOLINET Tech account. Check your internet connection and try again.'); }
    const text = await res.text();
    let body; try { body = JSON.parse(text); } catch { body = {}; }
    return { status: res.status, body };
  }

  async login({ login, password, base } = {}) {
    if (!String(login || '').trim() || !password) throw new Error('Enter your email or username and your password');
    const next = { ...this.a, base: base ? cleanBase(base) : this.base };
    this.store.set(next);
    const r = await this.call('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({ login: String(login).trim(), password: String(password), client: 'app', device_name: this.deviceName, client_name: this.clientName }),
    }, '');
    if (r.status === 429) throw new Error('Too many tries. Wait a minute and try again.');
    if (r.status !== 200 || !r.body.token) {
      throw new Error([400, 401, 403].includes(r.status) ? (r.body.error || 'That email or password was not accepted') : `The account service answered ${r.status}. Try again in a moment.`);
    }
    const u = r.body.user || {};
    this.store.set({ base: next.base, token: String(r.body.token), user: String(u.username || login).slice(0, 80), email: u.email ? String(u.email).slice(0, 120) : '', at: Date.now() });
    this._checked = Date.now();
    await this.store.save();
    return this.status();
  }

  async logout() {
    if (this.a.token) { try { await this.call('/api/auth/logout', { method: 'POST', body: '{}' }); } catch { /* already gone */ } }
    this.store.set({ base: this.base });
    await this.store.save();
    return this.status();
  }

  /** Is the saved token still good? Checked at most every ten minutes; a rejected token is dropped. */
  async verify(force) {
    if (!this.a.token) return false;
    if (!force && Date.now() - this._checked < 600000) return true;
    try {
      const r = await this.call('/api/auth/me');
      if (r.status === 401) { this.store.set({ base: this.base }); await this.store.save(); return false; }
      if (r.status === 200) {
        this._checked = Date.now();
        const u = r.body.user || r.body;
        if (u.username && u.username !== this.a.user) { this.store.set({ ...this.a, user: String(u.username).slice(0, 80) }); await this.store.save(); }
      }
    } catch { /* offline: keep the session, try again later */ }
    return !!this.a.token;
  }

  /** Which sign-in methods the platform has switched on, so a page only shows buttons that work. */
  async providers() {
    try { const r = await this.call('/api/auth/providers', {}, ''); return { google: !!(r.status === 200 && r.body.google) }; } catch { return { google: false }; }
  }

  /**
   * Continue with Google. Returns { url }: open it in the person's browser. The platform sends the browser back to a one-use page on
   * 127.0.0.1 of this computer with a single-use ticket, which is swapped for this device's own session. Poll googleStatus().
   */
  async googleBegin() {
    if (!(await this.providers()).google) throw new Error('Google sign-in is not switched on yet');
    this._closeG();
    this._g = { state: 'waiting' };
    const server = http.createServer(async (req, res) => {
      const u = new URL(req.url, 'http://127.0.0.1');
      if (u.pathname !== '/done') { res.writeHead(404).end(); return; }
      const code = u.searchParams.get('vt_google'), err = u.searchParams.get('vt_google_error');
      res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
      res.end('<!doctype html><meta charset="utf-8"><title>VIOLINET Tech</title><body style="font:16px system-ui;background:#120A22;color:#F4F2F9;display:grid;place-items:center;height:100vh;margin:0"><p>' + (code ? 'You are signed in. You can close this tab and go back to the app.' : 'Sign-in did not finish. You can close this tab and try again.') + '</p>');
      try {
        if (err || !code) throw new Error(err || 'Google sign-in did not finish');
        const r = await this.call('/api/auth/google/exchange', { method: 'POST', body: JSON.stringify({ code, client: 'app', device_name: this.deviceName, client_name: this.clientName }) }, '');
        if (r.status !== 200 || !r.body.token) throw new Error(r.body.error || `The account service answered ${r.status}`);
        const user = r.body.user || {};
        this.store.set({ base: this.base, token: String(r.body.token), user: String(user.username || '').slice(0, 80), email: user.email ? String(user.email).slice(0, 120) : '', at: Date.now() });
        this._checked = Date.now();
        await this.store.save();
        this._g = { state: 'ok' };
      } catch (e) { this._g = { state: 'error', error: String(e.message || e) }; }
      this._closeG();
    });
    await new Promise((ok, no) => { server.once('error', no); server.listen(0, '127.0.0.1', ok); });
    this._gServer = server;
    this._gTimer = setTimeout(() => { if (this._g.state === 'waiting') this._g = { state: 'error', error: 'Google sign-in timed out. Try again.' }; this._closeG(); }, 5 * 60 * 1000);
    this._gTimer.unref?.();
    return { url: `${this.base}/api/auth/google/start?return=${encodeURIComponent(`http://127.0.0.1:${server.address().port}/done`)}` };
  }

  googleStatus() { return { ...this._g }; }

  _closeG() {
    clearTimeout(this._gTimer);
    if (this._gServer) { try { this._gServer.close(); this._gServer.closeAllConnections?.(); } catch { /* closed */ } this._gServer = null; }
  }

  /** What a page may know: who is signed in, never the token. */
  status() {
    return { signedIn: !!this.a.token, user: this.a.token ? this.a.user || '' : '', email: this.a.token ? this.a.email || '' : '', base: this.base, defaultBase: DEFAULT_BASE, deviceName: this.deviceName, webAccount: WEB_ACCOUNT };
  }

  /** The sign-ins of this account, newest first. `current` marks this computer. */
  async devices() {
    if (!this.a.token) throw new Error('Sign in first');
    const r = await this.call('/api/auth/sessions');
    if (r.status === 401) { await this.verify(true); throw new Error('Your sign-in has expired. Sign in again.'); }
    if (r.status !== 200) throw new Error(`The account service answered ${r.status}`);
    return (r.body.sessions || []).map((s) => ({
      id: String(s.id), name: s.device_name || 'Unnamed device', client: s.client || '', kind: s.kind, current: !!s.current,
      lastSeen: s.last_seen ? s.last_seen * 1000 : null, signedInAt: s.created_at ? s.created_at * 1000 : null,
    }));
  }

  /** End one sign-in. Ending this computer's own is the same as signing out here. */
  async revokeDevice(id) {
    if (!/^[0-9a-f]{12}$/.test(String(id))) throw new Error('That is not a device id');
    const r = await this.call('/api/auth/sessions/' + id, { method: 'DELETE' });
    if (r.status === 404) throw new Error('That device is already signed out');
    if (r.status !== 200) throw new Error(`The account service answered ${r.status}`);
    const mine = (await this.devices().catch(() => null)) === null;
    if (mine) { this.store.set({ base: this.base }); await this.store.save(); }
    return { ok: true };
  }

  /** Sign out every other device and stay signed in here. */
  async revokeOthers() {
    if (!this.a.token) throw new Error('Sign in first');
    const r = await this.call('/api/auth/sessions/revoke-others', { method: 'POST', body: '{}' });
    if (r.status !== 200) throw new Error(`The account service answered ${r.status}`);
    return { ended: r.body.ended || 0 };
  }

  async entitlements() {
    if (!this.a.token) throw new Error('Sign in first');
    const r = await this.call('/api/auth/entitlements');
    if (r.status === 401) { await this.verify(true); throw new Error('Your sign-in has expired. Sign in again.'); }
    if (r.status !== 200) throw new Error(`The account service answered ${r.status}`);
    return r.body || {};
  }
}
