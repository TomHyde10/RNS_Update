// Factor and valuation history with half-year reports (ADR-046).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // before anything loads lib/db
const halfYear = require('../lib/halfYear');
const { CONCEPTS, trailing, compute, halfFigures } = require('../lib/factors');

// A half-year announcement as companies lay them out: dates over several rows, a notes column, brackets in cells of
// their own, a rowspan, and a summary table with "underlying" figures first.
const cells = (row, tag = 'td') => `<tr>${row.map((c) => (Array.isArray(c) ? `<${tag} colspan="${c[1]}">${c[0]}</${tag}>` : `<${tag}>${c}</${tag}>`)).join('')}</tr>`;
const table = (rows) => `<table>${rows.map((r) => cells(r)).join('')}</table>`;
const report = ({ revenue = [120, 100], ebit = [24, 20], profit = [18, 15], eps = ['18.0p', '15.0p'], equity = [230, 200, 215] } = {}) => `<html><body>
  <p>Half-year results for the six months ended 30 June 2026</p>
  ${table([['', 'H1 2026', 'H1 2025'], ['Underlying operating profit', '£99m', '£88m'], ['Underlying basic EPS', '77p', '66p']])}
  <p>Condensed consolidated income statement</p>
  <table><tr><td rowspan="2"></td><td rowspan="2">Note</td><td colspan="2">Six months ended</td><td colspan="2">Six months ended</td></tr>
    <tr><td colspan="2">30 June 2026 £m</td><td colspan="2">30 June 2025 £m</td></tr>
    ${[['Revenue', '3', [revenue[0], 2], [revenue[1], 2]], ['Cost of sales', '', '(60', ')', '(50', ')'], ['Operating profit', '4', [ebit[0], 2], [ebit[1], 2]], ['Finance costs', '', '(2', ')', '(2', ')'],
    ['Profit before tax', '', [22, 2], [18, 2]], ['Taxation', '5', '(4', ')', '(3', ')'], ['Profit for the period', '', [profit[0], 2], [profit[1], 2]],
    ['Basic earnings per share', '6', [eps[0], 2], [eps[1], 2]], ['Diluted earnings per share', '6', ['17.9p', 2], ['14.9p', 2]]].map((r) => cells(r)).join('')}</table>
  <p>Condensed consolidated balance sheet</p>
  ${table([['', 'Note', '30.6.26 £m', '30.6.25 £m', '31.12.25 £m'], ['Intangible assets', '', 50, 50, 50], ['Inventories', '', 40, 40, 40], ['Cash and cash equivalents', '9', 30, 20, 25], ['Total assets', '', 420, 390, 400],
    ['Borrowings', '', '(80)', '(90)', '(85)'], ['Lease liabilities', '', '(10)', '(10)', '(10)'], ['Trade and other payables', '', '(100)', '(90)', '(90)'], ['Total liabilities', '', '(190)', '(190)', '(185)'], ['Net assets', '', equity[0], equity[1], equity[2]],
    ['Share capital', '', 10, 10, 10], ['Retained earnings', '', equity[0] - 10, equity[1] - 10, equity[2] - 10], ['Total equity', '', equity[0], equity[1], equity[2]]])}
  <p>Condensed consolidated cash flow statement</p>
  ${table([['', 'Six months ended 30 June 2026 £m', 'Six months ended 30 June 2025 £m'], ['Profit for the period', ...profit], ['Depreciation of property, plant and equipment', 6, 5], ['Amortisation of intangible assets', 2, 2],
    ['Cash generated from operations', 30, 25], ['Purchase of property', '(8)', '(7)'], ['Net cash used in investing activities', '(8)', '(7)'], ['Dividends paid', '(5)', '(4)'], ['Net cash used in financing activities', '(9)', '(8)'], ['Cash and cash equivalents at the end of the period', 30, 20]])}
  </body></html>`;

