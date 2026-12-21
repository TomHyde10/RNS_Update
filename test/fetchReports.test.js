// Unit tests for lib/fetchReports.js's NSM caching logic - in particular
// the "delta fetch" behaviour added so a stale-but-present cache only asks
// NSM for what's new since it was last refreshed, instead of re-fetching
// everything every time the Refresh button is clicked (or the TTL simply
// expires). mergeItems()/itemKey()/catchUpSize() are pure and tested
// directly; fetchForLeiCached()'s actual decision-making (full fetch vs.
// cache hit vs. delta fetch) is exercised end-to-end through fetchReports()
// with global.fetch mocked, so no real network/NSM/Postgres dependency.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { mergeItems, itemKey, catchUpSize, slimItem, pruneOld } = require('../lib/fetchReports');

describe('itemKey', () => {
  it('prefers disclosure_id when present', () => {
    assert.equal(itemKey({ disclosure_id: 'd1', _id: 'x1' }), 'd1');
  });

  it('falls back to _id when there is no disclosure_id', () => {
    assert.equal(itemKey({ _id: 'x1' }), 'x1');
  });

  it('falls back to a composite key when neither id is present', () => {
    const item = { lei: 'LEI1', type: 'NAV', publication_date: '2026-01-01', headline: 'H' };
    assert.equal(itemKey(item), 'LEI1|NAV|2026-01-01|H');
  });
});

describe('mergeItems', () => {
  it('keeps items only the old page knows about', () => {
    const old = [{ disclosure_id: '1', submitted_date: '2026-01-01T00:00:00Z' }];
    const merged = mergeItems(old, []);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].disclosure_id, '1');
  });

  it('adds items only the fresh page knows about', () => {
    const fresh = [{ disclosure_id: '2', submitted_date: '2026-01-02T00:00:00Z' }];
    const merged = mergeItems([], fresh);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].disclosure_id, '2');
  });

  it('the fresh copy wins on a collision (e.g. a republished filing)', () => {
    const old = [{ disclosure_id: '1', headline: 'Old headline', submitted_date: '2026-01-01T00:00:00Z' }];
    const fresh = [{ disclosure_id: '1', headline: 'Amended headline', submitted_date: '2026-01-01T00:00:00Z' }];
    const merged = mergeItems(old, fresh);
    assert.equal(merged.length, 1);
    assert.equal(merged[0].headline, 'Amended headline');
  });

  it('sorts the merged result newest-first', () => {
    const old = [{ disclosure_id: '1', submitted_date: '2026-01-01T00:00:00Z' }];
    const fresh = [{ disclosure_id: '2', submitted_date: '2026-01-03T00:00:00Z' }];
    const merged = mergeItems(old, fresh);
    assert.deepEqual(merged.map((i) => i.disclosure_id), ['2', '1']);
  });
});

describe('slimItem and pruneOld (ADR-006)', () => {
  it('keeps only the fields the app reads', () => {
    const slim = slimItem({ lei: 'L', headline: 'H', type: 'T', disclosure_id: 'd', submitted_date: '2026-01-01', extra: 'x', another: 1 });
    assert.deepEqual(Object.keys(slim).sort(), ['disclosure_id', 'headline', 'lei', 'submitted_date', 'type']);
  });

  it('drops filings older than eight years, keeps the rest (ADR-024)', () => {
    const day = 24 * 60 * 60 * 1000;
    const at = (daysAgo) => new Date(Date.now() - daysAgo * day).toISOString();
    const kept = pruneOld([
      { disclosure_id: 'new', submitted_date: at(10) },
      { disclosure_id: 'edge', submitted_date: at(8 * 365 - 5) },
      { disclosure_id: 'old', submitted_date: at(8 * 365 + 5) },
      { disclosure_id: 'undated' },
    ]);
    assert.deepEqual(kept.map((i) => i.disclosure_id), ['new', 'edge', 'undated']);
  });
});

describe('catchUpSize', () => {
  it('floors at one day for a gap under 24h', () => {
    assert.equal(catchUpSize(60 * 1000), 100); // resultsPerCompany(1) = max(100, 15)
  });

  it('scales up with a longer gap', () => {
    assert.equal(catchUpSize(10 * 24 * 60 * 60 * 1000), 150); // resultsPerCompany(10) = max(100, 150)
  });

  it('is capped at one NSM page', () => {
    assert.equal(catchUpSize(200 * 24 * 60 * 60 * 1000), 1000); // min(NSM_PAGE_SIZE, resultsPerCompany(200) = 3000)
  });
});

