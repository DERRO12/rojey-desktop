// Rojey POS 2: a standalone till with its own database. It works fully offline and keeps the
// website (iRestora PLUS) up to date by itself whenever the internet is there.
const { app, BrowserWindow, ipcMain, Menu, safeStorage, shell, globalShortcut, screen } = require('electron');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

if (process.env.ROJEY_USER_DATA) app.setPath('userData', process.env.ROJEY_USER_DATA);
if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

const { Db, nowDateTime } = require('./db');
const { Store } = require('./store');
const { Server } = require('./server');
const { parsePosPage, mergeBootstrap, applyPull } = require('./pull');
const { buildOrderJson, parseServerOrder } = require('./order');
const { Updater } = require('./updater');
const { Backup, isNetworkError } = require('./backup');
const { Lan, makeKey, placeOf, WEAK } = require('./lan');
const reports = require('./reports');
const webreports = require('./webreports');
let backup = null;
let lan = null;
let updater = null;
const { Printer } = require('./print');
const calc = require('./ui/calc');

let db; let store; let server; let printer; let win = null;
let online = false;
let current = null;            // signed-in person: { userId, name, role, designation, account, isAdmin, shortName }
const state = { syncing: false, syncStarted: 0, lastSync: 0, lastError: '', lastPullError: '', pulling: false, lastRunningPull: 0 };

// ---------------------------------------------------------------------------------------------
// log
let logFile = null;
function log(...a) {
  const line = new Date().toISOString() + ' ' + a.map((x) => (typeof x === 'string' ? x : JSON.stringify(x))).join(' ');
  if (process.env.ROJEY_DEBUG) console.log(line);
  try {
    if (!logFile) logFile = path.join(app.getPath('userData'), 'rojey-pos.log');
    fs.appendFileSync(logFile, line + '\n');
    if (Math.random() < 0.01 && fs.statSync(logFile).size > 5e6) fs.renameSync(logFile, logFile + '.old');
  } catch { /* */ }
}

function normalizeBaseUrl(input) {
  let s = String(input || '').trim();
  if (!s) return '';
  if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
  try {
    const u = new URL(s);
    let p = u.pathname.replace(/\/(index\.php\/?)?(Authentication|Sale|POSChecker)\b.*$/i, '/');
    if (!p.endsWith('/')) p += '/';
    return u.origin + p;
  } catch { return ''; }
}

function withCustomer(sale) {
  const c = sale && db.customer(Number(sale.customer_id));
  return c ? { ...sale, customer_phone: c.phone || '', customer_address: c.address || '' } : sale;
}

function posSettings() {
  const s = { precision: 2, collectTax: 'No', taxType: 1, currency: '', ...(db.get('pos_settings', {}) || {}) };
  // taxes only when an admin has turned them on (in Settings here, or by switching them on on the website)
  s.webCollectTax = s.collectTax;
  s.collectTax = store.cfg.taxesOn ? 'Yes' : 'No';
  s.enabledTaxes = Array.isArray(store.cfg.taxNames) ? store.cfg.taxNames : [];
  return s;
}

// every tax name the website's items use (VAT, CGST, SGST…), for the Settings tick boxes
function taxNamesInMenu() {
  const names = new Set();
  for (const t of ['tbl_food_menus', 'tbl_modifiers']) {
    for (const r of db.all(t, "tax_information IS NOT NULL AND tax_information != '' AND tax_information != '[]'")) {
      try { for (const x of JSON.parse(r.tax_information) || []) if (x && x.tax_field_name) names.add(String(x.tax_field_name).trim()); } catch {}
    }
  }
  return [...names].sort();
}

function isAdminUser(u) {
  return /admin/i.test(String(u.role || '')) || /admin|manager|owner/i.test(String(u.designation || ''));
}

function md5(s) { return crypto.createHash('md5').update(String(s)).digest('hex'); }

// ---------------------------------------------------------------------------------------------
// windows
function ui(file) { return path.join(__dirname, 'ui', file); }

function createWindow() {
  win = new BrowserWindow({
    width: 1366, height: 768, minWidth: 800, minHeight: 540, show: false, backgroundColor: '#ffffff',
    title: 'Rojey POS', icon: path.join(__dirname, 'icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: false, spellcheck: false, backgroundThrottling: false },
  });
  win.once('ready-to-show', () => { win.maximize(); if (store.cfg.startFullscreen) win.setFullScreen(true); win.show(); });
  // screen size (zoom) like in a browser: Ctrl + / Ctrl - / Ctrl 0 and Ctrl + mouse wheel; kept for next time
  win.webContents.on('did-finish-load', () => { try { win.webContents.setZoomLevel(currentZoom()); } catch { /* */ } });
  win.webContents.on('zoom-changed', (_e, dir) => setZoom(dir === 'in' ? 0.5 : -0.5));
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) e.preventDefault(); });
  win.webContents.on('render-process-gone', () => { log('renderer gone, reloading'); setTimeout(() => win && !win.isDestroyed() && win.reload(), 500); });
  win.on('closed', () => { win = null; });
  goHome();
}

function goHome() {
  if (!win) return;
  if (!store.cfg.baseUrl) return win.loadFile(ui('setup.html'));
  if (!current) return win.loadFile(ui('login.html'));
  return win.loadFile(ui('pos.html'));
}

// first start on a very large screen: start a bit bigger (the person can change it with Ctrl + / Ctrl -)
function currentZoom() {
  if (store.cfg.zoomLevel != null && store.cfg.zoomLevel !== '') return Number(store.cfg.zoomLevel) || 0;
  try { const w = screen.getPrimaryDisplay().workAreaSize.width; return w >= 2300 ? 1.5 : w >= 1800 ? 0.5 : 0; } catch { return 0; }
}

function setZoom(step, absolute) {
  if (!win || win.isDestroyed()) return;
  let z = absolute != null ? absolute : (win.webContents.getZoomLevel() + step);
  z = Math.max(-4, Math.min(4, Math.round(z * 2) / 2));
  win.webContents.setZoomLevel(z);
  store.saveConfig({ zoomLevel: z });
  send('zoom', { level: z, percent: Math.round(Math.pow(1.2, z) * 100) });
}

function send(channel, data) { if (win && !win.isDestroyed()) win.webContents.send(channel, data); }

function statusPayload() {
  return {
    online, ...db.syncCounts(), syncing: state.syncing, lastSync: state.lastSync, lastError: state.lastError,
    lastPull: db.get('last_pull', 0), pulling: state.pulling, lastPullError: state.lastPullError, baseUrl: store.cfg.baseUrl,
    legacyPending: db.legacyPending().length,
    lan: lanStatus(), seesAll: !!current && cashierUserIds().length > 0, signedIn: !!current, deletes: db.deletesWaiting().length,
    backup: backupPaused() ? { on: true, pending: db.backupCount(), ok: false, lastError: 'the website address changed: an admin must sign in here once so this till gets the backup login of the new website', lastAt: bstate.lastAt } : backup && backup.enabled() ? { on: true, pending: db.backupCount(), ok: bstate.ok, lastError: bstate.lastError, lastAt: bstate.lastAt } : { on: false },
  };
}
let statusTimer = null;
function pushStatus() {
  clearTimeout(statusTimer);
  statusTimer = setTimeout(() => send('status', statusPayload()), 50);
}

// ---------------------------------------------------------------------------------------------
// online / offline
let probing = false;
async function probe() {
  if (probing || !store.cfg.baseUrl) return;
  probing = true;
  let ok = false;
  try { ok = await server.ping(6000); } catch { ok = false; }
  probing = false;
  if (ok !== online) {
    online = ok;
    log('connection: ' + (ok ? 'ONLINE' : 'OFFLINE'));
    pushStatus();
    if (ok) { shareRetry.now(); paidRetry.now(); kick(); if (current) backgroundPull(); }
  }
}

// ---------------------------------------------------------------------------------------------
// sign in
// A sign-in that failed once is tried again after a short wait: one bad moment on the website must never
// leave an account (and the orders it uploads) blocked until someone signs in again.
const BROKEN_RETRY_MS = Number(process.env.ROJEY_BROKEN_RETRY_MS) || 60 * 1000;
function usable(a) { return !!(a && a.creds && (!a.broken || Date.now() - a.broken > BROKEN_RETRY_MS)); }
function accountById(id) { const a = id && store.sec.accounts[id]; return a ? { id, ...a } : null; }

const signingIn = new Map();   // account id -> the sign-in going on now (two at once would clear each other's cookies)
async function ensureSession(account) {
  if (!signingIn.has(account.id)) signingIn.set(account.id, openSession(account).finally(() => signingIn.delete(account.id)));
  return signingIn.get(account.id);
}
async function openSession(account) {
  // Every website sign-in writes a row in the website's login log (and closes the person's open one),
  // so the till keeps using its session until the website itself says it has ended.
  if (server.loggedIn.get(account.id)) return true;
  if (!usable(account)) return false;
  const r = await server.login(account.id, account.creds);
  if (!r.ok) { store.markBroken(account.id, true); return false; }
  store.markBroken(account.id, false);
  return true;
}

async function pullWith(accountId) {
  if (state.pulling) return { ok: false, error: 'busy' };
  state.pulling = true; pushStatus();
  try {
    const page = await server.posPage(accountId, { counterId: store.cfg.counterId, autoRegister: store.cfg.autoOpenRegister });
    if (!page.ok) {
      if (page.reason === 'login') return { ok: false, login: true, error: 'The website session ended' };
      const msg = page.reason === 'register' ? 'The register is closed on the website. Open it there, or turn on "Open the register by itself" in Settings.' : 'Could not open the POS on the website (' + page.reason + ')';
      state.lastPullError = msg; return { ok: false, error: msg };
    }
    let parsed = parsePosPage(page.html);
    if (!parsed.tables.tbl_food_menus.length) { state.lastPullError = 'The website POS page had no menu items'; return { ok: false, error: state.lastPullError }; }
    const boot = await server.bootstrap(accountId, parsed.outlet.id);
    if (boot) { parsed = mergeBootstrap(parsed, boot); log('IR_api desktop_bootstrap used'); }
    const hash = crypto.createHash('sha1').update(JSON.stringify([parsed.tables, parsed.settings, parsed.user, parsed.waiters])).digest('hex');
    state.lastPullError = '';
    if (hash === db.get('last_pull_hash:' + (parsed.user && parsed.user.id), '') && db.hasMenu()) {
      db.set('last_pull', Date.now());          // nothing changed on the website
      return { ok: true, user: parsed.user, outlet: parsed.outlet, unchanged: true };
    }
    const permSig = () => (current ? JSON.stringify([perms(), allowedReports().map((r) => r.id + ':' + r.scope)]) : '');
    const before = permSig();
    applyPull(db, parsed);
    db.set('last_pull_hash:' + (parsed.user && parsed.user.id), hash);
    // the website's tax switch: when an admin changes it there, this till follows
    const webTax = String(parsed.settings && parsed.settings.collectTax || 'No') === 'Yes' ? 'Yes' : 'No';
    const lastWebTax = db.get('web_collect_tax', null);
    if (lastWebTax !== null && lastWebTax !== webTax) { store.saveConfig({ taxesOn: webTax === 'Yes' }); log('taxes turned ' + (webTax === 'Yes' ? 'on' : 'off') + ' on the website'); }
    db.set('web_collect_tax', webTax);
    if (current && parsed.user && Number(parsed.user.id) === Number(current.userId)) {
      current.role = parsed.user.role || current.role; current.designation = parsed.user.designation || current.designation;
      current.isAdmin = isAdminUser(current);
      if (permSig() !== before) { log('role permissions changed on the website for ' + current.name); send('perms-changed', publicUser()); }
    }
    applyLan();
    autoMapPrinters();
    cacheImages().catch((e) => log('images: ' + e.message));
    log('data pulled: ' + JSON.stringify(db.counts()));
    send('catalog-changed', {});
    return { ok: true, user: parsed.user, outlet: parsed.outlet };
  } catch (e) {
    state.lastPullError = e.message; log('pull failed: ' + e.message);
    return { ok: false, error: e.message };
  } finally { state.pulling = false; pushStatus(); }
}

// The website keeps a person's permissions in their website session from the moment they sign in there.
// So the till signs in again on the website every few minutes: a change an admin makes to a role reaches
// the till without anyone signing out.
const PERM_REFRESH_MS = Number(process.env.ROJEY_PERM_MS) || 25 * 1000;
let lastPermRefresh = 0;
async function backgroundPull() {
  if (!current || !online) return;
  const id = current.account; const acc = store.sec.accounts[id];
  // The fresh website sign-in (so role changes show) happens in a separate cookie jar. Signing in again in the
  // jar that uploads orders cleared its cookies in the middle of uploads (2.6.0), so some orders failed and waited.
  let key = id;
  if (!store.cfg.livePerms) {
    // role changes apply at the next sign-in, as on the website, and the website's login log stays exact
    const r = await pullWith(id).catch(() => ({ ok: false }));
    if (r && r.ok === false && r.login && acc && acc.creds) { server.loggedIn.delete(id); if (await ensureSession(accountById(id))) await pullWith(id).catch(() => {}); }
    await pullWebBackup().catch((e) => log('backup settings from the website: ' + e.message));
    return;
  }
  if (acc && acc.creds && Date.now() - lastPermRefresh > PERM_REFRESH_MS) {
    lastPermRefresh = Date.now();
    const permKey = 'perm_' + id;
    const r = await server.login(permKey, acc.creds).catch(() => ({ ok: false }));
    if (r.ok) key = permKey;
  } else if (server.loggedIn.get('perm_' + id)) key = 'perm_' + id;
  if (!current) return;
  await pullWith(key).catch(() => {});
  await pullWebBackup().catch((e) => log('backup settings from the website: ' + e.message));
}

