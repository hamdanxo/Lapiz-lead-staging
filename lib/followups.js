// Which leads need a person to do something. Pure (no database), so it can be tested and used
// both by the Follow-ups page and by the one daily email.
//
// The rules, in plain words:
//   waiting    a lead has sat in Drafts for more than a day without being sent to CRM
//   check      the app found the customer in Books and needs a Yes or No
//   no_quote   sent to CRM and found in Books, but no quote or invoice 7 days later
//   quote_open a quote is 14 days old and nothing has been invoiced since it
//   not_found  sent to CRM 14 days ago and the customer is still not in Books
// A lead someone pressed Stop counting on is left alone.

const DAY = 86400000;
export const RULES = { waitingDays: 1, noQuoteDays: 7, quoteOpenDays: 14, notFoundDays: 14 };

const days = (fromIso, now) => Math.floor((now - new Date(fromIso).getTime()) / DAY);
const dayOf = (iso) => String(iso || '').slice(0, 10);

//   drafts: rows from drafts (status draft or pushed) with created_at, pushed_at, books_*
//   docs:   { leadId: [lead_docs rows] } already assigned to their lead
export function followups(drafts, docs = {}, now = Date.now(), rules = RULES) {
  const out = { waiting: [], check: [], no_quote: [], quote_open: [], not_found: [] };
  for (const d of drafts || []) {
    const item = { id: d.id, company: d.company || 'Company not filled yet', salesman: d.salesman_name || null, source: d.source };
    if (d.status === 'draft') {
      const age = days(d.created_at, now);
      if (age >= rules.waitingDays) out.waiting.push({ ...item, days: age });
      continue;
    }
    if (d.status !== 'pushed' || d.books_stopped_on) continue;
    const sentAge = days(d.pushed_at || d.created_at, now);
    if (d.books_match_status === 'suggested') { out.check.push({ ...item, days: sentAge, match: d.books_match_name }); continue; }
    if (d.books_match_status !== 'confirmed') {
      if (sentAge >= rules.notFoundDays) out.not_found.push({ ...item, days: sentAge });
      continue;
    }
    const mine = (docs[d.id] || []).filter((x) => !['void', 'draft'].includes(String(x.status || '').toLowerCase()));
    const invoices = mine.filter((x) => x.doc_type === 'invoice');
    const quotes = mine.filter((x) => x.doc_type === 'estimate');
    if (!invoices.length && !quotes.length) {
      if (sentAge >= rules.noQuoteDays) out.no_quote.push({ ...item, days: sentAge });
      continue;
    }
    // The newest quote, if nothing was invoiced on or after its date.
    const last = quotes.sort((a, b) => (dayOf(a.doc_date) < dayOf(b.doc_date) ? 1 : -1))[0];
    if (last && !invoices.some((i) => dayOf(i.doc_date) >= dayOf(last.doc_date))) {
      const qAge = days(`${dayOf(last.doc_date)}T08:00:00Z`, now);
      if (qAge >= rules.quoteOpenDays) out.quote_open.push({ ...item, days: qAge, quote: last.number, amount: Number(last.total_before_vat) || 0 });
    }
  }
  for (const k of Object.keys(out)) out[k].sort((a, b) => b.days - a.days);
  return out;
}

export const LABELS = {
  waiting: 'Waiting in Drafts',
  check: 'Found in Books, needs Yes or No',
  no_quote: 'No quote yet',
  quote_open: 'Quote not invoiced yet',
  not_found: 'Not a Books customer yet',
};

export function totalCount(f) {
  return Object.values(f || {}).reduce((t, l) => t + l.length, 0);
}
