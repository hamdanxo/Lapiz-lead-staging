// Reads the money side from the database: confirmed leads, their copied documents, and which
// lead each document belongs to. Used by the lead cards and by the ROI page, so both always
// show the same numbers.
import { db } from './db';
import { dayKey } from './reports';
import { assignDocs } from './roi';

const PAGE = 1000;
const LEAD_COLUMNS = 'id, created_at, company, contact_name, books_match_name, salesman_name, source, products, crm_lead_id, books_org, books_contact_id, books_match_status, books_stopped_on';

async function pages(build) {
  const out = [];
  for (let page = 0; page < 50; page++) {
    const { data, error } = await build().range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < PAGE) break;
  }
  return out;
}

const shape = (r) => ({
  id: r.id,
  // CRM leads often have no company typed in; the Books customer it matched names it instead.
  company: r.company || r.books_match_name || r.contact_name || null,
  salesman: r.salesman_name,
  source: r.source,
  products: r.products || [],
  crm_lead_id: r.crm_lead_id,
  leadDay: dayKey(r.created_at),
  key: r.books_contact_id ? `${r.books_org}:${r.books_contact_id}` : null,
  stopDay: r.books_stopped_on || null,
  matched: r.books_match_status === 'confirmed',
  waiting: r.books_match_status === 'suggested',
});

export async function docsFor(ids) {
  const out = [];
  for (let i = 0; i < ids.length; i += 300) {
    const chunk = ids.slice(i, i + 300);
    out.push(...await pages(() => db().from('lead_docs')
      .select('draft_id, doc_id, doc_type, number, doc_date, status, total_before_vat, salesperson')
      .in('draft_id', chunk).order('doc_id', { ascending: true })));
  }
  return out;
}

// Every lead sent to CRM, and the documents each one owns.
export async function allMoney() {
  const rows = await pages(() => db().from('drafts').select(LEAD_COLUMNS).eq('status', 'pushed').order('id', { ascending: true }));
  const leads = rows.map(shape);
  const confirmed = leads.filter((l) => l.matched && l.key);
  const docs = await docsFor(confirmed.map((l) => l.id));
  return { leads, owned: assignDocs(confirmed, docs) };
}

// Just the leads on one screen, plus any other lead of the same customer, because an invoice
// can only be given to one of them and that depends on all of them.
export async function moneyFor(drafts) {
  const keys = [...new Set(drafts.filter((d) => d.books_match_status === 'confirmed' && d.books_contact_id).map((d) => d.books_contact_id))];
  if (!keys.length) return {};
  const rows = await pages(() => db().from('drafts').select(LEAD_COLUMNS)
    .eq('status', 'pushed').eq('books_match_status', 'confirmed').in('books_contact_id', keys).order('id', { ascending: true }));
  const leads = rows.map(shape);
  const docs = await docsFor(leads.map((l) => l.id));
  return assignDocs(leads, docs);
}

// Leads still in Drafts plus every lead sent to CRM, and the documents each owns: what the
// follow-up rules need.
export async function followupData() {
  const cols = 'id, status, company, salesman_name, source, created_at, pushed_at, books_org, books_contact_id, books_match_status, books_match_name, books_stopped_on';
  const rows = await pages(() => db().from('drafts').select(cols).in('status', ['draft', 'pushed']).order('id', { ascending: true }));
  const confirmed = rows.filter((r) => r.status === 'pushed' && r.books_match_status === 'confirmed' && r.books_contact_id).map(shape);
  const docs = await docsFor(confirmed.map((l) => l.id));
  return { drafts: rows, owned: assignDocs(confirmed, docs) };
}