// Signing out on the till signs out on the website too (it closes the person's row in the website's login log),
// but only once everything that person sold here is on the website: their uploads need that sign-in.
const logoutWait = new Map();
function websiteLogout(account, userId) {
  clearTimeout(logoutWait.get(account));
  const t0 = Date.now();
  const tryNow = async () => {
    logoutWait.delete(account);
    if (current && current.account === account) return;           // signed in again: keep the session
    const waiting = db.pendingSales(1000).some((p) => Number(p.user_id) === Number(userId)) || db.kitchenPending(1000).some((k) => Number((db.saleById(k.id) || {}).user_id) === Number(userId)) || db.deletesWaiting().some((d) => Number(d.user_id) === Number(userId));
    if ((waiting || !online || state.syncing || sending.size) && Date.now() - t0 < 6 * 3600 * 1000) { logoutWait.set(account, setTimeout(tryNow, 15000)); return; }
    if (!server.loggedIn.get(account)) return;
    const r = await server.logoutWebsite(account).catch((e) => ({ ok: false, error: e.message }));
    log('website sign-out for ' + ((store.sec.accounts[account] || {}).name || account) + ': ' + (r.ok ? 'done' : r.error));
  };
  logoutWait.set(account, setTimeout(tryNow, 3000));
}

// creds: { email, password } or { pin }
async function signIn(creds) {
  if (!store.cfg.baseUrl) return { ok: false, error: 'Set the website address first (Settings).' };
  const ident = Store.identity(creds).id;
  if (!Store.identity(creds).secret) return { ok: false, error: creds.pin ? 'Type your PIN' : 'Type your email and password' };
  let user = null; let verifiedOnline = false;
  if (online) {
    try {
      const r = await server.login(ident, creds);
      if (!r.ok) return { ok: false, error: creds.pin ? 'Wrong PIN' : 'Wrong email or password' };
      verifiedOnline = true;
      const known = store.sec.accounts[ident];
      if (!db.hasMenu() || !known || !known.userId) {
        const p = await pullWith(ident);
        if (!p.ok && !db.hasMenu()) return { ok: false, error: p.error || 'Could not download the menu' };
        if (p.ok && p.user && p.user.id) user = { id: p.user.id, full_name: p.user.full_name, role: p.user.role, designation: p.user.designation, short_name: p.user.short_name };
      }
      if (!user && known && known.userId) user = db.user(known.userId) || { id: known.userId, full_name: known.name, role: known.role, designation: known.designation };
    } catch (e) {
      log('online sign-in failed, trying offline: ' + e.message);
      online = false; pushStatus();
    }
  }
  if (!verifiedOnline) {
    const a = store.check(creds);
    if (a && a.userId) user = db.user(a.userId) || { id: a.userId, full_name: a.name, role: a.role, designation: a.designation, short_name: a.shortName };
    if (!user) {
      // accounts downloaded from the website (when it provides them): md5 password or PIN
      let u = null;
      if (creds.pin) { const rows = db.userByPin(creds.pin); if (rows.length === 1) u = rows[0]; }
      else { const row = db.userByEmail(creds.email); if (row && row.password && row.password === md5(creds.password)) u = row; }
      if (u) user = u;
    }
    if (!user) return { ok: false, error: 'No internet. This account can sign in offline after it has signed in once with internet on this computer.' };
    if (!db.hasMenu()) return { ok: false, error: 'No internet. The first sign-in needs internet to download the menu.' };
  }
  const u = db.user(user.id) || user;
  const info = { userId: u.id, name: u.full_name || user.full_name || '', role: u.role || user.role || '', designation: u.designation || user.designation || '', shortName: u.short_name || user.short_name || '' };
  const accountId = store.remember(creds, info);
  current = { ...info, account: accountId, isAdmin: isAdminUser(info) };
  log('signed in: ' + current.name + ' (' + (verifiedOnline ? 'online' : 'offline') + ')');
  if (verifiedOnline && db.hasMenu()) backgroundPull();
  webBackup.next = 0;
  shareRetry.now(); paidRetry.now();    // orders that waited for this person's sign-in
  state.lastRunningPull = 0;            // running orders straight away
  kick();
  return { ok: true, user: publicUser() };
}

function publicUser() {
  if (!current) return null;
  const { account, ...rest } = current;
  return { ...rest, perms: perms() };
}

// ---------------------------------------------------------------------------------------------
// permissions: the same rules as the website POS. The website gives each role POS functions
// (pos_1 place order, pos_2 cancel order, pos_3 modify order, pos_4 discount, pos_5 charge, pos_6 tips,
// pos_7 remove items already sent, pos_10 KOT, pos_11 invoice, pos_12 bill, pos_13 print last invoice,
// pos_25 direct invoice). Admins can do everything. Waiters cannot take payment, print, or cancel.
function accessOf(userId) {
  const row = db.user(userId);
  try { return row && row.pos_access ? JSON.parse(row.pos_access) : null; } catch { return null; }
}
function isWaiter() { return !!current && String(current.designation || '').trim().toLowerCase() === 'waiter'; }
function can(key) {
  if (!current) return false;
  if (/^admin$/i.test(String(current.role || ''))) return true;
  const a = accessOf(current.userId);
  if (!a) return true;                    // nothing downloaded from the website yet
  return !!a[key];                         // exactly the website: a switch the role does not have is not allowed
}
function perms() {
  if (!current) return {};
  const w = isWaiter();
  return {
    placeOrder: can('pos_1'), directInvoice: can('pos_25') && !w, cancelOrder: can('pos_2') && !w, modifyOrder: can('pos_3'),
    addCustomer: can('pos_8'), editCustomer: can('pos_9'),
    discount: can('pos_4'), charge: can('pos_5') && !w, tips: can('pos_6') && !w, removeSent: can('pos_7'),
    kot: can('pos_10') && !w, invoice: can('pos_11') && !w, bill: can('pos_12') && !w, printInvoice: can('pos_13') && !w, lastInvoice: can('pos_13') && !w,
    orderType: !w, chooseWaiter: !w, waiter: w, admin: !!current.isAdmin, reports: allowedReports().length > 0,
  };
}
function need(flag, what) { if (!perms()[flag]) throw new Error('You are not allowed to ' + what + '. Ask an admin to give your role this permission on the website.'); }

// ---------------------------------------------------------------------------------------------
// orders
function shortNameFor(u) {
  if (u.shortName) return u.shortName;
  const parts = String(u.name || 'U').trim().split(/\s+/);
  return (parts.map((p) => p[0]).join('').slice(0, 3) || 'U').toUpperCase();
}

function newSaleNo() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  const n = db.nextSaleCounter();
  return shortNameFor(current) + String(d.getFullYear()).slice(-2) + p(d.getMonth() + 1) + p(d.getDate()) + store.cfg.terminalCode + '-' + String(n).padStart(2, '0');
}

function randomCode(n = 15) {
  const c = '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
  const b = crypto.randomBytes(n);
  return [...b].map((x) => c[x % c.length]).join('');
}

// Build local rows from what the screen sent, using the menu in the local database for names,
// prices, taxes and kitchens (never trusting numbers typed in the screen).
function buildSale(input, existing) {
  const s = posSettings();
  const items = new Map(db.all('tbl_food_menus', '1=1').map((i) => [i.id, i]));
  const mods = new Map(db.all('tbl_modifiers', '1=1').map((m) => [m.id, m]));
  const orderType = Number(input.orderType) || 1;
  const prevKot = new Map();
  if (existing) for (const l of existing.lines) prevKot.set(l.id, Number(l.kot_qty) || 0);
  const lines = [];
  for (const l of input.lines || []) {
    const it = items.get(Number(l.food_menu_id));
    const qty = Math.max(0, Number(l.qty) || 0);
    if (!qty) continue;
    let unit;
    if (it) unit = orderType === 2 ? (it.sale_price_take_away || it.sale_price) : orderType === 3 ? (it.sale_price_delivery || it.sale_price) : it.sale_price;
    else unit = Number(l.menu_unit_price) || 0; // item pulled from another till but not in our menu any more
    const lineMods = (l.modifiers || []).map((m) => {
      const mm = mods.get(Number(m.id));
      return { id: Number(m.id), name: mm ? mm.name : m.name, price: mm ? Number(mm.price) || 0 : Number(m.price) || 0, tax_information: mm ? mm.tax_information : '' };
    });
    lines.push({
      id: l.id, food_menu_id: Number(l.food_menu_id), menu_name: it ? it.name : (l.menu_name || ''), qty, menu_unit_price: Number(unit) || 0,
      modifiers: lineMods, discount: l.discount || '', tax_information: it ? it.tax_information : '[]', menu_note: String(l.menu_note || '').slice(0, 150),
      kitchen_id: it ? it.kitchen_id : (l.kitchen_id || null), kitchen_name: it ? it.kitchen_name : (l.kitchen_name || ''),
      item_type: it && /yes/i.test(String(it.bar_item || '')) ? 'Bar Item' : 'Kitchen Item',
      kot_qty: l.id && prevKot.has(l.id) ? Math.min(qty, prevKot.get(l.id)) : Math.min(qty, Number(l.kot_qty) || 0),
    });
  }
  const t = calc.totals({ lines, discount: input.discount, charge: input.charge, tips: input.tips }, s);
  const detailRows = lines.map((l, i) => ({
    food_menu_id: l.food_menu_id, menu_name: l.menu_name, qty: l.qty, tmp_qty: l.qty,
    menu_price_without_discount: t.lines[i].menu_price_without_discount, menu_price_with_discount: t.lines[i].menu_price_with_discount,
    menu_unit_price: l.menu_unit_price, menu_taxes: JSON.stringify(t.lines[i].taxes), menu_discount_value: t.lines[i].menu_discount_value,
    discount_type: t.lines[i].discount_type, menu_note: l.menu_note, discount_amount: t.lines[i].discount_amount, item_type: l.item_type,
    user_id: current.userId, outlet_id: s.outletId || null, kitchen_id: l.kitchen_id, kitchen_name: l.kitchen_name, kot_qty: l.kot_qty,
    modifiers: l.modifiers.map((m) => ({ ...m, menu_taxes: '' })),
  }));
  const now = new Date();
  const header = {
    sale_no: existing ? existing.sale_no : (input.splitNo || newSaleNo()),
    customer_id: String(input.customerId || s.defaultCustomer || 1), customer_name: input.customerName || 'Walk-in Customer',
    total_items: lines.length, sub_total: t.subTotal, vat: t.vat, total_payable: t.payable,
    total_item_discount_amount: t.itemDiscount, sub_total_with_discount: t.subTotalWithDiscount, sub_total_discount_amount: t.orderDiscount,
    total_discount_amount: t.totalDiscount, charge_type: 'service', delivery_charge: String(t.charge), tips_amount: String(t.tips),
    sub_total_discount_value: t.orderDiscountValue, sub_total_discount_type: t.orderDiscountType,
    sale_date: existing ? existing.sale_date : nowDateTime(now).slice(0, 10),
    date_time: existing ? existing.date_time : nowDateTime(now), order_time: existing ? existing.order_time : nowDateTime(now).slice(11),
    user_id: existing && existing.user_id ? existing.user_id : current.userId, user_name: existing && existing.user_name ? existing.user_name : current.name,
    waiter_id: Number(input.waiterId) || null, waiter_name: input.waiterName || '',
    outlet_id: s.outletId || null, company_id: s.companyId || null, order_type: orderType,
    counter_id: Number(store.cfg.counterId || s.counterId) || 0, sale_vat_objects: JSON.stringify(t.vatObjects),
    random_code: existing && existing.random_code ? existing.random_code : randomCode(), orders_table_text: input.tableName || '',
    table_id: Number(input.tableId) || null, token_number: existing ? existing.token_number || '' : '',
  };
  return { header, detailRows, totals: t, table: input.tableId ? { table_id: Number(input.tableId), persons: Number(input.persons) || 1 } : null };
}

