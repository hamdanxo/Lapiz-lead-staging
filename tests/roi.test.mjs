import test from 'node:test';
import assert from 'node:assert/strict';
import {
  trnKey, emailKey, nameKey, phone9, buildIndex, matchLead,
  addDays, inWindow, countableDocs, revenue, leadMoney, invoicedUnder, docCounts, MAIN_ORG, assignDocs,
} from '../lib/roi.js';

const DUBAI = '719219457';
const ABU_DHABI = '791250515';

// A customer as books_contacts stores it.
const customer = (over = {}) => ({
  org: DUBAI, contact_id: '1', company_name: 'ABC Trading LLC',
  phones: [], emails: [], trn: null, ...over,
});

// ---------- the keys we match on ----------

test('one mobile, written every way staff write it, gives one key', () => {
  for (const p of ['0501234567', '501234567', '+971501234567', '00971501234567', '971 50 123 4567', '+971 (50) 123-4567', '+971 050 123 4567']) {
    assert.equal(phone9(p), '501234567', p);
  }
});

test('landlines too, where the local number is only eight digits', () => {
  for (const p of ['04 885 5257', '048855257', '+971 4 885 5257', '0097148855257']) {
    assert.equal(phone9(p), '48855257', p);
  }
  assert.equal(phone9('+97145665911'), '45665911');
  // a mobile and a landline are never the same number
  assert.notEqual(phone9('0501234567'), phone9('04 885 5257'));
});

test('a scrap of a number identifies nobody', () => {
  assert.equal(phone9('1234'), null);
  assert.equal(phone9(''), null);
  assert.equal(phone9(null), null);
  assert.equal(phone9('abc'), null);
});

test('a TRN is exactly fifteen digits, spaces and dashes ignored', () => {
  assert.equal(trnKey('100123456700003'), '100123456700003');
  assert.equal(trnKey('100 1234 5670 0003'), '100123456700003');
  assert.equal(trnKey('100-1234-5670-0003'), '100123456700003');
  assert.equal(trnKey('10012345670000'), null); // fourteen
  assert.equal(trnKey('1001234567000031'), null); // sixteen
  assert.equal(trnKey(''), null);
  assert.equal(trnKey(null), null);
});

test('an email has to look like one', () => {
  assert.equal(emailKey('  Sales@ABC.AE '), 'sales@abc.ae');
  assert.equal(emailKey('not an email'), null);
  assert.equal(emailKey('a@b'), null);
});

test('company names: the legal words and the punctuation come off', () => {
  // the case Hamdan asked about
  assert.equal(nameKey('ABC Trading LLC'), 'abc');
  assert.equal(nameKey('A.B.C Trading'), 'abc');
  assert.equal(nameKey('a b c trading co'), 'abc');
  assert.equal(nameKey('Al Noor Building Materials LLC'), nameKey('AL-NOOR BUILDING MATERIALS L.L.C'));
  assert.equal(nameKey('Gulf Paints Est'), nameKey('gulf  paints establishment'));
  // different companies stay different
  assert.notEqual(nameKey('Al Noor Building Materials'), nameKey('Al Nour Building Materials'));
  // two letters or fewer is too thin to mean anything
  assert.equal(nameKey('XY Co'), null);
  assert.equal(nameKey('LLC'), null);
  assert.equal(nameKey(''), null);
});

// ---------- matching a lead ----------

test('the TRN wins, even when the name looks nothing like it', () => {
  const index = buildIndex([
    customer({ contact_id: 'c1', company_name: 'Totally Different Name Holdings', trn: '100123456700003' }),
    customer({ contact_id: 'c2', company_name: 'Al Noor Building Materials LLC', phones: ['+971501234567'] }),
  ]);
  const hit = matchLead({ trn: '100 1234 5670 0003', phone: '0501234567', company: 'Al Noor Building Materials' }, index);
  assert.equal(hit.method, 'trn');
  assert.equal(hit.contact_id, 'c1');
});