describe('fetchReports caching end-to-end (mocked NSM, in-memory cache)', () => {
  let fetchReports;
  const originalFetch = global.fetch;
  const originalTtl = process.env.NSM_CACHE_TTL_MINUTES;
  const originalDbUrl = process.env.DATABASE_URL;
  const LEI = 'AAAAAAAAAAAAAAAAAAAA';

  before(() => {
    // Forces the in-memory cache path (never touches Postgres). A whole
    // number of minutes, deliberately - NSM_CACHE_TTL_MINUTES is parsed
    // with parseInt(), which truncates "0.01" down to 0, not a fast TTL;
    // staleness is instead simulated below by advancing Date.now(), not by
    // shrinking the TTL. CACHE_TTL_MS is computed once at module load from
    // this env var, hence the require.cache reset.
    delete process.env.DATABASE_URL;
    process.env.NSM_CACHE_TTL_MINUTES = '1';
    delete require.cache[require.resolve('../lib/fetchReports')];
    ({ fetchReports } = require('../lib/fetchReports'));
  });

  after(() => {
    global.fetch = originalFetch;
    if (originalTtl === undefined) delete process.env.NSM_CACHE_TTL_MINUTES;
    else process.env.NSM_CACHE_TTL_MINUTES = originalTtl;
    if (originalDbUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDbUrl;
    delete require.cache[require.resolve('../lib/fetchReports')];
  });

  function nsmItem(headline, id, when) {
    return {
      lei: LEI,
      company: 'Test Co',
      headline,
      type: 'Half-year Financial Report',
      disclosure_id: id,
      publication_date: when.toISOString(),
      submitted_date: when.toISOString(),
    };
  }

  it('never has more than NSM_CONCURRENCY NSM requests in flight, however many companies', async () => {
    const { NSM_CONCURRENCY } = require('../lib/fetchReports');
    const leis = Array.from({ length: 50 }, (_, i) => `CONC${String(i).padStart(16, '0')}`);
    let active = 0;
    let peak = 0;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      peak = Math.max(peak, ++active);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      return { ok: true, json: async () => ({ hits: { hits: [] } }) };
    };
    const { status } = await fetchReports({ leis: leis.join(','), days: 7 });
    assert.equal(status, 200);
    assert.equal(calls, 50);
    assert.equal(peak, NSM_CONCURRENCY);
  });

  it('a cold cache does one full-size fetch and caches the result', async () => {
    const now = new Date();
    let calls = 0;
    let capturedSize;
    global.fetch = async (url, opts) => {
      calls++;
      capturedSize = JSON.parse(opts.body).size;
      return { ok: true, json: async () => ({ hits: { hits: [{ _source: nsmItem('Old report', 'id-1', now) }] } }) };
    };

    const { status, body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
    assert.equal(status, 200);
    assert.equal(calls, 1);
    assert.equal(capturedSize, 450); // resultsPerCompany(30) = max(100, 30*15)
    assert.equal(body.count, 1);
    assert.equal(body.cachedLeis, undefined);
    assert.equal(body.deltaLeis, undefined);
  });

  it('a fresh cache (within the TTL) is served with no NSM call at all', async () => {
    let calls = 0;
    global.fetch = async () => { calls++; throw new Error('must not hit NSM for a fresh cache'); };

    const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
    assert.equal(calls, 0);
    assert.equal(body.count, 1);
    assert.deepEqual(body.cachedLeis, [LEI]);
  });

  it('maxAgeMs (used by MCP) serves a cache past the default TTL, and calls NSM once it is older than maxAgeMs', async () => {
    const HOUR = 60 * 60 * 1000;
    const realDateNow = Date.now;
    let calls = 0;
    // Fails on purpose, so the stale cache is served and left unchanged
    // for the tests below - calls still shows whether NSM was asked.
    global.fetch = async () => { calls++; return { ok: false, status: 503, text: async () => 'down' }; };

    try {
      Date.now = () => realDateNow() + 61 * 1000; // past the 1-minute test TTL, within an hour
      const within = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report', maxAgeMs: HOUR });
      assert.equal(calls, 0);
      assert.deepEqual(within.body.cachedLeis, [LEI]);

      Date.now = () => realDateNow() + HOUR + 1000;
      await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report', maxAgeMs: HOUR });
      assert.equal(calls, 1);
    } finally {
      Date.now = realDateNow;
    }
  });

  it('a stale cache does a smaller delta fetch and merges it with what was already cached', async () => {
    // Simulates the TTL lapsing by moving Date.now() forward past it,
    // rather than actually waiting a minute in real time - fetchedAt was
    // itself recorded with Date.now(), so this is consistent with what a
    // real elapsed minute would look like to isFresh().
    const realDateNow = Date.now;
    Date.now = () => realDateNow() + 61 * 1000;

    try {
      const now = new Date();
      let calls = 0;
      let capturedSize;
      global.fetch = async (url, opts) => {
        calls++;
        capturedSize = JSON.parse(opts.body).size;
        return { ok: true, json: async () => ({ hits: { hits: [{ _source: nsmItem('New report', 'id-2', now) }] } }) };
      };

      const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
      assert.equal(calls, 1, 'a delta refresh should still only take one NSM request per company');
      assert.ok(capturedSize < 450, `a delta fetch should ask for far fewer items than the original full fetch (got ${capturedSize})`);
      assert.deepEqual(body.deltaLeis, [LEI]);
      assert.equal(body.cachedLeis, undefined);

      // The old, still-good report must survive a delta merge alongside
      // the newly-fetched one - that's the whole point of not re-fetching it.
      const titles = body.reports.map((r) => r.title).sort();
      assert.deepEqual(titles, ['New report', 'Old report']);
    } finally {
      Date.now = realDateNow;
    }
  });

  it('falls back to serving the stale cache as-is when the delta fetch itself fails', async () => {
    // Stale relative to the merged cache written by the previous test
    // (whose fetchedAt was itself faked to realDateNow() + 61s).
    const realDateNow = Date.now;
    Date.now = () => realDateNow() + 122 * 1000;

    try {
      global.fetch = async () => ({ ok: false, status: 503, text: async () => 'NSM unavailable' });

      const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
      // Both reports from the last successful (delta-merged) cache should
      // still come back, rather than this company failing outright over a
      // refresh that was only ever meant to be a nice-to-have.
      const titles = body.reports.map((r) => r.title).sort();
      assert.deepEqual(titles, ['New report', 'Old report']);
      assert.deepEqual(body.cachedLeis, [LEI]);
      assert.equal(body.deltaLeis, undefined);
    } finally {
      Date.now = realDateNow;
    }
  });

  it('a delta refresh triggered by a smaller window keeps the cache usable for the original wider one', async () => {
    // A separate LEI so this test doesn't depend on the cache state left
    // behind by the ones above.
    const LEI2 = 'BBBBBBBBBBBBBBBBBBBB';
    const realDateNow = Date.now;

    try {
      // 1) Cold, wide fetch (days=30 -> size 450).
      const now = new Date();
      global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [{ _source: nsmItem('Wide report', 'w-1', now) }] } }) });
      await fetchReports({ leis: LEI2, days: 30, categories: 'Half-year Financial Report' });

      // 2) Stale, then a narrower request (days=1 -> size 100) triggers a
      // delta refresh - this used to shrink the cache's recorded size down
      // to 100, which would wrongly force step 3 below into a full re-fetch.
      Date.now = () => realDateNow() + 61 * 1000;
      global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [{ _source: nsmItem('Narrow report', 'n-1', now) }] } }) });
      const narrow = await fetchReports({ leis: LEI2, days: 1, categories: 'Half-year Financial Report' });
      assert.deepEqual(narrow.body.deltaLeis, [LEI2]);

      // 3) Stale again, back to the original wide window - should still be
      // recognised as covered and take another cheap delta fetch, not a
      // full 450-item re-fetch.
      Date.now = () => realDateNow() + 122 * 1000;
      let capturedSize;
      global.fetch = async (url, opts) => {
        capturedSize = JSON.parse(opts.body).size;
        return { ok: true, json: async () => ({ hits: { hits: [] } }) };
      };
      const wide = await fetchReports({ leis: LEI2, days: 30, categories: 'Half-year Financial Report' });
      assert.deepEqual(wide.body.deltaLeis, [LEI2], 'should still be a delta fetch, not a full re-fetch');
      assert.ok(capturedSize < 450, `expected a small catch-up fetch, not a full re-fetch (got size ${capturedSize})`);
    } finally {
      Date.now = realDateNow;
    }
  });

  it('pages through NSM until it passes the window start, and drops NAV filings', async () => {
    const LEI3 = 'CCCCCCCCCCCCCCCCCCCC';
    const DAY = 24 * 60 * 60 * 1000;
    const requests = [];
    // Page 1: 1,000 filings over the last ~100 days, half of them NAVs.
    // Page 2: 1,000 more running back past the 365-day window, so paging
    // should stop there rather than ask for a third page.
    global.fetch = async (url, opts) => {
      const { from, size } = JSON.parse(opts.body);
      requests.push({ from, size });
      const hits = Array.from({ length: size }, (_, i) => {
        const n = from + i;
        const when = new Date(Date.now() - (n < 1000 ? n / 10 : 100 + (n - 1000) / 3) * DAY);
        return { _source: { lei: LEI3, company: 'Pager Co', headline: `R${n}`, type: n % 2 ? 'Net Asset Value(s)' : 'Dividend Declaration', disclosure_id: `p${n}`, publication_date: when.toISOString(), submitted_date: when.toISOString() } };
      });
      return { ok: true, json: async () => ({ hits: { hits } }) };
    };

    const { body } = await fetchReports({ leis: LEI3, days: 365, categories: 'Dividend Declaration' });
    assert.deepEqual(requests, [{ from: 0, size: 1000 }, { from: 1000, size: 1000 }]);
    assert.ok(body.scannedItems.every((i) => i.type !== 'Net Asset Value(s)'), 'NAV filings must never come back');
    assert.ok(body.count > 500, `expected dividend filings from both pages (got ${body.count})`);
  });
});

