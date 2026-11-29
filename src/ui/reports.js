(function () {
  const { $, esc, toast } = RJ; const api = window.rojey; const C = window.RojeyCalc;
  let S = {}; let info = null; let kind = 'z'; let busy = false;
  const p = (n) => String(n).padStart(2, '0');
  const ymd = (d) => `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
  const okTime = (t) => /^([01]\d|2[0-3]):[0-5]\d$/.test(t);
  const money = (v) => (Number(v) || 0).toFixed(S.precision != null ? S.precision : 2);

  function filters() {
    const ft = $('#ft').value.trim() || '00:00'; const tt = $('#tt').value.trim() || '23:59';
    if (!okTime(ft) || !okTime(tt)) { toast('Use 24-hour time like 08:00 or 21:30', 'error'); return null; }
    const f = {};
    if ($('#fd').value) f.from = $('#fd').value + ' ' + ft + ':00';
    if ($('#td').value) f.to = $('#td').value + ' ' + tt + ':59';
    if ($('#who').value) f.userId = Number($('#who').value);
    if ($('#wt').value) f.waiterId = Number($('#wt').value);
    if ($('#ot').value) f.orderType = Number($('#ot').value);
    if ($('#pm').value) f.paymentId = Number($('#pm').value);
    f.order = $('#ord').value;
    return f;
  }

  function cell(c, r) {
    const v = r[c.k];
    if (c.money) return `<td class="r">${money(v)}</td>`;
    if (c.num) return `<td class="r">${Number(v) || 0}</td>`;
    if (c.right) return `<td class="r">${esc(v == null ? '' : String(v))}</td>`;
    return `<td>${esc(v == null ? '' : String(v))}</td>`;
  }
  function table(t) {
    const cols = t.columns || [];
    let h = (t.title ? `<h4>${esc(t.title)}</h4>` : '') + '<table class="rj-table"><tr>' + cols.map((c) => `<th${c.money || c.num || c.right ? ' class="r"' : ''}>${esc(c.label)}</th>`).join('') + '</tr>';
    h += (t.rows || []).map((r) => `<tr${r.bold ? ' class="bold"' : ''}>` + cols.map((c) => cell(c, r)).join('') + '</tr>').join('');
    if (!(t.rows || []).length) h += `<tr><td colspan="${cols.length}" class="rj-hint">Nothing in this period.</td></tr>`;
    else if (t.total) {
      h += '<tr class="tot">' + cols.map((c, i) => (c.money ? `<td class="r">${money(t.rows.reduce((a, r) => a + (Number(r[c.k]) || 0), 0))}</td>` : c.num ? `<td class="r">${t.rows.reduce((a, r) => a + (Number(r[c.k]) || 0), 0)}</td>` : `<td>${i === 0 ? 'Total' : ''}</td>`)).join('') + '</tr>';
    }
    return h + '</table>';
  }

  async function show(quiet) {
    if (busy) return; const f = filters(); if (!f) return;
    busy = true;
    $('#ordw').style.display = kind === 'food' ? '' : 'none';
    const cur = info.reports.find((x) => x.id === kind);
    const mine = !cur || cur.scope === 'mine';
    $('#whow').style.display = mine || !info.admin ? 'none' : ''; $('#wtw').style.display = mine || !info.admin ? 'none' : '';
    $('#who_me').textContent = mine ? 'You see the sales you invoiced (' + info.me.name + '). Your role on the website does not give you the whole shop for this report.' : '';
    try {
      const r = await api.call('reports:run', kind, f, $('#src').value);
      const def = info.reports.find((x) => x.id === kind);
      $('#title').textContent = (def ? def.name : 'Reports') + (def && def.scope === 'mine' ? ' (' + info.me.name + ')' : '');
      if (!r || r.ok === false) { $('#cards').innerHTML = ''; $('#out').innerHTML = `<p class="rj-warn">${esc((r && r.error) || 'Could not load')}</p>`; $('#sub').textContent = ''; if (!quiet) toast((r && r.error) || 'Could not load', 'error', 5000); return; }
      $('#sub').textContent = (r.source === 'backup' ? 'From the backup server' : r.source === 'web' ? 'From the website' : 'From this computer') + ' · ' + (f.from || 'the start') + ' to ' + (f.to || 'now') + ' · updated ' + RJ.fmtTime(r.at) + (r.note ? ' · ' + r.note : '');
      $('#cards').innerHTML = (r.cards || []).map((c) => `<div>${esc(c.label)}<b>${c.money ? C.money(c.value, S) : c.value}</b></div>`).join('');
      $('#out').innerHTML = (r.tables || []).map(table).join('');
    } finally { busy = false; }
  }

  function renderList() {
    const src = $('#src').value;
    $('#list').innerHTML = info.reports.filter((r) => (src === 'web' ? r.onWeb : !r.backupOnly || (info.backup && src === 'backup'))).map((r) => `<a href="#" data-k="${r.id}" class="${r.id === kind ? 'on' : ''}">${esc(r.name)}</a>`).join('') || '<p class="rj-hint">No report here for your role.</p>';
  }
  function setDates(a, b) { $('#fd').value = ymd(a); $('#ft').value = '00:00'; $('#td').value = ymd(b); $('#tt').value = '23:59'; show(); }

  $('#list').onclick = (e) => { const a = e.target.closest('[data-k]'); if (!a) return; e.preventDefault(); kind = a.dataset.k; renderList(); show(); };
  $('#go').onclick = () => show();
  for (const id of ['#who', '#wt', '#ot', '#pm', '#ord']) $(id).onchange = () => show();
  $('#src').onchange = () => { pickKind(); renderList(); show(); };
  // the selected report must exist in the chosen source
  function pickKind() {
    const src = $('#src').value;
    const ok = (r) => (src === 'web' ? r.onWeb : !r.backupOnly || (info.backup && src === 'backup'));
    if (!info.reports.some((r) => r.id === kind && ok(r))) { const first = info.reports.find(ok); if (first) kind = first.id; }
  }
  $('#today').onclick = () => { const d = new Date(); setDates(d, d); };
  $('#yesterday').onclick = () => { const d = new Date(Date.now() - 86400000); setDates(d, d); };
  $('#month').onclick = () => { const d = new Date(); setDates(new Date(d.getFullYear(), d.getMonth(), 1), d); };
  $('#print').onclick = () => window.print();
  $('#back').onclick = () => api.call('nav', 'pos');
  document.addEventListener('keydown', (e) => { if (e.key === 'F2') { e.preventDefault(); api.call('nav', 'pos'); } });
  setInterval(() => { if (document.visibilityState === 'visible') show(true); }, 20000);

  function load(first) {
  return api.call('reports:list').then((r) => {
    if (!r || r.ok === false) { toast((r && r.error) || 'Reports are not available', 'error'); return; }
    info = r; S = r.settings || {};
    if (!r.reports.length) { toast('Your role on the website no longer allows reports', 'error', 5000); api.call('nav', 'pos'); return; }
    if (!r.reports.some((x) => x.id === kind)) kind = r.reports[0].id;
    if (!r.backup) { if ($('#src').value === 'backup') $('#src').value = r.web ? 'web' : 'local'; $('#src').querySelector('option[value="backup"]').disabled = true; }
    if (!r.web) { if ($('#src').value === 'web') $('#src').value = 'local'; $('#src').querySelector('option[value="web"]').disabled = true; }
    if (r.admin) {
      $('#who').innerHTML = '<option value="">Everyone</option>' + r.people.map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
      $('#wt').innerHTML = '<option value="">All</option>' + r.people.filter((u) => u.waiter).map((u) => `<option value="${u.id}">${esc(u.name)}</option>`).join('');
    }
    $('#pm').innerHTML = '<option value="">All</option>' + (r.methods || []).map((m) => `<option value="${m.id}">${esc(m.name)}</option>`).join('');
    pickKind(); renderList();
    if (first) $('#today').click(); else show(true);
  });
  }
  load(true);
  // a change to the role on the website reaches this screen by itself
  if (api.on) api.on('perms-changed', () => { load(false); toast('Permissions updated from the website', 'info', 4000); });
})();
