import { getSetting, setSetting } from './db';

const ACCOUNTS = () => process.env.ZOHO_ACCOUNTS_URL || 'https://accounts.zoho.com';
const API = () => process.env.ZOHO_API_URL || 'https://www.zohoapis.com';
const MAIL = () => process.env.ZOHO_MAIL_URL || 'https://mail.zoho.com';

export const CRM_SCOPES = 'ZohoCRM.modules.leads.ALL,ZohoCRM.modules.attachments.CREATE,ZohoCRM.users.READ,ZohoCRM.settings.fields.READ,ZohoCRM.settings.layouts.READ';
export const MAIL_SCOPES = 'ZohoMail.accounts.READ,ZohoMail.folders.READ,ZohoMail.messages.READ,ZohoMail.messages.CREATE';
// Books is read-only on purpose: the app must never create, change or delete anything there.
export const BOOKS_SCOPES = 'ZohoBooks.contacts.READ,ZohoBooks.invoices.READ,ZohoBooks.estimates.READ,ZohoBooks.creditnotes.READ,ZohoBooks.settings.READ';

export const KINDS = ['crm', 'mail', 'books'];

// One-time: swap the 10-minute "Generate Code" grant for a long-lived refresh token.
export async function connect(kind, { client_id, client_secret, code }) {
  // Reconnecting with only a new code: reuse the ID and secret already saved. Books has no
  // Self Client of its own — it rides on the CRM one, so that is the fallback.
  if (!client_id || !client_secret) {
    const saved = (await getSetting(`zoho_${kind}`)) || (kind === 'books' ? await getSetting('zoho_crm') : null);
    if (!saved) throw new Error('Client ID and Client Secret are needed the first time.');
    client_id = client_id || saved.client_id;
    client_secret = client_secret || saved.client_secret;
  }
  const url = `${ACCOUNTS()}/oauth/v2/token?` + new URLSearchParams({
    grant_type: 'authorization_code', client_id, client_secret, code,
  });
  const r = await fetch(url, { method: 'POST' });
  const j = await r.json();
  if (!j.refresh_token) {
    throw new Error(`Zoho did not return a refresh token (${j.error || 'unknown error'}). Generate a fresh code and try again within 10 minutes.`);
  }
  const conn = {
    client_id, client_secret,
    refresh_token: j.refresh_token,
    access_token: j.access_token,
    expires_at: Date.now() + (j.expires_in || 3600) * 1000 - 60000,
  };
  await setSetting(`zoho_${kind}`, conn);
  if (kind === 'crm') { mem = null; await setSetting('crm_cache', { at: 0 }).catch(() => {}); }
  return conn;
}

// Exported so lib/books.js can call the Books API with the same refresh handling.
export async function token(kind) {
  const conn = await getSetting(`zoho_${kind}`);
  if (!conn) throw new Error(`Zoho ${kind.toUpperCase()} is not connected yet. Open Settings and connect it.`);
  if (conn.access_token && conn.expires_at > Date.now()) return conn.access_token;
  const url = `${ACCOUNTS()}/oauth/v2/token?` + new URLSearchParams({
    grant_type: 'refresh_token',
    client_id: conn.client_id,
    client_secret: conn.client_secret,
    refresh_token: conn.refresh_token,
  });
  const r = await fetch(url, { method: 'POST' });
  const j = await r.json();
  if (!j.access_token) throw new Error(`Zoho ${kind} token refresh failed: ${j.error || r.status}`);
  conn.access_token = j.access_token;
  conn.expires_at = Date.now() + (j.expires_in || 3600) * 1000 - 60000;
  await setSetting(`zoho_${kind}`, conn);
  return conn.access_token;
}

async function call(kind, base, path, opts = {}) {
  const t = await token(kind);
  const r = await fetch(`${base}${path}`, {
    ...opts,
    headers: { Authorization: `Zoho-oauthtoken ${t}`, 'Content-Type': 'application/json', ...(opts.headers || {}) },
    cache: 'no-store',
  });
  const text = await r.text();
  let body;
  try { body = text ? JSON.parse(text) : {}; } catch { body = { raw: text }; }
  if (!r.ok && r.status !== 204) {
    const msg = body.message || body.code || (body.data && body.data[0] && body.data[0].message) || text.slice(0, 200);
    throw new Error(`Zoho ${kind} ${r.status}: ${msg}`);
  }
  return body;
}