// A tagged annual report's lines: a year to `pe` and the one before, in £m; 100m shares.
function annual(pe, prev, { eps, revenue, equity }, extra = {}) {
  const columns = [{ label: `12 months to ${pe}`, period_end: pe }, { label: `12 months to ${prev}`, period_end: prev }];
  const at = [{ label: `At ${pe}`, period_end: pe }];
  const line = (concept, values, more) => ({ concept: concept.includes(':') ? concept : `ifrs-full:${concept}`, label: '', kind: 'line', values, ...more });
  return { period_end: pe, scale: 1e6, currency: 'GBP', filing_url: `https://data.fca.org.uk/artefacts/${pe}.zip`, ...extra, statements: {
    income: { columns, lines: [line(CONCEPTS.revenue, revenue), line(CONCEPTS.profitTotal, eps), line('ProfitLossFromOperatingActivities', [44, 40]), line(CONCEPTS.eps, eps, { per_share: { currency: 'GBP', values: eps.map((v) => v / 100) } })] },
    balance: { columns: at, lines: [line(CONCEPTS.equity, [equity]), line('CashAndCashEquivalents', [25]), line('LongtermBorrowings', [-85]), line('NoncurrentLeaseLiabilities', [-10]), line('IntangibleAssetsOtherThanGoodwill', [50])] },
    cashflow: { columns, lines: [line('AdjustmentsForDepreciationExpense', [10, 10]), line('AdjustmentsForAmortisationExpense', [4, 4]), line('DividendsPaidClassifiedAsFinancingActivities', [-10, -9])] },
  } };
}
const rowsOf = (lei, a) => Object.entries(a.statements).flatMap(([statement, s]) => s.lines.map((line) => ({ lei, filing_url: a.filing_url, filed: a.filed, period_end: a.period_end, scale: a.scale, currency: a.currency, statement, columns: s.columns, line })));
// The same half-year as report()'s, as save_statements stores it, with the second quarter printed first.
function savedHalf() {
  const flow = [['2026-04-01', '2026-06-30'], ['2025-04-01', '2025-06-30'], ['2026-01-01', '2026-06-30'], ['2025-01-01', '2025-06-30'], ['2025-01-01', '2025-12-31']].map(([period_start, period_end]) => ({ label: period_end, period_start, period_end }));
  const at = ['2026-06-30', '2025-06-30', '2025-12-31'].map((period_end) => ({ label: period_end, period_start: null, period_end }));
  const line = (concept, values, more) => ({ concept: concept.includes(':') ? concept : `ifrs-full:${concept}`, label: '', kind: 'line', values, ...more });
  const eps = [0.09, 0.08, 0.18, 0.15, 0.31];
  return { period_end: '2026-06-30', scale: 1e6, currency: 'GBP', statements: {
    income: { columns: flow, lines: [line(CONCEPTS.revenue, [61, 51, 120, 100, 210]), line('ProfitLossFromOperatingActivities', [13, 11, 24, 20, 44]), line(CONCEPTS.profitTotal, [9, 8, 18, 15, 31]), line(CONCEPTS.eps, eps.map((v) => v * 100), { per_share: { currency: 'GBP', values: eps } })] },
    balance: { columns: at, lines: [line(CONCEPTS.equity, [230, 200, 215]), line('CashAndCashEquivalents', [30, 20, 25]), line('LongtermBorrowings', [-80, -90, -85]), line('NoncurrentLeaseLiabilities', [-10, -10, -10])] },
    cashflow: { columns: flow, lines: [line('AdjustmentsForDepreciationExpense', [3, 3, 6, 5, 10]), line('AdjustmentsForAmortisationExpense', [1, 1, 2, 2, 4]), line('DividendsPaidClassifiedAsFinancingActivities', [null, null, -5, -4, -10])] },
  } };
}
const FY25 = { eps: [31, 28], revenue: [210, 190], equity: 215 };

