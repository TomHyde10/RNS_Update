// Unit tests for lib/fetchReports.js: the NSM fetch (paging, exclusions, throttling) and the cache rules of
// ADR-031/032 - readers serve the cache and only fetch a company never cached; refreshCompany fetches what's new
// since the last refresh (a delta) and adds it. Run end-to-end through fetchReports() with global.fetch mocked
// and lib/cacheStore.js in memory (no DATABASE_URL); the Postgres side is test/nsmStore.test.js.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const { itemKey, slimItem } = require('../lib/fetchReports');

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

describe('slimItem (ADR-006)', () => {
  it('keeps only the fields the app reads', () => {
    const slim = slimItem({ lei: 'L', headline: 'H', type: 'T', disclosure_id: 'd', submitted_date: '2026-01-01', extra: 'x', another: 1 });
    assert.deepEqual(Object.keys(slim).sort(), ['disclosure_id', 'headline', 'lei', 'submitted_date', 'type']);
  });
});

describe('fetchReports caching end-to-end (mocked NSM, in-memory cache)', () => {
  let fetchReports;
  let refreshCompany;
  const originalFetch = global.fetch;
  const originalDbUrl = process.env.DATABASE_URL;
  const LEI = 'AAAAAAAAAAAAAAAAAAAA';

  before(() => {
    // Forces the in-memory cache (never touches Postgres).
    delete process.env.DATABASE_URL;
    delete require.cache[require.resolve('../lib/fetchReports')];
    ({ fetchReports, refreshCompany } = require('../lib/fetchReports'));
  });

  after(() => {
    global.fetch = originalFetch;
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

  it('two readers asking at once for a company never cached share one NSM fetch', async () => {
    const lei = 'SHARED00000000000001';
    let calls = 0;
    global.fetch = async () => { calls++; await new Promise((r) => setTimeout(r, 5)); return { ok: true, json: async () => ({ hits: { hits: [] } }) }; };
    await Promise.all([fetchReports({ leis: lei, days: 7 }), fetchReports({ leis: lei, days: 7 })]);
    assert.equal(calls, 1);
  });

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

  it('a company never cached is fetched once, a page at a time, and cached', async () => {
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
    assert.equal(capturedSize, 1000); // one NSM page of its 8 years
    assert.equal(body.count, 1);
    assert.equal(body.cachedLeis, undefined);
  });

  it('a cached company is served with no NSM call, however old the cache (ADR-031)', async () => {
    let calls = 0;
    global.fetch = async () => { calls++; throw new Error('readers must not hit NSM for a cached company'); };

    const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
    assert.equal(calls, 0);
    assert.equal(body.count, 1);
    assert.deepEqual(body.cachedLeis, [LEI]);
  });

  it('a refresh fetches only what is new and adds it to what was cached', async () => {
    const now = new Date();
    let capturedSize;
    global.fetch = async (url, opts) => {
      capturedSize = JSON.parse(opts.body).size;
      return { ok: true, json: async () => ({ hits: { hits: [{ _source: nsmItem('New report', 'id-2', now) }] } }) };
    };

    assert.deepEqual(await refreshCompany(LEI), { lei: LEI });
    assert.equal(capturedSize, 100, 'a delta asks for the newest 100, not the 8 years');
    // The old, still-good report survives alongside the new one - that's the whole point of not re-fetching it.
    const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
    assert.deepEqual(body.reports.map((r) => r.title).sort(), ['New report', 'Old report']);
  });

  it('a failed refresh reports the error and leaves the cache as it was', async () => {
    global.fetch = async () => ({ ok: false, status: 503, text: async () => 'NSM unavailable' });
    const r = await refreshCompany(LEI);
    assert.match(r.error, /503/);
    const { body } = await fetchReports({ leis: LEI, days: 30, categories: 'Half-year Financial Report' });
    assert.deepEqual(body.reports.map((r) => r.title).sort(), ['New report', 'Old report']);
    assert.deepEqual(body.cachedLeis, [LEI]);
  });

  it('pages through NSM until it passes 8 years back, and drops NAV filings', async () => {
    const LEI3 = 'CCCCCCCCCCCCCCCCCCCC';
    const DAY = 24 * 60 * 60 * 1000;
    const requests = [];
    // Page 1: 1,000 filings over the last ~100 days, half of them NAVs; then
    // 3 a day further back. Filing 9,461 is the first past 8 years, so paging
    // stops after the page starting at 9,000.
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
    assert.deepEqual(requests, Array.from({ length: 10 }, (_, i) => ({ from: i * 1000, size: 1000 })));
    assert.ok(body.scannedItems.every((i) => i.type !== 'Net Asset Value(s)'), 'NAV filings must never come back');
    assert.ok(body.count > 500, `expected dividend filings from both pages (got ${body.count})`);
  });
});

describe('fetchReports allTypes (ADR-008)', () => {
  it('returns every type as reports and omits scannedItems', async () => {
    const fr = require('../lib/fetchReports');
    const now = new Date().toISOString();
    const items = [
      { lei: 'ALLTYPES000000000001', disclosure_id: 'a1', headline: 'Dividend', type: 'Dividend Declaration', publication_date: now },
      { lei: 'ALLTYPES000000000001', disclosure_id: 'a2', headline: 'Odd one', type: 'Something Unusual', publication_date: now },
      { lei: 'ALLTYPES000000000001', disclosure_id: 'a3', headline: 'NAV', type: 'Net Asset Value(s)', publication_date: now },
    ];
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: true, status: 200, json: async () => ({ hits: { hits: items.map((i) => ({ _source: i })) } }) });
    try {
      const { status, body } = await fr.fetchReports({ leis: 'ALLTYPES000000000001', days: 7, allTypes: true });
      assert.equal(status, 200);
      assert.deepEqual(body.reports.map((r) => r.id).sort(), ['a1', 'a2']);
      assert.equal(body.scannedItems, undefined);
      assert.equal(body.allTypes, true);
    } finally {
      global.fetch = realFetch;
    }
  });
});

