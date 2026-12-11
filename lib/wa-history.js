// Turns the old WhatsApp chats (the history Meta sent once after connecting) into leads.
// Pure: no network, so every rule here is unit-tested in tests/wa-history.test.mjs.
//
// How a lead was handed out on the business phone: the customer's contact card, number or
// forwarded enquiry was sent from our number into a salesman's chat. So:
//   1. what we sent into a salesman's chat  -> that salesman got that customer
//   2. a salesman's contact card sent into a customer's chat -> same, the other way round
//   3. a salesman named in our reply to the customer ("Ejaz will call you") -> that salesman
//   4. a customer chat with a lead keyword and no salesman found -> a lead with no salesman
import { messageText } from './whatsapp.js';
import { digits, phone9, matchesKeyword } from './text.js';

export const OUR_NUMBER = '971502814338';
export const HISTORY_FROM = Date.parse('2026-01-01T00:00:00+04:00') / 1000;

// The salesmen's WhatsApp numbers as saved on the business phone, with their Zoho CRM name.
// Zoho has no phone numbers for its users, so this list is the only link. Add a number here
// when someone new joins.
export const SALESMEN = {
  '971504108137': 'Ejaz Ansari',
  '971565209847': 'Zeeshan Aziz', // "Zeeshan LB Shj": the salesman. "Zeeshan Lb dxb" is someone else.
  '971565157752': 'Adnan Arif',
  '971551423319': 'Gulam Kaleem',
  '971529765005': 'Hareesh Edayil Veedu',
  '971509055902': 'Alim Rahman',
  '971565443492': 'Abeera CH',
  '971524851746': 'Abeera CH',
  '971565443493': 'Muhammed Anas',
  '971522751423': 'Muhammed Anas',
  '971549932132': 'Rafi Mohammad Mohammad Hasan',
  '971504401247': 'Aswin Asokan',
  '971529927852': 'Lovely Khandakar',
  '971529927752': 'Mohammad Kamran Arif',
  '971508910635': 'Mohammad Saeeduddin Ahmed',
  '971505679630': 'Modassir Asim',
  '971505483452': 'Modassir Asim',
  '971581092674': 'Mohammed Shariful Haque',
  '971581092676': 'Adil Hameed Mohamed',
};

// First names as people write them in chat, for rule 3. Only names that are not common words.
const NAME_WORDS = {
  ejaz: 'Ejaz Ansari', zeeshan: 'Zeeshan Aziz', adnan: 'Adnan Arif', gulam: 'Gulam Kaleem',
  hareesh: 'Hareesh Edayil Veedu', alim: 'Alim Rahman', abeera: 'Abeera CH', anas: 'Muhammed Anas',
  rafi: 'Rafi Mohammad Mohammad Hasan', aswin: 'Aswin Asokan', kamran: 'Mohammad Kamran Arif',
  saeed: 'Mohammad Saeeduddin Ahmed', modassir: 'Modassir Asim', mudassir: 'Modassir Asim',
};

// Words in a chat that usually mean the customer bought. Books decides "Closed"; this is a hint.
const BUY_WORDS = /\b(lpo|purchase order|payment (?:done|sent|transferred|made)|transferred|cheque|delivered|tax invoice)\b/i;

const ts = (m) => Number(m && m.timestamp) || 0;
export const fromMe = (m) => !!(m && ((m.history_context && m.history_context.from_me) || m.from === OUR_NUMBER));

// Every message of every chunk, one list per chat, oldest first, each message once
// (the same chat comes again in later chunks).
export function mergeThreads(payloads) {
  const out = new Map();
  for (const p of payloads || []) {
    for (const t of (p && p.threads) || []) {
      const id = digits(t && t.id);
      if (!id) continue;
      if (!out.has(id)) out.set(id, new Map());
      const seen = out.get(id);
      for (const m of t.messages || []) if (m && m.id && !seen.has(m.id)) seen.set(m.id, m);
    }
  }
  const threads = new Map();
  for (const [id, seen] of out) threads.set(id, [...seen.values()].sort((a, b) => ts(a) - ts(b)));
  return threads;
}

// UAE mobile numbers written in a message, as 9715XXXXXXXX.
export function phonesIn(text) {
  const out = [];
  const re = /(?:\+|00)?(?:971[\s-]?|0)(5\d)[\s-]?(\d{3})[\s-]?(\d{4})(?!\d)/g;
  let m;
  while ((m = re.exec(String(text || '')))) out.push(`971${m[1]}${m[2]}${m[3]}`);
  return [...new Set(out)];
}

// The people in a shared contact card: [{ phone, name }].
export function cardPeople(m) {
  const out = [];
  for (const c of (m && m.contacts) || []) {
    const name = (c.org && c.org.company) || (c.name && c.name.formatted_name) || null;
    for (const p of c.phones || []) {
      const phone = digits(p.wa_id || p.phone);
      if (phone.length >= 9) out.push({ phone: phone.startsWith('0') ? `971${phone.slice(1)}` : phone, name });
    }
  }
  return out;
}

