// Directors' dealings from the FCA's announcements (ADR-057).
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
const real = require('./fixtures/director-deals.json'); // June to December 2026, from each deal's nature to its date: no names
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const deals = require('../lib/directorDeals');

describe('lib/directorDeals.js parse', () => {
  for (const { company, net, text } of real) {
    it(`${company}: ${net === null ? 'not clear, so nothing' : net.toLocaleString('en-GB')}`, () => assert.equal(deals.parse(text), net));
  }
  it('reads one deal told in a sentence, and none that is routine or one of several', () => {
    const said = (did, more = '') => `On 9 November 2026, A Person ${did} HSBC Holdings plc ordinary shares of US$0.50 each (the "Shares"). The Shares were traded in London at £13.194351 per Share. ${more}These disclosures are made in accordance with the Market Abuse Regulation.`;
    assert.equal(deals.parse(said('sold 22,404')), -22404);
    assert.equal(deals.parse(said('purchased 12,338')), 12338);
    assert.equal(deals.parse(said('purchased 12,338', 'They were bought through the share incentive plan. ')), 0);
    assert.equal(deals.parse(said('purchased 12,338') + said('sold 5')), null);
  });
  it('reads a price with stray spaces, and a table whose heading repeats "Nature of transaction"', () => {
    const deal = (nature, box) => `Nature of the transaction\n${nature}\nPrice(s) and volume(s)\n${box}\nAggregated information\nN/A\n`;
    assert.equal(deals.parse(deal('Purchase', '£1 . 6684\n33,635')), 33635);
    assert.equal(deals.parse(deal('Purchase of Dividend Reinvestment Shares', 'Nature of Transaction\nPrice(s) (pence)\nVolume(s)\n437.96\n463')), 0);
  });
  it('counts a deal announced for two connected people once', () => {
    const deal = 'Nature of the transaction\nPurchase of shares\nPrice(s) and volume(s)\nPrice(s)\nVolume(s)\n£2.00\n500\nAggregated information\nN/A\nDate of the transaction\n1 July 2026\n';
    assert.equal(deals.parse(deal + deal), 500);
    assert.equal(deals.parse(deal + deal.replace('1 July', '2 July')), 1000);
  });
});

describe('lib/directorDeals.js reading', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  const leis = ['DEALS000000000000001', 'DEALS000000000000002', 'DEALS000000000000003'];
  after(async () => { const pool = require('../lib/db').getPool(); await pool.query('DELETE FROM director_deals WHERE lei = ANY($1)', [leis]); await pool.end(); });
  it('reads each once, and says nothing for a company with one unclear or not read', async () => {
    const text = (n) => `<p>Nature of the transaction</p><p>Purchase</p><p>Price(s) and volume(s)</p><p>£2</p><p>${n}</p><p>Aggregated information</p>`;
    const pages = { a: text(500), b: text(250), c: '<p>Nature of the transaction</p><p>Something else</p>' };
    const filings = [['a', 0], ['b', 0], ['c', 1]].map(([id, i]) => ({ lei: leis[i], link: `NSM/RNS/${id}-deals.html`, filed: '2026-07-01' }));
    const cacheStore = { directorFilings: async () => filings };
    const fetched = [];
    const fetch = async (url) => { const id = url.slice(-12, -11); fetched.push(id); if (!pages[id]) throw new Error('down'); return Buffer.from(pages[id]); };
    assert.deepEqual(await deals.readNew(leis, { cacheStore, fetch }), { read: 2, unclear: 1, failed: 0 });
    assert.deepEqual(await deals.readNew(leis, { cacheStore, fetch }), { read: 0, unclear: 0, failed: 0 });
    assert.deepEqual(fetched, ['a', 'b', 'c']);
    assert.deepEqual([...await deals.netBought(leis, { cacheStore })], [[leis[0], 750], [leis[2], 0]], 'none filed: none bought');
    filings.push({ lei: leis[0], link: 'NSM/RNS/x-deals.html', filed: '2026-07-02' });
    assert.deepEqual(await deals.readNew(leis, { cacheStore, fetch }), { read: 0, unclear: 0, failed: 1 });
    assert.equal((await deals.netBought(leis, { cacheStore })).has(leis[0]), false);
  });
});
