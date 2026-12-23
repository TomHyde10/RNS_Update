// Factors (ADR-037): metrics from statements and prices, and ranks.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { CONCEPTS, compute, convert, adjustedReturn, percentiles, columnFor, yearTable, reportsOf, unreadOf } = require('../lib/factors');
const { WANTED } = require('../lib/valuation');
const FOUND = { earnings_yield: 325, book_yield: 300, cash_yield: 300, dividend_yield: 270, ebitda_yield: 157, return_on_capital: 270 };

// The rows statementsStore.factorLines() would return for one report.
function linesOf(lei, built) {
  const wanted = new Set(Object.values(CONCEPTS));
  return Object.entries(built.statements).flatMap(([statement, s]) => s.lines
    .filter((line) => wanted.has(line.concept))
    .map((line) => ({ lei, period_end: built.period_end, scale: built.scale, currency: built.currency, statement, columns: s.columns, line })));
}
const readings = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'statements.json.gz'))));
const tesco = readings.find((r) => r.lei === '2138002P5RNKC5W2JZ46' && r.period_end === '2025-02-22');

// A one-statement company: EPS this year and last, in `currency` per share.
function simple(lei, { eps, prevEps, revenue = 100, prevRevenue = 90, currency = 'GBP', pe = '2025-12-31', prevPe = '2024-12-31' }) {
  const columns = [{ label: `12 months to ${pe}`, period_end: pe }, { label: `12 months to ${prevPe}`, period_end: prevPe }];
  const base = { lei, period_end: pe, scale: 1000000, currency, statement: 'income', columns };
  return [
    { ...base, line: { concept: CONCEPTS.revenue, values: [revenue, prevRevenue] } },
    { ...base, line: { concept: CONCEPTS.eps, values: [eps * 100, prevEps * 100], per_share: { currency, values: [eps, prevEps] } } },
  ];
}
const price = (close, currency = 'GBX', date = '2026-12-18') => ({ latest: { date, close, currency }, splits: [] });

