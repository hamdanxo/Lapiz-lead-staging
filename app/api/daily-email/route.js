import { requireUser, json } from '@/lib/auth';
import { buildDaily, sendDaily } from '@/lib/daily';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// The daily run (Vercel Cron, 04:41 UTC = 8:41am Dubai) with the CRON_SECRET as a bearer
// token. A signed-in person without the secret gets a preview of today's email instead.
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  const sent = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (secret && sent === secret) {
    try { return json(await sendDaily()); } catch (e) { return json({ error: e.message }, 500); }
  }
  const auth = await requireUser(); if (auth.error) return auth.error;
  try {
    const d = await buildDaily();
    return new Response(d.html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
  } catch (e) {
    return json({ error: e.message }, 500);
  }
}

// "Send a test now" in Settings: sends today's email straight away, even if it is quiet.
export async function POST() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  try { return json(await sendDaily({ force: true })); } catch (e) { return json({ error: e.message }, 400); }
}
