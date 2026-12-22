// Shares in issue from Total Voting Rights announcements, and EPS checked against them (ADR-048).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const real = require('./fixtures/voting-rights.json'); // 27 announcements from the FCA's site, July 2024 to December 2026
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL;
const { parse, epsUnit } = require('../lib/shareCount');
const { CONCEPTS, compute, checkedLines } = require('../lib/factors');

describe('lib/shareCount.js parse', () => {
  for (const { ticker, shares, exact, text } of real) {
    it(`${ticker}: ${shares ? shares.toLocaleString('en-GB') : 'not clear, so nothing'}`, () => {
      assert.deepEqual(parse(text), shares ? { shares, exact } : null);
    });
  }
});

it('epsUnit: pence tagged as pounds, near enough, or neither', () => {
  assert.deepEqual([epsUnit(9.8e6, 1017e6), epsUnit(1017, 99.2e6), epsUnit(136e6, 174e6), epsUnit(100e6, 1e6), epsUnit(1e6, 15e6)], [100, 1e5, 1, 0.01, null]);
});

const TODAY = '2026-12-22';
// Profit 5,000m, equity 25,000m and an EPS as tagged, for the year to March 2026.
function lines(eps, extra = []) {
  const base = { lei: 'L', filing_url: 'a.zip', filed: '2026-05-14', period_end: '2026-03-31', scale: 1e6, currency: 'GBP' };
  const income = { ...base, statement: 'income', columns: [{ label: '12 months', period_end: '2026-03-31' }] };
  const line = (v) => ({ ...income, line: { concept: CONCEPTS.eps, values: [v], per_share: { currency: 'GBP', values: [v] } } });
  return [{ ...income, line: { concept: CONCEPTS.profit, values: [5000] } }, line(eps), ...extra.map(line),
    { ...base, statement: 'balance', columns: [{ label: 'At', period_end: '2026-03-31' }], line: { concept: CONCEPTS.equityOwners, values: [25000] } }];
}
const count = { shares: 1000e6, exact: true, filed: '2026-11-30', url: 'https://data.fca.org.uk/artefacts/x.html' };
const epsOf = (rows) => rows.filter((r) => r.line.concept === CONCEPTS.eps).map((r) => r.line.per_share.values[0]);
function row(rows, { screen = {}, splits = [], close = 3000, date = '2026-12-21' } = {}) {
  const [r] = compute({ companies: [{ lei: 'L', sector: 'Industrials' }], lines: new Map([['L', rows]]),
    prices: new Map([['L', { latest: { date, close, currency: 'GBX' }, splits }]]),
    screen: () => ({ count, traded: { value: 5e8, currency: 'GBX' }, redeemed: false, today: TODAY, ...screen }) });
  return r;
}

