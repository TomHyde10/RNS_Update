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
    process.env.NSM_CACHE_TTL_MINUTES = '0';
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
    assert.equal(await feedRows(), 1);
    await page.fill('#search', 'nothing like this');
    assert.match(await page.textContent('.feed-message'), /No filings match the search “nothing like this”/);
    await page.click('#feed-clear-search');
    assert.equal(await page.inputValue('#search'), '');
    assert.equal(await feedRows(), 5);
    await page.fill('#search', '');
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
    const trusts = await page.locator('#feed .filing-trust').allTextContents();
    assert.ok(trusts.length > 0 && trusts.every((t) => t.includes('MRCH')));
    await page.fill('#search', '');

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
    assert.equal(await page.textContent('.history-activity-label'), 'Last 12 months: 4 filings');
    assert.equal(await page.isHidden('#history-exit'), true, 'desktop leaves history via the sidebar');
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
    await page.route('**/api/reports?*', (route) => {
      askedDays = new URL(route.request().url()).searchParams.get('days');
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
      await page.unroute('**/api/reports?*');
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
    await page.check('#show-routine');
    assert.equal(await total(), 3);
    await page.uncheck('#show-routine');
    assert.equal(await total(), 2);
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

  it('shows a company\'s adjusted-profit bridge and edits your rules (ADR-018, ADR-021)', async () => {
    const { bridge, validateRules } = require('../lib/statements');
    const TESCO = '2138002P5RNKC5W2JZ46'; // added as a company earlier in this suite
    const period = {
      lei: TESCO, filing_url: 'https://data.fca.org.uk/artefacts/NSM/RNS/h1.html', period_end: '2026-08-29', period_type: 'half-year', currency: 'GBP',
      lines: { revenue: { value: 37353, source: 'claude' }, operating_profit: { value: 1709, source: 'esef', concept: 'ifrs-full:ProfitLossFromOperatingActivities' },
        depreciation_amortisation: { value: 989, source: 'claude' }, stated_operating_profit: { value: 1783, source: 'claude' },
        capex_ppe: { value: 1344, source: 'esef', concept: 'x:Capex', approx: true, note: 'Tagged as x:Capex, which the filing links as wider.' } },
      adjustments: [{ name: 'Amortisation', amount: 38, tax_effect: 0, below_operating_profit: false, in_depreciation: true },
        { name: 'Banking', amount: 25, tax_effect: 0, below_operating_profit: false, in_depreciation: false },
        { name: 'Fair value <b>', amount: -24, tax_effect: 0, below_operating_profit: true, in_depreciation: false },
        { name: 'Tax on adjusting items', amount: 0, tax_effect: 11, below_operating_profit: false, in_depreciation: false }],
    };
    const template = [['revenue', 'Revenue', 'income'], ['operating_profit', 'Operating profit', 'income'], ['cash', 'Cash', 'balance'],
      ['capex_ppe', 'Purchase of PP&E', 'cash'], ['depreciation_amortisation', 'Depreciation and amortisation', 'cash'], ['share_based_payments', 'Share-based payments', 'cash']];
    let rules = [];
    const puts = [];
    await page.route('**/api/statements?*', (route) => route.fulfill({ contentType: 'application/json', body: JSON.stringify({
      enabled: true, template, addable_lines: ['share_based_payments'], rules: { [TESCO]: rules }, statements: [{ ...period, bridge: bridge(period, rules) }] }) }));
    await page.route(`**/api/adjustment-rules/${TESCO}`, async (route) => {
      const body = JSON.parse(route.request().postData());
      puts.push(body.rules);
      rules = validateRules(body.rules).rules;
      route.fulfill({ contentType: 'application/json', body: JSON.stringify({ rules }) });
    });
    const rowsText = () => page.locator('.figures-table tbody tr:not(.figures-group)').evaluateAll((trs) => trs.map((tr) => [...tr.children].map((c) => c.textContent.trim()).join(' | ')));
    try {
      await page.goto(`${BASE}/?kind=company&trust=${TESCO}`);
      await page.waitForSelector('#history-tab-statements');
      assert.equal(await page.isVisible('#history-tab-figures'), false, 'no key figures tab without figures');
      await page.click('#history-tab-statements');
      await page.waitForSelector('#history-figures:not([hidden]) .figures-table');
      // IFRS statements by default: primary statements only, costs and outflows in brackets, no bridge or rules.
      assert.equal(await page.getAttribute('[data-basis="ifrs"]', 'aria-pressed'), 'true');
      assert.deepEqual(await page.locator('.figures-group th').allTextContents(), ['Income statement', 'Statement of cash flows']);
      assert.deepEqual(await rowsText(), ['Revenue | 37,353', 'Operating profit | 1,709', 'Purchase of property, plant and equipment | ≈ (1,344)']);
      assert.equal(await page.isVisible('.rules-editor'), false);
      await page.click('[data-basis="bridge"]');
      assert.deepEqual(await page.locator('.figures-group th').allTextContents(),
        ['EBITDA', 'Operating profit', 'Company adjustments (added back)', 'Income statement (reported)', 'Cash flow']);
      const rows = await rowsText();
      assert.deepEqual(rows.slice(0, 7), [
        'Reported | £2,698m', '+ Company adjustments | £25m', '= Company adjusted | £2,723m',
        'Reported | £1,709m', '+ Company adjustments | £63m', '= Company adjusted | £1,772m', 'Company\'s own figure | £1,783m Δ £11m',
      ], 'amortisation inside D&A leaves EBITDA; the company\'s figure is £11m away');
      assert.deepEqual(rows.slice(7, 11), ['Amortisation | £38m', 'Banking | £25m', 'Fair value <b> | −£24m', 'Total before tax | £39m']);
      assert.ok(rows.includes('Purchase of PP&E | ≈ £1,344m'));
      assert.equal(await page.getAttribute('.stmt-approx', 'title'), 'Approximate: Tagged as x:Capex, which the filing links as wider.');
      assert.equal(await page.getAttribute('.stmt-tagged', 'title'), 'From the XBRL tag ifrs-full:ProfitLossFromOperatingActivities');
      assert.match(await page.textContent('.rules-editor'), /None yet/);

      // Add a rule: reverse the amortisation at 25% tax.
      assert.deepEqual(await page.locator('#rule-form select[name="rule_item"] option').allTextContents(), ['Amortisation', 'Banking', 'Fair value <b>']);
      await page.fill('#rule-form input[name="tax_rate"]', '25');
      await page.click('#rule-form button[type="submit"]');
      await page.waitForSelector('.rules-list li');
      assert.deepEqual(puts[0], [{ type: 'reverse', item: 'Amortisation', tax_rate: 25 }]);
      assert.match(await page.textContent('.rules-list li'), /Reverse “Amortisation” \(treat it as ordinary\), tax 25%/);
      assert.equal(await page.textContent('#rules-status'), 'Saved.');
      const after = await rowsText();
      assert.ok(after.includes('= Your adjusted | £1,734m'), 'operating profit loses the amortisation add-back');
      assert.ok(after.includes('= Your adjusted | £2,723m'), 'EBITDA is unchanged: the item sits inside D&A');
      assert.ok(after.includes('Reverse: Amortisation | −£38m') && after.includes('Tax on these | £9.5m'));

      // The add form shows its own fields; then remove the rule.
      await page.selectOption('#rule-form select[name="type"]', 'add');
      assert.equal(await page.isVisible('#rule-form select[name="line"]'), true);
      assert.equal(await page.isVisible('#rule-form select[name="rule_item"]'), false);
      await page.click('[data-remove-rule="0"]');
      await page.waitForFunction(() => /None yet/.test(document.querySelector('.rules-editor').textContent));
      assert.deepEqual(puts[1], []);

      // The basis switch: one figure per measure, only the relevant sections, remembered on reload.
      const groups = () => page.locator('.figures-group th').allTextContents();
      assert.equal(await page.getAttribute('[data-basis="bridge"]', 'aria-pressed'), 'true');
      await page.click('[data-basis="reported"]');
      assert.equal(await page.getAttribute('[data-basis="reported"]', 'aria-pressed'), 'true');
      assert.deepEqual(await groups(), ['EBITDA', 'Operating profit', 'Income statement (reported)', 'Cash flow']);
      assert.deepEqual((await rowsText()).slice(0, 2), ['Reported | £2,698m', 'Reported | £1,709m']);
      assert.equal(await page.isVisible('.rules-editor'), false);
      await page.click('[data-basis="company"]');
      assert.deepEqual(await groups(), ['EBITDA', 'Operating profit', 'Company adjustments (added back)', 'Income statement (reported)', 'Cash flow']);
      assert.deepEqual((await rowsText()).slice(0, 3), ['Company adjusted | £2,723m', 'Company adjusted | £1,772m', 'Company\'s own figure | £1,783m Δ £11m']);
      assert.equal(await page.isVisible('.rules-editor'), false);
      await page.click('[data-basis="self"]');
      assert.deepEqual((await rowsText()).slice(0, 2), ['Your adjusted | £2,723m', 'Your adjusted | £1,772m']);
      assert.equal(await page.isVisible('.rules-editor'), true);
      assert.equal(await page.evaluate(() => document.activeElement.dataset.basis), 'self', 'focus stays on the switch');
      await page.reload();
      await page.click('#history-tab-statements');
      await page.waitForSelector('[data-basis="self"][aria-pressed="true"]');
      await page.click('[data-basis="bridge"]');
    } finally {
      await page.unroute('**/api/statements?*');
      await page.unroute(`**/api/adjustment-rules/${TESCO}`);
    }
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

  it('logged no console errors', () => {
    assert.deepEqual(problems, []);
  });
});
