// Automatic updates. First asks the Gokatale POS website (<website>/api/v1/app/update), which can roll a
// version out in stages or require it; if the website has no update service, the newest GitHub release
// (github.com/DERRO12/rojey-desktop) is used. The Setup .exe is downloaded in the background and checked
// (size and sha256), then installed silently when the till is idle, keeping all data (%APPDATA%\Rojey POS).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { net } = require('electron');
const { spawn } = require('child_process');

function newer(a, b) {   // is version a newer than b
  const p = (v) => String(v || '').replace(/^v/i, '').split(/[.-]/).map((x) => Number(x) || 0);
  const x = p(a); const y = p(b);
  for (let i = 0; i < Math.max(x.length, y.length); i++) { if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0); }
  return false;
}

class Updater {
  constructor({ app, getCfg, log, onState }) {
    this.app = app; this.getCfg = getCfg; this.log = log || (() => {}); this.onState = onState || (() => {});
    this.dir = path.join(app.getPath('userData'), 'updates');
    this.state = { status: 'idle', current: app.getVersion(), version: '', notes: '', progress: 0, error: '', checkedAt: 0, portable: !!process.env.PORTABLE_EXECUTABLE_FILE };
    this.file = '';
  }

  api() {
    const repo = this.getCfg().updateRepo || 'DERRO12/rojey-desktop';
    return process.env.ROJEY_UPDATE_API || `https://api.github.com/repos/${repo}/releases/latest`;
  }

  set(patch) { this.state = { ...this.state, ...patch }; this.onState(this.state); }

  // A stable id for this till, so a staged rollout on the server always places it in the same group.
  deviceId() {
    const f = path.join(this.app.getPath('userData'), 'device-id');
    try { const v = fs.readFileSync(f, 'utf8').trim(); if (v) return v; } catch { /* */ }
    const v = crypto.randomBytes(16).toString('hex');
    try { fs.writeFileSync(f, v); } catch { /* */ }
    return v;
  }

  // Gokatale POS server: <website>/api/v1/app/update. Returns a release, false (server answered: nothing
  // for this till), or null (the website has no update service, e.g. an older Restora site).
  async fromServer() {
    const base = String(this.getCfg().baseUrl || '').replace(/\/+$/, '');
    if (!base || process.env.ROJEY_UPDATE_API) return null;
    const q = new URLSearchParams({ platform: 'windows', version: this.app.getVersion(), device_id: this.deviceId(), channel: this.getCfg().updateChannel === 'beta' ? 'beta' : 'stable' });
    let res;
    try { res = await net.fetch(`${base}/api/v1/app/update?${q}`, { headers: { 'User-Agent': 'RojeyPOS', Accept: 'application/json' } }); } catch { return null; }
    if (!res.ok) return null;
    let j; try { j = await res.json(); } catch { return null; }
    if (!j || j.ok !== true) return null;
    if (!j.latest) return null;              // no release on the website yet: use GitHub
    if (!j.update_available) return false;
    const l = j.latest;
    let name = ''; try { name = path.basename(new URL(l.download_url).pathname); } catch { /* */ }
    if (!/\.exe$/i.test(name)) name = `RojeyPOS-Setup-${l.version}.exe`;
    return { source: 'server', version: String(l.version).replace(/^v/i, ''), url: l.download_url, name, size: Number(l.size) || 0, sha: String(l.sha256 || '').toLowerCase(), notes: String(l.notes || ''), mandatory: !!j.mandatory };
  }

  async fromGitHub() {
    const res = await net.fetch(this.api(), { headers: { 'User-Agent': 'RojeyPOS', Accept: 'application/vnd.github+json' } });
    if (res.status === 404) return false;   // no release yet
    if (!res.ok) throw new Error('GitHub answered ' + res.status);
    const rel = await res.json();
    const version = String(rel.tag_name || rel.name || '').replace(/^v/i, '');
    if (!version || !newer(version, this.app.getVersion())) return false;
    const asset = (rel.assets || []).find((a) => /^RojeyPOS-Setup-.*\.exe$/i.test(a.name));
    if (!asset) throw new Error('release ' + version + ' has no Setup .exe');
    const sha = (/sha256:([0-9a-f]{64})/i.exec(asset.digest || '') || /sha256[:\s]+([0-9a-f]{64})/i.exec(rel.body || '') || [])[1] || '';
    return { source: 'github', version, url: asset.browser_download_url, name: asset.name, size: Number(asset.size) || 0, sha: sha.toLowerCase(), notes: String(rel.body || ''), mandatory: false };
  }