describe('lib/factors.js with a share count', () => {
  it('puts EPS tagged in pence right, keeps the EPS a share of two, and drops one that fits nothing', () => {
    assert.deepEqual(epsOf(checkedLines(lines(500), count).rows), [5]);
    assert.deepEqual(epsOf(checkedLines(lines(5), count).rows), [5]);
    assert.deepEqual(epsOf(checkedLines(lines(5, [30]), count).rows), [5]); // BP: per ADS of 6 shares
    const odd = checkedLines(lines(75), count);
    assert.deepEqual([epsOf(odd.rows), odd.conflict], [[], true]);
    assert.deepEqual(epsOf(checkedLines(lines(75), { ...count, filed: '2023-01-31' }).rows), [75], 'an old count proves nothing');
    assert.deepEqual(epsOf(checkedLines(lines(75), undefined).rows), [75]);
  });

  it('checks continuing EPS against continuing profit (Smiths Group 2026, with a business sold)', () => {
    const [profit, eps] = lines(0);
    const at = (row, line) => ({ ...row, line });
    const share = (concept, v) => at(eps, { concept, values: [v * 100], per_share: { currency: 'GBP', values: [v] } });
    const smiths = (continuing) => [at(profit, { concept: CONCEPTS.profitTotal, values: [1972] }), at(profit, { concept: CONCEPTS.profitContinuing, values: [157] }), share(CONCEPTS.eps, 6.288), share(CONCEPTS.epsContinuing, continuing)];
    const of = (rows, count2 = { ...count, shares: 268977294 }) => { const r = checkedLines(rows, count2); return [r.rows.filter((x) => x.line.per_share).map((x) => x.line.per_share.values[0]), r.conflict]; };
    assert.deepEqual(of(smiths(0.495)), [[6.288, 0.495], false]);
    assert.deepEqual(of(smiths(49.5)), [[6.288, 0.495], false], 'in pence');
    assert.deepEqual(of(smiths(0.495).filter((r) => r.line.concept !== CONCEPTS.profitContinuing)), [[6.288, 0.495], false], 'its own profit untagged: left alone');
  });

  it('allows for a split between the report and the count', () => {
    const splits = [{ date: '2026-08-01', ratio: 10 }];
    assert.deepEqual(epsOf(checkedLines(lines(50), count, splits).rows), [50]); // 100m shares then
  });

  it('values the company on the announced count, with no EPS at all, on today’s side of a split', () => {
    const noEps = lines(5).filter((r) => r.line.concept !== CONCEPTS.eps);
    const r = row(noEps);
    assert.deepEqual([r.metrics.market_value, r.metrics.pb, r.as_of.shares.count, r.eligible, r.issues], [30e9, 1.2, 1000e6, true, []]);
    assert.equal(r.price_gbp, 30);
    assert.deepEqual([r.market_value_gbp, r.score, r.place], [30e9, null, null], 'no score without all four ranks (ADR-051)');
    assert.equal(row(noEps, { splits: [{ date: '2026-12-10', ratio: 2 }], close: 1500 }).metrics.market_value, 30e9);
  });

  it('leaves a count aside when it is inexact, or old and at odds with the accounts', () => {
    const rows = lines(2.5); // 2,000m shares
    assert.equal(row(rows, { screen: { count: { ...count, exact: false } } }).metrics.market_value, 60e9);
    assert.equal(row(rows, { screen: { count: { ...count, filed: '2023-08-31' } } }).metrics.market_value, 60e9);
    assert.equal(row(rows).metrics.market_value, 30e9);
  });

  it('says why a company isn’t fit to rank', () => {
    const issues = (rows, o) => row(rows, o).issues.join('; ');
    assert.match(issues([]), /^No annual report/);
    assert.match(issues(lines(5), { screen: { today: '2027-12-01' } }), /over 18 months old; No share price/);
    assert.match(issues(lines(5), { screen: { redeemed: true } }), /^It has redeemed/);
    assert.equal(issues(lines(5), { screen: { unread: ['balance sheet'] } }), 'The balance sheet in its latest annual report couldn’t be read');
    assert.match(issues(lines(5), { screen: { conflict: true } }), /don’t fit/);
    assert.match(issues(lines(5), { screen: { traded: { value: 2e7, currency: 'GBX' } } }), /^Under £250,000/);
    assert.match(issues(lines(5), { screen: { traded: undefined } }), /^Under £250,000/);
    assert.equal(issues(lines(5), { close: 5 }), 'Market value under £100m');
    assert.match(issues(lines(500), { screen: { count: undefined } }), /no share count to check/); // III without its announcement
    assert.match(issues(lines(5).filter((r) => r.line.concept !== CONCEPTS.eps), { screen: { count: undefined } }), /No market value/);
  });
});