describe('lib/factors.js metrics', () => {
  it('reads Tesco: continuing EPS from the tagged pounds, not the printed pence; book value from implied shares', () => {
    const [r] = compute({
      companies: [{ lei: 'TESCO', sector: 'Consumer Staples' }],
      lines: new Map([['TESCO', linesOf('TESCO', tesco)]]),
      prices: new Map([['TESCO', price(400)]]),
    });
    assert.equal(r.as_of.statement, '2025-02-22');
    assert.equal(r.metrics.eps, 0.2341); // continuing; 23.79p in total
    assert.equal(r.metrics.earnings_yield, 0.0585); // 0.2341 / 4.00
    assert.equal(r.metrics.pe, 17.09);
    assert.equal(r.metrics.eps_growth, -0.056); // continuing 23.41p against 24.80p (total 16.74p fell with the Tesco Bank sale)
    assert.equal(r.metrics.revenue_growth, 0.0254); // 69,916m against 68,187m
    // 1,626m profit / total EPS 0.2379 = 6.83bn shares; 11,666m equity -> 170.7p a share; / 400p
    assert.equal(r.metrics.book_yield, 0.4267);
  });

  it('uses continuing EPS where tagged (Unilever 2025, with the ice-cream demerger), implied shares from total EPS', () => {
    const columns = [{ label: '12 months to 2025-12-31', period_end: '2025-12-31' }, { label: '12 months to 2024-12-31', period_end: '2024-12-31' }];
    const base = { lei: 'ULVR', period_end: '2025-12-31', scale: 1000000, currency: 'EUR', statement: 'income', columns };
    const lines = [
      { ...base, line: { concept: CONCEPTS.profit, values: [9469, 5744] } },
      { ...base, line: { concept: CONCEPTS.eps, values: [4.33, 2.59], per_share: { currency: 'EUR', values: [4.33, 2.59] } } },
      { ...base, line: { concept: CONCEPTS.epsContinuing, values: [2.6, 2.45], per_share: { currency: 'EUR', values: [2.6, 2.45] } } },
      { ...base, statement: 'balance', columns: [{ label: 'At 2025-12-31', period_end: '2025-12-31' }], line: { concept: CONCEPTS.equityOwners, values: [15530] } },
    ];
    const [r] = compute({ companies: [{ lei: 'ULVR', sector: 'Consumer Staples' }], lines: new Map([['ULVR', lines]]), prices: new Map([['ULVR', price(4500)]]), fx: { GBP: 1, EUR: 1.2 } });
    assert.equal(r.metrics.eps, 2.6);
    assert.equal(r.metrics.pe, 20.77); // £45 x 1.2 = €54 / €2.60, not 12.5x on €4.33
    assert.equal(r.metrics.eps_growth, 0.0612); // 2.60 against 2.45, not +67%
    // 9,469m / €4.33 = 2,187m shares; €15,530m -> €7.10 a share; / €54
    assert.equal(r.metrics.book_yield, 0.1315);
  });

  it('converts a pence price to a USD reporter\'s currency', () => {
    const [r] = compute({
      companies: [{ lei: 'USD1', sector: 'Energy' }],
      lines: new Map([['USD1', simple('USD1', { eps: 2, prevEps: 1.6, currency: 'USD' })]]),
      prices: new Map([['USD1', price(1600)]]),
      fx: { GBP: 1, USD: 1.25 },
    });
    assert.equal(r.metrics.earnings_yield, 0.1); // $2 / (£16 x 1.25)
    assert.equal(r.metrics.eps_growth, 0.25);
  });

  it('leaves value blank without an exchange rate, and P/E and growth blank on a loss or from a loss', () => {
    const rows = compute({
      companies: [{ lei: 'EUR1', sector: 'Industrials' }, { lei: 'LOSS', sector: 'Industrials' }],
      lines: new Map([['EUR1', simple('EUR1', { eps: 1, prevEps: 1, currency: 'EUR' })], ['LOSS', simple('LOSS', { eps: -0.1, prevEps: -0.2 })]]),
      prices: new Map([['EUR1', price(500)], ['LOSS', price(200)]]),
    });
    assert.equal(rows[0].metrics.earnings_yield, undefined);
    assert.equal(rows[1].metrics.earnings_yield, -0.05);
    assert.equal(rows[1].metrics.pe, null);
    assert.equal(rows[1].metrics.eps_growth, undefined);
  });

  it('adjusts momentum for a split inside the window, and skips the last month in 12-1', () => {
    const p = {
      latest: { date: '2026-12-18', close: 60, currency: 'GBX' },
      m1: { date: '2026-11-18', close: 55 }, m6: { date: '2026-06-18', close: 50 }, m12: { date: '2025-12-18', close: 100 },
      splits: [{ date: '2026-06-01', ratio: 2 }],
    };
    const [r] = compute({ companies: [{ lei: 'S', sector: 'Materials' }], prices: new Map([['S', p]]) });
    assert.equal(r.metrics.return_12_1, 0.1); // 55 x 2 / 100
    assert.equal(r.metrics.return_6m, 0.2); // after the split: 60 / 50
    // 5p a share before the split and 2p on each of the two after it; one gone ex in the last month isn't in 12-1.
    const dividends = [{ date: '2026-03-02', amount: 5 }, { date: '2026-09-01', amount: 2 }, { date: '2026-12-03', amount: 1 }, { date: '2027-02-01', amount: 9 }];
    const [d] = compute({ companies: [{ lei: 'S' }], prices: new Map([['S', { ...p, dividends }]]) });
    assert.deepEqual([d.metrics.return_12_1, d.metrics.return_6m], [0.19, 0.26]);
  });

  it('restates EPS for a split after the report was published, not for one the report already reflects', () => {
    // AEP Plantations: 10-for-1 on 2026-06-25, 2025 report filed in April; 1,520p became about 150p.
    const lines = (filed) => simple('AEP', { eps: 2, prevEps: 1.6 }).concat(
      { lei: 'AEP', period_end: '2025-12-31', scale: 1, currency: 'GBP', statement: 'income', columns: [{ period_end: '2025-12-31' }], line: { concept: CONCEPTS.profit, values: [200] } },
      { lei: 'AEP', period_end: '2025-12-31', scale: 1, currency: 'GBP', statement: 'balance', columns: [{ period_end: '2025-12-31' }], line: { concept: CONCEPTS.equityOwners, values: [1000] } },
    ).map((r) => ({ ...r, filed }));
    const run = (filed) => compute({ companies: [{ lei: 'AEP' }], lines: new Map([['AEP', lines(filed)]]), prices: new Map([['AEP', { ...price(160), splits: [{ date: '2026-06-25', ratio: 10 }] }]]) })[0].metrics;
    const m = run('2026-04-20');
    assert.equal(m.eps, 0.2);
    assert.equal(m.pe, 8); // £1.60 / 20p, not 0.8
    assert.equal(m.book_yield, 0.625); // 1,000 shares now: £1 each / £1.60
    assert.equal(m.eps_growth, 0.25, 'both years in one report: growth unchanged');
    assert.equal(run('2026-07-10').eps, 2, 'published after the split: already restated');
    assert.equal(run(undefined).pe, 8, 'publication date unknown: the period end');
  });

  it('compares EPS across a split between two reports', () => {
    const older = simple('S', { eps: 1, prevEps: 0.8, pe: '2024-12-31', prevPe: '2023-12-31' }).map((r) => ({ ...r, filed: '2025-03-01' }));
    const newer = simple('S', { eps: 0.6, prevEps: 0.5 }).map((r) => ({ ...r, filed: '2026-03-01' }));
    const [r] = compute({ companies: [{ lei: 'S' }], lines: new Map([['S', [...older, ...newer]]]), prices: new Map([['S', { ...price(900), splits: [{ date: '2025-06-01', ratio: 2 }] }]]) });
    assert.equal(r.metrics.eps_growth, 0.2);
  });

  it('keeps the results reaction it is given (already net of the market)', () => {
    const [r] = compute({ companies: [{ lei: 'R' }], prices: new Map([['R', { ...price(100), reaction: { value: 0.031 } }]]) });
    assert.equal(r.metrics.results_reaction, 0.031);
  });
});

