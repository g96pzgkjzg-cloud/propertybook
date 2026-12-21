import { db } from './db.js';
import { TYPES, SECTIONS, LIFESPAN, FREQ, RECORD_GUIDE, DEBT_CATS, CAPITAL_CATS, ESCROW_CAT, SCHEDULE_E } from './schema.js';
import { makeZip, readZip } from './zip.js';

const $app = document.getElementById('app');
const recs = new Map(); // id -> record
const photos = new Map(); // id -> photo meta (+ thumbnail blob)
const thumbUrls = new Map(); // photo id -> object URL
let lastPid = null; // property we last looked at (for "back" from shared lists)

// ───────────────────────── helpers ─────────────────────────
const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const uid = () =>
  crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2, 12);

const ICON = {
  home: 'M3 11l9-7 9 7v9H3z M10 20v-6h4v6',
  ruler: 'M3 8h18v8H3z M7 8v3 M11 8v4 M15 8v3 M19 8v4',
  appliance: 'M6 3h12v18H6z M6 9h12 M9 6h.01 M9 13v4',
  bolt: 'M13 2L5 14h6l-1 8 8-12h-6z',
  wrench: 'M15 4a5 5 0 0 0-5 6l-7 7 4 4 7-7a5 5 0 0 0 6-5l-3 3-3-1-1-3z',
  calendar: 'M4 6h16v14H4z M4 10h16 M8 3v4 M16 3v4',
  pin: 'M12 21s7-6 7-11a7 7 0 0 0-14 0c0 5 7 11 7 11z M12 10h.01',
  doc: 'M7 3h7l4 4v14H7z M14 3v4h4 M10 12h5 M10 16h5',
  note: 'M8 4h8v3H8z M8 5H5v16h14V5h-3 M9 12h6 M9 16h6',
  landmark: 'M3 9l9-5 9 5 M5 9v9 M10 9v9 M14 9v9 M19 9v9 M3 20h18',
  person: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8z M4 21a8 8 0 0 1 16 0',
  dollar: 'M12 3v18 M16 7.5c0-1.7-1.8-2.5-4-2.5s-4 1-4 2.8c0 4 8 2 8 6.2 0 1.8-1.8 3-4 3s-4-1-4-3',
  camera: 'M4 8h3l2-3h6l2 3h3v11H4z M12 17a3.5 3.5 0 1 0 0-7 3.5 3.5 0 0 0 0 7z',
  gear: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6z M12 2v3 M12 19v3 M2 12h3 M19 12h3 M5 5l2 2 M17 17l2 2 M19 5l-2 2 M7 17l-2 2',
};
const icon = (n) => `<svg class="ic" viewBox="0 0 24 24" aria-hidden="true"><path d="${ICON[n]}"/></svg>`;

// dates are stored as YYYY-MM-DD and always treated as local calendar days
const parseD = (s) => {
  if (!s) return null;
  const [y, m, d] = String(s).split('-').map(Number);
  return y && m && d ? new Date(y, m - 1, d) : null;
};
const today = () => {
  const t = new Date();
  return new Date(t.getFullYear(), t.getMonth(), t.getDate());
};
const iso = (d) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const fmtD = (v) => {
  const d = v instanceof Date ? v : parseD(v);
  return d ? d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
};
const days = (a, b) => Math.round((a - b) / 864e5);
const addDays = (d, n) => new Date(d.getFullYear(), d.getMonth(), d.getDate() + n);
const addMonths = (d, n) => {
  const r = new Date(d.getFullYear(), d.getMonth() + n, 1);
  const last = new Date(r.getFullYear(), r.getMonth() + 1, 0).getDate();
  r.setDate(Math.min(d.getDate(), last));
  return r;
};
const relDay = (d) => {
  const n = days(d, today());
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n > 1 && n <= 14) return d.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  return fmtD(d);
};
const money = (n) =>
  '$' + Number(n).toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const signed = (n) => (n < 0 ? '−' : '') + money(Math.abs(n));
const trimNum = (n) => String(Math.round(n * 100) / 100);
const fmtLen = (inches) => {
  const ft = Math.floor(inches / 12);
  const rest = Math.round((inches - ft * 12) * 100) / 100;
  return rest ? `${ft}′ ${rest}″` : `${ft}′`;
};
const fullUrl = (u) => (/^[a-z]+:/i.test(u) ? u : 'https://' + u);
const safeUrl = (u) => {
  const f = fullUrl(String(u).trim());
  return /^https?:/i.test(f) ? f : '#';
};

// ───────────────────────── data access ─────────────────────────
const CLOSED = ['Done', 'Dropped'];
const ofType = (type, pid) =>
  [...recs.values()].filter(
    (r) => r.type === type && (type === 'property' || TYPES[type].global || r.propertyId === pid)
  );
const kids = (parentId) => [...recs.values()].filter((r) => r.parentId === parentId);
const photosOf = (owner) =>
  [...photos.values()].filter((p) => p.ownerId === owner).sort((a, b) => a.created - b.created);
const title = (r) => (r && TYPES[r.type].title(r.data)) || (r ? `Untitled ${TYPES[r.type].label.toLowerCase()}` : '');
const pidOf = (r) => (TYPES[r.type].global ? '_' : r.propertyId);
const href = (r) => `#/p/${pidOf(r)}/${r.type}/${r.id}`;
const byTitle = (a, b) => title(a).localeCompare(title(b), undefined, { numeric: true });
const thumbUrl = (p) => {
  if (!p || !p.thumb) return null;
  if (!thumbUrls.has(p.id)) thumbUrls.set(p.id, URL.createObjectURL(p.thumb));
  return thumbUrls.get(p.id);
};

async function saveRecord(r) {
  r.updated = Date.now();
  recs.set(r.id, r);
  await db.put('records', r);
}

async function removePhoto(id) {
  const u = thumbUrls.get(id);
  if (u) URL.revokeObjectURL(u);
  thumbUrls.delete(id);
  photos.delete(id);
  await db.del('photos', id);
  await db.del('blobs', id);
}

async function removeRecord(r) {
  const ids = [r.id];
  if (r.type === 'property') {
    ids.push(...[...recs.values()].filter((x) => x.propertyId === r.id && x.id !== r.id).map((x) => x.id));
  } else {
    ids.push(...kids(r.id).map((x) => x.id));
  }
  for (const id of ids) {
    for (const p of photosOf(id)) await removePhoto(p.id);
    recs.delete(id);
    await db.del('records', id);
  }
}

// ───────────────────────── domain math ─────────────────────────
function nextOccur(start, freq) {
  const s = parseD(start);
  if (!s) return null;
  const t = today();
  if (s >= t) return s;
  const f = FREQ[freq];
  if (!f) return null; // one-time event already past
  if (f.d) return addDays(s, Math.ceil(days(t, s) / f.d) * f.d);
  let i = 0;
  let r = s;
  while (r < t) r = addMonths(s, ++i * f.m);
  return r;
}

function life(d) {
  const ins = parseD(d.installed);
  if (!ins) return null;
  const age = days(today(), ins) / 365.25;
  const yrs = Number(d.lifespan);
  const out = { age };
  if (yrs > 0) {
    out.pct = age / yrs;
    out.left = yrs - age;
    out.replaceBy = addMonths(ins, Math.round(yrs * 12));
  }
  return out;
}

function upcoming(pid) {
  const t = today();
  const out = [];
  for (const r of ofType('schedule', pid)) {
    const n = nextOccur(r.data.start, r.data.freq);
    if (n && days(n, t) <= 14) out.push({ date: n, label: r.data.name, r });
  }
  for (const r of ofType('asset', pid)) {
    const w = parseD(r.data.warrantyEnds);
    if (w && days(w, t) >= 0 && days(w, t) <= 90) out.push({ date: w, label: `Warranty ends — ${title(r)}`, r });
    const l = life(r.data);
    if (l?.replaceBy && days(l.replaceBy, t) <= 365) {
      const past = l.replaceBy < t;
      out.push({ date: l.replaceBy, label: `${past ? 'Past' : 'Nearing'} typical lifespan — ${title(r)}`, r, warn: true });
    }
  }
  for (const r of ofType('document', pid)) {
    const e = parseD(r.data.expires);
    if (e && days(e, t) >= -30 && days(e, t) <= 60) out.push({ date: e, label: `Expires — ${title(r)}`, r, warn: e < t });
  }
  for (const r of ofType('lease', pid)) {
    const e = parseD(r.data.end);
    if (r.data.status === 'Current' && e && days(e, t) <= 90)
      out.push({ date: e, label: `Lease ${e < t ? 'ended' : 'ends'} — ${title(r)}`, r, warn: e < t });
  }
  for (const r of ofType('note', pid)) {
    const e = parseD(r.data.target);
    if (e && !CLOSED.includes(r.data.status) && days(e, t) <= 30)
      out.push({ date: e, label: `${e < t ? 'Overdue' : 'Planned'} — ${title(r)}`, r, warn: e < t });
  }
  const prop = recs.get(pid);
  const ins = parseD(prop?.data.insRenews);
  if (ins && days(ins, t) >= 0 && days(ins, t) <= 60) out.push({ date: ins, label: 'Insurance renews', r: prop });
  return out.sort((a, b) => a.date - b.date);
}

// ── money ──
// Amortises a loan month by month. Returns the balance today, the payoff
// date, and the interest that falls in `year`. Starts from a statement
// balance when one is recorded, otherwise from the original terms.
function loanState(d, year) {
  const out = { balance: d.balance != null ? Number(d.balance) : null, payoff: null, interest: null, pmt: null };
  const r = (Number(d.rate) || 0) / 1200;
  const first = parseD(d.firstPayment);
  const n = d.term ? Math.round(d.term * 12) : null;
  let pmt = Number(d.pi) || null;
  if (!pmt && d.amount && n) pmt = r ? (d.amount * r) / (1 - Math.pow(1 + r, -n)) : d.amount / n;
  out.pmt = pmt;
  let bal, next;
  const asOf = parseD(d.balanceDate);
  if (d.balance != null && asOf) {
    bal = Number(d.balance);
    const day = first ? first.getDate() : Number(d.dueDay) || 1;
    next = new Date(asOf.getFullYear(), asOf.getMonth(), day);
    if (next <= asOf) next = addMonths(next, 1);
  } else if (d.amount && first) {
    bal = Number(d.amount);
    next = first;
  } else return out;
  if (!pmt || pmt <= bal * r) {
    out.balance = bal;
    return out;
  }
  const t = today();
  let cur = bal, when = next, i = 0, interest = 0;
  out.balance = null;
  while (cur > 0.005 && i < 720) {
    if (out.balance === null && when > t) out.balance = cur;
    const int = cur * r;
    if (when.getFullYear() === year) interest += int;
    cur -= Math.min(cur, pmt - int);
    if (cur <= 0.005) out.payoff = when;
    when = addMonths(next, ++i);
  }
  if (out.balance === null) out.balance = Math.max(0, cur);
  out.interest = interest;
  return out;
}

function currentValue(pid) {
  const v = ofType('valuation', pid).filter((r) => r.data.value != null)
    .sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)))[0];
  if (v) return { value: Number(v.data.value), note: `${v.data.source || 'Estimate'}, ${fmtD(v.data.date)}` };
  const p = recs.get(pid)?.data;
  return p?.purchasePrice != null ? { value: Number(p.purchasePrice), note: 'Purchase price' } : null;
}

