// The portfolio builder, its store and its API (ADR-052).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // before anything loads lib/db
const { RULES, MONTHLY, monthly, nextMonth, rebalance, quarterOf, nextQuarter, track, ineligible, dividendsOn } = require('../lib/portfolio');

const SECTORS = ['Energy', 'Materials', 'Industrials', 'Utilities', 'Real Estate', 'Health Care', 'Financials', 'Consumer Staples', 'Information Technology', 'Communication Services'];
const lei = (n) => `L${String(n).padStart(3, '0')}`;
// n companies, place 1 to n, spread over the sectors.
const market = (n = 80, over = {}) => Array.from({ length: n }, (_, i) => ({ lei: lei(i + 1), name: `Company ${i + 1}`, ticker: `C${i + 1}`, kind: 'company', sector: SECTORS[i % 10], place: i + 1, score: 100 - i, ranks: {}, issues: [], price_gbp: 1 + (i % 7), market_value_gbp: 1e9, as_of: { price: '2026-12-21' }, ...over[i + 1] }));
const leis = (p) => p.holdings.map((h) => h.lei);
const why = (p, n) => p.trades.find((t) => t.lei === lei(n)).why;
const held = (...ns) => ns.map((n) => ({ lei: lei(n), name: `Company ${n}`, ticker: `C${n}`, sector: SECTORS[(n - 1) % 10], shares: 1000, price_gbp: 1 + ((n - 1) % 7) }));
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

