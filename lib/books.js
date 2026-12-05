// Zoho Books, READ ONLY. Nothing in this file may create, change or delete anything in
// Books: every request is a GET. Books counts calls per organisation, so each org has its
// own pacer that keeps us under the limit.

import { token } from './zoho';

const API = () => process.env.ZOHO_API_URL || 'https://www.zohoapis.com';

// Books allows 100 calls a minute per organisation. 90 leaves room for anything else
// (a person using Books in the browser also spends from a different bucket, but staff
// imports and Zoho's own integrations do not, so the margin is worth having).
const PER_MINUTE = 90;
const MINUTE = 60000;

// One record of recent call times per org. A run lives inside one serverless invocation,
// so this only has to pace that run.
const recent = new Map();
let spent = 0;
export function callsSpent() { return spent; }
export function resetCalls() { spent = 0; }

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function pace(org) {
  const times = recent.get(org) || [];
  const now = Date.now();
  const live = times.filter((t) => now - t < MINUTE);
  if (live.length >= PER_MINUTE) {
    const wait = MINUTE - (now - live[0]) + 50;
    await sleep(wait);
    return pace(org);
  }
  live.push(Date.now());
  recent.set(org, live);
}

// Every Books read goes through here. Returns the parsed body.
async function get(org, path, params = {}) {
  await pace(org);
  const t = await token('books');
  const query = new URLSearchParams({ organization_id: org });
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') query.set(k, String(v));
  const url = `${API()}/books/v3${path}?${query}`;

  let r;
  for (let attempt = 0; ; attempt++) {
    spent++;
    r = await fetch(url, {
      method: 'GET',
      headers: { Authorization: `Zoho-oauthtoken ${t}` },
      cache: 'no-store',
    });
    // 429 means we were too quick after all: wait and try again, twice at most.
    if (r.status !== 429 || attempt >= 2) break;
    await sleep(20000);
  }

  const text = await r.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = {}; }
  if (!r.ok) {
    const msg = body.message || text.slice(0, 200) || r.statusText;
    throw new Error(`Zoho Books ${r.status} (org ${org}): ${msg}`);
  }
  return body;
}

// ---------- customers ----------

// One page of customers. 200 is the most Books returns at once.
export async function contactsPage(org, page, perPage = 200) {
  const b = await get(org, '/contacts', { contact_type: 'customer', page, per_page: perPage, sort_column: 'created_time' });
  return {
    contacts: (b.contacts || []).map((c) => shapeContact(org, c)),
    hasMore: !!(b.page_context && b.page_context.has_more_page),
  };
}

// The list call does not include the TRN or the owner, so those two are filled in later by
// contactDetail(), a few hundred at a time.
function shapeContact(org, c) {
  return {
    org,
    contact_id: String(c.contact_id),
    company_name: c.company_name || c.contact_name || '',
    phones: [c.phone, c.mobile].filter(Boolean),
    emails: [c.email].filter(Boolean),
    trn: null,
    salesperson: null,
    books_status: c.status || null,
    vat_registered: String(c.tax_treatment || '').includes('vat_registered'),
    last_modified: c.last_modified_time || null,
  };
}

// The TRN and the owner (who Books treats as the customer's salesperson) only exist on the
// single-contact call, so this is the expensive one.
export async function contactDetail(org, contactId) {
  const b = await get(org, `/contacts/${contactId}`);
  const c = b.contact || {};
  const phones = [c.phone, c.mobile, ...(c.contact_persons || []).flatMap((p) => [p.phone, p.mobile])];
  const emails = [c.email, ...(c.contact_persons || []).map((p) => p.email)];
  return {
    trn: c.tax_reg_no || c.vat_reg_no || null,
    salesperson: c.owner_name || null,
    phones: [...new Set(phones.filter(Boolean))],
    emails: [...new Set(emails.filter(Boolean))],
  };
}

// ---------- documents ----------

