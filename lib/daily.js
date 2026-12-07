// The one daily email: what needs following up, and yesterday in numbers. Sent once a day at a
// fixed time, and only when there is something to say, so inboxes are not filled with noise.
import { db, getSetting, setSetting } from './db';
import { followups, LABELS, totalCount } from './followups';
import { followupData, allMoney } from './roi-data';
import { roiSummary } from './roi';
import { dayKey } from './reports';
import { mailSend } from './zoho';

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const aed = (n) => `AED ${Number(n || 0).toLocaleString('en-AE', { minimumFractionDigits: 0, maximumFractionDigits: 0 })}`;
const APP = 'https://lapiz-lead-staging.vercel.app';

export async function buildDaily(now = Date.now()) {
  const { drafts, owned } = await followupData();
  const f = followups(drafts, owned, now);

  const today = dayKey(new Date(now));
  const yesterday = dayKey(new Date(now - 86400000));
  const { count: cameIn } = await db().from('drafts').select('id', { count: 'exact', head: true })
    .in('status', ['draft', 'pushed', 'filtered']).gte('created_at', `${yesterday}T00:00:00+04:00`).lt('created_at', `${today}T00:00:00+04:00`);
  const sent = drafts.filter((d) => d.status === 'pushed' && d.pushed_at && dayKey(d.pushed_at) === yesterday).length;

  const { leads, owned: money } = await allMoney();
  const month = roiSummary(leads, money, { fromDay: `${today.slice(0, 7)}-01`, toDay: null });

  const total = totalCount(f);
  const sections = Object.keys(LABELS).filter((k) => f[k].length).map((k) => {
    const rows = f[k].slice(0, 15).map((x) => `<tr><td style="padding:4px 8px">${esc(x.company)}</td><td style="padding:4px 8px;color:#555">${esc(x.salesman || '')}</td><td style="padding:4px 8px;text-align:right;color:#555">${x.days} day${x.days === 1 ? '' : 's'}${x.quote ? ` · ${esc(x.quote)} ${aed(x.amount)}` : ''}</td></tr>`).join('');
    const more = f[k].length > 15 ? `<p style="margin:4px 8px;color:#777">and ${f[k].length - 15} more</p>` : '';
    return `<h3 style="margin:18px 0 6px;font-size:15px">${esc(LABELS[k])} (${f[k].length})</h3><table style="border-collapse:collapse;font-size:14px;width:100%">${rows}</table>${more}`;
  }).join('');

  const html = `<div style="font-family:Arial,sans-serif;color:#111;max-width:640px">
<h2 style="margin:0 0 4px">Lead Staging: daily summary</h2>
<p style="margin:0 0 14px;color:#555">${esc(today)}</p>
<p style="margin:0">Yesterday: <b>${cameIn || 0}</b> new leads came in, <b>${sent}</b> sent to CRM.</p>
<p style="margin:4px 0 0">This month so far: <b>${aed(month.totals.revenue)}</b> earned from leads, before VAT.</p>
${total ? `<p style="margin:14px 0 0"><b>${total}</b> lead${total === 1 ? ' needs' : 's need'} a follow-up:</p>${sections}` : '<p style="margin:14px 0 0">Nothing needs a follow-up today.</p>'}
<p style="margin:20px 0 0"><a href="${APP}">Open Lead Staging</a></p>
</div>`;

  return { subject: `Lead Staging: ${total} follow-up${total === 1 ? '' : 's'}, ${cameIn || 0} new leads yesterday`, html, total, cameIn: cameIn || 0, sent };
}

// force = a person pressed "Send a test now"; otherwise it is the daily run, which stays
// quiet when nothing came in and nothing needs following up.
export async function sendDaily({ force = false } = {}) {
  const to = (await getSetting('report_emails', [])).filter(Boolean);
  if (!to.length) return { sent: false, reason: 'No email addresses set in Settings, Daily email.' };
  const d = await buildDaily();
  if (!force && !d.total && !d.cameIn && !d.sent) {
    await setSetting('daily_email_last', { at: new Date().toISOString(), sent: false, reason: 'Nothing to report' });
    return { sent: false, reason: 'Nothing to report today.' };
  }
  try {
    await mailSend({ to, subject: d.subject, html: d.html });
    await setSetting('daily_email_last', { at: new Date().toISOString(), sent: true, to });
    return { sent: true, to };
  } catch (e) {
    await setSetting('daily_email_last', { at: new Date().toISOString(), sent: false, error: e.message });
    throw e;
  }
}
