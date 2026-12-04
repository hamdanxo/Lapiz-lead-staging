// The nightly Zoho Books copy. Four stages, in order:
//   contacts  copy every customer from both organisations into books_contacts
//   match     match each pushed lead to a customer
//   docs      for confirmed leads, copy the quotes, invoices and credit notes
//   trn       fill in the TRN and the Books salesperson, which only the per-contact call has
//
// The TRN backfill is last and takes a fixed bite each night: there are thousands of
// customers and one call each, so it would starve everything else if it had to finish first.
// Matching works from the first night on phone, email and name, and gets the TRN later.
//
// A Vercel function is short-lived, so a run does as much as it can inside a time budget and
// writes down where it stopped. The next run picks it up. One pass through all four stages
// ends with stage 'done'; the next night starts a fresh pass.

import { db, getSetting, setSetting } from './db';
import { dayKey } from './reports';
import { ORGS, DOC_TYPES, DEFAULT_WINDOW_DAYS, buildIndex, matchLead, invoicedUnder, countableDocs, addDays } from './roi';
import * as books from './books';

const STATE = 'books_sync';
const PAGE = 1000; // Supabase returns at most 1000 rows per select
const TRN_PER_RUN = 250; // per-contact calls per run; the rest wait for the next night
const LEADS_PER_RUN = 40; // leads whose documents we refresh per run

export async function windowDays() {
  const v = Number(await getSetting('count_window_days', DEFAULT_WINDOW_DAYS));
  return Number.isFinite(v) && v > 0 ? Math.min(Math.round(v), 3650) : DEFAULT_WINDOW_DAYS;
}

// `last` is the pass that finished, and is what Settings shows. The rest of the object is the
// pass still running, so starting a new one never blanks out the figures on screen.
function freshState(previous) {
  return {
    stage: 'contacts',
    org_i: 0,
    page: 1,
    started_at: new Date().toISOString(),
    counts: { contacts: 0, trn: 0, matched: 0, docs: 0, errors: 0 },
    errors: [],
    last: (previous && previous.last) || null,
  };
}

export async function syncState() {
  return (await getSetting(STATE, null)) || { stage: 'done', last: null };
}

// One run. Returns the state so the caller can show progress and decide whether to run again.
export async function runBooksSync({ budgetMs = 50000, restart = false } = {}) {
  books.resetCalls();
  const deadline = Date.now() + budgetMs;
  const out_of_time = () => Date.now() > deadline;

  const before = await getSetting(STATE, null);
  let s = before;
  if (restart || !s || s.stage === 'done' || !s.stage) s = freshState(before);
  const note = (msg) => {
    s.counts.errors++;
    if (s.errors.length < 12) s.errors.push(String(msg).slice(0, 300));
  };

  const stages = { contacts: stageContacts, match: stageMatch, docs: stageDocs, trn: stageTrn };
  // Each stage reports its own trouble and hands over, so one broken stage never hides the rest.
  while (s.stage !== 'done' && !out_of_time()) {
    const step = stages[s.stage];
    if (!step) { s.stage = 'done'; break; }
    try {
      await step(s, out_of_time);
    } catch (e) {
      note(`${s.stage}: ${e.message}`);
      s.stage = nextStage(s.stage);
    }
    await save(s);
  }

  s.calls = books.callsSpent();
  // A finished pass is recorded as the one to show; a half-done one is left as progress.
  if (s.stage === 'done') s.last = { at: new Date().toISOString(), counts: s.counts, errors: s.errors };
  await save(s);
  return s;
}

const ORDER = ['contacts', 'match', 'docs', 'trn', 'done'];
function nextStage(stage) {
  return ORDER[ORDER.indexOf(stage) + 1] || 'done';
}

async function save(s) {
  await setSetting(STATE, s).catch(() => {});
}

// ---------- stage 1: copy the customers ----------

async function stageContacts(s, out_of_time) {
  while (s.org_i < ORGS.length) {
    const org = ORGS[s.org_i].id;
    const { contacts, hasMore } = await books.contactsPage(org, s.page);
    if (contacts.length) {
      const { error } = await db().from('books_contacts').upsert(
        contacts.map((c) => ({
          org: c.org,
          contact_id: c.contact_id,
          company_name: c.company_name,
          phones: c.phones,
          emails: c.emails,
          books_status: c.books_status,
          vat_registered: c.vat_registered,
          last_modified: c.last_modified,
          updated_at: new Date().toISOString(),
        })),
        { onConflict: 'org,contact_id' },
      );
      if (error) throw new Error(`saving customers: ${error.message}`);
      s.counts.contacts += contacts.length;
    }
    if (hasMore) { s.page++; } else { s.org_i++; s.page = 1; }
    if (out_of_time()) return;
  }
  s.stage = 'match';
}