describe('share counts in the database', { skip: process.env.TEST_DATABASE_URL ? false : 'set TEST_DATABASE_URL' }, () => {
  const LEI = '00000000000SHARECNT1';
  const NSM = 'https://data.fca.org.uk/artefacts/';
  const link = (n) => `NSM/RNS/count-${n}.html`;
  let [pool, s, cacheStore, priceStore, statementsStore] = [];
  const clean = async () => {
    for (const t of ['share_counts', 'nsm_filings', 'reported_statements']) await pool.query(`DELETE FROM ${t} WHERE lei = $1`, [LEI]);
    await pool.query("DELETE FROM price_closes WHERE code = 'SCTEST'");
  };
  before(async () => {
    pool = require('../lib/db').getPool();
    [s, cacheStore, priceStore, statementsStore] = ['shareCount', 'cacheStore', 'priceStore', 'statementsStore'].map((m) => require(`../lib/${m}`));
    await Promise.all([s.ensureSchema(), cacheStore.getStates(['-']), priceStore.splitsFor(['-']), statementsStore.ensureSchema()]);
    await clean();
    const filing = (n, filedAt, item = {}) => ({ key: String(n), filedAt, item: { type: 'Total Voting Rights', download_link: link(n), ...item } });
    await cacheStore.write(LEI, [filing(1, '2026-09-01T07:00:00Z'), filing(2, '2026-10-01T07:00:00Z'), filing(3, '2026-11-30T17:00:00Z'), filing(0, '2026-08-01T07:00:00Z'),
      filing(9, '2026-10-20T07:00:00Z', { type: 'Compulsory Acquisition of Shares', headline: 'Third compulsory partial redemption of shares' })],
    { size: 1, oldest: new Date('2020-01-01'), replace: true });
  });
  after(async () => { await clean(); await pool.end(); });

  it('reads the latest announcement, falls back while it isn’t clear, and doesn’t ask twice', async () => {
    const asked = [];
    const run = (pages) => s.readNew([LEI], { cacheStore, fetch: async (url) => {
      asked.push(url.slice(NSM.length));
      if (!pages[url.slice(NSM.length)]) throw new Error('503');
      return Buffer.from(pages[url.slice(NSM.length)]);
    } });
    const clear = `<p>${real.find((r) => r.ticker === 'III').text}</p>`;
    assert.deepEqual(await run({}), { read: 0, unclear: 0, failed: 1 });
    assert.deepEqual(asked, [link(3)], 'an older count doesn’t stand in for one not read yet');
    assert.deepEqual(await run({ [link(3)]: '<p>Unclear</p>', [link(2)]: clear }), { read: 1, unclear: 1, failed: 0 });
    assert.deepEqual(await run({}), { read: 0, unclear: 0, failed: 0 });
    assert.deepEqual((await s.latest([LEI])).get(LEI), { shares: 1017064820, exact: true, filed: '2026-10-01', url: NSM + link(2) });
  });

  it('corrects the saved statement, with a warning that lowers its grade', async () => {
    const columns = [{ label: '12 months to 2026-03-31', period_end: '2026-03-31' }];
    const line = (concept, label, v, per) => ({ concept, label, values: [v], ...(per && { per_share: { currency: 'GBP', values: [v] } }) });
    await statementsStore.saveStatements(LEI, { filing_url: `${NSM}III.zip`, period_end: '2026-03-31', period_type: 'annual', source: 'esef', builder_version: 1, currency: 'GBP', scale: 1e6, warnings: [],
      statements: { income: { title: 'Income statement', columns, lines: [line('ifrs-full:ProfitLoss', 'Profit', 5210), line(CONCEPTS.eps, 'Basic (pence)', 539.4, true)] } } });
    const [saved] = await statementsStore.listStatements([LEI]);
    assert.equal(saved.statements.income.lines[1].per_share.values[0], 5.394);
    assert.match(saved.warnings.join(), /^Income statement: check the size: "Basic \(pence\)" is tagged 100 times too large for the 1,017m shares/);
    assert.notEqual(saved.grade && (saved.grade.grade ?? saved.grade), 1);
  });

  it('finds redemptions and the median value traded', async () => {
    assert.deepEqual([...await cacheStore.redemptions([LEI], '2026-01-01')], [LEI]);
    assert.equal((await cacheStore.redemptions([LEI], '2026-11-01')).size, 0);
    await priceStore.saveCloses([[1, 900], [2, 10], [3, 20], [4, null]].map(([d, volume]) => ({ code: 'SCTEST', date: `2026-12-0${d}`, close: 100, volume, currency: 'GBX' })));
    assert.deepEqual((await priceStore.medianTraded(['SCTEST'], 3)).get('SCTEST'), { value: 1000, currency: 'GBX' });
  });
});