// One year's money in and out. Service-log costs are folded in so a repair
// is only ever entered once.
function ledger(pid, year) {
  const L = { income: 0, operating: 0, debt: 0, capital: 0, inCat: {}, exCat: {}, rows: [],
    months: Array.from({ length: 12 }, () => ({ inc: 0, exp: 0 })) };
  const add = (id, date, kind, cat, amt, party, notes, source) => {
    const d = parseD(date);
    amt = Number(amt);
    if (!d || d.getFullYear() !== year || !amt) return;
    L.rows.push({ id, date, kind, cat, amt, party: party || '', notes: notes || '', source });
    const m = L.months[d.getMonth()];
    if (kind === 'Income') {
      L.income += amt;
      m.inc += amt;
      L.inCat[cat] = (L.inCat[cat] || 0) + amt;
    } else {
      m.exp += amt;
      L.exCat[cat] = (L.exCat[cat] || 0) + amt;
      if (DEBT_CATS.includes(cat)) L.debt += amt;
      else if (CAPITAL_CATS.includes(cat)) L.capital += amt;
      else L.operating += amt;
    }
  };
  for (const r of ofType('txn', pid)) add(r.id, r.data.date, r.data.kind, r.data.category, r.data.amount, r.data.party, r.data.notes, 'Ledger');
  for (const r of ofType('service', pid))
    add(r.id, r.data.date, 'Expense', ['Improvement', 'Replacement'].includes(r.data.category) ? 'Capital improvement' : 'Repairs & maintenance',
      r.data.cost, title(recs.get(r.data.provider)), r.data.what, 'Service log');
  L.noi = L.income - L.operating;
  L.net = L.noi - L.debt - L.capital;
  L.rows.sort((a, b) => a.date.localeCompare(b.date));
  return L;
}

function position(pid) {
  const year = today().getFullYear();
  const val = currentValue(pid);
  const states = ofType('loan', pid).map((l) => loanState(l.data, year));
  const known = states.filter((s) => s.balance != null);
  const debt = known.reduce((n, s) => n + s.balance, 0);
  return { val, debt: known.length ? debt : null, equity: val ? val.value - debt : null, states };
}

function subline(r) {
  const d = r.data;
  const j = (...a) => a.filter(Boolean).join(' · ');
  switch (r.type) {
    case 'property':
      return j(d.name ? d.address : '', [d.city, d.state].filter(Boolean).join(', '));
    case 'room': {
      const dims = d.length && d.width ? `${fmtLen(d.length)} × ${fmtLen(d.width)}` : '';
      const area = d.length && d.width ? `${trimNum((d.length * d.width) / 144)} sq ft` : '';
      return j(d.level, dims, area);
    }
    case 'opening':
      return j(d.name ? d.kind : '', d.w && d.h ? `${trimNum(d.w)}″ × ${trimNum(d.h)}″` : '', d.style);
    case 'asset':
      return j(d.name ? d.category : '', [d.brand, d.model].filter(Boolean).join(' '), d.installed ? `installed ${parseD(d.installed)?.getFullYear()}` : '');
    case 'utility':
      return j(d.account ? `Acct ${d.account}` : '', d.paidBy ? `${d.paidBy} pays` : '', d.phone);
    case 'service':
      return j(fmtD(d.date), title(recs.get(d.provider)), d.cost != null ? money(d.cost) : '');
    case 'schedule': {
      const n = nextOccur(d.start, d.freq);
      return j(d.freq, n ? `next ${relDay(n)}` : 'done');
    }
    case 'shutoff':
      return j(d.name ? d.kind : '', d.where);
    case 'document':
      return j(d.title ? d.kind : '', fmtD(d.date), d.ref);
    case 'pubrec':
      return j(d.title ? d.kind : '', d.ref, d.url ? String(d.url).replace(/^https?:\/\//, '').split('/')[0] : '');
    case 'provider':
      return j(d.trade, d.company ? d.contact : '', d.phone);
    case 'txn':
      return j(fmtD(d.date), d.party, (d.kind === 'Income' ? '+' : '−') + money(d.amount || 0));
    case 'loan': {
      const st = loanState(d, today().getFullYear());
      return j(d.name ? d.lender : '', d.rate ? `${d.rate}%` : '', st.balance != null ? `about ${money(Math.round(st.balance))} owed` : '');
    }
    case 'lease':
      return j(d.status, d.rent != null ? `${money(d.rent)}/mo` : '', d.end ? `ends ${fmtD(d.end)}` : '');
    case 'valuation':
      return j(fmtD(d.date), d.source);
    case 'note':
      return j(d.status || d.kind, d.target ? `target ${fmtD(d.target)}` : '', d.cost != null ? `about ${money(d.cost)}` : '');
    case 'taxyear':
      return j(d.daysRented != null ? `${d.daysRented} days rented` : '', d.interest1098 != null ? `interest ${money(d.interest1098)}` : '', d.filed ? `filed ${fmtD(d.filed)}` : '');
  }
  return '';
}

// ───────────────────────── view pieces ─────────────────────────
const bar = (titleText, back, right = '') => `
  <header class="bar">
    ${back ? `<a class="back" href="${back}" aria-label="Back">‹ Back</a>` : '<span></span>'}
    <h1>${esc(titleText)}</h1>
    <div class="bar-r">${right}</div>
  </header>`;

function lifeBar(l) {
  if (!l || l.pct == null) return '';
  const cls = l.pct >= 1 ? 'over' : l.pct >= 0.75 ? 'warn' : 'ok';
  return `<span class="life" title="${Math.round(l.pct * 100)}% of typical lifespan"><i class="${cls}" style="width:${Math.min(100, Math.round(l.pct * 100))}%"></i></span>`;
}

function row(r, extra = '') {
  const ph = photosOf(r.id)[0];
  const u = thumbUrl(ph);
  const thumb = u
    ? `<img class="rthumb" src="${u}" alt="">`
    : `<span class="rthumb ph">${ph ? 'PDF' : icon(TYPES[r.type].icon)}</span>`;
  const sub = subline(r);
  return `<a class="row" href="${href(r)}">${thumb}
    <span class="rmain"><b>${esc(title(r))}</b>${sub ? `<small>${esc(sub)}</small>` : ''}${extra}</span>
    <span class="chev" aria-hidden="true">›</span></a>`;
}

function photoBlock(ownerId, pid, heading, hi) {
  const list = photosOf(ownerId);
  const tiles = list
    .map((p) => {
      const u = thumbUrl(p);
      return `<button class="thumb" data-act="photo" data-id="${p.id}" aria-label="Open ${esc(p.caption || p.name || 'photo')}">
        ${u ? `<img src="${u}" alt="">` : `<span class="pdf">PDF</span>`}
        ${p.caption ? `<span class="cap">${esc(p.caption)}</span>` : ''}</button>`;
    })
    .join('');
  const attrs = `data-owner="${ownerId}" data-pid="${esc(pid)}" data-hi="${hi ? 1 : 0}"`;
  return `<section class="card">
    <h3>${esc(heading)}${list.length ? ` <span class="count">${list.length}</span>` : ''}</h3>
    ${tiles ? `<div class="thumbs">${tiles}</div>` : ''}
    <div class="btnrow">
      <label class="btn">${icon('camera')} Take photo
        <input class="vh" type="file" accept="image/*" capture="environment" ${attrs}></label>
      <label class="btn ghost">Choose file
        <input class="vh" type="file" accept="image/*,application/pdf" multiple ${attrs}></label>
    </div>
  </section>`;
}

function fieldValue(f, v, r) {
  switch (f.t) {
    case 'len': return esc(fmtLen(v));
    case 'inches': return esc(trimNum(v) + '″');
    case 'money': return esc(money(v));
    case 'date': return esc(fmtD(v));
    case 'tel': return `<a href="tel:${esc(String(v).replace(/[^\d+*#,;]/g, ''))}">${esc(v)}</a>`;
    case 'email': return `<a href="mailto:${esc(v)}">${esc(v)}</a>`;
    case 'url': return `<a href="${esc(safeUrl(v))}" target="_blank" rel="noopener">${esc(String(v).replace(/^https?:\/\//, ''))}</a>`;
    case 'ref': {
      const t = recs.get(v);
      return t ? `<a href="${href(t)}">${esc(title(t))}</a>` : '<span class="muted">(removed)</span>';
    }
    case 'textarea': return `<span class="pre">${esc(v)}</span>`;
    default: return f.mono ? `<span class="mono">${esc(v)}</span>` : esc(v);
  }
}

function fieldCards(r) {
  let out = '';
  let head = 'Details';
  let rows = '';
  const flush = () => {
    if (rows) out += `<section class="card"><h3>${esc(head)}</h3><dl>${rows}</dl></section>`;
    rows = '';
  };
  for (const f of TYPES[r.type].fields) {
    if (f.section) {
      flush();
      head = f.section;
      continue;
    }
    const v = r.data[f.k];
    if (v == null || v === '') continue;
    rows += `<div><dt>${esc(f.label)}</dt><dd>${fieldValue(f, v, r)}</dd></div>`;
  }
  flush();
  return out;
}

// ───────────────────────── views ─────────────────────────
function portfolio(props) {
  let value = 0, equity = 0, net = 0, any = false, anyVal = false;
  const y = today().getFullYear();
  for (const r of props) {
    const P = position(r.id);
    const L = ledger(r.id, y);
    if (P.val) {
      anyVal = true;
      value += P.val.value;
      equity += P.equity;
    }
    if (L.rows.length) any = true;
    net += L.net;
  }
  if (!any && !anyVal) return '';
  return `<section class="card stat">
    ${anyVal ? `<div><b>${esc(money(Math.round(value)).replace(/\.00$/, ''))}</b><small>total value</small></div>
    <div><b>${esc(signed(Math.round(equity)).replace(/\.00$/, ''))}</b><small>equity</small></div>` : ''}
    ${any ? `<div><b>${esc(signed(Math.round(net)).replace(/\.00$/, ''))}</b><small>cash flow ${y}</small></div>` : ''}
  </section>`;
}

function viewHome() {
  lastPid = null;
  const props = ofType('property').sort(byTitle);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const cards = props
    .map((r) => {
      const n = [...recs.values()].filter((x) => x.propertyId === r.id && x.id !== r.id).length;
      const ids = new Set([...recs.values()].filter((x) => x.propertyId === r.id).map((x) => x.id));
      const np = [...photos.values()].filter((p) => ids.has(p.ownerId)).length;
      const u = thumbUrl(photosOf(r.id)[0]);
      const due = upcoming(r.id).length;
      return `<a class="prop" href="#/p/${r.id}">
        ${u ? `<img class="cover" src="${u}" alt="">` : `<span class="cover ph">${icon('home')}</span>`}
        <span class="rmain"><b>${esc(title(r))}</b><small>${esc(subline(r))}</small>
          <small>${n} item${n === 1 ? '' : 's'} · ${np} photo${np === 1 ? '' : 's'}${due ? ` · <em>${due} coming up</em>` : ''}</small></span>
        <span class="chev" aria-hidden="true">›</span></a>`;
    })
    .join('');
  return `${bar('Property Book', null, `<a class="iconbtn" href="#/settings" aria-label="Backup and settings">${icon('gear')}</a>`)}
  <main class="wrap">
    <div id="nag"></div>
    ${portfolio(props)}
    ${
      props.length
        ? `<div class="list">${cards}</div>`
        : `<section class="empty"><span class="big">${icon('home')}</span>
            <h2>Everything about your rental, in your pocket</h2>
            <p>Appliances and model numbers, room and window measurements, utilities, service providers, trash days, the plat and public records — with photos, stored on this phone.</p></section>`
    }
    <a class="btn block" href="#/p/_/property/new">+ Add a property</a>
    <div class="list gap">
      <a class="row" href="#/p/_/provider"><span class="rthumb ph">${icon('person')}</span>
        <span class="rmain"><b>Service providers</b><small>${ofType('provider').length} saved · shared across properties</small></span><span class="chev">›</span></a>
      <a class="row" href="#/settings"><span class="rthumb ph">${icon('gear')}</span>
        <span class="rmain"><b>Backup &amp; settings</b><small>Save a copy of everything to Files or iCloud Drive</small></span><span class="chev">›</span></a>
    </div>
    ${
      standalone
        ? ''
        : `<p class="hint">To install on iPhone: open this page in Safari, tap <b>Share</b>, then <b>Add to Home Screen</b>. Always use the Home Screen icon afterwards — its data is kept separately from Safari.</p>`
    }
  </main>`;
}

function viewDash(pid) {
  lastPid = pid;
  const r = recs.get(pid);
  const d = r.data;
  const addr = [d.address, [d.city, d.state].filter(Boolean).join(', '), d.zip].filter(Boolean).join(', ');
  const facts = [
    d.beds && `${d.beds} bd`, d.baths && `${d.baths} ba`,
    d.sqft && `${Number(d.sqft).toLocaleString()} sq ft`, d.yearBuilt && `built ${d.yearBuilt}`,
  ].filter(Boolean).join(' · ');
  const u = thumbUrl(photosOf(pid)[0]);
  const up = upcoming(pid);
  const plat = ofType('document', pid).find((x) => x.data.kind === 'Plat');
  const tiles = SECTIONS.map((t) => {
    const n = ofType(t, pid).length;
    return `<a class="tile" href="#/p/${pid}/${t}">${icon(TYPES[t].icon)}<b>${esc(TYPES[t].plural)}</b><small>${n || 'None yet'}</small></a>`;
  }).join('');
  return `${bar(title(r), '#/', `<a class="textbtn" href="#/p/${pid}/property/${pid}">Details</a>`)}
  <main class="wrap">
    <section class="hero">
      ${u ? `<img class="cover" src="${u}" alt="">` : `<span class="cover ph">${icon('home')}</span>`}
      <div><h2>${esc(title(r))}</h2>
        ${addr ? `<a class="addr" href="https://maps.apple.com/?q=${encodeURIComponent(addr)}" target="_blank" rel="noopener">${esc(addr)}</a>` : ''}
        ${facts ? `<small>${esc(facts)}</small>` : ''}</div>
    </section>
    <input id="q" class="search" type="search" placeholder="Search this property" autocomplete="off" autocapitalize="off" data-pid="${pid}">
    <div id="results"></div>
    <div id="dash">
      ${
        up.length
          ? `<section class="card"><h3>Coming up</h3>${up
              .map((x) => `<a class="up ${x.warn ? 'warn' : ''}" href="${href(x.r)}"><b>${esc(relDay(x.date))}</b><span>${esc(x.label)}</span></a>`)
              .join('')}</section>`
          : ''
      }
      <div class="tiles">
        <a class="tile wide" href="#/p/${pid}/finance">${icon('dollar')}<b>Finances</b><small>${esc(finLine(pid))}</small></a>
        ${tiles}
        <a class="tile" href="#/p/_/provider">${icon('person')}<b>Service providers</b><small>${ofType('provider').length || 'None yet'}</small></a>
        <a class="tile" href="#/p/${pid}/property/${pid}">${icon('home')}<b>Property details</b><small>Parcel, insurance, HOA</small></a>
      </div>
      ${
        plat
          ? `<div class="list gap">${row(plat)}</div>`
          : `<a class="btn ghost block" href="#/p/${pid}/document/new?kind=Plat&title=Official%20plat">+ Add the official plat</a>`
      }
    </div>
  </main>`;
}

function listBack(pid, type) {
  if (type === 'property') return '#/';
  if (TYPES[type].global) return lastPid && recs.has(lastPid) ? `#/p/${lastPid}` : '#/';
  if (TYPES[type].fin) return `#/p/${pid}/finance`;
  return `#/p/${pid}`;
}

function viewList(pid, type) {
  const T = TYPES[type];
  let items = ofType(type, pid);
  if (['service', 'txn', 'valuation'].includes(type)) items.sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)));
  else if (type === 'schedule')
    items.sort((a, b) => (nextOccur(a.data.start, a.data.freq) ?? 9e15) - (nextOccur(b.data.start, b.data.freq) ?? 9e15));
  else if (type === 'note')
    items.sort((a, b) => CLOSED.includes(a.data.status) - CLOSED.includes(b.data.status) || String(a.data.target || '9').localeCompare(String(b.data.target || '9')) || byTitle(a, b));
  else if (type === 'provider') items.sort((a, b) => String(a.data.trade).localeCompare(String(b.data.trade)) || byTitle(a, b));
  else items.sort(byTitle);

  let top = '';
  if (type === 'service' && items.length) {
    const byYear = {};
    for (const r of items) {
      const y = String(r.data.date || '').slice(0, 4) || '—';
      byYear[y] = (byYear[y] || 0) + (Number(r.data.cost) || 0);
    }
    top = `<section class="card"><h3>Spend by year</h3><dl>${Object.keys(byYear).sort().reverse()
      .map((y) => `<div><dt>${esc(y)}</dt><dd>${esc(money(byYear[y]))}</dd></div>`).join('')}</dl></section>`;
  }
  if (type === 'pubrec')
    top = `<a class="btn ghost block" href="#/p/${pid}/guide">Where to find public records</a>`;
  if (type === 'valuation') {
    const p = recs.get(pid).data;
    const latest = items[0]?.data.value;
    top = p.purchasePrice != null
      ? `<section class="card"><h3>Purchase</h3><dl>
          <div><dt>Purchase price</dt><dd>${esc(money(p.purchasePrice))}</dd></div>
          <div><dt>Purchase date</dt><dd>${esc(fmtD(p.purchased) || '—')}</dd></div>
          ${p.closingCosts ? `<div><dt>Closing costs</dt><dd>${esc(money(p.closingCosts))}</dd></div>` : ''}
          ${latest != null ? `<div class="total"><dt>Change to latest estimate</dt><dd>${esc(signed(latest - p.purchasePrice))} (${esc(trimNum(((latest - p.purchasePrice) / p.purchasePrice) * 100))}%)</dd></div>` : ''}</dl>
          <a class="btn ghost" href="#/p/${pid}/property/${pid}/edit">Edit purchase details</a></section>`
      : `<a class="btn ghost block" href="#/p/${pid}/property/${pid}/edit">Add the purchase price and date</a>`;
  }
  if (type === 'note' && items.length) {
    const open = items.filter((r) => !CLOSED.includes(r.data.status));
    const cost = open.reduce((n, r) => n + (Number(r.data.cost) || 0), 0);
    if (cost) top = `<section class="card stat"><div><b>${esc(money(cost))}</b><small>estimated cost of ${open.length} open item${open.length === 1 ? '' : 's'}</small></div></section>`;
  }
  if (type === 'schedule' && items.length)
    top = `<button class="btn ghost block" data-act="ics" data-pid="${pid}">${icon('calendar')} Add all to my Calendar</button>`;

  const rows = items.map((r) => row(r, r.type === 'asset' ? lifeBar(life(r.data)) : '')).join('');
  const addHref = `#/p/${pid}/${type}/new`;
  return `${bar(T.plural, listBack(pid, type), `<a class="textbtn" href="${addHref}">+ Add</a>`)}
  <main class="wrap">
    ${top}
    ${
      items.length
        ? `<div class="list">${rows}</div>`
        : `<section class="empty"><span class="big">${icon(T.icon)}</span><p>${esc(T.empty || '')}</p></section>`
    }
    <a class="btn block" href="${addHref}">+ Add ${esc(T.label.toLowerCase())}</a>
  </main>`;
}