// Like call(), but for file downloads/uploads (no JSON content type).
async function callRaw(kind, url, opts = {}) {
  const t = await token(kind);
  const r = await fetch(url, { ...opts, headers: { Authorization: `Zoho-oauthtoken ${t}`, ...(opts.headers || {}) }, cache: 'no-store' });
  if (!r.ok) {
    const text = await r.text().catch(() => '');
    let msg = text.slice(0, 200);
    try { const j = JSON.parse(text); msg = j.message || j.code || (j.data && j.data[0] && (j.data[0].message || j.data[0].code)) || msg; } catch {}
    throw new Error(`Zoho ${kind} ${r.status}: ${msg}`);
  }
  return r;
}

// ---------- CRM ----------

async function crmUsersLive() {
  const j = await call('crm', API(), '/crm/v8/users?type=ActiveConfirmedUsers&per_page=200');
  return (j.users || []).map((u) => ({
    id: u.id, name: u.full_name, email: u.email, role: u.role && u.role.name,
  }));
}

function picklist(fields, apiName) {
  const f = fields.find((x) => x.api_name === apiName);
  return f
    ? (f.pick_list_values || [])
        .map((v) => v.actual_value)
        .filter((v) => v && v !== '-None-')
    : [];
}

export const HIDDEN_PRODUCTS = ['Elevator', 'Forbo', 'Innobit', 'Tiles', 'Mosaics'];

async function crmMetaLive() {
  const layoutId = process.env.ZOHO_LEAD_LAYOUT_ID;
  // Layout gives the layout-specific picklist values for custom fields.
  let fields = [];
  if (layoutId) {
    const j = await call('crm', API(), `/crm/v8/settings/layouts/${layoutId}?module=Leads`);
    const layout = (j.layouts || [])[0];
    fields = layout ? (layout.sections || []).flatMap((s) => s.fields || []) : [];
  }
  if (!fields.length) {
    const j = await call('crm', API(), '/crm/v8/settings/fields?module=Leads');
    fields = j.fields || [];
  }
  // Old CRM values kept for history (200+ old leads use Elevator) but hidden from the app.
  const hidden = new Set(HIDDEN_PRODUCTS.map((p) => p.toLowerCase()));
  return {
    customerCategories: picklist(fields, 'Customer_Category'),
    products: picklist(fields, 'Products').filter((p) => !hidden.has(p.toLowerCase())),
  };
}

// Salesmen and picklists barely change, so keep them for 15 minutes instead of asking
// Zoho (a 220 KB layout download) on every page load. fresh=true forces a reload.
const CACHE_MS = 15 * 60e3;
let mem = null;
async function crmCached(fresh) {
  if (!fresh && mem && Date.now() - mem.at < CACHE_MS) return mem;
  if (!fresh) {
    const saved = await getSetting('crm_cache').catch(() => null);
    if (saved && Date.now() - saved.at < CACHE_MS) { mem = saved; return mem; }
  }
  const [users, meta] = await Promise.all([crmUsersLive(), crmMetaLive()]);
  mem = { at: Date.now(), users, ...meta };
  await setSetting('crm_cache', mem).catch(() => {});
  return mem;
}
export async function crmUsers({ fresh = false } = {}) { return (await crmCached(fresh)).users; }
export async function crmMeta({ fresh = false } = {}) {
  const c = await crmCached(fresh);
  return { customerCategories: c.customerCategories, products: c.products };
}

