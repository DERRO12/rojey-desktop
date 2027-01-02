// Backup server: a second copy of every paid sale, written straight into a MySQL/MariaDB database
// (the backup of the website's database on the VPS), through an SSH tunnel.
// The rows are the same ones the website's Sale/push_online writes, so the website's own reports
// and this app's reports read them the same way. The website upload is not touched by any of this.
const net = require('net');

let mysql = null; let SshClient = null;
function libs() {
  if (!mysql) mysql = require('mysql2/promise');
  if (!SshClient) SshClient = require('ssh2').Client;
}

const pad = (n) => String(n).padStart(2, '0');
function now() { const d = new Date(); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`; }
function dt(v) {
  // date('Y-m-d H:i:s', strtotime(v)) for the formats the app writes
  const s = String(v || '').trim();
  if (/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}(:\d{2})?$/.test(s)) return s.length === 16 ? s + ':00' : s;
  const d = new Date(s); if (isNaN(d)) return now();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}
const t = (v) => (v == null ? '' : String(v).trim());   // trim_checker

class Backup {
  constructor(log) {
    this.log = log || (() => {});
    this.cfg = null; this.ssh = null; this.conn = null; this.connecting = null; this.cols = new Map();
  }

  configure(cfg) {
    const key = JSON.stringify(cfg || {});
    if (key !== this.cfgKey) { this.cfgKey = key; this.cfg = cfg; this.close(); }
  }

  enabled() { return !!(this.cfg && this.cfg.enabled && this.cfg.dbName && this.cfg.dbUser); }

  close() {
    const c = this.conn; const s = this.ssh;
    this.conn = null; this.ssh = null; this.connecting = null; this.cols.clear();
    if (c) c.end().catch(() => {}); if (s) try { s.end(); } catch { /* */ }
  }

  // one connection, made again whenever it breaks
  // All writes use one connection, so one finishes (or rolls back) before the next begins.
  inTurn(fn) {
    const before = this.turn || Promise.resolve();
    const run = (async () => {
      let t; const stuck = new Promise((r) => { t = setTimeout(() => r('stuck'), 90000); });
      if ((await Promise.race([before, stuck])) === 'stuck') this.close();      // the broken connection undoes its half-written sale
      clearTimeout(t);
      return fn();
    })();
    this.turn = run.catch(() => {});
    return run;
  }
  async db() {
    if (this.conn) return this.conn;
    if (!this.connecting) this.connecting = this.open(this.cfg).then((r) => { this.conn = r.conn; this.ssh = r.ssh; return r.conn; }).finally(() => { this.connecting = null; });
    return this.connecting;
  }

  async open(cfg, timeout = 15000) {
    libs();
    let ssh = null; let stream;
    const dbHost = cfg.dbHost || '127.0.0.1'; const dbPort = Number(cfg.dbPort) || 3306;
    if (cfg.sshHost) {
      ssh = new SshClient();
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => { reject(new Error('SSH did not answer')); try { ssh.end(); } catch { /* */ } }, timeout);
        ssh.once('ready', () => { clearTimeout(timer); resolve(); });
        ssh.once('error', (e) => { clearTimeout(timer); reject(new Error('SSH: ' + (e.level === 'client-authentication' ? 'wrong tunnel user or password' : e.message))); });
        ssh.connect({ host: cfg.sshHost, port: Number(cfg.sshPort) || 10087, username: cfg.sshUser, password: cfg.sshPassword, readyTimeout: timeout, keepaliveInterval: 20000, keepaliveCountMax: 3 });
      });
      ssh.on('error', (e) => { this.log('backup SSH: ' + e.message); if (this.ssh === ssh) this.close(); });
      ssh.on('close', () => { if (this.ssh === ssh) this.close(); });
      stream = await new Promise((resolve, reject) => ssh.forwardOut('127.0.0.1', 0, dbHost, dbPort, (e, s) => (e ? reject(new Error('SSH tunnel to the database refused: ' + e.message)) : resolve(s))));
    }
    const opts = { user: cfg.dbUser, password: cfg.dbPassword || '', database: cfg.dbName, connectTimeout: timeout, dateStrings: true, supportBigNumbers: true, charset: 'utf8mb4', multipleStatements: false };
    if (stream) opts.stream = stream; else { opts.host = dbHost; opts.port = dbPort; }
    let conn;
    try { conn = await mysql.createConnection(opts); } catch (e) { if (ssh) try { ssh.end(); } catch { /* */ } throw new Error('Database: ' + (e.code === 'ER_ACCESS_DENIED_ERROR' ? 'wrong database user or password' : e.code === 'ER_BAD_DB_ERROR' ? 'no database called ' + cfg.dbName : e.message)); }
    // MariaDB dumps loaded into MySQL 8: allow the zero dates and loose values the website writes
    await conn.query("SET SESSION sql_mode = ''");
    conn.on('error', (e) => { this.log('backup database: ' + e.message); if (this.conn === conn) this.close(); });
    return { conn, ssh };
  }

  async test(cfg) {
    let r;
    try {
      r = await this.open(cfg);
      const [[v]] = await r.conn.query('SELECT VERSION() v');
      const [tables] = await r.conn.query('SELECT TABLE_NAME n FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE()');
      const names = new Set(tables.map((x) => x.n));
      const need = ['tbl_sales', 'tbl_sales_details', 'tbl_sale_payments'];
      const nice = ['tbl_users', 'tbl_food_menus', 'tbl_payment_methods', 'tbl_sales_details_modifiers', 'tbl_orders_table', 'tbl_sale_consumptions'];
      const missing = need.filter((n) => !names.has(n));
      const missingOther = nice.filter((n) => !names.has(n));
      let sales = null;
      if (names.has('tbl_sales')) { const [[c]] = await r.conn.query('SELECT COUNT(*) n FROM tbl_sales'); sales = Number(c.n); }
      return { ok: !missing.length, version: v.v, tables: names.size, sales, missing, missingOther, error: missing.length ? 'The database has no ' + missing.join(', ') + ' table. Load the website database (arua) into it first.' : '' };
    } catch (e) {
      return { ok: false, error: e.message };
    } finally { if (r) { r.conn.end().catch(() => {}); if (r.ssh) try { r.ssh.end(); } catch { /* */ } } }
  }

  async columns(conn, table) {
    if (this.cols.has(table)) return this.cols.get(table);
    const [rows] = await conn.query('SELECT COLUMN_NAME c FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = ?', [table]);
    const set = rows.length ? new Set(rows.map((r) => r.c)) : null;
    this.cols.set(table, set);
    return set;
  }

  // insert only the columns the table really has (the backup may come from an older or newer website)
  async insert(conn, table, row) {
    const cols = await this.columns(conn, table);
    if (!cols) return null;
    const keys = Object.keys(row).filter((k) => cols.has(k) && row[k] !== undefined);
    if (!keys.length) return null;
    const [r] = await conn.query(`INSERT INTO \`${table}\` (${keys.map((k) => '`' + k + '`').join(',')}) VALUES (${keys.map(() => '?').join(',')})`, keys.map((k) => row[k]));
    return r.insertId;
  }

  async update(conn, table, row, where, args) {
    const cols = await this.columns(conn, table);
    if (!cols) return;
    const keys = Object.keys(row).filter((k) => cols.has(k) && row[k] !== undefined);
    if (!keys.length) return;
    await conn.query(`UPDATE \`${table}\` SET ${keys.map((k) => '`' + k + '`=?').join(',')} WHERE ${where}`, [...keys.map((k) => row[k]), ...args]);
  }

  async del(conn, table, where, args) {
    if (!(await this.columns(conn, table))) return;
    await conn.query(`DELETE FROM \`${table}\` WHERE ${where}`, args);
  }

  async one(conn, table, sql, args) {
    if (!(await this.columns(conn, table))) return null;
    const [rows] = await conn.query(sql, args);
    return rows[0] || null;
  }

  async all(conn, table, sql, args) {
    if (!(await this.columns(conn, table))) return [];
    const [rows] = await conn.query(sql, args);
    return rows;
  }

  // Sale/push_online, step by step, as the seller (meta.user_id) at this outlet.
  // meta: { user_id, designation, outlet_id, company_id, counter_id, pre_or_post_payment }
  pushSale(orderJson, meta) { return this.inTurn(() => this._pushSale(orderJson, meta)); }
  async _pushSale(orderJson, meta) {
    const o = typeof orderJson === 'string' ? JSON.parse(orderJson) : orderJson;
    const conn = await this.db();
    const saleNo = o.sale_no;
    await conn.beginTransaction();
    try {
      // the same lookup as the website (getSaleDetailsBySaleNo): number, Live, this company and outlet
      const scope = (tb) => "sale_no=? AND del_status='Live'" + (meta.company_id ? ' AND (company_id=? OR company_id IS NULL)' : '') + (meta.outlet_id ? ' AND (outlet_id=? OR outlet_id IS NULL)' : '');
      const sargs = [saleNo, ...(meta.company_id ? [meta.company_id] : []), ...(meta.outlet_id ? [meta.outlet_id] : [])];
      const existing = await this.one(conn, 'tbl_sales', `SELECT id FROM tbl_sales WHERE ${scope()} ORDER BY id DESC LIMIT 1`, sargs);
      const kitchen = await this.one(conn, 'tbl_kitchen_sales', `SELECT id FROM tbl_kitchen_sales WHERE ${scope()} ORDER BY id DESC LIMIT 1`, sargs).catch(() => null);
      let vat = 0; for (const v of o.sale_vat_objects || []) vat += Number(v.tax_field_amount) || 0;
      const data = {
        self_order_content: JSON.stringify(o), customer_id: t(o.customer_id), counter_id: t(o.counter_id || meta.counter_id), delivery_partner_id: t(o.delivery_partner_id),
        total_items: t(o.total_items_in_cart), sub_total: t(o.sub_total), charge_type: t(o.charge_type), previous_due_tmp: t(o.previous_due_tmp),
        total_payable: t(o.total_payable), total_item_discount_amount: t(o.total_item_discount_amount), sub_total_with_discount: t(o.sub_total_with_discount),
        sub_total_discount_amount: t(o.sub_total_discount_amount), total_discount_amount: t(o.total_discount_amount), tips_amount: t(o.tips_amount),
        tips_amount_actual_charge: t(o.tips_amount_actual_charge), delivery_charge: t(o.delivery_charge), delivery_charge_actual_charge: t(o.delivery_charge_actual_charge),
        sub_total_discount_value: t(o.sub_total_discount_value), sub_total_discount_type: t(o.sub_total_discount_type), given_amount: t(o.hidden_given_amount),
        change_amount: t(o.hidden_change_amount), token_number: t(o.token_number), random_code: t(o.random_code || ''),
        user_id: meta.user_id, waiter_id: String(meta.designation || '') === 'Waiter' ? meta.user_id : t(o.waiter_id),
        outlet_id: meta.outlet_id, company_id: meta.company_id,
        sale_date: t(o.open_invoice_date_hidden) || dt(o.date_time).slice(0, 10), date_time: dt(o.date_time), order_time: dt(o.date_time),
        paid_date_time: dt(o.paid_date_time || o.date_time), order_status: 3, orders_table_text: o.orders_table_text || '',
        payment_method_id: t(o.payment_method_type), paid_amount: t(o.paid_amount), due_amount: t(o.due_amount), zatca_value: t(o.zatca_invoice_value),
        vat, sale_vat_objects: JSON.stringify(o.sale_vat_objects || []), order_type: t(o.order_type), del_status: 'Live',
      };
      let salesId;
      if (existing) {
        salesId = existing.id;
        await this.update(conn, 'tbl_sales', { ...data, modified: 'Yes' }, 'id=?', [salesId]);
        for (const [tb, col] of [['tbl_sales_details', 'sales_id'], ['tbl_sales_details_modifiers', 'sales_id'], ['tbl_sale_consumptions', 'sale_id'], ['tbl_sale_consumptions_of_menus', 'sales_id'], ['tbl_sale_consumptions_of_modifiers_of_menus', 'sales_id'], ['tbl_sale_payments', 'sale_id'], ['tbl_orders_table', 'sale_id']]) await this.del(conn, tb, col + '=?', [salesId]);
      } else {
        salesId = await this.insert(conn, 'tbl_sales', { ...data, sale_no: saleNo });
      }
      for (const tb of o.orders_table || []) {
        await this.insert(conn, 'tbl_orders_table', { persons: tb.persons, booking_time: now(), sale_id: salesId, sale_no: saleNo, outlet_id: meta.outlet_id, table_id: tb.table_id, del_status: 'Live' });
      }
      const consumptionId = await this.insert(conn, 'tbl_sale_consumptions', { sale_id: salesId, user_id: meta.user_id, outlet_id: meta.outlet_id, del_status: 'Live' });
      const loyaltyCol = (await this.columns(conn, 'tbl_food_menus') || new Set()).has('loyalty_point');
      for (const it of o.items || []) {
        const fm = await this.one(conn, 'tbl_food_menus', 'SELECT * FROM tbl_food_menus WHERE id=?', [it.food_menu_id]);
        let menuName = t(it.menu_name);
        if (fm) {
          const parent = fm.parent_id ? await this.one(conn, 'tbl_food_menus', 'SELECT name FROM tbl_food_menus WHERE id=?', [fm.parent_id]) : null;
          menuName = parent ? parent.name + (fm.name ? ' ' + fm.name : '') : (fm.name || menuName);
        }
        const qty = Number(it.qty) || 0;
        const pq = it.p_qty && it.p_qty !== 'undefined' ? Number(it.p_qty) || 0 : 0;
        const row = {
          food_menu_id: it.food_menu_id, menu_name: menuName, qty: it.qty, tmp_qty: Math.max(0, qty - pq),
          menu_price_without_discount: it.menu_price_without_discount, menu_price_with_discount: it.menu_price_with_discount,
          menu_combo_items: it.menu_combo_items && it.menu_combo_items !== 'undefined' ? it.menu_combo_items : '', is_free_item: it.is_free,
          menu_unit_price: it.menu_unit_price, menu_taxes: JSON.stringify(it.item_vat == null ? [] : it.item_vat), menu_discount_value: it.menu_discount_value,
          discount_type: it.discount_type, menu_note: it.item_note || '', discount_reason: it.discount_reason || '', discount_amount: it.item_discount_amount,
          item_type: fm && fm.bar_item === 'Bar No' ? 'Kitchen Item' : fm ? 'Bar Item' : (it.item_type || 'Kitchen Item'),
          cooking_status: it.item_cooking_status || null, cooking_start_time: '0000-00-00 00:00:00', cooking_done_time: '0000-00-00 00:00:00',
          previous_id: it.item_previous_id || 0, sales_id: salesId, user_id: meta.user_id, outlet_id: meta.outlet_id, del_status: 'Live',
        };
        if (String(o.customer_id) !== '1') row.loyalty_point_earn = loyaltyCol && fm ? qty * (Number(fm.loyalty_point) || 0) : 0;
        const detailId = await this.insert(conn, 'tbl_sales_details', row);
        if (!it.item_previous_id && detailId) await this.update(conn, 'tbl_sales_details', { previous_id: detailId }, 'id=?', [detailId]);
        // stock used by this item (same rules as the website)
        const cons = (x) => this.insert(conn, 'tbl_sale_consumptions_of_menus', { ...x, sale_consumption_id: consumptionId, sales_id: salesId, food_menu_id: it.food_menu_id, user_id: meta.outlet_id, outlet_id: meta.outlet_id, del_status: 'Live' });
        if (fm && Number(fm.product_type) === 1) {
          for (const g of await this.all(conn, 'tbl_food_menus_ingredients', 'SELECT * FROM tbl_food_menus_ingredients WHERE food_menu_id=?', [it.food_menu_id])) await cons({ ingredient_id: g.ingredient_id, consumption: qty * (Number(g.consumption) || 0), cost: g.cost });
        } else if (fm && Number(fm.product_type) === 3) {
          for (const g of await this.all(conn, 'tbl_ingredients', 'SELECT * FROM tbl_ingredients WHERE food_id=?', [it.food_menu_id])) await cons({ ingredient_id: g.id, consumption: qty, cost: g.consumption_unit_cost });
        } else if (fm) {
          for (const c of await this.all(conn, 'tbl_combo_food_menus', "SELECT * FROM tbl_combo_food_menus WHERE food_menu_id=? AND del_status='Live'", [it.food_menu_id])) {
            for (const g of await this.all(conn, 'tbl_food_menus_ingredients', 'SELECT * FROM tbl_food_menus_ingredients WHERE food_menu_id=?', [c.added_food_menu_id])) {
              const q = qty * (Number(c.quantity) || 0);
              await cons({ ingredient_id: g.ingredient_id, consumption: q * (Number(g.consumption) || 0), cost: (Number(g.cost) || 0) * q });
            }
          }
        }
        const modIds = t(it.modifiers_id) ? t(it.modifiers_id).split(',') : [];
        const modPrices = t(it.modifiers_price).split(',');
        const modVat = t(it.modifier_vat) ? t(it.modifier_vat).split('|||') : [];
        for (let i = 0; i < modIds.length; i++) {
          await this.insert(conn, 'tbl_sales_details_modifiers', { modifier_id: modIds[i], modifier_price: modPrices[i] || 0, food_menu_id: it.food_menu_id, sales_id: salesId, sales_details_id: detailId, menu_taxes: modVat[i] || '', user_id: meta.user_id, outlet_id: meta.outlet_id, customer_id: o.customer_id });
          for (const g of await this.all(conn, 'tbl_modifier_ingredients', 'SELECT * FROM tbl_modifier_ingredients WHERE modifier_id=?', [modIds[i]])) {
            await this.insert(conn, 'tbl_sale_consumptions_of_modifiers_of_menus', { ingredient_id: g.ingredient_id, consumption: qty * (Number(g.consumption) || 0), sale_consumption_id: consumptionId, sales_id: salesId, food_menu_id: it.food_menu_id, user_id: meta.user_id, outlet_id: meta.outlet_id, del_status: 'Live' });
          }
        }
      }
      // payments
      let pays = [];
      try { pays = JSON.parse(JSON.parse(o.payment_object || '""') || '[]'); } catch { try { pays = JSON.parse(o.payment_object || '[]'); } catch { pays = []; } }
      const seen = new Set();
      for (const p of pays) {
        if (seen.has(String(p.payment_id))) continue; seen.add(String(p.payment_id));
        await this.insert(conn, 'tbl_sale_payments', { payment_id: p.payment_id, payment_name: p.payment_name, usage_point: Number(p.payment_id) === 5 ? p.usage_point : undefined, amount: p.amount, date_time: dt(o.date_time), sale_id: salesId, counter_id: meta.counter_id || t(o.counter_id), user_id: meta.user_id, outlet_id: meta.outlet_id, del_status: 'Live' });
        if (Number(p.payment_id) === 5) await this.update(conn, 'tbl_sales_details', { loyalty_point_earn: 0 }, 'sales_id=?', [salesId]);
      }
      // a running order of this number on the kitchen screen is finished
      if (kitchen) {
        if (Number(meta.pre_or_post_payment) === 1) {
          await this.del(conn, 'tbl_kitchen_sales_details', 'sales_id=?', [kitchen.id]);
          await this.del(conn, 'tbl_kitchen_sales_details_modifiers', 'sales_id=?', [kitchen.id]);
          await this.del(conn, 'tbl_kitchen_sales', 'id=?', [kitchen.id]);
        } else await this.update(conn, 'tbl_kitchen_sales', { is_invoice: '1' }, 'id=?', [kitchen.id]);
      }
      await conn.commit();
      return { ok: true, id: salesId, updated: !!existing };
    } catch (e) {
      await conn.rollback().catch(() => {});
      throw e;
    }
  }

  // A running order (placed, changed, KOT or bill printed, not paid yet): kept in tbl_kitchen_sales like the
  // website's own POS keeps it, so the backup shows every order the moment it changes.
  pushRunning(orderJson, meta) { return this.inTurn(() => this._pushRunning(orderJson, meta)); }
  async _pushRunning(orderJson, meta) {
    const o = typeof orderJson === 'string' ? JSON.parse(orderJson) : orderJson;
    const conn = await this.db();
    if (!(await this.columns(conn, 'tbl_kitchen_sales'))) return { ok: true, skipped: true };
    await conn.beginTransaction();
    try {
      const ex = await this.one(conn, 'tbl_kitchen_sales', "SELECT id FROM tbl_kitchen_sales WHERE sale_no=? AND del_status='Live'" + (meta.outlet_id ? ' AND (outlet_id=? OR outlet_id IS NULL)' : '') + ' ORDER BY id DESC LIMIT 1', [o.sale_no, ...(meta.outlet_id ? [meta.outlet_id] : [])]);
      const data = {
        customer_id: t(o.customer_id), sale_no: o.sale_no, total_items: t(o.total_items_in_cart), sub_total: t(o.sub_total), paid_amount: 0, due_amount: 0, vat: t(o.total_vat),
        total_payable: t(o.total_payable), total_item_discount_amount: t(o.total_item_discount_amount), sub_total_with_discount: t(o.sub_total_with_discount),
        sub_total_discount_amount: t(o.sub_total_discount_amount), total_discount_amount: t(o.total_discount_amount), charge_type: t(o.charge_type), delivery_charge: t(o.delivery_charge),
        tips_amount: t(o.tips_amount), sub_total_discount_value: t(o.sub_total_discount_value), sub_total_discount_type: t(o.sub_total_discount_type), sale_date: t(o.sale_date) || dt(o.date_time).slice(0, 10),
        date_time: dt(o.date_time), order_time: dt(o.date_time).slice(11), user_id: meta.user_id, waiter_id: t(o.waiter_id) || 0, outlet_id: meta.outlet_id, company_id: meta.company_id,
        order_status: 1, order_type: t(o.order_type), del_status: 'Live', counter_id: t(o.counter_id || meta.counter_id) || 0, sale_vat_objects: JSON.stringify(o.sale_vat_objects || []),
        random_code: t(o.random_code), orders_table_text: o.orders_table_text || '', self_order_content: JSON.stringify(o), token_number: t(o.token_number), table_id: t(o.table_id) || null, is_invoice: 0,
      };
      let id;
      if (ex) { id = ex.id; await this.update(conn, 'tbl_kitchen_sales', { ...data, modified: 'Yes' }, 'id=?', [id]); }
      else id = await this.insert(conn, 'tbl_kitchen_sales', data);
      await this.del(conn, 'tbl_kitchen_sales_details', 'sales_id=?', [id]);
      await this.del(conn, 'tbl_kitchen_sales_details_modifiers', 'sales_id=?', [id]);
      for (const it of o.items || []) {
        const did = await this.insert(conn, 'tbl_kitchen_sales_details', {
          food_menu_id: it.food_menu_id, menu_name: it.menu_name, qty: it.qty, tmp_qty: it.qty, menu_price_without_discount: it.menu_price_without_discount, menu_price_with_discount: it.menu_price_with_discount,
          menu_unit_price: it.menu_unit_price, menu_taxes: JSON.stringify(it.item_vat == null ? [] : it.item_vat), menu_discount_value: it.menu_discount_value, discount_type: it.discount_type,
          menu_note: it.item_note || '', discount_amount: it.item_discount_amount, item_type: it.item_type || '', cooking_status: '', previous_id: 0, sales_id: id, user_id: meta.user_id,
          outlet_id: meta.outlet_id, del_status: 'Live', is_free_item: it.is_free || 0, kitchen_id: it.kitchen_id || null,
        });
        const ids = t(it.modifiers_id) ? t(it.modifiers_id).split(',') : []; const pr = t(it.modifiers_price).split(',');
        for (let i = 0; i < ids.length; i++) await this.insert(conn, 'tbl_kitchen_sales_details_modifiers', { modifier_id: ids[i], modifier_price: pr[i] || 0, food_menu_id: it.food_menu_id, sales_id: id, sales_details_id: did, user_id: meta.user_id, outlet_id: meta.outlet_id, customer_id: o.customer_id });
      }
      await conn.commit();
      return { ok: true, id };
    } catch (e) { await conn.rollback().catch(() => {}); throw e; }
  }

  // a running order cancelled (or fully split) on the till
  cancelRunning(saleNo, meta) { return this.inTurn(() => this._cancelRunning(saleNo, meta)); }
  async _cancelRunning(saleNo, meta) {
    const conn = await this.db();
    if (!(await this.columns(conn, 'tbl_kitchen_sales'))) return { ok: true, skipped: true };
    await this.update(conn, 'tbl_kitchen_sales', { del_status: 'Deleted' }, "sale_no=? AND del_status='Live' AND order_status=1" + (meta.outlet_id ? ' AND (outlet_id=? OR outlet_id IS NULL)' : ''), [saleNo, ...(meta.outlet_id ? [meta.outlet_id] : [])]);
    return { ok: true };
  }

  // A finished sale an admin deleted: marked deleted (every report counts only Live rows), so it can still be looked up.
  deleteSale(saleNo, meta) { return this.inTurn(() => this._deleteSale(saleNo, meta)); }
  async _deleteSale(saleNo, meta) {
    const conn = await this.db();
    const scope = "sale_no=? AND del_status='Live'" + (meta.outlet_id ? ' AND (outlet_id=? OR outlet_id IS NULL)' : '');
    const args = [saleNo, ...(meta.outlet_id ? [meta.outlet_id] : [])];
    await conn.beginTransaction();
    try {
      const rows = await this.all(conn, 'tbl_sales', `SELECT id FROM tbl_sales WHERE ${scope}`, args);
      for (const { id } of rows) {
        for (const [tb, col] of [['tbl_sales_details', 'sales_id'], ['tbl_sale_payments', 'sale_id'], ['tbl_orders_table', 'sale_id'], ['tbl_sale_consumptions', 'sale_id'], ['tbl_sale_consumptions_of_menus', 'sales_id'], ['tbl_sale_consumptions_of_modifiers_of_menus', 'sales_id']]) {
          if (((await this.columns(conn, tb)) || new Set()).has('del_status')) await conn.query(`UPDATE \`${tb}\` SET del_status='Deleted' WHERE ${col}=?`, [id]);
        }
        await conn.query("UPDATE tbl_sales SET del_status='Deleted' WHERE id=?", [id]);
      }
      if (await this.columns(conn, 'tbl_kitchen_sales')) await conn.query(`UPDATE tbl_kitchen_sales SET del_status='Deleted' WHERE ${scope}`, args);
      await conn.commit();
      return { removed: rows.length };
    } catch (e) { await conn.rollback().catch(() => {}); throw e; }
  }
  // which of these sales an admin deleted (and nobody has live)
  async deletedOnes(saleNos) {
    const rows = await this.query('tbl_sales', "SELECT sale_no, MAX(del_status='Live') live, MAX(del_status='Deleted') gone FROM tbl_sales WHERE sale_no IN (?) GROUP BY sale_no", [saleNos]);
    return rows.filter((r) => !Number(r.live) && Number(r.gone)).map((r) => r.sale_no);
  }

  async has(table) { const conn = await this.db(); return !!(await this.columns(conn, table)); }

  // ------------------------------------------------------------------ reports (read only)
  async query(table, sql, args) {
    const conn = await this.db();
    if (table && !(await this.columns(conn, table))) return [];
    const [rows] = await conn.query(sql, args);
    return rows;
  }

  // Paid sales (order_status 3, Live), the way the website's reports count them.
  // f: { from, to: 'YYYY-MM-DD HH:MM:SS', userId, waiterId, orderType, paymentId }
  async report(kind, f = {}) {
    const w = ["s.del_status='Live'", 's.order_status=3']; const a = [];
    if (f.outletId) { w.push('s.outlet_id = ?'); a.push(Number(f.outletId)); }
    if (f.from) { w.push('s.date_time >= ?'); a.push(f.from); }
    if (f.to) { w.push('s.date_time <= ?'); a.push(f.to); }
    if (f.userId) { w.push('s.user_id = ?'); a.push(Number(f.userId)); }
    if (f.waiterId) { w.push('s.waiter_id = ?'); a.push(Number(f.waiterId)); }
    if (f.orderType) { w.push('s.order_type = ?'); a.push(Number(f.orderType)); }
    if (f.paymentId) { w.push('s.id IN (SELECT sale_id FROM tbl_sale_payments WHERE payment_id = ?)'); a.push(Number(f.paymentId)); }
    const where = w.join(' AND ');
    if (kind === 'sales') {
      return this.query('tbl_sales', `SELECT s.id, s.sale_no, s.order_type, s.date_time, s.customer_id, s.user_id, s.waiter_id, s.sub_total, s.total_discount_amount, s.vat, s.total_payable,
        (SELECT GROUP_CONCAT(CONCAT(p.payment_name, ': ', p.amount) SEPARATOR ', ') FROM tbl_sale_payments p WHERE p.sale_id = s.id) payments
        FROM tbl_sales s WHERE ${where} ORDER BY s.date_time DESC, s.id DESC LIMIT 5000`, a);
    }
    if (kind === 'items') {
      return this.query('tbl_sales_details', `SELECT d.food_menu_id, MAX(d.menu_name) menu_name, SUM(d.qty) qty, SUM(d.menu_price_with_discount) amount
        FROM tbl_sales_details d JOIN tbl_sales s ON s.id = d.sales_id WHERE ${where} AND (d.del_status IS NULL OR d.del_status='Live') GROUP BY d.food_menu_id ORDER BY qty DESC`, a);
    }
    if (kind === 'summary' || kind === 'people') {
      const by = kind === 'people' ? 's.user_id' : "''";
      const totals = await this.query('tbl_sales', `SELECT ${by} k, COUNT(*) n, SUM(s.sub_total) sub_total, SUM(s.total_discount_amount) discount, SUM(s.vat) vat,
        SUM(s.delivery_charge) charge, SUM(s.tips_amount) tips, SUM(s.total_payable) total, SUM(s.due_amount) due FROM tbl_sales s WHERE ${where} GROUP BY k ORDER BY total DESC`, a);
      const pays = await this.query('tbl_sale_payments', `SELECT ${by} k, p.payment_id, MAX(p.payment_name) payment_name, SUM(p.amount) amount, COUNT(DISTINCT p.sale_id) n
        FROM tbl_sale_payments p JOIN tbl_sales s ON s.id = p.sale_id WHERE ${where} AND (p.del_status IS NULL OR p.del_status='Live') AND p.currency_type IS NULL GROUP BY k, p.payment_id ORDER BY amount DESC`, a);
      const types = kind === 'summary' ? await this.query('tbl_sales', `SELECT s.order_type, COUNT(*) n, SUM(s.total_payable) total FROM tbl_sales s WHERE ${where} GROUP BY s.order_type`, a) : [];
      if (kind !== 'summary') return { totals, pays, types };
      // the rest of the website's Z report: food and modifier sales, charges by type, taxes by name, refunds
      const foods = (await this.query('tbl_sales_details', `SELECT SUM(d.menu_price_without_discount) v FROM tbl_sales_details d JOIN tbl_sales s ON s.id = d.sales_id WHERE ${where} AND (d.del_status IS NULL OR d.del_status='Live')`, a))[0];
      const mods = (await this.query('tbl_sales_details_modifiers', `SELECT SUM(m.modifier_price) v FROM tbl_sales_details_modifiers m JOIN tbl_sales s ON s.id = m.sales_id WHERE ${where}`, a))[0];
      const charges = await this.query('tbl_sales', `SELECT s.charge_type, SUM(s.delivery_charge_actual_charge) v FROM tbl_sales s WHERE ${where} GROUP BY s.charge_type`, a);
      const tipsRow = (await this.query('tbl_sales', `SELECT SUM(s.tips_amount_actual_charge) v FROM tbl_sales s WHERE ${where}`, a))[0];
      const taxes = {};
      for (const r of await this.query('tbl_sales', `SELECT s.sale_vat_objects FROM tbl_sales s WHERE ${where}`, a)) {
        let list = []; try { list = JSON.parse(r.sale_vat_objects || '[]') || []; } catch { list = []; }
        for (const x of Array.isArray(list) ? list : []) { const v = Number(x.tax_field_amount) || 0; if (v) taxes[x.tax_field_type || 'Tax'] = (taxes[x.tax_field_type || 'Tax'] || 0) + v; }
      }
      const charge = (t) => Number((charges.find((c) => c.charge_type === t) || {}).v) || 0;
      const z = { foods: Number(foods && foods.v) || 0, modifiers: Number(mods && mods.v) || 0, service: charge('service'), delivery: charge('delivery'), tips: Number(tipsRow && tipsRow.v) || 0, taxes };
      return { totals, pays, types, z };
    }
    throw new Error('Unknown report');
  }
}

function isNetworkError(e) {
  return /SSH|ECONN|ETIMEDOUT|EHOSTUNREACH|ENOTFOUND|EPIPE|PROTOCOL_CONNECTION_LOST|closed|timeout|did not answer|Connection lost|socket/i.test(String((e && (e.code || '')) + ' ' + (e && e.message)));
}

module.exports = { Backup, isNetworkError, net };
