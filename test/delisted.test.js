// De-listed companies in the factor history (ADR-049).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
if (process.env.TEST_DATABASE_URL) process.env.DATABASE_URL = process.env.TEST_DATABASE_URL; // before anything loads lib/db
const { SECTORS } = require('../config/sectors');
const DRAFT = require('../config/delisted');
const prices = require('../lib/prices');

describe('config/delisted.js', () => {
  it('has each company once, complete, and none that is on the drafted active list', () => {
    assert.equal(new Set(DRAFT.map((c) => c.lei)).size, DRAFT.length);
    const active = require('../config/sectors').DEFAULTS || {};
    for (const c of DRAFT) {
      assert.match(c.lei, /^[A-Z0-9]{20}$/, c.name);
      assert.ok(c.name && c.ticker && SECTORS.includes(c.sector), c.name);
      assert.ok(/^202[1-6]-\d\d-\d\d$/.test(c.last_day) && ![0, 6].includes(new Date(c.last_day).getUTCDay()), `${c.name} ${c.last_day}`);
      assert.equal(active[c.lei], undefined, c.name);
    }
  });
});

describe('lib/prices.js updateDelisted', () => {
  const company = (over) => ({ lei: 'L1', name: 'Dechra Pharmaceuticals', ticker: 'DPH', last_day: '2024-01-15', code: 'L1.GONE', ...over });
  const symbol = (Code, Name, Type = 'Common Stock') => ({ Code, Name, Type, Currency: 'GBX' });
  const day = (date, close = 100) => ({ date, close, volume: 1 });
  async function run(companies, symbols, eod) {
    const asked = [];
    const saved = { closes: [], splits: [], outcomes: {} };
    const out = await prices.updateDelisted({
      companies,
      now: new Date('2026-12-22T12:00:00Z'),
      save: async (lei, outcome) => { saved.outcomes[lei] = outcome; },
      get: async (path) => {
        asked.push(path.split('?')[0]);
        if (path.startsWith('exchange-symbol-list')) return symbols;
        if (path.startsWith('splits/')) return [];
        const rows = eod[/^eod\/(.+)\.LSE/.exec(path)[1]];
        if (!rows) throw new Error('HTTP 500');
        return rows;
      },
      store: { deleteCode: async () => {}, saveSplits: async (r) => saved.splits.push(...r), saveCloses: async (r) => saved.closes.push(...r) },
    });
    return { out, asked, ...saved };
  }

  it('asks for nothing when there is nobody to look for', async () => {
    assert.deepEqual((await run([], [], {})).asked, []);
  });
  it('stores the closes under the company’s own code', async () => {
    const r = await run([company()], [symbol('DPH', 'Dechra Pharmaceuticals PLC')], { DPH: [day('2024-01-12'), day('2024-01-15', 3870)] });
    assert.deepEqual(r.closes.map((x) => [x.code, x.date, x.close, x.currency]), [['L1.GONE', '2024-01-12', 100, 'GBX'], ['L1.GONE', '2024-01-15', 3870, 'GBX']]);
    assert.deepEqual(r.outcomes.L1, { ticker: 'DPH', closes: 2, first: '2024-01-12', last: '2024-01-15' });
  });
  it('refuses a reused ticker’s prices, and finds the company under another code by its name', async () => {
    const reused = await run([company()], [symbol('DPH', 'Dechra Pharmaceuticals')], { DPH: [day('2026-12-21')] });
    assert.deepEqual([reused.closes, reused.outcomes.L1.last_day], [[], '2024-01-15']);
    assert.match(reused.outcomes.L1.error, /end on 2026-12-21, not near 2024-01-15/);
    const other = await run([company()], [symbol('DPH', 'Dolphin Holdings'), symbol('DPH1', 'Dechra Pharma Bond', 'BOND'), symbol('0DPH', 'DECHRA PHARMACEUTICALS PLC')], { DPH: [day('2026-12-21')], '0DPH': [day('2024-01-15')] });
    assert.deepEqual(other.asked.filter((p) => p.startsWith('eod/')), ['eod/DPH.LSE', 'eod/0DPH.LSE']);
    assert.equal(other.outcomes.L1.closes, 1);
  });
  it('records a company EODHD doesn’t have, but not a failed request', async () => {
    const r = await run([company(), company({ lei: 'L2', name: 'Nobody', ticker: 'ZZZ' })], [symbol('DPH', 'Dechra')], {});
    assert.deepEqual(Object.keys(r.outcomes), ['L2']);
    assert.match(r.outcomes.L2.error, /no de-listed share/);
    assert.equal(r.out.errors.length, 1);
  });
});

