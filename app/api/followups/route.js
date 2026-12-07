import { requireUser, json } from '@/lib/auth';
import { followups, LABELS } from '@/lib/followups';
import { followupData } from '@/lib/roi-data';

export const dynamic = 'force-dynamic';

// GET /api/followups: every lead that needs someone to act, grouped by reason.
export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  try {
    const { drafts, owned } = await followupData();
    return json({ labels: LABELS, ...followups(drafts, owned) });
  } catch (e) {
    return json({ error: `Could not work out the follow-ups: ${e.message}` }, 500);
  }
}