describe('lib/factors.js ranks', () => {
  // Six-month return and results move per company; the measures no company has are left out.
  const of = (moves) => {
    const companies = Object.keys(moves).map((lei, i) => ({ lei, sector: i % 2 ? 'Utilities' : 'Industrials' }));
    const prices = new Map(companies.map(({ lei }) => [lei, { latest: { date: '2026-12-18', close: 100 * (1 + moves[lei][0]), currency: 'GBX' }, m6: { date: '2026-06-18', close: 100 }, splits: [], reaction: moves[lei][1] === undefined ? undefined : { value: moves[lei][1] } }]));
    return Object.fromEntries(compute({ companies, prices }).map((r) => [r.lei, r]));
  };
  it('ranks against every company whatever its sector, and spreads each score from 0 to 100', () => {
    const rows = of({ A: [0.1, 0.03], B: [0.2, 0.01], C: [0.3, 0.02], D: [0.4, 0.04], E: [0.5, 0.05] });
    assert.deepEqual(Object.values(rows).map((r) => r.metric_ranks.return_6m), [0, 25, 50, 75, 100]);
    // Averages 25, 12.5, 37.5, 75, 100, ranked again.
    assert.deepEqual(Object.values(rows).map((r) => r.ranks.momentum), [25, 0, 50, 75, 100]);
    assert.equal(rows.A.ranks.value, undefined, 'no measures, no score');
  });
  it('gives no momentum score on one measure alone', () => {
    const rows = of({ A: [0.1, 0.03], B: [0.2] });
    assert.deepEqual([rows.A.ranks.momentum, rows.B.ranks.momentum, rows.B.metric_ranks.return_6m], [50, undefined, 100]);
  });

  it('gives no accruals score on directors’ dealings alone (ADR-060)', () => {
    const lines = new Map([['A', [{ lei: 'A', filing_url: 'u', period_end: '2026-06-30', statement: 'balance', columns: [{ period_end: '2026-06-30' }], currency: 'GBP', scale: 1e6, line: { concept: 'ifrs-full:Equity', label: 'Equity', values: [100] } }]]]);
    const [r] = compute({ companies: [{ lei: 'A', sector: 'Financials' }], lines, prices: new Map([['A', { latest: { date: '2026-12-18', close: 100, currency: 'GBX' }, splits: [] }]]), screen: () => ({ count: { shares: 1e9, exact: true, filed: '2026-12-01' }, bought: 1000, today: '2026-12-18' }) });
    assert.deepEqual([r.metric_ranks.director_buying !== undefined, r.ranks.accruals], [true, undefined]);
  });

  it('averages ties', () => {
    const p = percentiles([{ key: 'a', v: 1 }, { key: 'b', v: 1 }, { key: 'c', v: 2 }]);
    assert.deepEqual([...p.values()], [25, 25, 100]);
  });
});

