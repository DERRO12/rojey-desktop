// 2.7 backup server checks, run inside test/e2e.js while the admin is signed in.
// Needs a MariaDB/MySQL: ROJEY_TEST_DB=host:port:user:password (a user that may create databases),
// and optionally an SSH server that may forward to it: ROJEY_TEST_SSH=host:port:user:password.
const fs = require('fs');
const path = require('path');
const net = require('net');

module.exports = async function backupTests({ page, A, call, check, waitFor, onPage, listen }) {
  if (!process.env.ROJEY_TEST_DB) { console.log('version 2.7: backup server tests skipped (set ROJEY_TEST_DB)'); return; }
  console.log('version 2.7: backup server');
  const mysql = require('mysql2/promise');
  const [dh, dp, du, dpw] = process.env.ROJEY_TEST_DB.split(':');
  const dbName = 'rojey_test_e2e';
  const root = await mysql.createConnection({ host: dh, port: Number(dp), user: du, password: dpw, multipleStatements: true });
  await root.query(`DROP DATABASE IF EXISTS ${dbName}; CREATE DATABASE ${dbName}; USE ${dbName}; SET SESSION sql_mode='STRICT_TRANS_TABLES';` + fs.readFileSync(path.join(__dirname, 'backup-schema.sql'), 'utf8'));
  const q = async (sql, args) => (await root.query(sql, args))[0];
  const saleNos = async () => (await q(`SELECT sale_no FROM ${dbName}.tbl_sales`)).map((r) => r.sale_no);

  // a switch in front of the database, to cut the backup off and bring it back
  const socks = new Set(); let cut = false;
  const gate = net.createServer((c) => {
    if (cut) { c.destroy(); return; }
    const u = net.connect(Number(dp), dh); socks.add(c); socks.add(u); c.pipe(u); u.pipe(c);
    const end = () => { c.destroy(); u.destroy(); socks.delete(c); socks.delete(u); };
    c.on('error', end); u.on('error', end); c.on('close', end); u.on('close', end);
  });
  const gatePort = await listen(gate);
  const cfgDirect = { enabled: true, sshHost: '', dbHost: '127.0.0.1', dbPort: gatePort, dbName, dbUser: du, dbPassword: dpw };

  check('backup test: a wrong database password is reported', /password/i.test((await call(page, 'backup:test', { ...cfgDirect, dbPassword: 'wrong' })).error || ''));
  if (process.env.ROJEY_TEST_SSH) {
    const [sh, sp, su, spw] = process.env.ROJEY_TEST_SSH.split(':');
    const viaSsh = { enabled: true, sshHost: sh, sshPort: Number(sp), sshUser: su, sshPassword: spw, dbHost: dh, dbPort: Number(dp), dbName, dbUser: du, dbPassword: dpw };
    check('backup test: a wrong tunnel password is reported', /tunnel user or password/i.test((await call(page, 'backup:test', { ...viaSsh, sshPassword: 'wrong' })).error || ''));
    const t = await call(page, 'backup:test', viaSsh);
    check('backup test through the SSH tunnel works', t.ok && t.tables >= 10, t);
  }
  const t2 = await call(page, 'backup:test', cfgDirect);
  check('backup test finds the website tables', t2.ok && t2.sales === 0, t2);
  const sv = await call(page, 'backup:save', cfgDirect);
  check('admin saves the backup server (passwords never sent back)', sv.ok && sv.cfg.enabled && sv.cfg.hasDbPassword && !('dbPassword' in sv.cfg), sv);
  check('sales already on this till are copied to the backup', await waitFor(async () => (await saleNos()).length >= 10, 40000), (await saleNos()).length);

  const bk1 = await call(page, 'pos:save', { action: 'pay', orderType: 1, lines: [{ food_menu_id: 10, qty: 2 }, { food_menu_id: 21, qty: 1 }] });
  check('a new sale reaches the backup', await waitFor(async () => (await saleNos()).includes(bk1.saleNo), 15000));
  check('and the website, as before', await waitFor(() => A.S.sales.has(bk1.saleNo), 15000));
  const [row] = await q(`SELECT * FROM ${dbName}.tbl_sales WHERE sale_no=?`, [bk1.saleNo]);
  const det = await q(`SELECT * FROM ${dbName}.tbl_sales_details WHERE sales_id=? ORDER BY id`, [row.id]);
  const pay = await q(`SELECT * FROM ${dbName}.tbl_sale_payments WHERE sale_id=?`, [row.id]);
  const cons = (await q(`SELECT COUNT(*) n FROM ${dbName}.tbl_sale_consumptions_of_menus WHERE sales_id=?`, [row.id]))[0].n;
  check('backup rows are like the website writes them (seller, paid, items, full names, payment, stock)', Number(row.order_status) === 3 && Number(row.user_id) === Number(bk1.sale.user_id)
    && Math.abs(Number(row.total_payable) - bk1.sale.total_payable) < 0.01 && det.length === 2 && det.some((d) => d.menu_name === 'Mojito Large')
    && det.every((d) => String(d.previous_id) === String(d.id)) && pay.length >= 1 && Number(cons) === 2, { row, det, pay, cons });

  // website down: the backup still gets sales
  A.S.down = true;
  await waitFor(async () => !(await call(page, 'status')).online);
  const bk2 = await call(page, 'pos:save', { action: 'pay', orderType: 2, lines: [{ food_menu_id: 30, qty: 4 }] });
  check('website down: the sale still reaches the backup', await waitFor(async () => (await saleNos()).includes(bk2.saleNo), 15000));
  A.S.down = false;
  check('website back: it gets the sale too', await waitFor(() => A.S.sales.has(bk2.saleNo), 20000));

  // backup down: the website still gets sales, and the backup catches up by itself
  cut = true; for (const s of socks) s.destroy();
  const bk3 = await call(page, 'pos:save', { action: 'pay', orderType: 2, lines: [{ food_menu_id: 11, qty: 1 }] });
  check('backup down: the website still gets the sale at once', await waitFor(() => A.S.sales.has(bk3.saleNo), 10000));
  check('the till shows sales waiting for the backup', await waitFor(async () => { const b = (await call(page, 'status')).backup; return b && b.on && b.pending >= 1 && b.ok === false; }, 15000), (await call(page, 'status')).backup);
  const fb = await call(page, 'reports:run', 'food', {}, 'backup');
  check('backup down: reports fall back to the website', fb.ok && fb.source === 'web' && /backup server did not answer/i.test(fb.note), fb);
  cut = false;
  check('backup back: the waiting sale goes up by itself', await waitFor(async () => (await saleNos()).includes(bk3.saleNo), 30000));
  check('nothing waits for the backup', await waitFor(async () => (await call(page, 'status')).backup.pending === 0, 15000), (await call(page, 'status')).backup);
  // a sale the backup lost is written again by itself
  await q(`DELETE FROM ${dbName}.tbl_sales WHERE sale_no=?`, [bk3.saleNo]);
  check('a sale missing in the backup is found and written again by itself', await waitFor(async () => (await saleNos()).includes(bk3.saleNo), 30000));
  const dup = await q(`SELECT sale_no, COUNT(*) n FROM ${dbName}.tbl_sales GROUP BY sale_no HAVING n > 1`);
  check('no sale twice in the backup', dup.length === 0, dup);

  // reports from the backup
  const bsum = (await q(`SELECT COUNT(*) n, SUM(total_payable) t FROM ${dbName}.tbl_sales WHERE order_status=3 AND del_status='Live'`))[0];
  const rs = await call(page, 'reports:backup', 'sales', {});
  check('backup sales report lists every sale with the seller name', rs.ok && rs.rows.length === Number(bsum.n) && rs.rows.some((r) => r.sale_no === bk1.saleNo && r.user === bk1.sale.user_name), { n: rs.rows && rs.rows.length, bsum, e: rs.error });
  const rsum = await call(page, 'reports:backup', 'summary', {});
  check('backup summary adds up', rsum.ok && Math.abs(Number(rsum.totals[0].total) - Number(bsum.t)) < 1 && rsum.pays.length >= 1, rsum);
  const rpp = await call(page, 'reports:backup', 'people', { userId: 1 });
  check('backup report by person filters by person', rpp.ok && rpp.totals.length === 1 && rpp.totals[0].name === 'Admin User', rpp);
  const ri = await call(page, 'reports:backup', 'items', { from: bk1.sale.date_time, to: bk1.sale.date_time });
  check('items sold, filtered to the minute', ri.ok && ri.rows.some((r) => r.menu_name === 'Mojito Large'), ri);

  // 2.7.1: running orders reach the backup at once, every change too, and a cancel takes them off
  const kitchenRow = async (no) => (await q(`SELECT * FROM ${dbName}.tbl_kitchen_sales WHERE sale_no=? ORDER BY id DESC LIMIT 1`, [no]))[0];
  const run1 = await call(page, 'pos:save', { action: 'kot', orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 10, qty: 1 }] });
  check('a new running order (KOT) is on the backup within seconds', await waitFor(async () => { const k = await kitchenRow(run1.saleNo); return k && k.del_status === 'Live' && Number(k.order_status) === 1; }, 10000));
  const run1s = await call(page, 'pos:get', run1.saleId);
  await call(page, 'pos:save', { action: 'kot', saleId: run1.saleId, orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [...run1s.lines.map((l) => ({ id: l.id, food_menu_id: l.food_menu_id, qty: l.qty, kot_qty: l.kot_qty })), { food_menu_id: 30, qty: 2 }] });
  check('a change to the order reaches the backup too', await waitFor(async () => { const k = await kitchenRow(run1.saleNo); if (!k) return false; const d = await q(`SELECT COUNT(*) n FROM ${dbName}.tbl_kitchen_sales_details WHERE sales_id=?`, [k.id]); return Number(d[0].n) === 2 && k.modified === 'Yes'; }, 10000));
  await call(page, 'pos:cancel', run1.saleId);
  check('a cancelled order is taken off the backup', await waitFor(async () => (await kitchenRow(run1.saleNo)).del_status === 'Deleted', 10000));
  const run2 = await call(page, 'pos:save', { action: 'kot', orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 11, qty: 2 }] });
  await waitFor(async () => !!(await kitchenRow(run2.saleNo)), 10000);
  const run2s = await call(page, 'pos:get', run2.saleId);
  const paid2 = await call(page, 'pos:save', { action: 'pay', saleId: run2.saleId, orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: run2s.lines.map((l) => ({ id: l.id, food_menu_id: l.food_menu_id, qty: l.qty, kot_qty: l.kot_qty })) });
  check('paying a running order makes it a sale on the backup and closes the running order', paid2.ok && await waitFor(async () => (await saleNos()).includes(run2.saleNo) && Number((await kitchenRow(run2.saleNo)).is_invoice) === 1, 10000));

  // 2.7.1: every website report, inside the app
  const list = await call(page, 'reports:list');
  check('admin sees the full list of reports', list.admin && list.reports.length >= 20 && list.backup, list.reports && list.reports.length);
  const all = {};
  for (const r of list.reports) all[r.id] = await call(page, 'reports:run', r.id, {}, 'backup');
  const bad = Object.entries(all).filter(([, r]) => !r || r.ok === false).map(([k, r]) => k + ': ' + (r && r.error));
  check('every report runs on the backup server', bad.length === 0, bad);
  const wfa = await call(page, 'reports:run', 'food', {}, 'web');
  const wfaT = wfa.tables && wfa.tables[0];
  check('admin: food sales read from the website (its own table, numbers to the right)', wfa.ok && wfaT && wfaT.columns.some((c) => c.label === 'Quantity' && c.right) && wfaT.rows.length >= 3 && wfa.tables.length === 1, wfa);
  const wda = await call(page, 'reports:run', 'detailed', {}, 'web');
  check('admin: website detailed report without the Action buttons column', wda.ok && !wda.tables[0].columns.some((c) => /action/i.test(c.label)) && wda.tables[0].rows.length >= 1, wda);
  const wl = await call(page, 'reports:list');
  check('the report list says which reports the website has', wl.web && wl.reports.find((r) => r.id === 'z').onWeb && !wl.reports.find((r) => r.id === 'hourly').onWeb);
  const sum = (t, k) => t.rows.reduce((a, r) => a + (Number(r[k]) || 0), 0);
  const bsum2 = (await q(`SELECT COUNT(*) n, SUM(total_payable) t FROM ${dbName}.tbl_sales WHERE order_status=3 AND del_status='Live'`))[0];
  check('Z report total matches the backup database', Math.abs(all.z.cards.find((c) => c.label === 'Total').value - Number(bsum2.t)) < 1, all.z.cards);
  check('Z report lists food sales with full names', all.z.tables.find((t) => t.title === 'Food sales').rows.some((r) => r.name === 'Mojito Large'));
  check('sales by cashier adds up to the total', Math.abs(sum(all.cashier.tables[0], 'total') - Number(bsum2.t)) < 1 && all.cashier.tables[0].rows.some((r) => r.name === 'Admin User'), all.cashier.tables[0].rows);
  check('food sales by category', all.foodcat.tables[0].rows.some((r) => r.name === 'Food') && all.foodcat.tables[0].rows.some((r) => r.name === 'Drinks'), all.foodcat.tables[0].rows);
  check('register report reads the registers', all.register.tables[0].rows.length === 1 && all.register.tables[0].rows[0].cashier === 'Admin User' && all.register.tables[0].rows[0].n > 0, all.register.tables[0].rows);
  check('expense report reads the website expenses', all.expenses.tables[0].rows.some((r) => Number(r.amount) === 2500), all.expenses);
  check('detailed sale report: one row per sale', all.detailed.tables[0].rows.length === Number(bsum2.n));
  const local = {};
  for (const r of list.reports.filter((x) => !x.backupOnly)) local[r.id] = await call(page, 'reports:run', r.id, {}, 'local');
  const badL = Object.entries(local).filter(([, r]) => !r || r.ok === false).map(([k, r]) => k + ': ' + (r && r.error));
  check('every report also runs on this computer (no backup, no internet)', badL.length === 0, badL);
  check('this computer and the backup agree on the total', Math.abs(local.z.cards.find((c) => c.label === 'Total').value - all.z.cards.find((c) => c.label === 'Total').value) < 1, [local.z.cards, all.z.cards]);
  const onlyBk1 = await call(page, 'reports:run', 'detailed', { from: bk1.sale.date_time, to: bk1.sale.date_time, userId: bk1.sale.user_id }, 'backup');
  check('report filters by person and time to the minute', onlyBk1.ok && onlyBk1.tables[0].rows.some((r) => r.sale_no === bk1.saleNo) && onlyBk1.tables[0].rows.every((r) => r.cashier === bk1.sale.user_name), onlyBk1.tables && onlyBk1.tables[0].rows.length);
  await call(page, 'nav', 'reports'); await onPage(page, 'reports.html');
  check('the Reports screen opens on the Z report', await waitFor(async () => /Z report/.test(await page.textContent('#title')) && /Food sales/.test(await page.textContent('#out')), 10000));
  await page.click('#list [data-k="cashier"]');
  check('and shows sales by cashier', await waitFor(async () => /Admin User/.test(await page.textContent('#out')), 10000));
  await page.screenshot({ path: path.join(process.env.SHOTS || __dirname, 'reports-cashier.png') }).catch(() => {});

  await call(page, 'nav', 'sales'); await onPage(page, 'sales.html');
  await page.selectOption('#src', 'backup');
  check('the Sales screen shows the backup server reports', await waitFor(async () => /Backup server/.test(await page.textContent('#title')) && (await page.$$('#tbl tr')).length > 3, 10000));
  await page.selectOption('#rep', 'people');
  check('and the report by person', await waitFor(async () => /Admin User/.test(await page.textContent('#tbl')), 10000));
  await call(page, 'nav', 'setup'); await onPage(page, 'setup.html');
  check('Settings show the backup server to the admin', await waitFor(async () => (await page.isVisible('#backupSec')) && (await page.inputValue('#bkDbName')) === dbName && /Working|Waiting/.test(await page.textContent('#bkMsg')), 10000), await page.textContent('#bkMsg'));
  await call(page, 'nav', 'pos'); await onPage(page, 'pos.html');
  gate.close(); await root.end();
};