describe('lib/halfYear.js', () => {
  it('reads both halves and the year end: statutory lines, not the underlying ones above them', () => {
    const h = halfYear.read(report(), '2026-08-01');
    assert.deepEqual([h.period_end, h.currency, h.scale], ['2026-06-30', 'GBP', 1e6]);
    const m = (o, keys) => keys.map((k) => (o[k] === undefined ? null : Math.round(o[k] / 1e4) / 100));
    assert.deepEqual(m(h.now, ['revenue', 'ebit', 'profitTotal', 'equityTotal', 'cash', 'debt', 'leases', 'da', 'amortisation', 'dividends']), [120, 24, 18, 230, 30, 80, 10, 8, 2, 5]);
    assert.deepEqual(m(h.prior, ['revenue', 'ebit', 'profitTotal', 'dividends']), [100, 20, 15, 4]);
    assert.deepEqual([h.now.eps, h.prior.eps], [0.18, 0.15], 'pence, in pounds');
    assert.deepEqual(m(h.end, ['equityTotal', 'cash', 'debt', 'revenue']), [215, 25, 85, null]);
  });
  it('says why a report has nothing to read', () => {
    assert.throws(() => halfYear.read('<p>Half-year results for the six months ended 30 June 2026. See our website.</p>', '2026-08-01'), /couldn't be read/);
  });
  it('only reads FCA web pages', () => {
    assert.equal(halfYear.isHalfYearUrl('https://data.fca.org.uk/artefacts/NSM/RNS/a.html'), true);
    for (const url of ['https://data.fca.org.uk/artefacts/NSM/RNS/a.pdf', 'https://example.com/artefacts/a.html']) assert.equal(halfYear.isHalfYearUrl(url), false, url);
  });
});

describe('lib/factors.js trailing (ADR-046)', () => {
  const half = (over) => ({ ...halfYear.read(report(over), '2026-08-01'), filed: '2026-08-01' });
  const lines = rowsOf('A', annual('2025-12-31', '2024-12-31', FY25, { filed: '2026-03-10' }));
  const inputs = () => ({ cash: 25e6, debt: 85e6, leases: 10e6, minorities: 0, ebit: 44e6, da: 14e6, amortisation: 4e6, dividends: 10e6 });
  const close = (a, b) => assert.ok(Math.abs(a - b) < 1e-6 * Math.max(1, Math.abs(b)), `${a} is not ${b}`);

  it('adds this half to last year and takes the same half a year before off; the balance sheet is the half-year’s', () => {
    const [p] = trailing(lines, [half()], inputs);
    close(p.eps, 0.34); // 31p + 18p - 15p
    close(p.revenue, 230e6);
    close(p.equity, 230e6);
    close(p.shares, 100e6);
    assert.deepEqual(p.inputs, { cash: 30e6, debt: 80e6, leases: 10e6, minorities: 0, ebit: 48e6, da: 15e6, amortisation: 4e6, dividends: 11e6 });
  });
  it('takes a half-year saved by Claude as it does one read from the page, never its second quarter (ADR-063)', () => {
    const [page] = trailing(lines, [half()], inputs);
    const [p] = trailing(lines, [{ ...halfFigures(savedHalf()), filed: '2026-08-01' }], inputs);
    for (const k of ['revenue', 'eps', 'equity', 'shares']) close(p[k], page[k]);
    for (const k of ['ebit', 'da', 'amortisation', 'dividends', 'cash', 'debt', 'leases']) close(p.inputs[k], page.inputs[k]);
    assert.equal(p.kept.size, 0, 'nothing left on the annual report');
  });
  it('leaves out a report whose year end isn’t the annual report’s', () => {
    assert.deepEqual(trailing(lines, [half({ equity: [230, 200, 190] })], inputs), []);
  });
  it('keeps the annual figure where a half-year one fails its own check', () => {
    const [p] = trailing(lines, [half({ revenue: [120, 210], eps: ['1,800', '1,500'] })], inputs);
    assert.equal(p.revenue, undefined, 'the whole year taken for its half');
    assert.equal(p.eps, undefined, 'EPS that no share count bears out');
    close(p.shares, 100e6);
  });
  it('doesn’t add up halves restated since last year', () => {
    const before = { period_end: '2025-06-30', filed: '2025-08-01', currency: 'GBP', scale: 1e6, now: { revenue: 130e6, eps: 0.15 }, prior: {}, end: {} };
    const p = trailing(lines, [before, half()], inputs).pop();
    assert.equal(p.revenue, undefined);
    close(p.eps, 0.34);
  });

  it('values a company at a date on what was published by then', () => {
    const halves = new Map([['A', trailing(lines, [half()], inputs)]]);
    const at = (date) => compute({ companies: [{ lei: 'A' }], lines: new Map([['A', lines]]), reports: new Map([['A|2025-12-31', inputs()]]), halves, at: date,
      prices: new Map([['A', { latest: { date: date || '2026-12-18', close: 340, currency: 'GBX' }, splits: [] }]]) })[0];
    assert.deepEqual(at('2026-02-28').metrics, {}, 'the annual report was not out');
    const spring = at('2026-04-30');
    assert.deepEqual([spring.as_of.statement, spring.metrics.pe, spring.metrics.pb], ['2025-12-31', 10.97, 1.58]);
    const now = at();
    assert.deepEqual([now.as_of.statement, now.as_of.half_year, now.metrics.pe, now.metrics.pb], ['2026-06-30', true, 10, 1.48]);
    assert.equal(now.metrics.ev_ebit, 8.33); // (340 + 80 + 10 - 30) / 48
    assert.equal(now.metrics.eps_growth, 0.1071, 'no trailing year before it: the annual growth stays');
    assert.deepEqual(at('2026-08-31').metrics, now.metrics);
  });
  it('never takes total EPS for continuing, and names the measures left on the annual report', () => {
    const sold = rowsOf('A', annual('2025-12-31', '2024-12-31', FY25)).concat(rowsOf('A', annual('2025-12-31', '2024-12-31', FY25)).filter((r) => r.line.concept === CONCEPTS.eps)
      .map((r) => ({ ...r, line: { ...r.line, concept: CONCEPTS.epsContinuing, per_share: { currency: 'GBP', values: [0.2, 0.19] } } })));
    const [p] = trailing(sold, [half()], inputs);
    assert.equal(p.eps, undefined);
    const [r] = compute({ companies: [{ lei: 'A' }], lines: new Map([['A', sold]]), reports: new Map([['A|2025-12-31', inputs()]]), halves: new Map([['A', [p]]]), prices: new Map([['A', { latest: { date: '2026-12-18', close: 340, currency: 'GBX' }, splits: [] }]]) });
    assert.equal(r.metrics.pe, 17);
    assert.deepEqual([r.as_of.statement, r.as_of.annual, r.as_of.annual_metrics], ['2026-06-30', '2025-12-31', ['eps', 'earnings_yield', 'pe', 'eps_growth', 'revenue_growth', 'return_on_equity']]);
    // Continuing and total the same: nothing was sold, so the plain EPS will do.
    const same = sold.map((r2) => (r2.line.concept === CONCEPTS.epsContinuing ? { ...r2, line: { ...r2.line, per_share: { currency: 'GBP', values: [0.31, 0.28] } } } : r2));
    close(trailing(same, [half()], inputs)[0].eps, 0.34);
  });
  it('doesn’t take a full year’s profit or dividend for the half’s when nothing else can check it', () => {
    const h = half();
    Object.assign(h.prior, { ebit: 44e6, dividends: 10e6 });
    const [p] = trailing(lines, [h], inputs);
    assert.deepEqual([p.inputs.ebit, p.inputs.dividends, [...p.kept]], [44e6, 10e6, ['ebit', 'dividends']]);
  });
  it('uses a corrected report from the day it was filed', () => {
    const fixed = { ...half({ eps: ['20.0p', '15.0p'], profit: [20, 15] }), filed: '2026-09-10' };
    const halves = new Map([['A', trailing(lines, [half(), fixed], inputs)]]);
    const eps = (at) => compute({ companies: [{ lei: 'A' }], lines: new Map([['A', lines]]), halves, at, prices: new Map([['A', { latest: { date: at, close: 340, currency: 'GBX' }, splits: [] }]]) })[0].metrics.eps;
    assert.deepEqual([eps('2026-08-31'), eps('2026-09-30')], [0.34, 0.36]);
  });
  it('puts half-year EPS and shares on the share count at the date', () => {
    const halves = new Map([['A', trailing(lines, [half()], inputs)]]);
    const [r] = compute({ companies: [{ lei: 'A' }], lines: new Map([['A', lines]]), halves, prices: new Map([['A', { latest: { date: '2026-12-18', close: 34, currency: 'GBX' }, splits: [{ date: '2026-10-01', ratio: 10 }] }]]) });
    assert.deepEqual([r.metrics.pe, r.metrics.market_value], [10, 340e6]);
  });
});

describe('lib/factorHistory.js', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  const LEI = 'FACTORHISTORYTEST001';
  const LINK = 'NSM/RNS/factor-history-test.html';
  const now = new Date('2026-12-22T12:00:00Z');
  let h;
  let pool;
  let stores;
  const clean = async () => {
    for (const t of ['reported_statements', 'nsm_filings', 'half_year_figures', 'factor_history']) await pool.query(`DELETE FROM ${t} WHERE lei = $1`, [LEI]);
    await pool.query("DELETE FROM price_closes WHERE code = 'FHTEST'");
    await pool.query('DELETE FROM factor_history_state');
  };
  before(async () => {
    pool = require('../lib/db').getPool();
    h = require('../lib/factorHistory');
    const [priceStore, statementsStore, cacheStore] = ['priceStore', 'statementsStore', 'cacheStore'].map((s) => require(`../lib/${s}`));
    stores = { priceStore, statementsStore, cacheStore, tradingDay: require('../lib/prices').tradingDay, now };
    await Promise.all([h.ensureSchema(), statementsStore.ensureSchema(), priceStore.splitsFor(['-']), cacheStore.getStates(['-'])]);
    await clean();
    const item = (link, type) => ({ download_link: link, type });
    await cacheStore.write(LEI, [
      { key: 'a', filedAt: '2026-03-10T07:00:00Z', item: item('2025-12-31.zip', 'Annual Financial Report') },
      { key: 'h', filedAt: '2026-08-04T06:00:00Z', item: item(LINK, 'Half-year Financial Report') },
      { key: 'p', filedAt: '2024-08-04T06:00:00Z', item: item('NSM/RNS/x.pdf', 'Half-year Financial Report') },
    ], { size: 1, oldest: new Date('2020-01-01'), replace: true });
    const a = annual('2025-12-31', '2024-12-31', FY25);
    await require('./saveStatements')(statementsStore, LEI, { ...a, filing_url: 'https://data.fca.org.uk/artefacts/2025-12-31.zip', period_type: 'annual', source: 'claude', warnings: [] });
    const closes = [];
    for (let d = Date.parse('2024-12-02'); d <= now; d += 7 * 86400000) closes.push({ code: 'FHTEST', date: new Date(d).toISOString().slice(0, 10), close: 340, volume: 1, currency: 'GBX' });
    await priceStore.saveCloses(closes);
  });
  after(async () => { await clean(); await pool.end(); });

  it('reads each half-year report once, and remembers one it can’t read', async () => {
    const asked = [];
    const run = (fetch) => h.readHalfYears([LEI], { cacheStore: stores.cacheStore, fetch: async (url) => { asked.push(url); return fetch(); } });
    assert.deepEqual(await run(() => { throw new Error('data.fca.org.uk returned 503.'); }), { read: 0, unreadable: 0, failed: 1 });
    assert.deepEqual(await run(() => Buffer.from('<p>nothing</p>')), { read: 0, unreadable: 1, failed: 0 });
    assert.deepEqual(await h.halfYearFigures([LEI]), []);
    await run(() => Buffer.from(report()));
    assert.equal(asked.length, 2, 'not asked for again');
    await pool.query('UPDATE half_year_figures SET reader_version = 0 WHERE lei = $1', [LEI]);
    assert.deepEqual(await run(() => Buffer.from(report())), { read: 1, unreadable: 0, failed: 0 });
    assert.deepEqual([...new Set(asked)], [`https://data.fca.org.uk/artefacts/${LINK}`], 'no PDF');
    const [row] = await h.halfYearFigures([LEI]);
    assert.deepEqual([row.period_end, row.filed, row.now.revenue], ['2026-06-30', '2026-08-04', 120e6]);
  });

  it('stores each month on what was out by then, and only works it out again when something changed', async () => {
    const companies = [{ lei: LEI, kind: 'company', sector: 'Industrials', code: 'FHTEST' }];
    assert.equal(await h.update(companies, stores), 60);
    const months = await h.history(LEI);
    const at = (month) => months.find((r) => r.month === month);
    assert.equal(months[0].month, '2025-06-30', 'nothing to say before six months of prices');
    assert.equal(months[months.length - 1].month, '2026-11-30');
    assert.equal(at('2026-02-28').metrics.pe, undefined);
    assert.deepEqual([at('2026-03-31').metrics.pe, at('2026-03-31').as_of.statement], [10.97, '2025-12-31']);
    assert.equal(at('2026-07-31').metrics.pe, 10.97);
    assert.deepEqual([at('2026-08-31').metrics.pe, at('2026-08-31').as_of.half_year], [10, true]);
    assert.ok('results_reaction' in at('2026-08-31').metrics);

    assert.equal(await h.update(companies, stores), 0);
    await stores.priceStore.saveCloses([{ code: 'FHTEST', date: '2026-12-18', close: 341, volume: 1, currency: 'GBX' }]);
    assert.equal(await h.update(companies, stores), 0, 'a new close is not in any past month');
    assert.equal(await h.update([{ ...companies[0], sector: 'Energy' }], stores), 60);
    assert.equal((await h.history(LEI))[0].sector, 'Energy');

    // A results filing that arrives late, a second call during a run, and a month that has left the window.
    await pool.query("INSERT INTO factor_history (lei, month, data) VALUES ($1, '2021-11-30', '{}')", [LEI]);
    await pool.query("INSERT INTO nsm_filings (lei, key, filed_at, item) VALUES ($1, 'late', '2025-08-05', '{\"type\":\"Half-year Financial Report\"}')", [LEI]);
    const [first, second] = await Promise.all([h.update(companies, stores), h.update([{ ...companies[0], sector: 'Materials' }], stores)]);
    assert.deepEqual([first, second], [120, 0], 'one run, twice round');
    const after = await h.history(LEI);
    assert.equal(after[0].sector, 'Materials');
    assert.ok(after[0].month > '2021-11-30');
    assert.ok('results_reaction' in after.find((r) => r.month === '2025-08-31').metrics);

    // A corrected filing keeps what only the first one gave.
    await pool.query("INSERT INTO half_year_figures (filing_url, lei, filed, figures, reader_version) VALUES ('https://data.fca.org.uk/artefacts/fix.html', $1, '2026-09-10', $2, 1)",
      [LEI, { period_end: '2026-06-30', currency: 'GBP', scale: 1e6, now: { revenue: 125e6 }, prior: {}, end: {} }]);
    const rows = await h.halfYearFigures([LEI]);
    assert.deepEqual(rows.map((r) => [r.filed, r.now.revenue, r.now.equityTotal]), [['2026-08-04', 120e6, 230e6], ['2026-09-10', 125e6, 230e6]]);
  });

  it('uses a half-year Claude saves in place of the page reader’s, and works the months out again (ADR-063)', async () => {
    const companies = [{ lei: LEI, kind: 'company', sector: 'Materials', code: 'FHTEST' }];
    await h.update(companies, stores);
    assert.equal(await h.update(companies, stores), 0);
    const s = savedHalf();
    s.statements.income.lines[0].values[2] = 130;
    await require('./saveStatements')(stores.statementsStore, LEI, { ...s, filing_url: `https://data.fca.org.uk/artefacts/${LINK}`, period_type: 'half-year', source: 'claude', warnings: [] });
    assert.deepEqual((await h.halfYearFigures([LEI])).map((r) => [r.filed, r.now.revenue]), [['2026-08-04', 130e6]]);
    assert.equal((await h.reportCounts([LEI])).get(LEI), 3, 'one report read both ways counts once');
    assert.equal(await h.update(companies, stores), 60);
    assert.deepEqual((await h.history(LEI)).find((r) => r.month === '2026-08-31').as_of.half_year, true);
  });
});
