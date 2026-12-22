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
    assert.equal(m.ebitda_yield.toFixed(4), '0.1292');
    assert.deepEqual(Object.keys(multiples(v, 2260, { financial: true })), ['dividend_yield']);
    assert.deepEqual(multiples({ operatingCash: 226 }, 2260), { cash_yield: 0.1, pcf: 10 });
    assert.equal(multiples({ operatingCash: -226 }, 2260).pcf, null);
    assert.ok(multiples({ ...v, ebit: -500 }, 2260).ebitda_yield < 0, 'a loss ranks last, and has no multiple');
  });

  it('leaves out costs before depreciation, and reads a dividend line shared with minorities (ADR-065)', () => {
    const qq = [line('income', 'x:OtherOperatingCostsExcludingDepreciationAndAmortisation', -1662.8, 'Operating costs excluding depreciation and amortisation'), line('income', 'DepreciationExpense', -77.1), line('income', 'AmortisationExpense', -43)];
    assert.equal(inputs(qq).da.toFixed(1), '120.1');
    assert.equal(inputs([line('cashflow', 'x:AmortisationExcludingSoftware', 151.5, 'Amortisation excluding software'), line('cashflow', 'DepreciationExpense', 10)]).da, 161.5);
    const hsbc = line('cashflow', 'DividendsPaidClassifiedAsFinancingActivities', -13482, 'Dividends paid to shareholders of the parent company and non-controlling interests');
    assert.equal(inputs([hsbc]).dividends, 13482);
    assert.equal(inputs([line('cashflow', 'x:DividendsPaidToShareholders', -9, 'Dividends paid to shareholders'), hsbc]).dividends, 9);
    assert.equal(inputs([line('cashflow', 'DividendsPaidToNoncontrollingInterestsClassifiedAsFinancingActivities', -3, 'Dividends paid to non-controlling interests')]).dividends, undefined);
  });

  it('works out returns, growth and accruals for Tesco (no total assets printed, liabilities negative), a bank and a property company (ADR-057)', () => {
    const v = { ...inputs([
      line('income', 'ProfitLossFromOperatingActivities', 2711, 'Operating profit', 'subtotal'),
      line('balance', 'NoncurrentAssets', 30000, '', 'total'), line('balance', 'CurrentAssets', 8000, '', 'total'), line('balance', 'CurrentLiabilities', -14000, '', 'total'),
      line('cashflow', 'CashFlowsFromUsedInOperatingActivities', 2922, '', 'total'), line('cashflow', 'DividendsPaidClassifiedAsFinancingActivities', -864),
    ]), was: { operatingCash: 3839, dividends: 778 } };
    const of = (x, sector) => Object.fromEntries(Object.entries(quality(x, { equity: 11400, earnings: 1626, profit: 1630 }, { sector })).map(([k, n]) => [k, Math.round(n * 1e4) / 1e4]));
    const all = { return_on_equity: 0.1426, dividend_growth: 0.1105, cash_growth: -0.2389, return_on_capital: 0.113, return_on_assets: 0.0428, accrual_ratio: -0.034 };
    assert.deepEqual(of(v), all);
    assert.deepEqual(of(v, 'Financials'), { return_on_equity: 0.1426, dividend_growth: 0.1105 });
    assert.equal(of(v, 'Real Estate').accrual_ratio, undefined, 'its profit has revaluations in it');
    assert.equal(of({ ...v, currentLiabilities: undefined }).return_on_capital, undefined, 'left out, not guessed');
    assert.equal(of({ ...v, dividends: undefined }).dividend_growth, -1, 'paid last year, not this');
    assert.equal(of({ ...v, was: { operatingCash: -5 } }).cash_growth, undefined);
    assert.deepEqual(quality(undefined, {}), {});
    const totals = (...list) => inputs(list.map(([s, c, n]) => line(s, c, n, '', 'total')));
    assert.equal(totals(['balance', 'Assets', 275.1], ['balance', 'NoncurrentAssets', 480], ['balance', 'CurrentAssets', 99.5]).assets, 579.5, 'net assets tagged as the total (Johnson Service 2025)');
  });

  it('takes rent off cash from operations, whatever the company calls it, and nothing else with "lease" in it', () => {
    const v = inputs([
      line('cashflow', 'CashFlowsFromUsedInOperatingActivities', 1433, '', 'total'),
      line('cashflow', 'kingfisherplc:PrincipalElement', -379, 'Principal element of lease rental payments'), line('cashflow', 'kingfisherplc:InterestElement', -118, 'Interest element of lease rental payments'),
      line('cashflow', 'kingfisherplc:SubleaseReceipts', 2, 'Principal element of sublease rental receipts'),
      line('cashflow', 'x:InterestPaidOnLeaseLiabilitiesClassifiedAsOperatingActivities', -9, 'Interest paid on lease liabilities'), // already taken off
      line('cashflow', 'x:InterestPaidOther', -47, 'Interest paid excluding interest on lease liabilities'), line('cashflow', 'x:Gain', 4, 'Profit on termination of leases'),
    ]);
    assert.equal(v.operatingCash, 936);
  });

  it('counts every line without a tag, but not a note below the closing cash (ADR-064)', () => {
    const l = (statement, label, value, concept = '') => ({ statement, concept, label, kind: 'line', value });
    const v = inputs([
      l('balance', 'Goodwill', 10), l('balance', 'Borrowings', -20), l('balance', 'Borrowings', -100), l('balance', 'Cash', 5, 'ifrs-full:CashAndCashEquivalents'),
      { ...l('cashflow', 'Operating', 500, 'ifrs-full:CashFlowsFromUsedInOperatingActivities'), kind: 'total' },
      l('cashflow', 'Disposal, net of cash', 159), l('cashflow', 'Interest element of lease liabilities', -30), l('cashflow', 'Capital element of lease liabilities', -162), // BAT
      l('cashflow', 'Closing cash', 5, 'ifrs-full:CashAndCashEquivalents'), l('cashflow', 'Lease liabilities and interest repaid', 24), // Halma
    ]);
    assert.deepEqual([v.debt, v.operatingCash], [120, 308]);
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

  it('scores value on every measure there is, cheapest best; negative equity only loses P/B', () => {
    const rows = run(new Map([['A', company('A', 2000)], ['B', company('B', 1000)], ['C', company('C', 500)], ['NEG', company('NEG', -50)]]));
    assert.deepEqual(rows.map((r) => r.metrics.pb), [0.5, 1, 2, null]);
    assert.deepEqual(rows.map((r) => r.metric_ranks.book_yield), [100, 50, 0, undefined]);
    assert.deepEqual(rows.map((r) => r.metric_ranks.earnings_yield), [50, 50, 50, 50]);
    assert.deepEqual(rows.map((r) => r.ranks.value), [100, 50, 0, undefined], 'one measure is too few');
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

  it('reads the year before’s cash flow from the same report', () => {
    const columns = [{ period_end: '2025-12-31' }, { period_end: '2024-12-31' }];
    const row = (concept, values, kind) => ({ lei: 'L', period_end: '2025-12-31', scale: 10, statement: 'cashflow', columns, line: { concept: `ifrs-full:${concept}`, values, kind } });
    const v = reportsOf([row('CashFlowsFromUsedInOperatingActivities', [12, 10], 'total'), row('DividendsPaidClassifiedAsFinancingActivities', [null, -4], 'line')]).get('L|2025-12-31');
    assert.deepEqual([v.operatingCash, v.dividends, v.was], [120, undefined, { operatingCash: 100, dividends: 40 }]);
  });
});

describe('statementsStore.valuationLines', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  let store;
  before(() => { process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; store = require('../lib/statementsStore'); });
  after(async () => { const pool = require('../lib/db').getPool(); await pool.query("DELETE FROM reported_statements WHERE lei = 'VALUATIONTEST0000001'"); await pool.end(); });
  it('reads the latest annual report only, matching tag or label', async () => {
    await store.ensureSchema();
    const { rows: cols } = await require('../lib/db').getPool().query("SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns WHERE table_name = 'reported_statements'");
    const fill = (pe, value) => ({ lei: 'VALUATIONTEST0000001', filing_url: `https://x/${pe}`, period_end: pe, period_type: 'annual', source: 'claude', currency: 'GBP', scale: 1000000, statements: JSON.stringify({ balance: { columns: [{ period_end: pe }], lines: [{ label: 'Bank loans', concept: 'x:Item', values: [value] }, { label: 'Inventories', concept: 'ifrs-full:Inventories', values: [1] }] } }) });
    for (const row of [fill('2024-12-31', 5), fill('2025-12-31', 7)]) {
      for (const c of cols) if (!(c.column_name in row) && c.is_nullable === 'NO' && !c.column_default) row[c.column_name] = /int|numeric/.test(c.data_type) ? 0 : /json/.test(c.data_type) ? '{}' : /time|date/.test(c.data_type) ? '2026-01-01' : '';
      const keys = Object.keys(row);
      await require('../lib/db').getPool().query(`INSERT INTO reported_statements (${keys}) VALUES (${keys.map((_, i) => `$${i + 1}`)})`, Object.values(row));
    }
    const got = await store.valuationLines(['VALUATIONTEST0000001'], WANTED);
    assert.deepEqual(got.map((r) => [r.period_end, r.scale, r.statement, r.line.label, r.line.values[0]]), [['2025-12-31', 1000000, 'balance', 'Bank loans', 7]]);
  });
});