describe('fetchReports allTypes (ADR-008)', () => {
  it('returns every type as reports and omits scannedItems', async () => {
    const fr = require('../lib/fetchReports');
    const now = new Date().toISOString();
    const items = [
      { lei: 'AAAAAAAAAAAAAAAAAAAA', disclosure_id: 'a1', headline: 'Dividend', type: 'Dividend Declaration', publication_date: now },
      { lei: 'AAAAAAAAAAAAAAAAAAAA', disclosure_id: 'a2', headline: 'Odd one', type: 'Something Unusual', publication_date: now },
      { lei: 'AAAAAAAAAAAAAAAAAAAA', disclosure_id: 'a3', headline: 'NAV', type: 'Net Asset Value(s)', publication_date: now },
    ];
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ hits: { hits: items.map((i) => ({ _source: i })) } }) });
    try {
      const { status, body } = await fr.fetchReports({ leis: 'AAAAAAAAAAAAAAAAAAAA', days: 7, allTypes: true, maxAgeMs: 0 });
      assert.equal(status, 200);
      assert.deepEqual(body.reports.map((r) => r.id).sort(), ['a1', 'a2']);
      assert.equal(body.scannedItems, undefined);
      assert.equal(body.allTypes, true);
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe('5-year window and saved-cache writes', () => {
  const originalFetch = global.fetch;
  const LEI = 'CCCCCCCCCCCCCCCCCCCC';
  const storePath = require.resolve('../lib/cacheStore');
  const reportsPath = require.resolve('../lib/fetchReports');
  const writes = { set: 0, touch: 0 };
  let fetchReports;
  let parseWindowDays;

  before(() => {
    // A fake Postgres store, so the test can see which writes happen.
    const rows = new Map();
    require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: {
      enabled: true,
      getCached: async (lei) => rows.get(lei) || null,
      setCached: async (lei, items, size) => { writes.set++; rows.set(lei, { items, size, fetchedAt: Date.now() }); },
      touchCached: async () => { writes.touch++; },
    } };
    delete require.cache[reportsPath];
    ({ fetchReports, parseWindowDays } = require('../lib/fetchReports'));
  });

  after(() => {
    global.fetch = originalFetch;
    delete require.cache[storePath];
    delete require.cache[reportsPath];
  });

  it('accepts up to 1825 days and caps anything longer', () => {
    assert.equal(parseWindowDays('1825'), 1825);
    assert.equal(parseWindowDays('5000'), 1825);
  });

  it('a refresh that finds nothing new marks the saved copy fresh instead of rewriting it', async () => {
    const when = new Date(Date.now() - 3 * 365 * 86400000).toISOString();
    const item = { lei: LEI, company: 'C', headline: 'Old', type: 'Dividend Declaration', disclosure_id: 'c1', publication_date: when, submitted_date: when };
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [{ _source: item }] } }) });

    const first = await fetchReports({ leis: LEI, days: 1825, allTypes: true });
    assert.equal(first.body.reports.length, 1);
    assert.deepEqual(writes, { set: 1, touch: 0 });

    // Readers never refresh (ADR-031): without a refresh, nothing is written.
    await fetchReports({ leis: LEI, days: 1825, allTypes: true });
    assert.deepEqual(writes, { set: 1, touch: 0 });
    // A refresh (maxAgeMs 0, as refreshCompany asks) that finds nothing new only marks it fresh.
    const again = await fetchReports({ leis: LEI, days: 1825, allTypes: true, maxAgeMs: 0 });
    assert.equal(again.body.reports.length, 1);
    assert.deepEqual(writes, { set: 1, touch: 1 });
  });
});

