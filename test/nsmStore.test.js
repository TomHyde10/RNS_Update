// The Postgres filing cache (ADR-032), against a real database (TEST_DATABASE_URL only).
const { it, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
const skip = !TEST_DATABASE_URL;

const NEW = 'STORETEST00000000002';
const DAY = 24 * 60 * 60 * 1000;
const filing = (lei, id, daysAgo, headline = id, type = 'Dividend Declaration') => {
  const when = new Date(Date.now() - daysAgo * DAY).toISOString();
  return { lei, company: 'Store Co', headline, type, disclosure_id: id, publication_date: when, submitted_date: when };
};
const nsmReturns = (items) => { global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: items.map((_source) => ({ _source })) } }) }); };

const fr = require('../lib/fetchReports');
const pool = () => require('../lib/db').getPool();
const realFetch = global.fetch;
after(async () => {
  if (skip) return;
  global.fetch = realFetch;
  await pool().query('DELETE FROM nsm_filings WHERE lei = ANY($1)', [[NEW]]);
  await pool().query('DELETE FROM nsm_refresh WHERE lei = ANY($1)', [[NEW]]);
  await pool().end();
});


it('a refresh writes only new or changed filings, and drops ones older than 8 years', { skip }, async () => {
  const n1 = filing(NEW, 'n1', 1);
  const n2 = filing(NEW, 'n2', 2);
  nsmReturns([n1, n2, filing(NEW, 'ancient', 9 * 365)]);
  assert.deepEqual(await fr.refreshCompany(NEW), { lei: NEW }); // never cached: the full 8 years
  const xmin = async () => Object.fromEntries((await pool().query('SELECT key, xmin::text AS x FROM nsm_filings WHERE lei = $1', [NEW])).rows.map((r) => [r.key, r.x]));
  const before = await xmin();
  assert.deepEqual(Object.keys(before).sort(), ['n1', 'n2'], 'the 9-year-old filing is not kept');

  nsmReturns([filing(NEW, 'n0', 0), { ...n1, headline: 'amended' }, { ...n2 }]);
  assert.deepEqual(await fr.refreshCompany(NEW), { lei: NEW }); // cached: a delta
  const afterRefresh = await xmin();
  assert.equal(afterRefresh.n2, before.n2, 'an unchanged filing is not rewritten');
  assert.notEqual(afterRefresh.n1, before.n1, 'a changed filing is');
  const { body } = await fr.fetchReports({ leis: NEW, days: 7, allTypes: true });
  assert.deepEqual(body.reports.map((r) => r.title), ['n0', 'amended', 'n2']);
});

it('takes the day results were announced, not a later annual report or an uploaded copy (ADR-065)', () => {
  const { announcements } = require('../lib/cacheStore');
  const f = (at, type, link = 'a.html') => ({ at, type, link });
  assert.deepEqual(announcements([
    f('2025-09-17', 'Final Results'), f('2025-10-06', 'Annual Financial Report', 'a.zip'), f('2025-10-06', 'Annual Financial Report'),
    f('2026-02-11', 'Half-year Financial Report'), f('2026-02-17', 'Half-year Financial Report', 'a.pdf'),
    f('2026-09-16', 'Preliminary Results'), f('2026-10-06', 'Annual Financial Report'),
  ]), ['2025-09-17', '2026-02-11', '2026-09-16']);
  // Glencore files its production report as a half-year report a week before the results.
  assert.deepEqual(announcements([f('2026-07-29', 'Half-year Financial Report'), f('2026-08-05', 'Half-year Financial Report')]).pop(), '2026-08-05');
  assert.deepEqual(announcements([f('2026-03-05', 'Annual Financial Report', 'a.zip')]), ['2026-03-05'], 'the only one');
});

it('load() finds a statement\'s publication date by its link, so a later split restates its EPS', { skip }, async () => {
  const LEI = 'SPLITTEST00000000001';
  const link = 'NSM/ESEF/split-test.zip';
  const cacheStore = require('../lib/cacheStore');
  const statementsStore = require('../lib/statementsStore');
  const { load } = require('../lib/factors');
  await cacheStore.write(LEI, [{ key: 's1', filedAt: '2026-04-20T23:30:00.000Z', item: { lei: LEI, type: 'Annual Financial Report', download_link: link } }], { size: 1, oldest: new Date('2020-01-01') });
  try {
    assert.deepEqual([...await cacheStore.resultsDates([LEI])], [[LEI, ['2026-04-20T23:30:00.000Z']]]);
    assert.deepEqual([...await cacheStore.filedDates([LEI])], [[link, '2026-04-21']], 'the UK date');
    await require('./saveStatements')(statementsStore, LEI, {
      filing_url: `https://data.fca.org.uk/artefacts/${link}`, period_end: '2025-12-31', period_type: 'annual', source: 'claude', currency: 'GBP', scale: 1,
      statements: { income: { title: 'Income', columns: [{ label: 'FY', period_end: '2025-12-31' }], lines: [{ label: 'EPS', concept: 'ifrs-full:BasicEarningsLossPerShare', values: [200], per_share: { currency: 'GBP', values: [2] } }] } },
    });
    const pe = async (splitDate) => (await load([{ lei: LEI, kind: 'company', code: 'SPL' }], {
      statementsStore, tradingDay: () => null,
      cacheStore: { resultsDates: async () => new Map(), filedDates: cacheStore.filedDates, redemptions: async () => new Set() },
      priceStore: {
        enabled: true, medianTraded: async () => new Map(), closesAround: async () => [], marketDaily: async () => new Map(),
        pointCloses: async (codes, dates) => (codes[0] === 'SPL' ? dates.map((asked) => ({ code: 'SPL', asked, date: '2026-12-18', close: 160, currency: 'GBX' })) : []),
        dividendsFor: async () => [],
        splitsFor: async () => [{ code: 'SPL', date: splitDate, ratio: 10 }],
      },
    }))[0].metrics.pe;
    assert.equal(await pe('2026-06-25'), 8, 'split after publication');
    assert.equal(await pe('2026-02-10'), 0.8, 'split before publication: the report already has it');
  } finally {
    await pool().query('DELETE FROM nsm_filings WHERE lei = $1', [LEI]);
    await pool().query('DELETE FROM nsm_refresh WHERE lei = $1', [LEI]);
    await pool().query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
  }
});
