// ESEF statements as written (ADR-024), against a cut-down copy of Tesco's FY2024/25 ESEF filing
// (test/fixtures/tesco-2025-esef.json.gz: its contexts, statement tables and statement linkbases).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { readZip, parseLinks, findRole, buildStatements, isEsefUrl } = require('../lib/esef');
const { missingParts } = require('../lib/reportedStatements');

const fixture = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'tesco-2025-esef.json.gz'))));
const built = buildStatements(fixture.report, fixture);
const line = (key, label) => built.statements[key].lines.find((l) => l.label === label);

describe('lib/esef.js buildStatements (Tesco FY2024/25)', () => {
  it('reads the period, currency and printed scale', () => {
    assert.equal(built.period_end, '2025-02-22');
    assert.equal(built.period_type, 'annual');
    assert.equal(built.currency, 'GBP');
    assert.equal(built.scale, 1000000);
    assert.deepEqual(built.warnings, []);
  });

  it('keeps a per-share line\'s tagged amount and currency beside the printed pence (ADR-037)', () => {
    const basic = built.statements.income.lines.find((l) => l.concept === 'ifrs-full:BasicEarningsLossPerShare');
    assert.deepEqual(basic.values, [null, null, 23.79, null, null, 16.74]);
    assert.equal(basic.per_share.currency, 'GBP');
    assert.deepEqual(basic.per_share.values.map((v) => (v === null ? null : Math.round(v * 1e6) / 1e6)), [null, null, 0.2379, null, null, 0.1674]);
    assert.equal(line('income', 'Revenue').per_share, undefined);
  });

  it('keeps the income statement\'s printed columns, including before / after adjusting items', () => {
    const cols = built.statements.income.columns.map((c) => c.label);
    assert.deepEqual(cols, [
      '12 months to 2025-02-22 · Before adjusting items', '12 months to 2025-02-22 · Adjusting items', '12 months to 2025-02-22',
      '12 months to 2024-02-24 · Before adjusting items', '12 months to 2024-02-24 · Adjusting items', '12 months to 2024-02-24',
    ]);
  });

  it('copies labels, order, printed signs and totals', () => {
    const inc = built.statements.income.lines;
    assert.equal(inc[0].label, 'Continuing operations');
    assert.equal(inc[0].kind, 'heading');
    assert.deepEqual(line('income', 'Revenue').values, [69916, 0, 69916, 68187, 0, 68187]);
    assert.equal(line('income', 'Revenue').kind, 'subtotal');
    assert.deepEqual(line('income', 'Cost of sales').values, [-63886, -319, -64205, -62832, -4, -62836]);
    const op = line('income', 'Operating profit/(loss)');
    assert.equal(op.values[2], 2711);
    assert.deepEqual(op.sum_of.map((i) => inc[i].label), ['Gross profit/(loss)', 'Administrative expenses']);
    assert.equal(line('balance', 'Net assets').kind, 'total');
    assert.deepEqual(line('balance', 'Net assets').values, [11662, 11665]);
    assert.deepEqual(line('balance', 'Borrowings').values, [-1861, -1536]);
  });

  it('joins a wrapped label and keeps one-line breakdowns in the printed column', () => {
    assert.ok(line('balance', 'Assets of the disposal group and non-current assets classified as held for sale'));
    const cf = built.statements.cashflow;
    assert.equal(cf.columns.length, 2);
    assert.deepEqual(cf.lines.find((l) => l.label === 'Operating profit/(loss) of discontinued operations').values, [35, -659]);
  });
});

describe('lib/esef.js cash flow balances', () => {
  it('puts the prior year\'s closing cash in the prior column, not over this year\'s opening', () => {
    const cf = built.statements.cashflow.lines;
    const open = cf.find((l) => /at the beginning of the year/.test(l.label)).values;
    const close = cf.find((l) => /at the end of the year/.test(l.label)).values;
    assert.equal(close[1], open[0]);
    assert.ok(close.every((v) => v !== null));
  });
});

// Tesco FY2022/23 is a converted PDF: no <table>s, text placed by CSS classes (test/fixtures/tesco-2023-esef-pages.json.gz).
describe('lib/esef.js buildStatements (converted-PDF layout, Tesco FY2022/23)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'tesco-2023-esef-pages.json.gz'))));
  const b = buildStatements(pages.report, pages);
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements with no warnings', () => {
    assert.equal(b.period_end, '2023-02-25');
    assert.deepEqual(b.warnings, []);
    assert.equal(b.statements.income.columns.length, 6);
  });

  it('reads labels in printed order without their note numbers', () => {
    const inc = b.statements.income.lines;
    assert.equal(inc[0].label, 'Continuing operations');
    assert.deepEqual(find('income', 'Revenue').values, [65762, 0, 65762, 61344, 0, 61344]);
    assert.ok(find('income', 'Taxation'));
    assert.ok(find('income', 'Earnings/(losses) per share from continuing and discontinued operations'));
    assert.equal(find('income', 'Gross profit/(loss)').kind, 'subtotal');
    assert.ok(!inc.some((l) => /^\(?[a-z]\)$|February/.test(l.label)));
    assert.deepEqual(find('balance', 'Net assets').values, [12230, 15644]);
    assert.deepEqual(find('cashflow', 'Cash and cash equivalents at the end of the year').values, [1565, 1771]);
  });
});