describe('busy issuers and takeover dealing forms (ADR-011)', () => {
  const originalFetch = global.fetch;
  const reportsPath = require.resolve('../lib/fetchReports');
  let fetchReports;

  before(() => {
    delete process.env.DATABASE_URL;
    delete require.cache[reportsPath];
    ({ fetchReports } = require('../lib/fetchReports'));
  });
  after(() => { global.fetch = originalFetch; delete require.cache[reportsPath]; });

  it('fetches past the 10,000-result limit by moving the date window back, and drops Form 8s', async () => {
    const LEI = 'DDDDDDDDDDDDDDDDDDDD';
    const HOUR = 60 * 60 * 1000;
    const start = Date.now();
    // 25,000 filings, one an hour; every 5th is a Form 8.3 about someone else.
    const all = Array.from({ length: 25000 }, (_, n) => {
      const when = new Date(start - n * HOUR).toISOString();
      return { lei: LEI, company: 'Busy Bank', headline: `H${n}`, type: n % 5 ? 'Miscellaneous' : 'Form 8.3', disclosure_id: `b${n}`, publication_date: when, submitted_date: when };
    });
    const runs = [];
    global.fetch = async (url, opts) => {
      const { from, size, criteriaObj } = JSON.parse(opts.body);
      // Like NSM: refuse anything past 10,000, filter submitted_date <= to.
      if (from + size > 10000) return { ok: false, status: 400, text: async () => 'Result window is too large' };
      const to = criteriaObj.dateCriteria.find((d) => d.name === 'submitted_date').value.to;
      if (from === 0) runs.push(to);
      const hits = all.filter((i) => i.submitted_date <= to).slice(from, from + size).map((_source) => ({ _source }));
      return { ok: true, json: async () => ({ hits: { hits } }) };
    };

    const { status, body } = await fetchReports({ leis: LEI, days: 1825, allTypes: true });
    assert.equal(status, 200);
    assert.equal(runs.length, 3, 'three runs of up to 10,000');
    assert.equal(body.reports.length, 20000, 'all 25,000 fetched, 5,000 Form 8.3 dropped, no duplicates');
    assert.ok(body.reports.every((r) => r.category !== 'Form 8.3'));
  });
});

