// Pure helpers for the money side of a lead (no network), so they can be unit tested.
//
// Two ideas run through this file:
//  1. Matching a pushed lead to a customer in Zoho Books, best signal first.
//  2. The counting window: a document only counts if it is dated between the day the lead
//     came in and count_window_days later.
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
export const DEFAULT_WINDOW_DAYS = 180;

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

// ---------- the counting window ----------

const DAY = 86400000;

// Books dates are plain calendar days in the organisation's own time (Asia/Dubai), so they
// are compared as calendar days and never turned into instants.
export function addDays(day, n) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || '').trim());
  if (!m) throw new Error('That date could not be read.');
  const at = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) + n * DAY);
  return at.toISOString().slice(0, 10);
}

// A document counts for this lead when it is dated on the lead day or later, and not more
// than count_window_days after it. Both ends are included.
export function inWindow(docDate, leadDay, windowDays = DEFAULT_WINDOW_DAYS) {
  const d = String(docDate || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(d) || !/^\d{4}-\d{2}-\d{2}$/.test(String(leadDay || ''))) return false;
  return d >= leadDay && d <= addDays(leadDay, windowDays);
}

export function countableDocs(docs, leadDay, windowDays = DEFAULT_WINDOW_DAYS) {
  return (docs || []).filter((d) => docCounts(d.status) && inWindow(d.doc_date, leadDay, windowDays));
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

// What the lead earned, from the documents already copied for it.
export function leadMoney(docs, leadDay, windowDays = DEFAULT_WINDOW_DAYS) {
  const counted = countableDocs(docs, leadDay, windowDays);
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