// ATG FY2026 (DataTracks for Toppan Merrill): converted-PDF pages with left/bottom in each div's style, a real table
// elsewhere in the report, and two-page spreads with a statement continuing in the right half
// (test/fixtures/atg-2026-esef-pages.json.gz).
describe('lib/esef.js buildStatements (DataTracks pages and spreads, ATG FY2026)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'atg-2026-esef-pages.json.gz'))));
  // Built in the first test, not here: a throw while a describe runs is reported but doesn't fail the run.
  let b;
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements with no warnings, though the report also has a real table', () => {
    b = buildStatements(pages.report, pages);
    assert.match(pages.report, /<table\b/);
    assert.deepEqual(Object.keys(b.statements), ['income', 'balance', 'cashflow']);
    assert.deepEqual(b.warnings, []);
    assert.deepEqual(find('income', 'Revenue').values, [251.3, 190.2]);
  });

  it('reads the right half of a spread after the left, with its own labels', () => {
    assert.deepEqual(find('cashflow', 'Proceeds from loans and borrowings').values, [0, 210]);
    assert.deepEqual(find('cashflow', 'Net cash (used in)/from financing activities').values, [-61.5, 37.9]);
    assert.deepEqual(find('balance', 'Share premium').values, [0, 335.2]);
    assert.ok(b.statements.cashflow.lines.findIndex((l) => l.label === 'Net cash used in investing activities')
      < b.statements.cashflow.lines.findIndex((l) => l.label === 'Repayment of loans and borrowings'));
    assert.ok(!Object.values(b.statements).some((st) => st.lines.some((l) => l.kind !== 'heading' && !l.label)), 'every line has a label');
  });
});

// Clarkson FY2021 (pdf2htmlEX with page-suffixed classes: pf1_12, t_12, x23_9): a whole row is often one div,
// so a label and its first number share it (test/fixtures/clarkson-2021-esef-pages.json.gz).
describe('lib/esef.js buildStatements (suffixed pdf2htmlEX, Clarkson FY2021)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'clarkson-2021-esef-pages.json.gz'))));
  // Built in the first test, not here: a throw while a describe runs is reported but doesn't fail the run.
  let b;
  const find = (key, label) => b.statements[key].lines.find((l) => l.label === label);

  it('reads all three statements, warning only of the filing\'s own sign error', () => {
    b = buildStatements(pages.report, pages);
    assert.deepEqual(Object.keys(b.statements), ['income', 'balance', 'cashflow']);
    // Clarkson prints a 2020 diluted loss of (95.2)p but tags it +95.2.
    assert.equal(b.warnings.length, 1);
    assert.match(b.warnings[0], /^Income statement: "Diluted" is printed with the same sign as its tag in one column/);
    assert.equal(find('income', 'Diluted').values.at(-1), -95.2);
  });

  it('splits a label from the number printed in the same div, keeping its bracket', () => {
    assert.deepEqual(find('income', 'Revenue').values, [443.3, 0, 443.3, 358.2, 0, 0, 358.2]);
    assert.deepEqual(find('income', 'Cost of sales').values, [-16.5, 0, -16.5, -13.3, 0, 0, -13.3]);
    assert.equal(find('income', 'Trading pro\ufb01t').kind, 'subtotal');
  });
});

