const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const prices = require('../lib/prices');
const { eodhdCode, tradingDay, weekdays, update, status } = prices;

describe('eodhdCode', () => {
  it('drops a trailing dot and turns share-class dots into dashes', () => {
    assert.equal(eodhdCode('JD.'), 'JD');
    assert.equal(eodhdCode('bt.a'), 'BT-A');
    assert.equal(eodhdCode('MRCH'), 'MRCH');
  });
});

describe('tradingDay', () => {
  it('uses the UK date, and the next day from the 16:30 close', () => {
    assert.equal(tradingDay('2026-12-21T07:00:00Z'), '2026-12-21'); // winter: UK = UTC
    assert.equal(tradingDay('2026-12-21T16:29:00Z'), '2026-12-21');
    assert.equal(tradingDay('2026-12-21T16:30:00Z'), '2026-12-22');
    assert.equal(tradingDay('2026-06-22T15:45:00Z'), '2026-06-23'); // summer: 16:45 UK
    assert.equal(tradingDay('2026-06-21T23:30:00Z'), '2026-06-22'); // 00:30 UK next day
    assert.equal(tradingDay('nonsense'), null);
  });
});

describe('weekdays', () => {
  it('lists weekdays inclusive, skipping weekends', () => {
    assert.deepEqual(weekdays('2026-12-18', '2026-12-22'), ['2026-12-18', '2026-12-21', '2026-12-22']);
  });
});

// A fake store over arrays, with missingDays/bigMoves computed the way the SQL does.
function fakeStore(closes = [], days = []) {
  // Codes with stored closes count as already logged, as after their backfill.
  const db = { closes: [...closes], splits: [], days: new Set(days), logged: new Map(closes.map((r) => [r.code, 1])) };
  const key = (r) => `${r.code}|${r.date}`;
  return {
    db,
    loggedCodes: async (codes) => new Set(codes.filter((c) => db.logged.has(c))),
    logCode: async ({ code, rows }) => { db.logged.set(code, rows); },
    missingDays: async (from, to) => weekdays(from, to).filter((d) => !db.days.has(d) && !db.closes.some((r) => r.date === d)),
    saveCloses: async (rows) => { const m = new Map(db.closes.map((r) => [key(r), r])); rows.forEach((r) => m.set(key(r), r)); db.closes = [...m.values()]; return rows.length; },
    saveSplits: async (rows) => { db.splits.push(...rows); return rows.length; },
    markDays: async (ds) => ds.forEach((d) => db.days.add(d)),
    pointCloses: async (codes, dates) => codes.flatMap((code) => dates.map((asked) => db.closes.filter((r) => r.code === code && r.date <= asked).sort((a, b) => (a.date < b.date ? 1 : -1))[0]).filter(Boolean)),
    bigMoves: async (codes, dates, pct) => db.closes.filter((c) => codes.includes(c.code) && dates.includes(c.date)).filter((c) => {
      const prev = db.closes.filter((p) => p.code === c.code && p.date < c.date).sort((a, b) => (a.date < b.date ? 1 : -1))[0];
      return prev && Math.abs(c.close / prev.close - 1) * 100 >= pct;
    }).map(({ code, date }) => ({ code, date })),
  };
}

// 300 more listed codes, already stored, so a whole-exchange day (100 calls) is cheaper than a call per code.
const MANY = Array.from({ length: 300 }, (_, i) => `C${i}`);
const SYMBOLS = [{ Code: 'MRCH', Currency: 'GBX', Type: 'Common Stock' }, { Code: 'CPG', Currency: 'USD', Type: 'Common Stock' }, { Code: 'XYZ', Currency: 'GBX', Type: 'ETF' },
  ...MANY.map((Code) => ({ Code, Currency: 'GBX', Type: 'Common Stock' }))];
const many = (date) => MANY.map((code) => ({ code, date, close: 100 }));

// EODHD over a price table: { CODE: { date: close } }. Bulk for a day with no prices answers the day before.
function fakeApi(prices, splits = {}) {
  const asked = [];
  const get = async (path, calls) => {
    asked.push(path);
    calls.n += path.startsWith('eod-bulk-last-day/') ? 100 : 1;
    if (path === 'exchange-symbol-list/LSE') return SYMBOLS;
    let m = /^eod-bulk-last-day\/LSE\?date=(.+)$/.exec(path);
    if (m) {
      const dates = Object.values(prices).flatMap((p) => Object.keys(p)).filter((d) => d <= m[1]).sort();
      const d = dates[dates.length - 1];
      return [...Object.entries(prices).filter(([, p]) => p[d]).map(([code, p]) => ({ code, date: d, close: p[d], volume: 1 })), { code: 'OTHER', date: d, close: 5 }];
    }
    m = /^eod\/(\w+)\.LSE\?from=(.+)$/.exec(path);
    if (m) return Object.entries(prices[m[1]] || {}).filter(([d]) => d >= m[2]).map(([date, close]) => ({ date, close, volume: 1 }));
    m = /^splits\/(\w+)\.LSE\?from=(.+)$/.exec(path);
    if (m) return (splits[m[1]] || []).filter((x) => x.date >= m[2]);
    throw new Error(`unexpected ${path}`);
  };
  return { get, asked };
}

