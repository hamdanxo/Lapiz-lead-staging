// Pure helpers for the money side of a lead (no network), so they can be unit tested.
//
// Two ideas run through this file:
//  1. Matching a pushed lead to a customer in Zoho Books, best signal first.
//  2. Counting: a document counts from the day the lead came in, for ever, until a person
//     presses Stop counting on that lead. Each document counts for one lead only.
//
// Money is always revenue BEFORE VAT: invoices minus credit notes. Profit is never used.

// The .js is needed because this file is unit tested by plain node, which does not guess
// extensions the way Next's bundler does.
import { normCompany, phone9, digits } from './text.js';

// The two Books organisations. The first one is preferred when a customer exists in both,
// because it is where most of the trade sits.
export const ORGS = [
  { id: '719219457', label: 'Dubai and Sharjah' },
  { id: '791250515', label: 'Abu Dhabi' },
];
export const MAIN_ORG = ORGS[0].id;

export const DOC_TYPES = ['estimate', 'invoice', 'creditnote'];
// A void document was cancelled and a draft was never issued, so neither is real money.
const SKIP_STATUS = new Set(['void', 'voided', 'draft']);
export function docCounts(status) {
  return !SKIP_STATUS.has(String(status || '').toLowerCase());
}

// ---------- keys we match on ----------

export function trnKey(v) {
  const d = digits(v);
  return d.length === 15 ? d : null;
}

export function emailKey(v) {
  const e = String(v || '').trim().toLowerCase();
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e) ? e : null;
}

// "ABC Trading LLC" and "A.B.C Trading" both come out as "abc", which is the point. Two
// letters or fewer is thrown away as too thin to mean anything; short keys do collide, and
// that is what resolve() below is for — a key two different companies share is not used.
export function nameKey(v) {
  const k = normCompany(v);
  return k.length >= 3 ? k : null;
}

export { phone9 };

// ---------- the lookup index ----------

// One Books customer, as stored in books_contacts. Several phones and emails are normal.
function contactKeys(c) {
  const phones = [...new Set((c.phones || []).map(phone9).filter(Boolean))];
  const emails = [...new Set((c.emails || []).map(emailKey).filter(Boolean))];
  return { trn: trnKey(c.trn), phones, emails, name: nameKey(c.company_name) };
}

function add(map, key, c) {
  if (!key) return;
  const list = map.get(key);
  if (list) list.push(c); else map.set(key, [c]);
}

// Turn the copied customers into maps from key to candidates. Candidates are resolved at
// match time, because the rules differ per signal.
export function buildIndex(contacts) {
  const index = { byTrn: new Map(), byPhone: new Map(), byEmail: new Map(), byName: new Map() };
  for (const raw of contacts || []) {
    const k = contactKeys(raw);
    const c = { ...raw, _name: k.name };
    add(index.byTrn, k.trn, c);
    for (const p of k.phones) add(index.byPhone, p, c);
    for (const e of k.emails) add(index.byEmail, e, c);
    add(index.byName, k.name, c);
  }
  return index;
}

// The same customer is often in both organisations. That is one customer, not a clash:
// prefer the main org so the pick is always the same. A real clash (two different company
// names behind one phone number) is left alone for a person to sort out.
function resolve(candidates, { allowClash }) {
  const list = candidates || [];
  if (!list.length) return null;
  if (list.length === 1) return list[0];
  const names = new Set(list.map((c) => c._name || ''));
  if (names.size > 1 && !allowClash) return null; // genuinely different companies
  const sorted = [...list].sort((a, b) =>
    (a.org === MAIN_ORG ? 0 : 1) - (b.org === MAIN_ORG ? 0 : 1) || String(a.contact_id).localeCompare(String(b.contact_id)));
  return sorted[0];
}

// Match one lead, best signal first. A TRN is a legal registration number, so it decides on
// its own even when the names look different; the weaker signals step aside when they are
// pointing at two different companies.
export function matchLead(lead, index) {
  const tries = [
    ['trn', index.byTrn.get(trnKey(lead.trn)), true],
    ['phone', index.byPhone.get(phone9(lead.phone)), false],
    ['email', index.byEmail.get(emailKey(lead.email)), false],
    ['name', index.byName.get(nameKey(lead.company)), false],
  ];
  for (const [method, candidates, allowClash] of tries) {
    const hit = resolve(candidates, { allowClash });
    if (hit) return { contact_id: hit.contact_id, org: hit.org, name: hit.company_name, method };
  }
  return null;
}