describe('lib/portfolio.js', () => {
  it('starts with the top 25 in equal parts of whole shares, and the money adds up', () => {
    const p = rebalance({ rows: market(), amount: 50000 });
    assert.deepEqual(leis(p), range(1, 25).map(lei));
    for (const h of p.holdings) assert.ok(Number.isInteger(h.shares) && h.value <= 2000 && h.value > 1970, `${h.lei} ${h.value}`);
    assert.ok(Math.abs(p.bought * 0.0075 - p.cost) < 0.01);
    assert.ok(Math.abs(p.bought + p.cost + p.cash - 50000) < 0.02 && p.cash >= 0 && p.cash < 100);
    assert.deepEqual([p.turnover, p.sold, p.passed], [null, 0, []]);
    assert.equal(rebalance({ rows: market() }).amount, 100000, 'by default');
  });

  it('gives the same answer whatever order the companies come in', () => {
    const now = held(...range(20, 44));
    assert.deepEqual(rebalance({ rows: market().reverse(), held: [...now].reverse() }), rebalance({ rows: market(), held: now }));
  });

  it('takes at most six from a sector, and says who was passed over', () => {
    const p = rebalance({ rows: market(80, Object.fromEntries(range(1, 9).map((n) => [n, { sector: 'Energy' }]))), amount: 50000 });
    assert.equal(p.holdings.filter((h) => h.sector === 'Energy').length, 6);
    assert.deepEqual(p.passed.map((c) => c.place), [7, 8, 9, 11, 21]);
    assert.equal(p.holdings.length, 25);
  });

  it('keeps a holding to number 50, and sells it at 51', () => {
    const p = rebalance({ rows: market(), held: held(...range(1, 23), 50, 51) });
    assert.ok(leis(p).includes(lei(50)) && !leis(p).includes(lei(51)));
    assert.deepEqual([why(p, 51), why(p, 24)], ['Fell to number 51', 'New: number 24']);
    assert.equal(p.holdings.find((h) => h.lei === lei(50)).why, 'Kept: number 50, inside the top 50');
    assert.equal(p.trades[0].side, 'sell', 'sales first');
    assert.ok(p.cash >= 0 && p.turnover > 0 && p.turnover < 0.5);
  });

  it('sells one that becomes ineligible or disappears, at its last price', () => {
    const p = rebalance({ rows: market(80, { 2: { place: null, issues: ['Market value under £100m'] }, 3: { place: null } }).filter((r) => r.lei !== lei(4)), held: held(...range(1, 25)) });
    assert.deepEqual([why(p, 2), why(p, 3), why(p, 4)], ['No longer eligible: Market value under £100m', 'No longer has the ranks it needs', 'No longer followed']);
    assert.equal(p.trades.find((t) => t.lei === lei(4)).value, 4000);
    assert.equal(p.holdings.length, 25);
  });

  it('leaves the rest in cash when too few companies are eligible', () => {
    const p = rebalance({ rows: market(10), amount: 50000 });
    assert.equal(p.holdings.length, 10);
    assert.ok(p.cash > 29000 && p.cash < 31000);
    assert.equal(rebalance({ rows: [], amount: 50000 }).cash, 50000);
  });

  it('says how much is needed when a part won’t buy one share', () => {
    const rows = market(80, { 5: { price_gbp: 90 } });
    const { problem } = rebalance({ rows, amount: 2000 });
    assert.match(problem, /at least £3,000/);
    assert.equal(rebalance({ rows, amount: 3000 }).problem, undefined);
    assert.match(rebalance({ rows: market(), held: held(...range(1, 25)).map((h) => ({ ...h, shares: 1e7 })), amount: 1000 }).problem, /Too little/);
  });

  it('tracks value, costs, splits, money added and each holding, against the index (by hand)', () => {
    const hold = (n, shares, price_gbp) => ({ lei: lei(n), name: `Company ${n}`, ticker: `C${n}`, sector: n === 3 ? 'Energy' : 'Materials', shares, price_gbp });
    const saved = [
      { price_date: '2026-10-01', amount: 1000, cost: 10, cash: 90, holdings: [hold(1, 100, 5), hold(2, 40, 10)] },
      // Company 2 is sold, Company 3 bought, and £100 more put in: worth 1,100 before it.
      { price_date: '2026-10-05', amount: 1200, cost: 12, cash: 88, holdings: [hold(1, 100, 6), hold(3, 50, 10)] },
    ];
    const series = new Map([
      [lei(1), { dates: ['2026-09-30', '2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07'], closes: [4, 5, 5.5, 6, 3.5, 3.6] }], // 2 for 1 on the 6th
      [lei(2), { dates: ['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06'], closes: [10, 9, 10.25, 99] }],
    ]); // Company 3 never trades again
    const index = { dates: ['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06', '2026-10-07'], closes: [4000, 4040, 4080, 4000, 4200] };
    const t = track({ saved, series, splits: new Map([[lei(1), [{ date: '2026-10-06', ratio: 2 }]]]), index });
    assert.deepEqual(t.dates, index.dates);
    // 2 Oct: 90 + 100 x 5.5 + 40 x 9 = 1,000. 5 Oct: 90 + 600 + 410 = 1,100, then 1% costs. 6 Oct: 88 + 200 x 3.5 + 500 = 1,288 from 1,188.
    const at5 = 1100 / 10 * 0.99;
    assert.deepEqual(t.levels, [100, 100, at5, at5 * 1288 / 1188, at5 * 1308 / 1188].map((v) => Math.round(v * 100) / 100));
    assert.deepEqual(t.index, [100, 101, 102, 100, 105]);
    assert.deepEqual([t.value, t.added, t.costs, t.gain, t.index_return], [1308, 100, 22, 208, 0.05]);
    assert.deepEqual(t.holdings.map((h) => [h.ticker, h.gain, h.held]), [['C1', 220, true], ['C2', 10, false], ['C3', 0, true]]);
    assert.deepEqual(t.sectors, [{ sector: 'Materials', gain: 230 }, { sector: 'Energy', gain: 0 }]);
    assert.equal(t.holdings.reduce((n, h) => n + h.gain, 0) - t.costs, t.gain);
  });

  it('counts dividends from the ex-date, on the shares held then, in the value and the level', () => {
    const saved = [{ price_date: '2026-10-01', amount: 1000, cost: 0, cash: 0, holdings: [{ lei: 'A', name: 'A', ticker: 'A', sector: 'Energy', shares: 100, price_gbp: 10 }] }];
    const series = new Map([['A', { dates: ['2026-10-01', '2026-10-02', '2026-10-05', '2026-10-06'], closes: [10, 10, 5, 5] }]]); // 2 for 1 on the 5th
    const dividends = [{ date: '2026-10-01', gbp: 9 }, { date: '2026-10-02', gbp: 0.2 }, { date: '2026-10-06', gbp: 0.1 }, { date: '2026-10-07', gbp: 9 }]; // the first went ex before it was bought, the last hasn't yet
    const splits = [{ date: '2026-10-05', ratio: 2 }];
    const t = track({ saved, series, splits: new Map([['A', splits]]), dividends: new Map([['A', dividends]]), index: { dates: [], closes: [] } });
    assert.deepEqual([t.levels, t.value, t.gain, t.dividends, t.holdings[0].gain], [[100, 102, 102, 104], 1040, 40, 40, 40]);
    assert.equal(dividendsOn(saved[0].holdings[0], { from: '2026-10-01', to: '2026-10-06', splits, dividends }), 40, 'the same money goes into the next rebalance');
  });

  it('has a first day with only the costs, and copes without an index', () => {
    const first = rebalance({ rows: market(), amount: 50000 });
    const t = track({ saved: [{ price_date: '2026-12-21', ...first }], series: new Map(), splits: new Map(), index: { dates: [], closes: [] } });
    assert.deepEqual([t.dates, t.levels, t.index_return, t.gain, t.value], [['2026-12-21'], [100], null, -first.cost, Math.round((50000 - first.cost) * 100) / 100]);
  });

  it('says why a company can’t be held', () => {
    assert.deepEqual([ineligible(), ineligible({ issues: ['Thinly traded'] }), ineligible({ issues: [], place: null }), ineligible({ issues: [], place: 90 })], ['No longer followed', 'No longer eligible: Thinly traded', 'No longer has the ranks it needs', null]);
  });

  it('knows its quarters', () => {
    assert.deepEqual(['2026-12-21', '2027-01-04', '2027-03-31', '2027-04-01'].map((d) => [quarterOf(d), nextQuarter(d)]), [['2026-Q4', '2027-01'], ['2027-Q1', '2027-04'], ['2027-Q1', '2027-04'], ['2027-Q2', '2027-07']]);
  });
});

