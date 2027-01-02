// Waiting orders never delay new ones: runs the real app against a fake website that refuses some orders and is slow.
//   xvfb-run node test/e2e-queue.js      (ROJEY_APP_ROOT=<folder> tests another copy of the app)
const path = require('path'); const fs = require('fs'); const os = require('os');
const { _electron: electron } = require('playwright');
const { createFakeServer } = require('./fake-server');
for (const k of ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NODE_OPTIONS', 'ALL_PROXY', 'all_proxy']) delete process.env[k];
const ROOT = path.join(__dirname, '..'); const APP = process.env.ROJEY_APP_ROOT || ROOT;
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'rojey-queue-')); const DATA = path.join(TMP, 'data');
let passed = 0; let failed = 0;
const check = (name, cond, extra) => { if (cond) passed++; else failed++; console.log((cond ? '  ok   ' : '  FAIL ') + name + (extra !== undefined ? ' -> ' + JSON.stringify(extra) : '')); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function waitFor(fn, ms = 15000) { const end = Date.now() + ms; for (;;) { const v = await fn(); if (v || Date.now() > end) return v; await sleep(50); } }
async function launch() {
  const app = await electron.launch({ executablePath: path.join(ROOT, 'node_modules/electron/dist/electron'), args: [APP, '--no-sandbox'],
    env: { ...process.env, ROJEY_USER_DATA: DATA, ROJEY_PRINT_DIR: path.join(TMP, 'prints'), ROJEY_PROBE_MS: '700', ROJEY_RETRY_MS: '1000', ROJEY_UPDATE_API: 'http://127.0.0.1:9/none' } });
  return { app, page: await app.firstWindow() };
}
const call = (page, ch, ...a) => page.evaluate(([c, args]) => window.rojey.call(c, ...args), [ch, a]);
const onPage = (page, file) => waitFor(async () => { try { return page.url().endsWith(file) && (await page.evaluate(() => document.readyState)) === 'complete'; } catch { return false; } });

(async () => {
  const { server, S } = createFakeServer(); const port = await new Promise((r) => server.listen(0, '127.0.0.1', () => r(server.address().port)));
  let { app, page } = await launch();
  await onPage(page, 'setup.html');
  await page.fill('#baseUrl', `http://127.0.0.1:${port}`); await page.click('#save'); await onPage(page, 'login.html');
  await page.fill('#email', 'admin@x.com'); await page.fill('#password', 'secret'); await page.click('#go_pass');
  check('signed in', await onPage(page, 'pos.html'));
  await waitFor(async () => { const c = await call(page, 'pos:catalog'); return c.items && c.items.length && c.waiters.length; });
  const order = async (action = 'kot', extra = {}) => { const r = await call(page, 'pos:save', { action, orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 30, qty: 1 }], ...extra }); if (!r || !r.saleNo) throw new Error(JSON.stringify(r)); return r; };
  const arrives = async (no, ms = 30000) => { const t = Date.now(); await waitFor(() => S.kitchen.has(no), ms); return S.kitchen.has(no) ? Date.now() - t : -1; };

  console.log('8 orders the website refuses');
  const bad = new Set(); S.refuse = (o) => bad.has(o.sale_no) || bad.has('*'); S.kitchenDelayMs = 300;
  bad.add('*'); const stuck = [];
  for (let i = 0; i < 8; i++) stuck.push((await order()).saleNo);
  for (const n of stuck) bad.add(n); bad.delete('*');
  await sleep(4000);
  const times = [];
  for (let i = 0; i < 4; i++) { times.push(await arrives((await order()).saleNo)); await sleep(700); }
  check('new orders reach the website within 1 s', times.every((t) => t >= 0 && t < 1000), times);

  console.log('and a pile of paid sales on a slow website');
  S.pushDelayMs = 2000;
  const paid = []; for (let i = 0; i < 5; i++) paid.push((await order('pay')).saleNo);
  await sleep(500);
  const t2 = []; for (let i = 0; i < 3; i++) t2.push(await arrives((await order()).saleNo));
  check('new orders do not wait for paid sales', t2.every((t) => t >= 0 && t < 1000), t2);
  check('every paid sale arrives too', await waitFor(() => paid.every((n) => S.sales.has(n)), 25000));
  S.pushDelayMs = 0;

  console.log('refused orders wait longer between tries');
  await sleep(6000); const r0 = S.refused; await sleep(8000);
  check('far fewer tries than one every 3 s for each', S.refused - r0 <= 12, S.refused - r0);

  console.log('paid while its running order is still going up');
  S.kitchenDelayMs = 1500;
  const q = await order(); await sleep(300);
  await order('pay', { saleId: q.saleId });
  check('the sale arrives', await waitFor(() => S.sales.has(q.saleNo)));
  await sleep(2500);
  check('and the order is closed on the website', !S.kitchen.has(q.saleNo) || S.kitchen.get(q.saleNo).invoiced);
  S.kitchenDelayMs = 0;

  console.log('an order cancelled here that the website no longer has');
  const c = await order(); await arrives(c.saleNo); await sleep(300);
  S.kitchen.delete(c.saleNo); await call(page, 'pos:cancel', c.saleId);
  await sleep(6000);
  const n500 = S.cancel500 || 0; await sleep(4000);
  check('is cleared after one error and not sent again', n500 === 1 && S.cancel500 === 1, [n500, S.cancel500]);

  console.log('close and reopen with orders waiting');
  const before = (await call(page, 'pos:running')).map((o) => o.sale_no).sort();
  check('refused orders are still on the till', stuck.every((n) => before.includes(n)));
  await app.close(); ({ app, page } = await launch()); await onPage(page, 'login.html');
  await page.fill('#email', 'admin@x.com'); await page.fill('#password', 'secret'); await page.click('#go_pass'); await onPage(page, 'pos.html');
  const after = (await call(page, 'pos:running')).map((o) => o.sale_no);
  check('nothing is lost by closing the app', before.every((n) => after.includes(n)), [before.length, after.length]);
  bad.clear(); await call(page, 'sync:now');
  check('once the website accepts them, all 8 go up', await waitFor(() => stuck.every((n) => S.kitchen.has(n)), 10000));
  check('no order was ever sent twice at once', S.overlaps.length === 0, S.overlaps);
  await app.close(); server.close();
  console.log(`\n${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(2); });
