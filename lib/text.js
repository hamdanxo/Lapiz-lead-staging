// Pure helpers (no network), so they can be unit tested.

export function digits(phone) {
  return String(phone || '').replace(/\D/g, '');
}

// One phone number, reduced to the part that never changes, so the same number written any
// way gives the same key. A UAE mobile is 9 digits (5XXXXXXXX) and a landline 8 (4XXXXXXX),
// so taking "the last 9" would make 04 885 5257 and +971 4 885 5257 look like two numbers.
export function phone9(input) {
  let d = digits(input);
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('971')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1);
  if (/^5\d{8}$/.test(d) || /^[234679]\d{7}$/.test(d)) return d; // UAE mobile or landline
  return d.length >= 9 ? d.slice(-9) : null; // anything foreign: the last 9 is the best we can do
}

export function samePhone(a, b) {
  const x = phone9(a);
  const y = phone9(b);
  return !!x && x === y;
}

// UAE phone: accepts 050 123 4567, 501234567, +971 50 123 4567, 00971..., 04 123 4567.
// Returns "+971501234567" style, or null if it is not a valid UAE mobile or landline.
export function normalizeUaePhone(input) {
  let d = digits(input);
  if (!d) return null;
  if (d.startsWith('00')) d = d.slice(2);
  if (d.startsWith('971')) d = d.slice(3);
  if (d.startsWith('0')) d = d.slice(1); // also handles "+971 050..." typed with the extra 0
  if (/^5\d{8}$/.test(d) || /^[234679]\d{7}$/.test(d)) return `+971${d}`;
  return null;
}

// UAE TRN (Tax Registration Number) is exactly 15 digits.
export function validTrn(input) {
  return /^\d{15}$/.test(String(input || '').replace(/\s/g, ''));
}

// True if the sender is one of the numbers in the list, in any format.
export function numberIn(sender, list) {
  return (list || []).some((n) => samePhone(sender, n));
}

export function isMayur(sender, mayurNumbers) {
  return numberIn(sender, mayurNumbers);
}

// True if the message contains any keyword as a whole word (case-insensitive).
export function matchesKeyword(text, keywords) {
  const t = ` ${String(text || '').toLowerCase()} `;
  return (keywords || []).some((k) => {
    const w = String(k).toLowerCase().trim();
    if (!w) return false;
    const esc = w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(`(^|[^a-z0-9])${esc}([^a-z0-9]|$)`, 'i').test(t);
  });
}

// WhatsApp rule: Mayur always a draft; everyone else needs a keyword, else "filtered".
// Mayur marks a lead with /lead (also #lead or "/ lead"), anywhere in the message.
const LEAD_TAG = /(^|\s)[\/#]\s?lead\b[:\s-]*/i;
export function hasLeadTag(text) { return LEAD_TAG.test(String(text || '')); }
export function stripLeadTag(text) { return String(text || '').replace(LEAD_TAG, '$1').trim(); }

// status: 'draft' (a lead), 'filtered' (kept for review), 'followup' (Mayur adding to his last lead),
// or 'ignore' (Mayur's normal chat, not stored at all).
export function classifyWhatsApp(sender, text, { mayurNumbers, keywords }) {
  if (isMayur(sender, mayurNumbers)) {
    return hasLeadTag(text)
      ? { source: 'Mayur', status: 'draft', text: stripLeadTag(text) }
      : { source: 'Mayur', status: 'followup', text: String(text || '') };
  }
  return { source: 'WhatsApp', status: matchesKeyword(text, keywords) ? 'draft' : 'filtered', text: String(text || '') };
}

// Which tab-to-tab moves are allowed. Deleted leads and same-tab moves are not.
const MOVES = { draft: ['filtered'], filtered: ['draft'], pushed: ['draft', 'filtered'] };
export function canMove(from, to) {
  return (MOVES[from] || []).includes(to);
}

// Round robin: returns the next id and the updated pointer.
export function nextInRotation(rotation) {
  const ids = (rotation && rotation.ids) || [];
  if (!ids.length) return { id: null, rotation: { ids, next: 0 } };
  const i = ((rotation.next || 0) % ids.length + ids.length) % ids.length;
  return { id: ids[i], rotation: { ids, next: (i + 1) % ids.length } };
}

export function normCompany(c) {
  return String(c || '')
    .toLowerCase()
    .replace(/\b(llc|l\.l\.c|fze|fzco|trading|est|establishment|co|company|ltd)\b/g, '')
    .replace(/[^a-z0-9]/g, '');
}

export function stripHtml(html) {
  return String(html || '')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|tr|li)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n+/g, '\n')
    .trim();
}

// "RE: Fwd: Quote for villa " -> "quote for villa"
export function baseSubject(subject) {
  let s = String(subject || '').trim();
  let prev;
  do { prev = s; s = s.replace(/^\s*(re|fw|fwd|aw|tr)\s*:\s*/i, ''); } while (s !== prev);
  return s.replace(/\s+/g, ' ').trim().toLowerCase();
}

export function isForward(subject) {
  return /^\s*((re|aw)\s*:\s*)*(fw|fwd|tr)\s*:/i.test(String(subject || ''));
}

// Pull plain email addresses out of Zoho's "&lt;a@b.com&gt;, Name <c@d.com>" strings.
export function emailsIn(text) {
  const t = String(text || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>');
  return [...new Set((t.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g) || []).map((e) => e.toLowerCase()))];
}

