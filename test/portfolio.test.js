// The portfolio builder, its store and its API (ADR-052).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // before anything loads lib/db
const { RULES, rebalance, quarterOf, nextQuarter, track, ineligible, dividendsOn } = require('../lib/portfolio');

const SECTORS = ['Energy', 'Materials', 'Industrials', 'Utilities', 'Real Estate', 'Health Care', 'Financials', 'Consumer Staples', 'Information Technology', 'Communication Services'];
const lei = (n) => `L${String(n).padStart(3, '0')}`;
// n companies, place 1 to n, spread over the sectors.
const market = (n = 80, over = {}) => Array.from({ length: n }, (_, i) => ({ lei: lei(i + 1), name: `Company ${i + 1}`, ticker: `C${i + 1}`, kind: 'company', sector: SECTORS[i % 10], place: i + 1, score: 100 - i, ranks: {}, issues: [], price_gbp: 1 + (i % 7), as_of: { price: '2026-12-21' }, ...over[i + 1] }));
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
    assert.deepEqual([why(p, 2), why(p, 3), why(p, 4)], ['No longer eligible: Market value under £100m', 'No longer has all four ranks', 'No longer followed']);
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
    assert.deepEqual([ineligible(), ineligible({ issues: ['Thinly traded'] }), ineligible({ issues: [], place: null }), ineligible({ issues: [], place: 90 })], ['No longer followed', 'No longer eligible: Thinly traded', 'No longer has all four ranks', null]);
  });

  it('knows its quarters', () => {
    assert.deepEqual(['2026-12-21', '2027-01-04', '2027-03-31', '2027-04-01'].map((d) => [quarterOf(d), nextQuarter(d)]), [['2026-Q4', '2027-01'], ['2027-Q1', '2027-04'], ['2027-Q1', '2027-04'], ['2027-Q2', '2027-07']]);
  });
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
    await pool.query('DELETE FROM portfolio_rebalances');
    await pool.query('DELETE FROM price_closes WHERE code = ANY($1)', [codes]);
    await pool.query("DELETE FROM price_splits WHERE code IN ('C1', 'C1.LSE')");
    await pool.end();
  });

  it('saves exactly what was shown, once a quarter, and proposes again in the next', async () => {
    const first = await get('?amount=50000');
    assert.deepEqual([first.due, first.saved, first.proposal.quarter, first.proposal.amount, first.next], [true, [], '2026-Q4', 50000, '2027-01']);
    assert.equal((await post({ id: first.proposal.id })).status, 409, 'the id is for another amount');
    assert.equal((await post({ id: first.proposal.id, amount: 5 })).status, 400);
    assert.equal((await fetch(`http://localhost:${PORT}/api/portfolio?amount=x`)).status, 400);
    rows = market(80, { 1: { price_gbp: 1.01 } });
    await mcp.refreshFactors();
    assert.match((await post({ id: first.proposal.id, amount: 50000 })).data.error, /changed since/);
    const { id } = (await get('?amount=50000')).proposal;
    rows[2].ranks = { growth: 71 }; // a rank that isn't shown moves
    await mcp.refreshFactors();
    const both = await Promise.all([post({ id, amount: 50000 }), post({ id, amount: 50000 })]);
    assert.deepEqual(both.map((r) => r.status).sort(), [200, 409], 'two at once save one');
    const now = await get();
    assert.deepEqual([now.due, now.proposal, now.saved.length, now.saved[0].quarter, now.saved[0].holdings.length], [false, null, 1, '2026-Q4', 25]);
    assert.deepEqual(now.saved[0].rules, RULES);

    assert.deepEqual([now.track.from, now.track.gain], ['2026-12-21', -now.saved[0].cost]);
    // The next day: Company 2 up 10% (stored in pence), Company 3 quoted in dollars, the index up 1%.
    const day = (code, date, close, currency = 'GBX') => ({ code, date, close, volume: 1, currency });
    const [two, three] = [2, 3].map((n) => now.saved[0].holdings.find((h) => h.lei === lei(n)));
    await require('../lib/priceStore').saveCloses([
      day(code(2), '2026-12-21', 200), day(code(2), '2026-12-22', 220), day(code(3), '2026-12-22', 5, 'USD'),
      day('GBPUSD.FOREX', '2026-12-22', 1.25, ''), day('FTAL.INDX', '2026-12-21', 4000, ''), day('FTAL.INDX', '2026-12-22', 4040, '')]);
    const { track: t } = await get();
    assert.deepEqual([t.dates, t.index_return], [['2026-12-21', '2026-12-22'], 0.01]);
    assert.deepEqual(t.holdings.filter((h) => h.gain).map((h) => [h.ticker, h.gain]), [['C3', three.shares], ['C2', Math.round(two.shares * 20) / 100]], 'C3: 5 dollars is 4 pounds, from 3');
    rows[4].issues = ['Thinly traded'];
    await mcp.refreshFactors();
    assert.deepEqual((await mcp.digestHoldings()).filter((h) => h.problem), [{ lei: lei(5), name: 'Company 5', problem: 'No longer eligible: Thinly traded' }]);

    // A new quarter: a 2-for-1 split has halved one price, so nothing about that holding has really changed.
    rows = market(80, { 1: { price_gbp: 0.505 } }).map((r) => ({ ...r, as_of: { price: '2027-01-04' } }));
    await mcp.refreshFactors();
    const { proposal } = await get();
    assert.equal(proposal.quarter, '2027-Q1');
    assert.ok(Math.abs(proposal.amount - (50000 - now.saved[0].cost)) < 1, `${proposal.amount}`);
    // (The closes stored above are for the record; the proposal uses the factor table's prices.)
    assert.ok(proposal.turnover < 0.01, 'the same 25 at the same value');
    const reply = await mcp.handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_portfolio', arguments: {} } });
    assert.equal(JSON.parse(reply.result.content[0].text).proposal.id, proposal.id);
  });
});