describe('lib/factors.js helpers', () => {
  it('converts GBX, and through GBP between currencies', () => {
    const fx = { GBP: 1, USD: 1.25, EUR: 1.2 };
    assert.equal(convert(250, 'GBX', 'GBP', fx), 2.5);
    assert.equal(convert(10, 'USD', 'GBP', fx), 8);
    assert.equal(convert(12, 'EUR', 'USD', fx), 12.5);
    assert.equal(convert(1, 'JPY', 'GBP', fx), null);
    assert.deepEqual([convert(2, 'GBP', 'GBX', fx), convert(1.25, 'USD', 'GBX', fx), convert(1, 'JPY', 'GBX', fx)], [200, 100, null]);
  });

  it('picks the plain column for a period, else its only column', () => {
    assert.equal(columnFor([{ label: '2025 · Before', period_end: '2025' }, { label: '2025', period_end: '2025' }], '2025'), 1);
    assert.equal(columnFor([{ label: '2025 · Total', period_end: '2025' }], '2025'), 0);
    assert.equal(columnFor([{ label: 'a · x', period_end: '2025' }, { label: 'b · y', period_end: '2025' }], '2025'), -1);
    const both = [{ label: '12 months to 2025', period_start: '2024', period_end: '2025' }, { label: 'At 2025', period_start: null, period_end: '2025' }];
    assert.deepEqual([columnFor(both, '2025', 'balance'), columnFor(both, '2025', 'income')], [1, 0]);
  });

  // One report: `income` and `balance` as [concept, [this year, last year]], EPS as pounds.
  const report = (end, { start, prevStart, income = [], balance = [], currency = 'GBP' }) => {
    const prev = `${Number(end.slice(0, 4)) - 1}${end.slice(4)}`;
    const row = (statement, starts) => ([concept, values]) => ({ filing_url: end, period_end: end, scale: 1, currency, statement,
      columns: [end, prev].map((period_end, i) => ({ label: period_end, period_end, period_start: starts[i] })),
      line: { concept: CONCEPTS[concept], values, ...(concept === 'eps' ? { values: values.map((v) => v * 100), per_share: { currency, values } } : {}) } });
    return [...income.map(row('income', [start, prevStart])), ...balance.map(row('balance', []))];
  };
  const one = (lines, close = 100) => compute({ companies: [{ lei: 'X' }], lines: new Map([['X', lines]]), prices: new Map([['X', price(close)]]), fx: { GBP: 1, USD: 1.25 } })[0].metrics;

  it('counts a 15- or 16-month period at its rate for a year, but not a wrong start date (ADR-065)', () => {
    const income = [['revenue', [120, 160]], ['eps', [0.15, 0.1]]];
    const ncc = one(report('2025-09-30', { start: '2024-10-01', prevStart: '2023-06-01', income }));
    assert.equal(ncc.revenue_growth, 0, '120 in 12 months against 160 in 16');
    assert.equal(one(report('2026-03-31', { start: '2025-01-01', prevStart: '2024-01-01', income })).eps, 0.12);
    assert.equal(one(report('2025-12-31', { start: '2024-01-01', prevStart: '2024-01-01', income })).eps, 0.15, '24 months');
    assert.equal(one(report('2025-12-31', { start: '2024-12-01', prevStart: '2024-01-01', income })).eps, 0.15, '13 months');
  });

  it('reads equity printed as a negative with the liabilities, but keeps a real deficit (ADR-065)', () => {
    const with_ = (total) => one(report('2025-12-31', { income: [['profit', [10, 10]], ['eps', [0.1, 0.1]]], balance: [['equity', [-50, -40]], ['equityAndLiabilities', [total, total]]] }));
    assert.equal(with_(-300).book_yield, 0.5);
    assert.deepEqual([with_(300).pb, with_(300).book_yield], [null, undefined]);
  });

  it('has no market value from an average share count in a year of big share issues (ADR-065)', () => {
    const with_ = (capital) => one(report('2025-12-31', { income: [['profit', [10, 10]], ['eps', [0.1, 0.1]]], balance: [['capital', capital]] })).market_value;
    assert.deepEqual([with_([24, 7]), with_([11, 10])], [undefined, 100]);
  });

  it('compares no earnings or revenue across a change of currency (ADR-065)', () => {
    const income = (v) => [['revenue', [v, v]], ['eps', [v, v]]];
    const lines = (currency) => [...report('2025-12-31', { income: income(2), currency: 'USD' }), ...report('2022-12-31', { income: income(1), currency })];
    assert.equal(one(lines('GBP')).eps_growth_3y, undefined);
    assert.equal(one(lines('USD')).eps_growth_3y, 0.2599);
  });

  it('takes an announced count over a year old only where the accounts bear it out (ADR-066)', () => {
    const with_ = (shares) => compute({
      companies: [{ lei: 'A', sector: 'Industrials' }], lines: new Map([['A', report('2025-12-31', { income: [['profit', [10, 10]], ['eps', [0.1, 0.1]]] })]]), prices: new Map([['A', price(100)]]),
      screen: () => ({ count: { shares, exact: true, filed: '2023-07-26', url: 'u' }, traded: 1e9, today: '2026-12-19' }),
    })[0].metrics.market_value;
    assert.deepEqual([with_(95), with_(75)], [95, 100]);
  });

  it('returns null for a return with no earlier close', () => {
    assert.equal(adjustedReturn(null, { date: '2026-01-01', close: 1 }, []), null);
  });
});

