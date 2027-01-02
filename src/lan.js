// Tills on the same shop network share running orders directly, without the internet or the website.
//
// Finding each other: every few seconds a till says "I'm here" on the network (UDP broadcast) and the others connect
// to it (TCP). Addresses that worked are remembered, for networks that stop broadcasts.
// Trust: both sides prove they know the same secret key before anything is said, and everything after that is
// encrypted (AES-256-GCM). The key is different for every website and outlet, so another shop's till never connects.
// Sharing: a change goes to every connected till at once. Every 10 seconds, and whenever a till connects, they compare
// what they have (order number + version), so whatever was missed is fetched then.
// The website keeps getting every order exactly as before; this only makes the tills know sooner.
const net = require('net');
const dgram = require('dgram');
const os = require('os');
const crypto = require('crypto');

const PORT = 47610;
const MAX_FRAME = 8 * 1024 * 1024;
const MAX_HELLO = 4096;                // before a till has proved who it is
const MAX_STRANGERS = 30;
const DAY = 86400000;
const WEAK = 12;                       // a secret shorter than this is never used

const hmac = (key, ...parts) => { const h = crypto.createHmac('sha256', key); for (const p of parts) { h.update(String(p)); h.update('\0'); } return h.digest(); };
const same = (a, b) => { const x = Buffer.from(String(a || ''), 'hex'); return x.length === b.length && crypto.timingSafeEqual(x, b); };