describe('lib/portfolio.js monthly (ADR-058)', () => {
  // 200 companies: the top tenth is 1 to 20, and 50 is number 100. Ten sectors of a tenth each, so 0% to 20% of the portfolio.
  const scored = (over = {}) => market(200, over).map((r) => ({ ...r, score: r.score === null ? null : over[r.place]?.score ?? Math.round((1 - (r.place - 1) / 199) * 100) }));
  const own = (ns, since = '2026-12-21') => held(...ns).map((h) => ({ ...h, since, shares: Math.floor(4000 / h.price_gbp) }));
  const part = (p, l) => { const h = p.holdings.find((x) => x.lei === l); return h ? h.value / p.amount : 0; };
  const sector = (p, s) => p.sectors.find((x) => x.sector === s).weight;
  const today = '2027-01-04';

  it('buys the top tenth, keeps what scores 50, sells below, and says so', () => {
    const p = monthly({ rows: scored(), held: own([5, 60, 100, 110]), today });
    assert.ok(leis(p).includes(lei(100)) && !leis(p).includes(lei(110)));
    assert.equal(why(p, 110), 'Score 45, below 50');
    assert.deepEqual(p.new_companies, range(1, 21).filter((n) => n !== 5).map(lei), '21 rounds to a score of 90');
    assert.equal(p.holdings.find((h) => h.lei === lei(1)).since, today);
    assert.equal(p.holdings.find((h) => h.lei === lei(60)).since, '2026-12-21');
    assert.ok(Math.abs(p.sold - p.bought - p.cost - p.cash) < 0.05 && p.cash >= 0, 'the money adds up');
  });
  it('sizes by score and by how long it has been held, never above 5%', () => {
    const p = monthly({ rows: scored(), held: [...own(range(1, 30), '2025-01-10'), ...own(range(31, 38))], today, amount: 1e6 });
    assert.ok(Math.abs(part(p, lei(2)) / part(p, lei(38)) - 2 * (0.99 / 0.81) / (13 / 12)) < 0.03, 'double after a year, times the scores');
    assert.ok(monthly({ rows: scored(), today }).holdings.every((h) => h.value <= 5000));
    const few = monthly({ rows: scored().filter((r) => r.place <= 8), today });
    assert.ok(few.cash > 59000, 'eight at 5% each: the rest is cash');
  });
  it('keeps each sector within 10 points of the market, above and below', () => {
    // Energy is 40% of the market and has nothing in the top tenth; Materials is small and fills it.
    const rows = scored().map((r) => ({ ...r, sector: r.place <= 15 ? 'Materials' : r.place % 3 ? 'Industrials' : r.place > 40 ? 'Energy' : 'Industrials', market_value_gbp: 1e9 }));
    const p = monthly({ rows, today });
    for (const s of p.sectors) assert.ok(s.weight <= s.market + 0.1005 && s.weight >= s.market - 0.1005, `${s.sector} ${s.weight} ${s.market}`);
    assert.ok(sector(p, 'Energy') > 0.1);
    assert.match(p.holdings.find((h) => h.sector === 'Energy').why, /^New: score 79, the best left in Energy, to stay within 10 points/);
    assert.deepEqual(p.passed.map((c) => c.sector), Array(7).fill('Materials'), 'eight at 2% fill 17.5%');
  });
  it('leaves holdings alone that are within half a point of their size, and holds 40 at most', () => {
    const first = monthly({ rows: scored(), held: own(range(1, 40)), today });
    assert.equal(first.holdings.length, 40);
    const again = monthly({ rows: scored({ 7: { score: 99 } }), held: first.holdings, cash: first.cash, today: '2027-02-01' });
    assert.deepEqual([again.trades, again.cost, again.cash], [[], 0, first.cash]);
    const full = monthly({ rows: scored(), held: own(range(11, 60)), today });
    assert.equal(full.holdings.length, 40);
    assert.deepEqual([full.new_companies, full.passed.length, full.passed[0].full], [[], 10, true]);
    // One leaves and one comes in: only those two trade.
    const swap = monthly({ rows: scored({ 40: { score: 20 } }), held: first.holdings.filter((h) => h.lei !== lei(3)), cash: first.cash + first.holdings.find((h) => h.lei === lei(3)).value, today: '2027-02-01' });
    assert.deepEqual(swap.trades.map((t) => [t.side, t.lei]), [['sell', lei(40)], ['buy', lei(3)]]);
  });
  it('takes the next company in place of one the owner rejected, and says when there is too little money', () => {
    const p = monthly({ rows: scored(), today, rejected: new Set([lei(1)]) });
    assert.ok(!leis(p).includes(lei(1)) && leis(p).includes(lei(2)));
    assert.match(monthly({ rows: scored(), today, amount: 100 }).problem, /Enter at least £/);
    assert.deepEqual(monthly({ rows: scored().reverse(), held: own(range(20, 44)).reverse(), today }), monthly({ rows: scored(), held: own(range(20, 44)), today }), 'whatever the order');
  });
  it('knows its months', () => assert.deepEqual(['2026-12-21', '2027-01-04'].map(nextMonth), ['2027-01', '2027-02']));
});