test('then the phone, then the email, then the name', () => {
  const index = buildIndex([
    customer({ contact_id: 'p', company_name: 'Phone Match Interiors Group', phones: ['0501234567'] }),
    customer({ contact_id: 'e', company_name: 'Email Match Interiors Group', emails: ['sales@email-match.ae'] }),
    customer({ contact_id: 'n', company_name: 'Al Noor Building Materials LLC' }),
  ]);
  assert.equal(matchLead({ phone: '+971501234567' }, index).method, 'phone');
  assert.equal(matchLead({ phone: '+971501234567' }, index).contact_id, 'p');
  assert.equal(matchLead({ email: 'Sales@Email-Match.AE' }, index).method, 'email');
  assert.equal(matchLead({ company: 'AL-NOOR BUILDING MATERIALS L.L.C' }, index).method, 'name');
  assert.equal(matchLead({ company: 'Nobody At All Limited' }, index), null);
  assert.equal(matchLead({}, index), null);
});

test('one customer in both organisations is one customer, and Dubai is picked', () => {
  const index = buildIndex([
    customer({ org: ABU_DHABI, contact_id: 'ad', company_name: 'Al Noor Building Materials LLC', phones: ['0501234567'] }),
    customer({ org: DUBAI, contact_id: 'du', company_name: 'AL NOOR BUILDING MATERIALS L.L.C', phones: ['0501234567'] }),
  ]);
  const hit = matchLead({ phone: '0501234567' }, index);
  assert.equal(hit.org, MAIN_ORG);
  assert.equal(hit.contact_id, 'du');
});

test('two different companies behind one phone number: no guess', () => {
  const index = buildIndex([
    customer({ contact_id: 'a', company_name: 'Al Noor Building Materials LLC', phones: ['0501234567'] }),
    customer({ contact_id: 'b', company_name: 'Desert Rose Contracting LLC', phones: ['0501234567'] }),
  ]);
  // the phone is ambiguous, so it falls through to the name, which only one of them has
  const hit = matchLead({ phone: '0501234567', company: 'Desert Rose Contracting' }, index);
  assert.equal(hit.method, 'name');
  assert.equal(hit.contact_id, 'b');
  // with nothing else to go on, nobody is suggested
  assert.equal(matchLead({ phone: '0501234567' }, index), null);
});

test('one TRN on two rows is still the same legal entity', () => {
  const index = buildIndex([
    customer({ org: ABU_DHABI, contact_id: 'ad', company_name: 'Branch Office Name', trn: '100123456700003' }),
    customer({ org: DUBAI, contact_id: 'du', company_name: 'Head Office Name', trn: '100123456700003' }),
  ]);
  assert.equal(matchLead({ trn: '100123456700003' }, index).contact_id, 'du');
});

test('several phones and emails on one customer all match', () => {
  const index = buildIndex([customer({
    contact_id: 'm', company_name: 'Al Noor Building Materials LLC',
    phones: ['04 885 5257', '+971501234567'], emails: ['a@noor.ae', 'accounts@noor.ae'],
  })]);
  assert.equal(matchLead({ phone: '0501234567' }, index).contact_id, 'm');
  assert.equal(matchLead({ email: 'ACCOUNTS@NOOR.AE' }, index).contact_id, 'm');
});

// ---------- the counting window ----------

test('days are added as plain calendar days', () => {
  assert.equal(addDays('2026-01-01', 180), '2026-06-30');
  assert.equal(addDays('2026-12-04', 180), '2027-06-02'); // over the year end
  assert.equal(addDays('2024-01-01', 60), '2024-03-01'); // 2024 is a leap year
  assert.equal(addDays('2026-10-13', 0), '2026-10-13');
});

test('a document counts from the lead day for ever, until a stop day if there is one', () => {
  const lead = '2026-06-01';
  assert.ok(inWindow('2026-06-01', lead)); // the lead day itself
  assert.ok(inWindow('2029-11-28', lead)); // years later still counts
  assert.ok(!inWindow('2026-05-31', lead)); // the day before the lead
  // a person pressed Stop counting on 30 June: that day counts, the next does not
  assert.ok(inWindow('2026-06-30', lead, '2026-06-30'));
  assert.ok(!inWindow('2026-07-01', lead, '2026-06-30'));
  // rubbish in, false out, never a crash
  assert.ok(!inWindow('', lead));
  assert.ok(!inWindow('2026-06-02', ''));
});

