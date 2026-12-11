import { requireUser, json } from '@/lib/auth';
import { importWaHistory, enrichHistory, waImportState } from '@/lib/wa-import';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

// GET: when the old WhatsApp chats were last turned into leads, and the counts.
export async function GET() {
  const auth = await requireUser(); if (auth.error) return auth.error;
  return json({ state: await waImportState() });
}

// POST { dry: true }  count the leads in the old chats and show a sample, change nothing.
// POST { save: true } add the new ones under Sent to CRM.
// POST { fix: true }  put the salesman right on chat leads already saved (and add any new ones).
// POST { enrich: 6 }  let AI fill company and products for a few of them.
export async function POST(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const b = await req.json().catch(() => ({}));
  try {
    if (b.enrich) return json(await enrichHistory(Math.min(Number(b.enrich) || 6, 20)));
    return json(await importWaHistory({ dry: !b.save && !b.fix, fix: !!b.fix }));
  } catch (e) {
    return json({ error: `Could not read the old WhatsApp chats: ${e.message}` }, 500);
  }
}