describe('fetchReports exclude (ADR-011)', () => {
  const originalFetch = global.fetch;
  after(() => { global.fetch = originalFetch; });
  it('drops the named types, case-insensitively', async () => {
    delete require.cache[require.resolve('../lib/fetchReports')];
    const { fetchReports } = require('../lib/fetchReports');
    const LEI = 'EEEEEEEEEEEEEEEEEEEE';
    const now = new Date().toISOString();
    const item = (type, id) => ({ _source: { lei: LEI, company: 'X', headline: type, type, disclosure_id: id, publication_date: now, submitted_date: now } });
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [item('Transaction in Own Shares', 'e1'), item('Trading Statement', 'e2')] } }) });
    const { body } = await fetchReports({ leis: LEI, days: 7, allTypes: true, exclude: 'transaction in own shares, Total Voting Rights' });
    assert.deepEqual(body.reports.map((r) => r.category), ['Trading Statement']);
  });
});

describe('lookupCompanies ranking (ADR-011)', () => {
  it('puts a listed share issuer ahead of a busier bond-issuing subsidiary', async () => {
    const { lookupCompanies } = require('../lib/fetchReports');
    const original = global.fetch;
    const hit = (lei, company, type, i) => ({ _source: { lei, company, type, submitted_date: new Date(Date.now() - i * 60000).toISOString() } });
    const BANK = 'MP6I5ZYZBEU3UXPYFY54';
    const HOLDINGS = 'MLU0ZO3ML4LN2LL2TL39';
    const hits = [
      ...Array.from({ length: 12 }, (_, i) => hit(BANK, 'HSBC BANK PLC', 'FRN Variable Rate Fix', i)),
      ...Array.from({ length: 3 }, (_, i) => hit(HOLDINGS, 'HSBC HOLDINGS PLC', 'Transaction in Own Shares', 20 + i)),
    ];
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits } }) });
    try {
      const { companies } = await lookupCompanies('hsbc');
      assert.deepEqual(companies.map((c) => [c.lei, c.filings, c.listed]), [[HOLDINGS, 3, true], [BANK, 12, false]]);
    } finally {
      global.fetch = original;
    }
  });
});