// ---------- what counts ----------

const DAY = 86400000;
const isDay = (v) => /^\d{4}-\d{2}-\d{2}$/.test(String(v || ''));

// Books dates are plain calendar days in the organisation's own time (Asia/Dubai), so they
// are compared as calendar days and never turned into instants.
export function addDays(day, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || '').trim());
  if (!m) throw new Error('That date could not be read.');
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + n * DAY);
  return at.toISOString().slice(0, 10);
}

// A document counts when it is dated on the lead day or later, and, if a person stopped the
// lead, not after the stop day. Both ends are included. No stop day means no end.
export function inWindow(docDate, leadDay, stopDay = null) {
  const d = String(docDate || '').slice(0, 10);
  if (!isDay(d) || !isDay(leadDay)) return false;
  if (d < leadDay) return false;
  return !(isDay(stopDay) && d > stopDay);
}

export function countableDocs(docs, leadDay, stopDay = null) {
  return (docs || []).filter((d) => docCounts(d.status) && inWindow(d.doc_date, leadDay, stopDay));
}

// One customer can come in as a lead more than once. The same invoice is then copied for each
// of those leads, but it must only count once: it belongs to the newest lead that came in on or
// before the invoice date. That lead's own stop day still applies.
//   leads: [{ id, key: 'org:contact', leadDay, stopDay }]
//   docs:  rows from lead_docs, each with draft_id
// Returns a map lead id -> the documents that lead owns.
export function assignDocs(leads, docs) {
  const byKey = new Map();
  for (const l of leads || []) {
    if (!l.key || !isDay(l.leadDay)) continue;
    const list = byKey.get(l.key) || [];
    list.push(l);
    byKey.set(l.key, list);
  }
  for (const list of byKey.values()) list.sort((a, b) => (a.leadDay < b.leadDay ? -1 : a.leadDay > b.leadDay ? 1 : String(a.id).localeCompare(String(b.id))));
  const leadOf = new Map((leads || []).map((l) => [l.id, l]));
  const seen = new Set();
  const out = {};
  for (const doc of docs || []) {
    const from = leadOf.get(doc.draft_id);
    if (!from) continue;
    const siblings = byKey.get(from.key) || [from];
    const day = String(doc.doc_date || '').slice(0, 10);
    let owner = null;
    for (const l of siblings) if (l.leadDay <= day) owner = l;
    if (!owner) continue;
    const id = `${owner.key}:${doc.doc_type}:${doc.doc_id}`;
    if (seen.has(id)) continue;
    seen.add(id);
    if (!inWindow(day, owner.leadDay, owner.stopDay) || !docCounts(doc.status)) continue;
    (out[owner.id] = out[owner.id] || []).push(doc);
  }
  return out;
}

// Revenue before VAT: invoices add up, credit notes come off. Quotes are not money yet,
// so they are reported separately and never added in.
export function revenue(docs) {
  let money = 0;
  for (const d of docs || []) {
    const v = Number(d.total_before_vat) || 0;
    if (d.doc_type === 'invoice') money += v;
    else if (d.doc_type === 'creditnote') money -= v;
  }
  return Math.round(money * 100) / 100;
}

// What the lead earned, from documents already checked by assignDocs (or countableDocs).
export function leadMoney(counted) {
  counted = counted || [];
  const of = (t) => counted.filter((d) => d.doc_type === t);
  return {
    revenue: revenue(counted),
    invoices: of('invoice').length,
    creditNotes: of('creditnote').length,
    quotes: of('estimate').length,
    quoted: Math.round(of('estimate').reduce((s, d) => s + (Number(d.total_before_vat) || 0), 0) * 100) / 100,
  };
}

// The credit always belongs to the lead's salesman. When Books invoiced the work under
// somebody else, the lead card says so instead of moving the money.
export function invoicedUnder(docs, leadSalesman) {
  // People's names, so only spacing and punctuation are ignored. normCompany would strip
  // real words out of a name ("Co", "Est") and is only meant for company names.
  const plain = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const mine = plain(leadSalesman);
  const others = new Set();
  for (const d of docs || []) {
    if (d.doc_type !== 'invoice' || !docCounts(d.status)) continue;
    const who = String(d.salesperson || '').trim();
    if (who && plain(who) !== mine) others.add(who);
  }
  return others.size ? [...others].sort() : null;
}