// A made-up pdf2htmlEX page for three things real filings showed: a private-use glyph standing for "fi" (Eurocell
// 2022 printed "Gross pro?t"), one number tagged twice with the facts nested (Barratt 2023: profit = total
// comprehensive income), and a bracket later in a cell that is not the number's sign.
const fact = (name, ctx, v) => `<ix:nonFraction name="ifrs-full:${name}" contextRef="${ctx}" unitRef="u1" scale="6" decimals="-5" format="ixt4:num-dot-decimal">${v}</ix:nonFraction>`;
const ctx = (id, start, end) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:identifier scheme="http://standards.iso.org/iso/17442">X</xbrli:identifier></xbrli:entity><xbrli:period><xbrli:startDate>${start}</xbrli:startDate><xbrli:endDate>${end}</xbrli:endDate></xbrli:period></xbrli:context>`;
const header = `<ix:header><ix:resources>${ctx('c1', '2025-01-01', '2025-12-31')}${ctx('c2', '2024-01-01', '2024-12-31')}<xbrli:unit id="u1"><xbrli:measure>iso4217:GBP</xbrli:measure></xbrli:unit></ix:resources></ix:header>`;
const loc = (n) => `<link:loc xlink:type="locator" xlink:href="x.xsd#ifrs-full_${n}" xlink:label="${n}"/>`;
const incomeLinks = {
  pre: [`<link:presentationLink xlink:role="http://www.esma.europa.eu/xbrl/role/all/ifrs-dim_role-310000">${['IncomeStatementAbstract', 'Revenue', 'CostOfSales', 'GrossProfit', 'ProfitLoss', 'ComprehensiveIncome'].map(loc).join('')}${['Revenue', 'CostOfSales', 'GrossProfit', 'ProfitLoss'].map((n, i) => `<link:presentationArc xlink:from="IncomeStatementAbstract" xlink:to="${n}" order="${i + 1}"/>`).join('')}</link:presentationLink>`],
  cal: [`<link:calculationLink xlink:role="http://www.esma.europa.eu/xbrl/role/all/ifrs-dim_role-310000">${['Revenue', 'CostOfSales', 'GrossProfit'].map(loc).join('')}<link:calculationArc xlink:from="GrossProfit" xlink:to="Revenue" weight="1"/><link:calculationArc xlink:from="GrossProfit" xlink:to="CostOfSales" weight="-1"/></link:calculationLink>`],
  lab: [],
};

describe('lib/esef.js buildStatements (made-up converted-PDF page)', () => {
  const gap = '<span class="_ _1"> </span>';
  const row = (y, html) => `<div class="t m0 x1 h1 y${y} ff1 fs0">${html}</div>`;
  // The report is held as UTF-8 bytes read as latin1, as readZip returns it.
  const report = Buffer.from(`<html><head><style>.x1{left:50px;}${[1, 2, 3, 4, 5].map((y) => `.y${y}{bottom:${600 - 20 * y}px;}`).join('')}</style></head><body>
${header}
<div id="pf1" class="pf w0 h0">
${row(1, `Revenue${gap}${fact('Revenue', 'c1', '100.0')}${gap}${fact('Revenue', 'c2', '90.0')}`)}
${row(2, `Cost of sales${gap}(${fact('CostOfSales', 'c1', '60.0')})${gap}(${fact('CostOfSales', 'c2', '54.0')})`)}
${row(3, `Gross pro\uE01Et${gap}${fact('GrossProfit', 'c1', '40.0')}${gap}${fact('GrossProfit', 'c2', '36.0')} (see note)`)}
${row(4, `Profit for the year${gap}<ix:nonFraction name="ifrs-full:ComprehensiveIncome" contextRef="c1" unitRef="u1" scale="6" decimals="-5" format="ixt4:num-dot-decimal">${fact('ProfitLoss', 'c1', '40.0')}</ix:nonFraction>${gap}${fact('ProfitLoss', 'c2', '36.0')}`)}
</div></body></html>`, 'utf8').toString('latin1');
  let income;
  const find = (label) => income.lines.find((l) => l.label === label);

  it('reads the income statement, its sums adding up', () => {
    const b = buildStatements(report, incomeLinks);
    income = b.statements.income;
    assert.deepEqual(b.warnings.filter((w) => w.startsWith('Income') && !/looks incomplete/.test(w)), []);
  });

  it('reads a private-use glyph as the letters that make a word the filing uses', () => {
    assert.deepEqual(income.lines.map((l) => l.label), ['Revenue', 'Cost of sales', 'Gross profit', 'Profit for the year']);
    assert.deepEqual(find('Gross profit').sum_of, [0, 1]);
  });

  it('keeps a number tagged twice, and a bracket after a number does not make it negative', () => {
    assert.deepEqual(find('Profit for the year').values, [40, 36]);
    assert.deepEqual(find('Gross profit').values, [40, 36]);
    assert.deepEqual(find('Cost of sales').values, [-60, -54]);
  });
});

// Negatives printed with a minus instead of brackets (hyphen, U+2212 or &minus;), in an HTML table. The number in the
// next column is not made negative by them.
describe('lib/esef.js buildStatements (made-up table, minus signs)', () => {
  const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const report = Buffer.from(`<html><body>${header}<table>
