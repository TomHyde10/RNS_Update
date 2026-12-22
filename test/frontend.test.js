// Browser test of the refreshed frontend (spec 2026-12-19, ADR-008): the real
// server.js and index.html/app.js in headless Chromium, with a fake NSM.
// Covers the feed, chips, search, "new" tracking, Mark all as seen, history
// mode with Back, state in the URL, and no console errors.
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
  const feedRows = () => count('#feed .filing');
  const newRows = () => count('#new-list .filing');

  it('loads the feed grouped by day, with tidy names and nothing new on a first visit', async () => {
    await page.goto(`${BASE}/`);
    await page.waitForSelector('#feed .filing');
    assert.equal(await feedRows(), 5); // the 200-day filing is outside 30 days
    assert.equal(await page.isHidden('#new-section'), true);
    assert.match(await page.textContent('#status'), /^5 filings · last 30 days/);
    const other = page.locator('.filing', { hasText: 'Transaction in Own Shares' });
    assert.equal(await other.locator('.tag').count(), 0, 'Other rows carry no tag');
    assert.equal(await other.getAttribute('title'), 'Transaction in Own Shares', 'category moves to the tooltip');
    assert.equal(await page.textContent('.filing:has-text("Half-Year Results") .tag'), 'Half-year');
    assert.ok((await page.locator('.feed-group-heading').allTextContents()).includes('Today'));
    assert.ok((await page.locator('.watchlist-name').allTextContents()).includes('Merchants Trust PLC'));
    assert.equal(await count('#calendar-button, #due-dates-pill, #views-manager, .send-notification'), 0);
  });

  it('filters by type chip and search without new requests, and keeps them in the URL', async () => {
    let requests = 0;
    const onRequest = (r) => { if (r.url().includes('/api/reports')) requests++; };
    page.on('request', onRequest);
    await page.click('.chip[data-type="dividends"]');
    assert.equal(await feedRows(), 1);
    await page.click('.chip[data-type="results"]');
    assert.equal(await feedRows(), 2);
    assert.match(page.url(), /type=results/);
    await page.click('.chip[data-type="other"]');
    assert.equal(await feedRows(), 1);
    await page.click('.chip[data-type="all"]');
    await page.fill('#search', 'own shares');
    await page.waitForTimeout(250); // the search waits for a pause in typing
    assert.equal(await feedRows(), 1);
    await page.fill('#search', 'nothing like this');
    await page.waitForTimeout(250); // the search waits for a pause in typing
    assert.match(await page.textContent('.feed-message'), /No filings match the search “nothing like this”/);
    await page.click('#feed-clear-search');
    assert.equal(await page.inputValue('#search'), '');
    assert.equal(await feedRows(), 5);
    await page.fill('#search', '');
    await page.waitForTimeout(250); // the search waits for a pause in typing
    page.off('request', onRequest);
    assert.equal(requests, 0);
  });

  it('shows default tickers, matches them in search, and edits them', async () => {
    assert.ok((await page.locator('.watchlist-item .ticker').allTextContents()).includes('MRCH'));
    // Default sidebar is ticker-only: name kept for screen readers and the hover title (ADR-017).
    const fe = `.watchlist-item[data-lei="${FE}"]`;
    assert.ok((await page.locator('.watchlist').boundingBox()).width <= 110, 'compact sidebar by default');
    assert.equal(await page.getAttribute(fe, 'title'), 'Merchants Trust PLC');
    assert.equal(await page.locator(`${fe} .watchlist-name`).evaluate((el) => el.getBoundingClientRect().width), 1);
    assert.equal(await page.innerText('.watchlist-all .watchlist-name'), 'All');
    const shown = await page.locator('.watchlist-item:not(.watchlist-all)').evaluateAll((els) => els.map((el) => (el.querySelector('.ticker') || el.querySelector('.watchlist-name')).textContent));
    assert.deepEqual(shown, [...shown].sort((x, y) => x.localeCompare(y)), 'sidebar sorted by ticker');
    assert.equal(await page.isHidden(`.watchlist-remove[data-lei="${FE}"]`), true);
    await page.fill('#search', 'mrch');
    await page.waitForTimeout(250); // the search waits for a pause in typing
    const trusts = await page.locator('#feed .filing-trust').allTextContents();
    assert.ok(trusts.length > 0 && trusts.every((t) => t.includes('MRCH')));
    await page.fill('#search', '');
    await page.waitForTimeout(250); // the search waits for a pause in typing

    await page.click('#menu-button');
    await page.click('#edit-company-open');
    const input = page.locator(`.edit-company-ticker[data-lei="${ED}"]`);
    await input.fill(' edx ');
    await input.dispatchEvent('change');
    assert.equal(await input.inputValue(), 'EDX');
    await page.keyboard.press('Escape');
    assert.ok((await page.locator('.watchlist-item .ticker').allTextContents()).includes('EDX'));
  });

  it('shows filings since tracking began as new; opening one marks it seen', async () => {
    await page.evaluate(() => localStorage.setItem('rns-tracking-since', new Date(Date.now() - 30 * 86400000).toISOString()));
    await page.reload();
    await page.waitForSelector('#new-list .filing');
    assert.equal(await newRows(), 5);
    assert.equal(await page.textContent('.watchlist-all .watchlist-count'), '5');

    const popup = page.waitForEvent('popup');
    await page.click('#new-list a.filing-title >> nth=0');
    await (await popup).close();
    assert.equal(await newRows(), 4);
    await page.reload();
    await page.waitForSelector('#new-list .filing');
    assert.equal(await newRows(), 4);
  });

  it('Mark all as seen clears the section and it stays cleared', async () => {
    await page.click('#mark-seen');
    assert.equal(await page.isHidden('#new-section'), true);
    await page.reload();
    await page.waitForSelector('#feed .filing');
    assert.equal(await page.isHidden('#new-section'), true);
    assert.equal(await count('.watchlist-count'), 0);
  });

  it('clicking a trust shows its year of history; Back returns to the feed', async () => {
    await page.click(`.watchlist-item[data-lei="${FE}"]`);
    await page.waitForSelector('#history-header:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing').length === 4);
    assert.match(page.url(), new RegExp(`trust=${FE}`));
    assert.equal(await page.textContent('#history-title'), 'Merchants Trust PLC MRCH');
    assert.equal(await page.getAttribute('#history-title', 'title'), `LEI ${FE}`);
    assert.equal(await page.textContent('.history-activity-label'), 'Filings per month');
    assert.equal(await page.isVisible('#history-exit'), true, 'desktop shows the way back too');
    assert.equal(await page.isVisible('.feed-controls #status'), true, 'count sits on the filter row');
    assert.equal(await page.isHidden('#days-select'), true);

    await page.goBack();
    await page.waitForSelector('#history-header', { state: 'hidden' });
    assert.equal(await feedRows(), 5);
  });

  it('restores history mode and chip from a bookmarked URL', async () => {
    await page.goto(`${BASE}/?trust=${FE}&type=results`);
    await page.waitForSelector('#history-header:not([hidden])');
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing').length === 2);
    assert.equal(await page.getAttribute('.chip[data-type="results"]', 'aria-pressed'), 'true');
  });

  it('offers 5 years and draws long feeds in batches', async () => {
    // Stand in for a 5-year answer; the real server path is covered in
    // test/fetchReports.test.js.
    let askedDays;
    await page.route('**/api/reports', (route) => {
      askedDays = route.request().postDataJSON().days;
      const reports = Array.from({ length: 700 }, (_, i) => ({
        lei: FE, company: 'MERCHANTS TRUST PLC(THE);', title: `Filing ${i}`, category: 'Transaction in Own Shares',
        url: `https://data.fca.org.uk/${i}`, publishedAt: new Date(Date.now() - (i + 1) * 3 * 86400000).toISOString(),
      }));
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ reports, days: 1825 }) });
    });
    try {
      await page.goto(`${BASE}/`);
      await page.waitForSelector('#feed .filing');
      await page.selectOption('#days-select', '1825');
      await page.waitForFunction(() => document.querySelectorAll('#feed .filing').length === 300);
      assert.equal(askedDays, '1825');
      assert.match(await page.textContent('#status'), /^700 filings · .*last 5 years$/);
      assert.match(page.url(), /days=1825/);
      await page.click('#feed-more');
      assert.equal(await feedRows(), 600);
      await page.click('#feed-more');
      assert.equal(await feedRows() + await newRows(), 700); // new ones sit in their own section
      assert.equal(await count('#feed-more'), 0);
      await page.selectOption('#days-select', '30');
    } finally {
      await page.unroute('**/api/reports');
    }
  });

  it('switches to Companies, adds one by name, hides routine filings, and switches back', async () => {
    const total = async () => await feedRows() + await newRows();
    await page.goto(`${BASE}/`);
    await page.waitForSelector('#feed .filing');
    await page.click('#kind-switch button[data-kind="company"]');
    assert.match(page.url(), /kind=company/);
    assert.equal(await page.getAttribute('#kind-switch button[data-kind="company"]', 'aria-pressed'), 'true');
    await page.waitForSelector('.watchlist-empty');
    assert.match(await page.textContent('.watchlist-empty'), /No companies yet/);
    assert.equal(await count('.chip[data-type="trading"]'), 1);
    assert.equal(await page.isVisible('#routine-toggle'), true);

    await page.click('#add-company-open');
    assert.equal(await page.isChecked('input[name="add-kind"][value="company"]'), true);
    await page.fill('#lookup-input', 'tesco');
    await page.waitForSelector('.lookup-result');
    assert.equal(await page.textContent('.lookup-result .lookup-name'), 'Tesco PLC');
    await page.click('.lookup-result');
    await page.waitForFunction(() => document.getElementById('lookup-status').textContent.startsWith('Added Tesco PLC'));
    await page.keyboard.press('Escape');

    // Trading Statement and Final Results; the buyback is routine, Form 8.3 never arrives.
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing, #new-list .filing').length === 2);
    assert.equal(await page.textContent('.watchlist-all .watchlist-name'), 'All companies');
    assert.match(await page.getAttribute('#feed-link', 'href'), /exclude=/);
    // The routine types aren't sent until the toggle asks for them (it reloads).
    const shown = (n) => page.waitForFunction((k) => document.querySelectorAll('#feed .filing, #new-list .filing').length === k, n);
    await page.check('#show-routine');
    await shown(3);
    await page.uncheck('#show-routine');
    await shown(2);
    await page.click('.chip[data-type="trading"]');
    assert.equal(await total(), 1);

    await page.reload(); // kind and chip survive
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing, #new-list .filing').length === 1);
    await page.click('#kind-switch button[data-kind="trust"]');
    assert.doesNotMatch(page.url(), /kind=|type=/);
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing, #new-list .filing').length === 5);
    assert.equal(await page.isHidden('#routine-toggle'), true);
    assert.equal(await page.textContent('.watchlist-all .watchlist-name'), 'All trusts');
    assert.ok(!(await page.locator('.watchlist-name').allTextContents()).includes('Tesco PLC'));

    await page.goBack();
    await page.waitForFunction(() => document.querySelectorAll('#feed .filing, #new-list .filing').length === 1);
    assert.match(page.url(), /kind=company/);

    // An LEI watched as a trust is offered a move, not added twice.
    let asked = '';
    page.once('dialog', (d) => { asked = d.message(); d.accept(); });
    await page.click('#add-company-open');
    await page.fill('#lei-input', ED);
    await page.click('#add-company-form button[type="submit"]');
    await page.keyboard.press('Escape');
    assert.match(asked, /already watched as a trust\. Move it to companies\?/);
    await page.waitForSelector(`.watchlist-item[data-lei="${ED}"]`);
    const kinds = await page.evaluate(() => JSON.parse(localStorage.getItem('rns-watchlist')).filter((c) => c.kind === 'company').map((c) => c.lei).sort());
    assert.deepEqual(kinds, ['2138002P5RNKC5W2JZ46', '549300HV0VXCRONER808'].sort());
    await page.click('#kind-switch button[data-kind="trust"]');
  });

  it('shows key figures with links and trend lines in history, and downloads them as CSV', async () => {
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
      await page.waitForSelector('#history-tabs:not([hidden])');
      assert.equal(await page.getAttribute('#history-tab-filings', 'aria-selected'), 'true');
      assert.equal(await page.isHidden('#history-figures'), true);
      assert.ok((await page.locator('#feed').boundingBox()).height > 100, 'filings list has room');

      await page.click('#history-tab-figures');
      await page.waitForSelector('#history-figures:not([hidden]) .figures-table');
      assert.equal(await page.isHidden('#feed'), true);
      assert.equal(await page.isHidden('#type-chips'), true);
      assert.equal(await page.textContent('#history-tab-figures .tab-count'), '· 4');
      assert.deepEqual(await page.locator('.figures-group th').allTextContents(), ['Performance', 'Discount & buybacks', 'Other reported figures']);
      const line = '.figures-table tr:not(.figures-group)';
      const rowsText = await page.locator(`${line} th[scope="row"]`).allTextContents();
      assert.deepEqual(rowsText, ['NAV per share', 'Discount (−) / premium', '=HYPERLINK("http://x")', 'Net assets']);
      assert.deepEqual(await page.locator(`.figures-table tbody tr:not(.figures-group) >> nth=0`).locator('td a').allTextContents(), ['561p', '540.5p']);
      assert.equal(await page.getAttribute(`.figures-table tbody tr:not(.figures-group) >> nth=0 >> td a >> nth=0`, 'href'), 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html');
      assert.equal(await page.textContent(`.figures-table tbody tr:not(.figures-group) >> nth=3 >> td a >> nth=0`), '£830m');
      assert.equal(await page.textContent(`.figures-table tbody tr:not(.figures-group) >> nth=2 >> td >> nth=1`), '–', 'missing value shows a dash');
      assert.equal(await count('.figures-table .figure-trend'), 3);

      await page.keyboard.press('ArrowLeft');
      await page.waitForSelector('#feed', { state: 'visible' });
      assert.equal(await page.getAttribute('#history-tab-filings', 'aria-selected'), 'true');
      await page.click('#history-tab-figures');
      await page.click('.watchlist-all');
      await page.waitForSelector('#history-header', { state: 'hidden' });
      assert.equal(await page.isVisible('#feed'), true, 'leaving history brings the feed back');
      assert.equal(await page.isVisible('#type-chips'), true);
      await page.goto(`${BASE}/?trust=${FE}`);
      await page.waitForSelector('#history-tabs:not([hidden])');
      assert.equal(await page.getAttribute('#history-tab-filings', 'aria-selected'), 'true');

      await page.click('#menu-button');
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
      await page.goto(`${BASE}/?trust=${FE}`);
      await page.click('#history-tab-figures');
      await page.waitForSelector('#history-figures:not([hidden]) .figures-table');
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

  it('hides key figures when none are saved', async () => {
    await page.goto(`${BASE}/?trust=${FE}`);
    await page.waitForSelector('#history-header:not([hidden])');
    await page.waitForTimeout(300);
    assert.equal(await page.isHidden('#history-figures'), true);
    assert.equal(await page.isHidden('#history-tabs'), true);
  });

  it('shows a company\'s statements as printed, one filing at a time (ADR-024)', async () => {
    const TESCO = '2138002P5RNKC5W2JZ46'; // added as a company earlier in this suite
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
    const annual = { ...half, filing_url: 'https://data.fca.org.uk/artefacts/NSM/Portal/NI-1/NI-1_X-2026-02-28.zip', period_end: '2026-02-28', period_type: 'annual', source: 'esef',
      warnings: ['Balance sheet: something to check.'], statements: { ...half.statements, income: st('Income statement', [{ label: 'Revenue', kind: 'line', values: [70000, 69000] }]) } };
    await page.route('**/api/statements?*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, statements: [half, annual] }) }));
    const rowsText = (n) => page.locator('.stmt-table').nth(n).locator('tbody tr')
      .evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent.trim()).join(' | ')));
    try {
      await page.goto(`${BASE}/?kind=company&trust=${TESCO}`);
      await page.click('#history-tab-statements');
      await page.waitForSelector('#history-figures:not([hidden]) .stmt-table');
      assert.deepEqual(await page.locator('.stmt-title').allTextContents(), ['Group income statement', 'Group balance sheet', 'Group cash flow statement']);
      assert.deepEqual(await page.locator('.stmt-table >> nth=0 >> thead th').allTextContents(), ['Line', '26 weeks to Aug 29, 2026', '26 weeks to Aug 30, 2025']);
      assert.deepEqual(await rowsText(0), ['Continuing operations', 'Revenue | 37,353 | 35,000', 'Cost of sales | (34,000.0) | (32,000.5)', 'Gross profit | 3,353.0 | 2,999.5']);
      assert.equal(await page.getAttribute('.stmt-table >> nth=0 >> tbody tr >> nth=3', 'class'), 'stmt-subtotal');
      assert.deepEqual(await rowsText(1), ['Net assets | 11,594 | '], 'blank where nothing is printed');
      assert.match(await page.textContent('#history-figures .hint'), /As printed, in £ millions/);
      assert.equal(await page.getAttribute('.stmt-bar a', 'href'), half.filing_url);

      await page.selectOption('#statement-filing', annual.filing_url);
      await page.waitForSelector('.stmt-warnings');
      assert.deepEqual(await rowsText(0), ['Revenue | 70,000 | 69,000']);
      assert.equal(await page.textContent('.stmt-warnings'), 'Balance sheet: something to check.');
      assert.match(await page.textContent('#statement-filing option:checked'), /^Annual to .* · ESEF$/);
    } finally {
      await page.unroute('**/api/statements?*');
    }
  });

  it('shows ESEF build progress from the menu, and stops polling once closed (ADR-027)', async () => {
    let calls = 0;
    let paused = false;
    await page.route('**/api/jobs', (route) => {
      calls++;
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ enabled: true, refresh: { running: null, next: null, last: { trigger: 'scheduled', started: '2026-12-22T07:15:00Z', finished: '2026-12-22T07:20:00Z', companies: 300, done: 300, failed: 93, errors: { 'NSM search API returned 403': 90, 'NSM search API returned 404': 3 } } }, esef: {
        paused,
        builder: { version: 2, outdated: 37, oldest: 1 },
        running: { trigger: 'nightly', started: '2026-12-22T02:30:00Z', companies: 300, done: 112, built: 41, failed: 2, busy: true, current: { lei: 'X', name: 'TESCO PLC', period_end: '2024-02-24' } },
        last: { trigger: 'startup', started: '2026-12-21T09:14:00Z', finished: '2026-12-21T09:20:00Z', companies: 300, built: 57, failed: 1 },
        next: '2026-12-23T02:30:00Z',
        failed: [{ lei: 'Y', name: 'SHELL PLC', url: 'https://data.fca.org.uk/artefacts/x.zip', period_end: '2025-12-31', error: 'The ESEF package is too large to read.' }],
      } }) });
    });
    try {
      await page.goto(`${BASE}/`);
      await page.click('#menu-button');
      await page.click('#jobs-button');
      await page.waitForSelector('#jobs progress');
      assert.equal(await page.getAttribute('#jobs progress', 'value'), '112');
      const text = await page.textContent('#jobs');
      assert.match(text, /112 of 300 companies · building TESCO PLC \(annual to Feb 24, 2024\)/);
      assert.match(text, /41 filings built · 2 failed/);
      assert.match(text, /90 companiesNSM search API returned 403/);
      assert.match(text, /3 companiesNSM search API returned 404/);
      assert.match(text, /300 companies · 57 built · 1 failed · 6 min/);
      assert.match(text, /SHELL PLC · annual to Dec 31, 2025 · filingThe ESEF package is too large to read\./);
      assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById("jobs")).overflowY), "auto", "the panel body scrolls inside its card");
      // ADR-030: builder version line; retry and rebuild wait while a build runs.
      assert.match(text, /Builder: v2 · 37 statements built by an older version \(from v1\)/);
      assert.equal(await page.isDisabled('#jobs-rebuild'), true);
      assert.equal(await page.textContent('#jobs-retry'), 'Retry failed (1)');
      assert.equal(await page.isDisabled('#jobs-retry'), true);
      // Pause posts the action; the panel then shows the paused state from /api/jobs.
      assert.equal(await page.textContent('#jobs-pause'), 'Pause');
      let posted;
      await page.route('**/api/jobs/esef', (route) => {
        posted = route.request().postDataJSON();
        paused = true;
        route.fulfill({ contentType: 'application/json', body: '{"paused":true}' });
      });
      await page.click('#jobs-pause');
      await page.waitForFunction(() => document.querySelector('#jobs-pause').textContent === 'Resume');
      assert.deepEqual(posted, { action: 'pause' });
      assert.match(await page.textContent('#jobs'), /Pausing after this filing…/);
      await page.unroute('**/api/jobs/esef');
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

  it('ADR-031: covers the site with a splash screen while the FCA refresh runs, then loads', async () => {
    let running = { trigger: 'startup', started: '2026-12-22T07:15:00Z', companies: 300, done: 120, failed: 2 };
    await page.route('**/api/refresh', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({ running, last: null, next: null }) }));
    try {
      await page.goto(`${BASE}/`);
      await page.waitForSelector('#refresh-splash', { state: 'visible' });
      assert.equal(await page.textContent('#refresh-splash-text'), '120 of 300 companies refreshed (2 failed)');
      assert.equal(await page.getAttribute('#refresh-splash-bar', 'value'), '120');
      assert.equal(await count('.watchlist-item'), 0, 'nothing loads behind the splash');
      running = null;
      await page.waitForSelector('#refresh-splash', { state: 'hidden', timeout: 5000 });
      await page.waitForSelector('.watchlist-item');
    } finally {
      await page.unroute('**/api/refresh');
    }
  });

  it('ADR-037: the Screen ranks companies, sorts, opens one, and groups the sidebar by sector', async () => {
    const TESCO = '2138002P5RNKC5W2JZ46';
    const row = (lei, sector, metrics, ranks, extra = {}) => ({ lei, name: '', ticker: '', kind: extra.kind || 'company', sector, metrics, ranks, ranked_across: extra.across || {}, as_of: { statement: '2025-02-22', price: '2026-12-18' } });
    const body = { computed_at: '2026-12-21T07:30:00Z', sectors: [], factors: ['value', 'growth', 'momentum', 'earnings_momentum'], companies: [
      row(TESCO, 'Consumer Staples', { pe: 11.98, earnings_yield: 0.0835, eps_growth: 0.4211, return_12_1: 0.17, results_reaction: -0.0147 }, { value: 40, growth: 70, momentum: 60, earnings_momentum: 0 }),
      row(FE, 'Financials', { return_12_1: 0.21, return_6m: 0.25 }, { momentum: 76 }, { kind: 'trust', across: { momentum: 'watchlist' } }),
      row(ED, '', { pe: 5, return_12_1: 0.05 }, { value: 90, momentum: 20 }), // moved to companies earlier in this suite
    ] };
    await page.route('**/api/factors', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify(body) }));
    await page.goto(`${BASE}/?view=screen`);
    await page.waitForSelector('#screen-table tbody tr');
    assert.equal(await page.isHidden('#feed'), true);
    // Trusts: momentum columns only.
    const heads = await page.$$eval('#screen-table thead th', (th) => th.map((x) => x.textContent.replace(/[▲▼]/g, '').trim()));
    assert.deepEqual(heads, ['Company', '12-1m', '6m', 'Results', 'Momentum', 'Earnings']);
    assert.deepEqual(await page.$$eval('#screen-table tbody tr', (tr) => tr.map((r) => r.dataset.lei)), [FE]);
    assert.match(await page.textContent('#screen-table tbody tr:first-child'), /21\.0%.*76\*/);

    await page.click('#kind-switch button[data-kind="company"]'); // the Screen stays open
    await page.waitForSelector(`#screen-table tr[data-lei="${TESCO}"]`);
    const order = () => page.$$eval('#screen-table tbody tr', (tr) => tr.map((r) => r.dataset.lei));
    assert.deepEqual(await order(), [ED, TESCO], 'value rank, highest first');
    await page.click('#screen-table th button[data-sort="pe"]');
    assert.deepEqual(await order(), [TESCO, ED]);
    await page.click('#screen-table th button[data-sort="pe"]');
    assert.deepEqual(await order(), [ED, TESCO], 'ascending on the second click');
    assert.match(await page.textContent(`#screen-table tr[data-lei="${TESCO}"]`), /Consumer Staples.*12\.0.*8\.3%.*42\.1%/);
    await page.click(`#screen-table tr[data-lei="${TESCO}"]`);
    await page.waitForSelector('#history-factors:not([hidden])');
    assert.equal(await page.isHidden('#screen'), true);
    assert.match(await page.textContent('#history-factors'), /Consumer Staples.*Value\s*40.*Growth\s*70.*P\/E\s*12\.0/);

    await page.click('#history-exit');
    await page.selectOption('#sector-filter', '__by');
    assert.deepEqual(await page.$$eval('.watchlist-sector', (h) => h.map((x) => x.textContent)), ['Consumer Staples', 'No sector']);
    await page.selectOption('#sector-filter', 'all');
    await page.click('#kind-switch button[data-kind="trust"]');
    await page.unroute('**/api/factors');
  });

  it('removes a trust from the side panel, and it stays removed after a reload', async () => {
    // The remove button only shows once the sidebar is dragged wide enough for names (ADR-017).
    await page.evaluate(() => localStorage.setItem('rns-sidebar-width-v2', '280'));
    await page.goto(`${BASE}/`);
    await page.waitForSelector(`.watchlist-item[data-lei="${FE}"]`);
    assert.equal(await page.isVisible(`.watchlist-item[data-lei="${FE}"] .watchlist-name`), true, 'wide sidebar shows names');
    page.once('dialog', (d) => d.accept());
    await page.hover(`.watchlist-item[data-lei="${FE}"]`);
    await page.click(`.watchlist-remove[data-lei="${FE}"]`);
    await page.waitForSelector(`.watchlist-item[data-lei="${FE}"]`, { state: 'detached' });
    await page.reload();
    await page.waitForSelector('.watchlist-all');
    assert.equal(await count(`.watchlist-item[data-lei="${FE}"]`), 0, 'a removed default is not added back');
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
      await p.waitForSelector('#feed .filing');
      await p.evaluate(() => watchlistSaving);

      reset();
      await p.evaluate(async (lei) => { for (const name of ['One', 'Two', 'Three']) updateCompany(lei, { name }); await watchlistSaving; }, FE);
      assert.equal(peak, 1);
      assert.equal(puts.length, 3);
      assert.equal(puts[2].companies.find((c) => c.lei === FE).name, 'Three');

      failNext = true;
      await p.evaluate(async (lei) => { saveWatchlist(loadWatchlist().filter((c) => c.lei !== lei)); await watchlistSaving; await loadFeed(); }, ED);
      assert.match(await p.textContent('#last-updated'), /Watchlist not saved: Database down\./, 'still shown after the feed reloads');
      reset();
      await p.evaluate(async (lei) => { updateCompany(lei, { name: 'Four' }); await watchlistSaving; await loadFeed(); }, FE);
      assert.deepEqual(puts[0].removed, [ED], 'the removal that failed is sent again');
      assert.match(await p.textContent('#last-updated'), /^Updated /);

      reset();
      await p.evaluate(async (lei) => {
        notificationsState = { enabled: true, selectedId: 's1', subscriptions: [{ id: 's1', scheduleType: 'daily', sendTimeUtc: '08:00', prefs: {}, keyword: '' }] };
        toggleNotificationPref(lei, 'Dividend Declaration', true);
        toggleNotificationPref(lei, 'Portfolio Update', true);
        await subscriptionSaving;
      }, FE);
      assert.equal(peak, 1);
      assert.deepEqual(puts[puts.length - 1].prefs[FE].categories, ['Dividend Declaration', 'Portfolio Update']);
    } finally {
      await context.close();
    }
  });

  it('logged no console errors', () => {
    assert.deepEqual(problems, []);
  });
});