describe('lib/portfolioChecks.js', () => {
  const { flagsOf, driversOf } = require('../lib/portfolioChecks');
  const row = (metrics = {}, statement = '2026-09-30') => ({ metrics, as_of: { statement }, metric_ranks: { a: 90, b: 95, c: 10, d: 50 } });
  const texts = (r, x = {}) => flagsOf(r, { today: '2027-01-04', ...x }).map((f) => f.text.split(':')[0]);
  it('points out takeovers, one-off profits, late accounts and odd prices, and nothing else', () => {
    assert.deepEqual(texts(row({ eps_growth: 0.2, earnings_yield: 0.05, market_value: 1000, enterprise_value: 1200, ev_ebit: 12 })), []);
    assert.deepEqual(texts(row({ earnings_yield: 0.2, market_value: 1000, enterprise_value: 1200, ev_ebit: 12 })), ['One-off profit']);
    assert.deepEqual(texts(row({ eps_growth: 1.5 }, '2026-02-28')), ['One-off profit', 'Old accounts']);
    const filings = [{ item: { type: 'Trading Statement' } }, { item: { type: 'Rule 2.9 Announcement', headline: 'Rule 2.9', publication_date: '2026-12-01T07:00:00Z', download_link: 'NSM/RNS/x.html' } }];
    assert.deepEqual(flagsOf(row(), { today: '2027-01-04', filings }), [{ text: 'Takeover: “Rule 2.9”, 1 December 2026', url: 'https://data.fca.org.uk/artefacts/NSM/RNS/x.html' }]);
    const series = { dates: ['2026-08-01', '2026-08-03', '2026-12-01', '2026-12-02', '2026-12-03'], closes: [1, 9, 10, 5, 6.5] };
    assert.deepEqual(flagsOf(row(), { today: '2027-01-04', series, splits: [{ date: '2026-12-02', ratio: 2 }] }).map((f) => f.text), ['Odd price: it rose 30% in a day, 3 December 2026'], 'not a split, nor long ago');
  });
  it('names what lifts and holds back the score', () => assert.deepEqual(driversOf(row()), { best: [['b', 95], ['a', 90], ['d', 50]], worst: ['c', 10] }));
});

