import { requireUser, json } from '@/lib/auth';
import { runBooksSync, syncState } from '@/lib/books-sync';
import { importCrmLeads } from '@/lib/crm-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60; // the Vercel function limit; the run stops itself before that

// A run does as much as it fits into 50 seconds and writes down where it stopped, so the
// answer always comes back before Vercel cuts the function off.
const BUDGET_MS = 50000;

// The nightly run (Vercel Cron, 22:00 UTC = 2am Dubai). Vercel sends the CRON_SECRET as a
// bearer token; without that secret set, nothing is allowed through, the same way the
// WhatsApp webhook fails closed.
export async function GET(req) {
  const secret = process.env.CRON_SECRET;
  const sent = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '');
  if (!secret || sent !== secret) {
    // A signed-in person asking for the state is fine; anyone else is not.
    const auth = await requireUser(); if (auth.error) return auth.error;
    return json(await syncState());
  }
  try {
    // New CRM leads first, so tonight's matching already sees them.
    const started = Date.now();
    await importCrmLeads().catch(() => null);
    return json(await runBooksSync({ budgetMs: BUDGET_MS - (Date.now() - started) }));
  } catch (e) {
    return json({ error: `The Books sync could not run: ${e.message}` }, 500);
  }
}

// "Sync now" in Settings. The page calls this again while done is false.
export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json().catch(() => ({}));
  try {
    const s = await runBooksSync({ budgetMs: BUDGET_MS, restart: !!b.restart });
    return json({ ...s, done: s.stage === 'done' });
  } catch (e) {
    return json({ error: `The Books sync could not run: ${e.message}` }, 500);
  }
}