// One line of a chat as the lead's text shows it.
export function line(m, who) {
  const d = new Date(ts(m) * 1000).toISOString().slice(0, 16).replace('T', ' ');
  let body;
  if (m.type === 'contacts') body = `[contact card: ${cardPeople(m).map((p) => `${p.name || ''} +${p.phone}`.trim()).join(', ')}]`;
  else if (m.type === 'media_placeholder') body = '[picture or file]';
  else body = messageText(m);
  const fwd = m.context && m.context.forwarded ? ' (forwarded)' : '';
  return `${d} ${fromMe(m) ? 'Lapiz Blue' : who}${fwd}: ${body}`;
}

// Our messages in a salesman's chat, grouped when sent within 15 minutes of each other:
// one group is one handover (a card, a number, a forwarded enquiry, "your customer").
export function handoverGroups(messages, gap = 900) {
  const groups = [];
  let cur = null;
  for (const m of messages || []) {
    if (!fromMe(m)) continue;
    if (!cur || ts(m) - cur.last > gap) { cur = { first: ts(m), last: ts(m), msgs: [] }; groups.push(cur); }
    cur.msgs.push(m);
    cur.last = ts(m);
  }
  return groups;
}

// Everything that was handed to a salesman since `since`. Returns
// [{ phone, name, salesman, at, text, key }]; phone is null for a forwarded enquiry with no number.
export function findHandovers(threads, { salesmen = SALESMEN, since = HISTORY_FROM, staff = new Set() } = {}) {
  const out = [];
  for (const [wa, messages] of threads) {
    const salesman = salesmen[wa];
    if (!salesman) continue;
    for (const g of handoverGroups(messages)) {
      if (g.first < since) continue;
      const people = [];
      for (const m of g.msgs) {
        if (m.type === 'contacts') people.push(...cardPeople(m));
        else for (const phone of phonesIn(messageText(m))) people.push({ phone, name: null });
      }
      const text = g.msgs.map((m) => line(m, 'Salesman')).join('\n');
      const keep = people.filter((p) => p.phone !== OUR_NUMBER && !salesmen[p.phone] && !staff.has(phone9(p.phone)));
      if (keep.length) {
        const seen = new Set();
        for (const p of keep) {
          if (seen.has(p.phone)) continue;
          seen.add(p.phone);
          out.push({ phone: p.phone, name: p.name, salesman, at: g.first, text, key: `hand:${p.phone}` });
        }
        continue;
      }
      // No number: only a real forwarded enquiry counts, not "ok" or "call him".
      const fwd = g.msgs.filter((m) => m.context && m.context.forwarded).map((m) => messageText(m)).join(' ');
      if (fwd.replace(/\s+/g, ' ').trim().length >= 40) {
        out.push({ phone: null, name: null, salesman, at: g.first, text, key: `fwd:${g.msgs[0].id}` });
      }
    }
  }
  return out;
}

// The salesman shown to the customer in their own chat (rule 2, then rule 3), or null.
export function salesmanInChat(messages, { salesmen = SALESMEN } = {}) {
  for (const m of messages || []) {
    if (!fromMe(m) || m.type !== 'contacts') continue;
    for (const p of cardPeople(m)) if (salesmen[p.phone]) return salesmen[p.phone];
  }
  for (const m of messages || []) {
    if (!fromMe(m)) continue;
    const t = ` ${messageText(m).toLowerCase()} `;
    for (const [w, name] of Object.entries(NAME_WORDS)) if (new RegExp(`[^a-z]${w}[^a-z]`).test(t)) return name;
  }
  return null;
}

// Messages our number sends to everyone (the welcome auto-reply and its follow-ups): any text
// we sent in 15 or more different chats. Used to tell "a person answered" from "only the bot".
export function autoTexts(threads, min = 15) {
  const seen = new Map();
  for (const [, messages] of threads) {
    const mine = new Set(messages.filter(fromMe).map((m) => norm(messageText(m))).filter((t) => t.length > 15));
    for (const t of mine) seen.set(t, (seen.get(t) || 0) + 1);
  }
  return new Set([...seen].filter(([, n]) => n >= min).map(([t]) => t));
}
const norm = (t) => String(t || '').toLowerCase().replace(/\s+/g, ' ').trim().slice(0, 80);

const JOB = /\b(job|vacanc|cv|resume|hiring|looking for (?:a )?work|visa)\b/i;
const SELLING = /\b(we (?:offer|provide|supply)|our (?:services|company provides)|cargo|shipping service|freight|recruitment|marketing services|seo services|web ?design services|manpower supply)\b/i;