// action: 'kot' (place order: running + kitchen tickets) | 'pay' (invoice: closes the order) | 'bill' (print bill, keep running)
function saveOrder(input) {
  if (!current) throw new Error('Not signed in');
  const existing = input.saleId ? db.saleById(input.saleId) : null;
  if (existing && existing.sync_status !== 'running') throw new Error(existing.del_status === 'Closed elsewhere' ? 'This order was already paid or closed on another till' : 'This order is already closed');
  // the screen still shows the order as it was before another till changed it: saving would undo that change
  if (existing && input.version && Number(input.version) !== Number(existing.updated_at)) return { ok: false, stale: true, error: 'This order was changed on another till.' };
  const P = perms();
  if (input.action === 'kot') need(existing ? 'modifyOrder' : 'placeOrder', existing ? 'modify orders' : 'place orders');
  if (input.action === 'pay') need(existing || input.splitNo ? 'invoice' : 'directInvoice', existing || input.splitNo ? 'take payment for orders' : 'make a direct invoice');
  if (input.action === 'bill') need('bill', 'print bills');
  if (!input.splitNo && String(input.discount || '').trim() && Number(String(input.discount).replace('%', '')) && !P.discount) throw new Error('You are not allowed to give discounts.');
  if (!input.splitNo && (input.lines || []).some((l) => String(l.discount || '').trim() && Number(String(l.discount).replace('%', ''))) && !P.discount) throw new Error('You are not allowed to give discounts.');
  if (Number(String(input.charge || '').replace('%', '')) && !P.charge) throw new Error('You are not allowed to add a charge.');
  if (Number(input.tips) && !P.tips) throw new Error('You are not allowed to add tips.');
  if (existing && !P.removeSent) {
    const now = new Map((input.lines || []).filter((l) => l.id).map((l) => [Number(l.id), Number(l.qty) || 0]));
    for (const l of existing.lines) if ((Number(l.kot_qty) || 0) > 0 && (now.get(l.id) || 0) < Number(l.kot_qty)) throw new Error('You are not allowed to remove items the kitchen already has (' + l.menu_name + ').');
  }
  if (P.waiter && existing && Number(existing.waiter_id) !== Number(current.userId) && Number(existing.user_id) !== Number(current.userId)) throw new Error('This order belongs to another waiter (' + (existing.waiter_name || '') + ').');
  if (P.waiter) { input.waiterId = current.userId; input.waiterName = current.name; input.orderType = existing ? existing.order_type : 1; }
  if (input.action === 'kot') {
    if (!Number(input.waiterId) && !(existing && Number(existing.waiter_id))) throw new Error('Choose a waiter before placing the order.');
    const type = Number(input.orderType || (existing && existing.order_type) || 1);
    if (type === 1 && !Number(input.tableId) && !(existing && Number(existing.table_id))) throw new Error('Choose a table for a Dine In order.');
  }
  const { header, detailRows, totals, table } = buildSale(input, existing);
  if (!detailRows.length) throw new Error('Add at least one item');
  const action = input.action;
  let payments = [];
  if (action === 'pay') {
    payments = (input.payments || []).filter((p) => Number(p.amount) > 0).map((p) => ({ payment_id: Number(p.payment_id), payment_name: p.payment_name, amount: Number(p.amount) }));
    if (!payments.length) {
      const pm = db.all('tbl_payment_methods')[0];
      payments = [{ payment_id: pm ? pm.id : 1, payment_name: pm ? pm.name : 'Cash', amount: totals.payable }];
    }
    const paid = payments.reduce((a, p) => a + p.amount, 0);
    const given = Number(input.given) || paid;
    // what is kept as paid never exceeds the bill; the rest is change
    let over = Math.max(0, paid - totals.payable);
    for (let i = payments.length - 1; i >= 0 && over > 0; i--) { const cut = Math.min(over, payments[i].amount); payments[i].amount = calc.round(payments[i].amount - cut, totals.precision); over -= cut; }
    payments = payments.filter((p) => p.amount > 0);
    const paidKept = payments.reduce((a, p) => a + p.amount, 0);
    Object.assign(header, {
      order_status: 3, sync_status: 'pending', paid_amount: calc.round(paidKept, totals.precision), due_amount: calc.round(Math.max(0, totals.payable - paidKept), totals.precision),
      given_amount: calc.round(given, totals.precision), change_amount: calc.round(Math.max(0, given - totals.payable), totals.precision),
      payment_method_id: payments[0] ? payments[0].payment_id : null, paid_date_time: nowDateTime(), sync_attempts: 0, sync_error: null,
      kitchen_sync: null,
      // like the website: the sale belongs to the person who invoices it (reports, receipt, upload with their sign-in)
      user_id: current.userId, user_name: current.name,
      // and to their shift: the register report counts sales from the time this person's register opened
      date_time: nowDateTime(), sale_date: nowDateTime().slice(0, 10),
    });
  } else {
    Object.assign(header, { order_status: 1, sync_status: 'running', paid_amount: 0, due_amount: 0, kitchen_sync: 'pending', server_hash: null });
  }
  // kitchen tickets: only what the kitchen has not had yet
  const toKitchen = [];
  if (action === 'kot' || action === 'pay') {
    detailRows.forEach((d) => {
      const extra = d.qty - (Number(d.kot_qty) || 0);
      if (extra > 0) toKitchen.push({ ...d, qty: extra });
      d.kot_qty = d.qty;
    });
  }
  const saleId = db.saveSale({ ...header, kot_count: (existing ? existing.kot_count : 0) + (toKitchen.length ? 1 : 0) }, detailRows, payments, table, { mine: true, close: existing && action === 'pay' ? 'paid' : null });
  const saved = db.saleById(saleId);
  const kitchens = db.all('tbl_kitchens', '1=1');
  let printedTo = [];
  if (toKitchen.length) printedTo = printer.kot(saved, toKitchen, kitchens, { time: nowDateTime() });
  if (action === 'pay' && store.cfg.autoPrintReceipt) printer.receipt(withCustomer(saved), posSettings());
  if (action === 'bill') printer.receipt({ ...withCustomer(saved), user_name: current.name }, posSettings(), { bill: true });
  log(`order ${saved.sale_no} saved (${action}), total ${saved.total_payable}, kitchen: ${printedTo.join(', ') || '-'}`);
  kick();
  pushStatus();
  return { ok: true, saleId, saleNo: saved.sale_no, kitchens: printedTo, sale: saved };
}

// ---------------------------------------------------------------------------------------------
// sync. Running orders and paid sales go up separately, so neither waits for the other; `sending` makes sure
// the website never gets the same order twice at once.
const RUNNING_PULL_MS = Number(process.env.ROJEY_RUNNING_MS) || 2500;
const MASTER_PULL_MS = Number(process.env.ROJEY_MASTER_MS) || 30 * 1000;
let kickTimer = null;
function kick() {
  clearTimeout(kickTimer);
  kickTimer = setTimeout(() => {
    shareRunning();
    // a change while an upload run is busy: run again the moment it ends, not at the next tick
    if (state.syncing) state.again = true; else syncOnce().catch((e) => log('sync error ' + e.message));
    if (bstate.running) bstate.again = true; else if (backup) backupOnce().catch((e) => log('backup error ' + e.message));
  }, 50);
}

// strict: a sale must reach the website with its own person's sign-in (the website records the signed-in
// person as the seller). It waits for that sign-in rather than using someone else's, unless that person's
// sign-in no longer works (password changed), so nothing is ever stuck.
// fallback: when the seller's own sign-in keeps failing for this order, upload it with another sign-in so it
// reaches the website anyway (it is sent again as the seller later, see wrongUploader).
async function withAccount(userId, fn, strict, fallback) {
  const owner = store.accountForUser(userId);
  const tried = new Set();
  let ownerProblem = '';
  if (owner && usable(owner)) {
    tried.add(owner.id);
    if (await ensureSession(owner)) {
      const r = await attempts(owner, fn);
      if (r.state === 'ok' || r.network || (strict && !fallback)) return r;
      ownerProblem = r.text || r.state;
    } else if (strict && !fallback) return { state: 'error', text: 'Waiting to sign in on the website as ' + (owner.name || 'the seller') };
  }
  const list = [];
  if (current) list.push(accountById(current.account));
  for (const [id, a] of Object.entries(store.sec.accounts).sort((x, y) => (y[1].savedAt || 0) - (x[1].savedAt || 0))) list.push({ id, ...a });
  for (const acc of list) {
    if (!acc || tried.has(acc.id) || !usable(acc)) continue;
    tried.add(acc.id);
    if (!(await ensureSession(acc))) continue;
    const r = await attempts(acc, fn);
    if (r.state === 'ok' || r.network) return r;
    ownerProblem = ownerProblem || r.text || r.state;
  }
  return { state: 'error', text: ownerProblem || (tried.size ? 'Sign-in on the website failed' : 'No saved sign-in can upload this order yet') };
}

async function attempts(acc, fn) {
  for (let attempt = 0; attempt < 3; attempt++) {
    const session = server.loggedIn.get(acc.id);
    const r = await fn(acc.id);
    if (r && typeof r === 'object') r.by = Number(acc.userId) || null;
    // (another upload may have signed in again meanwhile: then that new session is used, not closed)
    if (r.state === 'login') { if (server.loggedIn.get(acc.id) === session) server.loggedIn.delete(acc.id); if (!(await ensureSession(acc))) return { state: 'error', text: 'Sign-in on the website failed' }; continue; }
    if (r.state === 'register') {
      if (!store.cfg.autoOpenRegister) return { state: 'error', text: 'Register closed on the website' };
      await server.openRegister(acc.id, null, store.cfg.counterId);
      continue;
    }
    return r;
  }
  return { state: 'error', text: 'Website kept refusing' };
}

// one website request that never answers must not stop uploads: after this long a new run starts anyway
const SYNC_STUCK_MS = Number(process.env.ROJEY_SYNC_STUCK_MS) || 3 * 60 * 1000;
let syncRun = 0;
const requeuedAt = new Map();   // sale id -> when it was last sent again for the right person
async function stillOnline() { try { return await server.ping(6000); } catch { return false; } }

// An order the website refuses waits longer after each try (5 s, 10 s, 20 s ... 5 min), so it never takes the
// turn of a good one. Nothing is given up: it stays in the database and is tried until the website takes it.
// A change to the order, the sync button or a restart tries it at once.
const RETRY_FIRST_MS = Number(process.env.ROJEY_RETRY_MS) || 5000;
const RETRY_MAX_MS = 5 * 60 * 1000;
class Retry {
  constructor(free) { this.free = free; this.map = new Map(); }   // free: failures before it starts to wait
  entry(o) { const e = this.map.get(o.id); return e && e.ver === o.updated_at ? e : null; }
  failed(o) {
    const n = ((this.entry(o) || {}).n || 0) + 1;
    const wait = n <= this.free ? 0 : Math.min(RETRY_MAX_MS, RETRY_FIRST_MS * 2 ** Math.min(n - this.free - 1, 10));
    this.map.set(o.id, { ver: o.updated_at, n, next: Date.now() + wait, wait });
    return wait;
  }
  done(o) { this.map.delete(o.id); }
  tries(o) { return (this.entry(o) || {}).n || 0; }
  ready(o) { const e = this.entry(o); return !e || Date.now() >= e.next || e.next - Date.now() > RETRY_MAX_MS; }   // (the clock was set back)
  now() { for (const e of this.map.values()) e.next = 0; }
}
const shareRetry = new Retry(0);
const paidRetry = new Retry(2);      // the 3rd try may use another sign-in (see withAccount), so the first ones are quick
const sending = new Set();           // ids of the orders being sent now

// Running orders -> the website, so the kitchen screen and the other tills see them. Two new orders at a time,
// plus one lane only for orders that failed before: whatever those do, a new order goes out at once.
const lanes = { fresh: 0, retry: 0 };
const LANES = { fresh: 2, retry: 1 };
function nextToShare(lane) {
  // (customer_id below 0: its new customer is not on the website yet)
  return db.kitchenPending(1000).find((k) => Number(k.customer_id) >= 0 && !sending.has(k.id) && (shareRetry.tries(k) ? 'retry' : 'fresh') === lane && shareRetry.ready(k));
}
function shareRunning() {
  if (!online || !store.cfg.baseUrl) return;
  for (const lane of ['fresh', 'retry']) {
    while (lanes[lane] < LANES[lane] && nextToShare(lane)) {
      lanes[lane]++;
      shareLane(lane).catch((e) => log('order share error ' + e.message)).finally(() => { lanes[lane]--; });
    }
  }
}
async function shareLane(lane) {
  const skip = new Set();
  while (online) {
    const k = nextToShare(lane);
    if (!k || skip.has(k.id)) return;
    sending.add(k.id);
    try { if (!(await shareOrder(k))) skip.add(k.id); } finally { sending.delete(k.id); }
    if ((db.saleById(k.id) || {}).sync_status === 'pending') kick();      // paid meanwhile: the sale can go up now
  }
}
async function shareOrder(k) {
  const sale = db.saleById(k.id);
  const json = buildOrderJson(sale, posSettings(), { running: true });
  const what = { cancel: 'cancelled order', delete: 'split order' }[k.kitchen_sync] || 'running order';
  const t0 = Date.now();
  const r = await withAccount(sale.user_id, async (acc) => {
    if (k.kitchen_sync === 'delete') return server.mergeDelete(acc, sale.sale_no);
    if (k.kitchen_sync !== 'cancel') return server.kitchenPush(acc, json);
    const x = await server.kitchenCancel(acc, json);
    // The website answers 500 to a cancel when it no longer has the order as running (its "order deleted" note needs
    // the order's id). Taking it off the running orders is all that is left to do, and this call does only that.
    if (x.state === 'error' && x.text === 'HTTP 500') {
      const y = await server.mergeDelete(acc, sale.sale_no);
      if (y.state === 'ok') { log('cancelled order ' + sale.sale_no + ': the website had already closed it'); return y; }
    }
    return x;
  }).catch((e) => ({ state: 'error', text: e.message, network: true }));
  if (r.state === 'ok') {
    shareRetry.done(k);
    db.kitchenDone(sale.id, sale.updated_at, k.kitchen_sync);
    log(what + ' ' + sale.sale_no + ' on the website (' + ((Date.now() - t0) / 1000).toFixed(1) + ' s)');
    return true;
  }
  const wait = shareRetry.failed(k);
  log(what + ' share failed ' + sale.sale_no + ': ' + r.text + ' (next try in ' + Math.round(wait / 1000) + ' s)');
  if (r.network && online && !(await stillOnline())) { online = false; log('connection: OFFLINE (order share)'); pushStatus(); }
  return false;
}

