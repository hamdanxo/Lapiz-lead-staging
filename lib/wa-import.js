// Makes leads from the old WhatsApp chats (wa_history) and puts them under Sent to CRM, so
// Books sync can find their invoices and ROI counts them. The rules are in lib/wa-history.js.
// Nothing is sent to Zoho: these leads are already being worked, the CRM lead id stays empty.
import { db, getSetting, setSetting } from './db';
import { crmUsers, crmMeta } from './zoho';
import { parseLead } from './groq';
import { phone9, normalizeUaePhone } from './text';
import { mergeThreads, buildLeads, HISTORY_FROM } from './wa-history';

const STATE = 'wa_import';

async function pages(q) {
  const out = [];
  for (let page = 0; page < 50; page++) {
    const { data, error } = await q().range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(error.message);
    out.push(...(data || []));
    if (!data || data.length < 1000) break;
  }
  return out;
}

// The chats, one chunk at a time (each chunk can be several MB).
async function loadThreads() {
  const ids = await pages(() => db().from('wa_history').select('id').is('error', null).order('id'));
  const payloads = [];
  for (const { id } of ids) {
    const { data, error } = await db().from('wa_history').select('payload').eq('id', id).maybeSingle();
    if (error) throw new Error(`reading old chats: ${error.message}`);
    if (data) payloads.push(data.payload);
  }
  return mergeThreads(payloads);
}

async function loadContacts() {
  const rows = await pages(() => db().from('wa_contacts').select('phone,name').order('phone'));
  const saved = new Set();
  const staff = new Set();
  const names = new Map();
  for (const r of rows) {
    const k = phone9(r.phone);
    if (!k) continue;
    saved.add(k);
    if (r.name) names.set(k, r.name);
    // Our own people are saved like "Ejaz Bhai LB Dxb" or "Alim bhai Lapiz Blue".
    if (/\blb\b|lapiz/i.test(r.name || '')) staff.add(k);
  }
  return { saved, staff, names };
}

// Phone numbers of every lead already in the app, so the same customer is not added twice.
async function knownPhones() {
  const rows = await pages(() => db().from('drafts').select('phone,sender,external_id').neq('status', 'deleted').order('id'));
  const keys = new Set();
  const ext = new Set();
  for (const r of rows) {
    for (const p of [r.phone, r.sender]) { const k = phone9(p); if (k) keys.add(k); }
    if (r.external_id) ext.add(r.external_id);
  }
  return { keys, ext };
}

