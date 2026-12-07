import { requireUser, json } from '@/lib/auth';
import { db, getSetting, setSetting } from '@/lib/db';
import { syncState } from '@/lib/books-sync';

export const dynamic = 'force-dynamic';

// How many of the phone's WhatsApp contacts we know, and when the last sync arrived.
async function contactsInfo() {
  try {
    const [{ count }, { data }] = await Promise.all([
      db().from('wa_contacts').select('phone', { count: 'exact', head: true }),
      db().from('wa_contacts').select('updated_at').order('updated_at', { ascending: false }).limit(1),
    ]);
    return { count: count || 0, updated_at: data && data[0] ? data[0].updated_at : null };
  } catch { return { count: 0, updated_at: null }; }
}

// Old chats saved from the history webhook: how many chunks, messages and chats, and whether
// each phase finished.
async function historyInfo() {
  try {
    const { data } = await db().from('wa_history').select('phase, progress, threads, messages, error, received_at').order('received_at', { ascending: true }).limit(5000);
    const rows = data || [];
    if (!rows.length) return { chunks: 0 };
    const done = [...new Set(rows.filter((r) => r.progress === 100).map((r) => r.phase))].sort();
    return {
      chunks: rows.length,
      threads: rows.reduce((t, r) => t + (r.threads || 0), 0),
      messages: rows.reduce((t, r) => t + (r.messages || 0), 0),
      phases_done: done,
      error: (rows.find((r) => r.error) || {}).error || null,
      last_at: rows[rows.length - 1].received_at,
    };
  } catch { return { chunks: 0 }; }
}

export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  return json({
    rotation: await getSetting('rotation', { ids: [], next: 0 }),
    keywords: await getSetting('keywords', []),
    mayur_numbers: await getSetting('mayur_numbers', []),
    ignore_numbers: await getSetting('ignore_numbers', []),
    contacts: await contactsInfo(),
    history: await historyInfo(),
    books_sync: await syncState(),
    report_emails: await getSetting('report_emails', []),
    daily_email_last: await getSetting('daily_email_last', null),
  });
}

const onlyDigits = (list) => list.map((n) => String(n).replace(/\D/g, '')).filter(Boolean);

export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json();
  if (Array.isArray(b.rotation_ids)) await setSetting('rotation', { ids: b.rotation_ids, next: 0 });
  if (Array.isArray(b.keywords)) await setSetting('keywords', b.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean));
  if (Array.isArray(b.mayur_numbers)) await setSetting('mayur_numbers', onlyDigits(b.mayur_numbers));
  if (Array.isArray(b.report_emails)) {
    const list = b.report_emails.map((e) => String(e).trim().toLowerCase()).filter(Boolean);
    const bad = list.find((e) => !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e));
    if (bad) return json({ error: `"${bad}" does not look like an email address.` }, 400);
    await setSetting('report_emails', list.slice(0, 10));
  }
  if (Array.isArray(b.ignore_numbers)) await setSetting('ignore_numbers', onlyDigits(b.ignore_numbers));
  return json({ ok: true });
}
