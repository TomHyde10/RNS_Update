// The Postgres filing cache (ADR-032), against a real database (TEST_DATABASE_URL only).
const { it, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
const skip = !TEST_DATABASE_URL;

const OLD = 'STORETEST00000000001'; // only in the pre-ADR-032 table
const NEW = 'STORETEST00000000002';
const DAY = 24 * 60 * 60 * 1000;
const filing = (lei, id, daysAgo, headline = id, type = 'Dividend Declaration') => {
  const when = new Date(Date.now() - daysAgo * DAY).toISOString();
  return { lei, company: 'Store Co', headline, type, disclosure_id: id, publication_date: when, submitted_date: when };
};
const nsmReturns = (items) => { global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: items.map((_source) => ({ _source })) } }) }); };

let store;
let fr;
const pool = () => store.getPool();
const realFetch = global.fetch;
after(async () => {
  if (skip) return;
  global.fetch = realFetch;
  await pool().query('DELETE FROM nsm_filings WHERE lei = ANY($1)', [[OLD, NEW]]);
  await pool().query('DELETE FROM nsm_refresh WHERE lei = ANY($1)', [[OLD, NEW]]);
  await pool().query('DELETE FROM nsm_cache WHERE lei = $1', [OLD]);
  await pool().end();
});

it('copies a company from the old table once, dropping NAVs and extra fields', { skip }, async () => {
  store = require('../lib/cacheStore');
  fr = require('../lib/fetchReports');
  await pool().query('CREATE TABLE IF NOT EXISTS nsm_cache (lei TEXT PRIMARY KEY, items JSONB NOT NULL, size INTEGER NOT NULL, fetched_at TIMESTAMPTZ NOT NULL)');
  const items = [{ ...filing(OLD, 'o1', 2), extra: 'x' }, filing(OLD, 'o2', 3, 'NAV', 'Net Asset Value(s)')];
  await pool().query('INSERT INTO nsm_cache VALUES ($1, $2, 43800, NOW())', [OLD, JSON.stringify(items)]);
  global.fetch = async () => { throw new Error('a copied company must not be fetched'); };

  const { body } = await fr.fetchReports({ leis: OLD, days: 30, allTypes: true });
  assert.deepEqual(body.reports.map((r) => r.id), ['o1']);
  const { rows } = await pool().query('SELECT item FROM nsm_filings WHERE lei = $1', [OLD]);
  assert.deepEqual(rows.map((r) => r.item.extra), [undefined]);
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