${tr(['Revenue', fact('Revenue', 'c1', '100.0'), fact('Revenue', 'c2', '90.0')])}
${tr(['Cost of sales', `-${fact('CostOfSales', 'c1', '60.0')}`, `\u2212${fact('CostOfSales', 'c2', '54.0')}`])}
${tr(['Gross profit', fact('GrossProfit', 'c1', '40.0'), fact('GrossProfit', 'c2', '36.0')])}
${tr(['Profit for the year', `&minus;${fact('ProfitLoss', 'c1', '5.0')}`, fact('ProfitLoss', 'c2', '36.0')])}
</table></body></html>`, 'utf8').toString('latin1');

  it('reads "-60", "\u221254" and "&minus;5" as negative, and the number after a minus cell as printed', () => {
    const income = buildStatements(report, incomeLinks).statements.income;
    const find = (label) => income.lines.find((l) => l.label === label);
    assert.deepEqual(find('Cost of sales').values, [-60, -54]);
    assert.deepEqual(find('Profit for the year').values, [-5, 36]);
    assert.deepEqual(find('Revenue').values, [100, 90]);
  });

  it('takes the period from the latest column when the oldest year is printed first (ASML 2025)', () => {
    const swapped = report.replace(/contextRef="c1"/g, 'contextRef="cx"').replace(/contextRef="c2"/g, 'contextRef="c1"').replace(/contextRef="cx"/g, 'contextRef="c2"');
    const b = buildStatements(swapped, incomeLinks);
    assert.equal(b.statements.income.columns[0].period_end, '2024-12-31');
    assert.equal(b.period_end, '2025-12-31');
  });
});

// ADR-039: faults found by comparing saved statements with 41 printed reports, on made-up tables with the printed values.
describe('lib/esef.js buildStatements (faults found against printed reports)', () => {
  const tr = (cells) => `<tr>${cells.map((c) => `<td>${c}</td>`).join('')}</tr>`;
  const tagged = (name, id, v, { sign = '', format = 'num-dot-decimal' } = {}) => `<ix:nonFraction name="ifrs-full:${name}" contextRef="${id}" unitRef="u1" scale="6" ${sign ? 'sign="-" ' : ''}format="ixt4:${format}">${v}</ix:nonFraction>`;
  const table = (rows) => `<table>${rows.map(tr).join('')}</table>`;
  const build = (body, links = incomeLinks, head = header) => buildStatements(`<html><body>${head}${body}</body></html>`, links);
  const values = (s, label) => s.lines.find((l) => l.label === label && l.kind !== 'heading').values;

  it('reads a decimal point under a comma-decimal tag (HSW 2024: 92.0 was 920, 7.28 was 728)', () => {
    const c = { format: 'num-comma-decimal' };
    const { income } = build(table([
      ['Revenue', tagged('Revenue', 'c1', '92.0', c), tagged('Revenue', 'c2', '93.3', c)],
      ['Cost of sales', tagged('CostOfSales', 'c1', '1.234,5', c), tagged('CostOfSales', 'c2', '1.234', c)],
      ['Gross profit', tagged('GrossProfit', 'c1', '7.28', c), tagged('GrossProfit', 'c2', '1,234.5', c)],
    ])).statements;
    assert.deepEqual(values(income, 'Revenue'), [92, 93.3]);
    assert.deepEqual(values(income, 'Cost of sales'), [1234.5, 1234], 'real comma decimals still read');
    assert.deepEqual(values(income, 'Gross profit'), [7.28, 1234.5]);
  });

  it('keeps the minus when the bracket is in the cell before (GYM 2021: (47.2) was 47.2)', () => {
    const b = build(table([
      ['Revenue', '', tagged('Revenue', 'c1', '100'), '', '', tagged('Revenue', 'c2', '90'), ''],
      ['Loss before tax', '(', tagged('ProfitLoss', 'c1', '44.2', { sign: '-' }), ')', '(', tagged('ProfitLoss', 'c2', '47.2', { sign: '-' }), ')'],
      ['Gross profit', '', tagged('GrossProfit', 'c1', '40'), '', '', tagged('GrossProfit', 'c2', '36'), ''],
    ]));
    assert.deepEqual(values(b.statements.income, 'Loss before tax'), [-44.2, -47.2]);
    assert.ok(!b.warnings.some((w) => w.includes('lost minus')));
  });

  it('warns when one column\'s sign disagrees with its tag and another\'s agrees', () => {
    const b = build(table([
      ['Revenue', tagged('Revenue', 'c1', '100'), tagged('Revenue', 'c2', '90')],
      ['Gross profit', tagged('GrossProfit', 'c1', '40'), tagged('GrossProfit', 'c2', '36')],
      ['Loss before tax', `(${tagged('ProfitLoss', 'c1', '44.2', { sign: '-' })})`, tagged('ProfitLoss', 'c2', '47.2', { sign: '-' })],
    ]));
    assert.ok(b.warnings.some((w) => w.startsWith('Income statement: "Loss before tax"') && w.endsWith('check for a lost minus.')));
  });

  it('takes the fullest table, not a highlights table before it (EXPN 2022)', () => {
    const highlights = table([['Revenue US$m', tagged('Revenue', 'c1', '100')], ['Gross', tagged('GrossProfit', 'c1', '40')], ['Our profit', tagged('ProfitLoss', 'c1', '5')]]);
    const statement = table([
      ['Revenue', tagged('Revenue', 'c1', '100'), tagged('Revenue', 'c2', '90')],
      ['Cost of sales', `(${tagged('CostOfSales', 'c1', '60')})`, `(${tagged('CostOfSales', 'c2', '54')})`],
      ['Gross profit', tagged('GrossProfit', 'c1', '40'), tagged('GrossProfit', 'c2', '36')],
      ['Profit for the year', tagged('ProfitLoss', 'c1', '5'), tagged('ProfitLoss', 'c2', '4')],
    ]);
    const layout = '<table><tr><td>text</td></tr></table>'.repeat(6);
    const labels = build(highlights + layout + statement).statements.income.lines.map((l) => l.label);
    assert.deepEqual(labels, ['Revenue', 'Cost of sales', 'Gross profit', 'Profit for the year']);
  });

  it('joins a statement split over tables with layout tables between', () => {
    const one = table([['Revenue', tagged('Revenue', 'c1', '100')], ['Cost of sales', `(${tagged('CostOfSales', 'c1', '60')})`], ['Gross profit', tagged('GrossProfit', 'c1', '40')]]);
    const two = table([['Profit for the year', tagged('ProfitLoss', 'c1', '5')], ['Total', tagged('ComprehensiveIncome', 'c1', '5')], ['Revenue again', tagged('Revenue', 'c1', '100')]]);
    const labels = build(`${one}<table><tr><td>text</td></tr></table>${two}`).statements.income.lines.map((l) => l.label);
    assert.deepEqual(labels, ['Revenue', 'Cost of sales', 'Gross profit', 'Profit for the year', 'Total', 'Revenue again']);
  });

  it('leaves the changes in equity out of the balance sheet (DIA 2022)', () => {
    const at = (id, member) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:segment>${member ? `<xbrldi:explicitMember dimension="ifrs-full:ComponentsOfEquityAxis">ifrs-full:${member}</xbrldi:explicitMember>` : ''}</xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>2025-12-31</xbrli:instant></xbrli:period></xbrli:context>`;
    const names = ['Assets', 'Liabilities', 'Equity', 'Inventories'];
    const links = {
      pre: [incomeLinks.pre[0], `<link:presentationLink xlink:role="http://x/StatementOfFinancialPosition">${names.map(loc).join('')}</link:presentationLink>`],
      cal: [], lab: [],
    };
    const income = table([['Revenue', tagged('Revenue', 'c1', '100')], ['Gross profit', tagged('GrossProfit', 'c1', '40')], ['Profit', tagged('ProfitLoss', 'c1', '5')]]);
    const balance = table([
      ['At 31 December', tagged('Equity', 'share', '0.6'), tagged('Equity', 'kept', '68.1'), tagged('Equity', 'i1', '68.7')],
      ['Inventories', '', '', tagged('Inventories', 'i1', '53.6')],
      ['Total assets', '', '', tagged('Assets', 'i1', '144.4')],
      ['Total liabilities', '', '', tagged('Liabilities', 'i1', '75.7')],
      ['Total equity', '', '', tagged('Equity', 'i1', '68.7')],
    ]);
    const s = build(income + balance, links, header + at('i1') + at('share', 'IssuedCapitalMember') + at('kept', 'RetainedEarningsMember')).statements.balance;
    assert.equal(s.columns.length, 1);
    assert.deepEqual(s.lines.map((l) => l.label), ['Inventories', 'Total assets', 'Total liabilities', 'Total equity']);
  });

  // ADR-059: faults found by reading 1,547 printed reports.
  const on = (id, date, member) => `<xbrli:context id="${id}"><xbrli:entity><xbrli:segment>${member ? `<xbrldi:explicitMember dimension="ifrs-full:ComponentsOfEquityAxis">ifrs-full:${member}</xbrldi:explicitMember>` : ''}</xbrli:segment></xbrli:entity><xbrli:period><xbrli:instant>${date}</xbrli:instant></xbrli:period></xbrli:context>`;
  const both = (name, a, b, one = 'c1', two = 'c2') => [tagged(name, one, a), tagged(name, two, b)];
  const withRole = (role, names) => ({ pre: [incomeLinks.pre[0], `<link:presentationLink xlink:role="http://x/${role}">${names.map(loc).join('')}</link:presentationLink>`], cal: [], lab: [] });
  const income = table([['Revenue', ...both('Revenue', '100', '90')], ['Gross profit', ...both('GrossProfit', '40', '36')], ['Profit', ...both('ProfitLoss', '5', '4')]]);
  const cashNames = ['CashFlowsFromUsedInOperatingActivities', 'CashFlowsFromUsedInInvestingActivities', 'CashFlowsFromUsedInFinancingActivities', 'IncreaseDecreaseInCashAndCashEquivalents', 'CashAndCashEquivalents'];

  it('reads opening cash tagged with the wrong dates by where it is printed (AML 2022: 418.9 was under 2021)', () => {
    const cash = table([
      ['Operating', ...both(cashNames[0], '127', '178')], ['Investing', ...both(cashNames[1], '5', '1')], ['Financing', ...both(cashNames[2], '31', '7')],
      ['Movement', ...both(cashNames[3], '157.4', '71.7')],
      ['Cash at the beginning of the year', ...both(cashNames[4], '418.9', '489.4', 'y0', 'y00')],
      ['Cash at the end of the year', ...both(cashNames[4], '583.3', '418.9', 'y2', 'y1')],
    ]);
    const s = build(income + cash, withRole('StatementOfCashFlows', cashNames), header + on('y2', '2025-12-31') + on('y1', '2024-12-31') + on('y0', '2023-12-31') + on('y00', '2022-12-31')).statements.cashflow;
    assert.deepEqual(values(s, 'Cash at the beginning of the year'), [418.9, 489.4]);
    assert.deepEqual(values(s, 'Cash at the end of the year'), [583.3, 418.9]);
    assert.equal(s.columns.length, 2);
  });

  it('goes on past a small table of something else (GLEN: no financing section)', () => {
    const names = [...cashNames, 'InterestPaid', 'DividendsPaid', 'ProceedsFromBorrowings'];
    const one = table([['Operating', ...both(cashNames[0], '127', '178')], ['Investing', ...both(cashNames[1], '5', '1')], ['Interest', ...both('InterestPaid', '3', '2')], ['Movement before', ...both(cashNames[3], '1', '2')]]);
    const aside = table([['Other items', ...both('SomethingElse', '7', '8')]]);
    const two = table([['Borrowings', ...both('ProceedsFromBorrowings', '9', '6')], ['Dividends', ...both('DividendsPaid', '4', '3')], ['Financing', ...both(cashNames[2], '31', '7')]]);
    const labels = build(income + one + aside + two, withRole('StatementOfCashFlows', names)).statements.cashflow.lines.map((l) => l.label);
    assert.deepEqual(labels, ['Operating', 'Investing', 'Interest', 'Movement before', 'Borrowings', 'Dividends', 'Financing']);
  });

  it('reads the end of a balance sheet from a page it shares with the changes in equity (SDY 2022)', () => {
    const names = ['Assets', 'Liabilities', 'Inventories', 'IssuedCapital', 'RetainedEarnings', 'SharePremium', 'Equity'];
    const t = (n, v) => tagged(n, 'y2', v);
    const one = table([['Inventories', t('Inventories', '53')], ['Total assets', t('Assets', '144')], ['Total liabilities', t('Liabilities', '75')]]);
    const moves = Array.from({ length: 8 }, (_, i) => [`Movement ${i}`, tagged('Moved', 'share', '1'), tagged('Moved', 'kept', '2'), t('Moved', '3')]);
    const two = table([['Share capital', t('IssuedCapital', '20')], ['Share premium', t('SharePremium', '9')], ['Retained earnings', t('RetainedEarnings', '40')], ['Total equity', t('Equity', '69')], ...moves]);
    const s = build(income + one + two, withRole('StatementOfFinancialPosition', names), header + on('y2', '2025-12-31') + on('share', '2025-12-31', 'IssuedCapitalMember') + on('kept', '2025-12-31', 'RetainedEarningsMember')).statements.balance;
    assert.deepEqual(s.lines.map((l) => l.label), ['Inventories', 'Total assets', 'Total liabilities', 'Share capital', 'Share premium', 'Retained earnings', 'Total equity']);
  });

  it('reads a table printed in two halves side by side, left then right (ASAI 2022: no liabilities)', () => {
    const s = build(table([
      ['Revenue', ...both('Revenue', '100', '90'), '', 'Tax', ...both('IncomeTax', '3', '2')],
      ['Cost of sales', ...both('CostOfSales', '60', '54'), '', 'Profit for the year', ...both('ProfitLoss', '5', '4')],
      ['Gross profit', ...both('GrossProfit', '40', '36'), '', 'Total income', ...both('ComprehensiveIncome', '6', '7')],
    ])).statements.income;
    assert.deepEqual(s.lines.map((l) => [l.label, l.values]), [['Revenue', [100, 90]], ['Cost of sales', [60, 54]], ['Gross profit', [40, 36]], ['Tax', [3, 2]], ['Profit for the year', [5, 4]], ['Total income', [6, 7]]]);
  });

  it('takes earnings per share from the table after, without its comprehensive income (PSN 2025)', () => {
    const oci = table([['Pensions', ...both('Remeasured', '6', '1')], ['Tax', ...both('RemeasuredTax', '2', '3')], ['Basic', ...both('BasicEarningsLossPerShare', '89.3', '83.6')], ['Diluted', ...both('DilutedEarningsLossPerShare', '88.2', '82.7')]]);
    const s = build(income + oci).statements.income;
    assert.deepEqual(s.lines.map((l) => l.label), ['Revenue', 'Gross profit', 'Profit', 'Basic', 'Diluted']);
    assert.deepEqual(values(s, 'Basic'), [89.3, 83.6]);
  });

  it('does not take a nominal value tagged in the label for the earnings per share (AZN: 0.25 for 6.60)', () => {
    const par = `<ix:nonFraction name="ifrs-full:ParValuePerShare" contextRef="c1" unitRef="u1"><ix:nonFraction name="ifrs-full:ParValuePerShare" contextRef="c2" unitRef="u1">0.25</ix:nonFraction></ix:nonFraction>`;
    const s = build(table([['Revenue', ...both('Revenue', '100', '90')], ['Gross profit', ...both('GrossProfit', '40', '36')], ['Profit', ...both('ProfitLoss', '5', '4')],
      [`Basic earnings per $${par} Ordinary Share`, ...both('BasicEarningsLossPerShare', '6.60', '4.54')]])).statements.income;
    assert.deepEqual(values(s, 'Basic earnings per $0.25 Ordinary Share'), [6.6, 4.54]);
  });
});