describe('de-listed companies with a database', { skip: !process.env.TEST_DATABASE_URL && 'TEST_DATABASE_URL not set' }, () => {
  const GONE = 'DELISTEDTESTGONE0001';
  const LIVE = 'DELISTEDTESTLIVE0001';
  const now = new Date('2026-12-22T12:00:00Z');
  const PORT = 48191;
  let store;
  let history;
  let priceStore;
  let watchlistStore;
  let pool;
  let httpServer;
  const clean = async () => {
    for (const t of ['delisted_companies', 'factor_history', 'watchlist_companies']) await pool.query(`DELETE FROM ${t} WHERE lei = ANY($1)`, [[GONE, LIVE]]);
    await pool.query("DELETE FROM price_closes WHERE code IN ('DLIVE', 'DGONE', $1)", [`${GONE}.GONE`]);
    await pool.query("DELETE FROM price_splits WHERE code IN ('DGONE', $1)", [`${GONE}.GONE`]);
    await pool.query('DELETE FROM factor_history_state');
    await pool.query('DELETE FROM delisted_state');
  };
  const post = async (body) => {
    const res = await fetch(`http://localhost:${PORT}/api/delisted`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    return { status: res.status, data: await res.json() };
  };
  const find = (list) => list.companies.find((c) => c.lei === GONE);
  before(async () => {
    process.env.PORT = String(PORT);
    delete process.env.APP_PASSWORD;
    delete process.env.EODHD_API_KEY; // no request may leave
    [store, history, priceStore, watchlistStore] = ['delistedStore', 'factorHistory', 'priceStore', 'watchlistStore'].map((s) => require(`../lib/${s}`));
    pool = require('../lib/db').getPool();
    await Promise.all([store.ensureSchema(), history.ensureSchema(), priceStore.splitsFor(['-']), watchlistStore.listCompanies()]);
    await clean();
    const closes = [];
    for (let d = Date.parse('2024-06-03'); d <= now; d += 7 * 86400000) {
      const date = new Date(d).toISOString().slice(0, 10);
      closes.push({ code: 'DLIVE', date, close: 100 + closes.length, volume: 1, currency: 'GBX' });
      if (date <= '2026-04-13') closes.push({ code: 'DGONE', date, close: 200, volume: 1, currency: 'GBX' });
    }
    await priceStore.saveCloses(closes);
    await priceStore.saveSplits([{ code: 'DGONE', date: '2024-06-05', ratio: 2 }]);
    await watchlistStore.saveCompanies([{ lei: GONE, name: 'Gone Group', ticker: 'DGONE', kind: 'company', sector: 'Energy' }], []);
    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));
  });
  after(async () => {
    await new Promise((r) => httpServer.close(r));
    await new Promise((r) => setTimeout(r, 500)); // the recalculation the last change started
    await clean();
    await pool.end();
  });

  it('refuses what isn’t valid', async () => {
    for (const body of [{}, { company: { lei: 'x' } }, { move: LIVE.toLowerCase() }, { company: { lei: GONE, last_day: '2026-02-30' } }, { company: { lei: GONE, last_day: '2999-01-01' } }, { company: { lei: GONE, sector: 'Cheese' } }, { company: { lei: GONE, ticker: '???' } }]) {
      assert.equal((await post(body)).status, 400, JSON.stringify(body));
    }
    assert.equal((await post({ move: LIVE })).status, 404);
  });

  it('moves a company from the watchlist with its closes and splits, and is off until switched on', async () => {
    const { status, data } = await post({ move: GONE });
    assert.deepEqual([status, data.included], [200, false]);
    const c = find(data);
    assert.deepEqual([c.name, c.ticker, c.sector, c.last_day, c.drafted, c.prices.closes > 90], ['Gone Group', 'DGONE', 'Energy', '2026-04-13', false, true]);
    assert.equal((await watchlistStore.listCompanies()).some((w) => w.lei === GONE), false);
    assert.equal((await priceStore.splitsFor([`${GONE}.GONE`]))[0].ratio, 2);
    assert.deepEqual(await store.forHistory(), []);
    assert.equal((await post({ included: true })).data.included, true);
    assert.deepEqual((await store.forHistory()).map((x) => [x.lei, x.code, x.last_day]), [[GONE, `${GONE}.GONE`, '2026-04-13']]);
    assert.deepEqual(await store.forHistory(new Set([GONE])), [], 'back on the watchlist: counts there');
  });

  it('keeps the closes for a date near the last one, and asks again for another ticker or a far date', async () => {
    const after = async (company) => find((await post({ company: { lei: GONE, ...company } })).data).prices;
    assert.ok(await after({ last_day: '2026-04-20' }));
    assert.equal(await after({ last_day: '2026-08-03' }), null);
    assert.equal(await after({ last_day: '2026-04-13', ticker: 'OTHER' }), null);
    assert.ok(await after({ ticker: 'DGONE' }));
  });

  it('its closes don’t answer for a day the live companies lack', async () => {
    await priceStore.saveCloses([{ code: `${GONE}.GONE`, date: '2026-03-04', close: 200, volume: 1, currency: 'GBX' }]);
    assert.deepEqual(await priceStore.missingDays('2026-03-04', '2026-03-04'), ['2026-03-04']);
  });

  it('counts up to its last trading day, and leaves no months behind when switched off', async () => {
    const stores = { priceStore, statementsStore: require('../lib/statementsStore'), cacheStore: require('../lib/cacheStore'), tradingDay: prices.tradingDay, now };
    await stores.cacheStore.getStates(['-']);
    const live = { lei: LIVE, kind: 'company', sector: 'Energy', code: 'DLIVE' };
    const rankAt = async (month) => ((await history.history(LIVE)).find((m) => m.month === month) || { ranks: {} }).ranks.momentum;
    await history.update([live, ...await store.forHistory()], stores);
    // The changes above started the server's own run, which can also take this one's place in the queue: ask until it's done.
    for (let i = 0; i < 100 && !(await history.history(LIVE)).some((m) => m.month === '2026-11-30'); i++) {
      await new Promise((r) => setTimeout(r, 100));
      await history.update([live, ...await store.forHistory()], stores);
    }
    const months = (await history.history(GONE)).map((m) => m.month);
    assert.equal(months[months.length - 1], '2026-03-31');
    const [during, later] = [await rankAt('2026-03-31'), await rankAt('2026-05-31')];
    assert.ok(during > later, `the live one beats it while it is listed (${during}), then is alone (${later})`);
    await store.setIncluded(false);
    assert.equal(await history.update([live, ...await store.forHistory()], stores), 60);
    assert.deepEqual(await history.history(GONE), []);
  });

  it('is removed; a drafted one can only be left out', async () => {
    assert.equal(find((await post({ remove: GONE })).data), undefined);
    const lei = DRAFT[0].lei;
    const { data } = await post({ company: { lei, included: false } });
    assert.deepEqual(data.companies.filter((c) => c.lei === lei).map((c) => [c.name, c.included, c.drafted]), [[DRAFT[0].name, false, true]]);
    await pool.query('DELETE FROM delisted_companies WHERE lei = $1', [lei]);
  });
});
