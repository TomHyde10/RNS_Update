'use strict';
const { describe, it, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { valuation } = require('../lib/statements');
const prices = require('../lib/prices');

const p = (period_end, period_type, vals, currency = 'GBP') => ({ lei: 'L', currency, period_end, period_type, lines: Object.fromEntries(Object.entries(vals).map(([k, v]) => [k, { value: v }])) });
const fy = p('2026-02-28', 'annual', { revenue: 1000, operating_profit: 100, depreciation_amortisation: 50, profit_to_owners: 60, eps_basic: 30,
  dividends_paid: 30, operating_cash_flow: 120, capex_ppe: 40, equity: 400, equity_to_owners: 410, intangibles: 110, borrowings_non_current: 300, cash: 100, shares_outstanding: 200 });

describe('valuation (ADR-023)', () => {
  it('values a period from shares in issue, with EV including net debt and non-controlling interests', () => {
    const v = valuation(fy, [fy], 2.5);
    assert.equal(v.market_cap, 500);
    assert.equal(v.enterprise_value, 500 + 200 - 10);
    assert.equal(v.shares_from, 'shares in issue');
    assert.deepEqual(v.values, { pe: 8.3333, price_sales: 0.5, price_book: 1.2195, price_tangible_book: 1.6667, price_cash_flow: 4.1667,
      price_fcf: 6.25, dividend_yield: 0.06, ev_sales: 0.69, ev_ebit: 6.9, ev_ebitda: 4.6 });
  });

  it('estimates shares from profit and EPS when no count is saved, and says so', () => {
    const { shares_outstanding, ...lines } = fy.lines;
    const v = valuation({ ...fy, lines }, [], 2.5);
    assert.equal(v.shares, 200);
    assert.match(v.shares_from, /approximate/);
  });

  it('gives a half-year without the last twelve months only balance-sheet multiples', () => {
    const h1 = p('2026-08-29', 'half-year', { profit_to_owners: 40, equity_to_owners: 410, shares_outstanding: 200 });
    assert.deepEqual(Object.keys(valuation(h1, [h1, fy], 2.5).values), ['price_book']);
  });
});

describe('prices from Yahoo Finance (ADR-023)', () => {
  const realFetch = global.fetch;
  afterEach(() => { global.fetch = realFetch; prices.cache.clear(); });
  const yahoo = (currency, days) => async (url) => ({ ok: true, status: 200, json: async () => ({ chart: { result: [{
    meta: { currency, regularMarketPrice: 300, regularMarketTime: Date.parse('2026-12-18T16:30:00Z') / 1000 },
    timestamp: days.map(([d]) => Date.parse(`${d}T08:00:00Z`) / 1000), indicators: { quote: [{ close: days.map(([, c]) => c) }] } }] } }) });

  it('maps LSE tickers to Yahoo symbols', () => {
    assert.equal(prices.yahooSymbol('TSCO'), 'TSCO.L');
    assert.equal(prices.yahooSymbol('BT.A'), 'BT-A.L');
    assert.equal(prices.yahooSymbol(''), null);
  });

  it('values each period at its period-end close in pounds, and the latest period at today\'s price', async () => {
    const urls = [];
    global.fetch = async (url, opts) => { urls.push(url); return yahoo('GBp', [['2026-02-26', 240], ['2026-02-27', 250], ['2026-03-02', 260]])(url, opts); };
    const rows = [{ ...fy }];
    const current = await prices.attachValuation(rows, [{ lei: 'L', ticker: 'TSCO' }]);
    assert.match(urls[0], /\/chart\/TSCO\.L\?range=5y&interval=1d$/);
    assert.equal(rows[0].valuation.price_date, '2026-02-27', 'a Saturday period end takes Friday\'s close');
    assert.equal(rows[0].valuation.price, 2.5);
    assert.equal(rows[0].valuation.market_cap, 500);
    assert.equal(current.L.price, 3);
    assert.equal(current.L.price_date, '2026-12-18');
    assert.equal(current.L.market_cap, 600);
  });

  it('refuses to mix currencies, and reports a missing ticker or a failed fetch', async () => {
    global.fetch = yahoo('GBp', [['2026-02-27', 250]]);
    const usd = [{ ...fy, currency: 'USD' }];
    await prices.attachValuation(usd, [{ lei: 'L', ticker: 'SHEL' }]);
    assert.equal(usd[0].valuation.error, 'Prices are in GBP, statements in USD.');
    const none = [{ ...fy }];
    assert.equal((await prices.attachValuation(none, [{ lei: 'L', ticker: '' }])).L.error, 'No ticker set for this company.');
    prices.cache.clear();
    global.fetch = async () => ({ ok: false, status: 429 });
    const failed = [{ ...fy }];
    await prices.attachValuation(failed, [{ lei: 'L', ticker: 'TSCO' }]);
    assert.match(failed[0].valuation.error, /429/);
  });
});
