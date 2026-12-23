// Browser test of the pages (ADR-038): the real server.js, index.html, app.js and chart.js in headless
// Chromium, with a fake NSM. The main page keeps its watchlist in the browser; what needs the database
// (charts, five-year tables, betas) runs on pages of their own with stand-in answers.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const PORT = 48176;
const BASE = `http://localhost:${PORT}`;
const FE = '5299008VJFXCUD2EG312'; // in config/watchlist.js with no name, so the FCA name is shown tidied
const ED = '549300HV0VXCRONER808';
const TESCO = '2138002P5RNKC5W2JZ46'; // not on the watchlist: added by name (ADR-011)
const DAY = 86400000;

const ago = (ms) => new Date(Date.now() - ms).toISOString();
const ITEMS = {
  [FE]: [
    { headline: 'Annual Report 2026', type: 'Annual Financial Report', at: 60 * 60 * 1000 },
    { headline: 'Dividend Declaration', type: 'Dividend Declaration', at: DAY + 60 * 60 * 1000 },
    { headline: 'Portfolio Update', type: 'Portfolio Update', at: 10 * DAY },
    { headline: 'Half-year Report 2025', type: 'Half-year Financial Report', at: 200 * DAY },
  ],
  [ED]: [
    { headline: 'Transaction in Own Shares', type: 'Transaction in Own Shares', at: 2 * 60 * 60 * 1000 },
    { headline: 'Half-Year Results', type: 'Half-year Financial Report', at: 3 * DAY },
  ],
  [TESCO]: [
    { headline: 'Q3 Trading Statement', type: 'Trading Statement', at: 60 * 60 * 1000 },
    { headline: 'Transaction in Own Shares', type: 'Transaction in Own Shares', at: 2 * 60 * 60 * 1000 },
    { headline: 'Form 8.3 - Some Target plc', type: 'Form 8.3', at: 3 * 60 * 60 * 1000 },
    { headline: 'Final Results', type: 'Final Results', at: 5 * DAY },
  ],
};
const COMPANY = { [FE]: 'MERCHANTS TRUST PLC(THE);', [ED]: 'Edinburgh Investment Trust plc', [TESCO]: 'TESCO PLC;' };

function fakeNsm(body) {
  const criteria = (body.criteriaObj && body.criteriaObj.criteria) || [];
  const leiCrit = criteria.find((c) => c.name === 'company_lei');
  // A name search (/api/lookup) has the name first and no LEI.
  const byName = leiCrit && !leiCrit.value[1] && /tesco/i.test(leiCrit.value[0]);
  const lei = byName ? TESCO : leiCrit && leiCrit.value[1];
  const items = body.from > 0 ? [] : (ITEMS[lei] || []).map((it, i) => {
    const when = ago(it.at);
    return { _source: { lei, company: COMPANY[lei], headline: it.headline, type: it.type, disclosure_id: `${lei}-${i}`, publication_date: when, submitted_date: when, download_link: `NSM/test/${lei}-${i}.pdf` } };
  });
  return { hits: { hits: items } };
}