describe('update', () => {
  const now = new Date('2026-12-22T08:00:00Z'); // Tuesday; yesterday Monday 21st
  const from = '2021-12-22';

  it('makes no calls when every weekday is filled or answered for', async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-21', close: 683 }], weekdays(from, '2026-12-20'));
    const api = fakeApi({});
    const run = await update({ codes: ['MRCH'], now, get: api.get, store });
    assert.equal(run.calls, 0);
    assert.equal(run.upToDate, true);
  });

  it('first run: backfills closes and splits per code, marks holidays, skips unlisted codes', async () => {
    const store = fakeStore();
    const api = fakeApi({ MRCH: { '2026-12-18': 675, '2026-12-21': 683 }, CPG: { '2026-12-21': 36.29 } }, { CPG: [{ date: '2024-05-01', split: '2.000000/1.000000' }] });
    const run = await update({ codes: ['MRCH', 'CPG', 'PAC'], now, get: api.get, store });
    assert.equal(run.calls, 5); // symbol list + 2 x (closes + splits)
    assert.deepEqual(run.notListed, ['PAC']);
    assert.equal(run.backfilled, 2);
    assert.deepEqual(store.db.splits, [{ code: 'CPG', date: '2024-05-01', ratio: 2 }]);
    assert.ok(store.db.days.has('2021-12-27')); // a day no code had: answered for
    assert.equal(store.db.closes.find((r) => r.code === 'CPG').currency, 'USD');
    assert.equal(status.last, run);
    assert.equal(store.db.logged.get('MRCH'), 2);
  });

  it('logs a code EODHD has no prices for, so its history is never fetched again', async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-21', close: 683 }], weekdays(from, '2026-12-20'));
    const api = fakeApi({ MRCH: { '2026-12-21': 683 } }); // CPG listed, but no prices
    const first = await update({ codes: ['MRCH', 'CPG'], now, get: api.get, store });
    assert.equal(first.calls, 3); // symbol list, CPG closes, CPG splits
    assert.equal(store.db.logged.get('CPG'), 0);
    const again = await update({ codes: ['MRCH', 'CPG'], now, get: api.get, store });
    assert.equal(again.calls, 0);
  });

  it("doesn't fetch the symbol list every run for a code the last run found isn't on EODHD", async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-21', close: 683 }], weekdays(from, '2026-12-20'));
    const api = fakeApi({ MRCH: { '2026-12-21': 683 } });
    const first = await update({ codes: ['MRCH', 'PAC'], now, get: api.get, store });
    assert.equal(first.calls, 1); // symbol list: PAC isn't there
    assert.deepEqual(first.notListed, ['PAC']);
    const again = await update({ codes: ['MRCH', 'PAC'], now, get: api.get, store });
    assert.equal(again.calls, 0);
    assert.deepEqual(again.notListed, ['PAC']);
  });

  it('stops at the per-run call limit and carries on next run', async () => {
    const store = fakeStore();
    const api = fakeApi({ MRCH: { '2026-12-21': 683 }, CPG: { '2026-12-21': 36 } });
    const run = await update({ codes: ['MRCH', 'CPG'], now, get: api.get, store, maxCalls: 4 });
    assert.equal(run.capped, true);
    assert.equal(run.calls, 4); // list, both closes, MRCH splits; CPG splits would pass the limit
    assert.match(run.errors[0], /4-call limit/);
    assert.equal(store.db.logged.size, 1);
    const next = await update({ codes: ['MRCH', 'CPG'], now, get: api.get, store, maxCalls: 4 });
    assert.equal(next.capped, false);
    assert.equal(store.db.logged.size, 2);
  });

  it('stops at the time limit without calling EODHD', async () => {
    const store = fakeStore();
    const api = fakeApi({ MRCH: { '2026-12-21': 683 } });
    const run = await update({ codes: ['MRCH'], now, get: api.get, store, maxMs: -1 });
    assert.equal(run.capped, true);
    assert.deepEqual(api.asked, []);
    assert.match(run.errors[0], /time limit/);
  });

  it('fills a short gap with one whole-exchange call per day', async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-17', close: 670 }, { code: 'CPG', date: '2026-12-17', close: 36 }, ...many('2026-12-17')], weekdays(from, '2026-12-17'));
    const api = fakeApi({ MRCH: { '2026-12-18': 675, '2026-12-21': 683 }, CPG: { '2026-12-18': 36.1, '2026-12-21': 36.29 } });
    const run = await update({ codes: ['MRCH', 'CPG', ...MANY], now, get: api.get, store });
    assert.deepEqual(api.asked, ['exchange-symbol-list/LSE', 'eod-bulk-last-day/LSE?date=2026-12-18', 'eod-bulk-last-day/LSE?date=2026-12-21']);
    assert.equal(run.calls, 201);
    assert.deepEqual(run.days, ['2026-12-18', '2026-12-21']);
    assert.ok(!store.db.closes.some((r) => r.code === 'OTHER'));
  });

  it("doesn't settle the newest day when EODHD hasn't published it yet", async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-18', close: 675 }, ...many('2026-12-18')], weekdays(from, '2026-12-18'));
    const api = fakeApi({ MRCH: { '2026-12-18': 675 } }); // Monday not out yet: bulk answers Friday
    const run = await update({ codes: ['MRCH', ...MANY], now, get: api.get, store });
    assert.deepEqual(api.asked, ['exchange-symbol-list/LSE', 'eod-bulk-last-day/LSE?date=2026-12-21']);
    assert.deepEqual(run.days, []);
    assert.ok(!store.db.days.has('2026-12-21'));
  });

  it('fills a long gap per code when that costs less, and marks the holidays in it', async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-11-30', close: 600 }], weekdays(from, '2026-11-30'));
    const api = fakeApi({ MRCH: { '2026-12-01': 610, '2026-12-21': 683 } });
    const run = await update({ codes: ['MRCH'], now, get: api.get, store });
    assert.deepEqual(api.asked, ['exchange-symbol-list/LSE', 'eod/MRCH.LSE?from=2026-12-01']);
    assert.equal(run.calls, 2);
    assert.ok(store.db.days.has('2026-12-10'));
  });

  it('checks for a split when a fetched day moves 20% or more', async () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-18', close: 680 }, ...many('2026-12-18')], weekdays(from, '2026-12-18'));
    const api = fakeApi({ MRCH: { '2026-12-18': 680, '2026-12-21': 340 } }, { MRCH: [{ date: '2026-12-21', split: '2.000000/1.000000' }] });
    const run = await update({ codes: ['MRCH', ...MANY], now, get: api.get, store });
    assert.deepEqual(api.asked.slice(-1), ['splits/MRCH.LSE?from=2026-12-21']);
    assert.equal(run.splits, 1);
    assert.equal(run.calls, 102);
  });
});