test('void and draft documents are not money', () => {
  assert.ok(docCounts('sent'));
  assert.ok(docCounts('paid'));
  assert.ok(docCounts('approved')); // Lapiz invoices sit in this status
  assert.ok(docCounts('overdue'));
  assert.ok(!docCounts('draft'));
  assert.ok(!docCounts('void'));
  assert.ok(!docCounts('Void'));
});

const docs = [
  { doc_type: 'invoice', doc_date: '2026-06-10', status: 'paid', total_before_vat: 10000 },
  { doc_type: 'invoice', doc_date: '2026-08-01', status: 'approved', total_before_vat: 5000 },
  { doc_type: 'creditnote', doc_date: '2026-08-20', status: 'open', total_before_vat: 1500 },
  { doc_type: 'invoice', doc_date: '2026-09-01', status: 'draft', total_before_vat: 9999 }, // not issued
  { doc_type: 'invoice', doc_date: '2026-09-02', status: 'void', total_before_vat: 8888 }, // cancelled
  { doc_type: 'invoice', doc_date: '2027-01-15', status: 'paid', total_before_vat: 7000 }, // months later
  { doc_type: 'estimate', doc_date: '2026-06-05', status: 'sent', total_before_vat: 20000 },
];

test('revenue before VAT is invoices minus credit notes, and nothing else', () => {
  const counted = countableDocs(docs, '2026-06-01', '2026-12-31');
  assert.equal(counted.length, 4); // two invoices, one credit note, one quote
  assert.equal(revenue(counted), 13500); // 10000 + 5000 - 1500; the quote is not money
});

test('what the lead card shows', () => {
  // no stop: the January invoice counts too
  assert.deepEqual(leadMoney(countableDocs(docs, '2026-06-01')), { revenue: 20500, invoices: 3, creditNotes: 1, quotes: 1, quoted: 20000 });
  // stopped at the end of 2026: January is left out
  assert.equal(leadMoney(countableDocs(docs, '2026-06-01', '2026-12-31')).revenue, 13500);
  // a lead with nothing against it
  assert.deepEqual(leadMoney([]), { revenue: 0, invoices: 0, creditNotes: 0, quotes: 0, quoted: 0 });
});

test('credit notes can push a lead below zero rather than being ignored', () => {
  const refunded = [
    { doc_type: 'invoice', doc_date: '2026-06-10', status: 'paid', total_before_vat: 1000 },
    { doc_type: 'creditnote', doc_date: '2026-06-20', status: 'closed', total_before_vat: 1200 },
  ];
  assert.equal(leadMoney(countableDocs(refunded, '2026-06-01')).revenue, -200);
});

test('existing customers count fully: nothing is split or scaled', () => {
  // the same documents, whether or not the customer had bought before
  const m = leadMoney(countableDocs(docs, '2026-06-01'));
  assert.equal(m.revenue, 20500);
  assert.equal(revenue(countableDocs(docs, '2026-06-01')), m.revenue);
});

// ---------- who it was invoiced under ----------

test('a different salesperson in Books is reported, not obeyed', () => {
  const mixed = [
    { doc_type: 'invoice', status: 'paid', salesperson: 'Abeera CH' },
    { doc_type: 'invoice', status: 'paid', salesperson: 'Mayur Patel' },
    { doc_type: 'invoice', status: 'void', salesperson: 'Someone Else' }, // cancelled, so not shown
    { doc_type: 'estimate', status: 'sent', salesperson: 'Quote Person' }, // a quote is not an invoice
  ];
  assert.deepEqual(invoicedUnder(mixed, 'Abeera CH'), ['Mayur Patel']);
  assert.deepEqual(invoicedUnder(mixed, 'Mayur Patel'), ['Abeera CH']);
  // spacing and punctuation in a name do not count as a different person
  assert.equal(invoicedUnder([{ doc_type: 'invoice', status: 'paid', salesperson: 'abeera  ch' }], 'Abeera CH'), null);
  assert.equal(invoicedUnder([], 'Abeera CH'), null);
});

// ---------- one invoice, one lead ----------