  async check() {
    if (this.busy) return this.state;
    this.busy = true;
    try {
      if (this.state.status !== 'ready') this.set({ status: 'checking', error: '' });
      // The Gokatale server decides first (rollout, forced updates); GitHub is the fallback.
      let rel = await this.fromServer();
      if (rel === null) rel = await this.fromGitHub();
      // Updates can be switched off in Settings, except one the server marks as required.
      if (rel && this.getCfg().autoUpdate === false && !this.forced && !rel.mandatory) rel = false;
      if (!rel || !newer(rel.version, this.app.getVersion())) { this.set({ status: this.state.status === 'ready' ? 'ready' : 'uptodate', checkedAt: Date.now() }); return this.state; }
      const file = path.join(this.dir, rel.name);
      if (this.state.status === 'ready' && this.state.version === rel.version && fs.existsSync(file)) return this.state;
      this.set({ status: 'downloading', version: rel.version, notes: rel.notes.slice(0, 2000), mandatory: rel.mandatory, source: rel.source, progress: 0 });
      await this.download(rel.url, file, rel.size, rel.sha);
      this.file = file;
      this.set({ status: 'ready', progress: 100, checkedAt: Date.now() });
      this.log('update ' + rel.version + ' (' + rel.source + (rel.mandatory ? ', required' : '') + ') downloaded and checked');
    } catch (e) {
      this.log('update check failed: ' + e.message);
      this.set({ status: this.state.status === 'ready' ? 'ready' : 'error', error: e.message, checkedAt: Date.now() });
    } finally { this.busy = false; this.forced = false; }
    return this.state;
  }

  async download(url, file, size, sha) {
    fs.mkdirSync(this.dir, { recursive: true });
    for (const f of fs.readdirSync(this.dir)) if (path.join(this.dir, f) !== file) { try { fs.unlinkSync(path.join(this.dir, f)); } catch { /* */ } }
    const res = await net.fetch(url, { headers: { 'User-Agent': 'RojeyPOS' } });
    if (!res.ok || !res.body) throw new Error('download failed (' + res.status + ')');
    const tmp = file + '.part';
    const out = fs.createWriteStream(tmp);
    const hash = crypto.createHash('sha256');
    let got = 0; let lastPct = -1;
    const reader = res.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const buf = Buffer.from(value);
      hash.update(buf); got += buf.length;
      if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
      const pct = size ? Math.floor((got / size) * 100) : 0;
      if (pct !== lastPct && pct % 5 === 0) { lastPct = pct; this.set({ progress: pct }); }
    }
    await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
    if (size && got !== size) { fs.unlinkSync(tmp); throw new Error('download incomplete (' + got + ' of ' + size + ' bytes)'); }
    const digest = hash.digest('hex');
    if (sha && digest !== sha) { fs.unlinkSync(tmp); throw new Error('download damaged (checksum does not match)'); }
    fs.renameSync(tmp, file);
  }

  canInstall() { return this.state.status === 'ready' && !this.state.portable && !this.installing && !!this.file && fs.existsSync(this.file); }

  // Runs the checked installer silently. reopen: close the app now and open the new version afterwards;
  // otherwise (the app is closing anyway) just install.
  install(reopen = true, why = 'admin') {
    if (this.state.status !== 'ready' || !this.file || !fs.existsSync(this.file)) return { ok: false, error: 'No update is ready yet' };
    if (this.state.portable) return { ok: false, error: 'This is the portable copy. Install Rojey POS with the Setup file to get automatic updates.' };
    if (this.installing) return { ok: true };
    this.installing = true;
    this.log('installing update ' + this.state.version + ' (' + why + ')');
    if (process.platform !== 'win32' || process.env.ROJEY_UPDATE_DRYRUN) { this.log('update install (dry run): ' + this.file); this.installing = false; this.dryRuns = (this.dryRuns || 0) + 1; return { ok: true, dryRun: true }; }
    const child = spawn(this.file, reopen ? ['/S', '/RUN'] : ['/S'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.unref();
    if (reopen) setTimeout(() => this.app.quit(), 300);
    return { ok: true };
  }

  start() {
    setTimeout(() => this.check(), Number(process.env.ROJEY_UPDATE_FIRST_MS) || 20000);
    setInterval(() => this.check(), Number(process.env.ROJEY_UPDATE_MS) || 10 * 60 * 1000).unref();
  }
}

module.exports = { Updater, newer };