describe('updateFx (ADR-037)', () => {
  it('stores 5 years of the exchange rates once, then 10 days a call, and reports a failure without throwing', async () => {
    const store = fakeStore();
    const asked = [];
    const get = async (path, calls) => {
      calls.n += 1;
      asked.push(path);
      if (path.startsWith('eod/GBPEUR')) throw new Error('HTTP 500');
      if (path.startsWith('eod/USDGEL')) return [{ date: '2021-12-22', close: 3 }, { date: '2026-12-21', close: 2.5 }, { date: '2026-12-20', close: 9 }];
      return [{ date: '2021-12-22', close: 1.33 }, { date: '2026-12-21', close: 1.26 }];
    };
    const r = await prices.updateFx({ now: new Date('2026-12-22T10:00:00Z'), get, store });
    assert.deepEqual(asked, ['eod/GBPUSD.FOREX?from=2021-12-22', 'eod/GBPEUR.FOREX?from=2021-12-22', 'eod/USDGEL.FOREX?from=2021-12-22']);
    assert.equal(r.calls, 3);
    assert.deepEqual(store.db.closes.map((c) => [c.code, c.date, c.close]), [['GBPUSD.FOREX', '2021-12-22', 1.33], ['GBPUSD.FOREX', '2026-12-21', 1.26], ['GBPGEL.FOREX', '2021-12-22', 3 * 1.33], ['GBPGEL.FOREX', '2026-12-21', 2.5 * 1.26]], 'the lari through the dollar, on days both have a rate');
    assert.match(r.errors[0], /GBPEUR\.FOREX: HTTP 500/);
    assert.equal(r.saved, 4);
    // Next run: GBP/USD has Monday's rate (the last weekday), so only GBP/EUR is asked for again.
    asked.length = 0;
    const again = await prices.updateFx({ now: new Date('2026-12-22T13:00:00Z'), get, store });
    assert.deepEqual(asked, ['eod/GBPEUR.FOREX?from=2021-12-22']);
    assert.equal(again.calls, 1);
    asked.length = 0;
    await prices.updateFx({ now: new Date('2026-12-23T10:00:00Z'), get, store });
    assert.equal(asked[0], 'eod/GBPUSD.FOREX?from=2026-12-13', 'the early rates are stored: only the last days');
  });
  it('stores nothing from a feed that has stopped', async () => {
    const store = fakeStore();
    const r = await prices.updateFx({ now: new Date('2026-12-22T10:00:00Z'), get: async () => [{ date: '2024-11-30', close: 2.77 }], store });
    assert.deepEqual([store.db.closes, r.errors.length], [[], 3]);
    assert.match(r.errors[2], /GBPGEL\.FOREX: no rate in the last 10 days/);
  });
});

