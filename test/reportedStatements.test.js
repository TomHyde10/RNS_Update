// Claude's transcriptions and the subtotal check (ADR-024).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { validateStatements, checkSums, checkSizes } = require('../lib/reportedStatements');

const col = [{ label: '26 weeks to 31 Aug 2025', period_end: '2025-08-31' }, { label: '26 weeks to 31 Aug 2024', period_end: '2024-08-31' }];
const statement = (lines) => ({ title: 'Group income statement', columns: col, lines });
const income = statement([
  { label: 'Revenue', kind: 'line', values: [1000, 900] },
  { label: 'Cost of sales', kind: 'line', values: [-600, -550] },
  { label: 'Gross profit', kind: 'subtotal', values: [400, 350], sum_of: [0, 1] },
]);
const balance = statement([
  { label: 'Assets', kind: 'heading' },
  { label: 'Cash', kind: 'line', values: [50, 40] },
  { label: 'Payables', kind: 'line', values: [20, 15] },
  { label: 'Net assets', kind: 'total', values: [30, 25], sum_of: [1], minus: [2] },
]);
const cashflow = statement([{ label: 'Net cash from operations', kind: 'line', values: [70, null] }]);
const base = { filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/abc.html', period_end: '2025-08-31', period_type: 'half-year', currency: 'GBP', scale: 1000000, income, balance, cashflow };

describe('lib/reportedStatements.js', () => {
  it('accepts a transcription that adds up, with minus lines and blanks', () => {
    const { row, error } = validateStatements(base);
    assert.equal(error, undefined);
    assert.equal(row.source, 'claude');
    assert.deepEqual(row.statements.balance.lines[3], { label: 'Net assets', kind: 'total', values: [30, 25], sum_of: [1], minus: [2] });
    assert.deepEqual(row.statements.balance.lines[0].values, [null, null]);
  });

  it('refuses a total that does not add up, naming it', () => {
    const bad = statement([...income.lines.slice(0, 2), { ...income.lines[2], values: [410, 350] }]);
    assert.match(validateStatements({ ...base, income: bad }).error, /income doesn't add up: line 2 "Gross profit" is 410/);
  });

  it('allows rounding of half a unit per line', () => {
    const rounded = statement([...income.lines.slice(0, 2), { ...income.lines[2], values: [401, 350] }]);
    assert.equal(validateStatements({ ...base, income: rounded }).error, undefined);
  });

  it('checks the shape', () => {
    assert.match(validateStatements({ ...base, filing_url: 'https://data.fca.org.uk/artefacts/NSM/X/a.zip' }).error, /use build_statements/);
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

// ADR-038: the values the app had saved; the reports print 92.0, 7.24p and thousands of euros.
describe('checkSizes', () => {
  const report = (lei, end, scale, concept, values, extra = {}) => ({
    lei, period_end: end, scale, warnings: [],
    statements: { income: { columns: [0, 1].map((n) => ({ label: 'Year', period_start: `${end.slice(0, 4) - n}-01-01`, period_end: `${end.slice(0, 4) - n}-12-31` })), lines: [{ label: 'Line', kind: 'line', concept, values, ...extra }] } },
  });
  const warned = (rows) => checkSizes(rows).map((r) => r.warnings);

  it('warns on both reports for a dropped decimal point (HSW revenue, IPO EPS) and a wrong scale (Eurowag)', () => {
    const [newer, older] = warned([report('H', '2025-12-31', 1e6, 'ifrs-full:Revenue', [93.8, 92]), report('H', '2024-12-31', 1e6, 'ifrs-full:Revenue', [920, 933])]);
    assert.deepEqual(older, ['Check the size: "Line" for 2024-12-31 is 10 times the figure in the report to 2025-12-31.']);
    assert.deepEqual(newer, ['Check the size: "Line" for 2024-12-31 is 1/10 of the figure in the report to 2024-12-31.']);
    assert.match(warned([report('I', '2025-12-31', 1e6, 'ifrs-full:BasicEarningsLossPerShare', [724, -1997]), report('I', '2024-12-31', 1e6, 'ifrs-full:BasicEarningsLossPerShare', [-19.97, -16.53])])[0][0], /is 100 times/);
    assert.match(warned([report('E', '2022-12-31', 1e3, 'ifrs-full:Revenue', [2368307, 1646102]), report('E', '2021-12-31', 1, 'ifrs-full:Revenue', [1646102, 1373567])])[0][0], /is 1,000 times/);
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