function detailBack(r) {
  if (r.type === 'property') return `#/p/${r.id}`;
  if (r.parentId && recs.has(r.parentId)) return href(recs.get(r.parentId));
  return `#/p/${pidOf(r)}/${r.type}`;
}

function viewDetail(r) {
  const T = TYPES[r.type];
  const d = r.data;
  const pid = pidOf(r);
  let special = '';

  if (r.type === 'asset') {
    const l = life(d);
    if (l) {
      const lines = [`Installed ${fmtD(d.installed)} — ${trimNum(Math.round(l.age * 10) / 10)} years old`];
      if (l.replaceBy)
        lines.push(
          l.left >= 0
            ? `Typical lifespan ${d.lifespan} yrs — plan replacement around ${l.replaceBy.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })} (${trimNum(Math.round(l.left * 10) / 10)} yrs left)`
            : `Past its typical ${d.lifespan}-year lifespan by ${trimNum(Math.round(-l.left * 10) / 10)} yrs — budget for replacement`
        );
      special += `<section class="card"><h3>Age</h3>${lifeBar(l)}${lines.map((x) => `<p>${esc(x)}</p>`).join('')}</section>`;
    }
  }
  if (r.type === 'room' && d.length && d.width) {
    const area = (d.length * d.width) / 144;
    const perim = (2 * (d.length + d.width)) / 12;
    const wall = d.ceiling ? (2 * (d.length + d.width) * d.ceiling) / 144 : null;
    special += `<section class="card stat"><div><b>${esc(trimNum(area))}</b><small>sq ft floor</small></div>
      <div><b>${esc(trimNum(perim))}</b><small>ft perimeter</small></div>
      ${wall ? `<div><b>${esc(trimNum(wall))}</b><small>sq ft walls (gross)</small></div>` : ''}</section>`;
  }
  if (r.type === 'schedule') {
    const n = nextOccur(d.start, d.freq);
    special += `<section class="card"><h3>Next</h3><p class="lead">${n ? esc(relDay(n)) : 'No upcoming date'}</p>
      <button class="btn ghost" data-act="ics" data-id="${r.id}">${icon('calendar')} Add to my Calendar</button></section>`;
  }
  if (r.type === 'loan') {
    const st = loanState(d, today().getFullYear());
    const total = (st.pmt || 0) + (Number(d.escrow) || 0);
    const rows = [
      st.balance != null && ['Estimated balance today', money(st.balance)],
      st.pmt && ['Principal & interest', money(st.pmt) + (d.pi ? '' : ' (calculated)')],
      total && d.escrow && ['Total monthly payment', money(total)],
      st.payoff && ['Paid off', st.payoff.toLocaleDateString(undefined, { month: 'short', year: 'numeric' })],
      st.interest != null && [`Interest in ${today().getFullYear()} (est.)`, money(st.interest)],
    ].filter(Boolean);
    if (rows.length)
      special += `<section class="card"><h3>Where it stands</h3><dl>${rows.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`).join('')}</dl>
        ${st.pmt ? `<button class="btn ghost" data-act="paymort" data-id="${r.id}">Record this month’s payment</button>` : ''}
        <p class="hint">Estimates assume every payment was made on schedule with nothing extra. Enter a balance from a statement for an exact figure; use the lender’s Form 1098 for taxes.</p></section>`;
  }
  if (r.type === 'taxyear' && d.year)
    special += `<a class="btn block" href="#/p/${pid}/tax?y=${Number(d.year)}">Open the ${Number(d.year)} tax report</a>`;
  if (r.type === 'lease' && d.rent != null)
    special += `<a class="btn ghost block" href="${rentLink(r)}">Record rent received</a>`;
  if (r.type === 'pubrec' && d.url)
    special += `<a class="btn block" href="${esc(safeUrl(d.url))}" target="_blank" rel="noopener">Open record</a>`;

  let children = '';
  if (r.type === 'room') {
    const ops = kids(r.id).filter((x) => x.type === 'opening').sort(byTitle);
    const here = ofType('asset', pid).filter((x) => x.data.room === r.id).sort(byTitle);
    children += `<section class="card"><h3>Windows &amp; doors <span class="count">${ops.length}</span></h3>
      ${ops.length ? `<div class="list in">${ops.map((x) => row(x)).join('')}</div>` : ''}
      <a class="btn ghost" href="#/p/${pid}/opening/new?parent=${r.id}">+ Add window or door</a></section>`;
    if (here.length)
      children += `<section class="card"><h3>In this room</h3><div class="list in">${here.map((x) => row(x)).join('')}</div></section>`;
  }
  if (r.type === 'asset') {
    const hist = ofType('service', pid).filter((x) => x.data.asset === r.id)
      .sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)));
    children += `<section class="card"><h3>Service history <span class="count">${hist.length}</span></h3>
      ${hist.length ? `<div class="list in">${hist.map((x) => row(x)).join('')}</div>` : ''}
      <a class="btn ghost" href="#/p/${pid}/service/new?asset=${r.id}">+ Log service</a></section>`;
  }
  if (r.type === 'provider') {
    const jobs = [...recs.values()].filter((x) => x.type === 'service' && x.data.provider === r.id)
      .sort((a, b) => String(b.data.date).localeCompare(String(a.data.date)));
    if (jobs.length)
      children += `<section class="card"><h3>Past jobs <span class="count">${jobs.length}</span></h3><div class="list in">${jobs.map((x) => row(x)).join('')}</div></section>`;
  }

  const photoHeading =
    r.type === 'document' ? 'Pages & files' : r.type === 'taxyear' ? 'Forms (1098, escrow statement, 1099s)' : r.type === 'txn' ? 'Receipt' : r.type === 'asset' ? 'Photos (nameplate, unit, receipts)' : 'Photos';
  return `${bar(T.label, detailBack(r), `<a class="textbtn" href="${href(r)}/edit">Edit</a>`)}
  <main class="wrap">
    <div class="dhead"><h2>${esc(title(r))}</h2>${subline(r) ? `<small>${esc(subline(r))}</small>` : ''}</div>
    ${special}
    ${photoBlock(r.id, pid, photoHeading, r.type === 'document')}
    ${fieldCards(r)}
    ${children}
    <button class="btn danger ghost block" data-act="delete" data-id="${r.id}">Delete ${esc(T.label.toLowerCase())}</button>
  </main>`;
}

function fieldInput(f, v, pid) {
  const a = `id="f_${f.k}" name="${f.k}" ${f.req ? 'required' : ''} ${f.ph ? `placeholder="${esc(f.ph)}"` : ''}`;
  const val = v ?? '';
  switch (f.t) {
    case 'textarea':
      return `<textarea ${a} rows="3">${esc(val)}</textarea>`;
    case 'select': {
      const opts = f.options.includes(val) || val === '' ? f.options : [val, ...f.options];
      return `<select ${a}><option value=""></option>${opts
        .map((o) => `<option ${o === val ? 'selected' : ''}>${esc(o)}</option>`).join('')}</select>`;
    }
    case 'ref': {
      const opts = ofType(f.ref, pid).sort(byTitle);
      return `<select ${a}><option value=""></option>${opts
        .map((o) => `<option value="${o.id}" ${o.id === val ? 'selected' : ''}>${esc(title(o))}</option>`).join('')}</select>`;
    }
    case 'len': {
      const ft = val === '' ? '' : Math.floor(val / 12);
      const inch = val === '' ? '' : Math.round((val - ft * 12) * 100) / 100;
      return `<span class="len"><input id="f_${f.k}" name="${f.k}__ft" type="number" inputmode="numeric" min="0" step="1" value="${ft}" aria-label="${esc(f.label)} feet"><i>ft</i>
        <input name="${f.k}__in" type="number" inputmode="decimal" min="0" step="any" value="${inch}" aria-label="${esc(f.label)} inches"><i>in</i></span>`;
    }
    case 'number': case 'money': case 'inches':
      return `<input ${a} type="number" inputmode="decimal" step="any" value="${esc(val)}">`;
    case 'date':
      return `<input ${a} type="date" value="${esc(val)}">`;
    case 'tel':
      return `<input ${a} type="tel" autocomplete="off" value="${esc(val)}">`;
    case 'email':
      return `<input ${a} type="email" autocapitalize="off" autocomplete="off" value="${esc(val)}">`;
    case 'url':
      return `<input ${a} type="text" inputmode="url" autocapitalize="off" autocorrect="off" spellcheck="false" value="${esc(val)}">`;
    default:
      return `<input ${a} type="text" ${f.inputmode ? `inputmode="${f.inputmode}"` : ''} ${f.mono ? 'autocapitalize="characters" autocorrect="off" spellcheck="false" class="mono"' : ''} value="${esc(val)}">`;
  }
}

function viewForm(pid, type, r, q) {
  const T = TYPES[type];
  const data = r ? r.data : q; // new records can be prefilled from the link
  const parent = r ? r.parentId : q.parent || '';
  const back = r
    ? href(r)
    : parent && recs.has(parent) ? href(recs.get(parent)) : type === 'property' ? '#/' : `#/p/${pid}/${type}`;
  let body = '';
  let open = false;
  for (const f of T.fields) {
    if (f.section) {
      body += `${open ? '</fieldset>' : ''}<fieldset><legend>${esc(f.section)}</legend>`;
      open = true;
      continue;
    }
    if (!open) {
      body += '<fieldset>';
      open = true;
    }
    body += `<div class="field"><label for="f_${f.k}">${esc(f.label)}${f.req ? ' <span class="req">required</span>' : ''}</label>${fieldInput(f, data[f.k], pid)}</div>`;
  }
  body += '</fieldset>';
  return `${bar((r ? 'Edit ' : 'New ') + T.label.toLowerCase(), back, '')}
  <main class="wrap">
    <form id="form" data-pid="${esc(pid)}" data-type="${type}" data-id="${r ? r.id : ''}" data-parent="${esc(parent)}" novalidate>
      ${body}
      ${r ? '' : '<p class="hint">You can add photos right after saving.</p>'}
      <div class="btnrow sticky"><a class="btn ghost" href="${back}">Cancel</a><button class="btn" type="submit">Save</button></div>
    </form>
  </main>`;
}