describe('the saved portfolio (needs TEST_DATABASE_URL)', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  const PORT = 48193;
  let rows;
  let pool;
  let httpServer;
  let mcp;
  const { eodhdCode } = require('../lib/prices');
  const code = (n) => eodhdCode(`C${n}`);
  const codes = [code(2), code(3), 'GBPUSD.FOREX', 'FTAL.INDX'];
  const get = async (q = '') => (await fetch(`http://localhost:${PORT}/api/portfolio${q}`)).json();
  const post = async (body) => { const r = await fetch(`http://localhost:${PORT}/api/portfolio`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  before(async () => {
    process.env.PORT = String(PORT);
    delete process.env.APP_PASSWORD;
    delete process.env.EODHD_API_KEY; // no request may leave
    // The factor table is what's under test's input, not its subject.
    require('../lib/factors').load = async () => rows;
    require('../lib/market').load = async () => ({ byLei: new Map(), averages: {} });
    require('../lib/factorHistory').update = async () => 0;
    rows = market();
    mcp = require('../lib/mcpServer');
    pool = require('../lib/db').getPool();
    await require('../lib/portfolioStore').list();
    await pool.query('DELETE FROM portfolio_rebalances');
    await pool.query('DELETE FROM price_closes WHERE code = ANY($1)', [codes]).catch(() => {}); // no table yet
    await require('../lib/priceStore').saveSplits([{ code: 'C1.LSE', date: '2026-12-30', ratio: 2 }, { code: 'C1', date: '2026-12-30', ratio: 2 }]);
    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));
    await mcp.refreshFactors();
  });
  after(async () => {
    await new Promise((r) => httpServer.close(r));
    await pool.query('DELETE FROM portfolio_rebalances; DELETE FROM portfolio_checks');
    await pool.query('DELETE FROM price_closes WHERE code = ANY($1)', [codes]);
    await pool.query("DELETE FROM price_splits WHERE code IN ('C1', 'C1.LSE')");
    await pool.end();
  });

  const check = async (body) => { const r = await fetch(`http://localhost:${PORT}/api/portfolio/check`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, data: await r.json() }; };
  const on = (day, over = {}, n = 80) => market(n, over).map((r) => ({ ...r, as_of: { price: day, statement: '2026-09-30' } }));

  it('goes on from the old rules’ portfolio: checks, saves exactly what was shown once a month, and keeps the old rules beside it', async () => {
    const store = require('../lib/portfolioStore');
    await require('../lib/portfolioChecks').decisions(); // makes the table
    await pool.query('DELETE FROM portfolio_checks');
    // Saved under the old rules, like the owner's first: numbers 1 to 25.
    const first = rebalance({ rows: market(), amount: 50000 });
    await store.save({ quarter: '2026-Q4', price_date: '2026-12-21', rules: RULES, result: first });
    const before = await get();
    assert.deepEqual([before.due, before.proposal, before.saved.length, before.old_rules, before.next, before.track.gain], [false, null, 1, null, '2027-01', -first.cost]);

    // The next day: Company 2 up 10% (stored in pence), Company 3 quoted in dollars, the index up 1%.
    const day = (c, date, close, currency = 'GBX') => ({ code: c, date, close, volume: 1, currency });
    const three = first.holdings.find((h) => h.lei === lei(3));
    const two = first.holdings.find((h) => h.lei === lei(2));
    await require('../lib/priceStore').saveCloses([
      day(code(2), '2026-12-21', 200), day(code(2), '2026-12-22', 220), day(code(3), '2026-12-22', 5, 'USD'),
      day('GBPUSD.FOREX', '2026-12-22', 1.25, ''), day('FTAL.INDX', '2026-12-21', 4000, ''), day('FTAL.INDX', '2026-12-22', 4040, '')]);
    const { track: t } = await get();
    assert.deepEqual([t.dates, t.index_return], [['2026-12-21', '2026-12-22'], 0.01]);
    assert.deepEqual(t.holdings.filter((h) => h.gain).map((h) => [h.ticker, h.gain]), [['C3', three.shares], ['C2', Math.round(two.shares * 20) / 100]], 'C3: 5 dollars is 4 pounds, from 3');
    rows[4].issues = ['Thinly traded'];
    await mcp.refreshFactors();
    assert.deepEqual((await mcp.digestHoldings()).filter((h) => h.problem), [{ lei: lei(5), name: 'Company 5', problem: 'No longer eligible: Thinly traded' }]);

    // January. Two companies outside the 25 now have scores in the top tenth, and a 2-for-1 split has halved the first price.
    const january = { 1: { price_gbp: 0.5 }, 30: { place: 4.5, score: 97 }, 31: { place: 5.5, score: 96, metrics: { eps_growth: 3 } } };
    rows = on('2027-01-04', january);
    await mcp.refreshFactors();
    const { proposal, due, rules } = await get();
    assert.deepEqual([due, proposal.quarter, proposal.new_companies, rules], [true, '2027-01', [lei(30), lei(31)], MONTHLY]);
    assert.ok(Math.abs(proposal.amount - (50000 - first.cost)) < 1, `${proposal.amount}: the split changed nothing`);
    assert.equal(proposal.holdings.find((h) => h.lei === lei(4)).since, '2026-12-21');
    assert.match(proposal.checks[lei(31)].flags[0].text, /^One-off profit/);

    assert.match((await post({ id: proposal.id })).data.error, /2 new companies are still to be checked/);
    assert.equal((await check({ lei: lei(30), verdict: 'maybe' })).status, 400);
    assert.match((await check({ lei: lei(31), verdict: 'reject', reason: ' ' })).data.error, /Say why/);
    assert.equal((await check({ lei: lei(60), verdict: 'pass' })).status, 409, 'not in the proposal');
    const passed = (await check({ lei: lei(30), verdict: 'pass', reason: 'Read the results' })).data;
    assert.equal(passed.proposal.id, proposal.id, 'passing one changes nothing else');
    const turned = (await check({ lei: lei(31), verdict: 'reject', reason: 'Sold a factory' })).data;
    assert.deepEqual([turned.proposal.new_companies, turned.rejected], [[lei(30)], [{ lei: lei(31), name: 'Company 31', reason: 'Sold a factory' }]]);
    assert.equal((await check({ lei: lei(31), verdict: null })).data.proposal.id, proposal.id, 'taken back');
    const { id } = (await check({ lei: lei(31), verdict: 'reject', reason: 'Sold a factory' })).data.proposal;

    assert.equal((await post({ id: proposal.id })).status, 409, 'the one with Company 31 in it');
    assert.equal((await post({ id, amount: 5 })).status, 400);
    assert.equal((await fetch(`http://localhost:${PORT}/api/portfolio?amount=x`)).status, 400);
    rows = on('2027-01-04', { ...january, 2: { price_gbp: 2.5 } });
    await mcp.refreshFactors();
    assert.match((await post({ id })).data.error, /changed since/);
    const { proposal: again } = await get();
    rows[2].ranks = { growth: 71 }; // a rank that isn't shown moves
    await mcp.refreshFactors();
    const both = await Promise.all([post({ id: again.id }), post({ id: again.id })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'two at once save one');
    const now = await get();
    assert.deepEqual([now.due, now.proposal, now.next, now.saved.map((p) => p.quarter)], [false, null, '2027-02', ['2027-01', '2026-Q4']]);
    assert.deepEqual([now.saved[0].rules, now.saved[0].checks[lei(30)].reason], [MONTHLY, 'Read the results']);
    assert.deepEqual((await store.list()).map((p) => p.quarter), ['2027-Q1', '2027-01', '2026-Q4'], 'the old rules went on beside it');
    assert.equal((await store.list())[0].holdings.length, 25);
    assert.ok(Number.isFinite(now.old_rules.return) && now.old_rules.value > 0);
    assert.equal(now.track.costs, Math.round((first.cost + now.saved[0].cost) * 100) / 100, 'the old rules’ costs aren’t in it');

    // February: nothing has changed, so nothing trades, and the rejection is remembered.
    rows = on('2027-02-01', { ...january, 2: { price_gbp: 2.5 } });
    await mcp.refreshFactors();
    const { proposal: feb } = await get();
    assert.deepEqual([feb.quarter, feb.new_companies, feb.checks[lei(31)].before.reason, feb.checks[lei(31)].verdict], ['2027-02', [lei(31)], 'Sold a factory', null]);
    await check({ lei: lei(31), verdict: 'reject', reason: 'As before' });
    const quiet = (await get()).proposal;
    assert.deepEqual(quiet.trades, []);
    assert.equal((await post({ id: quiet.id })).status, 200);
    assert.deepEqual((await store.list()).map((p) => p.quarter), ['2027-Q1', '2027-02', '2027-01', '2026-Q4'], 'the old rules only once a quarter');
    const reply = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_portfolio', arguments: {} } });
    assert.equal(JSON.parse(reply.result.content[0].text).saved[0].quarter, '2027-02');

    // March: Company 2, taken over at 300p, is off the list. It is sold at that, not at the 250p of February (ADR-064).
    await require('../lib/priceStore').saveCloses([day(code(2), '2027-02-20', 300)]);
    rows = on('2027-03-01', january).filter((r) => r.lei !== lei(2));
    await mcp.refreshFactors();
    const gone = (await get()).proposal.trades.find((x) => x.lei === lei(2));
    assert.deepEqual([gone.side, gone.price_gbp], ['sell', 3]);
  });
});
