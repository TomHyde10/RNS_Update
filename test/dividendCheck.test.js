const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const check = require('../lib/dividendCheck');

const RATES = { USD: 1.35, EUR: 1.15 };
const says = (gbp, text) => check.agrees(gbp, check.amountsIn(text), RATES);

describe('dividends against announcements', () => {
  it('finds the amount in pence, cents, dollars, euros or pounds', () => {
    assert.ok(says(0.0505, 'We have announced an interim dividend of 5.05 pence per ordinary share'));
    assert.ok(says(0.037, 'an interim dividend of 3.7p per share'));
    assert.ok(says(0.223, 'Interim dividend of 30.1 cents per share announced'));
    assert.ok(says(0.289, 'entitled to a dividend of US$0.3906, €0.3366 or 28.92p per ordinary share'));
    assert.ok(says(0.0565, 'A final dividend of €0.065 in respect of 2025'));
    assert.ok(says(1.05, 'a dividend of £1.05 per share'));
    assert.ok(says(0.42, 'an interim dividend of 17p per share and a special dividend of 25p per share'));
  });
  it('turns down what EODHD had wrong in 2026: cents as pence, one part of a REIT’s, dollars turned into pounds twice', () => {
    assert.ok(!says(0.75, 'a special dividend of 75 cents per common share (approximately 56 pence per common share), a payment of $182 million'));
    const reit = 'an interim dividend of 12.88p per share. 11.22p will be payable as a Property Income Distribution and 1.66p will be payable as a non-Property Income Distribution.';
    assert.deepEqual([says(0.0166, reit), says(0.1288, reit)], [false, true]);
    assert.ok(!says(0.17417, 'Interim dividend of 30.1 cents per share announced. The dividend was 48.0 cents, or 64.6 cents with the interim dividend of 16.6 cents, and 23.5 cents the year before'));
  });
  it('takes no amount from other sentences or from totals in millions', () => {
    assert.deepEqual(check.amountsIn(`Earnings per share were 12.3p.${' More words.'.repeat(40)} The dividend was unchanged.`), []);
    assert.deepEqual(check.amountsIn('The dividend will cost £12.5m, or $16.1 million'), []);
  });
});

describe('checking what is held (needs TEST_DATABASE_URL)', { skip: !process.env.TEST_DATABASE_URL }, () => {
  const codes = ['DIVA', 'DIVB', 'DIVC'];
  const pool = () => require('../lib/db').getPool();
  after(async () => { await pool().query('DELETE FROM dividend_checks WHERE code = ANY($1)', [codes]); await pool().end(); });

  it('confirms, points out, tries failed downloads again, and checks a changed amount afresh', async () => {
    const item = (lei, publication_date, type, file) => ({ lei, item: { publication_date, type, headline: type, download_link: `NSM/RNS/${file}.html` } });
    const filings = [
      item('A', '2027-02-01', 'Notice of AGM', 'notice'), item('A', '2027-01-20', 'Final Results', 'a'), item('A', '2026-01-20', 'Final Results', 'old'),
      item('B', '2027-01-20', 'Dividend Declaration', 'b'),
    ];
    const pages = { a: '<p>A final dividend of 5p a share</p>', b: '<p>A dividend of 75 cents a share</p>' };
    let asked = [];
    const run = (dividends) => {
      asked = [];
      return check.checkNew({
        held: [{ lei: 'A', code: 'DIVA' }, { lei: 'B', code: 'DIVB' }, { lei: 'C', code: 'DIVC' }], since: '2026-12-21', dividends, rates: async () => RATES,
        cacheStore: { readFilings: async () => filings }, now: new Date('2027-03-01'),
        fetch: async (url) => { const name = url.match(/(\w+)\.html$/)[1]; asked.push(name); if (!pages[name]) throw new Error('down'); return Buffer.from(pages[name]); },
      });
    };
    const list = [
      { code: 'DIVA', date: '2027-02-18', gbp: 0.05 }, { code: 'DIVB', date: '2027-02-18', gbp: 0.75 },
      { code: 'DIVC', date: '2027-02-11', gbp: 0.1 }, { code: 'DIVC', date: '2027-02-18', gbp: 0.1 }, { code: 'DIVA', date: '2026-10-01', gbp: 0.02 },
    ];
    const { b } = pages;
    delete pages.b;
    assert.deepEqual(await run(list), { confirmed: 1, unconfirmed: 2, failed: 1 });
    assert.deepEqual(asked, ['a', 'b'], 'neither the notice nor last year’s results');
    assert.deepEqual((await check.unconfirmed(list)).map((d) => [d.code, d.date, d.url]), [['DIVC', '2027-02-11', null], ['DIVC', '2027-02-18', null]], 'the same twice in a fortnight');
    pages.b = b;
    assert.deepEqual(await run(list), { confirmed: 0, unconfirmed: 3, failed: 0 });
    assert.deepEqual(asked, ['b'], 'the confirmed one isn’t read again');
    const right = [{ code: 'DIVB', date: '2027-02-18', gbp: 0.5556 }];
    assert.deepEqual(await check.unconfirmed(right), [], 'another amount: not checked yet');
    assert.deepEqual(await run(right), { confirmed: 1, unconfirmed: 0, failed: 0 });
    assert.deepEqual(await check.unconfirmed(right), []);
  });
});
