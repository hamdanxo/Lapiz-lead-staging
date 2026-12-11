// Brings every Zoho CRM lead from 1 January 2026 into the app as "Sent to CRM", with the CRM
// owner as the salesman, so the ROI page and the duplicate check see all of this year's leads,
// not only the ones pushed from here. Leads the app pushed itself are already here and skipped.
// Read only on the CRM side: nothing in Zoho is changed.
import { db, getSetting, setSetting } from './db';
import { crmLeadsSince, crmUsers } from './zoho';
import { normalizeUaePhone, crmLeadRow } from './text';

export const IMPORT_FROM = '2026-01-01T00:00:00+04:00';
const STATE = 'crm_import';

// Pages of 1000 ids, because a select returns at most 1000 rows.
async function knownCrmIds() {
  const ids = new Set();
  for (let page = 0; page < 20; page++) {
    const { data, error } = await db().from('drafts').select('crm_lead_id')
      .not('crm_lead_id', 'is', null).range(page * 1000, page * 1000 + 999);
    if (error) throw new Error(`reading leads: ${error.message}`);
    for (const r of data || []) ids.add(String(r.crm_lead_id));
    if (!data || data.length < 1000) break;
  }
  return ids;
}

// full: start again from 1 January (the button in Settings). Otherwise only the last few days
// are asked for, which is what Fetch and the nightly run do.
export async function importCrmLeads({ full = false } = {}) {
  const state = (await getSetting(STATE, null)) || {};
  let since = IMPORT_FROM;
  if (!full && state.newest) {
    const back = new Date(new Date(state.newest).getTime() - 3 * 864e5);
    since = back.toISOString().replace(/\.\d{3}Z$/, '+00:00');
    if (since < IMPORT_FROM) since = IMPORT_FROM;
  }
  const [rows, users, known] = await Promise.all([crmLeadsSince(since), crmUsers().catch(() => []), knownCrmIds()]);
  const names = new Map(users.map((u) => [String(u.id), u.name]));

  let added = 0;
  let newest = state.newest || null;
  const fresh = [];
  for (const r of rows) {
    if (r.Created_Time && (!newest || r.Created_Time > newest)) newest = r.Created_Time;
    if (known.has(String(r.id))) continue;
    const row = crmLeadRow(r, names);
    if (row.phone) row.phone = normalizeUaePhone(row.phone) || row.phone;
    fresh.push(row);
  }
  for (let i = 0; i < fresh.length; i += 100) {
    const { data, error } = await db().from('drafts')
      .upsert(fresh.slice(i, i + 100), { onConflict: 'external_id', ignoreDuplicates: true }).select('id');
    if (error) throw new Error(`saving CRM leads: ${error.message}`);
    added += (data || []).length;
  }
  const out = { at: new Date().toISOString(), since, seen: rows.length, added, newest, total: (state.total || 0) + added };
  await setSetting(STATE, out);
  return out;
}

export async function importState() {
  return getSetting(STATE, null);
}