describe('holdings notices about other companies (ADR-011)', () => {
  it('drops a holdings notice where the watched company is only the shareholder', async () => {
    const { fetchReports } = require('../lib/fetchReports');
    const original = global.fetch;
    const LEI = 'CCCCCCCCCCCCCCCCCCCC';
    const when = new Date().toISOString();
    const item = (lei, type, id) => ({ _source: { lei, company: lei === LEI ? 'WATCHED PLC' : 'OTHER PLC', headline: type, type, disclosure_id: id, publication_date: when, submitted_date: when } });
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [
      item(LEI, 'Holding(s) in Company', 'own'),
      item('DDDDDDDDDDDDDDDDDDDD', 'Holding(s) in Company', 'as-shareholder'),
      item('DDDDDDDDDDDDDDDDDDDD', 'Doc re.', 'joint-circular'),
    ] } }) });
    try {
      const { body } = await fetchReports({ leis: LEI, days: 7, allTypes: true });
      assert.deepEqual(body.reports.map((r) => `${r.company}|${r.category}`).sort(), ['OTHER PLC|Doc re.', 'WATCHED PLC|Holding(s) in Company']);
    } finally {
      global.fetch = original;
    }
  });
});

describe('FCA throttling (403) during the scheduled refresh', () => {
  const originalFetch = global.fetch;
  const reportsPath = require.resolve('../lib/fetchReports');
  let fr;
  before(() => {
    delete process.env.DATABASE_URL;
    delete require.cache[reportsPath];
    fr = require('../lib/fetchReports');
    fr.NSM_RETRY.waitsMs = [20, 20];
  });
  after(() => { global.fetch = originalFetch; delete require.cache[reportsPath]; });

  it('the refresh waits and tries again; a reader does not', async () => {
    let calls = 0;
    let refuse = 0;
    global.fetch = async () => {
      calls++;
      if (refuse > 0) { refuse--; return { ok: false, status: 403, text: async () => 'Forbidden' }; }
      return { ok: true, json: async () => ({ hits: { hits: [] } }) };
    };
    refuse = 2;
    const t = Date.now();
    assert.deepEqual(await fr.refreshCompany('EEEEEEEEEEEEEEEEEEE1'), { lei: 'EEEEEEEEEEEEEEEEEEE1' });
    assert.equal(calls, 3);
    assert.ok(Date.now() - t >= 40, 'waited between tries');

    refuse = 5;
    calls = 0;
    const r = await fr.refreshCompany('EEEEEEEEEEEEEEEEEEE2');
    assert.match(r.error, /403/, 'gives up after the last wait');
    assert.equal(calls, 3);

    refuse = 1;
    calls = 0;
    const read = await fr.fetchReports({ leis: 'EEEEEEEEEEEEEEEEEEE3', days: 7, allTypes: true });
    assert.equal(read.status, 502);
    assert.equal(calls, 1, 'readers never retry');
  });
});
