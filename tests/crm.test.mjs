import test from 'node:test';
import assert from 'node:assert/strict';
import { crmLeadRow, forwardedDate, ownAddress, OWN_SOURCES } from '../lib/text.js';
import { lifetimeOf, roiSummary } from '../lib/roi.js';

test('a CRM lead becomes a Sent to CRM row with its owner as salesman', () => {
  const r = crmLeadRow({
    id: '4591049000123717001', Company: 'Orient Energy', Full_Name: 'Faheem Shafiq', Mobile: '0528721635',
    Owner: { id: '4591049000095124001', name: 'Ansari' }, Lead_Source: 'External Referral',
    Created_Time: '2026-03-04T10:00:00+04:00', Products: ['Mapei'],
  }, new Map([['4591049000095124001', 'Ejaz Ansari']]));
  assert.equal(r.status, 'pushed');
  assert.equal(r.external_id, 'crm:4591049000123717001');
  assert.equal(r.crm_lead_id, '4591049000123717001');
  assert.equal(r.salesman_name, 'Ejaz Ansari');
  assert.equal(r.source, 'External Referral');
  assert.equal(r.created_at, '2026-03-04T10:00:00+04:00');
  assert.equal(r.pushed_at, r.created_at);
  assert.deepEqual(r.products, ['Mapei']);
  assert.equal(r.created_by, 'crm-import');
});

test('a CRM lead without a known owner keeps the short CRM name; no source becomes CRM', () => {
  const r = crmLeadRow({ id: '1', Last_Name: 'Llc', Owner: { id: '9', name: 'Aziz' } });
  assert.equal(r.salesman_name, 'Aziz');
  assert.equal(r.source, 'CRM');
  assert.equal(r.contact_name, 'Llc');
});

test('salesmen own sources are Self Research and Cold Call', () => {
  assert.deepEqual(OWN_SOURCES, ['Self Research', 'Cold Call']);
});

test('the original date is read from a forwarded email', () => {
  const body = 'Thanks and Regards ============ Forwarded message ============\nFrom: Lapiz Blue Website < adil@lapizblue.com >\nTo: < adil@lapizblue.com >\nDate: Thu, 22 Oct 2026 07:33:20 +0400\nSubject: New enquiry';
  assert.equal(forwardedDate(body), '2026-10-22T03:33:20.000Z');
  assert.equal(forwardedDate('Hello, need 20 bags. Date: tomorrow'), null);
  assert.equal(forwardedDate(''), null);
});

test('our own company address is never the customer', () => {
  assert.equal(ownAddress('adil@lapizblue.com'), true);
  assert.equal(ownAddress(' Tarun.S@LapizBlue.com '), true);
  assert.equal(ownAddress('faheem.shafiq@orient-power.com'), false);
  assert.equal(ownAddress(null), false);
});

const inv = (doc_date, total, doc_type = 'invoice') => ({ doc_type, doc_date, total_before_vat: total, status: 'paid' });

test('lifetime: first and last invoice, days to close, months bought, value after credit notes', () => {
  const lt = lifetimeOf([inv('2026-03-20', 1000), inv('2026-05-02', 500), inv('2026-05-30', 200), inv('2026-06-01', 100, 'creditnote'), inv('2026-03-10', 9999, 'estimate')], '2026-03-04');
  assert.deepEqual(lt, { firstInvoice: '2026-03-20', lastInvoice: '2026-05-30', daysToClose: 16, invoices: 3, months: 2, value: 1600 });
  assert.equal(lifetimeOf([inv('2026-03-10', 50, 'estimate')], '2026-03-04'), null);
  assert.equal(lifetimeOf([], '2026-03-04'), null);
});

test('ROI: closed leads and lifetime value count all invoices since the lead, whatever the period', () => {
  const leads = [
    { id: 'a', salesman: 'Gulam', leadDay: '2026-03-04', matched: true, products: [] },
    { id: 'b', salesman: 'Gulam', leadDay: '2026-03-10', matched: true, products: [] },
    { id: 'c', salesman: 'Rafi', leadDay: '2026-03-12', matched: false, products: [] },
  ];
  const owned = { a: [inv('2026-03-14', 1000), inv('2026-08-01', 4000)], b: [inv('2026-03-30', 300)] };
  const out = roiSummary(leads, owned, { fromDay: '2026-03-01', toDay: '2026-04-01' });
  assert.equal(out.totals.buyers, 2);
  assert.equal(out.totals.revenue, 1300); // money in March only
  assert.equal(out.totals.lifetime, 5300); // everything since each lead day
  assert.equal(out.totals.avgLifetime, 2650);
  assert.equal(out.totals.daysToClose, 15); // middle of 10 and 20
  const g = out.bySalesman.find((p) => p.name === 'Gulam');
  assert.equal(g.lifetime, 5300);
  assert.equal(g.buyers, 2);
  assert.equal(out.lifetime[0].id, 'a');
  assert.equal(out.lifetime[0].months, 2);
});