test('the same customer twice: each invoice goes to the newest lead before it, once', () => {
  const key = `${DUBAI}:77`;
  const leads = [
    { id: 'old', key, leadDay: '2026-03-01', stopDay: null },
    { id: 'new', key, leadDay: '2026-09-01', stopDay: null },
  ];
  // both leads carry a copy of every document, as the sync stores them
  const one = (draft_id, doc_id, doc_date, total) => ({ draft_id, doc_id, doc_type: 'invoice', doc_date, status: 'paid', total_before_vat: total });
  const rows = [];
  for (const id of ['old', 'new']) {
    rows.push(one(id, 'A', '2026-05-10', 1000)); // between the two leads
    rows.push(one(id, 'B', '2026-10-01', 4000)); // after the second lead
  }
  const got = assignDocs(leads, rows);
  assert.deepEqual(got.old.map((d) => d.doc_id), ['A']);
  assert.deepEqual(got.new.map((d) => d.doc_id), ['B']);
});

test('a stopped lead keeps what it had but gets nothing after the stop', () => {
  const key = `${DUBAI}:9`;
  const leads = [{ id: 'x', key, leadDay: '2026-01-01', stopDay: '2026-06-30' }];
  const rows = [
    { draft_id: 'x', doc_id: '1', doc_type: 'invoice', doc_date: '2026-03-01', status: 'paid', total_before_vat: 500 },
    { draft_id: 'x', doc_id: '2', doc_type: 'invoice', doc_date: '2026-08-01', status: 'paid', total_before_vat: 900 },
  ];
  assert.deepEqual(assignDocs(leads, rows).x.map((d) => d.doc_id), ['1']);
});

// ---------- the ROI page ----------

import { roiSummary } from '../lib/roi.js';

test('ROI: money by invoice date, leads by lead date, brands split so totals agree', () => {
  const leads = [
    { id: 'a', company: 'A', salesman: 'Gulam Kaleem', source: 'Email', products: ['Mapei', 'Weber'], leadDay: '2026-11-03', matched: true },
    { id: 'b', company: 'B', salesman: 'Gulam Kaleem', source: 'Counter', products: [], leadDay: '2026-11-10', matched: false, waiting: true },
    { id: 'c', company: 'C', salesman: 'Rafi', source: 'Email', products: ['Dulux'], leadDay: '2026-10-01', matched: true },
  ];
  const inv = (doc_date, v, t = 'invoice') => ({ doc_type: t, doc_date, status: 'paid', total_before_vat: v });
  const owned = {
    a: [inv('2026-11-05', 1000), inv('2026-11-20', 200, 'creditnote'), inv('2026-11-04', 5000, 'estimate')],
    c: [inv('2026-10-15', 3000), inv('2026-11-02', 700)], // came in October, bought in October and November
  };
  const r = roiSummary(leads, owned, { fromDay: '2026-11-01', toDay: '2026-12-01' });

  assert.equal(r.totals.revenue, 1500); // 1000 - 200 + 700: only November invoices
  assert.equal(r.totals.quoted, 5000);
  assert.equal(r.totals.leads, 2); // a and b came in November; c did not
  assert.equal(r.totals.buyers, 1); // a bought
  assert.equal(r.totals.conversion, 50);
  assert.equal(r.totals.waiting, 1);

  const gulam = r.bySalesman.find((p) => p.name === 'Gulam Kaleem');
  assert.equal(gulam.revenue, 800);
  assert.equal(gulam.leads, 2);
  const rafi = r.bySalesman.find((p) => p.name === 'Rafi');
  assert.equal(rafi.revenue, 700); // his old lead still earns this month
  assert.equal(rafi.leads, 0);

  assert.equal(r.byBrand.reduce((t, b) => t + b.revenue, 0), r.totals.revenue);
  assert.deepEqual(r.byBrand.find((b) => b.name === 'Mapei'), { name: 'Mapei', revenue: 400 });
  assert.deepEqual(r.byMonth, [{ key: '2026-11', revenue: 1500 }]);
  assert.equal(r.topLeads[0].company, 'A');
});

test('ROI: All time has no limits', () => {
  const leads = [{ id: 'x', salesman: 'S', source: 'Email', products: [], leadDay: '2025-01-01', matched: true }];
  const r = roiSummary(leads, { x: [{ doc_type: 'invoice', doc_date: '2026-06-01', status: 'paid', total_before_vat: 50 }] }, {});
  assert.equal(r.totals.revenue, 50);
  assert.equal(r.totals.leads, 1);
});