// Who was this lead already forwarded to? Returns a CRM user or null.
// sent: Zoho sent-folder messages; users: CRM users with emails; own: emails to ignore (the mailbox owner).
export function forwardedSalesman(subject, sent, users, own = []) {
  const base = baseSubject(subject);
  if (!base) return null;
  const ignore = new Set(own.map((e) => e.toLowerCase()));
  const byEmail = new Map(users.filter((u) => u.email).map((u) => [u.email.toLowerCase(), u]));
  // Newest first, so a lead re-forwarded to someone else goes to the latest person.
  const hits = sent
    .filter((m) => isForward(m.subject) && baseSubject(m.subject) === base)
    .sort((a, b) => Number(b.sentDateInGMT || b.receivedTime || 0) - Number(a.sentDateInGMT || a.receivedTime || 0));
  for (const m of hits) {
    const from = new Set(emailsIn(m.fromAddress || m.sender));
    for (const e of emailsIn(`${m.toAddress || ''},${m.ccAddress || ''}`)) {
      if (!ignore.has(e) && !from.has(e) && byEmail.has(e)) return byEmail.get(e);
    }
  }
  return null;
}

// UAE TRN = 15 digits starting with 1 (e.g. 100..., 105...). Prefers a number written near
// "TRN" / "Tax Registration"; otherwise the first standalone 15 digit number starting with 1.
export function findTrn(text) {
  const t = String(text || '');
  const re = /(?<!\d)1(?:[ -]?\d){14}(?!\d)/g;
  const found = [];
  let m;
  while ((m = re.exec(t))) {
    const d = m[0].replace(/\D/g, '');
    if (d.length === 15) found.push({ d, at: m.index });
  }
  if (!found.length) return null;
  const labels = [...t.matchAll(/TRN|Tax Registration|رقم التسجيل الضريبي/gi)].map((x) => x.index);
  if (labels.length) {
    found.sort((a, b) => Math.min(...labels.map((l) => Math.abs(l - a.at))) - Math.min(...labels.map((l) => Math.abs(l - b.at))));
  }
  return found[0].d;
}

export function safeFileName(name) {
  const s = String(name || 'file').replace(/[^\w.\- ]+/g, '_').replace(/\s+/g, ' ').trim();
  return (s || 'file').slice(-120);
}

// Leads a salesman found himself (cold calls, his own research) are kept apart in ROI by
// default: ROI is about the leads the company handed out.
export const OWN_SOURCES = ['Self Research', 'Cold Call'];

// One Zoho CRM lead turned into a row of the drafts table, status "Sent to CRM".
//   r: a lead from the CRM search API   names: Map owner id -> full name
export function crmLeadRow(r, names = new Map()) {
  const owner = r.Owner || {};
  const name = names.get(String(owner.id)) || owner.name || null;
  const person = r.Full_Name || [r.First_Name, r.Last_Name].filter(Boolean).join(' ') || null;
  const when = r.Created_Time || new Date().toISOString();
  return {
    source: r.Lead_Source || 'CRM',
    status: 'pushed',
    external_id: `crm:${r.id}`,
    crm_lead_id: String(r.id),
    company: r.Company || null,
    contact_name: person && person !== r.Company ? person : null,
    phone: r.Mobile || r.Phone || null,
    email: r.Email || null,
    products: Array.isArray(r.Products) ? r.Products : [],
    customer_category: r.Customer_Category || null,
    approx_qty: r.Approx_Quantity ? String(r.Approx_Quantity) : null,
    trn: r.TRN || null,
    salesman_id: owner.id ? String(owner.id) : null,
    salesman_name: name,
    raw_text: r.Description ? String(r.Description).slice(0, 20000) : null,
    parsed: true,
    created_by: 'crm-import',
    pushed_by: 'Zoho CRM',
    created_at: when,
    pushed_at: when,
  };
}

// The date of the original message inside a forwarded email ("Date: Thu, 22 Oct 2026 07:33:20
// +0400"), so an old enquiry forwarded again keeps its real day. null when there is none.
export function forwardedDate(text) {
  const t = String(text || '');
  if (!/(Forwarded message|^-+ ?Original Message|^From: .*\n.*^Sent: )/im.test(t)) return null;
  const m = /^\s*(?:Date|Sent):\s*(.+)$/im.exec(t.slice(t.search(/Forwarded message|Original Message|^From:/im)));
  if (!m) return null;
  const at = new Date(m[1].trim());
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}

// An address of our own company is never the customer's (a forward from Adil, say).
export function ownAddress(email) {
  return /@lapizblue\.com\s*$/i.test(String(email || '').trim());
}

// What a customer asked for, from a chat lead's text ("2026-06-11 10:00 Customer: need grout").
// Their own lines only, greetings and pictures skipped, so a manager sees the request at a glance.
export function askedFor(rawText, max = 180) {
  const said = [];
  for (const l of String(rawText || '').split('\n')) {
    const m = l.match(/^\d{4}-\d\d-\d\d \d\d:\d\d ([^:]+?): (.*)$/);
    if (!m || /^Lapiz Blue/.test(m[1]) || /^Handed to /.test(l)) continue;
    const t = m[2].trim();
    if (!t || /^\[(picture or file|contact card|unknown|\w+ message)/i.test(t)) continue;
    if (/^(hi+|hello+|hey+|hai|salam|as+alam[ou] ?alaikum|good (morning|evening|afternoon)|ok(ay)?|thanks?|thank you)[\s!.,]*$/i.test(t)) continue;
    said.push(t);
    if (said.join(' ').length >= max) break;
  }
  const out = said.join(' · ').replace(/\s+/g, ' ');
  return out.length > max ? `${out.slice(0, max - 1)}…` : out;
}
