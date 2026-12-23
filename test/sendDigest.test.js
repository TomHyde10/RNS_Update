// Unit tests for lib/sendDigest.js's pure logic - window calculation,
// per-trust/per-category matching, HTML building, and the recipient
// security gate. sendDigestForSubscription() and collectDigestReports()
// themselves make real network/email calls and are intentionally not unit
// tested here - see test/subscriptionsApi.test.js for how the request
// pipeline around them is covered without a live network dependency.
const { describe, it, before, after, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const { withHoldings, digestWindowStart, filterDigestReports, buildDigestHtml, digestSendAllowed, isEmptyDigestThrottled, restrictToImmediateCategories, IMMEDIATE_CATEGORIES } = require('../lib/sendDigest');

describe('digestWindowStart', () => {
  it('covers the last 24h for a never-sent "daily" subscription', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const since = digestWindowStart({ scheduleType: 'daily', lastSentAt: null }, now);
    assert.equal(since.toISOString(), '2026-01-01T12:00:00.000Z');
  });

  it('covers the last 30 days for a never-sent "monthly" subscription', () => {
    const now = new Date('2026-01-31T00:00:00Z');
    const since = digestWindowStart({ scheduleType: 'monthly', lastSentAt: null }, now);
    assert.equal(since.toISOString(), '2026-01-01T00:00:00.000Z');
  });

  it('covers the last 24h for a never-sent "immediate" subscription', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const since = digestWindowStart({ scheduleType: 'immediate', lastSentAt: null }, now);
    assert.equal(since.toISOString(), '2026-01-01T12:00:00.000Z');
  });

  it('starts an "as they occur" subscription that has sent nothing from when it was set up', () => {
    const since = digestWindowStart({ scheduleType: 'immediate', createdAt: '2026-01-02T12:00:00Z' }, new Date('2026-01-05T07:20:00Z'));
    assert.equal(since.toISOString(), '2026-01-01T12:00:00.000Z');
    const old = digestWindowStart({ scheduleType: 'immediate', createdAt: '2026-01-02T12:00:00Z' }, new Date('2026-09-20T12:00:00Z'));
    assert.equal(old.toISOString(), '2026-09-12T12:00:00.000Z', 'set up months ago: no backlog');
  });

  it('uses lastSentAt when present, regardless of scheduleType', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const since = digestWindowStart({ scheduleType: 'daily', lastSentAt: '2026-01-02T09:00:00Z' }, now);
    assert.equal(since.toISOString(), '2026-01-02T09:00:00.000Z');
  });
});

