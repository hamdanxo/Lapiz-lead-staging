import { requireUser, json } from '@/lib/auth';
import { periodRange, dayKey } from '@/lib/reports';
import { roiSummary, spendInRange, returnOnSpend } from '@/lib/roi';
import { db } from '@/lib/db';
import { allMoney } from '@/lib/roi-data';
import { OWN_SOURCES } from '@/lib/text';

export const dynamic = 'force-dynamic';
export const maxDuration = 30;

// GET /api/roi?period=month&month=2026-10&year=2026&from=&to=&salesman=&source=
// Money is counted by the document date (what was invoiced in the period). Leads, and how many
// of them bought, are counted by the day the lead came in. Only Zoho Books documents the app
// has copied are used; nothing is read from Books here.
export async function GET(req) {
  const auth = await requireUser(); if (auth.error) return auth.error;
  const q = new URL(req.url).searchParams;
  const pick = (k) => (q.get(k) || '').trim();

  let range;
  try {
    range = periodRange(pick('period') || 'month', { month: pick('month'), year: pick('year'), from: pick('from'), to: pick('to') });
  } catch (e) {
    return json({ error: e.message }, 400);
  }

  try {
    const { leads, owned } = await allMoney();
    const salesman = pick('salesman');
    const source = pick('source');
    // Leads a salesman found himself are left out unless asked for (or picked as the source).
    const own = pick('own') === '1';
    const isOwn = (l) => OWN_SOURCES.includes(l.source);
    const picked = leads.filter((l) => (!salesman || (l.salesman || 'No salesman') === salesman)
      && (source ? l.source === source : (own || !isOwn(l))));
    const days = { fromDay: range.from ? dayKey(range.from) : null, toDay: range.to ? dayKey(range.to) : null };
    const summary = roiSummary(picked, owned, days);
    // Ad spend is for the whole company, so it is compared with all leads' money, and left out
    // when the page is narrowed to one salesman or source.
    const { data: spendRows } = await db().from('ad_spend').select('month, channel, amount');
    const spend = spendInRange(spendRows || [], days);
    const narrowed = !!(salesman || source);
    return json({
      range,
      filters: { salesman, source, own },
      ownCount: leads.filter(isOwn).length,
      salesmen: [...new Set(leads.map((l) => l.salesman || 'No salesman'))].sort(),
      sources: [...new Set(leads.map((l) => l.source).filter(Boolean))].sort(),
      ...summary,
      spend: narrowed ? null : { amount: spend, ...returnOnSpend(summary.totals.revenue, spend) },
    });
  } catch (e) {
    return json({ error: `Could not work out the ROI: ${e.message}` }, 500);
  }
}