// ---------- stage 2: match the leads ----------

async function allContacts() {
  const out = [];
  for (let page = 0; page < 60; page++) {
    const { data, error } = await db().from('books_contacts')
      .select('org, contact_id, company_name, phones, emails, extra_phones, extra_emails, trn')
      .order('contact_id', { ascending: true })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`reading customers: ${error.message}`);
    out.push(...(data || []).map((c) => ({
      org: c.org,
      contact_id: c.contact_id,
      company_name: c.company_name,
      trn: c.trn,
      phones: [...(c.phones || []), ...(c.extra_phones || [])],
      emails: [...(c.emails || []), ...(c.extra_emails || [])],
    })));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

// Leads with no match yet, and leads that found nobody last time, are tried again. A match a
// person already said "no" to is remembered in books_rejected so it is not suggested twice.
async function stageMatch(s, out_of_time) {
  const contacts = await allContacts();
  if (!contacts.length) { s.stage = 'docs'; return; }
  const index = buildIndex(contacts);

  const { data, error } = await db().from('drafts')
    .select('id, company, phone, email, trn, books_rejected')
    .eq('status', 'pushed')
    .or('books_match_status.is.null,books_match_status.eq.no_match')
    .limit(2000);
  if (error) throw new Error(`reading leads: ${error.message}`);

  const noMatch = [];
  for (const lead of data || []) {
    const rejected = new Set(lead.books_rejected || []);
    const hit = matchLead(lead, index);
    if (!hit || rejected.has(`${hit.org}:${hit.contact_id}`)) { noMatch.push(lead.id); continue; }
    await db().from('drafts').update({
      books_contact_id: hit.contact_id, books_org: hit.org, books_match_method: hit.method,
      books_match_name: hit.name, books_match_status: 'suggested',
    }).eq('id', lead.id);
    s.counts.matched++;
  }
  // Every lead that found nobody gets the same row, so one statement does the lot.
  for (let i = 0; i < noMatch.length; i += 200) {
    await db().from('drafts').update({
      books_match_status: 'no_match',
      books_contact_id: null, books_org: null, books_match_method: null, books_match_name: null,
    }).in('id', noMatch.slice(i, i + 200));
  }
  s.stage = 'docs';
}

// ---------- stage 3: the documents ----------

// Only confirmed leads, and only ones not already refreshed in this pass, so the stage always
// runs out of work instead of going round for ever. Longest unrefreshed first.
async function stageDocs(s, out_of_time) {
  const days = await windowDays();
  const today = dayKey(new Date());
  const { data, error } = await db().from('drafts')
    .select('id, created_at, salesman_name, books_contact_id, books_org, books_docs_at')
    .eq('status', 'pushed').eq('books_match_status', 'confirmed')
    .not('books_contact_id', 'is', null)
    .or(`books_docs_at.is.null,books_docs_at.lt."${s.started_at}"`)
    .order('books_docs_at', { ascending: true, nullsFirst: true })
    .limit(LEADS_PER_RUN);
  if (error) throw new Error(`reading leads: ${error.message}`);

  for (const lead of data || []) {
    if (out_of_time()) return;
    const leadDay = dayKey(lead.created_at);
    const windowEnd = addDays(leadDay, days);
    // Once the window has closed and we have looked at least once since, there is nothing
    // new to find. The stamp is still moved on so the lead drops out of this pass; no Books
    // call is made for it.
    if (windowEnd < today && lead.books_docs_at && dayKey(lead.books_docs_at) > windowEnd) {
      await db().from('drafts').update({ books_docs_at: new Date().toISOString() }).eq('id', lead.id);
      continue;
    }
    try {
      await leadDocs(lead, leadDay, days, s);
    } catch (e) {
      s.counts.errors++;
      if (s.errors.length < 12) s.errors.push(`lead ${lead.id}: ${e.message}`.slice(0, 300));
      // Stamped anyway, so one unhappy lead cannot hold the whole pass open.
      await db().from('drafts').update({ books_docs_at: new Date().toISOString() }).eq('id', lead.id);
    }
  }
  if (!data || data.length < LEADS_PER_RUN) s.stage = 'trn';
}

// ---------- stage 4: the TRN and the Books salesperson ----------

// The customer list does not carry a TRN, so every customer needs a call of its own. There
// are thousands, so each run takes one bite, newest-looking first, and the rest wait for
// tomorrow night. detailed_at records who has been done.
async function stageTrn(s, out_of_time) {
  const { data, error } = await db().from('books_contacts')
    .select('org, contact_id')
    .is('detailed_at', null)
    .order('vat_registered', { ascending: false })
    .limit(TRN_PER_RUN);
  if (error) throw new Error(`reading customers: ${error.message}`);

  for (const row of data || []) {
    if (out_of_time()) return;
    let patch = { detailed_at: new Date().toISOString() };
    try {
      const d = await books.contactDetail(row.org, row.contact_id);
      patch = { ...patch, trn: d.trn || null, salesperson: d.salesperson || null, extra_phones: d.phones, extra_emails: d.emails };
      if (d.trn) s.counts.trn++;
    } catch (e) {
      // detailed_at is stamped either way, so a customer Books refuses is not retried nightly.
      s.counts.errors++;
      if (s.errors.length < 12) s.errors.push(`customer ${row.contact_id}: ${e.message}`.slice(0, 300));
    }
    await db().from('books_contacts').update(patch).eq('org', row.org).eq('contact_id', row.contact_id);
  }
  s.stage = 'done'; // one bite per pass, whatever is left waits for the next one
}

async function leadDocs(lead, leadDay, days, s) {
  const org = lead.books_org;
  const customer = lead.books_contact_id;

  const { data: have } = await db().from('lead_docs')
    .select('doc_type, doc_id, last_modified').eq('draft_id', lead.id);
  const seen = new Map((have || []).map((d) => [`${d.doc_type}:${d.doc_id}`, d.last_modified]));

  for (const type of DOC_TYPES) {
    const list = await books.docList(org, type, customer, leadDay);
    for (const row of list) {
      const key = `${type}:${row.doc_id}`;
      // Unchanged since the last copy: the amount and the lines cannot have moved, so the
      // expensive per-document call is skipped.
      if (seen.has(key) && seen.get(key) && seen.get(key) === row.last_modified) continue;
      const detail = await books.docDetail(org, type, row.doc_id);
      const { error } = await db().from('lead_docs').upsert({
        draft_id: lead.id,
        org,
        doc_type: type,
        doc_id: row.doc_id,
        number: row.number,
        doc_date: row.doc_date,
        status: detail.status || row.status,
        total_before_vat: detail.total_before_vat,
        salesperson: detail.salesperson || row.salesperson,
        line_items: detail.line_items,
        last_modified: row.last_modified,
        updated_at: new Date().toISOString(),
      }, { onConflict: 'draft_id,doc_type,doc_id' });
      if (error) throw new Error(`saving ${type} ${row.number}: ${error.message}`);
      s.counts.docs++;
      // Documents carry the customer's TRN, so one is learned here for free.
      if (detail.trn) {
        await db().from('books_contacts').update({ trn: detail.trn })
          .eq('org', org).eq('contact_id', customer).is('trn', null);
      }
    }
  }

  const existing = await books.hadInvoiceBefore(org, customer, leadDay).catch(() => null);
  // Only documents that actually count for this lead can say who it was invoiced under.
  const { data: all } = await db().from('lead_docs')
    .select('doc_type, doc_date, status, salesperson, total_before_vat').eq('draft_id', lead.id);
  const under = invoicedUnder(countableDocs(all || [], leadDay, days), lead.salesman_name);

  const patch = {
    books_docs_at: new Date().toISOString(),
    books_invoiced_under: under ? under.join(', ') : null,
  };
  if (existing !== null) patch.existing_customer = existing;
  await db().from('drafts').update(patch).eq('id', lead.id);
}

// ---------- a person answered the "same customer?" question ----------

// Yes: the match is confirmed and the documents are pulled on the next run.
// No: the lead goes back to no_match and this customer is remembered as wrong, so tonight's
// run does not suggest the very same one again.
export async function answerMatch(id, yes) {
  const { data: d } = await db().from('drafts')
    .select('id, status, books_contact_id, books_org, books_rejected, books_match_status').eq('id', id).maybeSingle();
  if (!d) return { ok: false, error: 'Lead not found' };
  if (d.status !== 'pushed') return { ok: false, error: 'Only leads already sent to CRM can be matched' };
  if (d.books_match_status !== 'suggested') return { ok: false, error: 'There is no suggested customer to answer' };

  if (yes) {
    const { error } = await db().from('drafts')
      .update({ books_match_status: 'confirmed', books_docs_at: null, updated_at: new Date().toISOString() })
      .eq('id', id).eq('books_match_status', 'suggested');
    return error ? { ok: false, error: error.message } : { ok: true };
  }

  const rejected = [...new Set([...(d.books_rejected || []), `${d.books_org}:${d.books_contact_id}`])];
  const { error } = await db().from('drafts').update({
    books_match_status: 'no_match',
    books_contact_id: null, books_org: null, books_match_method: null, books_match_name: null,
    books_rejected: rejected,
    updated_at: new Date().toISOString(),
  }).eq('id', id).eq('books_match_status', 'suggested');
  return error ? { ok: false, error: error.message } : { ok: true };
}
