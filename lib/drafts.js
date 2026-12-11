import { db, getSetting, setSetting } from './db';
import { nextInRotation, normCompany, samePhone, stripHtml, normalizeUaePhone, forwardedSalesman, canMove, forwardedDate, ownAddress } from './text';
import { crmUsers, crmMeta, mailLeadsFolder, mailContent, mailSent, crmDeleteLead } from './zoho';
import { parseLead } from './groq';
import { saveEmailDocs, docText, trnFromDocs } from './docs';
import { importCrmLeads } from './crm-import';
import { allContacts } from './books-sync';
import { buildIndex, matchLead } from './roi';
import * as books from './books';

// Insert a new draft. Skips silently if the same message was already stored.
export async function insertDraft(row) {
  const record = { ...row };
  if (record.status !== 'filtered' && !record.salesman_id) {
    const rot = await getSetting('rotation', { ids: [], next: 0 });
    const pick = nextInRotation(rot);
    if (pick.id) {
      record.salesman_id = pick.id;
      await setSetting('rotation', pick.rotation);
    }
  }
  const { data, error } = await db()
    .from('drafts')
    .upsert(record, { onConflict: 'external_id', ignoreDuplicates: true })
    .select('id');
  if (error) throw new Error(`could not save draft: ${error.message}`);
  return data && data[0] ? data[0].id : null;
}

// Move one lead to another tab ('draft' or 'filtered'). A lead in Sent to CRM is recalled:
// its CRM lead is deleted first, and its documents are marked as not in the CRM any more
// so the next push attaches them again. Never throws; returns { ok, error }.
export async function moveDraft(id, to) {
  const { data: d } = await db().from('drafts').select('id,status,crm_lead_id,company').eq('id', id).maybeSingle();
  if (!d) return { ok: false, error: 'Lead not found' };
  if (!canMove(d.status, to)) return { ok: false, error: `Cannot move from ${d.status} to ${to}` };
  const name = d.company || 'lead';
  if (d.status === 'pushed') {
    if (d.crm_lead_id) {
      try { await crmDeleteLead(d.crm_lead_id); } catch (e) { return { ok: false, error: `${name}: ${e.message}` }; }
    }
    await db().from('draft_docs').update({ crm_attachment_id: null }).eq('draft_id', id);
  }
  // .eq('status', d.status) makes this a no-op if someone else moved it meanwhile.
  const { data: moved, error } = await db().from('drafts')
    .update({ status: to, crm_lead_id: null, pushed_at: null, pushed_by: null, push_error: null, updated_at: new Date().toISOString() })
    .eq('id', id).eq('status', d.status).select('id');
  if (error) return { ok: false, error: `${name}: ${error.message}` };
  if (!moved || !moved.length) return { ok: false, error: `${name}: it was already moved by someone else` };
  return { ok: true };
}

