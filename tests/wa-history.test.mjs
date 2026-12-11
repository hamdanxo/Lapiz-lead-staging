import test from 'node:test';
import assert from 'node:assert/strict';
import { mergeThreads, phonesIn, findHandovers, buildLeads, salesmanInChat, OUR_NUMBER } from '../lib/wa-history.js';

const T = 1790000000; // Sept 2026
const me = (id, t, extra) => ({ id, from: OUR_NUMBER, timestamp: String(t), history_context: { from_me: true }, ...extra });
const them = (id, from, t, body) => ({ id, from, timestamp: String(t), type: 'text', text: { body } });
const card = (wa, name) => ({ type: 'contacts', contacts: [{ org: { company: name }, phones: [{ wa_id: wa, phone: `+${wa}` }] }] });

test('chunks are merged per chat, each message once, oldest first', () => {
  const th = mergeThreads([
    { threads: [{ id: '971500000001', messages: [them('b', '971500000001', T + 5, 'hi'), them('a', '971500000001', T, 'yo')] }] },
    { threads: [{ id: '971500000001', messages: [them('b', '971500000001', T + 5, 'hi')] }] },
  ]);
  assert.deepEqual(th.get('971500000001').map((m) => m.id), ['a', 'b']);
});

test('UAE mobiles are read from text in any common format', () => {
  assert.deepEqual(phonesIn('call +971 58 674 8929 or 0501234567'), ['971586748929', '971501234567']);
  assert.deepEqual(phonesIn('order 1234567890123'), []);
});

test('a contact card sent into a salesman chat hands that customer to him', () => {
  const th = new Map([['971504108137', [
    me('1', T, card('971547574137', 'STRATAS PALACE')),
    me('2', T + 8, { type: 'text', text: { body: 'your customer' } }),
    them('3', '971504108137', T + 60, 'Ok'),
  ]]]);
  const h = findHandovers(th);
  assert.equal(h.length, 1);
  assert.equal(h[0].phone, '971547574137');
  assert.equal(h[0].salesman, 'Ejaz Ansari');
  assert.equal(h[0].name, 'STRATAS PALACE');
});

test('a forwarded enquiry without a number is kept, small talk is not', () => {
  const th = new Map([['971504108137', [
    me('1', T, { type: 'text', text: { body: 'Salam, I need quotation for 200 pcs Magic Glue to Al Barsha' }, context: { forwarded: true } }),
    me('2', T + 5000, { type: 'text', text: { body: 'call him' } }),
  ]]]);
  const h = findHandovers(th);
  assert.equal(h.length, 1);
  assert.equal(h[0].phone, null);
});

test('a salesman card or name in the customer chat is found', () => {
  assert.equal(salesmanInChat([me('1', T, card('971565157752', 'Adnan'))]), 'Adnan Arif');
  assert.equal(salesmanInChat([me('1', T, { type: 'text', text: { body: 'Mr Ejaz will call you' } })]), 'Ejaz Ansari');
  assert.equal(salesmanInChat([me('1', T, { type: 'text', text: { body: 'ok thanks' } })]), null);
});

test('leads: handed over, keyword, saved contacts and staff are told apart', () => {
  const cust = '971547574137', kw = '971501112222', friend = '971503334444', chatter = '971505556666';
  const th = new Map([
    ['971504108137', [me('h1', T, card(cust, 'STRATAS'))]],
    [cust, [them('c1', cust, T - 100, 'need tile adhesive price'), me('c2', T - 50, { type: 'text', text: { body: 'sure' } })]],
    [kw, [them('k1', kw, T, 'Do you have waterproofing? need LPO price')]],
    [friend, [them('f1', friend, T, 'need waterproofing')]],
    [chatter, [them('x1', chatter, T, 'hello')]],
    [OUR_NUMBER, [them('o1', OUR_NUMBER, T, 'note to self')]],
  ]);
  const { leads, stats } = buildLeads(th, { saved: new Set(['503334444']), keywords: ['waterproofing', 'adhesive'] });
  const by = Object.fromEntries(leads.map((l) => [l.phone, l]));
  assert.equal(by[cust].salesman, 'Ejaz Ansari');
  assert.equal(by[cust].how, 'handed over');
  assert.equal(by[cust].at, T - 100);
  assert.equal(by[kw].how, 'keyword');
  assert.equal(by[kw].salesman, null);
  assert.equal(by[kw].buyHint, true);
  assert.ok(!by[friend]);
  assert.ok(!by[chatter]);
  assert.equal(stats.skippedSaved, 1);
  assert.equal(stats.skippedNoKeyword, 1);
  assert.equal(leads.length, 2);
});

