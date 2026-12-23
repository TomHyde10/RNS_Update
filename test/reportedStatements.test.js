// Claude's transcriptions (ADR-024).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateStatements, checkSizes, gradeStatements } = require('../lib/reportedStatements');

const col = [{ label: '26 weeks to 31 Aug 2025', period_end: '2025-08-31' }, { label: '26 weeks to 31 Aug 2024', period_end: '2024-08-31' }];
const statement = (lines) => ({ title: 'Group income statement', columns: col, lines });
const income = statement([
  { label: 'Revenue', kind: 'line', values: [1000, 900] },
  { label: 'Cost of sales', kind: 'line', values: [-600, -550] },
  { label: 'Gross profit', kind: 'subtotal', values: [400, 350] },
  { label: 'Profit before tax', kind: 'line', values: [90, 80], concept: 'ifrs-full:ProfitLossBeforeTax' },
  { label: 'Profit for the period', kind: 'line', values: [70, 60], concept: 'ifrs-full:ProfitLoss' },
]);
const balance = statement([
  { label: 'Assets', kind: 'heading' },
  { label: 'Cash', kind: 'line', values: [50, 40] },
  { label: 'Payables', kind: 'line', values: [20, 15] },
  { label: 'Net assets', kind: 'total', values: [30, 25], concept: 'ifrs-full:NetAssets' },
]);
const cashflow = statement([
  { label: 'Net cash from operations', kind: 'line', values: [70, null], concept: 'ifrs-full:CashFlowsFromUsedInOperatingActivities' },
  { label: 'Net cash used in investing', kind: 'line', values: [-20, null], concept: 'ifrs-full:CashFlowsFromUsedInInvestingActivities' },
]);
const base = { filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/abc.html', period_end: '2025-08-31', period_type: 'half-year', currency: 'GBP', scale: 1000000, income, balance, cashflow };

describe('lib/reportedStatements.js', () => {
  it('accepts a transcription, blanks included', () => {
    const { row, error } = validateStatements(base);
    assert.equal(error, undefined);
    assert.equal(row.source, 'claude');
    assert.deepEqual(row.statements.balance.lines[3], { label: 'Net assets', kind: 'total', values: [30, 25], concept: 'ifrs-full:NetAssets' });
    assert.deepEqual(row.statements.balance.lines[0].values, [null, null]);
  });

  it('refuses a half-year the screener could not use, as it does an annual report (ADR-063)', () => {
    const untagged = { ...balance, lines: balance.lines.map(({ concept, ...l }) => l) };
    assert.match(validateStatements({ ...base, balance: untagged }).error, /balance: no line has the tag for its equity/);
  });

  it('checks the shape', () => {
    assert.match(validateStatements({ ...base, period_end: '2025-02-30' }).error, /period_end must be a real past date/);
    assert.match(validateStatements({ ...base, scale: 7 }).error, /scale must be one of/);
    assert.match(validateStatements({ ...base, cashflow: undefined }).error, /cashflow is required/);
    assert.match(validateStatements({ ...base, income: statement([{ label: 'Revenue', kind: 'line', values: [1] }]) }).error, /one value per column \(2\)/);
  });

});

// ADR-062: the screener finds an annual report's figures by tag and by the plain column.
describe('validateStatements, annual reports', () => {
  const columns = (more = []) => [...more, { label: '2025', period_start: '2025-01-01', period_end: '2025-12-31' }];
  const st = (lines, more) => ({ columns: columns(more), lines: lines.map(([label, concept, ...values]) => ({ label, kind: 'line', values, ...(concept && { concept: `ifrs-full:${concept}` }) })) });
  const annual = {
    ...base, filing_url: 'https://data.fca.org.uk/artefacts/NSM/X/a.zip', period_end: '2025-12-31', period_type: 'annual', eps_scale: 0.01,
    income: st([['Profit before tax', 'ProfitLossBeforeTax', 9], ['Profit', 'ProfitLoss', 7], ['Basic (p)', 'BasicEarningsLossPerShare', 23.79]]),
    balance: st([['Total assets', 'Assets', 50], ['Total equity', 'Equity', 50]]),
    cashflow: st([['Operating', 'CashFlowsFromUsedInOperatingActivities', 5], ['Investing', 'CashFlowsFromUsedInInvestingActivities', -2]]),
  };

  it('takes a tagged report package, with earnings per share in whole pounds beside the printed pence', () => {
    const { row, error } = validateStatements(annual);
    assert.equal(error, undefined);
    assert.deepEqual(row.statements.income.lines[2], { label: 'Basic (p)', kind: 'line', values: [23.79], concept: 'ifrs-full:BasicEarningsLossPerShare', per_share: { currency: 'GBP', values: [0.2379] } });
    assert.equal(row.statements.balance.columns[0].period_start, null, 'a balance sheet is at a date');
  });

  it('refuses one the screener could not use: untagged, no EPS unit, or no single total column', () => {
    assert.match(validateStatements({ ...annual, balance: st([['Total assets', null, 50], ['Total equity', 'Equity', 50]]) }).error, /balance: no line has the tag for its assets total/);
    assert.match(validateStatements({ ...annual, eps_scale: undefined }).error, /eps_scale is needed/);
    assert.match(validateStatements({ ...annual, eps_scale: 100 }).error, /eps_scale must be/);
    assert.match(validateStatements({ ...annual, income: { ...annual.income, columns: [{ label: '2025 · Adjusted', period_end: '2025-12-31' }] } }).error, /income needs exactly one column to 2025-12-31/);
    assert.match(validateStatements({ ...annual, income: { columns: columns(), lines: [{ label: 'Revenue', concept: 'Revenue <b>', values: [1] }] } }).error, /concept must be/);
  });
});

// ADR-039: the values the app had saved; the reports print 92.0, 7.24p and thousands of euros.
describe('checkSizes', () => {
  const report = (lei, end, scale, concept, values, extra = {}) => ({
    lei, period_end: end, scale, warnings: [],
    statements: { income: { columns: [0, 1].map((n) => ({ label: 'Year', period_start: `${end.slice(0, 4) - n}-01-01`, period_end: `${end.slice(0, 4) - n}-12-31` })), lines: [{ label: 'Line', kind: 'line', concept, values, ...extra }] } },
  });
  const warned = (rows) => checkSizes(rows).map((r) => r.warnings);

  it('warns on both reports for a dropped decimal point (HSW revenue, IPO EPS) and a wrong scale (Eurowag)', () => {
    const [newer, older] = warned([report('H', '2025-12-31', 1e6, 'ifrs-full:Revenue', [93.8, 92]), report('H', '2024-12-31', 1e6, 'ifrs-full:Revenue', [920, 933])]);
    assert.deepEqual(older, ['Income statement: check the size: "Line" for 2024-12-31 is 10 times the figure in the report to 2025-12-31.']);
    assert.deepEqual(newer, ['Income statement: check the size: "Line" for 2024-12-31 is 1/10 of the figure in the report to 2024-12-31.']);
    assert.match(warned([report('I', '2025-12-31', 1e6, 'ifrs-full:BasicEarningsLossPerShare', [724, -1997]), report('I', '2024-12-31', 1e6, 'ifrs-full:BasicEarningsLossPerShare', [-19.97, -16.53])])[0][0], /is 100 times/);
    assert.match(warned([report('E', '2022-12-31', 1e3, 'ifrs-full:Revenue', [2368307, 1646102]), report('E', '2021-12-31', 1, 'ifrs-full:Revenue', [1646102, 1373567])])[0][0], /is 1,000 times/);
  });

  it('warns on a result with the other sign next year (Hiscox 2020), not on a cost, whose sign is a matter of layout', () => {
    const pair = (concept) => warned([report('H', '2021-12-31', 1e6, concept, [190.8, -268.5]), report('H', '2020-12-31', 1e6, concept, [268.5, 53.1])]);
    assert.deepEqual(pair('ifrs-full:ProfitLossBeforeTax')[1], ['Income statement: "Line" for 2020-12-31 has the opposite sign in the report to 2021-12-31; check for a lost minus.']);
    assert.deepEqual(pair('ifrs-full:CostOfSales').flat(), []);
  });

  it('says nothing for equal figures, restatements, other companies, or a change from pounds to pence', () => {
    const pair = (a, b, sa = 1e6, sb = 1e6, lei = 'A') => warned([report('A', '2025-12-31', sa, 'ifrs-full:Revenue', [500, a]), report(lei, '2024-12-31', sb, 'ifrs-full:Revenue', [b, 1])]).flat();
    assert.deepEqual(pair(92, 92), []);
    assert.deepEqual(pair(92, 92000, 1e6, 1e3), [], 'millions in one report, thousands in the other');
    assert.deepEqual(pair(92, 60), []);
    assert.deepEqual(pair(92, 920, 1e6, 1e6, 'B'), []);
    const eps = (end, values, amounts) => report('F', end, 1e3, 'ifrs-full:DilutedEarningsLossPerShare', values, { per_share: { currency: 'GBP', values: amounts } });
    assert.deepEqual(warned([eps('2025-12-31', [21, 23], [0.21, 0.23]), eps('2024-12-31', [0.23, 0.2], [0.23, 0.2])]).flat(), []);
  });
});

// ADR-045.
describe('gradeStatements', () => {
  it('grades each statement on its own warnings; one that is missing is 3', () => {
    const g = gradeStatements({ source: 'claude', statements: { income: {}, balance: {} }, warnings: ['Balance sheet: "Equity" for 2020-12-31 has the opposite sign in the report to 2021-12-31; check for a lost minus.', 'Balance sheet: something new.', 'Cash flow statement: x.'] });
    assert.deepEqual([g.income.grade, g.balance.grade, g.cashflow.grade], [1, 2, 3]);
    assert.deepEqual(g.balance.reasons, ['sign', 'other'], 'a warning of no known kind still counts');
    assert.deepEqual(g.cashflow.details, ['Cash flow statement: x.']);
  });
});
