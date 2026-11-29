// Reports read straight from the website (iRestora Report/<method> pages), with the signed-in person's own
// website sign-in. The website fills every report table on the server (no ajax), so the till posts the same
// form the report page posts and reads the tables out of the page. The website checks the role's permission
// itself: a role without the report is sent to Authentication/userProfile, which the till shows as "not allowed".

// our report id -> website method and the form it posts
const WEB = {
  z: { m: 'zReport', range: 'datetime' },
  register: { m: 'registerReport', user: true },
  daily: { m: 'saleReportByDate', user: true },
  detailed: { m: 'detailedSaleReport', user: true, waiter: true },
  food: { m: 'foodMenuSales', extra: (f) => ({ top_less: f.order === 'ASC' ? 'ASC' : 'DESC', product_type: '' }) },
  foodcat: { m: 'foodMenuSaleByCategories', extra: () => ({ cat_id: '' }) },
  vat: { m: 'vatReport' },
  tips: { m: 'tipsReport', waiter: true },
  charges: { m: 'serviceDeliveryChargeReport', waiter: true, extra: () => ({ charge_type: '' }) },
  due: { m: 'customerDueReport', noDates: true },
  expenses: { m: 'expenseReport', extra: () => ({ expense_item_id: '' }) },
  purchases: { m: 'purchaseReportByDate' },
  wastes: { m: 'wasteReport', user: true },
};

function decode(s) {
  return String(s).replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}
function text(html) { return decode(String(html).replace(/<script[\s\S]*?<\/script>/gi, '').replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim(); }

// every <table> of the page -> { title, columns, rows } in the till's report format
function parseTables(html) {
  const out = [];
  const body = String(html || '').replace(/<script[\s\S]*?<\/script>/gi, '');
  for (const t of body.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [...t[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map((r) => {
      const cells = [...r[1].matchAll(/<(t[hd])\b([^>]*)>([\s\S]*?)<\/t[hd]>/gi)].map((c) => ({ th: /th/i.test(c[1]), span: Number((/colspan=["']?(\d+)/i.exec(c[2]) || [])[1]) || 1, v: text(c[3]) }));
      return cells;
    }).filter((cells) => cells.length);
    if (!rows.length) continue;
    // header: the first row made of <th> cells with more than one cell; rows before it are titles
    let hi = rows.findIndex((r) => r.length > 1 && r.every((c) => c.th));
    const titles = (hi > 0 ? rows.slice(0, hi) : []).map((r) => r.map((c) => c.v).filter(Boolean).join(' · ')).filter(Boolean);
    let header = hi >= 0 ? rows[hi].map((c) => c.v) : null;
    const data = rows.slice(hi >= 0 ? hi + 1 : 0);
    const width = Math.max(header ? header.length : 0, ...data.map((r) => r.reduce((a, c) => a + c.span, 0)));
    if (!header) header = Array.from({ length: width }, (_, i) => (width === 2 ? ['', ''][i] : ''));
    while (header.length < width) header.push('');
    // the last column of many website tables is "Action" (buttons): leave it out
    const drop = new Set(header.map((h, i) => (/^actions?$/i.test(h) ? i : -1)).filter((i) => i >= 0));
    const keys = header.map((_, i) => 'c' + i);
    const columns = header.map((h, i) => ({ k: keys[i], label: h })).filter((_, i) => !drop.has(i));
    const outRows = data.map((r) => {
      const o = {}; let i = 0;
      for (const c of r) { o[keys[i]] = c.v; i += c.span; }
      if (r.length && r.every((c) => c.th)) o.bold = true;
      if (/^(total|grand total|sub ?total)/i.test(r[0].v || '') || (r.length < width && /total/i.test(r.map((c) => c.v).join(' ')))) o.bold = true;
      return o;
    }).filter((o) => Object.keys(o).some((k) => k !== 'bold' && o[k] !== ''));
    // numbers line up on the right
    for (const c of columns) {
      const vals = outRows.map((o) => o[c.k]).filter((v) => v != null && v !== '');
      if (vals.length && vals.every((v) => /^-?[\d,]+(\.\d+)?$/.test(String(v).replace(/^[^\d-]+/, '')))) c.right = true;
    }
    if (!columns.length) continue;
    out.push({ title: titles.join(' · '), columns, rows: outRows, text: true });
  }
  return out;
}

const pad = (n) => String(n).padStart(2, '0');
function day(s) { return s ? String(s).slice(0, 10) : ''; }

function formFor(kind, f) {
  const w = WEB[kind]; if (!w) return null;
  const form = { outlet_id: f.outletId ? String(f.outletId) : '', submit: 'submit' };
  const from = f.from || ''; const to = f.to || '';
  if (w.range === 'datetime') {
    const today = new Date(); const d = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
    form.from_datetime = (from || d + ' 00:00').slice(0, 16).replace(' ', 'T');
    form.to_datetime = (to || d + ' 23:59').slice(0, 16).replace(' ', 'T');
  } else if (!w.noDates) { form.startDate = day(from); form.endDate = day(to); }
  if (w.user) form.user_id = f.userId ? String(f.userId) : '';
  if (w.waiter) form.waiter_id = f.waiterId ? String(f.waiterId) : '';
  if (w.extra) Object.assign(form, w.extra(f));
  return { method: w.m, form };
}

// fetchPage(method, form) -> { state: 'ok'|'denied'|'login'|'outlet'|'error', html, text }
async function run(kind, f, fetchPage) {
  const spec = formFor(kind, f);
  if (!spec) return { ok: false, error: 'The website has no page for this report. Read it from the backup server or this computer.' };
  const r = await fetchPage(spec.method, spec.form);
  if (r.state === 'denied') return { ok: false, error: 'The website does not allow this report for your role.' };
  if (r.state !== 'ok') return { ok: false, error: r.state === 'login' ? 'Could not sign in on the website' : r.state === 'outlet' ? 'The website asked to choose an outlet first' : ('Website: ' + (r.text || r.state)) };
  const tables = parseTables(r.html);
  if (!tables.length) return { ok: false, error: 'The website page had no report table' };
  return { ok: true, tables, cards: [], note: 'Read from the website (all tills and the web POS), as the website shows it.' + (kind === 'z' && (f.userId || f.waiterId) ? ' The website Z report is for the whole outlet.' : '') };
}

module.exports = { run, parseTables, formFor, WEB };
