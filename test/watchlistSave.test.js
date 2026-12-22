// The page's save deletes only what it removed (runs only with TEST_DATABASE_URL, a disposable database).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

describe('watchlist saves keep companies added elsewhere', { skip: !TEST_DATABASE_URL }, () => {
  const store = require('../lib/watchlistStore');
  const A = 'AAAAAAAAAAAAAAAAAA01';
  const B = 'BBBBBBBBBBBBBBBBBB02';
  const C = 'CCCCCCCCCCCCCCCCCC03';
  let saved;
  before(async () => { saved = await store.listCompanies(); await store.replaceCompanies([{ lei: A, name: 'A' }, { lei: B, name: 'B' }]); });
  after(async () => { await store.replaceCompanies(saved); await require('../lib/db').getPool().end(); });

  it('deletes only the removed LEIs', async () => {
    await store.addCompany({ lei: C, name: 'C', kind: 'company' }); // Claude's add_company after the page loaded
    await store.saveCompanies([{ lei: A, name: 'A renamed' }], [B]); // the page removed B and renamed A
    const rows = await store.listCompanies();
    assert.deepEqual(rows.map((c) => c.lei).sort(), [A, C]);
    assert.equal(rows.find((c) => c.lei === A).name, 'A renamed');
  });

  it('saves a star, off by default (ADR-038)', async () => {
    await store.saveCompanies([{ lei: A, name: 'A', starred: true }, { lei: B, name: 'B' }], []);
    const stars = Object.fromEntries((await store.listCompanies()).map((c) => [c.lei, c.starred]));
    assert.equal(stars[A], true);
    assert.equal(stars[B], false);
  });

  it('hides French and Dutch companies added before ADR-056, but never deletes them', async () => {
    const pool = require('../lib/db').getPool();
    const FR = 'FRFRFRFRFRFRFRFRFR04';
    await pool.query("INSERT INTO watchlist_companies (lei, name, kind, country) VALUES ($1, 'FR', 'company', 'FR')", [FR]);
    try {
      await store.replaceCompanies([{ lei: A, name: 'A' }]);
      assert.deepEqual((await store.listCompanies()).map((c) => c.lei), [A]);
      assert.equal((await pool.query('SELECT 1 FROM watchlist_companies WHERE lei = $1', [FR])).rowCount, 1);
    } finally {
      await pool.query('DELETE FROM watchlist_companies WHERE lei = $1', [FR]);
    }
  });
});
