// lib/figuresStore.js against a real Postgres (ADR-012). Skipped unless
// TEST_DATABASE_URL points at a disposable database, as subscriptionStore.test.js.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  describe('lib/figuresStore.js (Postgres integration)', () => {
    it('is skipped - set TEST_DATABASE_URL to a disposable Postgres database to run this suite', { skip: true }, () => {});
  });
} else {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const store = require('../lib/figuresStore');
  const { Pool } = require('pg');
  const LEI = 'TESTFIGURES000000001';
  const URL1 = 'https://data.fca.org.uk/artefacts/NSM/RNS/test-1.html';
  const URL2 = 'https://data.fca.org.uk/artefacts/NSM/RNS/test-2.html';
  const row = (url, period, nav) => ({ filing_url: url, period_end: period, period_type: 'half-year', figures: { nav_per_share: { value: nav, unit: 'p' } }, extras: [] });

  describe('lib/figuresStore.js (Postgres integration)', () => {
    after(async () => {
      const pool = new Pool({ connectionString: TEST_DATABASE_URL });
      await pool.query('DELETE FROM filing_figures WHERE lei = $1', [LEI]);
      await pool.end();
    });

    it('saves, and a resubmission overwrites the old row (ADR-015)', async () => {
      const first = await store.saveFigures(LEI, row(URL1, '2025-06-30', 500));
      assert.equal(first.replaced, false);
      assert.equal(first.row.period_end, '2025-06-30');
      await store.saveFigures(LEI, row(URL2, '2025-12-31', 520));
      const second = await store.saveFigures(LEI, row(URL1, '2025-06-30', 501));
      assert.equal(second.replaced, true);

      const current = await store.listFigures([LEI]);
      assert.deepEqual(current.map((r) => [r.period_end, r.figures.nav_per_share.value]), [['2025-12-31', 520], ['2025-06-30', 501]]);
      const pool = new Pool({ connectionString: TEST_DATABASE_URL });
      const { rows } = await pool.query('SELECT count(*)::int AS n FROM filing_figures WHERE lei = $1', [LEI]);
      await pool.end();
      assert.equal(rows[0].n, 2, 'old row deleted, not kept');
    });

    it('returns nothing for no LEIs', async () => {
      assert.deepEqual(await store.listFigures([]), []);
    });
  });
}