const DOC = {
  estimate: { path: '/estimates', list: 'estimates', one: 'estimate', number: 'estimate_number' },
  invoice: { path: '/invoices', list: 'invoices', one: 'invoice', number: 'invoice_number' },
  creditnote: { path: '/creditnotes', list: 'creditnotes', one: 'creditnote', number: 'creditnote_number' },
};
const idField = { estimate: 'estimate_id', invoice: 'invoice_id', creditnote: 'creditnote_id' };

// Every document of one type for one customer, dated on or after `fromDay`. The list call
// gives us the number, date, status and salesperson but not the amount before VAT.
export async function docList(org, type, customerId, fromDay, maxPages = 3) {
  const d = DOC[type];
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const b = await get(org, d.path, { customer_id: customerId, date_start: fromDay, page, per_page: 200, sort_column: 'date' });
    const rows = b[d.list] || [];
    for (const r of rows) {
      out.push({
        doc_type: type,
        doc_id: String(r[idField[type]]),
        number: r[d.number] || '',
        doc_date: String(r.date || '').slice(0, 10),
        status: r.status || '',
        salesperson: r.salesperson_name || null,
        last_modified: r.last_modified_time || null,
      });
    }
    if (!(b.page_context && b.page_context.has_more_page)) break;
  }
  return out;
}

// Zoho wants "modified after" as local time with its offset, e.g. 2026-12-05T02:00:00+0400.
function zohoTime(iso) {
  const t = new Date(new Date(iso).getTime() + 4 * 3600000).toISOString().slice(0, 19);
  return `${t}+0400`;
}

// Every document of one type, for ANY customer, changed in Books since `sinceIso`. This is
// what keeps the nightly update cheap: a few calls per organisation, however many leads we
// have, instead of three calls for every lead every night.
export async function docsChangedSince(org, type, sinceIso, maxPages = 10) {
  const d = DOC[type];
  const out = [];
  for (let page = 1; page <= maxPages; page++) {
    const b = await get(org, d.path, { last_modified_time: zohoTime(sinceIso), page, per_page: 200 });
    for (const r of b[d.list] || []) {
      out.push({
        doc_type: type,
        doc_id: String(r[idField[type]]),
        customer_id: String(r.customer_id || ''),
        number: r[d.number] || '',
        doc_date: String(r.date || '').slice(0, 10),
        status: r.status || '',
        salesperson: r.salesperson_name || null,
        last_modified: r.last_modified_time || null,
      });
    }
    if (!(b.page_context && b.page_context.has_more_page)) break;
  }
  return out;
}

// The amount before VAT and the line items only come from the single-document call.
// sub_total is the sum of the lines; an org-level discount is taken off it, because that
// discount is money we did not earn.
export async function docDetail(org, type, docId) {
  const d = DOC[type];
  const b = await get(org, `${d.path}/${docId}`);
  const doc = b[d.one] || {};
  const before = (Number(doc.sub_total) || 0) - (Number(doc.discount_total) || 0);
  return {
    total_before_vat: Math.round(before * 100) / 100,
    status: doc.status || '',
    salesperson: doc.salesperson_name || null,
    trn: doc.tax_reg_no || null, // the customer's TRN, free of charge on every document
    line_items: (doc.line_items || []).map((l) => ({
      name: l.name || '',
      quantity: Number(l.quantity) || 0,
      rate: Number(l.rate) || 0,
    })),
  };
}

// Did this customer buy anything before the lead arrived? One cheap call: we only need to
// know whether a single invoice exists, not which.
// date_before is exclusive in Books, so the lead's own day is not counted as "before".
export async function hadInvoiceBefore(org, customerId, day) {
  // Ten, not one, because the newest row back could be a draft and a draft proves nothing.
  const b = await get(org, '/invoices', { customer_id: customerId, date_before: day, per_page: 10 });
  return (b.invoices || []).some((r) => !/^(draft|void)/i.test(String(r.status || '')));
}