describe('lib/factors.js yearTable (ADR-038)', () => {
  it('reads Tesco: group lines, not the discontinued one in the cash flow, each with its prior year', () => {
    const [y] = yearTable([tesco]);
    assert.equal(y.period_end, '2025-02-22');
    assert.deepEqual([y.revenue, y.operating_profit, y.operating_cash_flow, y.dividends].map((v) => v / 1e6), [69916, 2711, 2922, 864]);
    assert.deepEqual([y.was.revenue, y.was.operating_profit, y.was.operating_cash_flow, y.was.dividends].map((v) => v / 1e6), [68187, 2821, 3839, 778]);
    assert.deepEqual([y.eps, y.was.eps, y.eps_currency], [0.2341, 0.248, 'GBP'], 'continuing');
  });

  it('leaves missing lines out, restates EPS for a split, and reads a company\'s own dividend tag', () => {
    const columns = [{ period_end: '2025-12-31' }, { period_end: '2024-12-31' }];
    const row = (over) => ({ period_type: 'annual', period_end: '2025-12-31', currency: 'GBP', scale: 1000, filed: '2026-03-01',
      statements: {
        income: { columns, lines: [{ concept: CONCEPTS.eps, values: [200, -100], per_share: { currency: 'GBP', values: [2, -1] } }] },
        cashflow: { columns, lines: [{ concept: 'ifrs-full:DividendsPaidToNoncontrollingInterests', values: [-1, -1] }, { concept: 'x:DividendsPaidOnOrdinarySharesClassifiedAsFinancingActivities', values: [-5, null] }] },
      }, ...over });
    const [y] = yearTable([row()], [{ date: '2026-06-25', ratio: 10 }]);
    assert.deepEqual(y, { period_end: '2025-12-31', currency: 'GBP', eps_currency: 'GBP', eps: 0.2, dividends: 5000, was: { eps: -0.1, dividends: null } });
    assert.deepEqual(yearTable([row({ period_type: 'half-year' }), row({ statements: {} })]), []);
  });
});