async function syncOnce(limit = 25) {
  if (!online || !store.cfg.baseUrl) return;
  shareRunning();
  if (state.syncing) {
    if (Date.now() - state.syncStarted < SYNC_STUCK_MS) return;
    log('upload run was stuck for ' + Math.round((Date.now() - state.syncStarted) / 1000) + 's; starting a new one');
  }
  const run = ++syncRun;
  state.syncing = true; state.syncStarted = Date.now(); pushStatus();
  const s = posSettings();
  try {
    // 0) customers added or changed here -> the website (orders for a new customer wait for its number)
    for (const c of db.pendingCustomers()) {
      if (!online) break;
      const r = await withAccount(current ? current.userId : null, (acc) => server.saveCustomer(acc, c)).catch((e) => ({ state: 'error', text: e.message }));
      const newId = r.state === 'ok' && r.json && Number(r.json.customer_id);
      if (newId) { db.customerSynced(c.id, newId); shareRunning(); log('customer ' + c.name + ' saved on the website (' + newId + ')'); send('catalog-changed', {}); }
      else log('customer upload failed ' + c.name + ': ' + (r.text || r.state));
    }
    // 0b) sales the website has under the wrong person: send again with the seller's own sign-in
    const wrong = db.wrongUploader().filter((w) => { const a = store.accountForUser(w.user_id); return a && !a.broken && Date.now() - (requeuedAt.get(w.id) || 0) > 20 * 60 * 1000; }).slice(0, 25);
    for (const w of wrong) requeuedAt.set(w.id, Date.now());
    if (wrong.length) { db.requeue(wrong.map((w) => w.id)); log('sending ' + wrong.length + ' sale(s) again so the website shows the person who invoiced them'); }
    if (!store.cfg.reupload253) {
      // once: sales of the last 2 days go up again with the seller's sign-in, so today's website reports match the till
      const since = nowDateTime(new Date(Date.now() - 2 * 86400000));
      const n = db.requeue(db.paidSince(since));
      store.saveConfig({ reupload253: true });
      if (n) log('sending ' + n + ' recent sale(s) again so website reports show who invoiced them');
    }
    // (running orders have their own lanes: shareRunning)
    // 1) paid orders -> Sale/push_online (same upload the web POS uses; the website updates by sale_no, so a repeat never doubles)
    // the list is read again after every sale, so a sale made meanwhile goes before the older ones
    const tried = new Set();
    while (tried.size < limit && online && run === syncRun) {
      const p = db.pendingSales(1000).find((x) => !tried.has(x.id) && !sending.has(x.id) && paidRetry.ready(x));
      if (!p) break;
      tried.add(p.id);
      const sale = db.saleById(p.id);
      if (Number(sale.customer_id) < 0) continue;     // its new customer is not on the website yet
      sending.add(p.id);
      try {
        const json = buildOrderJson(sale, s);
        const r = await withAccount(sale.user_id, async (acc) => {
          const x = await server.push(acc, json, sale.id);
          return x === 'ok' ? { state: 'ok' } : x === 'login' || x === 'register' ? { state: x } : { state: 'error', text: x.replace(/^error:/, '') };
        }, true, (p.sync_attempts || 0) >= 2).catch((e) => ({ state: 'error', text: e.message, network: true }));
        if (r.state === 'ok') {
          paidRetry.done(p); db.markSynced(sale.id, sale.updated_at, store.cfg.baseUrl, json, r.by);
          if (r.by && Number(r.by) !== Number(sale.user_id)) log('sale ' + sale.sale_no + ' uploaded with another sign-in; it is sent again as ' + sale.user_name + ' when that sign-in works');
          db.log(sale.sale_no, 'ok', '');
          state.lastSync = Date.now(); state.lastError = '';
        } else {
          paidRetry.failed(p); db.markFailed(sale.id, r.text); db.log(sale.sale_no, 'error', r.text);
          state.lastError = sale.sale_no + ': ' + r.text; log('upload failed ' + state.lastError);
          // a slow answer for one order must not stop the others: stop only if the website is really unreachable
          if (r.network && !(await stillOnline())) { online = false; log('connection: OFFLINE (upload)'); pushStatus(); break; }
        }
        pushStatus();
      } finally { sending.delete(p.id); }
    }
    // 2) orders saved by the previous version of the app
    for (const o of db.legacyPending()) {
      if (!online) break;
      let uid = null; try { uid = JSON.parse(o.order_json).user_id; } catch { /* */ }
      const r = await withAccount(uid, async (acc) => {
        const x = await server.push(acc, o.order_json, o.local_id || o.rid);
        return x === 'ok' ? { state: 'ok' } : x === 'login' || x === 'register' ? { state: x } : { state: 'error', text: x };
      }).catch((e) => ({ state: 'error', text: e.message }));
      if (r.state === 'ok') { db.legacyDone(o.rid); db.log(o.sale_no, 'ok', 'from version 1'); } else db.legacyFailed(o.rid, r.text);
    }
    // 4) running orders from other tills: their own loop (runningLoop), so a long upload never delays them
    runningTick();
    // 5) keep the database small
    const removed = db.purgeSynced(store.cfg.keepSyncedDays, !!(backupCfg() || {}).enabled);   // also while the backup is paused
    if (removed) log('removed ' + removed + ' uploaded orders older than ' + store.cfg.keepSyncedDays + ' days');
  } finally {
    if (run === syncRun) { state.syncing = false; pushStatus(); if (state.again) { state.again = false; setTimeout(() => syncOnce().catch((e) => log('sync error ' + e.message)), 0); } }
  }
}

// Proof, not trust: every few minutes the till asks the website which of the sales it uploaded in the last
// 3 days the website really has (the same check the web POS makes for invoiced orders). Any the website does not
// have (lost upload, deleted, "reset daily sales") goes up again by itself. The backup database is checked too.
const VERIFY_MS = Number(process.env.ROJEY_VERIFY_MS) || 2 * 60 * 1000;
let lastVerify = 0; let verifying = false;
const reverified = new Map();
async function verifyUploads(force) {
  if (verifying || !online || (!force && Date.now() - lastVerify < VERIFY_MS)) return;
  verifying = true; lastVerify = Date.now();
  try {
    const rows = db.syncedPaidSince(Date.now() - 3 * 86400000);
    let again = 0;
    for (let i = 0; i < rows.length; i += 100) {
      const chunk = rows.slice(i, i + 100);
      const r = await withAccount(current ? current.userId : chunk[0].user_id, (acc) => server.pullRunning(acc, [], chunk.map((x) => x.sale_no))).catch((e) => ({ state: 'error', text: e.message }));
      if (r.state !== 'ok' || !r.json || !Array.isArray(r.json.already_invoiced_orders)) { log('upload check: the website did not answer (' + (r.text || r.state) + ')'); break; }
      const have = new Set(r.json.already_invoiced_orders.filter(Boolean).map((o) => o.sale_no));
      // not there because an admin deleted it on another till: leave it deleted
      const missingNow = chunk.filter((x) => !have.has(x.sale_no)).map((x) => x.sale_no);
      const gone = new Set(missingNow.length && backup && backup.enabled() ? await backup.deletedOnes(missingNow).catch(() => []) : []);
      for (const no of gone) { db.deletedElsewhere(no); log('sale ' + no + ' was deleted by an admin on another till: deleted here too'); }
      const lost = chunk.filter((x) => !have.has(x.sale_no) && !gone.has(x.sale_no) && Date.now() - (reverified.get(x.id) || 0) > 10 * 60 * 1000);
      for (const x of lost) reverified.set(x.id, Date.now());
      if (lost.length) { again += db.requeue(lost.map((x) => x.id)); log('upload check: the website does not have ' + lost.map((x) => x.sale_no).join(', ') + ': sending again'); }
    }
    if (again) kick();
    if (backup && backup.enabled()) {
      const done = rows.filter((x) => x.backup_ver === x.updated_at);
      for (let i = 0; i < done.length; i += 200) {
        const chunk = done.slice(i, i + 200);
        const got = await backup.query('tbl_sales', "SELECT sale_no FROM tbl_sales WHERE del_status='Live' AND sale_no IN (?)", [chunk.map((x) => x.sale_no)]).catch(() => null);
        if (!got) break;
        const have = new Set(got.map((g) => g.sale_no));
        const lost = chunk.filter((x) => !have.has(x.sale_no));
        if (lost.length) { db.backupForget(lost.map((x) => x.id)); log('backup check: the backup does not have ' + lost.map((x) => x.sale_no).join(', ') + ': writing again'); kick(); }
      }
    }
  } finally { verifying = false; }
}

// The sync button (everyone): wait for the upload already running, then send every waiting order,
// run after run, until nothing is left or nothing more can go.
async function syncAll() {
  await probe();
  if (!online) return;
  const t0 = Date.now();
  while (state.syncing && Date.now() - t0 < 90 * 1000 && Date.now() - state.syncStarted < SYNC_STUCK_MS) await new Promise((r) => setTimeout(r, 250));
  state.lastRunningPull = 0;
  shareRetry.now(); paidRetry.now();
  shareRunning();
  while ((lanes.fresh || lanes.retry) && Date.now() - t0 < 90 * 1000) await new Promise((r) => setTimeout(r, 100));
  const waiting = () => { const c = db.syncCounts(); return c.pending + db.kitchenPending(1000).length + db.legacyPending().length; };
  for (let i = 0; i < 50 && online; i++) {
    const before = waiting();
    await syncOnce(200);
    const after = waiting();
    if (!after || after >= before) break;
  }
  // and the running orders of the other tills, now
  const t1 = Date.now();
  while (runningBusy && Date.now() - t1 < 15000) await new Promise((r) => setTimeout(r, 100));
  if (online && current && !runningBusy) { runningBusy = true; state.lastRunningPull = Date.now(); try { await pullRunningOrders(); } catch (e) { log('running pull failed: ' + e.message); } finally { runningBusy = false; } }
  await verifyUploads(true).catch((e) => log('upload check failed: ' + e.message));
  log('sync button: ' + waiting() + ' waiting after the upload');
}

// A cashier on the website sees every running order of the outlet; anyone else sees only their own.
// So the till also asks with a cashier sign-in saved on it, and everyone here sees every order.
// (every cashier saved here: each one sees the orders of their own counter)
function cashierUserIds() {
  return [...new Set(Object.values(store.sec.accounts || {}).filter((a) => a && usable(a) && a.userId && String(a.designation || '').toLowerCase() === 'cashier').map((a) => Number(a.userId)))];
}
const missing = new Map();   // sale_no -> how many pulls in a row did not list it

// Running orders from every other till and the web POS, through the website (so any network works).
// Its own loop, every 2.5 s, independent of uploads; a failed or slow round is simply tried again next tick.
let runningBusy = false;
function runningTick() {
  if (!current || !online || runningBusy || Date.now() - state.lastRunningPull < RUNNING_PULL_MS) return;
  runningBusy = true; state.lastRunningPull = Date.now();
  pullRunningOrders().catch((e) => log('running pull failed: ' + e.message)).finally(() => { runningBusy = false; });
}

async function pullRunningOrders() {
  if (!current) return;
  const local = db.runningSaleNos();
  const own = local.filter((r) => r.kitchen_sync === 'pending' || r.kitchen_sync === 'cancel' || (!r.kitchen_sync && r.origin !== 'server')).map((r) => r.sale_no);
  const all = local.map((r) => r.sale_no);
  const askers = [Number(current.userId)];
  for (const id of cashierUserIds()) if (!askers.includes(id) && askers.length < 6) askers.push(id);
  const rows = new Map(); const invoiced = new Set(); const askedAs = new Set();
  const answers = await Promise.all(askers.map(async (uid) => {
    let usedUser = null;
    const r = await withAccount(uid, (acc) => { usedUser = Number((store.sec.accounts[acc] || {}).userId) || null; return server.pullRunning(acc, own, all); }).catch(() => ({ state: 'error' }));
    return { r, usedUser };
  }));
  for (const { r, usedUser } of answers) {
    if (r.state !== 'ok' || !r.json) continue;
    if (usedUser) askedAs.add(usedUser);
    for (const o of r.json.already_invoiced_orders || []) if (o && o.sale_no) invoiced.add(o.sale_no);
    for (const row of r.json.get_all_running_order_for_new_pc || []) if (row && row.sale_no && !rows.has(row.sale_no)) rows.set(row.sale_no, row);
  }
  if (!askedAs.size) return;
  let changed = 0; const modified = [];
  for (const no of invoiced) { if (all.includes(no)) { if (db.closedElsewhere(no, 'paid')) changed++; } }
  const seen = new Set();
  for (const row of rows.values()) {
    if (!row || !row.sale_no || invoiced.has(row.sale_no)) continue;
    seen.add(row.sale_no);
    const content = typeof row.self_order_content === 'string' ? row.self_order_content : JSON.stringify(row.self_order_content || {});
    const hash = crypto.createHash('sha1').update(content).digest('hex');
    const ex = db.saleByNo(row.sale_no);
    const open = ex && ex.sync_status === 'running';
    if (open && (ex.server_hash === hash || ex.kitchen_sync === 'pending')) continue;
    let o;
    try { o = parseServerOrder(content); } catch { continue; }
    // finished here or on another till, and the website does not know yet
    const ended = db.closed(row.sale_no);
    if (Db.ends(ended, o.rj ? o.rj.ver : 0) || (ex && !open && !(ended && o.rj && ex.sync_status === 'cancelled'))) continue;
    if (open && o.rj) {
      const have = { ver: Number(ex.lan_ver) || 0, till: ex.lan_till || '' };
      if (!Db.newer(o.rj, have)) {
        db.setServerHash(ex.id, hash);
        // an older upload reached the website after this till's newer one: send the newer one again
        if (Db.newer(have, o.rj) && ex.lan_till === db.till && ex.kitchen_sync === 'done') { db.resend(ex.id); kick(); }
        continue;
      }
    } else if (open) {
      // no version: written by the web POS or an older till. The version this order was made from is not a change.
      if (ex.web_base === hash) { db.setServerHash(ex.id, hash); continue; }
      // this till's own order, as it sent it: just remember the website's version
      if (!ex.server_hash && ex.origin !== 'server') { db.setServerHash(ex.id, hash); continue; }
    }
    if (open) modified.push(row.sale_no);
    const version = o.rj ? { lan_ver: o.rj.ver, lan_till: o.rj.till, lan_base: o.rj.base, split_count: Math.max(o.rj.splits, ex ? Number(ex.split_count) || 0 : 0) }
      : { lan_ver: (ex ? Number(ex.lan_ver) || 0 : 0) + 1, lan_till: 'web', lan_base: ex ? `${Number(ex.lan_ver) || 0}|${ex.lan_till || ''}` : '' };
    const s = posSettings();
    const t = calc.totals({ lines: o.lines, discount: o.discount, charge: o.charge, tips: o.tips }, s);
    const detailRows = o.lines.map((l, i) => ({
      food_menu_id: l.food_menu_id, menu_name: l.menu_name, qty: l.qty, tmp_qty: l.qty, menu_unit_price: l.menu_unit_price,
      menu_price_without_discount: t.lines[i].menu_price_without_discount, menu_price_with_discount: t.lines[i].menu_price_with_discount,
      menu_taxes: JSON.stringify(t.lines[i].taxes), menu_discount_value: t.lines[i].menu_discount_value, discount_type: t.lines[i].discount_type,
      discount_amount: t.lines[i].discount_amount, menu_note: l.menu_note, kitchen_id: l.kitchen_id, kitchen_name: l.kitchen_name,
      kot_qty: l.qty, item_type: l.item_type, modifiers: l.modifiers, user_id: o.header.user_id, outlet_id: s.outletId || null,
    }));
    const header = {
      ...o.header, total_items: o.lines.length, sub_total: t.subTotal, vat: t.vat, total_payable: t.payable,
      total_item_discount_amount: t.itemDiscount, sub_total_with_discount: t.subTotalWithDiscount, sub_total_discount_amount: t.orderDiscount,
      total_discount_amount: t.totalDiscount, sub_total_discount_value: t.orderDiscountValue, sub_total_discount_type: t.orderDiscountType,
      delivery_charge: String(t.charge), tips_amount: String(t.tips), sale_vat_objects: JSON.stringify(t.vatObjects),
      ...version, del_status: 'Live', order_status: 1, sync_status: 'running', origin: 'server', kitchen_sync: 'done', server_hash: hash, outlet_id: s.outletId || null,
      company_id: s.companyId || null, table_id: o.table ? o.table.table_id : null,
    };
    db.saveSale(header, detailRows, [], o.table);
    db.onOrder(row.sale_no);             // tills that cannot ask the website get it from here
    changed++;
  }
  // a pulled order that the website no longer lists was closed or cancelled on another till
  // An order is taken off this till only when the website says it was paid, or when the person who placed it
  // asks the website and it is gone three times in a row (cancelled there). Orders other people placed are never
  // dropped just because the signed-in person's view of the website does not list them.
  for (const l of local) {
    if (seen.has(l.sale_no) || invoiced.has(l.sale_no)) { missing.delete(l.sale_no); continue; }
    if (l.kitchen_sync === 'pending' || l.kitchen_sync === 'cancel' || !l.server_hash) continue;
    if (!askedAs.has(Number(l.user_id))) continue;
    const n = (missing.get(l.sale_no) || 0) + 1; missing.set(l.sale_no, n);
    if (n < 3) continue;
    missing.delete(l.sale_no);
    if (l.origin !== 'server') {
      // this till's own order and the website has no sale for it: never drop it (that is how a sale gets lost).
      // It stays here and goes to the website again; paying or cancelling it here closes it everywhere.
      if (db.reshare(l.sale_no)) { log('running order ' + l.sale_no + ' was not on the website any more and is not paid there: kept here and sent again'); kick(); }
      continue;
    }
    db.closedElsewhere(l.sale_no, 'gone'); changed++; log('running order ' + l.sale_no + ' from another till is no longer on the website: closed here');
  }
  if (changed) { log('running orders updated from the website: ' + changed); send('running-changed', { modified }); }
}