describe('updateDividends (ADR-057)', () => {
  it('asks for the codes due, adds a special to the ordinary of the same day, and carries on after a failure', async () => {
    const saved = {};
    const splits = [];
    const store = { dividendsDue: async (codes, before) => { assert.equal(before.toISOString().slice(0, 10), '2026-12-15'); return codes.filter((c) => c !== 'FRESH'); }, saveDividends: async (code, rows) => { saved[code] = rows; return rows.length; }, saveSplits: async (rows) => { splits.push(...rows); return rows.length; } };
    const asked = [];
    const get = async (path) => {
      asked.push(path);
      if (/BAD/.test(path)) throw new Error('EODHD div/BAD.LSE: HTTP 500');
      if (/NONE/.test(path)) throw new Error('EODHD div/NONE.LSE: HTTP 404');
      if (/^splits/.test(path)) return [{ date: '2026-05-14', split: '3.000000/4.000000' }]; // with the special: the price didn't move (ADR-064)
      return [{ date: '2026-05-14', value: 0.05, unadjustedValue: 0.5, currency: 'GBP' }, { date: '2026-05-14', unadjustedValue: 0.25, currency: 'GBP' }, { date: '2026-10-08', value: 12, currency: 'GBX' }, { date: '2026-11-01', value: 0, currency: 'GBX' }];
    };
    const r = await prices.updateDividends({ codes: ['VOD', 'BAD', 'NONE', 'FRESH', 'VOD', ''], now: new Date('2026-12-22T10:00:00Z'), get, store });
    assert.deepEqual(asked.sort(), ['div/NONE.LSE?from=2021-12-22', 'div/VOD.LSE?from=2021-12-22', 'splits/BAD.LSE?from=2021-12-22', 'splits/NONE.LSE?from=2021-12-22', 'splits/VOD.LSE?from=2021-12-22']);
    assert.deepEqual([splits, r.splits], [[{ code: 'VOD', date: '2026-05-14', ratio: 0.75 }], 1]);
    assert.deepEqual(saved, { VOD: [{ date: '2026-05-14', amount: 0.75, currency: 'GBP' }, { date: '2026-10-08', amount: 12, currency: 'GBX' }], NONE: [] });
    assert.deepEqual([r.saved, r.errors.length], [2, 1]);
  });
});

describe('updateIndex (ADR-038)', () => {
  it('fetches 5 years of the All-Share fund once, then only from the day after the last close, and reports a failure', async () => {
    const store = fakeStore();
    const asked = [];
    let answer = [{ date: '2021-12-22', close: 4100 }, { date: '2026-12-18', close: 5760 }];
    const get = async (path, calls) => { calls.n += 1; asked.push(path); if (answer instanceof Error) throw answer; return answer; };
    const now = new Date('2026-12-22T10:00:00Z');
    assert.deepEqual(await prices.updateIndex({ now, get, store }), { calls: 1, saved: 2, error: null });
    answer = new Error('HTTP 403');
    assert.equal((await prices.updateIndex({ now, get, store })).error, 'HTTP 403');
    assert.equal(prices.status.indexError, 'HTTP 403');
    answer = [{ date: '2026-12-21', close: 5797.4 }];
    assert.equal((await prices.updateIndex({ now, get, store })).saved, 1);
    assert.equal(prices.status.indexError, null);
    assert.equal((await prices.updateIndex({ now, get, store })).calls, 0); // Monday's close is in
    assert.deepEqual(asked, ['eod/FTAL.LSE?from=2021-12-22', 'eod/FTAL.LSE?from=2026-12-19', 'exchange-symbol-list/LSE', 'eod/FTAL.LSE?from=2026-12-19']);
  });

  it('says so when EODHD has nothing for the index, and which codes it lists', async () => {
    const r = await prices.updateIndex({ now: new Date('2026-12-22T10:00:00Z'), get: async (path) => (path.startsWith('eod') ? [] : [{ Code: 'XYZ', Name: 'Other All-Share ETF' }, { Code: 'UKX', Name: 'FTSE 100' }]), store: fakeStore() });
    assert.equal(r.error, "EODHD returned no closes. EODHD's London All-Share codes: XYZ (Other All-Share ETF)");
  });
});