// ---------- the ROI page ----------

const NO_SALESMAN = 'No salesman';
const NO_BRAND = 'No brand';
const round2 = (n) => Math.round(n * 100) / 100;
const monthOf = (day) => String(day || '').slice(0, 7);

// Everything the ROI page shows, from leads and the documents assignDocs gave them.
//   leads: [{ id, company, salesman, source, products, leadDay, matched, waiting, crm_lead_id, stopDay }]
//   owned: { leadId: [docs] } (already counted: in window, not void, each document once)
//   range: { fromDay, toDay } calendar days, toDay exclusive, either may be null (no limit)
// Two clocks on purpose:
//   - money is counted by the DOCUMENT date, so "this month" means money invoiced this month;
//   - leads, and whether they ever bought, are counted by the day the LEAD came in.
export function roiSummary(leads, owned, range = {}) {
  const inRange = (day) => !!day && (!range.fromDay || day >= range.fromDay) && (!range.toDay || day < range.toDay);
  const money = (docs) => revenue((docs || []).filter((d) => d.doc_type !== 'estimate'));
  const quotes = (docs) => round2((docs || []).filter((d) => d.doc_type === 'estimate').reduce((t, d) => t + (Number(d.total_before_vat) || 0), 0));

  const people = new Map();
  const person = (name) => {
    const k = name || NO_SALESMAN;
    if (!people.has(k)) people.set(k, { name: k, leads: 0, matched: 0, buyers: 0, revenue: 0, quoted: 0, invoices: 0, lifetime: 0, closeDays: [] });
    return people.get(k);
  };
  const months = new Map();
  const brands = new Map();
  const sources = new Map();
  const top = [];
  const life = [];
  const totals = { revenue: 0, quoted: 0, leads: 0, matched: 0, buyers: 0, waiting: 0, invoices: 0, lifetime: 0 };

  for (const l of leads || []) {
    const docs = owned[l.id] || [];
    const docsHere = docs.filter((d) => inRange(String(d.doc_date).slice(0, 10)));
    const earned = money(docsHere);
    const quoted = quotes(docsHere);
    const invoices = docsHere.filter((d) => d.doc_type === 'invoice').length;
    const p = person(l.salesman);

    if (inRange(l.leadDay)) {
      p.leads++; totals.leads++;
      if (l.matched) { p.matched++; totals.matched++; }
      if (l.waiting) totals.waiting++;
      // Closed: bought at all, ever, since the lead came in. Its lifetime value is every
      // invoice from the lead day to today, whatever period the page shows.
      const lt = lifetimeOf(docs, l.leadDay);
      if (lt) {
        p.buyers++; totals.buyers++;
        p.lifetime += lt.value; totals.lifetime += lt.value;
        p.closeDays.push(lt.daysToClose);
        life.push({ id: l.id, company: l.company, salesman: l.salesman || NO_SALESMAN, source: l.source || null, leadDay: l.leadDay, ...lt, stopped: !!l.stopDay });
      }
    }
    if (!docsHere.length) continue;

    p.revenue += earned; p.quoted += quoted; p.invoices += invoices;
    totals.revenue += earned; totals.quoted += quoted; totals.invoices += invoices;

    for (const d of docsHere) {
      if (d.doc_type === 'estimate') continue;
      const k = monthOf(d.doc_date);
      const v = (Number(d.total_before_vat) || 0) * (d.doc_type === 'creditnote' ? -1 : 1);
      months.set(k, (months.get(k) || 0) + v);
    }
    // A lead with three brands shares its money equally between them, so the brand list adds
    // up to the same total as everything else on the page.
    const list = (l.products && l.products.length) ? l.products : [NO_BRAND];
    for (const b of list) brands.set(b, (brands.get(b) || 0) + earned / list.length);
    const src = l.source || 'Unknown';
    sources.set(src, (sources.get(src) || 0) + earned);
    if (earned || quoted) top.push({ id: l.id, company: l.company, salesman: l.salesman || NO_SALESMAN, revenue: round2(earned), quoted, invoices, leadDay: l.leadDay, crm_lead_id: l.crm_lead_id || null, stopped: !!l.stopDay });
  }

  const pct = (a, b) => (b ? Math.round((a / b) * 1000) / 10 : 0);
  const bySalesman = [...people.values()]
    .map(({ closeDays, ...p }) => ({ ...p, revenue: round2(p.revenue), quoted: round2(p.quoted), lifetime: round2(p.lifetime), conversion: pct(p.buyers, p.leads), perLead: p.leads ? round2(p.revenue / p.leads) : 0, avgLifetime: p.buyers ? round2(p.lifetime / p.buyers) : 0, daysToClose: median(closeDays) }))
    .filter((p) => p.leads || p.revenue || p.quoted)
    .sort((a, b) => b.revenue - a.revenue || b.leads - a.leads || a.name.localeCompare(b.name));
  const sorted = (m) => [...m.entries()].map(([name, v]) => ({ name, revenue: round2(v) })).sort((a, b) => b.revenue - a.revenue || a.name.localeCompare(b.name));

  return {
    totals: { ...totals, revenue: round2(totals.revenue), quoted: round2(totals.quoted), lifetime: round2(totals.lifetime), conversion: pct(totals.buyers, totals.leads), perLead: totals.leads ? round2(totals.revenue / totals.leads) : 0, avgLifetime: totals.buyers ? round2(totals.lifetime / totals.buyers) : 0, daysToClose: median(life.map((x) => x.daysToClose)) },
    lifetime: life.sort((a, b) => b.value - a.value || a.leadDay.localeCompare(b.leadDay)),
    bySalesman,
    byMonth: [...months.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([key, v]) => ({ key, revenue: round2(v) })),
    byBrand: sorted(brands),
    bySource: sorted(sources),
    topLeads: top.sort((a, b) => b.revenue - a.revenue || b.quoted - a.quoted).slice(0, 25),
  };
}

