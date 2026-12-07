import { test } from 'node:test';
import assert from 'node:assert/strict';
import { followups, totalCount } from '../lib/followups.js';
import { spendInRange, returnOnSpend } from '../lib/roi.js';

const NOW = Date.parse('2026-12-07T08:00:00Z');
const ago = (n) => new Date(NOW - n * 86400000).toISOString();

test('follow-ups: each rule picks the right leads, and stopped leads are left alone', () => {
  const drafts = [
    { id: 'd1', status: 'draft', company: 'Fresh', created_at: ago(0) },
    { id: 'd2', status: 'draft', company: 'Old draft', created_at: ago(3) },
    { id: 'p1', status: 'pushed', company: 'Needs yes', pushed_at: ago(2), books_match_status: 'suggested', books_match_name: 'X LLC' },
    { id: 'p2', status: 'pushed', company: 'Silent', pushed_at: ago(9), books_match_status: 'confirmed' },
    { id: 'p3', status: 'pushed', company: 'Quoted', pushed_at: ago(30), books_match_status: 'confirmed' },
    { id: 'p4', status: 'pushed', company: 'Invoiced', pushed_at: ago(30), books_match_status: 'confirmed' },
    { id: 'p5', status: 'pushed', company: 'Unknown', pushed_at: ago(20), books_match_status: null },
    { id: 'p6', status: 'pushed', company: 'Stopped', pushed_at: ago(20), books_match_status: 'confirmed', books_stopped_on: '2026-12-01' },
  ];
  const docs = {
    p3: [{ doc_type: 'estimate', doc_date: '2026-11-15', status: 'sent', number: 'EST-1', total_before_vat: 5000 }],
    p4: [{ doc_type: 'estimate', doc_date: '2026-11-15', status: 'invoiced' }, { doc_type: 'invoice', doc_date: '2026-11-20', status: 'paid' }],
  };
  const f = followups(drafts, docs, NOW);
  assert.deepEqual(f.waiting.map((x) => x.id), ['d2']);
  assert.deepEqual(f.check.map((x) => x.id), ['p1']);
  assert.deepEqual(f.no_quote.map((x) => x.id), ['p2']);
  assert.deepEqual(f.quote_open.map((x) => x.id), ['p3']);
  assert.equal(f.quote_open[0].quote, 'EST-1');
  assert.deepEqual(f.not_found.map((x) => x.id), ['p5']);
  assert.equal(totalCount(f), 5);
});

test('ad spend: a part of a month gets that part of the month, day by day', () => {
  const rows = [{ month: '2026-11', amount: 3000 }, { month: '2026-12', amount: 3100 }];
  assert.equal(spendInRange(rows, { fromDay: '2026-11-01', toDay: '2026-12-01' }), 3000); // all of November
  assert.equal(spendInRange(rows, { fromDay: '2026-12-01', toDay: '2026-12-08' }), 700); // 7 of 31 December days
  assert.equal(spendInRange(rows, {}), 6100); // all time
  assert.equal(spendInRange([{ month: 'rubbish', amount: 9 }], {}), 0);
});

test('return on spend: times and percent, and nothing spent gives a dash, not infinity', () => {
  assert.deepEqual(returnOnSpend(35200, 5000), { times: 7, percent: 604 });
  assert.deepEqual(returnOnSpend(1000, 0), { times: null, percent: null });
});
