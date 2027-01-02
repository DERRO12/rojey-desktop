// Tills on one network share orders directly: runs several real copies of the app against one fake website.
//   xvfb-run -a node test/e2e-lan.js
const path = require('path'); const fs = require('fs'); const os = require('os');
const { _electron: electron } = require('playwright');
const { createFakeServer } = require('./fake-server');
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NODE_OPTIONS', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
const ROOT = path.join(__dirname, '..'); const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rojey-lan-'));
const PORT = 20000 + Math.floor(Math.random() * 20000);
let passed = 0; let failed = 0;
const check = (name, cond, extra) => { if (cond) passed++; else failed++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra).slice(0, 400) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 10000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(40); } }
const onPage = (page, file) => waitFor(async () => { try { return page.url().endsWith(file) && (await page.evaluate(() => document.readyState)) === 'complete'; } catch { return false; } }, 20000);

class Till {
  constructor(name) { this.name = name; this.data = path.join(TMP, name); this.prints = path.join(TMP, name + '-prints'); }
  async open() {
    this.app = await electron.launch({ executablePath: path.join(ROOT, 'node_modules/electron/dist/electron'), args: [ROOT, '--no-sandbox'],
      env: { ...process.env, ROJEY_USER_DATA: this.data, ROJEY_PRINT_DIR: this.prints, ROJEY_PROBE_MS: '500', ROJEY_RETRY_MS: '500', ROJEY_VERIFY_MS: '3000', ROJEY_DELETE_MS: '3000', ROJEY_LAN_PORT: String(PORT), ROJEY_LAN_DIGEST_MS: '3000', ROJEY_UPDATE_API: 'http://127.0.0.1:9/none' } });
    this.page = await this.app.firstWindow(); this.page.on('pageerror', (e) => console.log('  [page error ' + this.name + '] ' + e.message));
    return this;
  }
  call(ch, ...a) { return this.page.evaluate(([c, args]) => window.rojey.call(c, ...args), [ch, a]); }
  async signIn(email, password) { await onPage(this.page, 'login.html'); await this.page.fill('#email', email); await this.page.fill('#password', password); await this.page.click('#go_pass'); return onPage(this.page, 'pos.html'); }
  async setup(port, code, email, password) {
    await onPage(this.page, 'setup.html'); await this.page.fill('#baseUrl', `http://127.0.0.1:${port}`); await this.page.click('#save');
    await this.signIn('admin@x.com', 'secret');
    const r = await this.call('lan:save', { on: true, code }); if (!r.ok) throw new Error(JSON.stringify(r));
    if (email) { await this.call('auth:logout'); await this.signIn(email, password); }
  }
  running() { return this.call('pos:running'); }
  async get(no) { const r = (await this.running()).find((x) => x.sale_no === no); return r ? this.call('pos:get', r.id) : null; }
  order(extra = {}) { return this.call('pos:save', { action: 'kot', orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 30, qty: 1 }], ...extra }); }
  async add(no, item, more = {}) { const s = await this.get(no); return this.order({ saleId: s.id, version: s.updated_at, lines: [...s.lines.map((l) => ({ id: l.id, food_menu_id: l.food_menu_id, qty: l.qty, kot_qty: l.kot_qty })), { food_menu_id: item, qty: 1 }], ...more }); }
  kots() { return fs.existsSync(this.prints) ? fs.readdirSync(this.prints).filter((f) => /kot/i.test(f)).length : 0; }
  log() { return fs.readFileSync(path.join(this.data, 'rojey-pos.log'), 'utf8'); }
}
const items = (s) => (s ? s.lines.map((l) => l.food_menu_id + 'x' + l.qty).sort().join(' ') : null);

