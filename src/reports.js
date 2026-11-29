// Website-style reports (iRestora PLUS Report.php / Report_model.php) for the till.
// One set of SQL that runs on the backup database (MySQL/MariaDB, a full copy of the website database)
// and on this computer's own database (SQLite, same tables), so an admin can read reports with or without
// the website. Paid sales only (order_status 3, Live), as the website counts them.
//
// q(sql, args) -> Promise<rows>; dialect: 'mysql' | 'sqlite'; has(table) -> Promise<bool>

const TYPES = { 1: 'Dine In', 2: 'Take Away', 3: 'Delivery' };

const LIST = [
  { id: 'z', web: 314, name: 'Z report (summary)', people: true },
  { id: 'register', web: 159, name: 'Register report', people: true, backupOnly: true },
  { id: 'daily', web: 165, name: 'Daily sale report', people: true },
  { id: 'monthly', web: 165, name: 'Monthly sale report', people: true },
  { id: 'detailed', web: 167, name: 'Detailed sale report', people: true },
  { id: 'food', web: 163, name: 'Food sales report', people: true },
  { id: 'foodcat', web: 197, name: 'Food sales by category', people: true },
  { id: 'modifiers', web: 163, name: 'Modifier sales', people: true },
  { id: 'cashier', web: 314, name: 'Sales by cashier (who invoiced)' },
  { id: 'waiter', web: 167, name: 'Sales by waiter' },
  { id: 'payments', web: 161, name: 'Payment methods', people: true },
  { id: 'ordertype', web: 161, name: 'Sales by order type', people: true },
  { id: 'hourly', web: 165, name: 'Sales by hour', people: true },
  { id: 'vat', web: 195, name: 'VAT / tax report' },
  { id: 'tips', web: 199, name: 'Tips report' },
  { id: 'charges', web: 370, name: 'Service / delivery charge report' },
  { id: 'customers', web: 187, name: 'Sales by customer' },
  { id: 'due', web: 185, name: 'Customer due report' },
  { id: 'discounts', web: 167, name: 'Discount report' },
  { id: 'expenses', web: 191, name: 'Expense report', backupOnly: true },
  { id: 'purchases', web: 189, name: 'Purchase report', backupOnly: true },
  { id: 'wastes', web: 193, name: 'Waste report', backupOnly: true },
];

const n = (v) => Number(v) || 0;