// Pull every email in the Zoho Mail "Leads" folder that we have not stored yet.
// If Tarun already forwarded that email to a salesman, that salesman gets the lead (no round robin).
export async function fetchEmail(users = []) {
  const { account_id, folder_id, messages } = await mailLeadsFolder(30);
  let sent = [];
  try { sent = await mailSent(200); } catch { /* still import, just without forward check */ }
  let added = 0;
  if (messages.length) {
    const ids = messages.map((m) => `email:${m.messageId}`);
    const { data: seen } = await db().from('drafts').select('external_id').in('external_id', ids);
    const seenSet = new Set((seen || []).map((s) => s.external_id));
    for (const m of messages) {
      const ext = `email:${m.messageId}`;
      if (seenSet.has(ext)) continue;
      let body = '';
      try { body = stripHtml(await mailContent(account_id, folder_id, m.messageId)); } catch { body = m.summary || ''; }
      const fwd = forwardedSalesman(m.subject, sent, users);
      const from = m.fromAddress || null;
      // An old enquiry forwarded again (Adil sends website enquiries on) keeps its real day.
      const original = forwardedDate(body);
      const old = original && Date.now() - new Date(original).getTime() > 2 * 864e5 ? original : null;
      const id = await insertDraft({
        source: 'Email',
        status: 'draft',
        external_id: ext,
        sender: m.fromAddress || m.sender,
        // Our own colleague forwarding it is not the customer; AI reads the real one from the body.
        email: from && !ownAddress(from) ? from : null,
        ...(old ? { created_at: old } : {}),
        salesman_id: fwd ? fwd.id : null,
        raw_text: `Subject: ${m.subject || ''}\nFrom: ${m.sender || m.fromAddress || ''}${fwd ? `\nForwarded to: ${fwd.name}` : ''}\n\n${body}`.slice(0, 20000),
      });
      if (id) {
        added++;
        if (m.hasAttachment && m.hasAttachment !== '0') {
          try {
            await saveEmailDocs(id, m.messageId, { account_id, folder_id });
            await trnFromDocs(id);
          } catch (e) {
            await db().from('drafts').update({ push_error: `Could not copy the email attachments: ${e.message}`.slice(0, 300) }).eq('id', id);
          }
        }
      }
    }
  }
  // Forwarded after it was fetched? Re-check email drafts still waiting for review.
  if (sent.length && users.length) {
    const { data: open } = await db().from('drafts').select('id,raw_text,salesman_id').eq('source', 'Email').eq('status', 'draft');
    for (const d of open || []) {
      const subject = ((d.raw_text || '').match(/^Subject: (.*)$/m) || [])[1];
      const fwd = forwardedSalesman(subject, sent, users);
      if (!fwd || fwd.id === d.salesman_id) continue;
      const raw = /\nForwarded to: /.test(d.raw_text || '')
        ? d.raw_text.replace(/\nForwarded to: .*/, `\nForwarded to: ${fwd.name}`)
        : (d.raw_text || '').replace(/^(Subject: .*\n(?:From: .*)?)/, `$1\nForwarded to: ${fwd.name}`);
      await db().from('drafts').update({ salesman_id: fwd.id, raw_text: raw, updated_at: new Date().toISOString() }).eq('id', d.id);
    }
  }
  return added;
}

// Fill blanks on unparsed drafts using Groq, then flag possible duplicates.
export async function enrichPending(users, meta, max = 15) {
  const { data: pending } = await db()
    .from('drafts').select('*').eq('status', 'draft').eq('parsed', false)
    .order('created_at', { ascending: true }).limit(max);
  let parsed = 0;
  for (const d of pending || []) {
    const patch = { parsed: true, updated_at: new Date().toISOString() };
    try {
      const docs = await docText(d.id).catch(() => '');
      const input = docs ? `${(d.raw_text || '').slice(0, 3000)}\n\nAttached documents:\n${docs}` : d.raw_text;
      const out = input
        ? await parseLead(input, {
            categories: meta.customerCategories,
            products: meta.products,
            salesmen: users.map((u) => u.name),
          })
        : null;
      if (out) {
        for (const k of ['company', 'contact_name', 'phone', 'email', 'approx_qty', 'customer_category', 'notes']) {
          if (!d[k] && out[k]) patch[k] = String(out[k]).slice(0, 500);
        }
        // Same phone format as the counter form (+9715...), when it is a UAE number.
        if (patch.phone) patch.phone = normalizeUaePhone(patch.phone) || patch.phone;
        if ((!d.products || !d.products.length) && out.products && out.products.length) patch.products = out.products;
        // A salesman named in the message overrides the round robin pick.
        // A lead already forwarded to a salesman by email keeps that salesman.
        if (out.salesman && !/\nForwarded to: /.test(d.raw_text || '')) {
          // Only salesmen: a manager's name in an email signature (Adil forwarding) is not a pick.
          const sales = users.filter((u) => /sales/i.test(u.role || ''));
          const hit = sales.find((u) => u.name.toLowerCase().includes(String(out.salesman).toLowerCase().split(' ')[0]));
          if (hit) patch.salesman_id = hit.id;
        }
        parsed++;
      }
    } catch (e) {
      patch.parsed = false; // try again on the next fetch
      patch.push_error = `AI pre-fill skipped: ${e.message}`.slice(0, 300);
    }
    if (!d.phone && !patch.phone && d.source !== 'Email' && d.sender) patch.phone = d.sender;
    await db().from('drafts').update(patch).eq('id', d.id);
  }
  return parsed;
}