(async () => {
  const { server, S } = createFakeServer(); const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  const CODE = 'ABCD-EFGH-JKMN-PQRS';
  const [A, B, C, X] = ['A', 'B', 'C', 'X'].map((n) => new Till(n));
  await Promise.all([A, B, C, X].map((t) => t.open()));
  await Promise.all([A.setup(port, CODE), B.setup(port, CODE, 'jane@x.com', 'pw1'), C.setup(port, CODE.toLowerCase(), 'tom@x.com', 'pw7'), X.setup(port, 'ZZZZ-ZZZZ-ZZZZ-ZZZZ')]);

  console.log('finding each other');
  const tills = async (t) => (await t.call('status')).lan.tills.length;
  check('three tills connect by themselves', await waitFor(async () => (await tills(A)) === 2 && (await tills(B)) === 2 && (await tills(C)) === 2, 20000), [await tills(A), await tills(B), await tills(C)]);
  check('a till with another code stays out', (await tills(X)) === 0);
  const codes = await waitFor(async () => { const l = [A, B, C].map((t) => JSON.parse(fs.readFileSync(path.join(t.data, 'config.json'))).terminalCode); return new Set(l).size === 3 && l; });
  check('every till numbers its orders differently', !!codes, codes);
  check('no till shows the "own orders only" flag', !(await C.page.textContent('#rj_lan_flag')).includes('Own'), await C.page.textContent('#rj_lan_flag'));
  const on = async (t, no, ms) => { const t0 = Date.now(); const ok = await waitFor(() => t.get(no), ms); return ok ? Date.now() - t0 : -1; };

  console.log('no internet at all');
  S.down = true; await waitFor(async () => !(await A.call('status')).online && !(await B.call('status')).online && !(await C.call('status')).online);
  const t = [];
  const o1 = await A.order({ orderType: 1, tableId: 101, tableName: 'T1' }); t.push(...await Promise.all([on(B, o1.saleNo), on(C, o1.saleNo)]));
  check('a new order shows on the cashier\'s and the waiter\'s till in under a second', t.every((x) => x >= 0 && x < 1000), t);
  check('on the screen too', await waitFor(async () => (await C.page.textContent('#order_details_holder')).includes(o1.saleNo), 2000));
  const k0 = [A.kots(), B.kots()];
  const e1 = await B.add(o1.saleNo, 11);
  check('a change on another till comes back', e1.ok && await waitFor(async () => items(await A.get(o1.saleNo)) === '11x1 30x1', 2000), items(await A.get(o1.saleNo)));
  await sleep(300);
  check('only the new item went to the kitchen, from one till', B.kots() === k0[1] + 1 && A.kots() === k0[0], [k0, A.kots(), B.kots()]);
  const old = await A.order({ saleId: (await A.get(o1.saleNo)).id, version: 1, lines: [{ food_menu_id: 30, qty: 1 }] });
  check('a screen with the old version cannot undo it', old.ok === false && old.stale === true, old);

  console.log('the order open on a screen while another till changes it');
  const a1 = await A.get(o1.saleNo);
  await A.page.evaluate((id) => { document.querySelector(`#order_details_holder .single_order[data-id="${id}"]`).click(); document.querySelector('#modify_order').click(); }, a1.id);
  await sleep(300); await A.page.click('#rj_items .single_item[data-id="10"]'); await sleep(300); await A.page.evaluate(() => { const b = [...document.querySelectorAll('.rj-overlay .rj-btn')].pop(); if (b) b.click(); }); await sleep(200);
  await B.add(o1.saleNo, 21); await waitFor(async () => (await A.get(o1.saleNo)).lines.length === 3);
  await A.page.click('#place_order'); await sleep(600); await A.page.click('#place_order');
  check('both tills\' items are kept', await waitFor(async () => items(await B.get(o1.saleNo)) === '10x1 11x1 21x1 30x1', 4000), items(await B.get(o1.saleNo)));

  console.log('paid, cancelled, split');
  const s1 = await B.get(o1.saleNo);
  const p1 = await B.order({ action: 'pay', saleId: s1.id, lines: s1.lines });
  check('paid on one till: closed on the others at once', p1.ok && await waitFor(async () => !(await A.get(o1.saleNo)) && !(await C.get(o1.saleNo)), 2000), p1.error);
  const again = await A.order({ action: 'pay', saleId: a1.id, lines: a1.lines });
  check('it cannot be paid a second time', again.ok === false && /already/.test(again.error), again.error);
  const o2 = await B.order(); await on(A, o2.saleNo); await A.call('pos:cancel', (await A.get(o2.saleNo)).id);
  check('cancelled on another till: gone here', await waitFor(async () => !(await B.get(o2.saleNo)) && !(await C.get(o2.saleNo)), 2000));
  const o3 = await B.order({ lines: [{ food_menu_id: 30, qty: 1 }, { food_menu_id: 11, qty: 1 }, { food_menu_id: 10, qty: 1 }] }); await on(A, o3.saleNo);
  const sA = await A.get(o3.saleNo); const sp1 = await A.call('pos:split', { saleId: sA.id, parts: [{ lineId: sA.lines[0].id, qty: 1 }] });
  await waitFor(async () => ((await B.get(o3.saleNo)) || { lines: [] }).lines.length === 2);
  const sB = await B.get(o3.saleNo); const sp2 = await B.call('pos:split', { saleId: sB.id, parts: [{ lineId: sB.lines[0].id, qty: 1 }] });
  check('parts of one bill paid on two tills have different numbers', sp1.ok && sp2.ok && sp1.saleNo !== sp2.saleNo, [sp1.saleNo, sp2.saleNo, sp1.error, sp2.error]);
  check('both tills agree what is left', await waitFor(async () => items(await A.get(o3.saleNo)) === items(await B.get(o3.saleNo)) && (await A.get(o3.saleNo)).lines.length === 1, 3000), [items(await A.get(o3.saleNo)), items(await B.get(o3.saleNo))]);

  console.log('a till that was off');
  await C.app.close();
  const o4 = await A.order(); const o5 = await B.order(); await on(B, o4.saleNo);
  const s5 = await A.get(o5.saleNo) || await waitFor(() => A.get(o5.saleNo)); await A.order({ action: 'pay', saleId: s5.id, lines: s5.lines });
  await A.app.close();                       // the till that took the order goes off too
  await C.open(); await C.signIn('tom@x.com', 'pw7');
  check('it gets what it missed, from any till that has it', (await on(C, o4.saleNo, 15000)) >= 0);
  check('and nothing that was finished meanwhile', !(await C.get(o5.saleNo)) && !(await C.get(o2.saleNo)) && !(await C.get(o1.saleNo)));
  await A.open(); await A.signIn('admin@x.com', 'secret'); await waitFor(async () => (await tills(A)) === 2, 20000);

  console.log('changed on two tills that could not hear each other');
  const o6 = await A.order(); await on(B, o6.saleNo); const o7 = await A.order(); await on(B, o7.saleNo); const o8 = await A.order(); await on(B, o8.saleNo);
  await A.call('lan:save', { on: false, code: CODE }); await waitFor(async () => (await tills(B)) === 1);
  await A.add(o6.saleNo, 10); await B.add(o6.saleNo, 11);
  const s7 = await A.get(o7.saleNo); const p7 = await A.order({ action: 'pay', saleId: s7.id, lines: s7.lines }); await B.add(o7.saleNo, 11);
  await A.call('pos:cancel', (await A.get(o8.saleNo)).id); await B.add(o8.saleNo, 11);
  await A.call('lan:save', { on: true, code: CODE }); await waitFor(async () => (await tills(A)) === 2, 20000);
  const sameEverywhere = async (no) => { const l = [items(await A.get(no)), items(await B.get(no)), items(await C.get(no))]; return l.every((x) => x === l[0]) && { v: l[0] }; };
  const r6 = await waitFor(async () => { const r = await sameEverywhere(o6.saleNo); return r && r.v && r; });
  check('all tills end the same, with the items added on both', !!r6 && r6.v === '10x1 11x1 30x1', [r6, items(await A.get(o6.saleNo)), items(await B.get(o6.saleNo))]);
  check('and the person is warned', /changed on two tills at the same time/.test(A.log() + B.log()));
  check('a paid sale stays paid', await waitFor(async () => !(await B.get(o7.saleNo)) && !(await C.get(o7.saleNo)) && !(await A.get(o7.saleNo))), p7.saleNo);
  const r8 = await waitFor(async () => { const r = await sameEverywhere(o8.saleNo); return r && r.v === '11x1 30x1' && r; });
  check('an order changed while another till cancelled it is not lost', !!r8, [items(await A.get(o8.saleNo)), items(await B.get(o8.saleNo)), items(await C.get(o8.saleNo))]);

  await sleep(7000);
  const warns = B.log().split('\n').filter((l) => l.includes(o8.saleNo) && /while it was cancelled/.test(l)).length;
  check('and the warning comes once, not at every check', warns <= 1, warns);

  console.log('the internet comes back');
  S.down = false;
  const paid = [o1.saleNo, sp1.saleNo, sp2.saleNo, o5.saleNo, o7.saleNo];
  check('every sale reaches the website', await waitFor(() => paid.every((n) => S.sales.has(n)), 30000), paid.filter((n) => !S.sales.has(n)));
  const open = [o3.saleNo, o4.saleNo, o6.saleNo, o8.saleNo];
  check('and every open order', await waitFor(() => open.every((n) => S.kitchen.has(n)), 20000), open.filter((n) => !S.kitchen.has(n)));
  await sleep(8000);
  check('with the newest version', JSON.parse(S.kitchen.get(o6.saleNo).content).items.map((i) => i.food_menu_id + 'x' + i.qty).sort().join(' ') === r6.v);
  const lists = await Promise.all([A, B, C].map(async (x) => (await x.running()).map((r) => r.sale_no).sort().join()));
  check('all tills show exactly the same open orders', lists.every((l) => l === [...open].sort().join()), lists);
  check('no order was sent twice at once by two tills', S.overlaps.length === 0, S.overlaps);
  S.addRemoteRunning('CJ270102W1-50');
  check('an order from the web POS reaches every till, the waiter\'s too', (await Promise.all([A, B, C].map((x) => on(x, 'CJ270102W1-50', 12000)))).every((x) => x >= 0));
  S.kitchen.delete('CJ270102W1-50');
  check('and leaves every till when it is cancelled there', await waitFor(async () => !(await A.get('CJ270102W1-50')) && !(await B.get('CJ270102W1-50')) && !(await C.get('CJ270102W1-50')), 25000));
  await sleep(4000); check('and stays away', !(await A.get('CJ270102W1-50')) && !(await B.get('CJ270102W1-50')) && !(await C.get('CJ270102W1-50')));

  console.log('an admin deletes a finished sale');
  const no = o1.saleNo;                     // sold on till B
  check('a cashier cannot', (await B.call('sales:delete', no)).ok === false && S.sales.has(no));
  const list = await A.call('sales:web', {});
  check('the admin\'s sales list offers it', list.canDelete === true && list.rows.some((r) => r.sale_no === no));
  await A.call('nav', 'sales'); await onPage(A.page, 'sales.html');
  await waitFor(() => A.page.$(`[data-del="${no}"]`)); await A.page.click(`[data-del="${no}"]`); await sleep(200);
  if (process.env.SHOTS) await A.page.screenshot({ path: path.join(process.env.SHOTS, 'delete.png') });
  await A.page.click('.rj-overlay .rj-btn:not(.rj-grey)');
  check('it is deleted on the website, by the admin', await waitFor(() => !S.sales.has(no), 8000) && S.deleted[0].by === 1);
  await sleep(9000);
  check('the till that sold it does not send it again', !S.sales.has(no) && S.deleted.length === 1, S.deleted);
  check('it does not come back as an open order', !(await Promise.all([A, B, C].map((x) => x.get(no)))).some(Boolean));
  S.down = true; await waitFor(async () => !(await A.call('status')).online);
  const d2 = await A.call('sales:delete', o5.saleNo, 1); check('also with no internet', d2.ok && d2.online === false && (await A.call('status')).deletes === 1);
  await A.app.close(); await A.open(); S.down = false;
  check('then the website follows, even after a restart', await waitFor(() => !S.sales.has(o5.saleNo), 20000));
  S.sales.set(no, { order: { sale_no: no, items: [] }, user_id: 5, times: 1 });      // another till that did not know
  check('if a till sends it again, it is deleted again', await waitFor(() => !S.sales.has(no), 30000));
  check('the other sales are untouched', [sp1.saleNo, sp2.saleNo, o7.saleNo].every((n) => S.sales.has(n)));

  console.log('a till alone, without a cashier sign-in');
  await C.call('auth:logout'); await C.signIn('admin@x.com', 'secret'); await C.call('lan:save', { on: false, code: CODE });
  check('says that it sees only its own orders', await waitFor(async () => (await C.page.textContent('#rj_lan_flag')).includes('Own orders only'), 8000));
  if (process.env.SHOTS) { await A.signIn('admin@x.com', 'secret'); await waitFor(async () => (await tills(A)) === 1); await A.order(); await sleep(6000); await A.page.screenshot({ path: path.join(process.env.SHOTS, 'pos.png') }); await A.call('nav', 'setup'); await sleep(1500); await A.page.evaluate(() => document.querySelector('#lanSec').scrollIntoView()); await sleep(300); await A.page.screenshot({ path: path.join(process.env.SHOTS, 'settings.png') }); }
  await Promise.all([A, B, C, X].map((x) => x.app.close())); server.close();
  console.log(`\n${passed} passed, ${failed} failed`); if (failed) console.log('data: ' + TMP); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); console.log('data: ' + TMP); process.exit(2); });
