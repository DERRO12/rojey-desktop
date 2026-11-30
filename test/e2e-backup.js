// 2.7.3 backup website checks, run inside test/e2e.js while the admin is signed in.
// The backup website is a second copy of the same website (another fake iRestora here). Every order change
// goes to both, through the same website calls, with the same sign-ins.
const path = require('path');
const { createFakeServer } = require('./fake-server');

module.exports = async function backupTests({ page, A, call, check, waitFor, onPage, listen }) {
  console.log('version 2.7.3: backup website');
  const C = createFakeServer(); const portC = await listen(C.server);
  C.S.nextCustomer = 500;                      // the backup website numbers new customers differently
  const urlC = `http://127.0.0.1:${portC}/`;
  const cfg0 = (await call(page, 'setup:get')).cfg;

  check('a wrong backup website address is refused', (await call(page, 'setup:save', { backupUrl: 'not a site' })).ok === false);
  check('the backup website cannot be the main website', (await call(page, 'setup:save', { backupUrl: cfg0.baseUrl })).ok === false);
  check('Check finds the backup website', (await call(page, 'setup:test-site', urlC)).ok === true);
  const sv = await call(page, 'setup:save', { backupUrl: urlC });
  check('admin saves the backup website', sv.ok && (await call(page, 'setup:get')).cfg.backupUrl === urlC, sv);
  check('sales already on this till go to the backup website too', await waitFor(() => C.S.sales.size >= 10, 40000), C.S.sales.size);
  check('with the seller\'s own sign-in there', [...C.S.sales.values()].some((v) => v.user_id === 1));

  const bk1 = await call(page, 'pos:save', { action: 'pay', orderType: 1, lines: [{ food_menu_id: 10, qty: 2 }, { food_menu_id: 21, qty: 1 }] });
  check('a new sale reaches the backup website', await waitFor(() => C.S.sales.has(bk1.saleNo), 15000));
  check('and the main website, as before', await waitFor(() => A.S.sales.has(bk1.saleNo), 15000));
  const a1 = A.S.sales.get(bk1.saleNo).order; const c1 = C.S.sales.get(bk1.saleNo).order;
  check('both websites got the same order', a1.total_payable === c1.total_payable && a1.items.length === c1.items.length && C.S.sales.get(bk1.saleNo).user_id === 1);

  // running orders: every change, not only when paid
  const run1 = await call(page, 'pos:save', { action: 'kot', orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 10, qty: 1 }] });
  check('a new running order (KOT) is on the backup website within seconds', await waitFor(() => C.S.kitchen.has(run1.saleNo), 10000));
  const run1s = await call(page, 'pos:get', run1.saleId);
  await call(page, 'pos:save', { action: 'kot', saleId: run1.saleId, orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [...run1s.lines.map((l) => ({ id: l.id, food_menu_id: l.food_menu_id, qty: l.qty, kot_qty: l.kot_qty })), { food_menu_id: 30, qty: 2 }] });
  check('a change to the order reaches the backup website too', await waitFor(() => { const k = C.S.kitchen.get(run1.saleNo); return k && JSON.parse(k.content).items.length === 2; }, 10000));
  await call(page, 'pos:cancel', run1.saleId);
  check('a cancelled order is taken off the backup website', await waitFor(() => !C.S.kitchen.has(run1.saleNo), 10000));
  check('and off the main website', await waitFor(() => !A.S.kitchen.has(run1.saleNo), 10000));
  const run2 = await call(page, 'pos:save', { action: 'kot', orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: [{ food_menu_id: 11, qty: 2 }] });
  await waitFor(() => C.S.kitchen.has(run2.saleNo), 10000);
  const run2s = await call(page, 'pos:get', run2.saleId);
  const paid2 = await call(page, 'pos:save', { action: 'pay', saleId: run2.saleId, orderType: 2, waiterId: 8, waiterName: 'Waiter Ann', lines: run2s.lines.map((l) => ({ id: l.id, food_menu_id: l.food_menu_id, qty: l.qty, kot_qty: l.kot_qty })) });
  check('paying a running order makes it a sale on the backup website', paid2.ok && await waitFor(() => C.S.sales.has(run2.saleNo) && C.S.kitchen.get(run2.saleNo) && C.S.kitchen.get(run2.saleNo).invoiced, 10000));

  // a new customer: each website gives it its own number, and each order uses that website's number
  const cu = await call(page, 'pos:customerSave', { name: 'Backup Betty', phone: '0777' });
  const cuId = await waitFor(async () => { const c = (await call(page, 'pos:catalog')).customers.find((x) => x.name === 'Backup Betty'); return c && c.id > 0 && c.id; }, 15000);
  check('a new customer is saved on both websites', cu.ok && !!cuId && await waitFor(() => [...(C.S.customers || new Map()).values()].some((x) => x.name === 'Backup Betty'), 15000));
  const bkCust = [...C.S.customers.entries()].find(([, x]) => x.name === 'Backup Betty')[0];
  const cs = await call(page, 'pos:save', { action: 'pay', orderType: 3, customerId: cuId, lines: [{ food_menu_id: 10, qty: 1 }] });
  check('the order uses each website\'s own customer number', await waitFor(() => C.S.sales.has(cs.saleNo) && A.S.sales.has(cs.saleNo), 15000)
    && Number(C.S.sales.get(cs.saleNo).order.customer_id) === bkCust && Number(A.S.sales.get(cs.saleNo).order.customer_id) === cuId, [bkCust, cuId]);

  // main website down: the backup website still gets everything
  A.S.down = true;
  await waitFor(async () => !(await call(page, 'status')).online);
  const bk2 = await call(page, 'pos:save', { action: 'pay', orderType: 2, lines: [{ food_menu_id: 30, qty: 4 }] });
  check('main website down: the sale still reaches the backup website', await waitFor(() => C.S.sales.has(bk2.saleNo), 15000));
  const zFall = await call(page, 'reports:run', 'z', {}, 'web');
  check('main website down: reports come from the backup website', zFall.ok && zFall.source === 'backup' && /backup website/i.test(zFall.note), zFall);
  A.S.down = false;
  check('main website back: it gets the sale too', await waitFor(() => A.S.sales.has(bk2.saleNo), 20000));

  // backup website down: the main website still gets sales, and the backup catches up by itself
  C.S.down = true;
  const bk3 = await call(page, 'pos:save', { action: 'pay', orderType: 2, lines: [{ food_menu_id: 11, qty: 1 }] });
  check('backup website down: the main website still gets the sale at once', await waitFor(() => A.S.sales.has(bk3.saleNo), 10000));
  check('the till shows orders waiting for the backup website', await waitFor(async () => { const b = (await call(page, 'status')).backup; return b && b.on && b.pending >= 1; }, 15000), (await call(page, 'status')).backup);
  const zMain = await call(page, 'reports:run', 'z', {}, 'backup');
  check('backup website down: its reports come from the main website', zMain.ok && zMain.source === 'web', zMain);
  C.S.down = false;
  check('backup website back: the waiting sale goes there by itself', await waitFor(() => C.S.sales.has(bk3.saleNo), 30000));
  check('nothing waits for the backup website', await waitFor(async () => (await call(page, 'status')).backup.pending === 0, 20000), (await call(page, 'status')).backup);
  check('no sale was sent twice to the backup website', [...C.S.sales.values()].every((v) => v.times <= 2));

  // reports
  const list = await call(page, 'reports:list');
  check('admin sees the full list of reports', list.admin && list.reports.length >= 20 && list.backup, list.reports && list.reports.length);
  const onWeb = list.reports.filter((r) => r.onWeb && ['z', 'food', 'detailed', 'daily', 'foodcat', 'due'].includes(r.id));
  const badB = [];
  for (const r of onWeb) { const x = await call(page, 'reports:run', r.id, {}, 'backup'); if (!x || !x.ok || x.source !== 'backup') badB.push(r.id + ': ' + (x && x.error)); }
  check('website reports run on the backup website', badB.length === 0, badB);
  const zb = await call(page, 'reports:run', 'z', {}, 'backup');
  const totC = [...C.S.sales.values()].reduce((a, v) => a + Number(v.order.total_payable), 0);
  check('the backup website Z report counts the sales sent there', zb.ok && JSON.stringify(zb.tables).includes(totC.toFixed(2)), [totC, zb.tables]);
  const wfa = await call(page, 'reports:run', 'food', {}, 'web');
  const wfaT = wfa.tables && wfa.tables[0];
  check('admin: food sales read from the main website (its own table, numbers to the right)', wfa.ok && wfaT && wfaT.columns.some((c) => c.label === 'Quantity' && c.right) && wfaT.rows.length >= 3 && wfa.tables.length === 1, wfa);
  const wda = await call(page, 'reports:run', 'detailed', {}, 'web');
  check('admin: website detailed report without the Action buttons column', wda.ok && !wda.tables[0].columns.some((c) => /action/i.test(c.label)) && wda.tables[0].rows.length >= 1, wda);
  check('the report list says which reports the website has', list.web && list.reports.find((r) => r.id === 'z').onWeb && !list.reports.find((r) => r.id === 'hourly').onWeb);
  const local = {};
  for (const r of list.reports.filter((x) => !x.backupOnly)) local[r.id] = await call(page, 'reports:run', r.id, {}, 'local');
  const badL = Object.entries(local).filter(([, r]) => !r || r.ok === false).map(([k, r]) => k + ': ' + (r && r.error));
  check('every report also runs on this computer (no internet)', badL.length === 0, badL);
  check('local Z report lists food sales with full names', local.z.tables.find((t) => t.title === 'Food sales').rows.some((r) => r.name === 'Mojito Large'));
  await call(page, 'nav', 'reports'); await onPage(page, 'reports.html');
  await page.selectOption('#src', 'backup');
  check('the Reports screen reads the backup website', await waitFor(async () => /backup website/i.test(await page.textContent('#sub')) && /Total Sales/.test(await page.textContent('#out')), 10000), await page.textContent('#sub'));
  await page.screenshot({ path: path.join(process.env.SHOTS || __dirname, 'reports-backup-website.png') }).catch(() => {});

  await call(page, 'nav', 'sales'); await onPage(page, 'sales.html');
  await page.selectOption('#src', 'backup');
  check('the Sales screen shows the sales on the backup website', await waitFor(async () => /backup website/i.test(await page.textContent('#title')) && (await page.$$('#tbl tr')).length > 3, 10000));
  await call(page, 'nav', 'setup'); await onPage(page, 'setup.html');
  check('Settings show the backup website', await waitFor(async () => (await page.inputValue('#backupUrl')) === urlC && /working|Waiting/i.test(await page.textContent('#backupMsg')), 10000), await page.textContent('#backupMsg'));
  check('no database or SSH boxes any more', !(await page.$('#bkSshHost')) && !(await page.$('#bkDbName')));
  await call(page, 'nav', 'pos'); await onPage(page, 'pos.html');
  // turned off: nothing more goes there
  check('the backup website can be turned off', (await call(page, 'setup:save', { backupUrl: '' })).ok && !(await call(page, 'status')).backup.on);
  const before = C.S.sales.size;
  const bk4 = await call(page, 'pos:save', { action: 'pay', orderType: 2, lines: [{ food_menu_id: 11, qty: 1 }] });
  await waitFor(() => A.S.sales.has(bk4.saleNo), 10000); await new Promise((r) => setTimeout(r, 2000));
  check('and then only the main website gets sales', C.S.sales.size === before);
  C.server.close();
};
