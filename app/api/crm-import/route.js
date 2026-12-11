import { requireUser, json } from '@/lib/auth';
import { importCrmLeads, importState } from '@/lib/crm-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET: when the CRM leads were last brought in, and how many.
export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  return json({ state: await importState() });
}

// POST { full: true }: bring in every CRM lead from 1 January 2026 again (ones already here are
// skipped). Without full, only the last few days, which Fetch and the nightly run also do.
export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json().catch(() => ({}));
  try {
    return json(await importCrmLeads({ full: !!b.full }));
  } catch (e) {
    return json({ error: `Could not bring in the CRM leads: ${e.message}` }, 500);
  }
}