describe('parseWindowDays', () => {
  it('accepts up to 1825 days and caps anything longer', () => {
    const { parseWindowDays } = require('../lib/fetchReports');
    assert.equal(parseWindowDays('1825'), 1825);
    assert.equal(parseWindowDays('5000'), 1825);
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
    const LEI = 'HOLDINGS000000000001';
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

  it('an outage (5xx) fails that company at once instead of pausing every request', async () => {
    let calls = 0;
    global.fetch = async () => { calls++; return { ok: false, status: 503, text: async () => 'down' }; };
    const r = await fr.refreshCompany('EEEEEEEEEEEEEEEEEEE4');
    assert.match(r.error, /503/);
    assert.equal(calls, 1);
  });
});

describe('readers during a throttle pause or a Postgres outage', () => {
  const originalFetch = global.fetch;
  const storePath = require.resolve('../lib/cacheStore');
  const reportsPath = require.resolve('../lib/fetchReports');
  const LEI = 'OUTAGE00000000000001';
  after(() => { global.fetch = originalFetch; delete require.cache[storePath]; delete require.cache[reportsPath]; });

  it('a reader does not wait out the refresh pause', async () => {
    delete process.env.DATABASE_URL;
    delete require.cache[reportsPath];
    const fr = require('../lib/fetchReports');
    fr.NSM_RETRY.waitsMs = [1000];
    let refuse = 1;
    global.fetch = async () => (refuse-- > 0 ? { ok: false, status: 403, text: async () => 'Forbidden' } : { ok: true, json: async () => ({ hits: { hits: [] } }) });
    const refresh = fr.refreshCompany('OUTAGE00000000000002'); // hits a 403, pauses for 1 s
    await new Promise((r) => setTimeout(r, 20));
    const t = Date.now();
    await fr.fetchReports({ leis: 'OUTAGE00000000000003', days: 7, allTypes: true });
    assert.ok(Date.now() - t < 500, 'the reader went ahead');
    assert.ok((await fr.lookupCompanies('anything')).companies, 'so does a company search');
    assert.deepEqual(await refresh, { lei: 'OUTAGE00000000000002' }, 'the refresh waited, then succeeded');
  });

  it('when Postgres fails, the window is fetched from the FCA instead', async () => {
    require.cache[storePath] = { id: storePath, filename: storePath, loaded: true, exports: {
      enabled: true,
      getStates: async () => { throw new Error('connection refused'); },
    } };
    delete require.cache[reportsPath];
    const { fetchReports } = require('../lib/fetchReports');
    const now = new Date().toISOString();
    const old = new Date(Date.now() - 30 * 86400000).toISOString();
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [
      { _source: { lei: LEI, company: 'X', headline: 'New', type: 'Dividend Declaration', disclosure_id: 'x1', publication_date: now, submitted_date: now } },
      { _source: { lei: LEI, company: 'X', headline: 'Old', type: 'Dividend Declaration', disclosure_id: 'x2', publication_date: old, submitted_date: old } },
    ] } }) });
    const { status, body } = await fetchReports({ leis: LEI, days: 7, allTypes: true });
    assert.equal(status, 200);
    assert.deepEqual(body.reports.map((r) => r.title), ['New']);
    assert.equal(body.cachedLeis, undefined);
  });
});

describe('coveredUntil', () => {
  it('is the oldest last refresh less an hour; a company stale for over 3 days does not hold it back', async () => {
    const { coveredUntil } = require('../lib/fetchReports');
    const cacheStore = require('../lib/cacheStore');
    const now = new Date('2026-12-22T14:00:00Z');
    const at = (iso) => Date.parse(iso);
    await cacheStore.write('COVERTESTA00000000001', [], { size: 1, fetchedAt: at('2026-12-22T13:20:00Z'), oldest: new Date(0), replace: true });
    await cacheStore.write('COVERTESTB00000000001', [], { size: 1, fetchedAt: at('2026-12-22T13:16:00Z'), oldest: new Date(0), replace: true });
    await cacheStore.write('COVERTESTC00000000001', [], { size: 1, fetchedAt: at('2026-12-10T07:15:00Z'), oldest: new Date(0), replace: true });
    assert.equal((await coveredUntil(['COVERTESTA00000000001', 'COVERTESTB00000000001'], now)).toISOString(), '2026-12-22T12:16:00.000Z');
    assert.equal((await coveredUntil(['COVERTESTA00000000001', 'COVERTESTC00000000001'], now)).toISOString(), '2026-12-22T12:20:00.000Z');
    assert.equal((await coveredUntil(['COVERTESTC00000000001'], now)).toISOString(), '2026-12-10T06:15:00.000Z', 'none refreshed lately: nothing new is covered');
    // Friday's last refresh, read on Sunday evening: Friday afternoon's filings are still to come.
    await cacheStore.write('COVERTESTD00000000001', [], { size: 1, fetchedAt: at('2026-12-18T13:15:00Z'), oldest: new Date(0), replace: true });
    assert.equal((await coveredUntil(['COVERTESTD00000000001'], new Date('2026-12-20T18:05:00Z'))).toISOString(), '2026-12-18T12:15:00.000Z');
  });
});
