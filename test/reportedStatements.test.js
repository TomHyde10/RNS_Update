// Claude's transcriptions and the subtotal check (ADR-024).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateStatements, checkSums, checkSizes, checkContent, gradeStatements, missingParts, plainText, printsLine, unprinted } = require('../lib/reportedStatements');

const col = [{ label: '26 weeks to 31 Aug 2025', period_end: '2025-08-31' }, { label: '26 weeks to 31 Aug 2024', period_end: '2024-08-31' }];
const statement = (lines) => ({ title: 'Group income statement', columns: col, lines });
const income = statement([
  { label: 'Revenue', kind: 'line', values: [1000, 900] },
  { label: 'Cost of sales', kind: 'line', values: [-600, -550] },
  { label: 'Gross profit', kind: 'subtotal', values: [400, 350], sum_of: [0, 1] },
  { label: 'Profit before tax', kind: 'line', values: [90, 80], concept: 'ifrs-full:ProfitLossBeforeTax' },
  { label: 'Profit for the period', kind: 'line', values: [70, 60], concept: 'ifrs-full:ProfitLoss' },
]);
const balance = statement([
  { label: 'Assets', kind: 'heading' },
  { label: 'Cash', kind: 'line', values: [50, 40] },
  { label: 'Payables', kind: 'line', values: [20, 15] },
  { label: 'Net assets', kind: 'total', values: [30, 25], sum_of: [1], minus: [2], concept: 'ifrs-full:NetAssets' },
]);
const cashflow = statement([
  { label: 'Net cash from operations', kind: 'line', values: [70, null], concept: 'ifrs-full:CashFlowsFromUsedInOperatingActivities' },
  { label: 'Net cash used in investing', kind: 'line', values: [-20, null], concept: 'ifrs-full:CashFlowsFromUsedInInvestingActivities' },
]);
const base = { filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/abc.html', period_end: '2025-08-31', period_type: 'half-year', currency: 'GBP', scale: 1000000, income, balance, cashflow };

describe('lib/reportedStatements.js', () => {
  it('accepts a transcription that adds up, with minus lines and blanks', () => {
    const { row, error } = validateStatements(base);
    assert.equal(error, undefined);
    assert.equal(row.source, 'claude');
    assert.deepEqual(row.statements.balance.lines[3], { label: 'Net assets', kind: 'total', values: [30, 25], sum_of: [1], minus: [2], concept: 'ifrs-full:NetAssets' });
    assert.deepEqual(row.statements.balance.lines[0].values, [null, null]);
  });

  it('refuses a total that does not add up, naming it', () => {
    const bad = statement([...income.lines.slice(0, 2), { ...income.lines[2], values: [410, 350] }]);
    assert.match(validateStatements({ ...base, income: bad }).error, /income doesn't add up: line 2 "Gross profit" is 410/);
  });

  it('allows rounding of half a unit per line', () => {
    const rounded = statement([...income.lines.slice(0, 2), { ...income.lines[2], values: [401, 350] }, ...income.lines.slice(3)]);
    assert.equal(validateStatements({ ...base, income: rounded }).error, undefined);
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
    assert.match(validateStatements({ ...base, income: statement([{ label: 'Total', kind: 'total', values: [1, 1] }]) }).error, /needs sum_of/);
    assert.match(validateStatements({ ...base, income: statement([{ label: 'Total', kind: 'total', values: [1, 1], sum_of: [5] }]) }).error, /indexes of other lines/);
  });

  it('checkSums skips columns the total leaves blank', () => {
    assert.deepEqual(checkSums({ columns: col, lines: [{ label: 'a', values: [1, 2] }, { label: 't', kind: 'total', values: [1, null], sum_of: [0] }] }), []);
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
    assert.match(row.warnings[0], /^Income statement: looks incomplete \(only 3 lines\)/);
  });

  it('refuses one the screener could not use: untagged, no EPS unit, or no single total column', () => {
    assert.match(validateStatements({ ...annual, balance: st([['Total assets', null, 50], ['Total equity', 'Equity', 50]]) }).error, /balance: no line has the tag for its assets total/);
    assert.match(validateStatements({ ...annual, eps_scale: undefined }).error, /eps_scale is needed/);
    assert.match(validateStatements({ ...annual, eps_scale: 100 }).error, /eps_scale must be/);
    assert.match(validateStatements({ ...annual, income: { ...annual.income, columns: [{ label: '2025 · Adjusted', period_end: '2025-12-31' }] } }).error, /income needs exactly one column to 2025-12-31/);
    assert.match(validateStatements({ ...annual, income: { columns: columns(), lines: [{ label: 'Revenue', concept: 'Revenue <b>', values: [1] }] } }).error, /concept must be/);
  });
});

describe('lib/reportedStatements.js missingParts', () => {
  const st = (n, ...tags) => ({ lines: [{ kind: 'heading', label: 'H' }, ...Array.from({ length: n }, (_, i) => ({ kind: 'line', concept: tags[i] || 'x:Other' }))] });

  it('says what a cut-off statement lacks', () => {
    assert.equal(missingParts('balance', st(3)), 'only 3 lines, no equity or net assets, no assets total');
    assert.equal(missingParts('income', st(12, 'ifrs-full:ProfitLossBeforeTax')), 'no profit for the year');
    assert.equal(missingParts('cashflow', st(20, 'ifrs-full:CashFlowsFromUsedInOperatingActivities')), 'no investing total, no financing total');
  });

  it('accepts whole statements, and a cash flow with no financing total (banks)', () => {
    assert.equal(missingParts('income', st(8, 'ifrs-full:ProfitLoss', 'ifrs-full:IncomeTaxExpenseContinuingOperations')), '');
    assert.equal(missingParts('balance', st(12, 'ifrs-full:NetAssetsLiabilities')), '');
    assert.equal(missingParts('cashflow', st(15, 'ifrs-full:CashFlowsFromUsedInOperatingActivities', 'ifrs-full:CashFlowsFromUsedInInvestingActivities')), '');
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
describe('checkContent', () => {
  const sheet = (...lines) => ({ columns: [{ label: 'At 2025-12-31' }], lines: lines.map(([label, v, concept]) => ({ label, kind: 'line', values: [v], concept: concept && `ifrs-full:${concept}` })) });

  it('wants the sheet to balance, whichever way it is laid out', () => {
    assert.deepEqual(checkContent('balance', sheet(['A', 100, 'Assets'], ['B', 100, 'EquityAndLiabilities'])), []);
    assert.deepEqual(checkContent('balance', sheet(['A', 100, 'Assets'], ['L', -60, 'Liabilities'], ['E', 40, 'Equity'])), []);
    assert.deepEqual(checkContent('balance', sheet(['N', 40, 'NetAssetsLiabilities'], ['E', 40, 'Equity'])), []);
    assert.deepEqual(checkContent('balance', sheet(['A', 100, 'Assets'])), [], 'nothing to compare');
    assert.deepEqual(checkContent('balance', sheet(['A', 100, 'Assets'], ['B', 90, 'EquityAndLiabilities'])), ['doesn\'t balance in "At 2025-12-31" (out by 10).']);
  });

  it('spots one year split over two columns, but not a breakdown or a balance sheet date', () => {
    const cols = (...cs) => checkContent('cashflow', { lines: [], columns: cs.map(([label, period_start]) => ({ label, period_start, period_end: '2023-12-31' })) });
    assert.deepEqual(cols(['24 months to 2023-12-31', '2022-01-01'], ['12 months to 2023-12-31', '2023-01-01']), ['the period to 2023-12-31 is split over two columns.']);
    assert.deepEqual(cols(['12 months to 2023-12-31', '2023-01-01'], ['12 months to 2023-12-31 · Adjusting items', '2023-01-01'], ['At 2023-12-31', null]), []);
  });

  it('spots footnotes read as lines, and leaves real lines alone', () => {
    const found = (label) => checkContent('cashflow', sheet([label, 5])).length;
    for (const l of ['Includes £', 'The loss before tax for non-benchmark items of US$', '2. Interest paid includes the interest element of lease payments of £', '** Included within cash and cash equivalents are cash balances', 'The notes on pages 115 to 153 form part of these']) assert.equal(found(l), 1, l);
    for (const l of ['* Lease liabilities', 'Basic earnings per $', 'Revenue..............', 'Purchase of shares (£m)', 'Basic earnings per share (€ cents)', 'Proceeds from the issue of notes', 'Tax on items included in equity']) assert.equal(found(l), 0, l);
  });
});

describe('gradeStatements', () => {
  const row = (extra) => ({ source: 'claude', statements: { income: {}, balance: {} }, warnings: [], ...extra });
  const grades = (r) => Object.values(gradeStatements(r)).map((g) => g.grade);

  it('grades each statement on its own warnings; one that is missing is 3', () => {
    const g = gradeStatements(row({ warnings: ['Balance sheet: line 3 "Total" is 5 in "x" but its sum_of less minus lines comes to 4.', 'Balance sheet: something new.', 'Cash flow statement: no presentation role found in the filing.'] }));
    assert.deepEqual([g.income.grade, g.balance.grade, g.cashflow.grade], [1, 2, 3]);
    assert.deepEqual(g.balance.reasons, ['sums', 'other'], 'a warning of no known kind still counts');
    assert.deepEqual(g.cashflow.details, ['Cash flow statement: no presentation role found in the filing.']);
  });

  it('ignores untagged parts of a total', () => {
    assert.equal(grades(row({ warnings: ['Income statement: "Total" adds up 5 tagged items but only 4 are printed lines.'] }))[0], 1);
  });
});

describe('figures held against the filing (ADR-068)', () => {
  const text = plainText(`Notes\t2025\t2024
Trade receivables\t14, 23\t1,250\t980 [ifrs-full:TradeReceivables]
Net debt\t\t(210.8 )\t– [x:NetDebt]
Cash\t5,774\t–\t–\t5,774
Loss for the year [ifrs-full:ProfitLoss]\t5\t(33.1)\t12.0
Basic\t(4.2)p\t1.5p
Total equity 2\u2009680 2\u2009506
140,350\t123,430`);
  const prints = (label, values, ...quotes) => printsLine({ label, values }, quotes, text);
  it('takes a row that is there, with its figures and signs', () => {
    assert.ok(prints('Trade receivables', [1250, 980], 'Trade receivables\t14, 23\t1,250\t980'));
    assert.ok(prints('Net debt', [-210.8, 0], 'Net debt (210.8) –'));
    assert.ok(prints('Loss for the year', [-33.1, 12], 'Loss for the year 5 (33.1) 12.0'), 'a tag inside the row');
    assert.ok(prints('Basic (continuing operations)', [-4.2, 1.5], 'Basic (4.2)p 1.5p') === false, 'one word of three');
    assert.ok(prints('Basic (continuing)', [-4.2, 1.5], 'Basic (4.2)p 1.5p'));
    assert.ok(prints('Total equity', [2680, 2506], 'Total equity 2\u2009680 2\u2009506'));
    assert.ok(prints('', [140350, 123430], '140,350 123,430'), 'a total printed without a label');
  });
  it('refuses another sign, figure, order or row, and a quote that isn’t in the filing', () => {
    assert.equal(prints('Net debt', [210.8, null], 'Net debt (210.8) –'), false);
    assert.equal(prints('Trade receivables', [1260, 980], 'Trade receivables 14, 23 1,250 980'), false);
    assert.equal(prints('Trade receivables', [1260, 980], 'Trade receivables 14, 23 1,260 980'), false);
    assert.equal(prints('Trade receivables', [980, 1250], 'Trade receivables 14, 23 1,250 980'), false);
    assert.equal(prints('Loss for the year', [1250, 980], 'Trade receivables 14, 23 1,250 980 Net debt (210.8) – Loss for the year'), false, 'the label after the figures');
    assert.equal(prints('Trade receivables', [1250, 980]), false);
    // Saved as blank or nought although the filing prints a figure, or in the other column.
    assert.equal(prints('Trade receivables', [null, 980], 'Trade receivables 14, 23 1,250 980'), false);
    assert.equal(prints('Trade receivables', [1250, 0], 'Trade receivables 14, 23 1,250 980'), false);
    assert.equal(prints('Trade receivables', [1250, null], 'Trade receivables 14, 23 1,250'), false, 'cut short');
    assert.equal(prints('Trade receivables', [null, null], 'Trade receivables 14, 23 1,250 980'), false);
    assert.equal(prints('Cash', [5774, null], 'Cash 5,774 –'), false, 'the start of a longer row');
    assert.equal(prints('Cash', [5774, null], 'Cash 5,774 – – 5,774'), false);
    assert.equal(prints('Net debt', [null, -210.8], 'Net debt (210.8) –'), false);
    assert.equal(printsLine({ label: 'Trade receivables', values: [1250, 980] }, [`${text} `.repeat(3)], plainText(`${text} `.repeat(3))), false, 'a page, not a row');
  });
  it('knows which lines a check rests on, and when no quote can settle it', () => {
    const line = (concept, label, extra) => ({ kind: 'line', concept, label, values: [1], ...extra });
    const st = { columns: [{ label: 'FY' }], lines: [line('ifrs-full:Assets', 'Total assets', { sum_of: [1], minus: [2] }), line('x:A', 'A'), line('x:B', 'B'), line('ifrs-full:Equity', 'Equity')] };
    const left = (detail) => unprinted(st, detail);
    assert.deepEqual(left('Balance sheet: line 0 "Total assets" is 1 in "FY" but its sum_of less minus lines comes to 0.'), ['Total assets', 'A', 'B']);
    assert.deepEqual(left('Balance sheet: doesn\'t balance in "FY" (out by 5).'), ['Total assets', 'Equity']);
    assert.deepEqual(left('Balance sheet: "A" for 2025-12-31 has the opposite sign in the report to 2024-12-31; check for a lost minus.'), ['A']);
    assert.equal(left('Balance sheet: check the size: "A" for 2025-12-31 is 100 times the figure in the report to 2024-12-31.'), null, 'no row shows its unit');
    assert.equal(left('Balance sheet: looks incomplete (no assets total); check it against the report.'), null);
  });
});
