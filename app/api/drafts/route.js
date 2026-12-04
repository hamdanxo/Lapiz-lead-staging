import { db } from '@/lib/db';
import { requireUser, json } from '@/lib/auth';
import { docsWithLinks } from '@/lib/docs';
import { moveDraft } from '@/lib/drafts';
import { answerMatch, windowDays } from '@/lib/books-sync';
import { leadMoney } from '@/lib/roi';
import { dayKey } from '@/lib/reports';

export const dynamic = 'force-dynamic';

const EDITABLE = ['company', 'contact_name', 'phone', 'email', 'approx_qty', 'trn', 'customer_category', 'products', 'salesman_id', 'salesman_name', 'notes', 'source'];

export async function GET(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const params = new URL(req.url).searchParams;
  const status = params.get('status') || 'draft';
  const oldestFirst = params.get('sort') === 'old'; // the sort toggle above the list
  const count = (s) => db().from('drafts').select('id', { count: 'exact', head: true }).eq('status', s);
  const [list, c1, c2, c3] = await Promise.all([
    db().from('drafts').select('*').eq('status', status)
      .order(status === 'pushed' ? 'pushed_at' : 'created_at', { ascending: oldestFirst }).limit(200),
    count('draft'), count('filtered'), count('pushed'),
  ]);
  if (list.error) return json({ error: list.error.message }, 500);
  const drafts = list.data || [];
  const docs = await docsWithLinks(drafts.map((d) => d.id)).catch(() => []);
  const money = status === 'pushed' ? await leadMoneyFor(drafts).catch(() => ({})) : {};
  return json({ drafts, docs, money, counts: { draft: c1.count || 0, filtered: c2.count || 0, pushed: c3.count || 0 } });
}

// What each lead on screen has earned so far, counted here so the browser never adds up money.
// Only documents inside the counting window count; the rest are copied but ignored.
async function leadMoneyFor(drafts) {
  const ids = drafts.filter((d) => d.books_match_status === 'confirmed').map((d) => d.id);
  if (!ids.length) return {};
  const days = await windowDays();
  const { data, error } = await db().from('lead_docs')
    .select('draft_id, doc_type, doc_date, status, total_before_vat').in('draft_id', ids);
  if (error) throw new Error(error.message);
  const by = {};
  for (const row of data || []) (by[row.draft_id] = by[row.draft_id] || []).push(row);
  const out = {};
  for (const d of drafts) {
    if (!by[d.id]) continue;
    out[d.id] = leadMoney(by[d.id], dayKey(d.created_at), days);
  }
  return out;
}

// Save edits, or change status:
//   { id, fields: {...} }                        edit a draft
//   { id, action: 'delete' }                     hide a draft
//   { ids: [...], action: 'move', to: 'draft' | 'filtered' }   move between tabs; from Sent to CRM = recall
//   { id, action: 'restore' }                    old name for move to draft
//   { ids: [...], action: 'remove_sent' }        hide pushed leads from the list, CRM untouched
//   { id, action: 'books_match', yes: true }     answer "same customer as X in Books?"
export async function PATCH(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const body = await req.json();

  // Yes confirms the Books customer, No sends the lead back to be matched again tonight.
  if (body.action === 'books_match') {
    const r = await answerMatch(body.id, !!body.yes);
    return r.ok ? json({ ok: true }) : json({ error: r.error }, 400);
  }

  if (body.action === 'move' || body.action === 'restore') {
    const to = body.action === 'restore' ? 'draft' : body.to;
    if (!['draft', 'filtered'].includes(to)) return json({ error: 'Can only move to Drafts or Filtered out' }, 400);
    const ids = (body.ids || (body.id ? [body.id] : [])).filter(Boolean).slice(0, 500);
    const results = [];
    for (const id of ids) results.push({ id, ...(await moveDraft(id, to)) });
    return json({ results });
  }

  // { ids: [...], action: 'remove_sent' } clears leads from the "Sent to CRM" list.
  // Only the app's copy is hidden; the lead in Zoho CRM is not touched.
  if (body.action === 'remove_sent') {
    const ids = (body.ids || []).filter(Boolean).slice(0, 500);
    if (!ids.length) return json({ removed: 0 });
    const { data, error } = await db().from('drafts')
      .update({ status: 'deleted', updated_at: new Date().toISOString() })
      .in('id', ids).eq('status', 'pushed').select('id');
    if (error) return json({ error: error.message }, 500);
    return json({ removed: (data || []).length });
  }

  const { data: cur } = await db().from('drafts').select('status').eq('id', body.id).maybeSingle();
  if (!cur) return json({ error: 'Draft not found' }, 404);
  if (cur.status === 'pushed') return json({ error: 'Already sent to CRM, edit it in Zoho instead' }, 409);

  let patch = { updated_at: new Date().toISOString() };
  if (body.action === 'delete') patch.status = 'deleted';
  else {
    for (const k of EDITABLE) if (k in (body.fields || {})) patch[k] = body.fields[k];
  }
  const { data, error } = await db().from('drafts').update(patch).eq('id', body.id).select('*').single();
  if (error) return json({ error: error.message }, 500);
  return json({ draft: data });
}