// dry: only count and show a sample. Otherwise save the new leads (AI fills the details later,
// see enrichHistory, because Groq only allows a few calls a minute).
export async function importWaHistory({ dry = true, fix = false } = {}) {
  const [threads, contacts, keywords, mayur, known, users] = await Promise.all([
    loadThreads(), loadContacts(), getSetting('keywords', []), getSetting('mayur_numbers', []), knownPhones(), crmUsers().catch(() => []),
  ]);
  const { leads, stats } = buildLeads(threads, { ...contacts, keywords, mayur });
  const idByName = new Map(users.map((u) => [u.name.toLowerCase(), u.id]));

  const fresh = [];
  let already = 0;
  for (const l of leads) {
    if (known.ext.has(l.key) || (l.phone && known.keys.has(phone9(l.phone)))) { already++; continue; }
    const at = new Date(Math.max(l.at, HISTORY_FROM) * 1000).toISOString();
    fresh.push({
      source: 'WhatsApp', status: 'pushed', external_id: l.key,
      sender: l.phone || null, phone: l.phone ? normalizeUaePhone(l.phone) || `+${l.phone}` : null,
      contact_name: l.name, raw_text: l.text.slice(-20000),
      salesman_name: l.salesman, salesman_id: l.salesman ? idByName.get(l.salesman.toLowerCase()) || null : null,
      cold_reason: l.cold || null,
      notes: [`Old WhatsApp chat: ${l.how}`, l.buyHint ? 'chat mentions LPO, payment or delivery' : null].filter(Boolean).join('; '),
      created_at: at, updated_at: at, pushed_at: at,
      created_by: 'wa-history', pushed_by: 'WhatsApp chat', parsed: false,
    });
  }
  stats.alreadyInApp = already;
  // The ids are for the fix below only; the report keeps the count.
  const notCustomerKeys = stats.notCustomerKeys;
  delete stats.notCustomerKeys;

  // fix: the salesman rules changed (a number in SALESMEN was wrong), so put the salesman right on
  // chat leads already saved. Only leads made from the old chats are touched.
  if (fix) {
    const mine = await pages(() => db().from('drafts').select('id,external_id,salesman_name,cold_reason').eq('created_by', 'wa-history').neq('status', 'deleted').order('id'));
    const want = new Map(leads.map((l) => [l.key, l.salesman || null]));
    const cold = new Map(leads.map((l) => [l.key, l.cold || null]));
    const drop = new Set(notCustomerKeys);
    let changed = 0;
    const gone = [];
    for (const r of mine) {
      // A job seeker or someone selling to us: taken off every page (status 'deleted', the app's
      // normal delete; the row stays in the database).
      if (drop.has(r.external_id)) { gone.push(r.id); continue; }
      // Not found any more = its only handover was to a number that is not a salesman.
      const s = want.has(r.external_id) ? want.get(r.external_id) : null;
      const c = s ? null : cold.get(r.external_id) || 'No salesman found in the chat';
      if ((r.salesman_name || null) === s && (r.cold_reason || null) === c) continue;
      await db().from('drafts').update({
        cold_reason: c, salesman_name: s, salesman_id: s ? idByName.get(s.toLowerCase()) || null : null, updated_at: new Date().toISOString(),
      }).eq('id', r.id);
      changed++;
    }
    for (let i = 0; i < gone.length; i += 100) {
      await db().from('drafts').update({ status: 'deleted', updated_at: new Date().toISOString() }).in('id', gone.slice(i, i + 100));
    }
    stats.salesmanFixed = changed;
    stats.removedNotCustomers = gone.length;
  }

  stats.new = fresh.length;

  if (dry) {
    return { dry: true, stats, sample: fresh.slice(0, 15).map((r) => ({ phone: r.phone, name: r.contact_name, salesman: r.salesman_name, at: r.created_at.slice(0, 10), notes: r.notes, text: r.raw_text.slice(0, 300) })) };
  }
  let added = 0;
  for (let i = 0; i < fresh.length; i += 100) {
    const { data, error } = await db().from('drafts')
      .upsert(fresh.slice(i, i + 100), { onConflict: 'external_id', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(`saving chat leads: ${error.message}`);
    added += (data || []).length;
  }
  const state = { at: new Date().toISOString(), ...stats, added };
  await setSetting(STATE, state);
  return state;
}

// AI reads a few chat leads at a time for company, products, quantity and category.
// Stops early when Groq says to slow down; call again later for the rest.
export async function enrichHistory(max = 6) {
  const [meta, users] = await Promise.all([crmMeta().catch(() => ({ customerCategories: [], products: [] })), crmUsers().catch(() => [])]);
  // Cold leads nobody answered are read first: their summary is what a manager needs to call back.
  const base = () => db().from('drafts').select('*').eq('created_by', 'wa-history').eq('parsed', false).neq('status', 'deleted');
  const first = await base().in('cold_reason', ['Nobody replied to the customer', 'Only the automatic reply went out, no person answered']).order('created_at', { ascending: false }).limit(max);
  if (first.error) throw new Error(first.error.message);
  let pending = first.data || [];
  if (pending.length < max) {
    const rest = await base().order('created_at').limit(max - pending.length);
    if (rest.error) throw new Error(rest.error.message);
    pending = pending.concat((rest.data || []).filter((r) => !pending.some((p) => p.id === r.id)));
  }
  let parsed = 0;
  let slowDown = false;
  for (const d of pending || []) {
    // The customer's own words first, then the handover; Groq gets a short piece only.
    const input = (d.raw_text || '').split('\n').filter((l) => !/Lapiz Blue: (ok|okay|thanks?|thank you)\.?$/i.test(l)).join('\n').slice(0, 3500);
    let out = null;
    try {
      out = await parseLead(input, { categories: meta.customerCategories, products: meta.products, salesmen: users.map((u) => u.name) });
    } catch (e) {
      if (/\b429\b/.test(e.message)) { slowDown = true; break; }
      out = null;
    }
    const patch = { parsed: true };
    if (out) {
      for (const k of ['company', 'contact_name', 'email', 'approx_qty', 'customer_category']) {
        if (!d[k] && out[k]) patch[k] = String(out[k]).slice(0, 500);
      }
      if ((!d.products || !d.products.length) && out.products && out.products.length) patch.products = out.products;
      if (out.notes) patch.notes = `${d.notes || ''}; ${String(out.notes).slice(0, 300)}`.replace(/^; /, '');
      parsed++;
    }
    await db().from('drafts').update(patch).eq('id', d.id);
  }
  const { count } = await db().from('drafts').select('id', { count: 'exact', head: true }).eq('created_by', 'wa-history').eq('parsed', false).neq('status', 'deleted');
  return { parsed, left: count || 0, slowDown };
}

export async function waImportState() {
  return getSetting(STATE, null);
}