// ---------- customer lifetime value ----------

// From the lead day to today: when the customer first bought (the lead is "closed" then), how
// long that took, how many invoices, their value after credit notes, and in how many separate
// months they bought, which shows whether the customer kept coming back.
// docs: the documents a lead owns (from assignDocs). null when nothing was ever invoiced.
export function lifetimeOf(docs, leadDay) {
  const inv = (docs || []).filter((d) => d.doc_type === 'invoice').map((d) => String(d.doc_date).slice(0, 10)).sort();
  if (!inv.length) return null;
  const first = inv[0];
  const last = inv[inv.length - 1];
  const days = Math.max(0, Math.round((Date.parse(first) - Date.parse(leadDay)) / DAY));
  return {
    firstInvoice: first,
    lastInvoice: last,
    daysToClose: Number.isFinite(days) ? days : 0,
    invoices: inv.length,
    months: new Set(inv.map((d) => d.slice(0, 7))).size,
    value: revenue((docs || []).filter((d) => d.doc_type !== 'estimate')),
  };
}

function median(list) {
  const xs = (list || []).filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!xs.length) return null;
  const m = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[m] : Math.round((xs[m - 1] + xs[m]) / 2);
}

// ---------- ad spend ----------

// Ad spend is typed in per month and channel. A period that covers part of a month gets the
// same part of that month's spend, day by day, so "this week" is not charged a whole month.
//   rows: [{ month: 'YYYY-MM', amount }]   range: { fromDay, toDay } (toDay exclusive; null = open)
export function spendInRange(rows, range = {}) {
  let total = 0;
  for (const r of rows || []) {
    const m = /^(\d{4})-(\d{2})$/.exec(String(r.month || ''));
    if (!m) continue;
    const first = `${m[1]}-${m[2]}-01`;
    const next = Number(m[2]) === 12 ? `${Number(m[1]) + 1}-01-01` : `${m[1]}-${String(Number(m[2]) + 1).padStart(2, '0')}-01`;
    const days = Math.round((Date.parse(next) - Date.parse(first)) / DAY);
    const from = range.fromDay && range.fromDay > first ? range.fromDay : first;
    const to = range.toDay && range.toDay < next ? range.toDay : next;
    const overlap = Math.round((Date.parse(to) - Date.parse(from)) / DAY);
    if (overlap <= 0) continue;
    total += (Number(r.amount) || 0) * (overlap / days);
  }
  return round2(total);
}

// Revenue per dirham spent, and the classic ROI % ((revenue - spend) / spend). Nothing to
// divide by gives null, so the page can show a dash instead of "Infinity".
export function returnOnSpend(revenueAmount, spend) {
  const s = Number(spend) || 0;
  if (s <= 0) return { times: null, percent: null };
  const r = Number(revenueAmount) || 0;
  return { times: Math.round((r / s) * 10) / 10, percent: Math.round(((r - s) / s) * 1000) / 10 };
}
