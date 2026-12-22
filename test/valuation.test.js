// Valuation multiples (ADR-042). Figures are from real reports, in millions.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { WANTED, inputs, multiples, quality } = require('../lib/valuation');
const { CONCEPTS, compute, reportsOf } = require('../lib/factors');

const line = (statement, concept, value, label = '', kind = 'line') => ({ statement, concept: concept.includes(':') ? concept : `ifrs-full:${concept}`, value, label, kind });

describe('lib/valuation.js', () => {
  it('reads Greggs: debt and leases printed as negatives, its own depreciation tags', () => {
    const v = inputs([
      line('income', 'ProfitLossFromOperatingActivities', 183.7, 'Operating profit', 'subtotal'),
      line('balance', 'IntangibleAssetsOtherThanGoodwill', 16), line('balance', 'CashAndCashEquivalents', 70.8),
      line('balance', 'LongtermBorrowings', -25), line('balance', 'CurrentLeaseLiabilities', -62.5), line('balance', 'NoncurrentLeaseLiabilities', -387.3),
      line('cashflow', 'AdjustmentsForAmortisationExpense', 4.7), line('cashflow', 'greggsplc:AdjustmentsForDepreciationPropertyPlantAndEquipment', 90.7), line('cashflow', 'greggsplc:AdjustmentsForDepreciationRightOfUseAssets', 65.2),
      line('cashflow', 'CashAndCashEquivalents', 125.3, 'Cash at the start of the year'),
      line('cashflow', 'DividendsPaidClassifiedAsFinancingActivities', -70.3),
    ]);
    assert.deepEqual({ ...v, da: Math.round(v.da * 10) / 10 }, { cash: 70.8, debt: 25, leases: 449.8, minorities: 0, ebit: 183.7, da: 160.6, amortisation: 4.7, dividends: 70.3 });
    const m = multiples(v, 2260);
    assert.equal(m.ev, 2664);
    assert.equal(m.ev_ebit.toFixed(2), '14.50');
    assert.equal(m.ev_ebitda.toFixed(2), '7.74');
    assert.equal(m.ev_ebita.toFixed(2), '14.14');
    assert.deepEqual(Object.keys(multiples(v, 2260, { financial: true })), ['dividend_yield']);
  });

  it('works out quality for Tesco (no total assets printed, liabilities negative), and return on equity alone for a bank (ADR-050)', () => {
    const v = inputs([
      line('income', 'ProfitLossFromOperatingActivities', 2711, 'Operating profit', 'subtotal'),
      line('balance', 'NoncurrentAssets', 30000, '', 'total'), line('balance', 'CurrentAssets', 8000, '', 'total'), line('balance', 'CurrentLiabilities', -14000, '', 'total'),
      line('cashflow', 'CashFlowsFromUsedInOperatingActivities', 2922, '', 'total'),
    ]);
    const of = (x, o) => Object.fromEntries(Object.entries(quality(x, { equity: 11400, earnings: 1626 }, o)).map(([k, n]) => [k, Math.round(n * 1e4) / 1e4]));
    assert.deepEqual(of(v), { return_on_capital: 0.113, cash_return: 0.0769, equity_ratio: 0.3 });
    assert.deepEqual(of(v, { financial: true }), { return_on_equity: 0.1426 });
    assert.deepEqual(of({ ...v, currentLiabilities: undefined }), { cash_return: 0.0769, equity_ratio: 0.3 }, 'left out, not guessed');
    assert.deepEqual(quality(undefined, {}), {});
    const totals = (...list) => inputs(list.map(([s, c, n]) => line(s, c, n, '', 'total')));
    assert.equal(totals(['balance', 'Assets', 275.1], ['balance', 'NoncurrentAssets', 480], ['balance', 'CurrentAssets', 99.5]).assets, 579.5, 'net assets tagged as the total (Johnson Service 2025)');
    const ceres = totals(['balance', 'Assets', 145796], ['cashflow', 'CashFlowsFromUsedInOperatingActivities', -20070]);
    assert.ok(quality(ceres, {}).cash_return < 0, 'a loss bigger than the cash burned is no sign of quality (Ceres Power 2025)');
  });

  it('counts no look-alikes, and leaves a figure out rather than guess', () => {
    const v = inputs([
      line('balance', 'CashAndCashEquivalents', 11, 'Cash and cash equivalents (excluding bank overdrafts)'),
      line('balance', 'LongtermBorrowings', -68), line('balance', 'Borrowings', -68, 'Total borrowings', 'subtotal'), line('balance', 'LongtermBorrowings', -68, 'Repeated in a note'),
      line('balance', 'x:LoansToJointVentures', 50, 'Loans to joint ventures'), line('balance', 'FinanceLeaseReceivables', 9, 'Finance lease receivables'),
      line('balance', 'NoncontrollingInterests', -6), line('balance', 'IntangibleAssetsOtherThanGoodwill', 5),
      line('cashflow', 'x:AmortisationOfFacilityFees', 2, 'Amortisation of facility fees'), line('cashflow', 'AdjustmentsForDepreciationExpense', 30),
      line('cashflow', 'DividendsPaidToNoncontrollingInterestsClassifiedAsFinancingActivities', -4), line('cashflow', 'DividendsPaidToEquityHoldersOfParentClassifiedAsFinancingActivities', -20),
    ]);
    assert.deepEqual(v, { cash: 11, debt: 68, leases: 0, minorities: -6, dividends: 20 }, 'intangibles but no amortisation: no EBITDA');
    assert.equal(multiples({ ...v, ebit: -5 }, 100).ev_ebit, null, 'a loss');
    assert.equal(multiples({ ...v, ebit: 5, cash: 900 }, 100).ev_ebit, null, 'more cash than the company is worth');
  });

  // Rows as the store returns them, for a company with 1,000m shares at 100p.
  const company = (lei, equity, extra = []) => {
    const base = { lei, period_end: '2025-12-31', scale: 1e6, currency: 'GBP', columns: [{ label: 'At 2025-12-31', period_end: '2025-12-31' }] };
    return [
      { ...base, statement: 'income', line: { concept: CONCEPTS.profitTotal, values: [100], kind: 'line' } },
      { ...base, statement: 'income', line: { concept: CONCEPTS.eps, values: [10], per_share: { currency: 'GBP', values: [0.1] } } },
      { ...base, statement: 'balance', line: { concept: CONCEPTS.equity, values: [equity], kind: 'total' } },
      ...extra.map(([statement, concept, value]) => ({ ...base, statement, line: { concept: `ifrs-full:${concept}`, values: [value], kind: 'line' } })),
    ];
  };
  const run = (all) => compute({
    companies: [...all.keys()].map((lei) => ({ lei, sector: 'Industrials' })), lines: all, reports: reportsOf([...all.values()].flat()),
    prices: new Map([...all.keys()].map((lei) => [lei, { latest: { date: '2026-12-18', close: 100, currency: 'GBX' }, splits: [] }])),
  });

  it('scores on P/B alone, lowest best, and leaves negative equity unscored', () => {
    const rows = run(new Map([['A', company('A', 2000)], ['B', company('B', 1000)], ['C', company('C', 500)], ['D', company('D', 250)], ['E', company('E', 125)], ['NEG', company('NEG', -50)]]));
    assert.deepEqual(rows.map((r) => r.metrics.pb), [0.5, 1, 2, 4, 8, null]);
    assert.deepEqual(rows.map((r) => r.ranks.value), [100, 75, 50, 25, 0, undefined]);
    assert.equal(rows[0].metrics.market_value, 1e9);
  });

  it('works out shares from total profit less minorities, and not from an EPS too rounded to trust', () => {
    const minority = (concept, statement, value) => run(new Map([['M', company('M', 1000, [[statement, concept, value]])]]))[0].metrics;
    assert.equal(minority('ProfitLossAttributableToNoncontrollingInterests', 'income', 20).market_value, 8e8);
    assert.equal(minority('NoncontrollingInterests', 'balance', 50).market_value, undefined, 'their share of profit unknown');
    const coarse = company('R', 1000);
    coarse[1].line = { concept: CONCEPTS.eps, values: [0.4, 1.2], per_share: { currency: 'GBP', values: [0.004, 0.012] } };
    assert.equal(run(new Map([['R', coarse]]))[0].metrics.pb, undefined);
  });

  it('ranks the other multiples in a sector for information, lower first', () => {
    const rows = run(new Map([50, 40, 30, 20, 10].map((ebit, i) => [`C${i}`, company(`C${i}`, 1000, [['income', 'ProfitLossFromOperatingActivities', ebit], ['balance', 'CashAndCashEquivalents', 0]])])));
    assert.deepEqual(rows.map((r) => r.metrics.ev_ebit), [20, 25, 33.33, 50, 100]);
    assert.deepEqual(rows.map((r) => r.metric_ranks.ev_ebit), [100, 75, 50, 25, 0]);
    assert.deepEqual(rows.map((r) => r.ranks.value), [50, 50, 50, 50, 50]);
  });
});