const rentLink = (lease) =>
  `#/p/${lease.propertyId}/txn/new?kind=Income&category=Rent&amount=${lease.data.rent}&party=${encodeURIComponent(lease.data.tenant || '')}&date=${iso(today())}`;

function finLine(pid) {
  const P = position(pid);
  const L = ledger(pid, today().getFullYear());
  const parts = [];
  if (P.equity != null) parts.push(`${signed(Math.round(P.equity))} equity`);
  if (L.rows.length) parts.push(`${signed(Math.round(L.net))} cash flow this year`);
  return parts.join(' · ') || 'Value, mortgage, rent, income & expenses';
}

function viewFinance(pid, q) {
  lastPid = pid;
  const p = recs.get(pid).data;
  const thisYear = today().getFullYear();
  const y = Number(q.y) || thisYear;
  const P = position(pid);
  const L = ledger(pid, y);
  const loans = ofType('loan', pid);
  const lease = ofType('lease', pid).find((r) => r.data.status === 'Current');
  const t = iso(today());
  const years = new Set([thisYear, y]);
  for (const r of [...ofType('txn', pid), ...ofType('service', pid)]) {
    const d = parseD(r.data.date);
    if (d) years.add(d.getFullYear());
  }
  const line = (a, b, cls = '') => `<div class="${cls}"><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`;

  let pos = '';
  const fromPurchase = P.val?.note === 'Purchase price';
  if (p.purchasePrice != null)
    pos += line('Purchase price', money(p.purchasePrice)) +
      `<p class="hint">${esc([p.purchased ? 'Bought ' + fmtD(p.purchased) : '', p.closingCosts ? 'plus ' + money(p.closingCosts) + ' closing costs' : ''].filter(Boolean).join(', ') || 'Purchase date not entered')}</p>`;
  if (P.val) {
    if (!fromPurchase) pos += line('Estimated value', money(P.val.value)) + `<p class="hint">${esc(P.val.note)}</p>`;
    if (P.debt != null) pos += line('Owed on loans (est.)', signed(-P.debt)) + line('Equity', signed(P.equity), 'total');
    if (p.purchasePrice != null && P.val.note !== 'Purchase price') {
      const gain = P.val.value - p.purchasePrice;
      pos += line('Change since purchase', `${signed(gain)} (${trimNum((gain / p.purchasePrice) * 100)}%)`);
    }
    if (fromPurchase) pos += '<p class="hint">Equity uses the purchase price until you add a value estimate.</p>';
  } else if (P.debt != null) pos += line('Owed on loans (est.)', money(P.debt));

  const interest = loans.map((l) => loanState(l.data, y).interest).filter((v) => v != null);
  const cats = (o) => Object.entries(o).sort((a, b) => b[1] - a[1]).map(([k, v]) => line(k, money(v))).join('');
  const mon = L.months.map((m, i) => (m.inc || m.exp
    ? `<tr><th>${new Date(y, i, 1).toLocaleDateString(undefined, { month: 'short' })}</th><td>${esc(money(m.inc))}</td><td>${esc(money(m.exp))}</td><td class="${m.inc - m.exp < 0 ? 'neg' : ''}">${esc(signed(m.inc - m.exp))}</td></tr>`
    : '')).join('');
  const loanBtn = loans.find((l) => loanState(l.data, y).pmt);
  const link = (type, n) => `<a class="row" href="#/p/${pid}/${type}"><span class="rthumb ph">${icon('dollar')}</span>
    <span class="rmain"><b>${esc(TYPES[type].plural)}</b><small>${n || 'None yet'}</small></span><span class="chev">›</span></a>`;

  return `${bar('Finances', `#/p/${pid}`)}
  <main class="wrap">
    <section class="card"><h3>Position today</h3>
      ${pos ? `<dl>${pos}</dl>` : '<p>Add a value estimate and the mortgage to see equity.</p>'}
      <div class="btnrow">${p.purchasePrice == null ? `<a class="btn ghost" href="#/p/${pid}/property/${pid}/edit">Add purchase price</a>` : ''}
      <a class="btn ghost" href="#/p/${pid}/valuation/new?date=${t}">Update value</a>
      ${loans.length ? '' : `<a class="btn ghost" href="#/p/${pid}/loan/new">Add mortgage</a>`}</div>
    </section>
    <div class="btnrow">
      ${lease ? `<a class="btn" href="${rentLink(lease)}">Record rent</a>` : `<a class="btn" href="#/p/${pid}/txn/new?kind=Income&date=${t}">+ Income</a>`}
      <a class="btn ghost" href="#/p/${pid}/txn/new?kind=Expense&date=${t}">+ Expense</a>
    </div>
    ${loanBtn ? `<button class="btn ghost block" data-act="paymort" data-id="${loanBtn.id}">Record this month’s mortgage payment</button>` : ''}
    <div class="chips">${[...years].sort((a, b) => b - a).map((v) => `<a class="${v === y ? 'on' : ''}" href="#/p/${pid}/finance?y=${v}">${v}</a>`).join('')}</div>
    <section class="card"><h3>${y}${y === thisYear ? ' so far' : ''}</h3>
      ${L.rows.length ? `<dl>
        ${line('Income', money(L.income))}
        ${line('Operating expenses', signed(-L.operating))}
        ${line('Net operating income', signed(L.noi), 'total')}
        ${line('Loan payments', signed(-L.debt))}
        ${L.capital ? line('Capital improvements', signed(-L.capital)) : ''}
        ${line('Net cash flow', signed(L.net), 'total ' + (L.net < 0 ? 'neg' : ''))}
        ${P.val && L.income ? line(`Return on value${y === thisYear ? ' (year to date)' : ''}`, trimNum((L.noi / P.val.value) * 100) + '%') : ''}
        ${interest.length ? line('Mortgage interest (est.)', money(interest.reduce((a, b) => a + b, 0))) : ''}
      </dl>` : `<p>Nothing recorded for ${y} yet.</p>`}
    </section>
    ${L.rows.length ? `
    ${Object.keys(L.inCat).length ? `<section class="card"><h3>Income by category</h3><dl>${cats(L.inCat)}</dl></section>` : ''}
    ${Object.keys(L.exCat).length ? `<section class="card"><h3>Expenses by category</h3><dl>${cats(L.exCat)}</dl></section>` : ''}
    <section class="card"><h3>By month</h3><table class="fin"><thead><tr><th></th><th>In</th><th>Out</th><th>Net</th></tr></thead><tbody>${mon}</tbody></table></section>
    <button class="btn ghost block" data-act="csv" data-pid="${pid}" data-y="${y}">Export ${y} as a spreadsheet (CSV)</button>` : ''}
    <a class="btn block" href="#/p/${pid}/tax?y=${y}">${y} year-end tax report</a>
    <div class="list">
      ${link('txn', ofType('txn', pid).length)}${link('lease', ofType('lease', pid).length)}
      ${link('loan', loans.length)}${link('valuation', ofType('valuation', pid).length)}
      ${link('taxyear', ofType('taxyear', pid).length)}
    </div>
    <p class="hint">Costs entered in the Service &amp; repair log are included here automatically. “Net operating income” is income minus running costs, before loan payments and capital improvements. “Return on value” is that figure divided by the estimated value.</p>
  </main>`;
}

// ───────────────────────── taxes ─────────────────────────
// A record-keeping worksheet laid out like IRS Schedule E (Form 1040) Part I.
// Virginia has no separate rental form: its return starts from federal
// adjusted gross income, so these same figures carry through.

// Straight-line building depreciation with the mid-month convention:
// 27.5 years for residential rental, 39 for commercial.
function depreciation(p, y) {
  const placed = parseD(p.placedInService) || parseD(p.purchased);
  const basis =
    p.basisOverride != null ? Number(p.basisOverride)
    : p.purchasePrice != null && p.landValue != null ? Number(p.purchasePrice) + (Number(p.closingCosts) || 0) - Number(p.landValue)
    : null;
  const missing = [];
  if (!placed) missing.push('the date it was first available for rent');
  if (basis == null) missing.push(p.purchasePrice == null ? 'the purchase price' : 'the land value');
  const life = p.schedEType === 'Commercial' ? 39 : 27.5;
  const out = { amount: 0, basis, placed, life, missing };
  if (p.schedEType === 'Land') return { ...out, missing: [] };
  if (missing.length || basis <= 0 || y < placed.getFullYear()) return out;
  const annual = basis / life;
  const first = (annual * (12.5 - (placed.getMonth() + 1))) / 12;
  const yrs = y - placed.getFullYear();
  out.annual = annual;
  out.amount = yrs === 0 ? first : Math.max(0, Math.min(annual, basis - (first + annual * (yrs - 1))));
  return out;
}

// $600 through 2025; $2,000 for payments from 2026 (indexed for inflation from 2027).
const threshold1099 = (y) => (y >= 2026 ? 2000 : 600);
// Deadlines that land on a weekend move to the next Monday.
const dueDate = (y, m, d) => {
  const t = new Date(y, m - 1, d);
  const w = t.getDay();
  return fmtD(addDays(t, w === 6 ? 2 : w === 0 ? 1 : 0));
};

function taxData(pid, y) {
  const prop = recs.get(pid);
  const p = prop.data;
  const L = ledger(pid, y);
  const tyRec = ofType('taxyear', pid).find((r) => Number(r.data.year) === y);
  const t = tyRec?.data || {};
  const ex = L.exCat;
  const flags = [];

  if (!tyRec) flags.push('Year-end figures are not entered yet: days rented, Form 1098 interest, and what escrow actually paid.');
  if (!p.schedEType) flags.push('Choose the Schedule E property type under Property details → Tax.');
  if (p.ownership === 'Multi-member LLC / partnership')
    flags.push('A multi-member LLC reports on a partnership return (federal Form 1065, Virginia Form 502), not on Schedule E.');

  // line 12 — mortgage interest
  const loans = ofType('loan', pid);
  let interest = 0, interestNote = '';
  if (t.interest1098 != null) {
    interest = Number(t.interest1098);
    interestNote = 'From Form 1098';
  } else if (loans.length) {
    interest = loans.map((l) => loanState(l.data, y).interest || 0).reduce((a, b) => a + b, 0);
    interestNote = 'ESTIMATE — replace with Form 1098 box 1';
    flags.push('Mortgage interest is an estimate. Enter the amount from the lender’s Form 1098.');
  }

  // escrow deposits are not deductible; what the servicer paid out is
  const escrow = ex[ESCROW_CAT] || 0;
  if (escrow && t.escrowTaxes == null && t.escrowInsurance == null)
    flags.push(`${money(escrow)} went into escrow. Only the taxes and insurance the servicer actually paid are deductible — enter them from the year-end escrow statement.`);

  const dep = depreciation(p, y);
  if (dep.missing.length) flags.push(`Depreciation cannot be worked out until you add ${dep.missing.join(' and ')} under Property details.`);

  if (tyRec && t.daysRented == null) flags.push('Enter the number of days rented at fair rent (Schedule E line 2).');
  const personal = Number(t.daysPersonal) || 0;
  if (personal > Math.max(14, 0.1 * (Number(t.daysRented) || 0)))
    flags.push('Personal use is more than 14 days or 10% of rented days — vacation-home limits on deductions may apply.');
  if (t.daysRented != null && Number(t.daysRented) < 15 && personal > 0)
    flags.push('Rented fewer than 15 days with personal use — the income may not be reportable and expenses not deductible.');

  const lines = SCHEDULE_E.map(([n, label, cats]) => {
    let amount = cats.reduce((s, c) => s + (ex[c] || 0), 0);
    let note = '';
    if (n === 9 && t.escrowInsurance) { amount += Number(t.escrowInsurance); note = 'Includes premiums paid from escrow'; }
    if (n === 12) { amount = interest; note = interestNote; }
    if (n === 16 && t.escrowTaxes) { amount += Number(t.escrowTaxes); note = 'Includes real estate tax paid from escrow'; }
    if (n === 18) { amount = dep.amount; note = dep.amount ? `Building only: ${money(dep.basis)} over ${dep.life} years` : ''; }
    if (n === 19) note = cats.filter((c) => ex[c]).map((c) => `${c} ${money(ex[c])}`).join('; ');
    if (n === 13 && amount && !note) note = 'Interest paid to anyone other than a bank, or with no Form 1098';
    return { n: n === 13 && y >= 2026 ? '13b' : n, label, amount, note };
  });
  const expenses = lines.reduce((s, l) => s + l.amount, 0);

  const improvements = L.rows.filter((r) => CAPITAL_CATS.includes(r.cat));
  if (improvements.length)
    flags.push(`${improvements.length} capital improvement${improvements.length === 1 ? '' : 's'} (${money(L.capital)}) must be depreciated over time rather than deducted this year. Items of $2,500 or less per invoice may qualify for the de minimis safe harbor election — ask your preparer.`);

  // who was paid for services, for the Form 1099-NEC check
  const skip = new Set([...DEBT_CATS, ESCROW_CAT, 'Property tax', 'Insurance', 'Utilities', 'HOA dues', 'Other interest']);
  const by = {};
  for (const r of L.rows) if (r.kind === 'Expense' && r.party && !skip.has(r.cat)) by[r.party] = (by[r.party] || 0) + r.amt;
  const limit = threshold1099(y);
  const payees = Object.entries(by).sort((a, b) => b[1] - a[1]).map(([name, total]) => ({ name, total, over: total >= limit }));
  const over = payees.filter((x) => x.over).length;
  if (over && !['Yes', 'Not needed'].includes(t.issued1099))
    flags.push(`${over} provider${over === 1 ? ' was' : 's were'} paid ${money(limit)} or more. If your rental counts as a business, Form 1099-NEC may be due by ${dueDate(y + 1, 1, 31)} for unincorporated providers not paid by card.`);

  const noReceipt = L.rows.filter((r) => r.kind === 'Expense' && !photosOf(r.id).length).length;
  if (noReceipt) flags.push(`${noReceipt} expense${noReceipt === 1 ? ' has' : 's have'} no receipt photo attached.`);

  return { prop, p, y, L, t, tyRec, lines, income: L.income, expenses, net: L.income - expenses, dep, improvements, payees, limit, flags, escrow, principalAndInterest: L.debt };
}

function vaNotes(p, y) {
  const n = y + 1;
  const resident = p.vaResident !== 'No';
  const dates = [
    [dueDate(n, 1, 31), 'Form 1098 arrives from the lender. Form 1099-NEC due to providers and the IRS, if required.'],
    [dueDate(n, 4, 15), 'Federal return — Form 1040 with Schedule E.'],
    [dueDate(n, 5, 1), `Virginia return — ${resident ? 'Form 760 (resident)' : 'Form 763 (nonresident)'}. An automatic six-month extension covers filing, not payment: at least 90% of the tax is still due by this date.`],
    ['Quarterly', `Estimated tax if you expect to owe. Federal: Apr 15 · Jun 15 · Sep 15 · Jan 15. Virginia Form 760ES: May 1 · Jun 15 · Sep 15 · Jan 15${y >= 2026 ? ', required when you expect to owe more than $1,000' : ''}.`],
    ['Set locally', `Real estate tax to ${p.county ? p.county + ' County / the city' : 'the county or city'}, usually in two installments. Deductible on line 16 in the year paid.`],
  ];
  const notes = [
    'Virginia has no separate rental schedule. Its return starts from federal adjusted gross income, so the Schedule E result carries straight through.',
    'Virginia follows the federal tax code as of a fixed date (December 31, 2025) and does not follow federal bonus depreciation. If your preparer takes bonus depreciation on appliances or improvements, the difference is adjusted on Virginia Schedule ADJ.',
  ];
  if (!resident)
    notes.push(
      'Rent from Virginia property is Virginia-source income. A nonresident whose income reaches the filing threshold reports it on Form 763.',
      'Your home state normally gives a credit for the Virginia tax. Residents of Arizona, California, Oregon and the District of Columbia instead claim the credit on the Virginia return (Schedule OSC).',
      'Nonresidents who rent out Virginia real property register with Virginia Tax on Form R-5. A property manager must collect it from any nonresident owner receiving $600 or more a year.'
    );
  else if (p.state && p.state !== 'VA')
    notes.push(`Virginia taxes residents on income from every state. ${p.state} may also require a nonresident return for this property; the credit for tax paid there is claimed on Virginia Schedule OSC.`);
  notes.push('Local business license (BPOL): state law generally bars a locality from taxing an owner for renting out their own real property, but localities that had such a tax in 1974 may keep it, and transient lodging is not protected. Ask the commissioner of the revenue where the property sits.');
  if (p.schedEType === 'Vacation / short-term rental')
    notes.push('Stays of fewer than 30 days are subject to Virginia retail sales tax and local transient occupancy tax. A booking platform collects the sales tax on bookings it handles; you handle direct bookings. Most localities also require short-term rental registration.');
  notes.push('Keep receipts and this report at least three years after filing. Keep purchase, improvement and depreciation records for as long as you own the property, plus three years.');
  return { dates, notes };
}

const DISCLAIMER = 'This is a record-keeping worksheet to hand to a tax preparer or use alongside tax software. It is not tax advice and not a tax return; confirm current rules with the IRS, Virginia Tax or your preparer.';

// The report body, shared by the on-screen view and the exported file.
function taxSections(D) {
  const { p, y, t, dep } = D;
  const row = (a, b, cls = '') => `<div class="${cls}"><dt>${esc(a)}</dt><dd>${esc(b)}</dd></div>`;
  const va = vaNotes(p, y);
  const S = [];
  S.push(['Needs attention', D.flags.length ? `<ul>${D.flags.map((f) => `<li>${esc(f)}</li>`).join('')}</ul>` : '<p>Nothing outstanding.</p>']);
  S.push(['Property', `<dl>
    ${row('Address', [p.address, p.city, p.state, p.zip].filter(Boolean).join(', '))}
    ${row('Type of property', p.schedEType || '—')}
    ${row('Owned as', p.ownership || '—')}
    ${row('Fair rental days', t.daysRented ?? '—')}
    ${row('Personal use days', t.daysPersonal ?? '—')}</dl>`]);
  S.push([`Schedule E worksheet — ${y}`, `<dl>
    ${row('3  Rents received', money(D.income))}
    ${Object.entries(D.L.inCat).length > 1 ? Object.entries(D.L.inCat).map(([k, v]) => `<p class="hint">${esc(k)} ${esc(money(v))}</p>`).join('') : ''}
    ${D.lines.map((l) => row(`${l.n}  ${l.label}`, money(l.amount)) + (l.note ? `<p class="hint">${esc(l.note)}</p>` : '')).join('')}
    ${row('20  Total expenses', money(D.expenses), 'total')}
    ${row(`21  Net rental ${D.net < 0 ? 'loss' : 'income'}`, signed(D.net), 'total ' + (D.net < 0 ? 'neg' : ''))}</dl>`]);
  const not = [
    D.principalAndInterest ? row('Loan payments recorded', money(D.principalAndInterest)) + '<p class="hint">Principal is not deductible; the interest portion is on line 12.</p>' : '',
    D.escrow ? row('Paid into escrow', money(D.escrow)) + '<p class="hint">Deducted as the taxes and insurance actually paid out (lines 9 and 16).</p>' : '',
    D.L.capital ? row('Capital improvements', money(D.L.capital)) + '<p class="hint">Depreciated over time — listed below.</p>' : '',
  ].join('');
  if (not) S.push(['Recorded but not deducted above', `<dl>${not}</dl>`]);
  if (dep.basis != null && dep.placed)
    S.push(['Depreciation', `<dl>
      ${row('Depreciable basis (building)', money(dep.basis))}
      ${p.basisOverride == null ? `<p class="hint">Purchase price ${esc(money(p.purchasePrice))} + closing costs ${esc(money(p.closingCosts || 0))} − land ${esc(money(p.landValue))}. Not every closing cost is added to basis.</p>` : ''}
      ${row('Placed in service', fmtD(dep.placed))}
      ${row('Method', `Straight line, ${dep.life} years, mid-month`)}
      ${row(`Depreciation for ${y}`, money(dep.amount), 'total')}</dl>`]);
  if (D.improvements.length)
    S.push(['Capital improvements this year', `<table class="fin"><thead><tr><th>Date</th><th>What</th><th>Cost</th></tr></thead><tbody>${D.improvements
      .map((r) => `<tr><th>${esc(fmtD(r.date))}</th><td>${esc([r.notes, r.party].filter(Boolean).join(' — '))}</td><td>${esc(money(r.amt))}</td></tr>`).join('')}</tbody></table>`]);
  if (D.payees.length)
    S.push(['Paid to providers', `<dl>${D.payees.map((x) => row(x.name, money(x.total) + (x.over ? '  ← 1099 check' : ''), x.over ? 'total' : '')).join('')}</dl>
      <p class="hint">Form 1099-NEC threshold for ${y}: ${esc(money(D.limit))} per provider${y >= 2027 ? ' before the yearly inflation adjustment — check the current figure' : ''}.</p>`]);
  S.push(['Virginia and key dates', `<dl>${va.dates.map(([a, b]) => `<div><dt>${esc(a)}</dt><dd class="left">${esc(b)}</dd></div>`).join('')}</dl>
    <ul>${va.notes.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`]);
  return S;
}

function viewTax(pid, q) {
  lastPid = pid;
  const thisYear = today().getFullYear();
  const y = Number(q.y) || thisYear;
  const D = taxData(pid, y);
  const years = new Set([thisYear, thisYear - 1, y]);
  for (const r of [...ofType('txn', pid), ...ofType('service', pid)]) {
    const d = parseD(r.data.date);
    if (d) years.add(d.getFullYear());
  }
  const figures = D.tyRec ? `${href(D.tyRec)}/edit` : `#/p/${pid}/taxyear/new?year=${y}`;
  const S = taxSections(D);
  return `${bar('Tax report', `#/p/${pid}/finance?y=${y}`)}
  <main class="wrap">
    <div class="chips">${[...years].sort((a, b) => b - a).map((v) => `<a class="${v === y ? 'on' : ''}" href="#/p/${pid}/tax?y=${v}">${v}</a>`).join('')}</div>
    <section class="card ${D.flags.length ? 'attn' : ''}"><h3>${S[0][0]}${D.flags.length ? ` <span class="count">${D.flags.length}</span>` : ''}</h3>${S[0][1]}
      <div class="btnrow"><a class="btn" href="${figures}">Year-end figures</a>
      <a class="btn ghost" href="#/p/${pid}/property/${pid}/edit">Tax settings</a></div></section>
    ${S.slice(1).map(([h, body]) => `<section class="card"><h3>${esc(h)}</h3>${body}</section>`).join('')}
    <button class="btn block" data-act="taxpacket" data-pid="${pid}" data-y="${y}">Build ${y} tax packet</button>
    <p class="hint">The packet is one zip: this report, the Schedule E worksheet and every transaction as spreadsheets, plus all receipt photos for the year.</p>
    <button class="btn ghost block" data-act="taxreport" data-pid="${pid}" data-y="${y}">Share report only</button>
    <p class="hint">${esc(DISCLAIMER)}</p>
  </main>`;
}

const csvText = (rows) =>
  '﻿' + rows.map((l) => l.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(',')).join('\r\n');
const fileSafe = (s) => String(s).replace(/[^\w -]+/g, '').trim().replace(/\s+/g, '-') || 'item';

function taxFiles(pid, y) {
  const D = taxData(pid, y);
  const name = fileSafe(title(D.prop));
  const body = taxSections(D).map(([h, b]) => `<section><h2>${esc(h)}</h2>${b}</section>`).join('');
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title(D.prop))} — ${y} rental tax report</title><style>
body{font:15px/1.45 -apple-system,Helvetica,Arial,sans-serif;color:#1b2624;max-width:720px;margin:0 auto;padding:24px}
h1{font-size:22px;margin:0 0 4px}h2{font-size:13px;text-transform:uppercase;letter-spacing:.05em;color:#555;border-bottom:1px solid #ccc;padding-bottom:4px;margin:26px 0 8px}
dl{margin:0}dl>div{display:flex;justify-content:space-between;gap:16px;padding:5px 0;border-top:1px solid #eee}dt{color:#444}dd{margin:0;text-align:right;font-variant-numeric:tabular-nums}
dd.left{text-align:left;flex:1}dl>div.total{font-weight:700}.neg dd{color:#b3382c}.hint{font-size:12px;color:#666;margin:0 0 6px}
table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:5px 8px 5px 0;border-top:1px solid #eee;font-weight:400}td:last-child{text-align:right}
li{margin-bottom:6px}section{break-inside:avoid}.foot{margin-top:28px;font-size:12px;color:#666}
</style></head><body><h1>${esc(title(D.prop))} — ${y} rental tax report</h1>
<p class="hint">Prepared ${esc(fmtD(today()))} from Property Book records.</p>${body}<p class="foot">${esc(DISCLAIMER)}</p></body></html>`;
  const worksheet = csvText([
    ['Schedule E line', 'Description', 'Amount', 'Note'],
    [3, 'Rents received', D.income.toFixed(2), ''],
    ...D.lines.map((l) => [l.n, l.label, l.amount.toFixed(2), l.note]),
    [20, 'Total expenses', D.expenses.toFixed(2), ''],
    [21, 'Net rental income or (loss)', D.net.toFixed(2), ''],
  ]);
  const transactions = csvText([
    ['Date', 'Type', 'Category', 'Amount', 'Received from / paid to', 'Notes', 'Source', 'Receipt attached'],
    ...D.L.rows.map((r) => [r.date, r.kind, r.cat, r.amt.toFixed(2), r.party, r.notes, r.source, photosOf(r.id).length ? 'Yes' : 'No']),
  ]);
  return { D, name, html, worksheet, transactions };
}

async function buildTaxPacket(pid, y) {
  busy(true, 'Building tax packet…');
  let file, count = 0;
  try {
    const F = taxFiles(pid, y);
    const entries = [
      { name: `${y}-tax-report.html`, blob: new Blob([F.html], { type: 'text/html' }) },
      { name: `${y}-schedule-e-worksheet.csv`, blob: new Blob([F.worksheet], { type: 'text/csv' }) },
      { name: `${y}-transactions.csv`, blob: new Blob([F.transactions], { type: 'text/csv' }) },
    ];
    const addPhotos = async (owner, folder, label) => {
      let i = 0;
      for (const ph of photosOf(owner)) {
        const b = await db.get('blobs', ph.id);
        if (!b) continue;
        const ext = ph.mime === 'application/pdf' ? 'pdf' : 'jpg';
        entries.push({ name: `${folder}/${label}${i++ ? '-' + (i) : ''}-${ph.id.slice(0, 4)}.${ext}`, blob: b.blob });
        count++;
      }
    };
    for (const r of F.D.L.rows) await addPhotos(r.id, 'receipts', `${r.date}-${fileSafe(r.cat)}-${r.amt.toFixed(2)}`);
    if (F.D.tyRec) await addPhotos(F.D.tyRec.id, 'forms', `${y}-year-end`);
    file = new File([await makeZip(entries)], `${F.name}-${y}-tax-packet.zip`, { type: 'application/zip' });
  } catch (err) {
    busy(false);
    return toast('Could not build the packet: ' + err.message);
  }
  busy(false);
  const go = await ask({ title: 'Tax packet ready', text: `Report, two spreadsheets and ${count} receipt file${count === 1 ? '' : 's'}. Save it to Files or send it to your preparer.`, ok: 'Save or share', cancel: 'Cancel' });
  if (go) deliver(file);
}

function viewGuide(pid) {
  const d = recs.get(pid).data;
  const items = RECORD_GUIDE.map((g) => {
    let link = g.url;
    if (!link) {
      const place = g.city && d.city ? `${d.city} ${d.state || ''}` : d.county ? `${d.county} County ${d.state || ''}` : `${d.city || ''} ${d.state || ''}`;
      link = `https://www.google.com/search?q=${encodeURIComponent(`${place.trim()} ${g.q}`.trim())}`;
    }
    return `<section class="card"><h3>${esc(g.name)}</h3><p>${esc(g.what)}</p>
      <div class="btnrow"><a class="btn ghost" href="${esc(link)}" target="_blank" rel="noopener">${g.url ? 'Open site' : 'Search the web'}</a>
      <a class="btn ghost" href="#/p/${pid}/pubrec/new?kind=${encodeURIComponent(g.kind)}&title=${encodeURIComponent(g.name)}">Save a link</a></div></section>`;
  }).join('');
  return `${bar('Finding public records', `#/p/${pid}/pubrec`)}
  <main class="wrap">
    <p class="hint">Most property records are held by the county. Find the page for this parcel once, then use <b>Save a link</b> so it is one tap away next time.
    ${d.county ? '' : ` Add the <a href="#/p/${pid}/property/${pid}/edit">county</a> to this property for better searches.`}
    ${d.parcel ? ` Parcel number: <span class="mono">${esc(d.parcel)}</span>.` : ''}</p>
    ${items}
  </main>`;
}

async function viewSettings() {
  const last = (await db.get('meta', 'lastBackup'))?.value;
  let usage = '';
  try {
    const e = await navigator.storage.estimate();
    usage = `${(e.usage / 1048576).toFixed(1)} MB used on this device`;
  } catch {}
  let persisted = false;
  try {
    persisted = await navigator.storage.persisted();
  } catch {}
  const nRec = recs.size;
  return `${bar('Backup & settings', lastPid && recs.has(lastPid) ? `#/p/${lastPid}` : '#/')}
  <main class="wrap">
    <section class="card"><h3>Backup</h3>
      <p>Everything lives only on this phone. A backup is one zip file holding all properties and photos — save it to Files or iCloud Drive.</p>
      <dl><div><dt>Last backup</dt><dd>${last ? esc(new Date(last).toLocaleString()) : 'Never'}</dd></div>
      <div><dt>Contents</dt><dd>${nRec} record${nRec === 1 ? '' : 's'} · ${photos.size} photo${photos.size === 1 ? '' : 's'}</dd></div>
      ${usage ? `<div><dt>Storage</dt><dd>${esc(usage)}${persisted ? ' · protected' : ''}</dd></div>` : ''}</dl>
      <button class="btn block" data-act="backup">Create backup</button>
    </section>
    <section class="card"><h3>Restore</h3>
      <p>Load a backup file. This <b>replaces</b> everything currently in the app — use it on a new phone, or to undo a mistake.</p>
      <label class="btn ghost block">Choose backup file<input class="vh" type="file" accept=".zip,application/zip" id="restore"></label>
    </section>
    <section class="card"><h3>Good to know</h3>
      <p>Deleting the Home Screen icon deletes the app’s data. Make a backup first.</p>
      <p>The app works without signal once installed. Photos are resized to save space.</p>
    </section>
  </main>`;
}

// ───────────────────────── router ─────────────────────────
const notFound = () => `${bar('Not found', '#/')}<main class="wrap"><section class="empty"><p>That item no longer exists.</p></section></main>`;

async function render(keepScroll) {
  const y = window.scrollY;
  const [path, qs = ''] = location.hash.replace(/^#/, '').split('?');
  const seg = path.split('/').filter(Boolean).map(decodeURIComponent);
  const q = Object.fromEntries(new URLSearchParams(qs));
  let html;
  if (!seg.length) html = viewHome();
  else if (seg[0] === 'settings') html = await viewSettings();
  else if (seg[0] === 'p') {
    const [, pid, type, id, mode] = seg;
    if (pid !== '_' && recs.get(pid)?.type !== 'property') html = notFound();
    else if (!type) html = pid === '_' ? viewHome() : viewDash(pid);
    else if (type === 'guide' && pid !== '_') html = viewGuide(pid);
    else if (type === 'finance' && pid !== '_') html = viewFinance(pid, q);
    else if (type === 'tax' && pid !== '_') html = viewTax(pid, q);
    else if (!TYPES[type]) html = notFound();
    else if (!id) html = type === 'property' ? viewHome() : viewList(pid, type);
    else if (id === 'new') html = viewForm(pid, type, null, q);
    else if (recs.get(id)?.type !== type) html = notFound();
    else if (mode === 'edit') html = viewForm(pid, type, recs.get(id), q);
    else html = viewDetail(recs.get(id));
  } else html = notFound();
  $app.innerHTML = html;
  window.scrollTo(0, keepScroll === true ? y : 0);
  if (!seg.length) backupNag();
}

async function backupNag() {
  const el = document.getElementById('nag');
  if (!el || recs.size < 3) return;
  const last = (await db.get('meta', 'lastBackup'))?.value;
  if (last && Date.now() - last < 30 * 864e5) return;
  el.innerHTML = `<a class="nag" href="#/settings">${last ? 'Your last backup is over a month old.' : 'You have not made a backup yet.'} <b>Back up now ›</b></a>`;
}

// ───────────────────────── dialogs ─────────────────────────
function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.setAttribute('role', 'status');
  el.textContent = msg;
  document.body.append(el);
  setTimeout(() => el.remove(), 3200);
}

function busy(on, msg = 'Working…') {
  document.getElementById('busy')?.remove();
  if (!on) return;
  const el = document.createElement('div');
  el.id = 'busy';
  el.className = 'sheet-wrap';
  el.innerHTML = `<div class="sheet"><p>${esc(msg)}</p></div>`;
  document.body.append(el);
}

// Promise-based confirm / prompt (native alert boxes are unreliable in
// Home Screen web apps). Resolves true/false, or the text / null with `input`.
function ask({ title: t, text = '', ok = 'OK', cancel = 'Cancel', danger = false, input = null }) {
  return new Promise((resolve) => {
    const el = document.createElement('div');
    el.className = 'sheet-wrap';
    el.innerHTML = `<div class="sheet" role="dialog" aria-modal="true"><h2>${esc(t)}</h2>
      ${text ? `<p>${esc(text)}</p>` : ''}
      ${input !== null ? `<input id="askin" type="text" value="${esc(input)}">` : ''}
      <div class="btnrow">${cancel ? `<button class="btn ghost" data-x="0">${esc(cancel)}</button>` : ''}
      <button class="btn ${danger ? 'danger' : ''}" data-x="1">${esc(ok)}</button></div></div>`;
    document.body.append(el);
    el.querySelector('#askin')?.focus();
    el.addEventListener('click', (e) => {
      const b = e.target.closest('[data-x]');
      if (!b && e.target !== el) return;
      const yes = b?.dataset.x === '1';
      const val = input !== null ? el.querySelector('#askin').value : true;
      el.remove();
      resolve(yes ? val : input !== null ? null : false);
    });
  });
}

// Hand a file to the user: the iOS share sheet (Save to Files, AirDrop…) on
// touch devices, a normal download elsewhere. Must be called from a tap.
async function deliver(file) {
  if (matchMedia('(pointer: coarse)').matches && navigator.canShare?.({ files: [file] })) {
    try {
      await navigator.share({ files: [file] });
      return true;
    } catch (e) {
      if (e.name === 'AbortError') return false;
    }
  }
  const a = document.createElement('a');
  a.href = URL.createObjectURL(file);
  a.download = file.name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  return true;
}

// ───────────────────────── photos & files ─────────────────────────
function scaled(img, max, quality) {
  const r = Math.min(1, max / Math.max(img.naturalWidth, img.naturalHeight));
  const c = document.createElement('canvas');
  c.width = Math.max(1, Math.round(img.naturalWidth * r));
  c.height = Math.max(1, Math.round(img.naturalHeight * r));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return new Promise((resolve, reject) =>
    c.toBlob((b) => (b ? resolve(b) : reject(new Error('encode failed'))), 'image/jpeg', quality)
  );
}

async function addFile(file, ownerId, pid, hi) {
  const id = uid();
  const meta = {
    id, ownerId, propertyId: pid === '_' ? '' : pid,
    name: file.name || '', caption: '', created: Date.now(), mime: file.type, thumb: null,
  };
  let blob = file;
  if (file.type === 'application/pdf') {
    // stored as-is
  } else {
    const url = URL.createObjectURL(file);
    try {
      const img = new Image();
      img.src = url;
      await img.decode();
      // documents (plats, surveys) keep more detail so fine print stays legible
      blob = await scaled(img, hi ? 3200 : 2048, hi ? 0.9 : 0.85);
      meta.thumb = await scaled(img, 480, 0.75);
      meta.mime = 'image/jpeg';
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  await db.put('blobs', { id, blob });
  await db.put('photos', meta);
  photos.set(id, meta);
}

async function openPhoto(id) {
  const p = photos.get(id);
  const b = await db.get('blobs', id);
  if (!p || !b) return toast('That file is missing.');
  const url = URL.createObjectURL(b.blob);
  const isPdf = p.mime === 'application/pdf';
  const ext = isPdf ? 'pdf' : 'jpg';
  const el = document.createElement('div');
  el.className = 'viewer';
  el.innerHTML = `<div class="vbar"><button class="textbtn" data-v="close">Done</button>
      <span>${esc(p.caption || p.name || '')}</span><span></span></div>
    <div class="vbody">${
      isPdf
        ? `<a class="btn" href="${url}" target="_blank" rel="noopener">Open PDF</a>`
        : `<img src="${url}" alt="${esc(p.caption || 'Photo')}">`
    }</div>
    <div class="vbar"><button class="textbtn" data-v="caption">Caption</button>
      <button class="textbtn" data-v="share">Share / save</button>
      <button class="textbtn dangertext" data-v="delete">Delete</button></div>`;
  document.body.append(el);
  const close = () => {
    el.remove();
    URL.revokeObjectURL(url);
  };
  el.addEventListener('click', async (e) => {
    const v = e.target.closest('[data-v]')?.dataset.v;
    if (v === 'close') close();
    if (v === 'share') {
      const base = (p.caption || p.name || 'photo').replace(/\.[a-z0-9]+$/i, '').replace(/[^\w -]+/g, '').trim() || 'photo';
      deliver(new File([b.blob], `${base}.${ext}`, { type: p.mime }));
    }
    if (v === 'caption') {
      const c = await ask({ title: 'Caption', input: p.caption || '', ok: 'Save' });
      if (c !== null) {
        p.caption = c.trim();
        await db.put('photos', p);
        close();
        render(true);
      }
    }
    if (v === 'delete') {
      if (await ask({ title: 'Delete this file?', text: 'This cannot be undone.', ok: 'Delete', danger: true })) {
        await removePhoto(id);
        close();
        render(true);
      }
    }
  });
}

// ───────────────────────── calendar export ─────────────────────────
function icsFor(list) {
  const stamp = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+/, '');
  const e = (s) => String(s || '').replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
  const events = list.filter((r) => parseD(r.data.start)).map((r) => {
    const d = r.data;
    const start = parseD(d.start);
    const f = FREQ[d.freq];
    return [
      'BEGIN:VEVENT',
      `UID:${r.id}@propertybook`,
      `DTSTAMP:${stamp}`,
      `DTSTART;VALUE=DATE:${iso(start).replace(/-/g, '')}`,
      `DTEND;VALUE=DATE:${iso(addDays(start, 1)).replace(/-/g, '')}`,
      f ? `RRULE:${f.rrule}` : null,
      `SUMMARY:${e(`${d.name} — ${title(recs.get(r.propertyId))}`)}`,
      d.notes ? `DESCRIPTION:${e(d.notes)}` : null,
      'BEGIN:VALARM', 'ACTION:DISPLAY', 'DESCRIPTION:Reminder', 'TRIGGER:-PT6H', 'END:VALARM', // 6 pm the evening before
      'END:VEVENT',
    ].filter(Boolean).join('\r\n');
  });
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Property Book//EN', ...events, 'END:VCALENDAR'].join('\r\n');
}

// ───────────────────────── backup / restore ─────────────────────────
async function createBackup() {
  busy(true, 'Building backup…');
  let file;
  try {
    const entries = [];
    const index = [];
    for (const p of photos.values()) {
      const b = await db.get('blobs', p.id);
      const ext = p.mime === 'application/pdf' ? 'pdf' : 'jpg';
      const { thumb, ...meta } = p;
      if (b) {
        meta.file = `files/${p.id}.${ext}`;
        entries.push({ name: meta.file, blob: b.blob });
      }
      if (thumb) {
        meta.thumbFile = `thumbs/${p.id}.jpg`;
        entries.push({ name: meta.thumbFile, blob: thumb });
      }
      index.push(meta);
    }
    const manifest = { format: 'propertybook-backup', version: 1, exported: new Date().toISOString(), records: [...recs.values()], photos: index };
    entries.unshift({ name: 'propertybook.json', blob: new Blob([JSON.stringify(manifest, null, 1)], { type: 'application/json' }) });
    const zip = await makeZip(entries);
    file = new File([zip], `propertybook-backup-${iso(new Date())}.zip`, { type: 'application/zip' });
  } catch (err) {
    busy(false);
    return toast('Backup failed: ' + err.message);
  }
  busy(false);
  // A second tap is needed: iOS only opens the share sheet straight from a tap.
  const go = await ask({ title: 'Backup ready', text: `${file.size < 1048576 ? Math.ceil(file.size / 1024) + ' KB' : (file.size / 1048576).toFixed(1) + ' MB'}. Save it to Files or iCloud Drive.`, ok: 'Save backup file', cancel: 'Cancel' });
  if (go && (await deliver(file))) {
    await db.put('meta', { key: 'lastBackup', value: Date.now() });
    toast('Backup saved.');
    render(true);
  }
}

async function restoreBackup(file) {
  let zip, manifest;
  try {
    zip = await readZip(file);
    manifest = JSON.parse(await zip.get('propertybook.json').text());
    if (manifest.format !== 'propertybook-backup' || !Array.isArray(manifest.records)) throw new Error('bad format');
  } catch {
    return toast('That is not a Property Book backup file.');
  }
  const n = manifest.records.filter((r) => r.type === 'property').length;
  const yes = await ask({
    title: 'Replace everything with this backup?',
    text: `Backup from ${new Date(manifest.exported).toLocaleString()} — ${n} propert${n === 1 ? 'y' : 'ies'}, ${manifest.photos.length} photos. What is in the app now will be erased.`,
    ok: 'Replace', danger: true,
  });
  if (!yes) return;
  busy(true, 'Restoring…');
  try {
    await db.clearAll();
    await db.putMany('records', manifest.records);
    for (const m of manifest.photos) {
      const { file: f, thumbFile, ...meta } = m;
      const blob = f && zip.get(f);
      if (!blob) continue;
      // copy out of the zip so nothing depends on the picked file afterwards
      const type = meta.mime || 'image/jpeg';
      await db.put('blobs', { id: meta.id, blob: new Blob([await blob.arrayBuffer()], { type }) });
      const t = thumbFile && zip.get(thumbFile);
      meta.thumb = t ? new Blob([await t.arrayBuffer()], { type: 'image/jpeg' }) : null;
      await db.put('photos', meta);
    }
    await db.put('meta', { key: 'lastBackup', value: Date.now() });
    await load();
  } catch (err) {
    busy(false);
    return toast('Restore failed: ' + err.message);
  }
  busy(false);
  toast('Backup restored.');
  if (location.hash === '#/' || location.hash === '') render();
  else location.hash = '#/';
}

// ───────────────────────── events ─────────────────────────
document.addEventListener('submit', async (e) => {
  const form = e.target.closest('#form');
  if (!form) return;
  e.preventDefault();
  const { pid, type, id, parent } = form.dataset;
  const data = {};
  for (const f of TYPES[type].fields) {
    if (f.section) continue;
    if (f.t === 'len') {
      const total = (parseFloat(form.elements[`${f.k}__ft`].value) || 0) * 12 + (parseFloat(form.elements[`${f.k}__in`].value) || 0);
      if (total > 0) data[f.k] = total;
      continue;
    }
    let v = form.elements[f.k].value.trim();
    if (v === '') {
      if (f.req) {
        form.elements[f.k].focus();
        return toast(`${f.label} is required.`);
      }
      continue;
    }
    if (['number', 'money', 'inches'].includes(f.t)) {
      v = parseFloat(v);
      if (Number.isNaN(v)) continue;
    }
    data[f.k] = v;
  }
  let r = id && recs.get(id);
  if (r) {
    r.data = data;
  } else {
    const nid = uid();
    r = {
      id: nid, type,
      propertyId: type === 'property' ? nid : TYPES[type].global ? '' : pid,
      parentId: parent || null, data, created: Date.now(),
    };
  }
  await saveRecord(r);
  location.replace(type === 'property' && !id ? `#/p/${r.id}` : href(r));
});