describe('lib/factors.js cautions (ADR-066)', () => {
  const columns = [{ period_end: '2025-12-31', period_start: '2025-01-01' }, { period_end: '2024-12-31', period_start: '2024-01-01' }];
  // Ten million profit, 10p EPS: 100m shares at £1.
  const company = ({ equity = 60, liabilities = 40, da = 5, dividends = -5, start = '2025-01-01', close = 100, paid = [['2024-06-01', 5], ['2025-06-01', 5]], first = '2022-06-01', splits = [], count, doubtful, row = false } = {}) => {
    const cols = [{ ...columns[0], period_start: start }, columns[1]];
    const of = (statement, concept, v, extra) => ({ lei: 'X', filing_url: 'u', period_end: '2025-12-31', scale: 1e6, currency: 'GBP', statement, columns: statement === 'balance' ? columns.map(({ period_end }) => ({ period_end })) : cols, line: { kind: 'line', concept, label: '', values: [v, v], ...extra } });
    const lines = [of('income', CONCEPTS.revenue, 80), of('income', CONCEPTS.profit, 10), of('income', CONCEPTS.eps, 10, { per_share: { currency: 'GBP', values: [0.1, 0.1] } }), of('balance', CONCEPTS.equity, equity)];
    const inputs = [of('balance', 'ifrs-full:Assets', 100), of('balance', 'ifrs-full:Liabilities', liabilities), of('cashflow', 'ifrs-full:AdjustmentsForDepreciationAndAmortisationExpense', da), ...(dividends ? [of('cashflow', 'ifrs-full:DividendsPaidClassifiedAsFinancingActivities', dividends)] : [])];
    const [r] = compute({
      companies: [{ lei: 'X', sector: 'Industrials' }], lines: new Map([['X', lines]]), reports: reportsOf(inputs),
      prices: new Map([['X', { ...price(close), splits, dividends: (paid.length && first ? [[first, 5], ...paid] : paid).map(([date, amount]) => ({ date, amount })) }]]),
      screen: () => ({ doubtful, count: count && { shares: count, exact: true, filed: '2026-12-01', url: 'u' }, traded: 1e9, today: '2026-12-19' }),
    });
    return row ? r : r.cautions;
  };
  it('says nothing about figures that agree, and names each kind that doesn’t', () => {
    assert.deepEqual(company(), []);
    assert.match(company({ equity: -60 })[0], /equity isn’t/);
    assert.match(company({ da: 50 })[0], /depreciation is over half/);
    assert.match(company({ start: '2024-10-01' })[0], /cover 15 months/);
    assert.match(company({ count: 200e6, paid: [] })[0], /many more shares/);
    assert.match(company({ dividends: -11 })[0], /dividends in its accounts/, 'Barclays: coupons in with the dividends');
    assert.match(company({ dividends: 0 })[0], /dividends in its accounts/, 'no line found for a dividend that was paid');
    assert.deepEqual(company({ paid: [] }), [], 'no price data on dividends: nothing to hold it against');
    assert.deepEqual(company({ dividends: -10, paid: [['2025-06-01', 5], ['2025-12-03', 5]] }), [], 'IAG: ex-dividend days before it is paid');
    assert.match(company({ doubtful: [{ period_end: '2025-12-31', disagrees: true }] })[0], /disagrees with the company’s other reports/);
    assert.match(company({ doubtful: [{ period_end: '2025-12-31', once: true }] })[0], /read only once/);
    assert.deepEqual(company({ doubtful: [{ period_end: '2022-12-31', once: true, disagrees: true }] }), [], 'an old report isn’t behind today’s figures');
  });

  it('takes the dividends from the price data where the accounts’ can’t be right (ADR-067)', () => {
    const { metrics } = company({ row: true, dividends: -11, paid: [['2024-06-01', 4], ['2025-06-01', 5]] });
    assert.deepEqual([metrics.dividend_yield, metrics.dividend_growth], [0.05, 0.25]);
    assert.equal(company({ row: true }).metrics.dividend_yield, 0.05);
    assert.equal(company({ row: true, dividends: -6 }).metrics.dividend_yield, 0.06, 'near enough: the accounts’ own');
    // A past month, ten for one since: its price and dividends are both of the old shares.
    assert.deepEqual(company({ splits: [{ date: '2027-02-01', ratio: 10 }] }), []);
    assert.equal(company({ row: true, dividends: -11, splits: [{ date: '2027-02-01', ratio: 10 }] }).metrics.dividend_yield, 0.05);
    // The price data starts in the middle of the year: its sum isn't the year's.
    assert.deepEqual(company({ dividends: -5, paid: [['2025-09-01', 1]], first: null }), []);
    const partBefore = company({ row: true, dividends: -11, paid: [['2024-09-01', 1], ['2025-06-01', 5]], first: null }).metrics;
    assert.deepEqual([partBefore.dividend_yield, partBefore.dividend_growth], [0.05, undefined]);
    // Twice the shares since the accounts: what each was paid still holds.
    assert.equal(company({ row: true, count: 200e6 }).metrics.dividend_yield, 0.05);
  });

  it('counts a balance sheet as read only when its equity is', () => {
    const row = (statement, concept, period_end = '2025-12-31') => ({ statement, period_end, line: { concept } });
    const income = row('income', CONCEPTS.eps);
    assert.deepEqual(unreadOf([income, row('balance', CONCEPTS.capital), row('balance', CONCEPTS.equityAndLiabilities), row('balance', CONCEPTS.equity, '2024-12-31')]), ['balance sheet']);
    assert.deepEqual(unreadOf([income, row('balance', CONCEPTS.equityOwners)]), []);
    assert.deepEqual(unreadOf([row('balance', CONCEPTS.equity)]), ['income statement']);
  });

  it('says when a figure is far beyond nearly all the others', () => {
    const companies = Array.from({ length: 60 }, (_, i) => ({ lei: `C${i}`, sector: 'Industrials' }));
    const rows = compute({ companies, lines: new Map(companies.map((c, i) => [c.lei, simple(c.lei, { eps: i ? 0.1 : 3, prevEps: 0.1 })])), prices: new Map(companies.map((c) => [c.lei, price(100)])) });
    assert.deepEqual(rows.filter((r) => r.cautions.length).map((r) => [r.lei, r.cautions]), [['C0', ['Its earnings yield is far beyond nearly every other company’s']]]);
  });

  // The net for a change to the calculations: every saved report goes through it, and one that starts misreading a kind of line shows here.
  it('finds the accounts of nearly every saved company in agreement', () => {
    const newest = new Map();
    const annual = readings.filter((r) => r.period_type === 'annual').sort((a, b) => (a.period_end < b.period_end ? 1 : -1));
    for (const r of annual) if (!newest.has(r.lei)) newest.set(r.lei, r);
    const rowsOf = (r) => Object.entries(r.statements).flatMap(([statement, s]) => ((s && s.lines) || []).map((line) => ({ lei: r.lei, filing_url: r.filing_url, period_end: r.period_end, scale: r.scale, currency: r.currency, statement, columns: s.columns, line })));
    const wanted = new RegExp(WANTED, 'i');
    const companies = [...newest.keys()].map((lei) => ({ lei, sector: 'Industrials' }));
    const rows = compute({
      companies,
      lines: new Map([...newest].map(([lei, r]) => [lei, linesOf(lei, r)])),
      reports: reportsOf([...newest.values()].flatMap(rowsOf).filter((r) => wanted.test(`${r.line.concept || ''} ${r.line.label || ''}`))),
      prices: new Map(companies.map((c) => [c.lei, price(100)])),
      fx: { GBP: 1, USD: 1.3, EUR: 1.15 },
    });
    const count = (text) => rows.filter((r) => r.cautions.some((c) => c.includes(text))).length;
    assert.ok(rows.length > 300, `${rows.length} companies`);
    assert.equal(count('equity isn’t'), 0);
    assert.ok(count('depreciation is over half') <= 5, `depreciation: ${count('depreciation is over half')}`);
    assert.ok(count('accounts cover') <= 5, `periods: ${count('accounts cover')}`);
    // Each input still found in as many reports as when this was written, less a few.
    const have = (k) => rows.filter((r) => r.metrics[k] !== undefined).length;
    const found = Object.fromEntries(['earnings_yield', 'book_yield', 'cash_yield', 'dividend_yield', 'ebitda_yield', 'return_on_capital'].map((k) => [k, have(k)]));
    assert.deepEqual(Object.entries(found).filter(([k, n]) => n < FOUND[k]), [], JSON.stringify(found));
  });
});
