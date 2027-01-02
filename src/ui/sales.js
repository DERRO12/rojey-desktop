(function () {
  const { $, esc, toast, confirmBox } = RJ; const api = window.rojey; const C = window.RojeyCalc;
  let S = {};
  const p = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const hm = (d) => `${p(d.getHours())}:${p(d.getMinutes())}`;
  const okTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const TYPES = { 1: 'Dine In', 2: 'Take Away', 3: 'Delivery' };
  const LABEL = { pending: 'Waiting', synced: 'Uploaded', running: 'Running' };

  const money = (v) => C.num(v).toFixed(S.precision != null ? S.precision : 2);
  function range() {
    const ft = $('#ft').value.trim() || '00:00'; const tt = $('#tt').value.trim() || '23:59';
    if (!okTime(ft) || !okTime(tt)) { toast('Use 24-hour time like 08:00 or 21:30', 'error'); return null; }
    const f = {};
    if ($('#fd').value) f.from = $('#fd').value + ' ' + ft + ':00';
    if ($('#td').value) f.to = $('#td').value + ' ' + tt + ':59';
    if ($('#who').value) f.userId = Number($('#who').value);
    return f;
  }

  // only a user with the role Admin sees this (the website checks the role again)
  let canDelete = false;
  const delLink = (no, total, running) => (canDelete ? ` <a href="#" class="rj-del" data-del="${esc(no)}" data-total="${esc(total)}"${running ? ' data-running="1"' : ''}>Delete</a>` : '');
  async function askDelete(a) {
    const no = a.dataset.del; const t = C.money(C.num(a.dataset.total), S);
    const text = a.dataset.running ? `Delete the running order ${no} (${t}) on all tills and on the website? This cannot be undone.`
      : `Delete the finished sale ${no} (${t})? It is taken off this till, the other tills, the website and the backup, and out of every report. This cannot be undone.`;
    if (!(await confirmBox('Delete ' + no, text, 'Delete'))) return;
    const r = await api.call('sales:delete', no, C.num(a.dataset.total));
    if (!r || r.ok === false) toast((r && r.error) || 'Not deleted', 'error', 6000);
    else toast(r.online ? `${no} deleted` : `${no} deleted here. It is deleted on the website as soon as the internet is back.`, 'success', 5000);
    show(true);
  }
  function deletesLine(list) {
    return (list || []).length ? `<span class="rj-warn">Waiting to be deleted on the website: ${list.map((d) => esc(d.sale_no) + (d.error ? ' (' + esc(d.error) + ')' : '')).join(', ')}</span>` : '';
  }

  // every till's sales, as the website has them (and this till's sales not uploaded yet); refreshes by itself
  async function showWeb(quiet) {
    const f = range(); if (!f) return;
    const r = await api.call('sales:web', f);
    if (!r || r.ok === false || !Array.isArray(r.rows)) { if (!quiet) toast((r && r.error) || 'Could not load', 'error'); return; }
    const rows = r.rows; canDelete = !!r.canDelete;
    const total = rows.reduce((a, x) => a + C.num(x.total), 0);
    const per = new Map(); for (const x of rows) { const k = x.user || '-'; const v = per.get(k) || { n: 0, t: 0 }; v.n++; v.t += C.num(x.total); per.set(k, v); }
    $('#totals').innerHTML = `<span>Sales: <b>${rows.length}</b></span><span>Total: <b>${C.money(total, S)}</b></span><span>Updated: <b>${RJ.fmtTime(r.at)}</b></span>` + (r.error ? `<span class="rj-warn">${esc(r.error)}</span>` : '') + deletesLine(r.deletes);
    $('#bywho').innerHTML = [...per.entries()].sort((a, b) => b[1].t - a[1].t).map(([k, v]) => `<span>${esc(k)}: <b>${v.n}</b> · <b>${C.money(v.t, S)}</b></span>`).join('');
    $('#tbl').innerHTML = '<tr><th>Date &amp; time</th><th>Order</th><th>Type</th><th>Customer</th><th>Sold by</th><th>Payments</th><th class="r">Total</th><th>Where</th><th></th></tr>' +
      rows.map((x) => `<tr><td>${esc(x.date_time)}</td><td>${esc(x.sale_no)}</td><td>${esc(TYPES[x.type] || x.type || '')}</td><td>${esc(x.customer || '')}</td><td>${esc(x.user || '')}</td>
        <td>${esc(x.payments || '')}</td><td class="r">${money(x.total)}</td><td><span class="rj-badge ${x.where === 'Website' ? 'synced' : 'pending'}">${esc(x.where)}</span></td><td>${delLink(x.sale_no, x.total)}</td></tr>`).join('');
  }

  // reports from the backup server (every till, written there by this app)
  async function showBackup(quiet) {
    const f = range(); if (!f) return;
    if ($('#ot').value) f.orderType = Number($('#ot').value);
    if ($('#wt').value) f.waiterId = Number($('#wt').value);
    const kind = $('#rep').value;
    const r = await api.call('reports:backup', kind, f);
    $('#bywho').innerHTML = '';
    if (!r || r.ok === false) { $('#totals').innerHTML = `<span class="rj-warn">${esc((r && r.error) || 'Could not load')}</span>`; $('#tbl').innerHTML = ''; if (!quiet) toast((r && r.error) || 'Could not load', 'error', 5000); return; }
    const upd = `<span>Updated: <b>${RJ.fmtTime(r.at)}</b></span>`;
    if (kind === 'sales') {
      const rows = r.rows; const total = rows.reduce((a, x) => a + C.num(x.total_payable), 0);
      const per = new Map(); for (const x of rows) { const k = x.user || '-'; const v = per.get(k) || { n: 0, t: 0 }; v.n++; v.t += C.num(x.total_payable); per.set(k, v); }
      $('#totals').innerHTML = `<span>Sales: <b>${rows.length}</b></span><span>Total: <b>${C.money(total, S)}</b></span>` + upd;
      $('#bywho').innerHTML = [...per.entries()].sort((a, b) => b[1].t - a[1].t).map(([k, v]) => `<span>${esc(k)}: <b>${v.n}</b> · <b>${C.money(v.t, S)}</b></span>`).join('');
      $('#tbl').innerHTML = '<tr><th>Date &amp; time</th><th>Order</th><th>Type</th><th>Customer</th><th>Sold by</th><th>Waiter</th><th>Payments</th><th class="r">Discount</th><th class="r">Tax</th><th class="r">Total</th></tr>' +
        rows.map((x) => `<tr><td>${esc(x.date_time)}</td><td>${esc(x.sale_no)}</td><td>${esc(TYPES[x.order_type] || '')}</td><td>${esc(x.customer || '')}</td><td>${esc(x.user)}</td><td>${esc(x.waiter || '')}</td>
          <td>${esc(x.payments || '')}</td><td class="r">${money(x.total_discount_amount)}</td><td class="r">${money(x.vat)}</td><td class="r">${money(x.total_payable)}</td></tr>`).join('');
    } else if (kind === 'items') {
      const rows = r.rows; const total = rows.reduce((a, x) => a + C.num(x.amount), 0);
      $('#totals').innerHTML = `<span>Items: <b>${rows.length}</b></span><span>Quantity: <b>${rows.reduce((a, x) => a + C.num(x.qty), 0)}</b></span><span>Amount: <b>${C.money(total, S)}</b></span>` + upd;
      $('#tbl').innerHTML = '<tr><th>Item</th><th class="r">Quantity</th><th class="r">Amount</th></tr>' + rows.map((x) => `<tr><td>${esc(x.menu_name)}</td><td class="r">${C.num(x.qty)}</td><td class="r">${money(x.amount)}</td></tr>`).join('');
    } else {
      const people = kind === 'people';
      const tot = r.totals || []; const all = tot.reduce((a, x) => ({ n: a.n + C.num(x.n), total: a.total + C.num(x.total), sub: a.sub + C.num(x.sub_total), disc: a.disc + C.num(x.discount), vat: a.vat + C.num(x.vat) }), { n: 0, total: 0, sub: 0, disc: 0, vat: 0 });
      $('#totals').innerHTML = `<span>Sales: <b>${all.n}</b></span><span>Sub total: <b>${C.money(all.sub, S)}</b></span><span>Discount: <b>${C.money(all.disc, S)}</b></span><span>Tax: <b>${C.money(all.vat, S)}</b></span><span>Total: <b>${C.money(all.total, S)}</b></span>` + upd;
      const payOf = (k) => (r.pays || []).filter((p) => String(p.k) === String(k)).map((p) => `${esc(p.payment_name)}: <b>${money(p.amount)}</b>`).join(' · ');
      if (people) {
        $('#tbl').innerHTML = '<tr><th>Person</th><th class="r">Sales</th><th class="r">Sub total</th><th class="r">Discount</th><th class="r">Tax</th><th class="r">Total</th><th>Payments</th></tr>' +
          tot.map((x) => `<tr><td>${esc(x.name)}</td><td class="r">${x.n}</td><td class="r">${money(x.sub_total)}</td><td class="r">${money(x.discount)}</td><td class="r">${money(x.vat)}</td><td class="r">${money(x.total)}</td><td>${payOf(x.k)}</td></tr>`).join('');
      } else {
        const z = r.z || { taxes: {} };
        $('#bywho').innerHTML = (r.types || []).map((x) => `<span>${esc(TYPES[x.order_type] || 'Other')}: <b>${x.n}</b> · <b>${C.money(x.total, S)}</b></span>`).join('');
        const line = (k, v) => `<tr><td>${esc(k)}</td><td class="r">${money(v)}</td></tr>`;
        $('#tbl').innerHTML = '<tr><th>Summary (like the website Z report)</th><th class="r">Amount</th></tr>' +
          line('Food sales', z.foods) + line('Modifier sales', z.modifiers) + line('Discount', all.disc) + Object.entries(z.taxes || {}).map(([k, v]) => line(k, v)).join('') +
          line('Service charge', z.service) + line('Delivery charge', z.delivery) + line('Waiter tips', z.tips) + line('Due (not paid)', tot.reduce((x, y) => x + C.num(y.due), 0)) + line('Total sales', all.total) +
          '<tr><th>Payment method</th><th class="r">Amount</th></tr>' + (r.pays || []).map((p) => `<tr><td>${esc(p.payment_name)} (${p.n} sales)</td><td class="r">${money(p.amount)}</td></tr>`).join('');
      }
    }
  }

  function show(quiet) {
    const src = $('#src').value;
    $('#stw').style.display = src === 'local' ? '' : 'none';
    $('#repw').style.display = $('#otw').style.display = $('#wtw').style.display = src === 'backup' ? '' : 'none';
    $('#title').textContent = src === 'web' ? 'Sales on all tills' : src === 'backup' ? 'Backup server reports' : 'Sales on this computer';
    return src === 'web' ? showWeb(quiet) : src === 'backup' ? showBackup(quiet) : showLocal();
  }

  async function showLocal() {
    const f0 = range(); if (!f0) return;
    const f = { ...f0, status: $('#st').value || undefined };
    $('#bywho').innerHTML = '';
    const rows = await api.call('sales:list', f);
    if (!Array.isArray(rows)) return toast(rows.error || 'Could not load', 'error');
    const paid = rows.filter((r) => r.sync_status !== 'running');
    const total = paid.reduce((a, r) => a + C.num(r.total_payable), 0);
    $('#totals').innerHTML = `<span>Sales: <b>${paid.length}</b></span><span>Total: <b>${C.money(total, S)}</b></span>
      <span>Waiting to upload: <b>${rows.filter((r) => r.sync_status === 'pending').length}</b></span><span>Running: <b>${rows.filter((r) => r.sync_status === 'running').length}</b></span>`;
    $('#tbl').innerHTML = '<tr><th>Date &amp; time</th><th>Order</th><th>Type</th><th>Table</th><th>Customer</th><th>Cashier</th><th>Waiter</th><th class="r">Total</th><th>Status</th><th></th></tr>' +
      rows.map((r) => `<tr><td>${esc(r.date_time)}</td><td>${esc(r.sale_no)}</td><td>${TYPES[r.order_type] || ''}</td><td>${esc(r.orders_table_text || '')}</td>
        <td>${esc(r.customer_name || '')}</td><td>${esc(r.user_name || '')}</td><td>${esc(r.waiter_name || '')}</td><td class="r">${C.num(r.total_payable).toFixed(S.precision != null ? S.precision : 2)}</td>
        <td><span class="rj-badge ${r.sync_status}" title="${esc(r.sync_error || '')}">${LABEL[r.sync_status] || r.sync_status}</span></td>
        <td>${r.sync_status !== 'running' ? `<a href="#" data-r="${r.id}">Reprint</a>` : ''}${delLink(r.sale_no, r.total_payable, r.sync_status === 'running')}</td></tr>`).join('');
  }

  function setRange(from, to) {
    $('#fd').value = from ? ymd(from) : ''; $('#ft').value = from ? hm(from) : '';
    $('#td').value = to ? ymd(to) : ''; $('#tt').value = to ? hm(to) : '';
    show();
  }
  $('#go').onclick = () => show();
  $('#src').onchange = () => show();
  $('#who').onchange = () => show();
  $('#rep').onchange = () => show();
  $('#ot').onchange = () => show();
  $('#wt').onchange = () => show();
  setInterval(() => { if ($('#src').value !== 'local') show(true); }, 15000);
  $('#today').onclick = () => { const a = new Date(); a.setHours(0, 0, 0, 0); const b = new Date(); b.setHours(23, 59, 0, 0); setRange(a, b); };
  $('#last24').onclick = () => setRange(new Date(Date.now() - 86400000), new Date());
  $('#all').onclick = () => setRange(null, null);
  $('#back').onclick = () => api.call('nav', 'pos');
  $('#sync').onclick = async () => { const st = await api.call('sync:now'); toast(st.online ? 'Synced' : 'No internet now. Orders will upload by themselves later.', st.online ? 'success' : 'info'); show(); };
  $('#tbl').onclick = async (e) => { const d = e.target.closest('[data-del]'); if (d) { e.preventDefault(); return askDelete(d); } const a = e.target.closest('[data-r]'); if (!a) return; e.preventDefault(); const r = await api.call('pos:reprintReceipt', Number(a.dataset.r)); toast(r.ok === false ? r.error : 'Receipt sent to the printer', r.ok === false ? 'error' : 'success'); };
  api.on('status', (st) => { $('#netline').textContent = (st.online ? 'Online' : 'Offline') + ` · waiting to upload: ${st.pending + (st.legacyPending || 0)} · last upload: ${RJ.fmtTime(st.lastSync)}` + (st.lastError ? ' · last problem: ' + st.lastError : ''); });
  api.call('sales:people').then((list) => { if (Array.isArray(list)) $('#who').innerHTML = '<option value="">Everyone</option>' + list.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join(''); if (Array.isArray(list)) $('#wt').innerHTML = '<option value="">All</option>' + list.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join(''); });
  api.call('app:state').then((s) => { S = s.settings || {}; canDelete = /^admin$/i.test((s.user && s.user.role) || ''); if (!(s.status && s.status.online)) $('#src').value = 'local'; $('#today').click(); });
})();