// ---------------------------------------------------------------------------------------------
// tills on the same network share running orders directly (src/lan.js)
const lanModified = []; let lanTimer = null; let lanSig = ''; let lanKeys = [];
const cleanCode = (c) => String(c || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
function newLanCode() { const a = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'; return Array.from({ length: 16 }, () => a[crypto.randomInt(a.length)]).join('').replace(/(.{4})(?=.)/g, '$1-'); }
// The secret the tills have in common: the backup login (every till of a website gets the same one), or a code an admin types.
function lanSecrets() {
  const b = backupCfg() || {};
  return [!backupPaused() && String(b.dbPassword || '').length >= WEAK ? 'backup:' + b.dbPassword : '', cleanCode(store.sec.lanCode).length >= WEAK ? 'code:' + cleanCode(store.sec.lanCode) : ''].filter(Boolean);
}
function applyLan() {
  if (!lan) return;
  const place = store.cfg.baseUrl && db.hasMenu() ? placeOf(store.cfg.baseUrl, posSettings().outletId) : '';
  const secrets = lanSecrets(); const sig = md5(JSON.stringify([place, secrets]));
  if (sig !== lanSig) { lanSig = sig; lanKeys = place ? secrets.map((x) => makeKey(x, place)) : []; }   // (making a key is slow on purpose)
  lan.configure(store.cfg.lanOn !== false, lanKeys);
}
// An order changed on two tills that could not hear each other: nothing either of them added is dropped. The newer
// version is kept, plus the items (or quantity) only the other one has; an item too many can be taken off by a person,
// an item that vanished from the bill is a lost sale. Both tills work this out alike, so they end up the same.
function mergeOrders(no, a, b) {
  const ver = (x) => ({ ver: Number(x.ver) || 0, till: x.till });
  const [win, lose] = Db.newer(ver(a), ver(b)) ? [a, b] : [b, a];
  const keyOf = (l) => JSON.stringify([Number(l.food_menu_id), (l.modifiers || []).map((m) => Number(m.id)).sort((x, y) => x - y), l.menu_note || '']);
  const sum = (ls, k, f) => ls.filter((l) => keyOf(l) === k).reduce((n, l) => n + (Number(l[f]) || 0), 0);
  const lines = win.l.map((l) => ({ ...l, modifiers: l.modifiers || [] })); let added = false;
  for (const k of new Set(lose.l.map(keyOf))) {
    const q = sum(lose.l, k, 'qty') - sum(win.l, k, 'qty'); const kot = Math.max(0, sum(lose.l, k, 'kot_qty') - sum(win.l, k, 'kot_qty'));
    const at = lines.find((l) => keyOf(l) === k);
    if (q > 0) { added = true; if (at) { at.qty = Number(at.qty) + q; at.kot_qty = (Number(at.kot_qty) || 0) + kot; } else lines.push({ ...lose.l.find((l) => keyOf(l) === k), qty: q, kot_qty: Math.min(q, kot), menu_discount_value: '', discount_type: 'fixed' }); }
  }
  if (!added) return false;
  const s = posSettings(); const h = win.h; const pct = h.sub_total_discount_type === 'percentage' && h.sub_total_discount_value && !String(h.sub_total_discount_value).endsWith('%');
  const t = calc.totals({ lines: lines.map((l) => ({ ...l, discount: l.menu_discount_value || '', tax_information: (db.db.prepare('SELECT tax_information t FROM tbl_food_menus WHERE id=?').get(l.food_menu_id) || {}).t || '[]' })),
    discount: pct ? h.sub_total_discount_value + '%' : h.sub_total_discount_value, charge: h.delivery_charge, tips: h.tips_amount }, s);
  const top = ver(win);
  db.saveSale({ ...h, total_items: lines.length, sub_total: t.subTotal, vat: t.vat, total_payable: t.payable, total_item_discount_amount: t.itemDiscount, sub_total_with_discount: t.subTotalWithDiscount,
    sub_total_discount_amount: t.orderDiscount, total_discount_amount: t.totalDiscount, sale_vat_objects: JSON.stringify(t.vatObjects),
    order_status: 1, sync_status: 'running', kitchen_sync: 'pending', server_hash: null, lan_ver: top.ver + 1, lan_till: 'merge', lan_base: `${top.ver}|${top.till || ''}` },
  lines.map((l, i) => ({ ...l, tmp_qty: l.qty, menu_price_without_discount: t.lines[i].menu_price_without_discount, menu_price_with_discount: t.lines[i].menu_price_with_discount, menu_taxes: JSON.stringify(t.lines[i].taxes),
    menu_discount_value: t.lines[i].menu_discount_value, discount_type: t.lines[i].discount_type, discount_amount: t.lines[i].discount_amount })), [], win.t);
  log('order ' + no + ': the items of both tills were put together'); db.onOrder(no); kick();
  return true;
}
function lanStatus() {
  const on = store.cfg.lanOn !== false;
  return { on, ready: !!(lan && lan.running), tills: lan ? lan.list() : [], error: (lan && lan.error) || '' };
}
function lanSettings() {
  const code = cleanCode(store.sec.lanCode);
  return { ...lanStatus(), code: code.replace(/(.{4})(?=.)/g, '$1-'), viaBackup: lanSecrets().some((x) => x.startsWith('backup:')), till: store.cfg.terminalCode, windows: process.platform === 'win32' };
}
// Windows asks for an administrator, then lets this app hear the other tills (this network only). A "block" that
// Windows saved when someone pressed Cancel on its own question is removed, because it would win.
function allowFirewall() {
  if (process.platform !== 'win32') return { ok: false, error: 'Only needed on Windows' };
  const exe = "'" + (process.env.PORTABLE_EXECUTABLE_FILE || process.execPath).replace(/'/g, "''") + "'";
  const script = `$ErrorActionPreference='Stop'; $p=${exe};
    Get-NetFirewallApplicationFilter -Program $p -ErrorAction SilentlyContinue | Get-NetFirewallRule | Where-Object { $_.Direction -eq 'Inbound' } | Remove-NetFirewallRule;
    foreach ($t in 'TCP','UDP') { New-NetFirewallRule -DisplayName "Rojey POS tills ($t)" -Direction Inbound -Action Allow -Program $p -Protocol $t -RemoteAddress LocalSubnet -Profile Any | Out-Null }`;
  const inner = Buffer.from(script, 'utf16le').toString('base64');
  const outer = `try { $x = Start-Process powershell -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList '-NoProfile','-EncodedCommand','${inner}'; exit $x.ExitCode } catch { exit 99 }`;
  return new Promise((resolve) => {
    require('child_process').execFile('powershell.exe', ['-NoProfile', '-Command', outer], { windowsHide: true, timeout: 120000 }, (e) => {
      log('firewall: ' + (e ? 'not changed (' + (e.code || e.message) + ')' : 'this app may hear the other tills'));
      resolve(e ? { ok: false, error: 'Windows did not allow it. An administrator of this computer must press Yes.' } : { ok: true });
    });
  });
}

// ---------------------------------------------------------------------------------------------
// An admin deletes an order or a finished sale: here, on the other tills, on the website and in the backup.
function canDeleteSales() { return !!current && /^admin$/i.test(String(current.role || '')); }
function deleteSale(saleNo, total) {
  needUser();
  if (!canDeleteSales()) throw new Error('Only a user with the role Admin can delete sales');
  if (!saleNo) throw new Error('Sale not found');
  const s = db.saleByNo(saleNo);
  if (s && s.sync_status === 'running') { db.cancelSale(s.id); log('running order ' + saleNo + ' deleted by ' + current.name); }
  else { db.deleteSale(saleNo, { userId: current.userId, name: current.name, total }); log('sale ' + saleNo + ' (' + (s ? s.total_payable : total) + ') deleted by ' + current.name); deleteTick().catch((e) => log('delete error ' + e.message)); }
  send('running-changed', {}); kick(); pushStatus();
  return { ok: true, online };
}
// A till that still had the sale could upload it again, so for 4 days the website and the backup are looked at again.
const DELETE_AGAIN_MS = Number(process.env.ROJEY_DELETE_MS) || 90 * 1000;
let deleting = false;
async function deleteTick() {
  if (deleting) return;
  deleting = true;
  try {
    for (const d of db.deletesDue()) {
      const row = db.saleByNo(d.sale_no);
      if (row && sending.has(row.id)) continue;            // its upload is under way: right after it
      const first = !d.web_at; const now = Date.now(); let wait = DELETE_AGAIN_MS; let error = '';
      if (online) {
        const acc = store.accountForUser(d.user_id); let r;
        if (!acc || !usable(acc)) r = { state: 'error', text: (d.user_name || 'The admin') + ' must sign in on this till again' };
        else if (!(await ensureSession(acc))) r = { state: 'error', text: 'The website refused the sign-in of ' + (acc.name || d.user_name) };
        else r = await attempts(acc, (key) => server.removeSale(key, d.sale_no)).catch((e) => ({ state: 'error', text: e.message }));
        if (r.state === 'ok') {
          if (first || r.removed) log('sale ' + d.sale_no + (r.removed ? ' deleted on the website' : ' is not on the website'));
          db.deleteUpdate(d.sale_no, { web_at: now, error: null });
          if (!first && !r.removed) wait = DELETE_AGAIN_MS * 7;
        } else { error = r.text || r.state; wait = Math.min(10 * 60 * 1000, 5000 * 2 ** Math.min(d.tries, 7)); log('delete on the website failed ' + d.sale_no + ': ' + error); }
      } else wait = 2000;
      if (backup && backup.enabled() && !bstate.running) {
        try { await backup.deleteSale(d.sale_no, backupMeta(row || {})); db.deleteUpdate(d.sale_no, { backup_at: now }); }
        catch (e) { if (online) log('delete in the backup failed ' + d.sale_no + ': ' + e.message); wait = Math.min(wait, 15000); }
      } else if (backup && backup.enabled() && !d.backup_at) wait = Math.min(wait, 3000);
      const cur = db.deletesWaiting().some((x) => x.sale_no === d.sale_no);
      const needBackup = !!(backupCfg() || {}).enabled && !d.backup_at;
      if (!cur && !needBackup && now - d.at > 4 * 86400000) { db.deleteForget(d.sale_no); continue; }
      db.deleteUpdate(d.sale_no, { next: Date.now() + wait, tries: error ? d.tries + 1 : 0, ...(error ? { error: String(error).slice(0, 300) } : {}) });
      if (first) pushStatus();
    }
  } finally { deleting = false; }
}

// ---------------------------------------------------------------------------------------------
// item pictures: kept on this computer so the menu looks the same with no internet
let cachingImages = false;
async function cacheImages() {
  if (cachingImages) return;
  cachingImages = true;
  try {
    const { net } = require('electron');
    const { pathToFileURL } = require('url');
    const dir = path.join(app.getPath('userData'), 'images');
    fs.mkdirSync(dir, { recursive: true });
    const items = db.all('tbl_food_menus', "photo IS NOT NULL AND photo <> ''");
    let changed = 0;
    const work = items.filter((it) => !/image_thumb/i.test(it.photo));
    const one = async (it) => {
      let url;
      try { url = new URL(it.photo, store.cfg.baseUrl).toString(); } catch { return; }
      const ext = (/\.(png|jpe?g|gif|webp|svg)(\?|$)/i.exec(url) || [, 'img'])[1].toLowerCase();
      const file = path.join(dir, crypto.createHash('sha1').update(url).digest('hex').slice(0, 20) + '.' + ext);
      if (!fs.existsSync(file)) {
        if (!online) return;
        try {
          const r = await net.fetch(url, { signal: AbortSignal.timeout(15000) });
          if (!r.ok || !/^image\//i.test(r.headers.get('content-type') || '')) return;
          fs.writeFileSync(file, Buffer.from(await r.arrayBuffer()));
        } catch { return; }
      }
      const local = pathToFileURL(file).toString();
      if (it.local_image !== local) { db.db.prepare('UPDATE tbl_food_menus SET local_image=? WHERE id=?').run(local, it.id); changed++; }
    };
    for (let i = 0; i < work.length; i += 4) await Promise.all(work.slice(i, i + 4).map(one));
    if (changed) { log('item pictures saved: ' + changed); send('catalog-changed', {}); }
  } finally { cachingImages = false; }
}

// ---------------------------------------------------------------------------------------------
// printers
async function windowsPrinters() {
  const wc = win && !win.isDestroyed() ? win.webContents : null;
  if (!wc) return [];
  try { return (await wc.getPrintersAsync()).map((p) => ({ name: p.name, displayName: p.displayName || p.name, isDefault: !!p.isDefault })); } catch { return []; }
}

// A kitchen with no printer chosen yet gets the Windows printer whose name matches the website's printer.
async function autoMapPrinters() {
  try {
    const list = await windowsPrinters();
    if (!list.length) return;
    const names = list.map((p) => p.name);
    const printers = new Map(db.all('tbl_printers', '1=1').map((p) => [p.id, p]));
    const map = { ...(store.cfg.kitchenPrinters || {}) };
    let changed = false;
    for (const k of db.all('tbl_kitchens', '1=1')) {
      if (map[String(k.id)]) continue;
      const p = printers.get(k.printer_id);
      const cands = [p && p.path, p && p.title, k.name].filter(Boolean).map((x) => String(x).toLowerCase());
      const hit = names.find((n) => cands.includes(n.toLowerCase())) || names.find((n) => cands.some((c) => c.length > 2 && n.toLowerCase().includes(c)));
      if (hit) { map[String(k.id)] = hit; changed = true; }
    }
    if (changed) store.saveConfig({ kitchenPrinters: map });
  } catch (e) { log('auto map printers: ' + e.message); }
}

// ---------------------------------------------------------------------------------------------
// IPC
function needUser() { if (!current) throw new Error('Not signed in'); }
function needAdmin() { needUser(); if (!current.isAdmin) throw new Error('Admins only'); }

function registerIpc() {
  const h = (ch, fn) => ipcMain.handle(ch, async (_e, ...a) => {
    try { return await fn(...a); } catch (e) { log('ipc ' + ch + ' failed: ' + e.message); return { ok: false, error: e.message }; }
  });
  h('app:state', () => ({ configured: !!store.cfg.baseUrl, hasData: db.hasMenu(), online, user: publicUser(), status: statusPayload(), settings: posSettings(), version: app.getVersion(),
    outletName: posSettings().outletName || '', accounts: Object.values(store.sec.accounts).map((a) => a.name).filter(Boolean) }));
  h('auth:login', (creds) => signIn(creds));
  h('auth:logout', () => { log('signed out: ' + (current && current.name)); if (current) websiteLogout(current.account, current.userId); kick(); current = null; setImmediate(goHome); setTimeout(autoInstall, 3000); return { ok: true }; });
  h('nav', (where) => {
    if (where === 'setup') { if (store.cfg.baseUrl && db.hasMenu() && !(current && current.isAdmin)) throw new Error('Only an admin can open Settings'); win.loadFile(ui('setup.html')); }
    else if (where === 'sales') { needAdmin(); win.loadFile(ui('sales.html')); }
    else if (where === 'reports') { needUser(); if (!allowedReports().length) throw new Error('Your role on the website does not allow any report'); win.loadFile(ui('reports.html')); }
    else goHome();
    return { ok: true };
  });
  h('pos:catalog', () => { needUser(); return { ...db.catalog(), settings: posSettings(), user: publicUser() }; });
  h('pos:running', () => {
    needUser();
    const list = db.runningOrders();     // every running order, for everyone on this till
    return list.map((s) => ({ ...s, lines: db.saleById(s.id).lines.length }));
  });
  h('pos:get', (id) => { needUser(); return db.saleById(id); });
  h('pos:split', (input) => splitPay(input));
  h('printers:status', async () => { needUser(); return printerStatus(); });
  h('sales:web', async (f) => { needAdmin(); return webSales(f || {}); });
  h('sales:people', () => { needAdmin(); return db.all('tbl_users', '1=1', 'full_name').map((u) => ({ id: u.id, name: u.full_name })); });
  h('pos:kots', (saleNo) => { needUser(); return db.kotsFor(saleNo); });
  // people an order can be given to: waiters and everyone else who uses the till
  h('pos:customerSave', (c) => {
    needUser();
    need(Number(c && c.id) > 0 ? 'editCustomer' : 'addCustomer', Number(c && c.id) > 0 ? 'edit customers' : 'add customers');
    if (!c || !String(c.name || '').trim()) throw new Error('Type the customer name');
    if (Number(c.id) === 1) throw new Error('Walk-in Customer cannot be edited');
    const row = db.saveCustomer(c);
    log('customer ' + (Number(c.id) > 0 ? 'changed' : 'added') + ': ' + row.name);
    kick();
    return { ok: true, customer: row };
  });
  h('pos:people', () => {
    needUser();
    const waiterIds = new Set(db.waiters().map((w) => Number(w.id)));
    return db.all('tbl_users', "del_status IS NULL OR del_status='Live'", 'full_name')
      .filter((u) => u.full_name).map((u) => ({ id: u.id, name: u.full_name, designation: u.designation || (waiterIds.has(Number(u.id)) ? 'Waiter' : ''), waiter: waiterIds.has(Number(u.id)) || String(u.designation || '').toLowerCase() === 'waiter' }));
  });
  // give running orders to another person, e.g. when the person who took them has signed out
  h('pos:assign', (saleIds, userId) => {
    needUser(); need('modifyOrder', 'change orders');
    if (isWaiter()) throw new Error('Waiter accounts cannot give orders to other people.');
    const u = db.user(Number(userId)); if (!u) throw new Error('Person not found');
    const isW = db.waiters().some((w) => Number(w.id) === Number(u.id)) || String(u.designation || '').toLowerCase() === 'waiter';
    let n = 0;
    for (const id of [].concat(saleIds)) {
      const s = db.saleById(Number(id)); if (!s || s.sync_status !== 'running') continue;
      db.assignSale(s.id, isW ? { waiter_id: u.id, waiter_name: u.full_name } : { user_id: u.id, user_name: u.full_name });
      n++;
    }
    log(n + ' running order(s) given to ' + u.full_name + ' by ' + current.name);
    kick(); send('running-changed', {});
    return { ok: true, count: n, to: u.full_name, as: isW ? 'waiter' : 'person in charge' };
  });
  h('update:state', () => updater.state);
  h('update:check', async () => { needAdmin(); updater.forced = true; return updater.check(); });
  h('update:install', () => { needAdmin(); return updater.install(); });
  h('pos:kotAgain', (id) => {
    needUser(); need('kot', 'print KOT');
    const k = db.kotById(id); if (!k) throw new Error('KOT copy not found');
    const c = store.cfg; for (const dev of String(k.printers || '').split(', ')) printer.print(k.html, /^Windows default printer$/.test(dev) ? '' : dev, 1, 'kot-' + k.kitchen);
    return { ok: true };
  });
  h('pos:save', (input) => saveOrder(input));
  h('pos:cancel', (id) => { needUser(); need('cancelOrder', 'cancel orders'); db.cancelSale(id); kick(); pushStatus(); return { ok: true }; });
  h('pos:reprintKot', (id, lineIds) => {
    needUser(); need('kot', 'print KOT');
    const sale = db.saleById(id);
    if (!sale) throw new Error('Order not found');
    const pick = sale.lines.filter((l) => !lineIds || lineIds.includes(l.id));
    if (!pick.length) throw new Error('Pick at least one item');
    const to = printer.kot(sale, pick, db.all('tbl_kitchens', '1=1'), { reprint: true, time: nowDateTime() });
    return { ok: true, kitchens: to };
  });
  h('pos:reprintReceipt', (id) => { needUser(); need('printInvoice', 'print invoices'); const sale = db.saleById(id); if (!sale) throw new Error('Order not found'); printer.receipt(withCustomer(sale), posSettings(), { reprint: true }); return { ok: true }; });
  h('pos:lastInvoice', () => {
    needUser(); need('lastInvoice', 'print the last invoice');
    const sale = db.lastPaidSale();
    if (!sale) throw new Error('There is no invoice yet');
    printer.receipt(withCustomer(sale), posSettings(), { reprint: true });
    return { ok: true, saleNo: sale.sale_no };
  });
  h('print:retry', (id) => printer.retry(id));
  h('pos:printBill', (id) => { needUser(); need('bill', 'print bills'); const sale = db.saleById(id); if (!sale) throw new Error('Order not found'); printer.receipt({ ...withCustomer(sale), user_name: sale.sync_status === 'running' ? current.name : sale.user_name }, posSettings(), { bill: true }); return { ok: true }; });
  h('sales:delete', (saleNo, total) => deleteSale(String(saleNo || ''), total));
  // tills on this network
  h('lan:get', () => { needAdmin(); return lanSettings(); });
  h('lan:new-code', () => { needAdmin(); return { ok: true, code: newLanCode() }; });
  h('lan:save', (input) => {
    needAdmin();
    const code = cleanCode(input && input.code);
    if (code && code.length < WEAK) throw new Error('The code is too short. Press "Make a code", or copy it from another till.');
    store.sec.lanCode = code; store.saveSecure(); store.saveConfig({ lanOn: !!(input && input.on) });
    applyLan(); pushStatus();
    return { ok: true, ...lanSettings() };
  });
  h('lan:firewall', () => { needAdmin(); return allowFirewall(); });
  h('sales:list', (f) => { needAdmin(); return db.listSales(f || {}); });
  h('sync:now', async () => { needUser(); await Promise.all([syncAll(), backupAll().catch((e) => log('backup error ' + e.message))]); return statusPayload(); });
  // backup server (admin)
  h('backup:get', () => { needAdmin(); return { cfg: publicBackupCfg(), status: statusPayload().backup }; });
  h('backup:test', async (input) => { needAdmin(); return backup.test(mergeBackupCfg({ ...input, enabled: true })); });
  h('backup:save', async (input) => {
    needAdmin();
    const c = mergeBackupCfg(input || {});
    if (c.enabled && (!c.dbName || !c.dbUser)) throw new Error('Type the database name and user');
    useBackupCfg({ ...c, source: 'till' }, 'typed on this till');
    return { ok: true, cfg: publicBackupCfg() };
  });
  h('backup:web', async () => { needAdmin(); return pullWebBackup(true); });
  h('reports:backup', async (kind, f) => { needAdmin(); return backupReport(kind, f || {}); });
  // website-style reports: admins see everything; anyone else only their own sales
  h('reports:list', () => {
    needUser();
    const list = allowedReports(); const admin = !!current.isAdmin || list.some((r) => r.scope === 'all');
    return { admin, isAdmin: !!current.isAdmin, me: { id: current.userId, name: current.name }, backup: !!(backup && backup.enabled()), reports: list.map((r) => ({ ...r, onWeb: !!webreports.WEB[r.id] })), web: !!store.cfg.baseUrl, people: admin ? db.all('tbl_users', '1=1', 'full_name').map((u) => ({ id: u.id, name: u.full_name, waiter: String(u.designation || '').toLowerCase() === 'waiter' })) : [], methods: db.all('tbl_payment_methods').map((m) => ({ id: m.id, name: m.name })), settings: posSettings() };
  });
  h('reports:run', async (kind, f, source) => runReport(kind, f || {}, source));
  h('data:refresh', async () => { needUser(); if (!online) throw new Error('No internet'); return pullWith(current.account); });
  h('status', () => statusPayload());

  // settings
  h('setup:get', async () => ({ cfg: { ...store.cfg }, taxNames: taxNamesInMenu(), kitchens: db.all('tbl_kitchens', '1=1'), printers: await windowsPrinters(), pending: db.syncCounts().pending + db.legacyPending().length, hasData: db.hasMenu(), isAdmin: !!(current && current.isAdmin), signedIn: !!current }));
  h('setup:test-site', async (url) => {
    const base = normalizeBaseUrl(url);
    if (!base) return { ok: false, error: 'That is not a website address' };
    const old = store.cfg.baseUrl; store.cfg.baseUrl = base;
    try {
      const ok = await server.ping(8000);
      return ok ? { ok: true, baseUrl: base } : { ok: false, error: 'The website did not answer' };
    } catch (e) { return { ok: false, error: 'Could not reach it: ' + e.message }; } finally { store.cfg.baseUrl = old; }
  });
  h('setup:test-print', async (name, what) => { await printer.test(name, what); return { ok: true }; });
  h('setup:save', async (cfg) => {
    if (store.cfg.baseUrl && db.hasMenu() && !(current && current.isAdmin)) throw new Error('Only an admin can change Settings');
    const patch = {};
    for (const k of ['receiptPrinter', 'kitchenPrinter', 'kitchenPrinters', 'paperWidth', 'autoPrintReceipt', 'kotCopies', 'receiptCopies', 'keepSyncedDays', 'autoOpenRegister', 'counterId', 'startFullscreen', 'taxesOn', 'taxNames', 'autoUpdate']) if (cfg[k] !== undefined) patch[k] = cfg[k];
    if (cfg.baseUrl !== undefined) {
      const base = normalizeBaseUrl(cfg.baseUrl);
      if (!base) throw new Error('Type the website address');
      if (base !== store.cfg.baseUrl) {
        log('website address changed from ' + store.cfg.baseUrl + ' to ' + base + '; waiting orders will upload to the new address');
        patch.baseUrl = base;
        server.loggedIn.clear();
        online = false; webBackup.next = 0;
      }
    }
    patch.keepSyncedDays = Math.max(0, Math.min(60, Number(patch.keepSyncedDays != null ? patch.keepSyncedDays : store.cfg.keepSyncedDays) || 0));
    store.saveConfig(patch);
    applyLan();
    applyBackupCfg();          // a new website address pauses the old website's backup login
    setTimeout(probe, 10);
    return { ok: true };
  });
  h('setup:done', () => { goHome(); return { ok: true }; });
  h('app:quit', () => { app.quit(); return { ok: true }; });
  h('app:zoom', (step) => { if (step === 0) setZoom(0, 0); else setZoom(Number(step) || 0); return { ok: true, level: win.webContents.getZoomLevel() }; });
  h('app:fullscreen', () => { if (win) win.setFullScreen(!win.isFullScreen()); return { ok: true }; });
  h('app:logs', () => { shell.openPath(app.getPath('userData')); return { ok: true }; });
}

// ---------------------------------------------------------------------------------------------
function buildMenu() {
  const go = (w) => () => { if (!win) return; if (w === 'setup') { if (!(store.cfg.baseUrl && db.hasMenu()) || (current && current.isAdmin)) win.loadFile(ui('setup.html')); } else if (w === 'sales') { if (current && current.isAdmin) win.loadFile(ui('sales.html')); } else goHome(); };
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: 'Rojey POS', submenu: [
      { label: 'POS', accelerator: 'F2', click: go('pos') },
      { label: 'Sales on this computer', accelerator: 'F3', click: go('sales') },
      { label: 'Settings', accelerator: 'CmdOrCtrl+,', click: go('setup') },
      { type: 'separator' },
      { label: 'Sync now', accelerator: 'F9', click: () => { state.lastRunningPull = 0; probe().then(() => syncOnce()); } },
      { label: 'Reload', accelerator: 'F5', click: () => win && win.reload() },
      { label: 'Full screen', accelerator: 'F11', click: () => win && win.setFullScreen(!win.isFullScreen()) },
      { label: 'Bigger', accelerator: 'CmdOrCtrl+=', click: () => setZoom(0.5) },
      { label: 'Bigger ', accelerator: 'CmdOrCtrl+Plus', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(0.5) },
      { label: 'Bigger  ', accelerator: 'CmdOrCtrl+numadd', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(0.5) },
      { label: 'Smaller', accelerator: 'CmdOrCtrl+-', click: () => setZoom(-0.5) },
      { label: 'Smaller ', accelerator: 'CmdOrCtrl+numsub', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(-0.5) },
      { label: 'Normal size', accelerator: 'CmdOrCtrl+0', click: () => setZoom(0, 0) },
      { label: 'Normal size ', accelerator: 'CmdOrCtrl+num0', visible: false, acceleratorWorksWhenHidden: true, click: () => setZoom(0, 0) },
      { label: 'Open data folder', click: () => shell.openPath(app.getPath('userData')) },
      { label: 'Developer tools', accelerator: 'CmdOrCtrl+Shift+I', click: () => win && win.webContents.toggleDevTools() },
      { type: 'separator' },
      { label: 'Quit', accelerator: 'CmdOrCtrl+Q', click: () => app.quit() },
    ] },
  ]));
}