// A layout the reader has no parser for (absolutely placed boxes, as Barclays' and Goodwin's converters write) is read
// in document order. Goodwin's converter writes some lines' first number before their label.
describe('lib/esef.js buildStatements (made-up positioned boxes, document order)', () => {
  const box = (html) => `<div style="position: absolute; left: 10pt; top: 10pt;"><div><span>${html}</span></div></div>`;
  const report = `<html><body>${header}<div class="page">
${box('Consolidated income statement')}${box('£m')}
${box('Revenue')}${box(fact('Revenue', 'c1', '100.0'))}${box(fact('Revenue', 'c2', '90.0'))}
${box('Cost of sales')}${box(`(${fact('CostOfSales', 'c1', '60.0')})`)}${box(`(${fact('CostOfSales', 'c2', '54.0')})`)}
${box('Gross profit')}${box(fact('GrossProfit', 'c1', '40.0'))}${box(fact('GrossProfit', 'c2', '36.0'))}
${box('Continuing operations')}${box(fact('ProfitLoss', 'c1', '40.0'))}${box('Profit for the year')}${box(fact('ProfitLoss', 'c2', '36.0'))}
</div></body></html>`;
  let b;

  it('reads the lines, labels and signs in document order', () => {
    b = buildStatements(report, incomeLinks);
    const lines = b.statements.income.lines;
    assert.deepEqual(lines.filter((l) => l.kind !== 'heading').map((l) => [l.label, l.values]), [
      ['Revenue', [100, 90]], ['Cost of sales', [-60, -54]], ['Gross profit', [40, 36]], ['Profit for the year', [40, 36]],
    ]);
    assert.deepEqual(b.warnings.filter((w) => w.startsWith('Income') && !/looks incomplete/.test(w)), []);
  });

  it('keeps a heading written before a number that came ahead of its label', () => {
    assert.ok(b.statements.income.lines.some((l) => l.kind === 'heading' && l.label === 'Continuing operations'));
  });
});