describe('frontend (browser)', () => {
  let httpServer;
  let browser;
  let page;
  const problems = [];

  before(async () => {
    process.env.PORT = String(PORT);
    delete process.env.APP_PASSWORD;
    delete process.env.DATABASE_URL;
    global.fetch = async (url, opts) => ({ ok: true, status: 200, json: async () => fakeNsm(JSON.parse(opts.body)) });
    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));

    const { chromium } = require('playwright');
    browser = await chromium.launch();
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    // Filing links point at data.fca.org.uk; never leave the machine.
    await context.route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 200, body: 'ok' }));
    page = await context.newPage();
    page.on('console', (m) => { if (m.type() === 'error') problems.push(m.text()); });
    page.on('pageerror', (e) => problems.push(e.message));
  });

  after(async () => {
    if (browser) await browser.close();
    await new Promise((resolve) => httpServer.close(resolve));
  });

  const count = (sel) => page.locator(sel).count();
  const texts = (sel) => page.locator(sel).allTextContents();
  const rows = () => count('#body .f');
  const shown = (n) => page.waitForFunction((k) => document.querySelectorAll('#body .f').length === k, n);
  const railItem = (name) => `#rail a[data-f="rail-${name}"]`;

  it('opens on the Overview, with companies in groups and nothing new on a first visit', async () => {
    await page.goto(`${BASE}/`);
    await page.waitForSelector('#new >> text=No new filings.');
    assert.equal(await page.textContent('#head h1'), 'Overview');
    assert.match(await page.textContent('#shortlist'), /Star a company to keep it here/);
    assert.match(await page.textContent(railItem('Investment trusts')), /^Investment trusts\d+$/);
    assert.equal(await page.getAttribute('.top nav a[data-view="companies"]', 'aria-current'), 'page');
    assert.equal(await page.isHidden('#nav-indices'), true, 'no Indices page without index prices');
    assert.equal(await page.evaluate(async () => { await document.fonts.ready; return document.fonts.check('16px Archivo'); }), true, 'its own font is served');
  });

  it('lists filings by day with tidy names, routine ones left out until asked for', async () => {
    await page.click('.top nav a[data-view="filings"]');
    await shown(4); // the 200-day filing is outside 30 days, the buyback is routine
    assert.match(page.url(), /\?view=filings$/);
    assert.equal(await page.textContent('#status'), '4 filings');
    assert.ok((await texts('#body h2.day')).includes('Today'));
    assert.ok((await texts('#body .co')).includes('Merchants Trust PLC'));
    assert.equal(await page.textContent('.f:has-text("Half-Year Results") .ty'), 'Half-year results');
    assert.match(await page.textContent('.f time >> nth=0'), /^\d\d:\d\d$/, 'a 24-hour time in any locale');
    await page.check('#rail [data-routine]');
    await shown(5);
    await page.reload(); // remembered
    await shown(5);
    await page.uncheck('#rail [data-routine]');
    await shown(4);
  });

  it('filters by type and search without new requests, and keeps them in the URL', async () => {
    let requests = 0;
    const onRequest = (r) => { if (r.url().includes('/api/reports')) requests++; };
    page.on('request', onRequest);
    await page.click(railItem('Dividends'));
    assert.equal(await rows(), 1);
    await page.click(railItem('Results'));
    assert.equal(await rows(), 2);
    assert.match(page.url(), /type=results/);
    await page.click(railItem('All types'));
    const search = async (text) => { await page.fill('#search', text); await page.waitForSelector(`#search-results .all:has-text("${text}")`); };
    await search('portfolio');
    await page.click('#search-results .all');
    assert.equal(await rows(), 1);
    assert.match(page.url(), /q=portfolio/);
    assert.equal(await page.isHidden('#search-results'), true);
    await search('nothing like this');
    await page.keyboard.press('Enter');
    assert.match(await page.textContent('#body'), /Matching “nothing like this”.*No filings match in the last 30 days/s);
    await page.click('#clear-search');
    assert.equal(await page.inputValue('#search'), '');
    assert.equal(await rows(), 4);
    page.off('request', onRequest);
    assert.equal(requests, 0);
  });

  it('finds a company by ticker from the keyboard, and edits tickers', async () => {
    await page.keyboard.press('Escape');
    await page.evaluate(() => document.activeElement.blur());
    await page.keyboard.press('/');
    await page.keyboard.type('mrch');
    await page.waitForSelector('#search-results a:has-text("Merchants Trust PLC")');
    await page.keyboard.press('ArrowDown');
    assert.match(await page.evaluate(() => document.activeElement.textContent), /Merchants Trust PLC MRCH/);
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter'); // the first result
    assert.equal(await page.textContent('#company-name'), 'Merchants Trust PLC ');
    assert.match(await page.textContent('.chead .sub'), /^MRCH, Investment trusts$/);

    await page.click('#settings-button');
    await page.click('#edit-company-open');
    const input = page.locator(`.edit-company-ticker[data-lei="${ED}"]`);
    await input.fill(' edx ');
    await input.dispatchEvent('change');
    assert.equal(await input.inputValue(), 'EDX');
    await page.keyboard.press('Escape');
    assert.equal(await page.isHidden('#edit-company-overlay'), true);
    await page.click('.chead .sub a');
    await page.waitForSelector('table.rt');
    assert.match(await page.textContent(`tr[data-lei="${ED}"]`), /EDX/);
    const names = await texts('table.rt .nm');
    assert.deepEqual(names, [...names].sort((x, y) => x.localeCompare(y)), 'trusts sorted by name');
  });

  it('shows filings since tracking began as new; opening one marks it seen', async () => {
    await page.evaluate(() => localStorage.setItem('rns-tracking-since', new Date(Date.now() - 30 * 86400000).toISOString()));
    await page.goto(`${BASE}/`);
    await page.waitForSelector('#new table');
    assert.deepEqual(await texts('#new .nm'), ['Merchants Trust PLC', 'Edinburgh Investment Trust plc'], 'one row a company, latest first');
    assert.match(await page.textContent(`#new tr[data-lei="${FE}"]`), /Annual Report 2026.*and 2 more/);
    await page.goto(`${BASE}/?view=filings`);
    await shown(4);
    assert.equal(await count('#body .f.new'), 4);
    const popup = page.waitForEvent('popup');
    await page.click('#body .f.new a.hl >> nth=0');
    await (await popup).close();
    assert.equal(await count('#body .f.new'), 3);
    await page.reload();
    await shown(4);
    assert.equal(await count('#body .f.new'), 3);
    assert.equal(await page.textContent('#status'), '4 filings, 3 new');
  });

  it('Mark all as seen clears the new filings and they stay cleared', async () => {
    await page.goto(`${BASE}/`);
    await page.click('#mark-seen');
    await page.waitForSelector('#new >> text=No new filings.');
    await page.reload();
    await page.waitForSelector('#new >> text=No new filings.');
    assert.equal(await count('#mark-seen'), 0);
  });

  it('opens a company from its row, with a year of filings; Back returns to the list', async () => {
    await page.click(railItem('Investment trusts'));
    await page.click(`tr[data-lei="${FE}"] td >> nth=1`); // anywhere on the row
    await page.waitForSelector('#latest .mini');
    assert.match(page.url(), new RegExp(`trust=${FE}$`));
    assert.equal(await page.getAttribute('#company-name', 'title'), `LEI ${FE}`);
    assert.equal(await count('#latest .mini'), 3);
    await page.click('.tabs a[data-f="tab-filings"]');
    await shown(4);
    assert.equal(await page.inputValue('[data-f="period"]').then((v) => /days=/.test(v)), true);
    await page.goBack();
    await page.goBack();
    assert.equal(await page.textContent('#head h1'), 'Investment trusts');
    assert.equal(await page.isVisible(`tr[data-lei="${FE}"]`), true);
    await page.goForward();
    assert.equal(await page.textContent('#company-name'), 'Merchants Trust PLC ');
  });

  it('opens links saved before the redesign', async () => {
    await page.goto(`${BASE}/?trust=${FE}&type=results`);
    await shown(2);
    assert.equal(await page.getAttribute('.tabs a[data-f="tab-filings"]', 'aria-current'), 'page');
    await page.goto(`${BASE}/?type=dividends&days=30`);
    await shown(1);
    assert.equal(await page.textContent('#head h1'), 'Filings');
    await page.goto(`${BASE}/?view=screen`);
    await page.waitForSelector('#shortlist');
    await page.goto(`${BASE}/?kind=company&trust=${FE}`);
    await page.waitForSelector('#latest .mini');
  });

  it('offers 5 years and draws long lists in batches', async () => {
    // Stand in for a 5-year answer; the real server path is covered in test/fetchReports.test.js.
    let askedDays;
    await page.route('**/api/reports', (route) => {
      askedDays = route.request().postDataJSON().days;
      const reports = Array.from({ length: 700 }, (_, i) => ({
        lei: FE, company: 'MERCHANTS TRUST PLC(THE);', title: `Filing ${i}`, category: 'Portfolio Update',
        url: `https://data.fca.org.uk/${i}`, publishedAt: new Date(Date.now() - (i + 1) * 2 * 86400000).toISOString(),
      }));
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ reports, days: 1825 }) });
    });
    try {
      await page.goto(`${BASE}/?view=filings`);
      await page.waitForSelector('#body .f');
      await page.selectOption('[data-f="period"]', { label: 'Last 5 years' });
      await shown(300);
      assert.equal(askedDays, '1825');
      assert.match(await page.textContent('#status'), /^700 filings/);
      assert.match(page.url(), /days=1825/);
      await page.click('#feed-more');
      assert.equal(await rows(), 600);
      await page.click('#feed-more');
      assert.equal(await rows(), 700);
      assert.equal(await count('#feed-more'), 0);
      await page.selectOption('[data-f="period"]', { label: 'Last 30 days' });
    } finally {
      await page.unroute('**/api/reports');
    }
  });

  it('adds a company by name, and moves a trust to the companies', async () => {
    await page.goto(`${BASE}/`);
    await page.click('[data-add-company]');
    assert.equal(await page.isChecked('input[name="add-kind"][value="company"]'), true);
    await page.fill('#lookup-input', 'tesco');
    await page.waitForSelector('.lookup-result');
    assert.equal(await page.textContent('.lookup-result .lookup-name'), 'Tesco PLC');
    await page.click('.lookup-result');
    await page.waitForFunction(() => document.getElementById('lookup-status').textContent.startsWith('Added Tesco PLC'));
    // An LEI watched as a trust is offered a move, not added twice.
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); d.accept(); });
    await page.fill('#lei-input', ED);
    await page.click('#add-company-form button[type="submit"]');
    await page.keyboard.press('Escape');
    assert.match(asked, /already watched as a trust\. Move it to companies\?/);
    const kinds = await page.evaluate(() => JSON.parse(localStorage.getItem('rns-watchlist')).filter((c) => c.kind === 'company').map((c) => c.lei).sort());
    assert.deepEqual(kinds, [TESCO, ED].sort());

    await page.click(railItem('Consumer Staples'));
    await page.waitForSelector(`tr[data-lei="${TESCO}"]`);
    // Trading Statement and Final Results; the buyback is routine, Form 8.3 never arrives.
    await page.goto(`${BASE}/?view=filings&group=Consumer+Staples`);
    await shown(2);
    await page.click(railItem('Trading updates'));
    assert.equal(await rows(), 1);
    assert.match(page.url(), /group=Consumer\+Staples/, 'the group stays with the type');
  });

  it('shows key figures with links and trend lines on Financials, and downloads them as CSV', async () => {
    const row = (period, type, nav, disc, url) => ({
      lei: FE, filing_url: `https://data.fca.org.uk/artefacts/NSM/RNS/${url}.html`, period_end: period, period_type: type,
      figures: { nav_per_share: { value: nav, unit: 'p' }, discount: { value: disc, unit: '%' } },
      extras: [{ name: 'Net assets', value: 830, unit: '£m' }], saved_at: '2026-12-19T10:00:00.000Z',
    });
    const figures = [row('2026-07-31', 'half-year', 561, -4.2, 'h1'), row('2026-01-31', 'annual', 540.5, -6.1, 'fy')];
    figures[1].extras.push({ name: '=HYPERLINK("http://x")', value: 1, unit: '%' });
    await page.route('**/api/figures?*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, figures }) }));
    try {
      await page.goto(`${BASE}/?trust=${FE}`);
      await page.click('.tabs a[data-f="tab-financials"]');
      await page.waitForSelector('.figures-table');
      assert.deepEqual(await texts('.figures-group th'), ['Performance', 'Discount & buybacks', 'Other reported figures']);
      const line = '.figures-table tbody tr:not(.figures-group)';
      assert.deepEqual(await texts(`${line} th[scope="row"]`), ['NAV per share', 'Discount (−) / premium', '=HYPERLINK("http://x")', 'Net assets']);
      assert.deepEqual(await page.locator(`${line} >> nth=0`).locator('td a').allTextContents(), ['561p', '540.5p']);
      assert.equal(await page.getAttribute(`${line} >> nth=0 >> td a >> nth=0`, 'href'), 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html');
      assert.equal(await page.textContent(`${line} >> nth=3 >> td a >> nth=0`), '£830m');
      assert.equal(await page.textContent(`${line} >> nth=2 >> td >> nth=1`), '–', 'missing value shows a dash');
      assert.equal(await count('.figures-table .figure-trend'), 3);

      await page.click('#settings-button');
      assert.equal(await page.isVisible('#export-figures'), true);
      const download = page.waitForEvent('download');
      await page.click('#export-figures');
      const csv = require('fs').readFileSync(await (await download).path(), 'utf8');
      const lines = csv.trim().split('\n');
      assert.equal(lines[0], 'Company,Ticker,LEI,Period end,Period type,Figure,Value,Unit,Filing URL,Saved at');
      assert.equal(lines.length, 1 + 7);
      assert.ok(lines.some((l) => l.includes('"\'=HYPERLINK(""http://x"")"')), 'formula-looking text is quoted');
      assert.ok(lines.some((l) => l.includes(',Discount (−) / premium,-4.2,%,')), 'negative numbers stay numbers');
      assert.match(lines[1], /^Merchants Trust PLC,MRCH,5299008VJFXCUD2EG312,2026-07-31,half-year,NAV per share,561,p,/);
    } finally {
      await page.unroute('**/api/figures?*');
    }
  });

  it('groups trust figures into analyst sections and calculates dividend and reserve cover (ADR-014)', async () => {
    const P = (value, unit) => ({ value, unit });
    const figures = [
      { lei: FE, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html', period_end: '2026-07-31', period_type: 'half-year', extras: [],
        figures: { revenue_return_per_share: P(18, 'p'), dividend_per_share: P(15, 'p'), revenue_reserve_per_share: P(22, 'p'), borrowings: P(117.3, '£m'), shares_bought_back: P(4.4, '£m'), ongoing_charge: P(0.5, '%') } },
      { lei: FE, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/fy.html', period_end: '2026-01-31', period_type: 'annual', extras: [],
        figures: { revenue_return_per_share: P(30.6, 'p'), dividend_per_share: P(29.5, 'p'), revenue_reserve_per_share: P(20.3, 'p'), net_assets: P(964.5, '£m') } },
      { lei: FE, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/fy0.html', period_end: '2025-01-31', period_type: 'annual', extras: [],
        figures: { revenue_return_per_share: P(29.4, 'p'), dividend_per_share: P(0.29, '£') } },
    ];
    await page.route('**/api/figures?*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, figures }) }));
    try {
      await page.goto(`${BASE}/?trust=${FE}&tab=financials`);
      await page.waitForSelector('.figures-table');
      assert.deepEqual(await page.locator('.figures-group th').allTextContents(), ['Performance', 'Income', 'Gearing', 'Discount & buybacks', 'Other reported figures']);
      const cells = async (label) => page.locator('.figures-table tr', { has: page.locator(`th[scope="row"]:text-is("${label}")`) }).locator('td:not(.figure-trend-cell)').allTextContents();
      assert.deepEqual(await cells('Dividend cover'), ['1.2x', '1.04x', '–'], 'blank when units differ');
      assert.deepEqual(await cells('Revenue reserve cover'), ['0.75x', '0.69x', '–'], 'half-year uses the latest annual dividend');
      assert.equal(await count('.figures-table .figures-calc'), 4);
      assert.deepEqual(await page.locator('.figures-table tbody >> nth=4').locator('th[scope="row"]').allTextContents(), ['Ongoing charge']);
    } finally {
      await page.unroute('**/api/figures?*');
    }
  });

  it('has no Financials tab when nothing is saved', async () => {
    await page.goto(`${BASE}/?trust=${FE}&tab=financials`);
    await page.waitForFunction(() => companyData.figures.data);
    await page.waitForSelector('#latest'); // the Overview instead
    assert.deepEqual(await texts('.tabs a'), ['Overview', 'Filings']);
  });

  it('shows a company\'s statements as printed, one filing at a time (ADR-024)', async () => {
    const cols = [{ label: '26 weeks to 2026-08-29', period_end: '2026-08-29' }, { label: '26 weeks to 2025-08-30', period_end: '2025-08-30' }];
    const st = (title, lines) => ({ title, columns: cols, lines });
    const half = {
      lei: TESCO, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html', period_end: '2026-08-29', period_type: 'half-year', source: 'claude', currency: 'GBP', scale: 1000000, warnings: [],
      statements: {
        income: st('Group income statement', [
          { label: 'Continuing operations', kind: 'heading', values: [null, null] },
          { label: 'Revenue', kind: 'line', values: [37353, 35000] },
          { label: 'Cost of sales', kind: 'line', values: [-34000, -32000.5] },
          { label: 'Gross profit', kind: 'subtotal', values: [3353, 2999.5], sum_of: [1, 2] },
        ]),
        balance: st('Group balance sheet', [{ label: 'Net assets', kind: 'total', values: [11594, null], sum_of: [] }]),
        cashflow: st('Group cash flow statement', [{ label: 'Cash generated from operations', kind: 'line', values: [2000, 1800] }]),
      },
    };
    const annual = { ...half, filing_url: 'https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_X-2026-02-28.zip', period_end: '2026-02-28', period_type: 'annual', readings: 2,
      warnings: ['Balance sheet: something to check.'], grades: { income: { grade: 1 }, balance: { grade: 2 }, cashflow: { grade: null } }, statements: { ...half.statements, income: st('Income statement', [{ label: 'Revenue', kind: 'line', values: [70000, 69000] }]) } };
    await page.route('**/api/statements?*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, statements: [half, annual] }) }));
    const rowsText = (n) => page.locator('.stmt-table').nth(n).locator('tbody tr')
      .evaluateAll((trs) => trs.map((tr) => [...tr.children].filter((c) => !c.querySelector('.yg')).map((c) => c.textContent.trim()).join(' | ')));
    try {
      await page.goto(`${BASE}/?trust=${TESCO}&tab=financials`);
      await page.waitForSelector('.stmt-table', { state: 'attached' });
      assert.deepEqual(await page.locator('details.st summary').allTextContents(), ['Group income statement', 'Group balance sheet', 'Group cash flow statement']);
      assert.deepEqual(await page.locator('.stmt-table >> nth=0 >> thead th:not(:has(.yg))').allTextContents(), ['Line', '26 weeks to Aug 29, 2026', '26 weeks to Aug 30, 2025']);
      assert.deepEqual(await rowsText(0), ['Continuing operations', 'Revenue | 37,353 | 35,000', 'Cost of sales | (34,000.0) | (32,000.5)', 'Gross profit | 3,353.0 | 2,999.5']);
      assert.equal(await page.getAttribute('.stmt-table >> nth=0 >> tbody tr >> nth=3', 'class'), 'stmt-subtotal');
      assert.deepEqual(await rowsText(1), ['Net assets | 11,594 | '], 'blank where nothing is printed');
      assert.match(await page.textContent('#financials .hint'), /As printed, in £ millions/);
      assert.equal(await page.getAttribute('.stmt-bar a', 'href'), half.filing_url);

      await page.click('details.st >> nth=0 >> summary');
      await page.waitForFunction(() => openStatements.size === 1); // the browser reports the opening a moment later
      await page.selectOption('#statement-filing', annual.filing_url);
      await page.waitForSelector('.stmt-warnings');
      assert.deepEqual(await rowsText(0), ['Revenue | 70,000 | 69,000']);
      assert.equal(await page.isVisible('.stmt-table >> nth=0'), true, 'an opened statement stays open for the next filing');
      assert.equal(await page.textContent('.stmt-warnings'), 'Balance sheet: something to check.');
      assert.deepEqual(await page.locator('details.st summary').allTextContents(), ['Income statement Read twice', 'Group balance sheet Needs checking', 'Group cash flow statement Read twice']);
      assert.match(await page.textContent('#statement-filing option:checked'), /^Annual to [^·]*$/);
    } finally {
      await page.unroute('**/api/statements?*');
    }
  });

  it('lists the annual reports waiting for Claude in Background jobs, and stops polling once closed (ADR-027, ADR-062)', async () => {
    let calls = 0;
    let paused = false;
    let idle = false;
    await page.route('**/api/jobs', (route) => {
      calls++;
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, refresh: { running: null, next: null, last: { trigger: 'scheduled', started: '2026-12-22T07:15:00Z', finished: '2026-12-22T07:20:00Z', companies: 300, done: 300, failed: 93, errors: { 'NSM search API returned 403': 90, 'NSM search API returned 404': 3 } } }, reports: {
        paused,
        running: idle ? null : { trigger: 'nightly', started: '2026-12-22T02:30:00Z', companies: 300, done: 112, failed: 2, current: { lei: 'X', name: 'TESCO PLC' } },
        last: { trigger: 'startup', started: '2026-12-21T09:14:00Z', finished: '2026-12-21T09:20:00Z', companies: 300, failed: 1 },
        next: '2026-12-23T02:30:00Z',
        waiting: { halfYears: 1200, again: 3, annual: [{ lei: 'Y', name: 'SHELL <b>PLC</b>', url: 'https://data.fca.org.uk/artefacts/x.zip', period_end: '2025-12-31' }, { lei: 'Z', name: 'IWG', url: 'https://data.fca.org.uk/artefacts/x.pdf', period_end: null, filed: '2026-03-17' }] },
      } }) });
    });
    try {
      await page.goto(`${BASE}/`);
      await page.click('#settings-button');
      await page.click('#jobs-button');
      await page.waitForSelector('#jobs progress');
      assert.equal(await page.getAttribute('#jobs progress', 'value'), '112');
      const text = await page.textContent('#jobs');
      assert.deepEqual(await page.locator('#jobs .job-head .state').allTextContents(), ['93 failed', 'Checking']);
      assert.match(text, /112 of 300 companies · TESCO PLC/);
      assert.match(text, /Why 93 companies failed/);
      assert.match(text, /90 companies: NSM search API returned 403/);
      assert.match(text, /3 companies: NSM search API returned 404/);
      assert.match(text, /2 annual, 1,200 half-year, 3 for another reading\. Ask Claude to read themSHELL <b>PLC<\/b>, annual to Dec 31, 2025 · FilingIWG, annual, filed Mar 17, 2026 · Filing/);
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("jobs")).overflowY), "auto", "the panel body scrolls inside its card");
      await page.click('#jobs-waiting summary');
      // Pause posts the action; the panel then shows the paused state from /api/jobs.
      assert.equal(await page.textContent('#jobs-pause'), 'Pause');
      let posted;
      await page.route('**/api/jobs/pause', (route) => {
        posted = route.request().postDataJSON();
        paused = posted.action === 'pause';
        route.fulfill({ contentType: 'application/json', body: '{"paused":true}' });
      });
      await page.click('#jobs-pause');
      await page.waitForFunction(() => document.querySelector('#jobs-pause').textContent === 'Resume');
      assert.deepEqual(posted, { action: 'pause' });
      assert.equal(await page.evaluate(() => document.getElementById('jobs-waiting').open), true, 'an opened list stays open when the panel is redrawn');
      idle = true;
      paused = false;
      await page.waitForFunction(() => /1,205 to read/.test(document.getElementById('jobs').textContent));
      assert.equal(await page.locator('#jobs button').count(), 0);
      await page.unroute('**/api/jobs/pause');
      await page.keyboard.press('Escape');
      assert.equal(await page.isHidden('#jobs-overlay'), true);
      await page.waitForTimeout(3500);
      const after = calls;
      await page.waitForTimeout(3500);
      assert.equal(calls, after, 'no polling once hidden');
    } finally {
      await page.unroute('**/api/jobs');
    }
  });

  it('ADR-070: a report whose three readings differ is settled in Background jobs, and a pick outlives the redraw', async () => {
    const url = 'https://data.fca.org.uk/artefacts/x.zip';
    let settled = false;
    let posted;
    await page.route('**/api/jobs', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, refresh: { running: null, next: null, last: null }, reports: { running: null, last: null, next: null, paused: false,
      waiting: { halfYears: 0, annual: [], again: 0, settle: settled ? [] : [{ lei: 'Y', name: 'SHELL <b>PLC</b>', filing_url: url, period_end: '2025-12-31', differ: [], rows: [{ id: 4, statement: 'income', label: 'Revenue', columns: ['2025', '2024'], tags: false, readings: [{ values: [1200.5, 9] }, { values: [-1200.5, 9] }, { values: [null, null] }] }] }] } } }) }));
    await page.route('**/api/jobs/settle', (route) => { posted = route.request().postDataJSON(); settled = true; route.fulfill({ contentType: 'application/json', body: '{"ok":true}' }); });
    try {
      await page.goto(`${BASE}/`);
      await page.click('#settings-button');
      await page.click('#jobs-button');
      await page.click('#jobs-settle summary');
      assert.match(await page.textContent('#jobs-settle'), /SHELL <b>PLC<\/b>.*Income statement: Revenue \(2025 \| 2024\)/s);
      assert.deepEqual(await page.locator('.settle option').allTextContents(), ['Pick a reading', '1,200.5 | 9', '-1,200.5 | 9', 'No such row']);
      await page.selectOption('.settle select', '2');
      await page.waitForTimeout(3500);
      assert.equal(await page.inputValue('.settle select'), '2');
      await page.click('[data-settle="save"]');
      await page.waitForSelector('#jobs-settle', { state: 'detached' });
      assert.deepEqual(posted, { lei: 'Y', url, picks: { 4: 2 } });
    } finally {
      await page.unroute('**/api/jobs');
      await page.unroute('**/api/jobs/settle');
      await page.keyboard.press('Escape');
    }
  });

  it('ADR-040: Data integrity shows what is missing and requests it, without the splash', async () => {
    let running = null;
    let posted = 0;
    const report = () => ({
      checks: { fca: { ok: true, ms: 420, at: '2026-12-22T10:00:00Z' }, prices: { ok: false, ms: 90, error: 'EODHD rejected the API key (HTTP 401).' } },
      filings: { companies: 367, refreshed: '2026-12-22T07:16:00Z', missing: posted ? [] : [{ lei: 'X', name: 'TESCO <b>PLC</b>', reason: 'last refresh failed' }] },
      prices: { from: '2021-12-22', to: '2026-12-21', pct: posted ? 99.9 : 98.2, stored: 440000, expected: 448000, unavailable: 210, missing: posted ? 0 : 7790,
        gaps: posted ? [] : [{ name: 'AEP Plantations', code: 'AEP', missing: 7790, from: '2024-03-01', to: '2026-12-21' }], unfetched: [], notListed: ['Pacific Assets'], unusual: ['LIVE (ETF)'], indexError: 'EODHD returned no closes', noData: [], noTicker: [], calls: posted ? 0 : 2 },
      reportsWaiting: 3, running, last: posted && !running ? { started: '2026-12-22T10:00:00Z', filings: { companies: 1, failed: 0, errors: {} }, prices: { saved: 7580, unavailable: 210, calls: 2, errors: [] } } : null,
    });
    await page.route('**/api/integrity', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(report()) }));
    await page.route('**/api/integrity/request', (route) => {
      posted++;
      running = { step: 'prices', trigger: 'missing data', companies: 2, done: 1, failed: 0 };
      route.fulfill({ status: 202, contentType: 'application/json', body: '{"started":true}' });
    });
    await page.route('**/api/refresh', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ running, last: null, next: null }) }));
    try {
      await page.goto(`${BASE}/`);
      await page.click('#settings-button');
      await page.click('#integrity-button');
      await page.waitForSelector('#integrity-request');
      const text = await page.textContent('#integrity');
      for (const part of [/Some data is missing/, /FCA connection\s*OK/, /Annual reports read.*3 to read/, /Price feed connection.*rejected the API key.*?Problem/, /366 of 367 companies/, /98\.2% of closing prices/, /FTSE All-Share.*EODHD returned no closes/, /LIVE \(ETF\)/, /TESCO <b>PLC<\/b>: last refresh failed/, /AEP Plantations/, /about 2 EODHD calls/, /Pacific Assets/]) assert.match(text, part);
      await page.click('#integrity-request');
      await page.waitForSelector('#integrity progress');
      assert.match(await page.textContent('#integrity'), /Requesting prices: 1 of 2 requests/);
      assert.equal(await page.isHidden('#refresh-splash'), true);
      running = null;
      await page.waitForFunction(() => /Nothing to request/.test(document.getElementById('integrity').textContent));
      assert.match(await page.textContent('#integrity'), /7,580 closes saved · 210 not available/);
      assert.equal(posted, 1);
    } finally {
      for (const u of ['**/api/integrity', '**/api/integrity/request', '**/api/refresh']) await page.unroute(u);
      await page.keyboard.press('Escape');
    }
  });

  it('ADR-031: covers the site with a splash screen while the FCA refresh runs, then loads', async () => {
    let running = { trigger: 'startup', started: '2026-12-22T07:15:00Z', companies: 300, done: 120, failed: 2 };
    await page.route('**/api/refresh', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ running, last: null, next: null }) }));
    try {
      await page.goto(`${BASE}/`);
      await page.waitForSelector('#refresh-splash', { state: 'visible' });
      assert.equal(await page.textContent('#refresh-splash-text'), '120 of 300 companies refreshed (2 failed)');
      assert.equal(await page.getAttribute('#refresh-splash-bar', 'value'), '120');
      assert.equal(await count('#rail a'), 0, 'nothing loads behind the splash');
      running = null;
      await page.waitForSelector('#refresh-splash', { state: 'hidden', timeout: 5000 });
      await page.waitForSelector('#rail a');
    } finally {
      await page.unroute('**/api/refresh');
    }
  });

  it('removes a company from Edit companies, and it stays removed after a reload', async () => {
    await page.goto(`${BASE}/?group=All+companies`);
    await page.waitForSelector(`tr[data-lei="${FE}"]`);
    page.once('dialog', (d) => d.accept());
    await page.click('#settings-button');
    await page.click('#edit-company-open');
    await page.click(`.remove-company[data-lei="${FE}"]`);
    await page.waitForSelector(`tr[data-lei="${FE}"]`, { state: 'detached' });
    await page.reload();
    await page.waitForSelector('table.rt');
    assert.equal(await count(`tr[data-lei="${FE}"]`), 0, 'a removed default is not added back');
  });

  // A page with a shared (server) watchlist and stand-in answers for what comes from the database.
  // `answers` maps a path to a body, or to a function of the request returning one (a string is an error).
  async function storedPage(answers = {}, options = {}) {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 }, ...options });
    await context.route(/^https?:\/\/(?!localhost)/, (route) => route.fulfill({ status: 200, body: 'ok' }));
    const dates = [];
    for (let d = Date.now() - 1840 * DAY; d <= Date.now(); d += DAY) if (![0, 6].includes(new Date(d).getUTCDay())) dates.push(new Date(d).toISOString().slice(0, 10));
    const wave = (size) => dates.map((_, i) => 400 + i / 10 + size * Math.sin(i / 9));
    const figures = (revenue, was) => ({ revenue: revenue * 1e6, operating_profit: revenue * 4e4, operating_cash_flow: revenue * 5e4, dividends: 1e8, eps: 0.2, ...(was ? { was: figures(was) } : {}) });
    const factor = (lei, over) => ({ lei, name: '', ticker: '', kind: 'company', sector: 'Consumer Staples', metrics: {}, ranks: {}, metric_ranks: {}, as_of: { statement: '2026-02-28', price: '2026-12-18' }, return_1y: null, return_5y: null, beta: null, ...over });
    const all = {
      '/api/companies': { enabled: true, companies: [{ lei: TESCO, name: 'Tesco', ticker: 'TSCO', kind: 'company', sector: 'Consumer Staples' }, { lei: ED, name: 'Greggs', ticker: 'GRG', kind: 'company', sector: 'Consumer Staples' }, { lei: FE, name: 'Merchants Trust', ticker: 'MRCH', kind: 'trust', starred: true }] },
      '/api/prices': { enabled: true, prices: { [TESCO]: { close: 529.4, currency: 'GBX', change_p: -0.75, date: '2026-12-18' } } },
      '/api/factors': { companies: [
        factor(TESCO, { eligible: true, issues: [], as_of: { statement: '2026-02-28', price: '2026-12-18', currency: 'GBP', shares: { count: 6412345678, filed: '2026-11-30', url: 'https://data.fca.org.uk/artefacts/NSM/RNS/1.html' } }, metrics: { pe: 11.98, pb: 3, book_yield: 0.3333, market_value: 34.4e9, enterprise_value: 45.53e9, ev_ebit: 15.25, ev_ebitda: 9.33, dividend_yield: 0.0272, eps_growth: 0.4211, return_on_capital: 0.1015, director_buying: 0.000012 }, ranks: { value: 40, accruals: 55, growth: 70, momentum: 60 }, metric_ranks: { book_yield: 40, ev_ebit: 62, eps_growth: 81 }, medians: { pe: 14.2 }, return_1y: 0.2, beta: { raw: 0.6, adjusted: 0.73, explained: 0.12, weeks: 104 } }),
        factor(ED, { eligible: false, issues: ['Market value under £100m', 'Under £250,000 of shares traded on a typical day'], metrics: { pe: 5, pb: null }, ranks: { value: 90, momentum: 20 } }),
        factor(FE, { kind: 'trust', sector: 'Financials', return_1y: 0.153, return_5y: -0.04, beta: { raw: 1.1, adjusted: 1.07, explained: 0.5, weeks: 104 } }),
      ] },
      '/api/chart': (req) => (/lei=/.test(req.url()) ? { enabled: true, dates, closes: wave(20), volume: { date: '2026-12-18', currency: 'GBP', shares: 21912870, value: 124.1e6, averages: [{ days: 5, shares: 42674730, value: 230.4e6, percent: 51.3 }, { days: 30, shares: 40202140, value: 0.04e6, percent: 54.5 }, { days: 90, shares: null, value: null, percent: null }] }, index: wave(5), average: { name: 'Consumer Staples', closes: wave(10) } } : { enabled: true, dates, closes: wave(5) }),
      '/api/years': { enabled: true, years: [['2026-02-28', 110, 100], ['2025-02-22', 100, 0]].map(([period_end, now, was]) => ({ period_end, currency: 'GBP', eps_currency: 'GBP', ...figures(now), was: figures(was) })) },
      '/api/statements': { enabled: true, statements: [] },
      '/api/figures': { enabled: true, figures: [] },
      '/api/factor-history': { months: [], reading: null },
      '/api/delisted': { enabled: false },
      ...answers,
    };
    for (const [path, answer] of Object.entries(all)) {
      await context.route((url) => url.pathname === path, (route) => {
        const body = typeof answer === 'function' ? answer(route.request()) : answer;
        return route.fulfill({ status: typeof body === 'string' ? 502 : 200, contentType: 'application/json', body: JSON.stringify(typeof body === 'string' ? { error: body } : body) });
      });
    }
    const p = await context.newPage();
    p.on('pageerror', (e) => problems.push(e.message));
    return { p, context };
  }

  it('keeps de-listed companies in their own section, switched on or off together or one by one (ADR-049)', async () => {
    const gone = (lei, over) => ({ lei, name: 'Dechra Pharmaceuticals', ticker: 'DPH', sector: 'Health Care', last_day: '2024-01-15', included: true, drafted: true, reports: 5, prices: { ticker: 'DPH', closes: 530, first: '2021-12-22', last: '2024-01-15' }, ...over });
    let list = { enabled: true, included: false, companies: [gone('213800J4UVB5OWG8VX82'), gone('213800J2J3TOOI176M73', { name: 'Cineworld <b>', ticker: 'CINE', drafted: false, prices: { error: 'EODHD has no de-listed share with this ticker or name' } })] };
    const sent = [];
    const { p, context } = await storedPage({ '/api/delisted': (req) => {
      if (req.method() === 'POST') {
        const body = req.postDataJSON();
        sent.push(body);
        if ('included' in body) list = { ...list, included: body.included };
        if (body.move) list = { ...list, companies: [...list.companies, gone(body.move, { name: 'Greggs', drafted: false })] };
      }
      return list;
    } });
    try {
      p.on('dialog', (d) => d.accept());
      await p.goto(`${BASE}/`);
      await p.click('#settings-button');
      await p.click('#edit-company-open');
      await p.waitForSelector('#edit-company-tabs');
      assert.equal(await p.textContent('#delisted-count'), '2');
      assert.equal(await p.isVisible('#delisted-list'), false, 'the active ones first');
      assert.equal(await p.locator('#edit-company-list li').count(), 3, 'the active list is as it was');
      assert.ok((await p.locator('#edit-company-tabs').boundingBox()).height >= 30, 'not squashed by a long list');
      await p.click('#edit-company-tabs [data-list=delisted]');
      assert.equal(await p.isVisible('#edit-company-list'), false);
      assert.equal(await p.isChecked('#delisted-included'), false);
      assert.deepEqual(await p.$$eval('#delisted-list .delisted-name', (els) => els.map((e) => [...e.children].map((x) => x.textContent))), [
        ['Dechra Pharmaceuticals', `Prices to ${await p.evaluate(() => shortDate('2024-01-15'))} · 5 reports read`],
        ['Cineworld <b>', 'Not counted: EODHD has no de-listed share with this ticker or name']]);
      assert.equal(await p.locator('#delisted-list .remove-company').count(), 1, 'a drafted one is only left out');
      await p.check('#delisted-included');
      await p.waitForFunction(() => delisted.included);
      const row = p.locator('#delisted-list li').first();
      await row.locator('[data-field=included]').uncheck();
      await row.locator('[data-field=last_day]').fill('2024-01-12');
      await row.locator('[data-field=last_day]').blur();
      await p.fill('#edit-company-filter', 'cine');
      assert.equal(await p.locator('#delisted-list li').count(), 1);
      await p.fill('#edit-company-filter', '');
      await p.click('#edit-company-tabs [data-list=active]');
      await p.click(`.delist-company[data-lei="${ED}"]`);
      await p.waitForFunction(() => document.querySelectorAll('#delisted-list li').length === 3 && document.querySelectorAll('#edit-company-list li').length === 2);
      assert.equal(await p.locator('.delist-company').count(), 1, 'companies, not trusts');
      assert.deepEqual(sent, [{ included: true }, { company: { lei: '213800J4UVB5OWG8VX82', included: false } }, { company: { lei: '213800J4UVB5OWG8VX82', last_day: '2024-01-12' } }, { move: ED }]);
    } finally {
      await context.close();
    }
  });

  it('shows a sector’s ranks, sorts by any column, and gives trusts returns in place of ranks (ADR-037, ADR-038)', async () => {
    const { p, context } = await storedPage();
    try {
      await p.goto(`${BASE}/?group=Consumer+Staples`);
      await p.waitForSelector('.rk');
      const order = () => p.$$eval('table.rt tbody tr', (tr) => tr.map((r) => r.dataset.lei));
      const heads = () => p.$$eval('table.rt thead th', (th) => th.map((x) => x.textContent.replace(/\s*[↑↓]/, '')));
      assert.deepEqual(await heads(), ['Company', 'Price', 'Day', 'Growth', 'Value', 'Momentum', 'Accruals']);
      assert.deepEqual(await order(), [TESCO, ED], 'momentum, highest first');
      assert.match(await p.textContent(`tr[data-lei="${ED}"]`), /9020/);
      await p.click('[data-sort="value"]');
      assert.deepEqual(await order(), [ED, TESCO]);
      await p.click('[data-sort="value"]');
      assert.deepEqual(await order(), [TESCO, ED]);
      assert.equal(await p.getAttribute('th:has([data-sort="value"])', 'aria-sort'), 'ascending');
      await p.click('#more-columns');
      assert.match(await p.textContent(`tr[data-lei="${TESCO}"]`), /529\.4p−0\.8%.*3\.012\.0\+20%0\.73/);

      await p.click('#rail a[data-f="rail-Investment trusts"]');
      assert.deepEqual(await heads(), ['Company', 'Price', 'Day', '1-year return', '5-year return', 'Adjusted beta', 'Latest filing']);
      assert.match(await p.textContent(`tr[data-lei="${FE}"]`), /\+15%−4%1\.07/);

      await p.goto(`${BASE}/?trust=${TESCO}&tab=factors`);
      await p.waitForSelector('#factors');
      assert.match(await p.textContent('#factors'), /Growth70.*Return on capital10\.2%.*EPS growth, one year42\.1%81.*Value40.*Book value to price33\.3%40.*Accruals55.*Directors’ purchases less sales in six months, to all shares0\.0012%/);
      assert.match(await p.textContent('#beta'), /Beta0\.60Adjusted beta0\.73Explained by index12%/);
      await p.click('.tabs a[data-f="tab-valuation"]');
      await p.waitForSelector('#valuation');
      assert.match(p.url(), /tab=valuation/);
      assert.match(await p.textContent('#valuation-score'), /Valuation score40out of 100Market value£34\.40bnEnterprise value£45\.53bn/);
      assert.match(await p.textContent('#valuation'), /P\/E12\.014\.2–P\/CF–––P\/B3\.0–40EV\/EBITDA9\.3––Dividend yield2\.7%––EV\/EBITA–––EV\/EBIT15\.3––/);
      assert.match(await p.textContent('#measures'), /Market value uses the 6,412\.3m shares it announced on/);
      assert.equal(await p.locator('#issues').count(), 0);
      await p.goto(`${BASE}/?trust=${ED}&tab=valuation`);
      await p.waitForSelector('#valuation');
      assert.equal(await p.textContent('#issues'), 'Use these figures with care. Market value under £100m. Under £250,000 of shares traded on a typical day.');
      assert.match(await p.textContent('#valuation'), /P\/Bn\/m/);

      await p.goto(`${BASE}/?trust=${FE}&tab=factors`);
      await p.waitForSelector('#key-figures div');
      assert.deepEqual(await p.locator('.tabs a').allTextContents(), ['Overview', 'Filings'], 'a trust has no Factors');
      assert.match(await p.textContent('#key-figures'), /1-year return\+15%5-year return−4%Adjusted beta1\.07/);
    } finally {
      await context.close();
    }
  });

  it('screens: scores, weights, filters, reasons, CSV, all kept in the address (ADR-051)', async () => {
    const row = (lei, name, ranks, over) => ({ lei, name, ticker: name, kind: 'company', sector: 'Energy', eligible: true, issues: [], metrics: { pb: 1.2, pe: 9 }, market_value_gbp: 2e9, ranks, metric_ranks: {}, as_of: { statement: '2026-06-30', price: '2026-12-18' }, return_1y: 0.1, ...over });
    const all = (n) => ({ value: n, accruals: n, momentum: n, growth: n });
    const companies = [
      row(TESCO, 'Tesco', { value: 90, accruals: 30, momentum: 60, growth: 60 }, { sector: 'Consumer Staples', cautions: ['Its depreciation is over half its sales'] }),
      row(ED, 'Greggs', all(70), { market_value_gbp: 3e8, metrics: { pb: 4, pe: null } }),
      row('213800J4UVB5OWG8VX82', '=Bad <b>', { ...all(40), accruals: undefined }, { metrics: { pb: 0.5 } }),
      row('213800J2J3TOOI176M73', 'NoGrowth', { value: 9, accruals: 9, momentum: 9 }),
      row('213800LBQA1Y9L22JB70', 'Tiny', all(99), { eligible: false, issues: ['Market value under £100m'] }),
      row(FE, '', {}, { kind: 'trust', eligible: undefined }),
    ];
    const { p, context } = await storedPage({ '/api/factors': { companies } });
    try {
      await p.goto(BASE);
      await p.click('.top nav a[data-view="screener"]');
      await p.waitForSelector('#screen');
      const names = () => p.$$eval('#screen tbody .nm', (els) => els.map((e) => e.textContent));
      assert.deepEqual(await names(), ['Greggs', 'Tesco', '=Bad <b>']);
      assert.match(await p.textContent('#screen tbody tr'), /^1Greggs.*100.*70.*70.*70.*70.*Energy£300m4\.0–\+10%$/);
      assert.equal(await p.textContent('#head p'), '3 companies');
      assert.deepEqual(await p.$$eval('#screen [title*="depreciation"]', (els) => els.map((e) => e.closest('tr').querySelector('.nm').textContent)), ['Tesco'], 'a figure to check is marked');

      await p.focus('[data-f="screen-value"]');
      await p.selectOption('[data-f="screen-value"]', { label: 'Value × 4' });
      assert.match(p.url(), /weights=1%2C4%2C1%2C1/);
      assert.deepEqual(await names(), ['Tesco', 'Greggs', '=Bad <b>']);
      assert.equal(await p.evaluate(() => document.activeElement.dataset.f), 'screen-value', 'keyboard focus stays');
      await p.selectOption('[data-f="screen-size"]', { label: 'Over £1bn' });
      await p.click('[data-sort="pb"]');
      assert.match(p.url(), /sort=-pb/);
      await p.reload();
      await p.waitForSelector('#screen');
      assert.deepEqual(await names(), ['Tesco', '=Bad <b>'], 'a shared address shows the same');
      assert.equal(await p.textContent('#head p'), '2 of 3 companies');
      const [download] = await Promise.all([p.waitForEvent('download'), p.click('#screen-csv')]);
      const csv = require('node:fs').readFileSync(await download.path(), 'utf8').split('\n');
      assert.equal(csv.length, 3);
      assert.match(csv[1], /^1,Tesco,TSCO,.*,Its depreciation is over half its sales$/);
      assert.match(csv[2], /^3,'=Bad <b>,/, 'no spreadsheet formula');

      await p.click('[data-f="screen-reset"]');
      await p.selectOption('[data-f="screen-min"]', { label: 'Every rank 50 or more' });
      assert.deepEqual(await names(), ['Greggs']);
      await p.selectOption('[data-f="screen-min"]', { label: 'Every rank 40 or more' });
      assert.deepEqual(await names(), ['Greggs', '=Bad <b>'], 'having no accruals rank isn’t a low one (ADR-060)');
      await p.click('[data-f="screen-show"]');
      assert.deepEqual(await p.$$eval('.left-out tbody tr', (tr) => tr.map((r) => [r.querySelector('.nm').textContent, r.lastElementChild.textContent])), [['NoGrowth', 'No growth score: too few figures in its reports'], ['Tiny', 'Market value under £100m']]);
      await p.goto(`${BASE}/?view=screener&weights=0,0,0,0&sort=constructor&sector=x`);
      await p.waitForSelector('#screen');
      assert.deepEqual(await names(), ['Greggs', 'Tesco', '=Bad <b>'], 'nonsense in the address is ignored');
    } finally {
      await context.close();
    }
  });

  it('proposes a portfolio, saves it once every new company is checked, and shows it by month (ADR-052, ADR-058)', async () => {
    const { rebalance, monthly, RULES, MONTHLY } = require('../lib/portfolio');
    const rows = Array.from({ length: 60 }, (_, i) => ({ lei: i ? `L${i}` : TESCO, name: i === 1 ? '=Bad <b>' : `Company ${i}`, ticker: `C${i}`, sector: `Sector ${i % 9}`, place: i + 1, score: Math.round(100 - i * 1.7), ranks: {}, issues: [], price_gbp: 2 + i, market_value_gbp: 1e9 }));
    const old = rebalance({ rows, amount: 40000 });
    const base = { enabled: true, rules: MONTHLY, next: '2027-02', old_rules: null, rejected: [], dividend_doubts: [{ lei: 'L2', name: 'Company 2', ticker: 'C2', ex_date: '2026-12-29', gbp: 0.75, url: 'https://data.fca.org.uk/artefacts/NSM/RNS/x.html' }, { lei: 'L3', name: 'Company 3', ticker: 'C3', ex_date: '2026-12-30', gbp: 0.1, url: null }] };
    // Company 1 falls to a score of 40, and Companies 40 and 41 come in at the top.
    const later = rows.map((r) => ({ ...r, ...({ L1: { place: 45, score: 40 }, L40: { place: 0.1, score: 100 }, L41: { place: 0.2, score: 99 } })[r.lei] }));
    const decided = {};
    const answer = (amount) => {
      const rejected = Object.entries(decided).filter(([, d]) => d.verdict === 'reject').map(([lei, d]) => ({ lei, name: lei, reason: d.reason }));
      const p = monthly({ rows: later, held: old.holdings.map((h) => ({ ...h, since: '2026-12-21' })), cash: old.cash, amount, today: '2027-01-04', rejected: new Set(rejected.map((r) => r.lei)) });
      const checks = Object.fromEntries(p.new_companies.map((lei) => [lei, { flags: lei === 'L40' ? [{ text: 'Takeover: “Offer <for>”, 2026-12-01', url: 'https://data.fca.org.uk/artefacts/NSM/RNS/x.html' }] : [], best: [['cash_yield', 97]], worst: ['accrual_ratio', 3], verdict: null, reason: '', ...decided[lei] }]));
      return { ...base, saved, track, due: true, rejected, proposal: { id: `id${amount || ''}${rejected.length}`, quarter: '2027-01', price_date: '2027-01-04', ...p, checks } };
    };
    const saved = [{ quarter: '2026-Q4', price_date: '2026-12-21', rules: RULES, ...old }];
    const track = { from: '2026-12-21', to: '2027-01-04', value: 41000, gain: 1000, costs: 300, added: 0, dividends: 123.4, return: 0.026, index_return: -0.01, dates: ['2026-12-21', '2026-12-22', '2027-01-04'], levels: [100, 99.3, 102.6], index: [100, 100.5, 99],
      holdings: [{ lei: 'L1', name: '=Bad <b>', ticker: 'C1', sector: 'Sector 1', gain: 1500, held: false }, { lei: 'L2', name: 'Company 2', ticker: 'C2', sector: 'Sector 2', gain: -199.5, held: true }], sectors: [{ sector: 'Sector 1', gain: 1500 }, { sector: 'Sector 2', gain: -200.4 }] };
    const sent = [];
    const { p, context } = await storedPage({
      '/api/portfolio': (req) => {
        if (req.method() === 'POST') { sent.push(req.postDataJSON()); const { proposal } = answer(90000); return { ...base, saved: [{ rules: MONTHLY, ...proposal }, ...saved], track, old_rules: { value: 40500, return: 0.0125, costs: 400 }, due: false, proposal: null }; }
        return answer(Number(new URL(req.url()).searchParams.get('amount')) || undefined);
      },
      '/api/portfolio/check': (req) => { const b = req.postDataJSON(); if (b.verdict) decided[b.lei] = { verdict: b.verdict, reason: b.reason }; else delete decided[b.lei]; return answer(b.amount); },
    });
    try {
      await p.goto(BASE);
      await p.click('.top nav a[data-view="portfolio"]');
      await p.waitForSelector('#holdings');
      assert.match(await p.textContent('#head'), /new rebalance is ready. Nothing is saved until you accept.*once every new company is checked. 2 to go/s);
      assert.match(await p.textContent('#trades'), /=Bad <b> C1Score 40, below 50Sell/);
      assert.match(await p.textContent('#sectors'), /Market.*11\.\d%/);
      await p.fill('#amount', '90000');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => /£90,000/.test(document.querySelector('#portfolio .kf')?.textContent));
      assert.match(p.url(), /view=portfolio&amount=90000/);
      const [download] = await Promise.all([p.waitForEvent('download'), p.click('#portfolio-csv')]);
      const csv = require('node:fs').readFileSync(await download.path(), 'utf8').split('\n');
      assert.ok(csv.some((l) => l.startsWith("'=Bad <b>,C1,L1,")), 'no spreadsheet formula');

      // The checks: a reason typed for one company stays while another is decided.
      const item = (lei) => p.locator('#checks > li').filter({ has: p.locator(`[data-lei="${lei}"]`) });
      assert.match(await item('L40').textContent(), /Takeover: “Offer <for>”.*Lifted by Cash from operations to price \(97\)\. Held back by Profit not yet received as cash, to total assets \(3\)\./s);
      assert.match(await item('L41').textContent(), /Nothing found by the automatic checks/);
      assert.ok(await p.isDisabled('#portfolio-save'));
      await item('L40').locator('[data-check="reject"]').click();
      assert.match(await p.textContent('body'), /Say why you are rejecting it/);
      await p.fill('[data-reason="L40"]', 'Bid <at> 250p');
      await item('L41').locator('[data-check="pass"]').click();
      await p.waitForFunction(() => /1 to go/.test(document.querySelector('#head').textContent));
      assert.equal(await p.inputValue('[data-reason="L40"]'), 'Bid <at> 250p');
      await item('L40').locator('[data-check="reject"]').click();
      await p.waitForSelector('#rejected');
      assert.match(await p.textContent('#rejected'), /Bid <at> 250p/);
      assert.equal(await p.isDisabled('#portfolio-save'), false);

      p.once('dialog', (d) => d.dismiss());
      await p.click('#portfolio-save');
      assert.deepEqual(sent, [], 'not without a yes');
      p.once('dialog', (d) => d.accept());
      await p.click('#portfolio-save');
      await p.waitForFunction(() => /Saved for January 2027. The next rebalance is ready after the first trading day of/.test(document.querySelector('#head p').textContent));
      assert.deepEqual(sent, [{ id: 'id900001', amount: 90000 }]);
      const record = await p.textContent('#record');
      for (const part of ['£41,000', '+£1,000', '+2.6%', '−1.0%', '£300', '£123', 'Return under the old rules+1.3%']) assert.ok(record.includes(part), part);
      assert.match(await p.textContent('#doubts'), /Company 2 C2: 75\.0p, ex-dividend .*Announcement.*Company 3 C3: 10\.0p, .*No announcement found/s);
      assert.match(await p.textContent('#chart .leg'), /Portfolio \+3%.*FTSE All-Share fund −1%/s);
      assert.deepEqual(await p.locator('#holding-gains tbody tr').allTextContents(), ['=Bad <b> C1Sold+£1,500', 'Company 2 C2−£200']);
      assert.equal(await p.locator('#portfolio-save, #amount, #checks').count(), 0);
      await p.selectOption('[data-f="portfolio-quarter"]', { label: 'Saved, quarter 4 of 2026' });
      assert.match(await p.textContent('#portfolio .kf'), /£40,000/);
      assert.match(await p.textContent('#portfolio'), /Up to 25 companies in equal parts/, 'the rules it was saved under');
      assert.equal(await p.locator('#trades, #record, #doubts').count(), 0, 'the first one bought everything, and the record is with the latest');
    } finally {
      await context.close();
    }
  });

  it('charts a measure month by month and shows the tables as they stood in a picked month (ADR-046)', async () => {
    const months = Array.from({ length: 40 }, (_, i) => {
      const month = new Date(Date.UTC(2023, 7 + i + 1, 0)).toISOString().slice(0, 10);
      return { month, sector: 'Consumer Staples', metrics: { pb: i === 5 ? null : 1 + i / 20, book_yield: 0.5, pe: 10 + i / 10, eps_growth: i / 100 }, ranks: { value: i, growth: 2 * i }, metric_ranks: { book_yield: i }, medians: { pb: 2, pe: 15 }, as_of: { statement: '2025-06-30', half_year: true, price: month, currency: 'GBP', annual: '2024-12-31', annual_metrics: ['pe', 'eps_growth'] } };
    });
    const { p, context } = await storedPage({ '/api/factor-history': { months, reading: { done: 120, total: 2234 } } });
    try {
      await p.goto(`${BASE}/?trust=${TESCO}&tab=valuation`);
      await p.waitForSelector('#chart .series', { state: 'attached' }); // a flat line has no height, so isn't "visible"
      assert.equal(await p.locator('#chart .series').count(), 2, 'the company and the sector median');
      assert.match(await p.textContent('.leg'), /Tesco 3\.0Consumer Staples median 2\.0/);
      assert.match(await p.textContent('#hist-month'), /120 of 2,234/);
      assert.match(await p.textContent('#valuation'), /P\/B3\.0/, 'today, from the live table');

      await p.locator('.chart').scrollIntoViewIfNeeded();
      const box = await p.locator('.chart').boundingBox();
      await p.mouse.click(box.x + 4, box.y + 60); // the first month
      assert.match(await p.textContent('#valuation'), /P\/B1\.02\.0/);
      assert.match(await p.textContent('#measures'), /Half-year report to (30 Jun|Jun 30,) 2025\. Still from the annual report to (31 Dec|Dec 31,) 2024: P\/E\./);
      assert.equal(await p.inputValue('#month'), '2023-08-31');
      assert.equal(await p.locator('.picked').count(), 1);
      await p.selectOption('#measure', 'pe');
      assert.match(await p.textContent('.leg'), /Tesco 10\.0.*median 15\.0/);

      await p.click('.tabs a[data-f="tab-factors"]');
      await p.waitForSelector('#factors');
      assert.match(await p.textContent('#chart h2'), /Value rank/);
      assert.match(await p.textContent('#factors'), /Growth0.*Value0/, 'the picked month is kept');
      assert.equal(await p.locator('#beta').count(), 0, 'beta is today’s only');
      await p.selectOption('#month', '');
      assert.match(await p.textContent('#factors'), /Value40/);
      assert.equal(await p.locator('#beta').count(), 1);
      await p.selectOption('#measure', 'eps_growth');
      assert.match(await p.textContent('.leg'), /39\.0%/);
    } finally {
      await context.close();
    }
  });

  it('draws the share price with filing dots, zooms, moves and compares', async () => {
    const { p, context } = await storedPage();
    try {
      await p.goto(`${BASE}/?trust=${TESCO}`);
      await p.waitForSelector('.chart .ev');
      assert.match(await p.textContent('#volume'), /5 day30 day90 day.*Shares21,912,87042,674,73040,202,140–.*Value \(millions, GBP\)124\.1230\.40\.04–.*% of average51\.354\.5–/s);
      const range = () => p.textContent('.rng');
      const year = await range();
      assert.equal(await p.getAttribute('[data-years="1"]', 'aria-pressed'), 'true');
      await p.hover('.chart .ev >> nth=0 >> .dot');
      assert.match(await p.textContent('.tip'), /^Full-year resultsFinal Results.*closed/);
      await p.mouse.move(5, 5);
      assert.equal(await p.isHidden('.tip'), true);

      await p.click('[aria-label="Zoom in"]');
      const zoomed = await range();
      assert.notEqual(zoomed, year);
      const box = await p.locator('.chart').boundingBox();
      await p.mouse.move(box.x + 300, box.y + 40);
      await p.mouse.down();
      await p.mouse.move(box.x + 450, box.y + 40, { steps: 4 });
      await p.mouse.up();
      const moved = await range();
      assert.notEqual(moved, zoomed, 'dragging moves it');
      await p.focus('.chart');
      await p.keyboard.press('ArrowLeft');
      assert.notEqual(await range(), moved, 'so do the arrow keys');
      await p.click('[data-years="5"]');
      assert.equal(await p.getAttribute('[data-years="5"]', 'aria-pressed'), 'true');

      assert.equal(await p.locator('.series').count(), 1);
      await p.click('.cmp summary');
      await p.check('[data-compare="index"]');
      await p.check('[data-compare="average"]');
      assert.equal(await p.locator('.series').count(), 3);
      assert.match(await p.textContent('.leg'), /Tesco.*%.*Consumer Staples average.*%.*FTSE All-Share.*%/);
      assert.match(await p.textContent('#key-figures'), /P\/E12\.0EPS growth\+42%Operating margin4\.0%Adjusted beta0\.73rough guide/);
    } finally {
      await context.close();
    }
  });

  it('shows five years, and growth appears without moving anything', async () => {
    const { p, context } = await storedPage();
    try {
      await p.goto(`${BASE}/?trust=${TESCO}&tab=financials`);
      await p.waitForSelector('table.five');
      assert.deepEqual(await p.locator('.five thead th').allTextContents(), ['£m unless stated', 'Feb 2026', 'Feb 2025']);
      assert.match(await p.textContent('.five tbody tr >> nth=0'), /^Revenue110.*\+10\.0%100/);
      const places = () => p.$$eval('#financials *', (els) => els.map((e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width, r.height].join(); }).join(';'));
      const before = await places();
      assert.equal(await p.isVisible('.five .yg >> nth=0'), false);
      await p.check('#yoy');
      assert.equal(await p.isVisible('.five .yg >> nth=0'), true);
      assert.equal(await places(), before);
    } finally {
      await context.close();
    }
  });

  it('stars a company into the Shortlist; a star that cannot be saved goes back and says so', async () => {
    let fail = false;
    const puts = [];
    const list = [{ lei: TESCO, name: 'Tesco', kind: 'company', sector: 'Consumer Staples' }];
    const { p, context } = await storedPage({ '/api/companies': (req) => {
      if (req.method() !== 'PUT') return { enabled: true, companies: list };
      puts.push(req.postDataJSON());
      return fail ? 'Database down.' : {};
    } });
    try {
      await p.goto(`${BASE}/?trust=${TESCO}`);
      const star = p.locator('h1 .star');
      await star.click();
      assert.equal(await star.getAttribute('aria-pressed'), 'true');
      await p.evaluate(() => watchlistSaving);
      assert.equal(puts[puts.length - 1].companies[0].starred, true);
      await p.click('.top nav a[data-view="companies"]');
      assert.deepEqual(await p.locator('#shortlist .nm').allTextContents(), ['Tesco']);
      fail = true;
      await p.click('#shortlist .star');
      await p.waitForSelector('#notice:not([hidden])');
      assert.match(await p.textContent('#notice-text'), /The star for Tesco couldn't be saved: .*Database down/);
      assert.deepEqual(await p.locator('#shortlist .nm').allTextContents(), ['Tesco'], 'back on the Shortlist');
    } finally {
      await context.close();
    }
  });

  it('shows the FTSE All-Share with every beta', async () => {
    const { p, context } = await storedPage();
    try {
      await p.goto(`${BASE}/`);
      await p.click('#nav-indices');
      await p.waitForSelector('.chart .series');
      assert.equal(await p.textContent('#head h1'), 'FTSE All-Share fund');
      assert.deepEqual(await p.locator('#betas table >> nth=0 >> tbody td:last-child').allTextContents(), ['1.07', '0.73']);
      await p.click('#all-betas');
      await p.click('[data-sort="explained"]');
      assert.match(await p.textContent('#betas tbody tr >> nth=0'), /Merchants Trust.*Investment trusts1\.1050%1\.07/);
    } finally {
      await context.close();
    }
  });

  it('a section that fails says so and loads on Try again', async () => {
    let fail = true;
    const { p, context } = await storedPage({ '/api/chart': () => (fail ? 'Database down.' : { enabled: true, dates: ['2026-12-16', '2026-12-17', '2026-12-18'], closes: [1, 2, 3], index: null, average: null }) });
    try {
      await p.goto(`${BASE}/?trust=${TESCO}`);
      await p.waitForSelector('#chart [data-retry]');
      assert.match(await p.textContent('#chart'), /Couldn't load the chart\. Database down\. Try again/);
      assert.equal(await p.locator('#latest .mini').count() > 0, true, 'the rest of the page is there');
      fail = false;
      await p.click('#chart [data-retry]');
      await p.waitForSelector('.chart .series');
    } finally {
      await context.close();
    }
  });

  it('fits a phone: no page scrolls sideways, and the left list becomes a menu', async () => {
    const { p, context } = await storedPage({}, { viewport: { width: 375, height: 740 }, isMobile: true, hasTouch: true });
    try {
      for (const [path, ready] of [['', '#new'], ['?group=Consumer+Staples', '.rk'], ['?group=Investment+trusts', 'table.rt'], ['?view=filings', '.f'], [`?trust=${TESCO}`, '.chart .ev'], [`?trust=${TESCO}&tab=filings`, '.f'], [`?trust=${TESCO}&tab=financials`, '.five'], [`?trust=${TESCO}&tab=factors`, '#factors'], ['?view=indices', '#betas table']]) {
        await p.goto(`${BASE}/${path}`);
        await p.waitForSelector(ready);
        // Content past the edge, not only a scrollbar: a phone would shrink the page to fit it.
        const over = await p.$$eval('body *', (els) => els.filter((e) => e.getBoundingClientRect().right > window.innerWidth + 0.5 && !e.closest('.scroll, svg, .visually-hidden, [hidden]')).map((e) => `${e.tagName}.${e.className}`));
        assert.deepEqual([path, await p.evaluate(() => document.documentElement.scrollWidth), over], [path, 375, []]);
      }
      await p.goto(`${BASE}/`);
      assert.equal(await p.isHidden('#rail'), true);
      await p.selectOption('#pick select', { label: 'Investment trusts (1)' });
      assert.equal(await p.textContent('#head h1'), 'Investment trusts');
      await p.click('#settings-button');
      await p.click('#edit-company-open');
      const card = await p.locator('#edit-company-overlay .overlay-card').boundingBox();
      const remove = await p.locator(`.remove-company[data-lei="${TESCO}"]`).boundingBox();
      assert.ok(remove.x + remove.width <= card.x + card.width, 'a company can be removed on a phone');
      assert.ok((await p.locator(`.edit-company-name[data-lei="${TESCO}"]`).boundingBox()).width > 120, 'and its name read');
      await p.goto(`${BASE}/?trust=${TESCO}`);
      await p.waitForSelector('.chart .ev');
      await p.locator('.chart .ev .dot').last().tap();
      assert.match(await p.textContent('.tip .more'), /^Open trading update$/, 'a tap shows the filing with its link');
      assert.equal(context.pages().length, 1);
    } finally {
      await context.close();
    }
  });

  // A page of its own, with a shared (server) watchlist: the failed save would log an error in the main page.
  it('saves go one at a time and end on the latest; a failed watchlist save is shown and sent again', async () => {
    const context = await browser.newContext();
    try {
      const p = await context.newPage();
      const puts = [];
      let inFlight = 0;
      let peak = 0;
      let failNext = false;
      const save = async (route) => {
        const fail = failNext;
        failNext = false;
        peak = Math.max(peak, ++inFlight);
        puts.push(route.request().postDataJSON());
        await new Promise((r) => setTimeout(r, puts.length === 1 ? 150 : 10)); // the first is the slowest
        inFlight--;
        await route.fulfill({ status: fail ? 502 : 200, contentType: 'application/json', body: fail ? '{"error":"Database down."}' : '{}' });
      };
      const reset = () => { puts.length = 0; peak = 0; };
      await p.route('**/api/companies', (route) => (route.request().method() === 'PUT' ? save(route)
        : route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, companies: [{ lei: FE, name: 'A' }, { lei: ED, name: 'B' }] }) })));
      await p.route('**/api/subscriptions/*', save);
      await p.goto(`${BASE}/`);
      await p.waitForSelector('#rail a');
      await p.waitForFunction(() => feedData.loaded);
      await p.evaluate(() => watchlistSaving);

      reset();
      await p.evaluate(async (lei) => { for (const name of ['One', 'Two', 'Three']) { updateCompany(lei, { name }); await new Promise((r) => setTimeout(r, 20)); } await watchlistSaving; }, FE);
      assert.equal(peak, 1);
      assert.deepEqual(puts.map((x) => x.companies.map((c) => [c.lei, c.name])), [[[FE, 'One']], [[FE, 'Three']]], 'only what changed, so an old page undoes nothing (ADR-064)');

      failNext = true;
      await p.evaluate(async (lei) => { saveWatchlist(loadWatchlist().filter((c) => c.lei !== lei)); await watchlistSaving; await loadFeed(); }, ED);
      assert.match(await p.textContent('#notice'), /Watchlist not saved: Database down\./, 'still shown after the feed reloads');
      reset();
      await p.evaluate(async (lei) => { updateCompany(lei, { name: 'Four' }); await watchlistSaving; await loadFeed(); }, FE);
      assert.deepEqual(puts[0].removed, [ED], 'the removal that failed is sent again');
      assert.equal(await p.isHidden('#notice'), true, 'gone once a save works');

      reset();
      await p.evaluate(async (lei) => {
        notificationsState = { enabled: true, selectedId: 's1', subscriptions: [{ id: 's1', scheduleType: 'daily', sendTimeUtc: '08:00', prefs: {}, keyword: '' }] };
        toggleNotificationPref(lei, 'Dividend Declaration', true);
        toggleNotificationPref(lei, 'Portfolio Update', true);
        await subscriptionSaving;
      }, FE);
      assert.equal(peak, 1);
      assert.deepEqual(puts[puts.length - 1].prefs[FE].categories, ['Dividend Declaration', 'Portfolio Update']);

      reset();
      let to;
      p.on('request', (r) => { if (r.method() === 'PUT') to = r.url(); });
      await p.evaluate(async () => {
        notificationsState.subscriptions.push({ id: 's2', email: 'two@example.com', scheduleType: 'daily', sendTimeUtc: '08:00', prefs: {}, keyword: '' });
        renderNotificationsEmailList();
        const select = document.querySelector('.notifications-email-row:not(.is-selected) select');
        select.value = 'paused';
        select.dispatchEvent(new Event('change'));
        await subscriptionSaving;
      });
      assert.deepEqual([to.split('/').pop(), puts[0].scheduleType], ['s2', 'paused'], 'the row changed is saved, not the one selected');
    } finally {
      await context.close();
    }
  });

  it('says so when the companies can’t be loaded, and saves nothing over them (ADR-064)', async () => {
    const context = await browser.newContext();
    try {
      const p = await context.newPage();
      let puts = 0;
      await p.route('**/api/companies', (route) => { if (route.request().method() === 'PUT') puts++; return route.fulfill({ status: 502, contentType: 'application/json', body: '{"error":"Database down."}' }); });
      await p.goto(`${BASE}/`);
      await p.waitForSelector('#notice:not([hidden])');
      assert.match(await p.textContent('#notice'), /companies couldn't be loaded/);
      await p.waitForFunction(() => feedData.loaded);
      await p.evaluate(async (lei) => { addCompany(lei, 'T', 'company'); await watchlistSaving; }, TESCO);
      assert.deepEqual([puts, await p.evaluate(() => [loadWatchlist().length, localStorage.getItem('rns-watchlist')])], [0, [0, null]]);
    } finally {
      await context.close();
    }
  });

  it('logged no console errors', () => {
    assert.deepEqual(problems, []);
  });
});