document.addEventListener('change', async (e) => {
  const t = e.target;
  if (t.id === 'restore') {
    const f = t.files[0];
    t.value = '';
    if (f) restoreBackup(f);
    return;
  }
  if (t.matches('input[data-owner]')) {
    const files = [...t.files];
    const { owner, pid, hi } = t.dataset;
    t.value = '';
    if (!files.length) return;
    busy(true, files.length > 1 ? `Saving ${files.length} files…` : 'Saving…');
    let failed = 0;
    for (const f of files) {
      try {
        await addFile(f, owner, pid, hi === '1');
      } catch {
        failed++;
      }
    }
    busy(false);
    if (failed) toast(`${failed} file${failed === 1 ? '' : 's'} could not be read (use photos or PDFs).`);
    render(true);
    return;
  }
  // choosing an appliance category suggests its typical lifespan
  if (t.name === 'category' && t.form?.dataset.type === 'asset') {
    const ls = t.form.elements.lifespan;
    const known = Object.values(LIFESPAN).map(String);
    if (ls && (ls.value === '' || known.includes(ls.value)) && LIFESPAN[t.value]) ls.value = LIFESPAN[t.value];
  }
});

document.addEventListener('click', async (e) => {
  const b = e.target.closest('[data-act]');
  if (!b) return;
  const { act, id, pid } = b.dataset;
  if (act === 'photo') openPhoto(id);
  if (act === 'backup') createBackup();
  if (act === 'ics') {
    const list = id ? [recs.get(id)] : ofType('schedule', pid);
    deliver(new File([icsFor(list)], id ? 'reminder.ics' : 'property-schedules.ics', { type: 'text/calendar' }));
  }
  if (act === 'paymort') {
    const loan = recs.get(id);
    const st = loanState(loan.data, today().getFullYear());
    const escrow = Number(loan.data.escrow) || 0;
    const pi = Math.round(st.pmt * 100) / 100;
    const yes = await ask({
      title: `Record payment of ${money(pi + escrow)}?`,
      text: `Dated today for ${title(loan)}: ${money(pi)} principal & interest${escrow ? ` and ${money(escrow)} escrow` : ''}.`,
      ok: 'Record payment',
    });
    if (!yes) return;
    const base = { type: 'txn', propertyId: loan.propertyId, parentId: null, created: Date.now() };
    const common = { kind: 'Expense', date: iso(today()), party: loan.data.lender || title(loan), method: loan.data.autopay === 'Yes' ? 'Autopay' : '' };
    await saveRecord({ ...base, id: uid(), data: { ...common, category: 'Mortgage principal & interest', amount: pi } });
    if (escrow) await saveRecord({ ...base, id: uid(), data: { ...common, category: 'Escrow — taxes & insurance', amount: escrow } });
    toast('Payment recorded.');
    render(true);
  }
  if (act === 'taxpacket') buildTaxPacket(pid, Number(b.dataset.y));
  if (act === 'taxreport') {
    const F = taxFiles(pid, Number(b.dataset.y));
    deliver(new File([F.html], `${F.name}-${b.dataset.y}-tax-report.html`, { type: 'text/html' }));
  }
  if (act === 'csv') {
    const y = Number(b.dataset.y);
    const L = ledger(pid, y);
    const cell = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const lines = [['Date', 'Type', 'Category', 'Amount', 'Received from / paid to', 'Notes', 'Source'], ...L.rows.map((r) => [r.date, r.kind, r.cat, r.amt.toFixed(2), r.party, r.notes, r.source])];
    const name = `${title(recs.get(pid)).replace(/[^\w -]+/g, '').trim() || 'property'}-${y}.csv`;
    deliver(new File(['\ufeff' + lines.map((l) => l.map(cell).join(',')).join('\r\n')], name, { type: 'text/csv' }));
  }
  if (act === 'delete') {
    const r = recs.get(id);
    const extra =
      r.type === 'property'
        ? 'Every room, appliance, utility, document and photo for this property will be erased.'
        : 'Its photos will be deleted too.';
    const yes = await ask({ title: `Delete “${title(r)}”?`, text: `${extra} This cannot be undone.`, ok: 'Delete', danger: true });
    if (!yes) return;
    const back = r.type === 'property' ? '#/' : detailBack(r);
    await removeRecord(r);
    location.replace(back);
  }
});