export async function crmCreateLead(d) {
  const lead = {
    Company: d.company,
    Last_Name: d.contact_name || d.company,
    Lead_Source: d.source,
    Lead_Status: 'New Lead',
    Owner: { id: d.salesman_id },
    Approx_Quantity: d.approx_qty || null,
    TRN: d.trn || null,
    Customer_Category: d.customer_category,
    Products: d.products || [],
    Mobile: d.phone || null,
    Email: d.email || null,
    Description: [d.notes, d.raw_text && `Original message:\n${d.raw_text}`].filter(Boolean).join('\n\n') || null,
  };
  if (process.env.ZOHO_LEAD_LAYOUT_ID) lead.Layout = { id: process.env.ZOHO_LEAD_LAYOUT_ID };
  const j = await call('crm', API(), '/crm/v8/Leads', {
    method: 'POST',
    body: JSON.stringify({ data: [lead], trigger: ['workflow'] }),
  });
  const res = (j.data || [])[0] || {};
  if (res.status !== 'success') {
    const field = res.details && (res.details.api_name || JSON.stringify(res.details));
    throw new Error(`${res.message || 'CRM rejected the lead'}${field ? ` (${field})` : ''}`);
  }
  return res.details.id;
}

// Delete a CRM lead (Zoho keeps it in the Recycle Bin for 60 days). Returns 'deleted',
// or 'gone' if it was already removed in Zoho. Throws if Zoho refuses, e.g. converted lead.
// Every CRM lead created on or after a moment, newest pages last. Uses the search API (the
// leads permission already covers it), 200 a page, which Zoho caps at 2,000 in all.
const LEAD_FIELDS = 'Company,First_Name,Last_Name,Full_Name,Email,Phone,Mobile,Owner,Lead_Source,Lead_Status,Created_Time,Products,Customer_Category,Approx_Quantity,TRN,Description';
export async function crmLeadsSince(sinceIso) {
  const out = [];
  for (let page = 1; page <= 10; page++) {
    const criteria = encodeURIComponent(`(Created_Time:greater_equal:${sinceIso})`);
    const j = await call('crm', API(), `/crm/v8/Leads/search?criteria=${criteria}&fields=${LEAD_FIELDS}&per_page=200&page=${page}`);
    out.push(...(j.data || []));
    if (!(j.info && j.info.more_records)) break;
  }
  return out;
}

export async function crmDeleteLead(leadId) {
  let j;
  try {
    j = await call('crm', API(), `/crm/v8/Leads/${leadId}`, { method: 'DELETE' });
  } catch (e) {
    if (/404|RESOURCE_NOT_FOUND|INVALID_DATA|not found|does not exist/i.test(e.message)) return 'gone';
    throw new Error(`Zoho would not delete this lead (${e.message}). It may already be converted to a Deal. Recall it in Zoho first.`);
  }
  const res = (j.data || [])[0] || {};
  if (res.status === 'success') return 'deleted';
  if (/INVALID_DATA|RESOURCE_NOT_FOUND|not found/i.test(`${res.code} ${res.message}`)) return 'gone';
  throw new Error(`Zoho would not delete this lead (${res.message || res.code || 'unknown error'}). It may already be converted to a Deal. Recall it in Zoho first.`);
}

// Attach one file to a CRM lead. Returns the attachment id.
export async function crmAttachFile(leadId, name, buffer, mime) {
  const form = new FormData();
  form.append('file', new Blob([buffer], { type: mime || 'application/octet-stream' }), name);
  const r = await callRaw('crm', `${API()}/crm/v8/Leads/${leadId}/Attachments`, { method: 'POST', body: form });
  const j = await r.json().catch(() => ({}));
  const res = (j.data || [])[0] || {};
  if (res.status !== 'success') throw new Error(res.message || res.code || 'CRM did not accept the file');
  return res.details && res.details.id;
}

// ---------- Mail ----------

export async function mailIds() {
  const conn = await getSetting('zoho_mail');
  if (conn && conn.account_id && conn.folder_id) return conn;
  const acc = await call('mail', MAIL(), '/api/accounts');
  const account = (acc.data || [])[0];
  if (!account) throw new Error('No Zoho Mail account found for this connection.');
  const fol = await call('mail', MAIL(), `/api/accounts/${account.accountId}/folders`);
  const folder = (fol.data || []).find((f) => String(f.folderName).toLowerCase() === 'leads');
  if (!folder) throw new Error('No folder called "Leads" found in Zoho Mail.');
  const fresh = await getSetting('zoho_mail');
  const updated = { ...fresh, account_id: account.accountId, folder_id: folder.folderId };
  await setSetting('zoho_mail', updated);
  return updated;
}