describe('filling gaps in single codes (ADR-040)', () => {
  const now = new Date('2026-12-22T10:00:00Z');
  // MRCH lacks two old dates and yesterday; everything else is in.
  const setup = () => {
    const store = fakeStore([{ code: 'MRCH', date: '2026-12-18', close: 100 }], weekdays('2021-12-22', '2026-12-21'));
    const gone = new Set();
    const lacking = ['2026-11-02', '2026-11-03', '2026-12-21'];
    store.gaps = async () => [{ code: 'MRCH', currency: 'GBX', missing: lacking.filter((d) => !gone.has(d) && !store.db.closes.some((r) => r.date === d)) }];
    store.markUnavailable = async (code, dates) => dates.forEach((d) => gone.add(d));
    return { store, gone };
  };
  const api = (answer) => {
    const asked = [];
    return { asked, get: async (path, calls) => { calls.n++; asked.push(path); if (path.startsWith('exchange')) return SYMBOLS; if (answer instanceof Error) throw answer; return answer; } };
  };

  it('asks once per code, saves only the missing dates, and notes old ones EODHD lacks', async () => {
    const { store, gone } = setup();
    const { asked, get } = api([{ date: '2026-11-02', close: 98 }, { date: '2026-11-04', close: 55 }]);
    const run = await update({ codes: ['MRCH'], now, get, store, fillGaps: true });
    assert.deepEqual(asked, ['exchange-symbol-list/LSE', 'eod/MRCH.LSE?from=2026-11-02&to=2026-12-21']);
    assert.deepEqual(run.errors, []);
    assert.deepEqual([run.saved, run.unavailable], [1, 1]);
    assert.deepEqual([...gone], ['2026-11-03']); // yesterday's close may only be late
    assert.deepEqual(store.db.closes.map((r) => r.date).sort(), ['2026-11-02', '2026-12-18']);
  });

  it('notes nothing when the request fails, and the scheduled run leaves gaps alone', async () => {
    const { store, gone } = setup();
    const failed = await update({ codes: ['MRCH'], now, get: api(new Error('EODHD eod/MRCH.LSE: HTTP 500')).get, store, fillGaps: true });
    assert.match(failed.errors[0], /^MRCH: .*HTTP 500/);
    assert.equal(gone.size, 0);
    const { asked, get } = api([]);
    assert.equal((await update({ codes: ['MRCH'], now, get, store })).upToDate, true);
    assert.deepEqual(asked, []);
  });

  it('counts every close saved when several codes are filled at once', async () => {
    const { store } = setup();
    store.gaps = async () => ['MRCH', 'CPG', 'XYZ'].map((code) => ({ code, currency: 'GBX', missing: ['2026-11-02'] }));
    const save = store.saveCloses;
    store.saveCloses = async (rows) => { await new Promise((r) => setTimeout(r, 5)); return save(rows); };
    const run = await update({ codes: ['MRCH'], now, get: api([{ date: '2026-11-02', close: 98 }]).get, store, fillGaps: true });
    assert.equal(run.saved, 3);
  });

  it('takes a 404 as having nothing', async () => {
    const { store, gone } = setup();
    const run = await update({ codes: ['MRCH'], now, get: api(new Error('EODHD eod/MRCH.LSE: HTTP 404 Ticker Not Found')).get, store, fillGaps: true });
    assert.deepEqual([run.errors, gone.size], [[], 2]);
  });

  it('says in plain words why the feed can\'t be used', async () => {
    const fail = (message) => prices.check({ now, get: async () => { throw new Error(message); } });
    await prices.check({ now, get: async (path) => { assert.equal(path, 'eod/VOD.LSE?from=2026-12-15'); return []; } });
    await assert.rejects(fail('EODHD eod/VOD.LSE: HTTP 401 x'), /rejected the API key/);
    await assert.rejects(fail('EODHD eod/VOD.LSE: HTTP 402 x'), /call limit/);
    await assert.rejects(fail('fetch failed'), /fetch failed/);
  });
});