describe('statementsStore.valuationLines', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  let store;
  before(() => { process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; store = require('../lib/statementsStore'); });
  after(async () => { const pool = require('../lib/db').getPool(); await pool.query("DELETE FROM reported_statements WHERE lei = 'VALUATIONTEST0000001'"); await pool.end(); });
  it('reads the latest annual ESEF report only, matching tag or label', async () => {
    await store.ensureSchema();
    const { rows: cols } = await require('../lib/db').getPool().query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'reported_statements'");
    const fill = (pe, value) => ({ lei: 'VALUATIONTEST0000001', filing_url: `https://x/${pe}`, period_end: pe, period_type: 'annual', source: 'esef', currency: 'GBP', scale: 1000000, statements: JSON.stringify({ balance: { columns: [{ period_end: pe }], lines: [{ label: 'Bank loans', concept: 'x:Item', values: [value] }, { label: 'Inventories', concept: 'ifrs-full:Inventories', values: [1] }] } }) });
    for (const row of [fill('2024-12-31', 5), fill('2025-12-31', 7)]) {
      for (const c of cols) if (!(c.column_name in row) && c.is_nullable === 'NO' && !c.column_default) row[c.column_name] = /int|numeric/.test(c.data_type) ? 0 : /json/.test(c.data_type) ? '{}' : /time|date/.test(c.data_type) ? '2026-01-01' : '';
      const keys = Object.keys(row);
      await require('../lib/db').getPool().query(`INSERT INTO reported_statements (${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(row));
    }
    const got = await store.valuationLines(['VALUATIONTEST0000001'], WANTED);
    assert.deepEqual(got.map((r) => [r.period_end, r.scale, r.statement, r.line.label, r.line.values[0]]), [['2025-12-31', 1000000, 'balance', 'Bank loans', 7]]);
  });
});
