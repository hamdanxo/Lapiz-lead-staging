import { requireUser, json } from '@/lib/auth';
import { getSetting, setSetting } from '@/lib/db';
import { syncState } from '@/lib/books-sync';
import { DEFAULT_WINDOW_DAYS } from '@/lib/roi';

export const dynamic = 'force-dynamic';

export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  return json({
    rotation: await getSetting('rotation', { ids: [], next: 0 }),
    keywords: await getSetting('keywords', []),
    mayur_numbers: await getSetting('mayur_numbers', []),
    count_window_days: await getSetting('count_window_days', DEFAULT_WINDOW_DAYS),
    books_sync: await syncState(),
  });
}

export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json();
  if (Array.isArray(b.rotation_ids)) await setSetting('rotation', { ids: b.rotation_ids, next: 0 });
  if (Array.isArray(b.keywords)) await setSetting('keywords', b.keywords.map((k) => String(k).trim().toLowerCase()).filter(Boolean));
  if (Array.isArray(b.mayur_numbers)) await setSetting('mayur_numbers', b.mayur_numbers.map((n) => String(n).replace(/\D/g, '')).filter(Boolean));
  if (b.count_window_days !== undefined) {
    const n = Math.round(Number(b.count_window_days));
    if (!Number.isFinite(n) || n < 1 || n > 3650) return json({ error: 'The counting window must be a number of days between 1 and 3650.' }, 400);
    await setSetting('count_window_days', n);
  }
  return json({ ok: true });
}