export const IN_CRM = 'Already in Zoho CRM:';
export const IN_BOOKS = 'Existing Books customer:';

const plainName = (v) => String(v || '').toLowerCase().replace(/[^a-z]/g, '');
const sameLead = (a, b) =>
  (a.phone && b.phone && samePhone(a.phone, b.phone)) ||
  (a.email && b.email && !ownAddress(a.email) && a.email.trim().toLowerCase() === b.email.trim().toLowerCase()) ||
  (normCompany(a.company).length > 3 && normCompany(a.company) === normCompany(b.company));

async function pushedLeads() {
  const out = [];
  for (let page = 0; page < 20; page++) {
    const { data, error } = await db().from('drafts')
      .select('id, company, phone, email, salesman_id, salesman_name, created_at, source')
      .eq('status', 'pushed').order('created_at', { ascending: false }).range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// Who looks after an existing Books customer: the salesperson on the customer, else the one on
// their newest invoice or quote. Two cheap list calls at most.
async function booksSalesperson(org, contactId) {
  const { data } = await db().from('books_contacts').select('salesperson').eq('org', org).eq('contact_id', contactId).maybeSingle();
  if (data && data.salesperson) return data.salesperson;
  let best = null;
  for (const type of ['invoice', 'estimate']) {
    const rows = await books.docList(org, type, contactId, '2020-01-01', 1).catch(() => []);
    for (const r of rows) if (r.salesperson && (!best || r.doc_date > best.doc_date)) best = r;
  }
  return best ? best.salesperson : null;
}

// Every lead waiting in New leads is checked against:
//   1. leads already in Zoho CRM (pushed from here or brought in from the CRM). A repeat goes
//      to Not a lead, with the same salesman and a note saying who has it.
//   2. Zoho Books customers. The lead stays (an old customer asking again is real work) but
//      goes to the salesman who already looks after that customer.
//   3. other new leads of the last 7 days (two messages from the same person).
// A lead a person brought back from Not a lead keeps its note and is not moved again.
export async function flagDuplicates(users = []) {
  const { data: open } = await db().from('drafts')
    .select('id, company, phone, email, source, created_at, salesman_id, salesman_name, dup_warning, raw_text')
    .eq('status', 'draft').order('created_at', { ascending: true });
  if (!open || !open.length) return { inCrm: 0, inBooks: 0 };
  const pushed = await pushedLeads();
  const since = new Date(Date.now() - 7 * 864e5).toISOString();
  const forwarded = (d) => /\nForwarded to: /.test(d.raw_text || '');
  let index = null;
  const counts = { inCrm: 0, inBooks: 0 };

  for (let i = 0; i < open.length; i++) {
    const d = open[i];
    const note = d.dup_warning || '';
    if (note.startsWith(IN_CRM)) continue; // a person kept it on purpose

    const crm = pushed.find((p) => sameLead(d, p));
    if (crm) {
      const day = new Date(crm.created_at).toLocaleDateString('en-GB', { timeZone: 'Asia/Dubai', day: 'numeric', month: 'short', year: 'numeric' });
      await db().from('drafts').update({
        status: 'filtered',
        dup_warning: `${IN_CRM} given to ${crm.salesman_name || 'no salesman'} on ${day} (${crm.source}${crm.company ? `, ${crm.company}` : ''}).`,
        salesman_id: crm.salesman_id || d.salesman_id,
        salesman_name: crm.salesman_name || d.salesman_name,
        updated_at: new Date().toISOString(),
      }).eq('id', d.id);
      counts.inCrm++;
      continue;
    }

    if (note.startsWith(IN_BOOKS)) continue; // already looked up once

    if (!index) index = buildIndex(await allContacts().catch(() => []));
    const hit = matchLead({ ...d, email: ownAddress(d.email) ? null : d.email }, index);
    // A name alone is only trusted when the lead has a real company name to compare.
    if (hit && (hit.method !== 'name' || normCompany(d.company).length > 3)) {
      const who = await booksSalesperson(hit.org, hit.contact_id).catch(() => null);
      const user = who ? users.find((u) => /sales/i.test(u.role || '') && plainName(u.name) === plainName(who)) : null;
      const patch = { dup_warning: `${IN_BOOKS} ${hit.name}${who ? `, looked after by ${who}` : ''}.`, updated_at: new Date().toISOString() };
      // Tarun forwarding it to someone by email wins; otherwise the customer's own salesman.
      if (user && !forwarded(d)) { patch.salesman_id = user.id; patch.salesman_name = user.name; }
      await db().from('drafts').update(patch).eq('id', d.id);
      counts.inBooks++;
      continue;
    }

    const twin = d.created_at >= since ? open.slice(0, i).find((b) => b.created_at >= since && sameLead(d, b)) : null;
    const warn = twin ? `Looks like a repeat of a ${twin.source} lead from ${new Date(twin.created_at).toLocaleDateString('en-GB')}` : null;
    if (warn !== (d.dup_warning || null)) await db().from('drafts').update({ dup_warning: warn }).eq('id', d.id);
  }
  return counts;
}

export async function salesmanNames(users) {
  const map = Object.fromEntries(users.map((u) => [u.id, u.name]));
  const { data } = await db().from('drafts').select('id,salesman_id,salesman_name').eq('status', 'draft');
  for (const d of data || []) {
    const name = d.salesman_id ? map[d.salesman_id] || null : null;
    if (name !== d.salesman_name) await db().from('drafts').update({ salesman_name: name }).eq('id', d.id);
  }
}

// Email leads still waiting that carry a colleague's address as the customer's (a forward), or
// today's date for an old forwarded enquiry, are put right: the address is cleared so AI reads
// the real one from the message, and the lead gets the enquiry's own day.
async function cleanForwarded() {
  const { data } = await db().from('drafts').select('id, email, raw_text, created_at').eq('source', 'Email').eq('status', 'draft');
  for (const d of data || []) {
    const patch = {};
    if (ownAddress(d.email)) { patch.email = null; patch.parsed = false; }
    const original = forwardedDate(d.raw_text);
    if (original && new Date(d.created_at).getTime() - new Date(original).getTime() > 2 * 864e5) patch.created_at = original;
    if (Object.keys(patch).length) await db().from('drafts').update(patch).eq('id', d.id);
  }
}

// The whole "Fetch leads" run. Each step reports its own result so one failure doesn't hide the rest.
export async function runFetch() {
  const report = { email: null, parsed: 0, errors: [] };
  let users = [];
  let meta = { customerCategories: [], products: [] };
  try { users = await crmUsers({ fresh: true }); } catch (e) { report.errors.push(`CRM users: ${e.message}`); }
  try { meta = await crmMeta(); } catch (e) { report.errors.push(`CRM options: ${e.message}`); }
  try { report.crm = (await importCrmLeads()).added; } catch (e) { report.errors.push(`CRM leads: ${e.message}`); }
  try { report.email = await fetchEmail(users); } catch (e) { report.errors.push(`Email: ${e.message}`); }
  try { await cleanForwarded(); } catch (e) { report.errors.push(`Old forwards: ${e.message}`); }
  try { report.parsed = await enrichPending(users, meta); } catch (e) { report.errors.push(`AI pre-fill: ${e.message}`); }
  try { report.repeats = await flagDuplicates(users); } catch (e) { report.errors.push(`Duplicate check: ${e.message}`); }
  if (users.length) { try { await salesmanNames(users); } catch {} }
  return report;
}