document.addEventListener('input', (e) => {
  if (e.target.id !== 'q') return;
  const pid = e.target.dataset.pid;
  const q = e.target.value.trim().toLowerCase();
  const res = document.getElementById('results');
  const dash = document.getElementById('dash');
  dash.hidden = !!q;
  if (!q) return (res.innerHTML = '');
  const hits = [...recs.values()]
    .filter((r) => r.id !== pid && (r.propertyId === pid || TYPES[r.type].global))
    .filter((r) => Object.values(r.data).some((v) => String(v).toLowerCase().includes(q)) || TYPES[r.type].label.toLowerCase().includes(q))
    .sort(byTitle)
    .slice(0, 40);
  res.innerHTML = hits.length
    ? `<div class="list">${hits.map((r) => row(r)).join('')}</div>`
    : `<section class="empty"><p>Nothing matches “${esc(e.target.value.trim())}”.</p></section>`;
});

window.addEventListener('hashchange', () => render());

// ───────────────────────── start ─────────────────────────
async function load() {
  recs.clear();
  photos.clear();
  thumbUrls.forEach((u) => URL.revokeObjectURL(u));
  thumbUrls.clear();
  (await db.all('records')).forEach((r) => recs.set(r.id, r));
  (await db.all('photos')).forEach((p) => photos.set(p.id, p));
}

(async () => {
  try {
    await load();
  } catch (err) {
    $app.innerHTML = `<main class="wrap"><section class="empty"><h2>Storage is unavailable</h2><p>${esc(err?.message || err)}</p><p>Private Browsing blocks on-device storage. Open the app from the Home Screen icon instead.</p></section></main>`;
    return;
  }
  navigator.storage?.persist?.().catch(() => {});
  // Offline support. Only on the real (https) site, or with ?sw for local testing.
  if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.search.includes('sw'))) {
    navigator.serviceWorker.register('sw.js').catch(() => {});
  }
  render();
})();
