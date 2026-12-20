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

describe('prices from Yahoo Finance, kept between calls (ADR-023)', () => {
  const store = require('../lib/pricesStore');
  const realFetch = global.fetch;
  let calls;
  afterEach(() => { global.fetch = realFetch; store.memory.clear(); prices.failedAt.clear(); });
  const yahoo = (currency, days) => async (url) => {
    calls.push(url);
    return { ok: true, status: 200, json: async () => ({ chart: { result: [{ meta: { currency, regularMarketPrice: 999 },
      timestamp: days.map(([d]) => Date.parse(`${d}T08:00:00Z`) / 1000), indicators: { quote: [{ close: days.map(([, c]) => c) }] } }] } }) };
  };
  const setup = (currency, days) => { calls = []; global.fetch = yahoo(currency, days); };

  it('maps LSE tickers to Yahoo symbols', () => {
    assert.equal(prices.yahooSymbol('TSCO'), 'TSCO.L');
    assert.equal(prices.yahooSymbol('BT.A'), 'BT-A.L');
    assert.equal(prices.yahooSymbol('JD.'), 'JD.L');
    assert.equal(prices.yahooSymbol(''), null);
  });

  it('finds the last final close: weekdays at 17:00 UTC', () => {
    const iso = (t) => new Date(prices.lastCloseTime(Date.parse(t))).toISOString();
    assert.equal(iso('2026-12-18T18:00:00Z'), '2026-12-18T17:00:00.000Z', 'Friday evening: today');
    assert.equal(iso('2026-12-18T12:00:00Z'), '2026-12-17T17:00:00.000Z', 'Friday midday: yesterday');
    assert.equal(iso('2026-12-20T12:00:00Z'), '2026-12-18T17:00:00.000Z', 'Sunday: Friday');
    assert.equal(iso('2026-12-21T09:00:00Z'), '2026-12-18T17:00:00.000Z', 'Monday morning: Friday');
  });

  it('values each period at its period-end close and Now at the latest stored close, fetching once', async () => {
    setup('GBp', [['2026-02-26', 240], ['2026-02-27', 250], ['2026-03-02', 260]]);
    const rows = [{ ...fy }];
    const current = await prices.attachValuation(rows, [{ lei: 'L', ticker: 'TSCO' }]);
    assert.match(calls[0], /\/chart\/TSCO\.L\?range=5y&interval=1d$/);
    assert.equal(rows[0].valuation.price_date, '2026-02-27', 'a Saturday period end takes Friday\'s close');
    assert.equal(rows[0].valuation.price, 2.5);
    assert.equal(rows[0].valuation.market_cap, 500);
    assert.deepEqual([current.L.price, current.L.price_date, current.L.market_cap], [2.6, '2026-03-02', 520], 'the last close, not the live price');
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    assert.equal(calls.length, 1, 'stored closes are used until a new close can exist');
  });

  it('after the next close, asks only for the days since the last stored one', async () => {
    setup('GBp', [['2026-02-27', 250]]);
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    store.memory.get('TSCO.L').fetchedAt = prices.lastCloseTime() - 1; // as if fetched before the latest close
    global.fetch = yahoo('GBp', [['2026-02-27', 251], ['2026-03-02', 260]]);
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    assert.equal(calls.length, 2);
    assert.match(calls[1], new RegExp(`period1=${Date.parse('2026-02-20') / 1000}&period2=\\d+&interval=1d$`), 'a week before the last stored close');
    assert.deepEqual([...store.memory.get('TSCO.L').closes], [['2026-02-27', 2.51], ['2026-03-02', 2.6]], 'a corrected close replaces the old one');
  });

  it('never stores today\'s bar before the close is final', async () => {
    const today = new Date().toISOString().slice(0, 10);
    setup('GBp', [['2020-01-02', 100], [today, 300]]);
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    const final = new Date(prices.lastCloseTime()).toISOString().slice(0, 10);
    assert.equal(store.memory.get('TSCO.L').closes.has(today), today <= final);
  });

  it('refuses to mix currencies, and reports a missing ticker', async () => {
    setup('GBp', [['2026-02-27', 250]]);
    const usd = [{ ...fy, currency: 'USD' }];
    await prices.attachValuation(usd, [{ lei: 'L', ticker: 'SHEL' }]);
    assert.equal(usd[0].valuation.error, 'Prices are in GBP, statements in USD.');
    assert.equal((await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: '' }])).L.error, 'No ticker set for this company.');
  });

  it('on a failed fetch uses stored closes, and waits an hour before asking again', async () => {
    calls = [];
    global.fetch = async (url) => { calls.push(url); return { ok: false, status: 429 }; };
    const failed = [{ ...fy }];
    await prices.attachValuation(failed, [{ lei: 'L', ticker: 'TSCO' }]);
    assert.match(failed[0].valuation.error, /429/);
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    assert.equal(calls.length, 1, 'no second call within the hour');
    prices.failedAt.clear();
    setup('GBp', [['2026-02-27', 250]]);
    await prices.attachValuation([{ ...fy }], [{ lei: 'L', ticker: 'TSCO' }]);
    store.memory.get('TSCO.L').fetchedAt = 0;
    global.fetch = async (url) => { calls.push(url); return { ok: false, status: 500 }; };
    const stale = [{ ...fy }];
    await prices.attachValuation(stale, [{ lei: 'L', ticker: 'TSCO' }]);
    assert.equal(stale[0].valuation.price, 2.5, 'the stored close still values the period');
  });
});