app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus(); } });
app.on('window-all-closed', () => app.quit());
// an update that is ready installs when the app is closed (the next start is the new version)
app.on('before-quit', () => { try { if (updater && updater.canInstall()) updater.install(false, 'app closed'); } catch { /* */ } });

// Automatic updates: installed by themselves when nobody is signed in (the till is not in use),
// or when the app is closed. An admin can also install at once with the update button.
// Updates install by themselves as soon as they are downloaded: at once when nobody is signed in, otherwise the
// moment the till is idle (empty cart, no window open, nobody touched it for a minute). The person signed in
// stays signed in: the new version opens straight on the POS screen.
let installWait = null;
async function autoInstall() {
  clearTimeout(installWait); installWait = null;
  if (!updater || !updater.canInstall() || (store.cfg.autoUpdate === false && !updater.state.mandatory)) return;
  // never in the middle of anything: every order must be on the website (and in the backup) first
  // (a running order the website keeps refusing stays in the database and is no reason to miss an update)
  const waitingNow = db.syncCounts().pending + db.kitchenPending(1000).filter((k) => shareRetry.tries(k) < 3).length + db.legacyPending().length + (backup && backup.enabled() && bstate.ok !== false ? db.backupCount() : 0);
  if (state.syncing || sending.size || bstate.running || (waitingNow && online)) { installWait = setTimeout(autoInstall, 5000); return; }
  if (!current) { updater.install(true, 'nobody signed in'); return; }
  let idle = false;
  try { idle = !!(win && !win.isDestroyed() && await win.webContents.executeJavaScript('typeof window.__rjIdle === "function" ? window.__rjIdle() : false', true)); } catch { idle = false; }
  if (!idle) { installWait = setTimeout(autoInstall, 30000); return; }
  store.saveConfig({ resume: { account: current.account, at: Date.now() } });
  const r = updater.install(true, 'till idle; ' + current.name + ' stays signed in');
  if (!r || !r.ok || r.dryRun) store.saveConfig({ resume: null });
}