// The same website and outlet give the same place, however the address was typed.
function placeOf(baseUrl, outletId) {
  try { const u = new URL(baseUrl); return (u.host + u.pathname).toLowerCase().replace(/^www\./, '').replace(/\/+$/, '') + '|' + (Number(outletId) || 0); } catch { return ''; }
}
function makeKey(secret, place) {
  if (!place || String(secret || '').length < WEAK) return null;
  const key = crypto.scryptSync(String(secret), 'rojey-tills|' + place, 32, { N: 32768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { key, kid: hmac(key, 'kid').toString('hex').slice(0, 16) };
}

function broadcastAddresses() {
  const out = new Set(['255.255.255.255']);
  for (const list of Object.values(os.networkInterfaces())) {
    for (const a of list || []) {
      if (a.internal || (a.family !== 'IPv4' && a.family !== 4)) continue;
      const ip = a.address.split('.').map(Number); const m = a.netmask.split('.').map(Number);
      out.add(ip.map((x, i) => (x | (~m[i] & 255))).join('.'));
    }
  }
  return [...out];
}

// One connection to another till: hello, proof, then encrypted messages.
class Link {
  constructor(lan, sock, dialed) {
    this.lan = lan; this.sock = sock; this.dialed = dialed; this.ready = false; this.peer = null;
    this.buf = []; this.have = 0; this.sent = 0; this.got = 0; this.lastSeen = Date.now();
    this.host = String(sock.remoteAddress || '').replace(/^::ffff:/, '');
    sock.setNoDelay(true);
    sock.on('data', (d) => { try { this.onData(d); } catch (e) { this.close(e.message); } });
    sock.on('error', () => this.close()); sock.on('close', () => this.close());
    this.timer = setTimeout(() => { if (!this.ready) this.close('no proof in time'); }, 5000);
    this.nonce = crypto.randomBytes(16).toString('hex');
    if (dialed) { this.mine = JSON.stringify({ v: 1, id: lan.id, boot: lan.boot, kids: lan.keys.map((k) => k.kid), n: this.nonce }); this.raw(this.mine); }
  }

  raw(data) {
    if (this.closed) return;
    const b = Buffer.from(data); const h = Buffer.alloc(4); h.writeUInt32BE(b.length);
    this.sock.write(Buffer.concat([h, b]));
  }

  onData(d) {
    this.buf.push(d); this.have += d.length;
    for (;;) {
      if (this.closed || this.have < 4) return;
      if (this.buf[0].length < 4) this.buf = [Buffer.concat(this.buf)];
      const n = this.buf[0].readUInt32BE(0);
      if (n > (this.ready ? MAX_FRAME : MAX_HELLO)) throw new Error('message too long');
      if (this.have < 4 + n) return;
      const all = this.buf.length > 1 ? Buffer.concat(this.buf) : this.buf[0];
      const rest = all.subarray(4 + n); this.buf = rest.length ? [rest] : []; this.have = rest.length;
      if (this.ready) this.open(all.subarray(4, 4 + n)); else this.hello(all.subarray(4, 4 + n).toString('utf8'));
    }
  }

  hello(text) {
    const m = JSON.parse(text);
    if (this.dialed) {
      // the other till's hello with its proof
      const k = this.lan.keys.find((x) => x.kid === m.kid);
      const { mac, ...rest } = m;
      const theirs = JSON.stringify(rest);
      if (!k || !same(mac, hmac(k.key, 'server', this.mine, theirs))) throw new Error('the other till could not prove itself');
      this.raw(JSON.stringify({ mac: hmac(k.key, 'client', this.mine, theirs).toString('hex') }));
      this.start(k.key, this.mine, theirs, m);
    } else if (!this.hi) {
      const k = Array.isArray(m.kids) && this.lan.keys.find((x) => m.kids.includes(x.kid));
      if (!k || m.v !== 1) throw new Error('not one of our tills');
      const theirs = JSON.stringify({ v: 1, id: this.lan.id, boot: this.lan.boot, kid: k.kid, n: this.nonce });
      this.hi = { m, k, text, theirs };
      this.raw(JSON.stringify({ ...JSON.parse(theirs), mac: hmac(k.key, 'server', text, theirs).toString('hex') }));
    } else {
      const { k, text: first, theirs, m: who } = this.hi;
      if (!same(m.mac, hmac(k.key, 'client', first, theirs))) throw new Error('the other till could not prove itself');
      this.start(k.key, first, theirs, who);
    }
  }

  start(key, a, b, who) {
    const k = Buffer.from(crypto.hkdfSync('sha256', key, crypto.createHash('sha256').update(a + '\n' + b).digest(), 'rojey-tills', 64));
    const c = k.subarray(0, 32); const s = k.subarray(32, 64);
    this.kOut = this.dialed ? c : s; this.kIn = this.dialed ? s : c;
    this.peer = { id: String(who.id), boot: String(who.boot) };
    clearTimeout(this.timer);
    if (this.peer.id === this.lan.id) return this.close();
    this.ready = true;
    this.lan.linked(this);
  }

  iv(n) { const b = Buffer.alloc(12); b.writeBigUInt64BE(BigInt(n), 4); return b; }
  send(msg) {
    if (this.closed || !this.ready) return;
    const c = crypto.createCipheriv('aes-256-gcm', this.kOut, this.iv(this.sent++));
    this.raw(Buffer.concat([c.update(JSON.stringify(msg), 'utf8'), c.final(), c.getAuthTag()]));
  }
  open(b) {
    if (b.length < 16) throw new Error('bad message');
    const d = crypto.createDecipheriv('aes-256-gcm', this.kIn, this.iv(this.got++));
    d.setAuthTag(b.subarray(b.length - 16));
    const text = Buffer.concat([d.update(b.subarray(0, b.length - 16)), d.final()]).toString('utf8');
    this.lastSeen = Date.now();
    this.lan.onMessage(this, JSON.parse(text));
  }

  close(why) {
    if (this.closed) return;
    this.closed = true; clearTimeout(this.timer);
    try { this.sock.destroy(); } catch { /* */ }
    this.lan.unlinked(this, why);
  }
}

// opts: { db, log, id, name, version, code(), setCode(code), onChange({ modified, deleted }), onConflict(saleNo, mine, theirs), onResend(), onPeers() }
class Lan {
  constructor(opts) {
    Object.assign(this, opts);
    this.boot = crypto.randomBytes(6).toString('hex');
    this.keys = []; this.links = new Set(); this.peers = new Map(); this.dialing = new Map(); this.known = this.db.get('lan_peers', {}) || {};
    this.warned = new Map(); this.timers = []; this.running = false; this.error = '';
    this.udpPort = Number(process.env.ROJEY_LAN_PORT) || PORT;
  }

  // keys: [{ key, kid }]; no key, no sharing
  configure(on, keys) {
    keys = keys.filter(Boolean);
    const sig = (l) => l.map((k) => k.kid).join();
    if (sig(keys) !== sig(this.keys)) for (const l of [...this.links]) l.close();
    this.keys = keys;
    if (on && keys.length && !this.running) this.start(); else if ((!on || !keys.length) && this.running) this.stop();
  }

  start() {
    this.running = true; this.error = '';
    const server = net.createServer((s) => {
      if ([...this.links].filter((l) => !l.ready && !l.closed).length >= MAX_STRANGERS) return s.destroy();
      this.links.add(new Link(this, s, false));
    });
    this.server = server;
    let second = false;
    server.on('error', (e) => { if (e.code === 'EADDRINUSE' && !second) { second = true; server.listen(0); } else { this.error = e.message; this.log('tills: cannot listen: ' + e.message); } });
    server.on('listening', () => { this.tcpPort = server.address().port; this.beacon(); });
    server.listen(this.udpPort + 1);
    const udp = dgram.createSocket({ type: 'udp4', reuseAddr: true });
    this.udp = udp;
    udp.on('error', (e) => { this.error = e.message; this.log('tills: cannot listen for other tills: ' + e.message); try { udp.close(); } catch { /* */ } if (this.udp === udp) this.udp = null; });
    udp.on('message', (b, from) => { try { this.heard(JSON.parse(b.toString('utf8')), from); } catch { /* something else on this port */ } });
    udp.bind(this.udpPort, () => { try { udp.setBroadcast(true); } catch { /* */ } this.beacon(); });
    const every = (ms, fn) => this.timers.push(setInterval(() => { try { fn(); } catch (e) { this.log('tills: ' + e.message); } }, ms));
    every(3000, () => this.beacon());
    every(4000, () => this.beat());
    every(Number(process.env.ROJEY_LAN_DIGEST_MS) || 10000, () => this.broadcast(this.digest(3600000)));
    every(10000, () => this.tryKnown());
    this.tryKnown();
  }

  stop() {
    this.running = false;
    for (const t of this.timers) clearInterval(t); this.timers = [];
    for (const l of [...this.links]) l.close();
    try { this.server.close(); } catch { /* */ } try { if (this.udp) this.udp.close(); } catch { /* */ }
    this.udp = null; this.tcpPort = 0; this.onPeers();
  }

  // ------------------------------------------------------------------ finding each other
  hereMsg() { return Buffer.from(JSON.stringify({ rojey: 1, id: this.id, port: this.tcpPort, k: this.keys.map((k) => k.kid) })); }
  beacon() {
    if (!this.udp || !this.tcpPort) return;
    for (const a of broadcastAddresses()) this.udp.send(this.hereMsg(), this.udpPort, a, () => {});
  }
  heard(m, from) {
    if (!m || m.rojey !== 1 || m.id === this.id || !Array.isArray(m.k) || !this.keys.some((k) => m.k.includes(k.kid))) return;
    if (this.peers.has(m.id)) return;
    // answer straight to it: a till whose firewall stops broadcasts can still hear this, and connect from its side
    if (this.udp && this.tcpPort) this.udp.send(this.hereMsg(), from.port, from.address, () => {});
    this.dial(m.id, from.address, Number(m.port));
  }
  tryKnown() {
    for (const [id, a] of Object.entries(this.known)) {
      if (Date.now() - a.at > 30 * DAY) { delete this.known[id]; continue; }
      if (!this.peers.has(id)) this.dial(id, a.host, a.port);
    }
  }
  dial(id, host, port) {
    if (!this.running || !(port > 0 && port < 65536) || this.dialing.has(id)) return;
    const s = net.connect({ host, port, timeout: 4000 });
    this.dialing.set(id, s);
    const done = () => { if (this.dialing.get(id) === s) this.dialing.delete(id); };
    s.once('timeout', () => { s.destroy(); done(); }); s.once('error', done); s.once('close', done);
    s.once('connect', () => { s.setTimeout(0); if (!this.running || !this.keys.length) return s.destroy(); this.links.add(new Link(this, s, true)); });
  }

  linked(link) {
    const old = this.peers.get(link.peer.id);
    if (old && !old.closed) {
      // both connected to each other at the same moment: both keep the one that the lower id opened
      const opener = (l) => (l.dialed ? this.id : l.peer.id);
      if (old.peer.boot === link.peer.boot && Date.now() - old.lastSeen < 12000 && opener(old) < opener(link)) return link.close();
      this.peers.set(link.peer.id, link); link.name = old.name; old.close();
    } else this.peers.set(link.peer.id, link);
    link.send({ t: 'me', name: this.name, code: this.code(), ver: this.version, port: this.tcpPort });
    link.send(this.digest(14 * DAY));
  }
  unlinked(link, why) {
    this.links.delete(link);
    if (why && !link.ready) {
      const k = link.host + why;
      if (Date.now() - (this.warned.get(k) || 0) > 600000) { this.warned.set(k, Date.now()); this.log('tills: refused ' + link.host + ': ' + why); }
    }
    if (link.peer && this.peers.get(link.peer.id) === link) { this.peers.delete(link.peer.id); this.log('till ' + (link.name || link.host) + ' is not connected any more'); this.onPeers(); }
  }
  beat() {
    for (const l of this.peers.values()) { if (Date.now() - l.lastSeen > 12500) l.close(); else l.send({ t: 'ping' }); }
  }
  list() { return [...this.peers.values()].map((l) => ({ name: l.name || l.host, host: l.host, code: l.code || '', version: l.ver || '' })); }

  // ------------------------------------------------------------------ sharing
  broadcast(msg) { for (const l of this.peers.values()) l.send(msg); }
  digest(ms) { return { t: 'have', ...this.db.lanDigest(Date.now() - ms) }; }
  // an order changed on this till
  changed(no) {
    if (!no || !this.peers.size) return;
    const o = this.db.lanOrder(no);
    if (o) return this.broadcast({ t: 'order', o });
    const c = this.db.closed(no);
    if (c) this.broadcast({ t: 'end', c: [[c.sale_no, c.state, Number(c.ver), c.till || '']] });
  }

  onMessage(link, m) {
    if (m.t === 'ping') return;
    if (m.t === 'me') {
      link.name = String(m.name || '').slice(0, 60); link.code = String(m.code || '').slice(0, 6); link.ver = String(m.ver || '').slice(0, 12);
      if (!link.told) { link.told = true; this.log('connected to till ' + link.name + ' (' + link.host + ')'); }
      if (Number(m.port)) { this.known[link.peer.id] = { host: link.host, port: Number(m.port), at: Date.now() }; this.db.set('lan_peers', this.known); }
      // two tills with the same code could give two orders the same number: the one with the higher id takes another
      if (link.code && link.code === this.code() && this.id > link.peer.id) {
        const used = new Set([...this.peers.values()].map((l) => l.code)); let c;
        do { c = 'ABCEFGHJKLMNPQRSTUVWXYZ'[crypto.randomInt(23)] + crypto.randomInt(16).toString(16).toUpperCase(); } while (used.has(c));
        this.log('till ' + link.name + ' also numbers its orders with ' + link.code + ': this till uses ' + c + ' from now on');
        this.setCode(c); this.broadcast({ t: 'me', name: this.name, code: c, ver: this.version, port: this.tcpPort });
      }
      return this.onPeers();
    }
    if (m.t === 'have') {
      this.ends(link, m.c || []);
      const want = []; const end = [];
      for (const [no, ver, till] of m.o || []) {
        if (this.db.lanWants(no, Number(ver) || 0, till || '')) { want.push(no); continue; }
        const c = this.db.lanEnded(no, Number(ver) || 0);
        if (c) end.push(c);
      }
      if (want.length) link.send({ t: 'want', o: want });
      if (end.length) link.send({ t: 'end', c: end });
      return;
    }
    if (m.t === 'want') { for (const no of m.o || []) { const o = this.db.lanOrder(String(no)); if (o) link.send({ t: 'order', o }); } return; }
    if (m.t === 'end') return this.ends(link, m.c || []);
    if (m.t === 'order') {
      const no = String((m.o && m.o.h && m.o.h.sale_no) || '');
      const before = this.db.lanOrder(no);
      const r = this.db.lanApply(m.o);
      if (r.result === 'clash') this.log('till ' + link.name + ' has another order with the number ' + no + ': not mixed');
      if (r.result === 'closed') { const c = this.db.lanEnded(no, Number(m.o.ver) || 0); if (c) link.send({ t: 'end', c: [c] }); }
      if (r.result === 'new' || r.result === 'changed') this.onChange({ modified: r.result === 'changed' ? [no] : [] });
      if (r.conflict) { this.log('order ' + no + ' was changed on two tills at the same time'); this.onConflict(no, before, m.o); }
    }
  }
  ends(link, list) {
    let any = false; const deleted = [];
    for (const [no, state, ver, till] of list) {
      const r = this.db.lanClose(no, state, ver, till);
      if (r.closed) { any = true; if (r.deleted) deleted.push(no); this.log('order ' + no + ' ' + ({ paid: 'paid', split: 'paid (split)', cancelled: 'cancelled', deleted: 'deleted by an admin', gone: 'closed' }[state] || state) + ' on till ' + (link.name || link.host)); }
      if (r.resend) { this.db.resend(r.resend); this.onResend(); }
      if (r.conflict) { this.log('order ' + no + ' was changed here while it was ' + state + ' on till ' + (link.name || link.host)); this.onConflict(no, null, null, !r.closed); }
    }
    if (any) this.onChange({ modified: [], deleted });
  }
}

module.exports = { Lan, makeKey, placeOf, WEAK };