// Henry Boot FY2022: every table cell is a clip box, its text placed from the box's corner; read by v4 as 3 lines a
// statement, with no warning (test/fixtures/henry-boot-2022-esef-pages.json.gz).
describe('lib/esef.js buildStatements (text in clip boxes, Henry Boot FY2022)', () => {
  const pages = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'henry-boot-2022-esef-pages.json.gz'))));

  it('reads each row whole, with its label', () => {
    const b = buildStatements(pages.report, pages);
    const values = (key, label) => b.statements[key].lines.find((l) => l.label === label)?.values;
    assert.deepEqual(b.warnings, ['Balance sheet: 1 footnote read as lines, e.g. "The Parent Company made a profit for the year of £".']);
    assert.deepEqual(values('income', 'Administrative expenses'), [-36143, -32174]);
    assert.deepEqual(values('income', 'Profit before tax'), [45595, 35142]);
    assert.deepEqual(values('balance', 'Inventories').slice(2), [291778, 235296, 0, 0]);
    assert.deepEqual(values('balance', 'Net assets').slice(2), [394289, 355286, 122095, 101983]);
    assert.deepEqual(values('cashflow', 'Purchase of property, plant and equipment'), [-971, -861, -205, -280]);
  });
});

// Xaar FY2025: each statement's role is split over several presentation links, and only a note (earnings per share) is in
// tables (test/fixtures/xaar-2025-esef.json.gz). v4 read no balance sheet and 7 lines of the cash flow.
describe('lib/esef.js buildStatements (roles split over links, Xaar FY2025)', () => {
  const report = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, 'fixtures', 'xaar-2025-esef.json.gz'))));

  it('reads all three statements whole, not the note', () => {
    const b = buildStatements(report.report, report);
    const values = (key, label) => b.statements[key].lines.find((l) => l.label === label)?.values;
    assert.deepEqual(b.warnings, []);
    assert.deepEqual(values('income', 'Revenue'), [60055, 0, 60055, 53754, 0, 53754]);
    assert.deepEqual(values('balance', 'Net assets'), [56279, 59936, 69422]);
    assert.deepEqual(values('balance', 'Inventories'), [26559, 27236, 31035]);
    assert.deepEqual(values('cashflow', 'Net cash inflow from operating activities'), [1777, 6598]);
    assert.deepEqual(values('cashflow', 'Net cash outflow from financing activities'), [-2713, -4289]);
  });
});