// Why a lead from the old chats never reached a salesman, in words a manager can act on.
export function coldReason(recent, auto = new Set()) {
  const theirs = recent.filter((m) => !fromMe(m)).map((m) => messageText(m)).join('\n');
  if (JOB.test(theirs)) return 'Not a customer: asking for a job';
  if (SELLING.test(theirs)) return 'Not a customer: selling a service to us';
  const human = recent.filter((m) => fromMe(m) && !auto.has(norm(messageText(m))));
  if (!recent.some(fromMe)) return 'Nobody replied to the customer';
  if (!human.length) return 'Only the automatic reply went out, no person answered';
  const last = recent[recent.length - 1];
  if (fromMe(last)) return 'We replied, then the customer went quiet';
  return 'Customer wrote last and is still waiting for an answer';
}

// All the leads in the old chats. Pure; the caller drops ones already in the app.
//   threads:  mergeThreads(...)
//   saved:    Set of phone9 keys saved in the phone's contacts (wa_contacts)
//   staff:    Set of phone9 keys of our own people (saved with "LB" / "Lapiz" in the name)
//   names:    Map phone9 -> saved contact name
//   mayur:    Mayur's numbers (his chat is a lead source, not a customer)
// Returns { leads: [...], stats }.
export function buildLeads(threads, { saved = new Set(), staff = new Set(), names = new Map(), keywords = [], mayur = [], salesmen = SALESMEN, since = HISTORY_FROM } = {}) {
  const mayurKeys = new Set(mayur.map(phone9).filter(Boolean));
  const isStaff = (wa) => wa === OUR_NUMBER || !!salesmen[wa] || staff.has(phone9(wa)) || mayurKeys.has(phone9(wa));
  const hand = findHandovers(threads, { salesmen, since, staff });
  const byPhone = new Map();
  for (const h of hand) if (h.phone && !byPhone.has(phone9(h.phone))) byPhone.set(phone9(h.phone), h);

  const stats = { chats: threads.size, staffChats: 0, quiet: 0, handovers: hand.length, leads: 0, by: {}, salesmen: {}, cold: {}, notCustomer: 0, notCustomerKeys: [], skippedSaved: 0, skippedNoKeyword: 0 };
  const leads = [];
  const add = (l) => {
    leads.push(l);
    stats.by[l.how] = (stats.by[l.how] || 0) + 1;
    const s = l.salesman || 'none';
    stats.salesmen[s] = (stats.salesmen[s] || 0) + 1;
    if (l.cold) stats.cold[l.cold] = (stats.cold[l.cold] || 0) + 1;
  };
  const used = new Set();
  const auto = autoTexts(threads);

  for (const [wa, messages] of threads) {
    if (isStaff(wa)) { stats.staffChats++; continue; }
    const recent = messages.filter((m) => ts(m) >= since);
    const theirs = recent.filter((m) => !fromMe(m));
    if (!theirs.length) { stats.quiet++; continue; }
    const key = phone9(wa);
    const h = byPhone.get(key);
    const shown = salesmanInChat(recent, { salesmen });
    const known = saved.has(key);
    const hit = matchesKeyword(theirs.map((m) => messageText(m)).join('\n'), keywords);
    let how = null;
    if (h) how = 'handed over';
    else if (shown && (!known || hit)) how = 'salesman in chat';
    else if (!known && hit) how = 'keyword';
    if (!how) { if (known) stats.skippedSaved++; else stats.skippedNoKeyword++; continue; }
    used.add(key);
    // Someone asking for a job or selling us a service is not a lead at all: left out.
    const reason = h || shown ? null : coldReason(recent, auto);
    if (reason && reason.startsWith('Not a customer')) { stats.notCustomer++; stats.notCustomerKeys.push(`wahist:${wa}`); continue; }
    const who = names.get(key) || 'Customer';
    const chat = recent.map((m) => line(m, who)).join('\n');
    const text = h ? `${chat}\n\nHanded to ${h.salesman}:\n${h.text}` : chat;
    const first = Math.min(ts(theirs[0]), h ? h.at : Infinity);
    add({
      key: `wahist:${wa}`, phone: wa, name: names.get(key) || (h && h.name) || null,
      salesman: (h && h.salesman) || shown || null, at: first, how,
      text, buyHint: recent.some((m) => BUY_WORDS.test(messageText(m))),
      customerText: theirs.map((m) => messageText(m)).join('\n'),
      cold: reason,
    });
  }

  // Handed over, but the customer never wrote to us here (a referral, a call, Mayur's lead).
  for (const h of hand) {
    if (h.phone && used.has(phone9(h.phone))) continue;
    if (h.phone) used.add(phone9(h.phone));
    add({
      key: h.phone ? `wahist:${h.phone}` : `wahist:${h.key}`, phone: h.phone, name: h.name || (h.phone && names.get(phone9(h.phone))) || null,
      salesman: h.salesman, at: h.at, how: h.phone ? 'handed over' : 'forwarded enquiry',
      text: `Handed to ${h.salesman}:\n${h.text}`, buyHint: BUY_WORDS.test(h.text), customerText: h.text,
    });
  }
  stats.leads = leads.length;
  return { leads, stats };
}