test('chats from before 1 January 2026 are left out', () => {
  const old = 1760000000; // Oct 2025
  const th = new Map([['971501112222', [them('k1', '971501112222', old, 'need waterproofing')]]]);
  assert.equal(buildLeads(th, { keywords: ['waterproofing'] }).leads.length, 0);
});

test('a lead with no salesman gets a plain reason why', async () => {
  const { coldReason } = await import('../lib/wa-history.js');
  const c = (id, t, body) => them(id, '971501112222', t, body);
  const us = (id, t, body) => me(id, t, { type: 'text', text: { body } });
  const bot = 'Hi! You have just messaged Lapiz Blue, how can we help';
  const auto = new Set([bot.toLowerCase()]);
  assert.equal(coldReason([c('1', T, 'need tile adhesive')]), 'Nobody replied to the customer');
  assert.equal(coldReason([c('1', T, 'need tile adhesive'), us('2', T + 1, bot)], auto), 'Only the automatic reply went out, no person answered');
  assert.equal(coldReason([c('1', T, 'need tile adhesive'), us('2', T + 60, 'Sure, which brand?')], auto), 'We replied, then the customer went quiet');
  assert.equal(coldReason([c('1', T, 'need grout'), us('2', T + 60, 'Which colour?'), c('3', T + 90, '177 please')], auto), 'Customer wrote last and is still waiting for an answer');
  assert.equal(coldReason([c('1', T, 'Looking for a job, please see my CV')]), 'Not a customer: asking for a job');
  assert.equal(coldReason([c('1', T, 'We offer cargo shipping to GCC')]), 'Not a customer: selling a service to us');
});

test('job seekers and people selling to us are left out completely', () => {
  const job = '971501110000', seller = '971502220000', buyer = '971503330000';
  const th = new Map([
    [job, [them('j1', job, T, 'Need job as tile fixer, sending my CV for waterproofing work')]],
    [seller, [them('s1', seller, T, 'We offer cargo shipping for your adhesive products')]],
    [buyer, [them('b1', buyer, T, 'need tile adhesive 40 bags')]],
  ]);
  const { leads, stats } = buildLeads(th, { keywords: ['waterproofing', 'adhesive'] });
  assert.deepEqual(leads.map((l) => l.phone), [buyer]);
  assert.equal(stats.notCustomer, 2);
  assert.deepEqual(stats.notCustomerKeys.sort(), [`wahist:${job}`, `wahist:${seller}`]);
});

test('what the customer asked for skips greetings, our replies and pictures', async () => {
  const { askedFor } = await import('../lib/text.js');
  const raw = [
    '2026-06-11 10:00 Customer: Hello',
    '2026-06-11 10:00 Lapiz Blue: Hi! You have just messaged Lapiz Blue',
    '2026-06-11 10:01 Customer: [picture or file]',
    '2026-06-11 10:02 Customer: Need Mapei grout 177, 10 bags',
    '2026-06-11 10:03 Ahmed (forwarded): delivery to Al Barsha',
  ].join('\n');
  assert.equal(askedFor(raw), 'Need Mapei grout 177, 10 bags · delivery to Al Barsha');
  assert.equal(askedFor('2026-06-11 10:00 Customer: hi'), '');
});