async function run(kind, f, { q, dialect, has }) {
  const my = dialect === 'mysql';
  // columns the till's own database does not have
  const CHARGE = my ? 'IFNULL(s.delivery_charge_actual_charge,0)' : "MAX(0, IFNULL(s.total_payable,0) - IFNULL(s.sub_total_with_discount,0) - IFNULL(s.vat,0) - (IFNULL(s.tips_amount,0)+0))";
  const TIPS = my ? 'IFNULL(s.tips_amount_actual_charge,0)' : '(IFNULL(s.tips_amount,0)+0)';
  const REFUND = my ? 'IFNULL(s.total_refund,0)' : '0';
  const MAINCUR = my ? ' AND p.currency_type IS NULL' : '';
  const PAYAMT = my ? 'CASE WHEN p.payment_id=5 THEN IFNULL(p.usage_point,0) ELSE IFNULL(p.amount,0) END' : 'IFNULL(p.amount,0)';
  const HOUR = my ? 'HOUR(s.date_time)' : "CAST(strftime('%H', s.date_time) AS INTEGER)";
  const w = ["s.del_status='Live'", 's.order_status=3']; const a = [];
  if (f.outletId) { w.push('s.outlet_id = ?'); a.push(n(f.outletId)); }
  if (f.from) { w.push('s.date_time >= ?'); a.push(f.from); }
  if (f.to) { w.push('s.date_time <= ?'); a.push(f.to); }
  if (f.userId) { w.push('s.user_id = ?'); a.push(n(f.userId)); }
  if (f.waiterId) { w.push('s.waiter_id = ?'); a.push(n(f.waiterId)); }
  if (f.orderType) { w.push('s.order_type = ?'); a.push(n(f.orderType)); }
  if (f.customerId) { w.push('s.customer_id = ?'); a.push(String(f.customerId)); }
  if (f.paymentId) { w.push('s.id IN (SELECT sale_id FROM tbl_sale_payments WHERE payment_id = ?)'); a.push(n(f.paymentId)); }
  const W = w.join(' AND ');
  const dir = String(f.order || '').toUpperCase() === 'ASC' ? 'ASC' : 'DESC';
  const money = (k, label) => ({ k, label, money: true });
  const col = (k, label, o = {}) => ({ k, label, ...o });
  const out = (title, tables, cards = [], note = '') => ({ ok: true, title, tables, cards, note });

  const totalsRow = async () => (await q(`SELECT COUNT(*) n, SUM(s.sub_total) sub_total, SUM(s.total_discount_amount) discount, SUM(s.vat) vat, SUM(${CHARGE}) charge,
    SUM(${TIPS}) tips, SUM(s.total_payable) total, SUM(s.paid_amount) paid, SUM(s.due_amount) due, SUM(${REFUND}) refund FROM tbl_sales s WHERE ${W}`, a))[0] || {};
  const cardsOf = (t) => [{ label: 'Sales', value: n(t.n) }, { label: 'Total', value: n(t.total), money: true }, { label: 'Paid', value: n(t.paid), money: true }, { label: 'Due', value: n(t.due), money: true }];
  const payments = async (by = "''") => q(`SELECT ${by} k, p.payment_id, MAX(IFNULL(pm.name, p.payment_name)) name, SUM(${PAYAMT}) amount, COUNT(DISTINCT p.sale_id) n
    FROM tbl_sale_payments p JOIN tbl_sales s ON s.id = p.sale_id LEFT JOIN tbl_payment_methods pm ON pm.id = p.payment_id
    WHERE ${W} AND p.del_status='Live'${MAINCUR} GROUP BY ${by === "''" ? '' : by + ', '}p.payment_id ORDER BY amount DESC`, a);
  const taxesOf = async () => {
    const t = {};
    for (const r of await q(`SELECT s.sale_vat_objects v FROM tbl_sales s WHERE ${W}`, a)) {
      let list = []; try { list = JSON.parse(r.v || '[]') || []; } catch { list = []; }
      for (const x of Array.isArray(list) ? list : []) { const v = n(x.tax_field_amount); if (v) t[x.tax_field_type || 'Tax'] = (t[x.tax_field_type || 'Tax'] || 0) + v; }
    }
    return t;
  };
  const food = async (extra = '') => q(`SELECT d.food_menu_id, MAX(d.menu_name) name, MAX(fm.code) code, MAX(c.category_name) category, SUM(d.qty) qty, SUM(d.menu_price_without_discount) gross,
    SUM(d.menu_price_with_discount) net FROM tbl_sales_details d JOIN tbl_sales s ON s.id = d.sales_id LEFT JOIN tbl_food_menus fm ON fm.id = d.food_menu_id
    LEFT JOIN tbl_food_menu_categories c ON c.id = fm.category_id WHERE ${W} AND d.del_status='Live'${extra} GROUP BY d.food_menu_id ORDER BY qty ${dir}`, a);

  switch (kind) {
    case 'z': {
      const t = await totalsRow();
      const foods = (await q(`SELECT SUM(d.menu_price_without_discount) v FROM tbl_sales_details d JOIN tbl_sales s ON s.id = d.sales_id WHERE ${W} AND d.del_status='Live'`, a))[0] || {};
      const mods = (await q(`SELECT SUM(m.modifier_price) v FROM tbl_sales_details_modifiers m JOIN tbl_sales s ON s.id = m.sales_id WHERE ${W}`, a))[0] || {};
      const ch = await q(`SELECT s.charge_type t, SUM(${CHARGE}) v FROM tbl_sales s WHERE ${W} GROUP BY s.charge_type`, a);
      const charge = (k) => n((ch.find((x) => x.t === k) || {}).v);
      const taxes = await taxesOf();
      const lines = [
        { name: 'Food sales (before discount)', amount: n(foods.v) }, { name: 'Modifier sales', amount: n(mods.v) }, { name: 'Discount', amount: -n(t.discount) },
        ...Object.entries(taxes).map(([k, v]) => ({ name: k, amount: v })), { name: 'Service charge', amount: charge('service') }, { name: 'Delivery charge', amount: charge('delivery') },
        { name: 'Waiter tips', amount: n(t.tips) }, { name: 'Total sales', amount: n(t.total), bold: true }, { name: 'Due (not paid yet)', amount: n(t.due) }, { name: 'Refunds', amount: -n(t.refund) },
      ];
      const pays = await payments();
      const items = await food();
      const modRows = await q(`SELECT MAX(IFNULL(mo.name, '')) name, SUM(d.qty) qty, SUM(m.modifier_price) net FROM tbl_sales_details_modifiers m JOIN tbl_sales s ON s.id = m.sales_id
        LEFT JOIN tbl_sales_details d ON d.id = m.sales_details_id LEFT JOIN tbl_modifiers mo ON mo.id = m.modifier_id WHERE ${W} GROUP BY m.modifier_id ORDER BY qty DESC`, a);
      return out('Z report', [
        { title: 'Summary', columns: [col('name', ''), money('amount', 'Amount')], rows: lines },
        { title: 'Payments', columns: [col('name', 'Payment method'), col('n', 'Sales', { num: true }), money('amount', 'Amount')], rows: pays, total: true },
        { title: 'Food sales', columns: [col('name', 'Item'), col('qty', 'Quantity', { num: true }), money('gross', 'Net sales')], rows: items, total: true },
        { title: 'Modifier sales', columns: [col('name', 'Modifier'), col('qty', 'Quantity', { num: true }), money('net', 'Net sales')], rows: modRows, total: true },
      ], cardsOf(t));
    }
    case 'daily': case 'monthly': {
      const key = kind === 'daily' ? 'DATE(s.date_time)' : 'SUBSTR(s.sale_date,1,7)';
      const rows = await q(`SELECT ${key} d, COUNT(*) n, SUM(s.sub_total) sub_total, SUM(s.total_discount_amount) discount, SUM(s.vat) vat, SUM(s.total_payable) total, SUM(${REFUND}) refund
        FROM tbl_sales s WHERE ${W} GROUP BY ${key} ORDER BY d DESC`, a);
      return out(kind === 'daily' ? 'Daily sale report' : 'Monthly sale report', [{ columns: [col('d', kind === 'daily' ? 'Date' : 'Month'), col('n', 'Sales', { num: true }), money('sub_total', 'Sub total'),
        money('discount', 'Discount'), money('vat', 'Tax'), money('refund', 'Refund'), money('total', 'Total')], rows, total: true }], cardsOf(await totalsRow()));
    }
    case 'detailed': {
      const rows = await q(`SELECT s.id, s.sale_no, s.date_time, s.order_type, s.customer_id, cu.name customer, u.full_name cashier, wu.full_name waiter, s.sub_total, s.total_discount_amount discount,
        s.vat, ${CHARGE} charge, ${TIPS} tips, s.total_payable total, s.paid_amount paid, s.due_amount due, pm.name method
        FROM tbl_sales s LEFT JOIN tbl_users u ON u.id = s.user_id LEFT JOIN tbl_users wu ON wu.id = s.waiter_id LEFT JOIN tbl_customers cu ON cu.id = s.customer_id
        LEFT JOIN tbl_payment_methods pm ON pm.id = s.payment_method_id WHERE ${W} ORDER BY s.date_time DESC, s.id DESC LIMIT 5000`, a);
      for (const r of rows) { r.type = TYPES[r.order_type] || ''; if (!r.customer) r.customer = String(r.customer_id) === '1' ? 'Walk-in Customer' : ''; }
      return out('Detailed sale report', [{ columns: [col('date_time', 'Date & time'), col('sale_no', 'Order'), col('type', 'Type'), col('customer', 'Customer'), col('cashier', 'Sold by'), col('waiter', 'Waiter'),
        col('method', 'Payment'), money('sub_total', 'Sub total'), money('discount', 'Discount'), money('vat', 'Tax'), money('charge', 'Charge'), money('tips', 'Tips'), money('total', 'Total'), money('due', 'Due')], rows, total: true }],
      cardsOf(await totalsRow()), rows.length >= 5000 ? 'Showing the newest 5000 sales; narrow the dates to see older ones.' : '');
    }
    case 'food': {
      const rows = await food(f.productType ? ' AND fm.product_type = ' + n(f.productType) : '');
      return out('Food sales report', [{ columns: [col('code', 'Code'), col('name', 'Item'), col('category', 'Category'), col('qty', 'Quantity', { num: true }), money('gross', 'Before discount'), money('net', 'After discount')], rows, total: true }]);
    }
    case 'foodcat': {
      const rows = await q(`SELECT IFNULL(c.category_name, '(no category)') name, SUM(d.qty) qty, SUM(d.menu_price_with_discount) net, COUNT(DISTINCT d.food_menu_id) items
        FROM tbl_sales_details d JOIN tbl_sales s ON s.id = d.sales_id LEFT JOIN tbl_food_menus fm ON fm.id = d.food_menu_id LEFT JOIN tbl_food_menu_categories c ON c.id = fm.category_id
        WHERE ${W} AND d.del_status='Live' GROUP BY c.id, c.category_name ORDER BY net DESC`, a);
      return out('Food sales by category', [{ columns: [col('name', 'Category'), col('items', 'Items', { num: true }), col('qty', 'Quantity', { num: true }), money('net', 'Amount')], rows, total: true }]);
    }
    case 'modifiers': {
      const rows = await q(`SELECT MAX(IFNULL(mo.name, '')) name, COUNT(*) n, SUM(m.modifier_price) net FROM tbl_sales_details_modifiers m JOIN tbl_sales s ON s.id = m.sales_id
        LEFT JOIN tbl_modifiers mo ON mo.id = m.modifier_id WHERE ${W} GROUP BY m.modifier_id ORDER BY net DESC`, a);
      return out('Modifier sales', [{ columns: [col('name', 'Modifier'), col('n', 'Times', { num: true }), money('net', 'Amount')], rows, total: true }]);
    }
    case 'cashier': case 'waiter': {
      const by = kind === 'cashier' ? 's.user_id' : 's.waiter_id';
      const rows = await q(`SELECT ${by} k, MAX(u.full_name) name, COUNT(*) n, SUM(s.sub_total) sub_total, SUM(s.total_discount_amount) discount, SUM(s.vat) vat, SUM(${TIPS}) tips,
        SUM(s.total_payable) total, SUM(s.due_amount) due FROM tbl_sales s LEFT JOIN tbl_users u ON u.id = ${by} WHERE ${W} GROUP BY ${by} ORDER BY total DESC`, a);
      const pays = await payments(by);
      const methods = [...new Set(pays.map((p) => p.name))];
      for (const r of rows) { if (!r.name) r.name = r.k ? '#' + r.k : '(none)'; for (const m of methods) r['pm_' + m] = pays.filter((p) => String(p.k) === String(r.k) && p.name === m).reduce((x, p) => x + n(p.amount), 0); }
      return out(kind === 'cashier' ? 'Sales by cashier' : 'Sales by waiter', [{ columns: [col('name', kind === 'cashier' ? 'Sold by' : 'Waiter'), col('n', 'Sales', { num: true }), money('discount', 'Discount'),
        money('vat', 'Tax'), money('tips', 'Tips'), money('total', 'Total'), money('due', 'Due'), ...methods.map((m) => money('pm_' + m, m))], rows, total: true }], cardsOf(await totalsRow()));
    }
    case 'payments': {
      const rows = await payments();
      return out('Payment methods', [{ columns: [col('name', 'Payment method'), col('n', 'Sales', { num: true }), money('amount', 'Amount')], rows, total: true }], cardsOf(await totalsRow()));
    }
    case 'ordertype': {
      const rows = await q(`SELECT s.order_type t, COUNT(*) n, SUM(s.total_payable) total FROM tbl_sales s WHERE ${W} GROUP BY s.order_type ORDER BY total DESC`, a);
      for (const r of rows) r.name = TYPES[r.t] || 'Other';
      return out('Sales by order type', [{ columns: [col('name', 'Order type'), col('n', 'Sales', { num: true }), money('total', 'Total')], rows, total: true }]);
    }
    case 'hourly': {
      const rows = await q(`SELECT ${HOUR} h, COUNT(*) n, SUM(s.total_payable) total FROM tbl_sales s WHERE ${W} GROUP BY ${HOUR} ORDER BY h`, a);
      for (const r of rows) r.name = String(r.h).padStart(2, '0') + ':00 - ' + String(r.h).padStart(2, '0') + ':59';
      return out('Sales by hour', [{ columns: [col('name', 'Hour'), col('n', 'Sales', { num: true }), money('total', 'Total')], rows, total: true }]);
    }
    case 'vat': {
      const rows = await q(`SELECT s.sale_no, s.date_time, s.total_payable total, s.vat FROM tbl_sales s WHERE ${W} AND IFNULL(s.vat,0) <> 0 ORDER BY s.date_time DESC LIMIT 5000`, a);
      const taxes = Object.entries(await taxesOf()).map(([name, amount]) => ({ name, amount }));
      return out('VAT / tax report', [{ title: 'By tax', columns: [col('name', 'Tax'), money('amount', 'Amount')], rows: taxes, total: true },
        { title: 'Sales with tax', columns: [col('date_time', 'Date & time'), col('sale_no', 'Order'), money('total', 'Total'), money('vat', 'Tax')], rows, total: true }]);
    }
    case 'tips': {
      const rows = await q(`SELECT s.sale_no, s.date_time, wu.full_name waiter, s.total_payable total, ${TIPS} tips FROM tbl_sales s LEFT JOIN tbl_users wu ON wu.id = s.waiter_id
        WHERE ${W} AND ${TIPS} <> 0 ORDER BY s.date_time DESC LIMIT 5000`, a);
      return out('Tips report', [{ columns: [col('date_time', 'Date & time'), col('sale_no', 'Order'), col('waiter', 'Waiter'), money('total', 'Total'), money('tips', 'Tips')], rows, total: true }]);
    }
    case 'charges': {
      const rows = await q(`SELECT s.sale_no, s.date_time, s.charge_type, s.delivery_charge rate, ${CHARGE} charge, s.total_payable total FROM tbl_sales s WHERE ${W} AND ${CHARGE} <> 0 ORDER BY s.date_time DESC LIMIT 5000`, a);
      for (const r of rows) r.kind = r.charge_type === 'delivery' ? 'Delivery charge' : 'Service charge';
      return out('Service / delivery charge report', [{ columns: [col('date_time', 'Date & time'), col('sale_no', 'Order'), col('kind', 'Charge'), col('rate', 'Rate'), money('charge', 'Amount'), money('total', 'Sale total')], rows, total: true }]);
    }
    case 'customers': case 'due': {
      const rows = await q(`SELECT s.customer_id k, MAX(cu.name) name, MAX(cu.phone) phone, COUNT(*) n, SUM(s.total_payable) total, SUM(s.paid_amount) paid, SUM(s.due_amount) due
        FROM tbl_sales s LEFT JOIN tbl_customers cu ON cu.id = s.customer_id WHERE ${W}${kind === 'due' ? ' AND IFNULL(s.due_amount,0) > 0' : ''} GROUP BY s.customer_id ORDER BY ${kind === 'due' ? 'due' : 'total'} DESC`, a);
      for (const r of rows) if (!r.name) r.name = String(r.k) === '1' ? 'Walk-in Customer' : '#' + r.k;
      return out(kind === 'due' ? 'Customer due report' : 'Sales by customer', [{ columns: [col('name', 'Customer'), col('phone', 'Phone'), col('n', 'Sales', { num: true }), money('total', 'Total'), money('paid', 'Paid'), money('due', 'Due')], rows, total: true }]);
    }
    case 'discounts': {
      const rows = await q(`SELECT s.sale_no, s.date_time, u.full_name cashier, s.sub_total, s.total_item_discount_amount item_discount, s.sub_total_discount_amount bill_discount, s.total_discount_amount discount, s.total_payable total
        FROM tbl_sales s LEFT JOIN tbl_users u ON u.id = s.user_id WHERE ${W} AND IFNULL(s.total_discount_amount,0) <> 0 ORDER BY s.date_time DESC LIMIT 5000`, a);
      return out('Discount report', [{ columns: [col('date_time', 'Date & time'), col('sale_no', 'Order'), col('cashier', 'Sold by'), money('sub_total', 'Sub total'), money('item_discount', 'Item discount'), money('bill_discount', 'Bill discount'), money('discount', 'Total discount'), money('total', 'Total')], rows, total: true }]);
    }
    case 'register': {
      if (!(await has('tbl_register'))) return { ok: false, error: 'The register report needs the backup server (registers are opened on the website).' };
      const rw = []; const ra = [];
      if (f.outletId) { rw.push('r.outlet_id = ?'); ra.push(n(f.outletId)); }
      if (f.userId) { rw.push('r.user_id = ?'); ra.push(n(f.userId)); }
      if (f.from) { rw.push('r.opening_balance_date_time >= ?'); ra.push(f.from); }
      if (f.to) { rw.push('r.opening_balance_date_time <= ?'); ra.push(f.to); }
      const rows = await q(`SELECT r.*, u.full_name cashier FROM tbl_register r LEFT JOIN tbl_users u ON u.id = r.user_id ${rw.length ? 'WHERE ' + rw.join(' AND ') : ''} ORDER BY r.id DESC LIMIT 1000`, ra);
      for (const r of rows) {
        r.status = Number(r.register_status) === 2 ? 'Closed' : 'Open';
        // the till's own count of sales in this shift (same as the website: this person, from opening time)
        const sw = ["s.del_status='Live'", 's.order_status=3', 's.user_id = ?', 's.date_time >= ?']; const sa = [r.user_id, r.opening_balance_date_time];
        if (r.closing_balance_date_time && r.status === 'Closed') { sw.push('s.date_time <= ?'); sa.push(r.closing_balance_date_time); }
        if (r.outlet_id) { sw.push('s.outlet_id = ?'); sa.push(r.outlet_id); }
        const s = (await q(`SELECT COUNT(*) n, SUM(s.total_payable) total FROM tbl_sales s WHERE ${sw.join(' AND ')}`, sa))[0] || {};
        r.n = n(s.n); r.sales = n(s.total);
        let pm = ''; try { const o = JSON.parse(r.payment_methods_sale || 'null'); if (o && typeof o === 'object') pm = Object.entries(o).map(([k, v]) => k + ': ' + (typeof v === 'object' ? JSON.stringify(v) : v)).join(', '); } catch { pm = String(r.payment_methods_sale || ''); }
        r.methods = pm;
      }
      return out('Register report', [{ columns: [col('cashier', 'Cashier'), col('opening_balance_date_time', 'Opened'), col('closing_balance_date_time', 'Closed'), col('status', 'Status'),
        money('opening_balance', 'Opening balance'), col('n', 'Sales', { num: true }), money('sales', 'Sales total'), money('sale_paid_amount', 'Paid (website)'), money('closing_balance', 'Closing balance'), col('methods', 'Payment methods')], rows, total: true }]);
    }
    case 'expenses': case 'purchases': case 'wastes': {
      const table = { expenses: 'tbl_expenses', purchases: 'tbl_purchase', wastes: 'tbl_wastes' }[kind];
      if (!(await has(table))) return { ok: false, error: 'This report needs the backup server (it reads ' + table + ' from the website database).' };
      const ew = ["t.del_status='Live'"]; const ea = [];
      if (f.outletId) { ew.push('t.outlet_id = ?'); ea.push(n(f.outletId)); }
      if (f.from) { ew.push('t.date >= ?'); ea.push(String(f.from).slice(0, 10)); }
      if (f.to) { ew.push('t.date <= ?'); ea.push(String(f.to).slice(0, 10)); }
      const rows = await q(`SELECT t.* FROM ${table} t WHERE ${ew.join(' AND ')} ORDER BY t.date DESC, t.id DESC LIMIT 5000`, ea);
      const hide = /^(id|user_id|company_id|outlet_id|del_status|.*_id)$/;
      const keys = rows.length ? Object.keys(rows[0]).filter((k) => !hide.test(k) || k === 'reference_no') : [];
      const isMoney = (k) => /amount|total|paid|due|loss|cost|price/i.test(k);
      return out({ expenses: 'Expense report', purchases: 'Purchase report', wastes: 'Waste report' }[kind], [{ columns: keys.map((k) => (isMoney(k) ? money(k, k.replace(/_/g, ' ')) : col(k, k.replace(/_/g, ' ')))), rows, total: true }]);
    }
    default: return { ok: false, error: 'Unknown report' };
  }
}

module.exports = { run, LIST };