// after an automatic update, the person who was signed in carries on where they were
function resumeAfterUpdate() {
  const r = store.cfg.resume;
  if (!r) return;
  store.saveConfig({ resume: null });
  if (!r.account || Date.now() - Number(r.at || 0) > 15 * 60 * 1000) return;
  const a = store.sec.accounts[r.account];
  if (!a || !a.userId) return;
  const u = db.user(a.userId) || {};
  const info = { userId: Number(a.userId), name: u.full_name || a.name || '', role: u.role || a.role || '', designation: u.designation || a.designation || '', shortName: u.short_name || a.shortName || '' };
  current = { ...info, account: r.account, isAdmin: isAdminUser(info) };
  log('signed in again after the update: ' + current.name);
}

// ---------------------------------------------------------------------------------------------
// split bill, the same way as the website: some items of a running order are paid as their own sale
// (number = the order's number + -01, -02...); the order keeps the rest, and is closed when nothing is left.
function splitPay(input) {
  if (!current) throw new Error('Not signed in');
  need('invoice', 'take payment for orders');
  const parent = db.saleById(Number(input.saleId));
  if (!parent || parent.sync_status !== 'running') throw new Error('This order is already closed');
  const take = new Map((input.parts || []).filter((p) => Number(p.qty) > 0).map((p) => [Number(p.lineId), Number(p.qty)]));
  if (!take.size) throw new Error('Pick at least one item for this bill');
  const partLines = []; const restLines = [];
  for (const l of parent.lines) {
    const q = Math.min(Number(l.qty) || 0, take.get(l.id) || 0);
    const disc = String(l.menu_discount_value || '');
    const share = (n) => (disc && !disc.endsWith('%') && Number(l.qty) ? String(calc.round(calc.num(disc) * n / Number(l.qty), 2)) : disc);
    const base = { food_menu_id: l.food_menu_id, menu_name: l.menu_name, menu_unit_price: l.menu_unit_price, menu_note: l.menu_note || '',
      modifiers: (l.modifiers || []).map((m) => ({ id: m.id, name: m.name, price: m.price })), kitchen_id: l.kitchen_id, kitchen_name: l.kitchen_name };
    const sent = Number(l.kot_qty) || 0;
    if (q > 0) partLines.push({ ...base, qty: q, discount: share(q), kot_qty: Math.min(q, sent) });
    if (Number(l.qty) - q > 0) restLines.push({ ...base, id: l.id, qty: Number(l.qty) - q, discount: share(Number(l.qty) - q), kot_qty: Math.max(0, sent - q) });
  }
  if (!partLines.length) throw new Error('This order was changed on another till. Open the split bill again.');
  const n = db.splitCount(parent) + 1;
  // an order placed on another till: this till's code is added, so two tills can never give two bills one number
  const splitNo = parent.sale_no + '-' + (parent.origin === 'server' ? n + store.cfg.terminalCode : String(n).padStart(2, '0'));
  const common = { orderType: parent.order_type, customerId: parent.customer_id, customerName: parent.customer_name, waiterId: parent.waiter_id, waiterName: parent.waiter_name };
  const r = saveOrder({ ...common, action: 'pay', splitNo, tableName: parent.orders_table_text || '', lines: partLines, payments: input.payments, given: input.given });
  const tbl = parent.tables && parent.tables[0];
  if (restLines.length) {
    const disc = parent.sub_total_discount_type === 'percentage' && parent.sub_total_discount_value && !String(parent.sub_total_discount_value).endsWith('%') ? parent.sub_total_discount_value + '%' : (parent.sub_total_discount_value || '');
    const { header, detailRows, table } = buildSale({ ...common, tableId: tbl ? tbl.table_id : parent.table_id, tableName: parent.orders_table_text || '', persons: tbl ? tbl.persons : 1,
      discount: disc, charge: Number(parent.delivery_charge) ? String(parent.delivery_charge) : '', tips: Number(parent.tips_amount) ? String(parent.tips_amount) : '', lines: restLines }, parent);
    db.saveSale({ ...header, order_status: 1, sync_status: 'running', paid_amount: 0, due_amount: 0, kitchen_sync: 'pending', server_hash: null, kot_count: parent.kot_count, split_count: n }, detailRows, [], table, { mine: true });
  } else {
    db.closeSplitParent(parent.id);
  }
  log('split bill ' + splitNo + ' paid from ' + parent.sale_no + (restLines.length ? '' : ' (order fully paid)'));
  send('running-changed', {});
  kick();
  return { ...r, parentNo: parent.sale_no, remaining: restLines.length };
}

// every printer the till uses, and what Windows says about it
async function printerStatus() {
  await printer.refreshStates().catch(() => {});
  const c = store.cfg; const out = [];
  const add = (role, dev) => out.push({ role, printer: dev || 'Windows default printer', problem: printer.problem(dev || '') });
  add('Receipts and bills', c.receiptPrinter || '');
  for (const k of db.all('tbl_kitchens', "del_status IS NULL OR del_status='Live'", 'name')) {
    const mapped = c.kitchenPrinters && c.kitchenPrinters[String(k.id)];
    for (const dev of printer.printersForKitchen(k.id)) out.push({ role: 'KOT · ' + k.name + (mapped ? '' : ' (default KOT printer)'), printer: dev || 'Windows default printer', problem: printer.problem(dev || '') });
  }
  return out;
}

// sales from every till, as the website has them, plus this till's sales that have not reached it yet
// ---------------------------------------------------------------------------------------------
// backup server (2.7): every paid sale also goes into the backup database. It has its own queue and
// retries, so a slow or missing backup never holds up the website, and the website never holds up the backup.
const bstate = { running: false, started: 0, ok: null, lastError: '', lastAt: 0, retryAt: 0 };
function backupCfg() { return store.sec.backup || null; }
// A login that came from one website belongs to that website. After the website address changes, sales wait
// here until the new website's own login arrives, so new sales never go into the old shop's database.
function backupPaused() { const c = backupCfg(); return !!(c && c.enabled && c.source === 'web' && c.site !== store.cfg.baseUrl); }
function applyBackupCfg() { applyLan(); backup.configure(backupPaused() ? { ...backupCfg(), enabled: false } : backupCfg()); }
function useBackupCfg(c, why) {
  store.sec.backup = c; store.saveSecure(); applyBackupCfg(); bstate.retryAt = 0; bstate.lastError = '';
  log('backup server ' + (c.enabled ? 'on: ' + (c.sshHost ? c.sshUser + '@' + c.sshHost + ':' + c.sshPort + ' -> ' : '') + c.dbName : 'off') + ' (' + why + ')');
  setTimeout(() => backupOnce().catch(() => {}), 50); pushStatus();
}

