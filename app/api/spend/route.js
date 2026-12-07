import { requireUser, json } from '@/lib/auth';
import { db } from '@/lib/db';

export const dynamic = 'force-dynamic';

const CHANNELS = ['Google Ads', 'Meta (Facebook and Instagram)', 'Other'];

// GET: every ad spend line. POST { month: 'YYYY-MM', channel, amount }: add or replace that
// month and channel. DELETE ?id=: remove one line someone typed by mistake.
export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const { data, error } = await db().from('ad_spend').select('id, month, channel, amount, note').order('month', { ascending: false });
  if (error) return json({ error: error.message }, 500);
  return json({ rows: data || [], channels: CHANNELS });
}

export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json().catch(() => ({}));
  const month = String(b.month || '').trim();
  const channel = String(b.channel || '').trim();
  const amount = Number(b.amount);
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month)) return json({ error: 'Pick a month.' }, 400);
  if (!CHANNELS.includes(channel)) return json({ error: 'Pick where the money was spent.' }, 400);
  if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) return json({ error: 'Type the amount in AED, numbers only.' }, 400);
  const { error } = await db().from('ad_spend').upsert(
    { month, channel, amount: Math.round(amount * 100) / 100, note: b.note ? String(b.note).slice(0, 200) : null, updated_at: new Date().toISOString() },
    { onConflict: 'month,channel' });
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true });
}

export async function DELETE(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const id = new URL(req.url).searchParams.get('id');
  if (!id) return json({ error: 'Which line?' }, 400);
  const { error } = await db().from('ad_spend').delete().eq('id', id);
  if (error) return json({ error: error.message }, 500);
  return json({ ok: true });
}