// A real send with everything outside replaced: Resend, the filings and how far they are complete.
describe('a digest with a saved portfolio (ADR-053)', () => {
  const mail = [];
  let digest;
  let watched = null; // null: no database
  let asked;
  const paths = ['resend', '../lib/fetchReports', '../lib/sendDigest', '../lib/watchlistStore'].map((p) => require.resolve(p));
  const kept = paths.map((p) => require.cache[p]);
  const env = { ...process.env };
  const HELD = [{ lei: 'L1', name: 'Held <One>', problem: null }, { lei: 'L2', name: 'Held Two', problem: 'No longer eligible: Thinly traded' }];
  const sub = (over) => ({ email: 'a@example.com', scheduleType: 'immediate', prefs: {}, lastSentAt: new Date(Date.now() - 3600e3).toISOString(), ...over });
  let reports = [];
  before(() => {
    Object.assign(process.env, { RESEND_API_KEY: 'x', NOTIFY_EMAIL_FROM: 'app@example.com', NOTIFY_EMAIL_TO: 'a@example.com' });
    const real = require('../lib/fetchReports');
    const put = (p, exports) => { require.cache[p] = { id: p, filename: p, loaded: true, exports }; };
    put(paths[0], { Resend: class { constructor() { this.emails = { send: async (m) => { mail.push(m); return {}; } }; } } });
    put(paths[1], { ...real, fetchReports: async () => ({ status: 200, body: { reports } }), coveredUntil: async (leis, now) => { asked = leis; return now; } });
    put(paths[3], { get enabled() { return Boolean(watched); }, listCompanies: async () => watched.map((lei) => ({ lei })) });
    delete require.cache[paths[2]];
    digest = require('../lib/sendDigest');
  });
  after(() => { paths.forEach((p, i) => { if (kept[i]) require.cache[p] = kept[i]; else delete require.cache[p]; }); process.env = env; });

  it('reports a holding that becomes ineligible once', async () => {
    const first = await digest.sendDigestForSubscription(sub(), HELD);
    assert.deepEqual([first.sent, first.told], [true, ['L2']]);
    assert.equal(mail[0].subject, 'RNS Update: 1 holding no longer eligible');
    assert.match(mail[0].html, /Held Two<\/strong>: No longer eligible: Thinly traded/);
    assert.equal((await digest.sendDigestForSubscription(sub({ ineligibleTold: ['L2'] }), HELD)).sent, false);
    assert.equal((await digest.sendDigestForSubscription(sub(), null)).sent, false, 'unknown: nothing to report');
  });

  it('leaves out a company taken off the watchlist, so its last refresh holds nothing back (ADR-064)', async () => {
    const at = new Date(Date.now() - 60e3).toISOString();
    reports = ['IN', 'OUT'].map((lei) => ({ lei, title: 'Results', category: 'Annual Financial Report', publishedAt: at }));
    watched = ['IN'];
    try {
      const prefs = Object.fromEntries(['IN', 'OUT'].map((lei) => [lei, { name: lei, categories: ['Annual Financial Report'] }]));
      assert.equal((await digest.sendDigestForSubscription(sub({ prefs }), null)).count, 1);
      assert.deepEqual(asked, ['IN']);
    } finally { watched = null; reports = []; }
  });

  it('includes a holding’s results that the subscription doesn’t follow, and not its other filings', async () => {
    const at = new Date(Date.now() - 60e3).toISOString();
    reports = [{ lei: 'L1', title: 'Results', category: 'Annual Financial Report', publishedAt: at }, { lei: 'L1', title: 'Buyback', category: 'Transaction in Own Shares', publishedAt: at }];
    const r = await digest.sendDigestForSubscription(sub({ ineligibleTold: ['L2'] }), [{ ...HELD[0] }, { ...HELD[1], problem: null }]);
    assert.deepEqual([r.count, r.told, mail.at(-1).subject], [1, [], 'RNS Update: 1 new report'], 'L2 has recovered, so it would be reported again');
    assert.match(mail.at(-1).html, /Held &lt;One&gt;/);
    assert.deepEqual(withHoldings({ L1: { name: 'Mine', categories: ['Dividend Declaration'] } }, HELD).L1, { name: 'Mine', categories: ['Dividend Declaration', ...IMMEDIATE_CATEGORIES] });
  });
});

describe('restrictToImmediateCategories', () => {
  it('keeps only Half-year/Annual for each LEI, dropping LEIs left with nothing', () => {
    const prefs = {
      LEI1: { name: 'Co One', categories: ['Half-year Financial Report', 'Dividend Declaration'] },
      LEI2: { name: 'Co Two', categories: ['Dividend Declaration', 'Net Asset Value(s)'] },
    };
    const restricted = restrictToImmediateCategories(prefs);
    assert.deepEqual(restricted.LEI1.categories, ['Half-year Financial Report']);
    assert.equal(restricted.LEI2, undefined);
  });

  it('leaves an already-eligible-only subscription unchanged in substance', () => {
    const prefs = { LEI1: { name: 'Co', categories: ['Annual Financial Report'] } };
    assert.deepEqual(restrictToImmediateCategories(prefs).LEI1.categories, ['Annual Financial Report']);
  });

  it('handles an empty/missing prefs object', () => {
    assert.deepEqual(restrictToImmediateCategories({}), {});
    assert.deepEqual(restrictToImmediateCategories(undefined), {});
  });

  it('exposes exactly Half-year and Annual as the eligible set', () => {
    assert.deepEqual(IMMEDIATE_CATEGORIES, ['Half-year Financial Report', 'Annual Financial Report']);
  });
});

describe('isEmptyDigestThrottled', () => {
  it('is never throttled for a subscription that has never sent at all', () => {
    assert.equal(isEmptyDigestThrottled(null, new Date()), false);
  });

  it('is throttled well within the default 24h gap', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const lastSentAt = new Date(now.getTime() - 1 * 60 * 60 * 1000).toISOString(); // 1h ago
    assert.equal(isEmptyDigestThrottled(lastSentAt, now), true);
  });

  it('is no longer throttled once the default 24h gap has passed', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const lastSentAt = new Date(now.getTime() - 25 * 60 * 60 * 1000).toISOString(); // 25h ago
    assert.equal(isEmptyDigestThrottled(lastSentAt, now), false);
  });

  it('clears exactly at the boundary (only strictly less than the gap stays throttled)', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const lastSentAt = new Date(now.getTime() - 24 * 60 * 60 * 1000).toISOString(); // exactly 24h ago
    assert.equal(isEmptyDigestThrottled(lastSentAt, now), false);
  });

  it('honours a custom gap', () => {
    const now = new Date('2026-01-02T12:00:00Z');
    const lastSentAt = new Date(now.getTime() - 2 * 60 * 60 * 1000).toISOString(); // 2h ago
    assert.equal(isEmptyDigestThrottled(lastSentAt, now, 1), false); // past a 1h gap
    assert.equal(isEmptyDigestThrottled(lastSentAt, now, 3), true); // within a 3h gap
  });
});