// Sent folder id is looked up once and remembered next to the Leads folder id.
async function sentFolderId() {
  const conn = await mailIds();
  if (conn.sent_folder_id) return conn;
  const fol = await call('mail', MAIL(), `/api/accounts/${conn.account_id}/folders`);
  const folder = (fol.data || []).find((f) => String(f.folderType || '').toLowerCase() === 'sent')
    || (fol.data || []).find((f) => String(f.folderName).toLowerCase() === 'sent');
  if (!folder) throw new Error('No Sent folder found in Zoho Mail.');
  const fresh = await getSetting('zoho_mail');
  const updated = { ...fresh, sent_folder_id: folder.folderId };
  await setSetting('zoho_mail', updated);
  return updated;
}

// Recent sent mail, used to spot leads Tarun already forwarded to a salesman.
export async function mailSent(limit = 200) {
  const { account_id, sent_folder_id } = await sentFolderId();
  const list = await call('mail', MAIL(), `/api/accounts/${account_id}/messages/view?folderId=${sent_folder_id}&limit=${limit}&sortorder=false`);
  return list.data || [];
}

export async function mailLeadsFolder(limit = 30) {
  const { account_id, folder_id } = await mailIds();
  const list = await call('mail', MAIL(), `/api/accounts/${account_id}/messages/view?folderId=${folder_id}&limit=${limit}&sortorder=false`);
  return { account_id, folder_id, messages: list.data || [] };
}

export async function mailContent(account_id, folder_id, message_id) {
  const j = await call('mail', MAIL(), `/api/accounts/${account_id}/folders/${folder_id}/messages/${message_id}/content`);
  return (j.data && j.data.content) || '';
}

export async function mailAttachmentInfo(account_id, folder_id, message_id) {
  const j = await call('mail', MAIL(), `/api/accounts/${account_id}/folders/${folder_id}/messages/${message_id}/attachmentinfo`);
  return (j.data && j.data.attachments) || [];
}

export async function mailAttachment(account_id, folder_id, message_id, attachment_id) {
  const r = await callRaw('mail', `${MAIL()}/api/accounts/${account_id}/folders/${folder_id}/messages/${message_id}/attachments/${attachment_id}`);
  return Buffer.from(await r.arrayBuffer());
}

// Send one email from the connected mailbox (used only for the one daily summary). Needs the
// ZohoMail.messages.CREATE scope; a connection made before that was added gets a plain error
// asking to reconnect Zoho Mail.
export async function mailSend({ to, subject, html }) {
  const conn = await mailIds();
  let from = conn.from_address;
  if (!from) {
    const acc = await call('mail', MAIL(), '/api/accounts');
    const a = (acc.data || []).find((x) => String(x.accountId) === String(conn.account_id)) || (acc.data || [])[0] || {};
    from = a.primaryEmailAddress || a.mailboxAddress || (a.emailAddress && a.emailAddress[0] && a.emailAddress[0].mailId);
    if (!from) throw new Error('Could not find the sending address of the connected Zoho Mail account.');
    const fresh = await getSetting('zoho_mail');
    await setSetting('zoho_mail', { ...fresh, from_address: from });
  }
  try {
    await call('mail', MAIL(), `/api/accounts/${conn.account_id}/messages`, {
      method: 'POST',
      body: JSON.stringify({ fromAddress: from, toAddress: to.join(','), subject, content: html, mailFormat: 'html' }),
    });
  } catch (e) {
    if (/scope|INVALID_OAUTHSCOPE|401|403/i.test(e.message)) throw new Error('Zoho Mail is connected without permission to send. In Settings, reconnect Zoho Mail with the new code (it now asks for send permission too).');
    throw e;
  }
  return { from };
}