describe('lib/esef.js findRole', () => {
  const link = (role, concepts) => ({ role: `http://x.com/role/${role}`, concepts: new Set(concepts), arcs: [] });
  const abc = ['a:A', 'a:B', 'a:C', 'a:D'];

  it('knows the names filers use, with or without punctuation', () => {
    for (const name of ['Pnl', 'ProfitLoss', 'esef_role-000001-consolidated-income-statement-371', 'ias_1_role-310000']) {
      assert.ok(findRole([link('Notes', abc), link(name, abc)], 'income')?.role.endsWith(name), name);
    }
    assert.ok(findRole([link('esef_role-000003-consolidated-balance-sheet-789', abc)], 'balance'));
    assert.ok(findRole([link('esef_role-000005-consolidated-statement-of-cash-flows-758', abc)], 'cashflow'));
  });

  it('takes the income statement over comprehensive income', () => {
    assert.match(findRole([link('StatementOfComprehensiveIncome', abc), link('ProfitLoss', abc)], 'income').role, /ProfitLoss$/);
  });

  it('finds a statement filed under another name by the total only it has', () => {
    const links = [link('StatementofcomprehensiveincomeOCI', [...abc, 'ifrs-full:Assets']), link('Notes', abc)];
    assert.equal(findRole(links, 'balance'), links[0]);
    assert.equal(findRole(links, 'cashflow'), null);
  });

  it('joins links of one role', () => {
    const xml = (c) => `<link:presentationLink xlink:role="r"><link:loc xlink:label="p" xlink:href="s.xsd#a_P"/><link:loc xlink:label="c" xlink:href="s.xsd#a_${c}"/><link:presentationArc xlink:from="p" xlink:to="c" order="1"/></link:presentationLink>`;
    const links = parseLinks([xml('X') + xml('Y')], 'presentationLink');
    assert.equal(links.length, 1);
    assert.deepEqual([[...links[0].concepts], links[0].arcs.map((a) => a.to)], [['a:P', 'a:X', 'a:Y'], ['a:X', 'a:Y']]);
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

// A stored (uncompressed) zip, enough to test readZip.
function zipOf(files, { deflate = false } = {}) {
  const locals = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of Object.entries(files)) {
    const raw = Buffer.from(text);
    const data = deflate ? require('zlib').deflateRawSync(raw) : raw;
    const method = deflate ? 8 : 0;
    const n = Buffer.from(name);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(method, 8); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(raw.length, 22); local.writeUInt16LE(n.length, 26);
    const dir = Buffer.alloc(46);
    dir.writeUInt32LE(0x02014b50, 0); dir.writeUInt16LE(method, 10); dir.writeUInt32LE(data.length, 20); dir.writeUInt32LE(raw.length, 24); dir.writeUInt16LE(n.length, 28); dir.writeUInt32LE(offset, 42);
    locals.push(local, n, data);
    central.push(dir, n);
    offset += 30 + n.length + data.length;
  }
  const dirBuf = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(Object.keys(files).length, 10); end.writeUInt32LE(dirBuf.length, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...locals, dirBuf, end]);
}

describe('lib/esef.js readZip', () => {
  it('returns the report and each kind of linkbase', async () => {
    const z = await readZip(zipOf({ 'x/reports/r.xhtml': '<html/>', 'x/a_pre.xml': 'P', 'x/a_cal.xml': 'C', 'x/a_lab-en.xml': 'L', 'x/a_def.xml': 'D' }));
    assert.equal(z.report, '<html/>');
    assert.deepEqual([z.pre, z.cal, z.lab], [['P'], ['C'], ['L']]);
  });

  it('cuts embedded images out while inflating, across chunk boundaries', async () => {
    // Many images, so some ";base64," markers and payloads straddle the inflater's chunks.
    const parts = [];
    for (let i = 0; i < 400; i++) parts.push(`<p>${i}</p><img src="data:image/png;base64,${'QUJD'.repeat(50 + (i % 97))}=="/>`);
    const report = `<html>${parts.join('')}</html>`;
    const want = report.replace(/;base64,[A-Za-z0-9+/=]*/g, ';base64,');
    for (const deflate of [false, true]) {
      const z = await readZip(zipOf({ 'x/reports/r.xhtml': report }, { deflate }));
      assert.equal(z.report, want);
    }
  });

  it('reads a package too large to hold in parts, asking only for what it needs', async () => {
    const zip = zipOf({ 'x/pictures.bin': 'z'.repeat(200000), 'x/reports/r.xhtml': '<html>£1</html>', 'x/a_pre.xml': 'P', 'x/a_def.xml': 'D' }, { deflate: false });
    let asked = 0;
    const part = async (from, to) => { asked += to - from; return zip.subarray(from, to); };
    const z = await readZip({ size: zip.length, read: part, stream: async (from, to) => [await part(from, to)] });
    assert.deepEqual([Buffer.from(z.report, 'latin1').toString(), z.pre], ['<html>£1</html>', ['P']]);
    assert.ok(asked < 70000, `${asked} of ${zip.length} bytes`);
  });

  it('refuses a zip with no report, and non-zip data', async () => {
    await assert.rejects(() => readZip(zipOf({ 'a_pre.xml': 'P' })), /No inline XBRL report/);
    await assert.rejects(() => readZip(Buffer.from('not a zip at all, just text')), /Not a zip/);
  });

  it('only treats FCA .zip links as ESEF', () => {
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_X-2025-02-22.zip'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/DirectUpload/NI-000139235/NI-000139235_213800FKA5MF17RJKT63-2025-12-31.xbri'), true);
    assert.equal(isEsefUrl('https://data.fca.org.uk/artefacts/NSM/RNS/1.html'), false);
    assert.equal(isEsefUrl('https://example.com/a.zip'), false);
  });
});