describe('filterDigestReports', () => {
  const since = new Date('2026-01-01T00:00:00Z');
  const prefs = {
    LEI1: { name: 'Company One', categories: ['Half-year Financial Report'] },
    LEI2: { name: 'Company Two', categories: ['Dividend Declaration', 'Net Asset Value(s)'] },
  };

  it("keeps a report matching its own LEI's selected category, published after since", () => {
    const reports = [{ lei: 'LEI1', category: 'Half-year Financial Report', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 1);
  });

  it('drops a report for a category not selected for that LEI, even if another LEI does select it', () => {
    const reports = [{ lei: 'LEI1', category: 'Dividend Declaration', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 0);
  });

  it('drops a report published before since', () => {
    const reports = [{ lei: 'LEI1', category: 'Half-year Financial Report', publishedAt: '2025-12-31T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 0);
  });

  it('drops a report published exactly at since (strictly after only)', () => {
    const reports = [{ lei: 'LEI1', category: 'Half-year Financial Report', publishedAt: since.toISOString() }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 0);
  });

  it('drops a report for a LEI with no prefs entry at all', () => {
    const reports = [{ lei: 'UNKNOWN', category: 'Half-year Financial Report', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 0);
  });

  it('matches category case-insensitively', () => {
    const reports = [{ lei: 'LEI1', category: 'half-year financial report', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since).length, 1);
  });

  it('keeps only the matching subset across multiple LEIs and categories', () => {
    const reports = [
      { lei: 'LEI1', category: 'Half-year Financial Report', publishedAt: '2026-01-02T00:00:00Z' }, // keep
      { lei: 'LEI1', category: 'Portfolio Update', publishedAt: '2026-01-02T00:00:00Z' }, // drop: not selected for LEI1
      { lei: 'LEI2', category: 'Net Asset Value(s)', publishedAt: '2026-01-03T00:00:00Z' }, // keep
      { lei: 'LEI2', category: 'Half-year Financial Report', publishedAt: '2026-01-03T00:00:00Z' }, // drop: not selected for LEI2
    ];
    const kept = filterDigestReports(reports, prefs, since);
    assert.equal(kept.length, 2);
    assert.deepEqual(kept.map((r) => r.lei).sort(), ['LEI1', 'LEI2']);
  });
});

describe('filterDigestReports with a keyword', () => {
  const since = new Date('2026-01-01T00:00:00Z');
  const prefs = { LEI1: { name: 'Company One', categories: ['Half-year Financial Report'] } };

  it('keeps a report matching the keyword even for a category not selected for that LEI', () => {
    const reports = [{ lei: 'LEI1', category: 'Miscellaneous', title: 'Notice of delisting', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since, 'delisting').length, 1);
  });

  it('still requires the LEI to be present in prefs at all - keyword is not a bypass for that', () => {
    const reports = [{ lei: 'UNKNOWN', category: 'Miscellaneous', title: 'Notice of delisting', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since, 'delisting').length, 0);
  });

  it('matches the keyword case-insensitively against the title', () => {
    const reports = [{ lei: 'LEI1', category: 'Miscellaneous', title: 'DELISTING notice', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since, 'delisting').length, 1);
  });

  it('an empty/missing keyword falls back to category-only matching, same as before', () => {
    const reports = [{ lei: 'LEI1', category: 'Miscellaneous', title: 'Notice of delisting', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since, '').length, 0);
    assert.equal(filterDigestReports(reports, prefs, since).length, 0);
  });

  it('a category match still works normally alongside an unrelated keyword', () => {
    const reports = [{ lei: 'LEI1', category: 'Half-year Financial Report', title: 'Interim results', publishedAt: '2026-01-02T00:00:00Z' }];
    assert.equal(filterDigestReports(reports, prefs, since, 'delisting').length, 1);
  });
});

describe('buildDigestHtml', () => {
  const prefs = { LEI1: { name: 'Company One', categories: [] } };

  it('states the total count and window label', () => {
    const html = buildDigestHtml([], prefs, 'since 1 Jan 2026');
    assert.match(html, /0 new reports since 1 Jan 2026\./);
  });

  it('pluralises "report" correctly for exactly one', () => {
    const html = buildDigestHtml([{ lei: 'LEI1', title: 'T', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z' }], prefs, 'since X');
    assert.match(html, /1 new report since X\./);
  });

  it('groups reports by company name (with a per-company count), newest first within a group', () => {
    const reports = [
      { lei: 'LEI1', title: 'Older', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z', url: null },
      { lei: 'LEI1', title: 'Newer', category: 'NAV', publishedAt: '2026-01-02T00:00:00Z', url: null },
    ];
    const html = buildDigestHtml(reports, prefs, 'since X');
    assert.match(html, /<h3[^>]*>Company One[\s\S]{0,80}\(2 reports\)/);
    assert.ok(html.indexOf('Newer') < html.indexOf('Older'), 'newest report should render before the older one');
  });

  it('singularises the per-company count for exactly one report', () => {
    const html = buildDigestHtml([{ lei: 'LEI1', title: 'T', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z' }], prefs, 'since X');
    assert.match(html, /<h3[^>]*>Company One[\s\S]{0,80}\(1 report\)/);
  });

  it('omits the type summary when there is only one report type', () => {
    const html = buildDigestHtml([{ lei: 'LEI1', title: 'T', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z' }], prefs, 'since X');
    assert.ok(!html.includes('<strong'), 'a single-type digest has nothing for a summary to add');
  });

  it('adds a one-line report-type summary, busiest type first, once there is more than one type', () => {
    const multiCompanyPrefs = {
      LEI1: { name: 'Company One', categories: [] },
      LEI2: { name: 'Company Two', categories: [] },
    };
    const reports = [
      { lei: 'LEI1', title: 'A', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z' },
      { lei: 'LEI1', title: 'B', category: 'NAV', publishedAt: '2026-01-02T00:00:00Z' },
      { lei: 'LEI2', title: 'C', category: 'Dividend Declaration', publishedAt: '2026-01-01T00:00:00Z' },
    ];
    const html = buildDigestHtml(reports, multiCompanyPrefs, 'since X');
    assert.match(html, /<strong[^>]*>2<\/strong>&nbsp;NAV/);
    assert.match(html, /<strong[^>]*>1<\/strong>&nbsp;Dividend Declaration/);
    // The company with more reports should be listed first in the body.
    assert.ok(html.indexOf('Company One') < html.indexOf('Company Two'));
  });

  it('links the title when a report has a url, and escapes untrusted text', () => {
    const reports = [{ lei: 'LEI1', title: '<script>alert(1)</script>', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z', url: 'https://example.com/x' }];
    const html = buildDigestHtml(reports, prefs, 'since X');
    assert.ok(!html.includes('<script>alert(1)</script>'), 'a raw script tag must never appear unescaped');
    assert.match(html, /<a href="https:\/\/example\.com\/x"[^>]*>&lt;script&gt;/);
  });

  it('falls back to the LEI itself as a heading when no name is known', () => {
    const html = buildDigestHtml([{ lei: 'UNKNOWNLEI', title: 'T', category: 'NAV', publishedAt: '2026-01-01T00:00:00Z' }], {}, 'since X');
    assert.match(html, /<h3[^>]*>UNKNOWNLEI[\s\S]{0,80}\(1 report\)/);
  });
});

describe('digestSendAllowed', () => {
  const ORIGINAL = { APP_PASSWORD: process.env.APP_PASSWORD, NOTIFY_EMAIL_TO: process.env.NOTIFY_EMAIL_TO };

  afterEach(() => {
    for (const [key, value] of Object.entries(ORIGINAL)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  it('allows any address once APP_PASSWORD is set', () => {
    process.env.APP_PASSWORD = 'secret';
    delete process.env.NOTIFY_EMAIL_TO;
    assert.equal(digestSendAllowed('anyone@example.com'), true);
  });

  it('without APP_PASSWORD, only allows the fixed NOTIFY_EMAIL_TO address', () => {
    delete process.env.APP_PASSWORD;
    process.env.NOTIFY_EMAIL_TO = 'fixed@example.com';
    assert.equal(digestSendAllowed('fixed@example.com'), true);
    assert.equal(digestSendAllowed('someone-else@example.com'), false);
  });

  it('matches NOTIFY_EMAIL_TO case-insensitively', () => {
    delete process.env.APP_PASSWORD;
    process.env.NOTIFY_EMAIL_TO = 'Fixed@Example.com';
    assert.equal(digestSendAllowed('fixed@example.com'), true);
  });

  it('denies everything when neither APP_PASSWORD nor NOTIFY_EMAIL_TO is set', () => {
    delete process.env.APP_PASSWORD;
    delete process.env.NOTIFY_EMAIL_TO;
    assert.equal(digestSendAllowed('anyone@example.com'), false);
  });
});