// The website keeps its own backup login in Setting > Backup Server. While an admin is signed in, the till
// takes it from there, so nobody types it on each till. A login typed by hand in Settings > 6 on version 2.9
// or newer (source 'till') is left alone until an admin asks for the website's one.
const WEB_BACKUP_MS = Number(process.env.ROJEY_WEB_BACKUP_MS) || 60 * 1000;
const webBackup = { next: 0, running: false };
function safeForSecrets(base) {
  try {
    const u = new URL(base);
    return u.protocol === 'https:' || /^(localhost|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/.test(u.hostname);
  } catch { return false; }
}
async function pullWebBackup(asked = false) {
  const no = (error) => ({ ok: false, error });
  if (!current || !current.isAdmin) return no('Admins only');
  if (!asked && ((backupCfg() || {}).source === 'till' || Date.now() < webBackup.next)) return no('');
  if (!online) return no('No internet: the website is needed to get its backup login');
  const site = store.cfg.baseUrl;
  if (!safeForSecrets(site)) return no('The website address must start with https:// before passwords can be fetched from it');
  if (webBackup.running) return no('Already asking the website. Try again in a moment.');
  webBackup.running = true; webBackup.next = Date.now() + WEB_BACKUP_MS;
  try {
    const id = current.account;
    const ask = async () => {
      if (!(await ensureSession(accountById(id)))) return { state: 'login' };
      return server.backupSettings(id);
    };
    let r = await ask();
    if (r.state === 'login') { server.loggedIn.delete(id); r = await ask(); }
    if (r.state === 'denied') { webBackup.next = Date.now() + 10 * WEB_BACKUP_MS; return no('The website gives the backup login only to a user with the role Admin'); }
    if (r.state === 'missing') { webBackup.next = Date.now() + 10 * WEB_BACKUP_MS; return no('This website has no Backup Server page yet. Update the website, or type the values here.'); }
    if (r.state === 'none') return no('The backup login is not filled in on the website yet (Setting > Backup Server)');
    if (r.state !== 'ok') return no('The website did not answer (' + (r.text || r.state) + ')');
    if (site !== store.cfg.baseUrl) return no('The website address changed meanwhile');
    const w = r.settings;
    const c = { ...cleanBackupCfg({ enabled: Number(w.enabled) === 1, sshHost: w.ssh_host, sshPort: w.ssh_port, sshUser: w.ssh_user, sshPassword: w.ssh_password, dbHost: w.db_host, dbPort: w.db_port, dbName: w.db_name, dbUser: w.db_user, dbPassword: w.db_password }), source: 'web', site };
    const old = backupCfg() || {};
    if (JSON.stringify(old) === JSON.stringify(c)) return { ok: true, cfg: publicBackupCfg() };
    if (!c.enabled) {
      // switched off on the website: a login typed by hand here keeps working unless an admin asked
      if (!asked && old.enabled && old.source !== 'web') return no('');
      useBackupCfg(c, 'from the website');
      return { ok: true, cfg: publicBackupCfg() };
    }
    // a backup that works now is replaced only by one that works too
    const t = await backup.test(c);
    if (site !== store.cfg.baseUrl) return no('The website address changed meanwhile');
    if (!t.ok && backup.enabled() && bstate.ok !== false) {
      log('the backup login from the website does not work, keeping the one in use: ' + t.error);
      return no('The login from the website does not work, so this till keeps the one it has. ' + t.error);
    }
    useBackupCfg(c, 'from the website');
    return { ok: true, cfg: publicBackupCfg(), warning: t.ok ? '' : t.error };
  } finally { webBackup.running = false; }
}
function backupMeta(sale) {
  const s = posSettings();
  const u = sale.user_id ? db.user(sale.user_id) : null;
  return { user_id: Number(sale.user_id) || null, designation: u ? u.designation : '', outlet_id: s.outletId || sale.outlet_id || 1, company_id: s.companyId || sale.company_id || 1, counter_id: store.cfg.counterId || sale.counter_id || '', pre_or_post_payment: s.preOrPostPayment || s.pre_or_post_payment || 2 };
}
async function backupOnce(limit = 25) {
  if (!backup || !backup.enabled()) return;
  if (bstate.running && Date.now() - bstate.started < SYNC_STUCK_MS) return;
  if (Date.now() < bstate.retryAt) return;
  bstate.running = true; bstate.started = Date.now();
  let sent = 0;
  try {
    const s = posSettings();
    for (const p of db.backupPending(limit)) {
      const sale = db.saleById(p.id);
      if (!sale) continue;
      if (Number(sale.customer_id) < 0) continue;     // its new customer is not on the website yet
      try {
        if (sale.sync_status === 'running') await backup.pushRunning(buildOrderJson(sale, s, { running: true }), backupMeta(sale));
        else if (sale.sync_status === 'cancelled') await backup.cancelRunning(sale.sale_no, backupMeta(sale));
        else await backup.pushSale(buildOrderJson(sale, s), backupMeta(sale));
        db.backupDone(sale.id, sale.updated_at); sent++;
        bstate.ok = true; bstate.lastError = ''; bstate.lastAt = Date.now();
      } catch (e) {
        const msg = e.message || String(e);
        db.backupFailed(sale.id, msg); bstate.lastError = sale.sale_no + ': ' + msg; log('backup failed ' + bstate.lastError);
        if (isNetworkError(e)) { bstate.ok = false; backup.close(); bstate.retryAt = Date.now() + 15000; break; }
      }
    }
    if (sent) { log('backup: ' + sent + ' sale(s) written'); pushStatus(); }
  } finally {
    bstate.running = false;
    if (bstate.again && Date.now() >= bstate.retryAt) { bstate.again = false; setTimeout(() => backupOnce().catch((e) => log('backup error ' + e.message)), 0); }
  }
  return sent;
}
async function backupAll() {
  if (!backup || !backup.enabled()) return;
  const t0 = Date.now();
  while (bstate.running && Date.now() - t0 < 60000) await new Promise((r) => setTimeout(r, 250));
  bstate.retryAt = 0;
  for (let i = 0; i < 50; i++) { const before = db.backupCount(); if (!before) break; await backupOnce(200); if (db.backupCount() >= before) break; }
}
function publicBackupCfg() {
  const c = backupCfg() || {};
  return { enabled: !!c.enabled, fromWeb: c.source === 'web', sshHost: c.sshHost || '', sshPort: c.sshPort || 10087, sshUser: c.sshUser || '', hasSshPassword: !!c.sshPassword, dbHost: c.dbHost || '127.0.0.1', dbPort: c.dbPort || 3306, dbName: c.dbName || '', dbUser: c.dbUser || '', hasDbPassword: !!c.dbPassword };
}
function mergeBackupCfg(input) {
  const old = backupCfg() || {};
  return cleanBackupCfg({ ...input, sshPassword: input.sshPassword || old.sshPassword, dbPassword: input.dbPassword || old.dbPassword });
}
function cleanBackupCfg(input) {
  return {
    enabled: !!input.enabled, sshHost: String(input.sshHost || '').trim(), sshPort: Number(input.sshPort) || 10087, sshUser: String(input.sshUser || '').trim(),
    sshPassword: String(input.sshPassword || ''), dbHost: String(input.dbHost || '127.0.0.1').trim(), dbPort: Number(input.dbPort) || 3306,
    dbName: String(input.dbName || '').trim(), dbUser: String(input.dbUser || '').trim(), dbPassword: String(input.dbPassword || ''),
  };
}

// Which reports the signed-in person may open is exactly their role on the website (tbl_role_access, sent to the
// till as menu_objects 'view-<report id>'), and an allowed report shows the whole shop, as on the website.
function webAccessOf(userId) {
  const row = db.user(userId);
  try { return row && row.web_access ? JSON.parse(row.web_access) : null; } catch { return null; }
}
function reportScope(def) {
  if (!current || !def) return null;
  if (/^admin$/i.test(String(current.role || ''))) return 'all';          // the website gives role Admin every report
  const wa = webAccessOf(current.userId);
  if (!wa) return current.isAdmin ? 'all' : null;                          // not downloaded from the website yet
  return def.web && wa.includes('view-' + def.web) ? 'all' : null;         // exactly the role's reports on the website
}
function allowedReports() { return reports.LIST.map((r) => ({ ...r, scope: reportScope(r) })).filter((r) => r.scope); }

async function runReport(kind, f, source) {
  needUser();
  const def = reports.LIST.find((r) => r.id === kind);
  if (!def) return { ok: false, error: 'Unknown report' };
  const scope = reportScope(def);
  if (!scope) return { ok: false, error: isWaiter() ? 'Waiters cannot open reports' : 'Your role on the website does not allow this report. Ask an admin to give your role this permission on the website.' };
  f = { ...f, outletId: posSettings().outletId || null };
  if (scope === 'mine') { f.userId = current.userId; f.waiterId = null; }     // only the sales they invoiced
  if (source === 'web') return webReport(kind, f);
  const useBackup = source !== 'local' && backup && backup.enabled();
  try {
    let r;
    if (useBackup) {
      r = await reports.run(kind, f, { dialect: 'mysql', q: (sql, args) => backup.query(null, sql, args), has: (t) => backup.has(t) });
    } else {
      r = await reports.run(kind, f, { dialect: 'sqlite', q: async (sql, args) => db.db.prepare(sql).all(...args), has: async (t) => !!db.db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t) });
    }
    const waiting = useBackup ? db.backupCount() : 0;
    return { ...r, source: useBackup ? 'backup' : 'local', waiting, at: Date.now(),
      note: [r.note, useBackup && waiting ? waiting + ' sale(s) on this till are still on their way to the backup.' : '', !useBackup ? 'From this computer only (its own sales, kept ' + store.cfg.keepSyncedDays + ' days).' : ''].filter(Boolean).join(' ') };
  } catch (e) {
    if (useBackup && isNetworkError(e)) {
      backup.close();
      // backup server not reachable: the website, then this computer
      if (!f._fallback) {
        const viaWeb = online && webreports.WEB[kind] ? await webReport(kind, f) : null;
        if (viaWeb && viaWeb.ok) return { ...viaWeb, note: 'The backup server did not answer, so this is from the website. ' + (viaWeb.note || '') };
        if (!def.backupOnly) { const loc = await runReport(kind, { ...f, _fallback: true }, 'local'); if (loc.ok) return { ...loc, note: 'The backup server did not answer, so this is from this computer only. ' + (loc.note || '') }; }
      }
    }
    return { ok: false, error: (useBackup ? 'Backup server: ' : '') + e.message };
  }
}

// the website's own report page, read with this person's website sign-in (the website applies its own permissions)
async function webReport(kind, f) {
  if (!online) return { ok: false, error: 'No internet: the website reports need the website. Read from the backup server or this computer.' };
  const id = current.account; const acc = store.sec.accounts[id];
  const keys = [server.loggedIn.get('perm_' + id) ? 'perm_' + id : null, id].filter(Boolean);
  const fetchPage = async (method, form) => {
    let r = { state: 'login' };
    for (const key of keys) {
      r = await server.reportPage(key, method, form);
      if (r.state === 'login' && acc && acc.creds) { const l = await server.login(key, acc.creds).catch(() => ({ ok: false })); if (l.ok) r = await server.reportPage(key, method, form); }
      if (r.state === 'outlet') { await server.posPage(key, { outletId: posSettings().outletId, counterId: store.cfg.counterId, autoRegister: false }).catch(() => {}); r = await server.reportPage(key, method, form); }
      if (r.state === 'ok' || r.state === 'denied') break;
    }
    return r;
  };
  try {
    const r = await webreports.run(kind, f, fetchPage);
    return { ...r, source: 'web', at: Date.now() };
  } catch (e) { return { ok: false, error: 'Website: ' + e.message }; }
}

// reports from the backup database, with the names this till knows
async function backupReport(kind, f) {
  if (!backup.enabled()) return { ok: false, error: 'Turn on the backup server in Settings first' };
  try {
    const name = (id) => { const u = id ? db.user(id) : null; return u ? u.full_name : (id ? '#' + id : ''); };
    const r = await backup.report(kind, { ...f, outletId: f.outletId || posSettings().outletId || null });
    if (kind === 'sales') {
      const cust = (id) => { if (!id || String(id) === '1') return 'Walk-in Customer'; const row = db.all('tbl_customers', 'id=' + Number(id))[0]; return row ? row.name : '#' + id; };
      return { ok: true, rows: r.map((x) => ({ ...x, user: name(x.user_id), waiter: name(x.waiter_id), customer: cust(x.customer_id) })), at: Date.now() };
    }
    if (kind === 'people') { for (const x of r.totals) x.name = name(x.k); for (const x of r.pays) x.name = name(x.k); }
    return { ok: true, ...(Array.isArray(r) ? { rows: r } : r), at: Date.now() };
  } catch (e) {
    if (isNetworkError(e)) backup.close();
    return { ok: false, error: 'Backup server: ' + e.message };
  }
}

async function webSales(f) {
  const local = db.listSales({ from: f.from, to: f.to, status: 'pending', userId: f.userId || undefined });
  let web = []; let error = '';
  if (online && store.cfg.baseUrl) {
    const r = await withAccount(current.userId, (acc) => server.salesList(acc, { user_id: f.userId || '', from_datetime: f.from || '', to_datetime: f.to || '', length: 2000 }))
      .catch((e) => ({ state: 'error', text: e.message }));
    if (r.state === 'ok' && r.json && Array.isArray(r.json.data)) web = r.json.data.map(parseWebSaleRow).filter(Boolean);
    else error = r.text || 'The website did not send the sales list';
  } else error = 'No internet: showing this computer only';
  const seen = new Set(web.map((w) => w.sale_no));
  const rows = [...local.filter((l) => !seen.has(l.sale_no)).map((l) => ({ sale_no: l.sale_no, date_time: l.date_time, type: l.order_type, customer: l.customer_name, total: l.total_payable, payments: '', user: l.user_name, where: 'This till, waiting to upload' })), ...web];
  // deleted here a moment ago, and the website's list was read before that
  return { rows: rows.filter((x) => (db.closed(x.sale_no) || {}).state !== 'deleted'), error, deletes: db.deletesWaiting().map((d) => ({ sale_no: d.sale_no, error: d.error || '' })), canDelete: canDeleteSales(), at: Date.now() };
}
function parseWebSaleRow(a) {
  if (!Array.isArray(a) || a.length < 9) return null;
  const txt = (v) => String(v == null ? '' : v).replace(/<[^>]*>/g, '').replace(/&amp;/g, '&').replace(/&#39;/g, "'").replace(/&quot;/g, '"').trim();
  const num = (v) => Number(txt(v).replace(/[^0-9.-]/g, '')) || 0;
  return { sale_no: txt(a[1]), type: txt(a[2]), date_time: txt(a[3]), customer: txt(a[4]), total: num(a[5]), payments: txt(a[7]), user: txt(a[8]), where: 'Website' };
}
app.on('web-contents-created', (_e, wc) => { wc.on('will-prevent-unload', (ev) => ev.preventDefault()); });

app.whenReady().then(() => {
  const dir = app.getPath('userData');
  fs.mkdirSync(dir, { recursive: true });
  store = new Store(dir, safeStorage);
  db = new Db(path.join(dir, 'rojey-pos.db'));
  db.till = store.cfg.tillId; db.onOrder = (no) => { if (lan) setImmediate(() => lan.changed(no)); };
  lan = new Lan({
    db, log, id: store.cfg.tillId, name: require('os').hostname(), version: app.getVersion(),
    code: () => store.cfg.terminalCode, setCode: (c) => store.saveConfig({ terminalCode: c }),
    onChange: (x) => { lanModified.push(...x.modified); clearTimeout(lanTimer); lanTimer = setTimeout(() => { send('running-changed', { modified: lanModified.splice(0) }); pushStatus(); kick(); }, 40); },
    onConflict: (no, mine, theirs, kept) => { const merged = mine && theirs && mergeOrders(no, mine, theirs); send('order-conflict', { saleNo: no, merged, closed: !mine && !kept, kept: !!kept }); }, onResend: () => kick(), onPeers: () => pushStatus(),
  });
  server = new Server(() => store.cfg.baseUrl, log);
  backup = new Backup(log); applyBackupCfg();
  printer = new Printer(() => store.cfg, log, (e) => send('print-error', e));
  printer.onKot = (k) => db.saveKot({ ...k, userName: current ? current.name : '' });
  updater = new Updater({ app, getCfg: () => store.cfg, log, onState: (st) => { send('update', st); if (st.status === 'ready') setTimeout(autoInstall, 5000); } });
  updater.start();
  resumeAfterUpdate();
  log('start ' + app.getVersion() + ' site=' + store.cfg.baseUrl + ' ' + JSON.stringify(db.syncCounts()));
  registerIpc();
  buildMenu();
  createWindow();
  probe();
  setInterval(() => probe(), Number(process.env.ROJEY_PROBE_MS) || 10000);
  setInterval(() => syncOnce().catch((e) => log('sync error ' + e.message)), Number(process.env.ROJEY_SYNC_MS) || 3000);
  setInterval(() => backupOnce().catch((e) => log('backup error ' + e.message)), Number(process.env.ROJEY_SYNC_MS) || 3000);
  // changes made on the website (menu, prices, tables, users, permissions) arrive by themselves
  setInterval(() => { if (current && online && Date.now() - db.get('last_pull', 0) > MASTER_PULL_MS - 1000) backgroundPull(); }, Math.min(MASTER_PULL_MS, 30000));
  setInterval(shareRunning, 1000);
  setInterval(() => deleteTick().catch((e) => log('delete error ' + e.message)), 2000);
  setInterval(runningTick, 500);
  setInterval(() => { if (!state.syncing) verifyUploads().catch((e) => log('upload check failed: ' + e.message)); }, 10000);
  setInterval(pushStatus, 5000);
});

module.exports = { normalizeBaseUrl };
