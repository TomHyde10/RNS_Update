// Integration test for lib/pricesStore.js against a real Postgres database (ADR-023); skipped unless
// TEST_DATABASE_URL is set. Like subscriptionStore.test.js, DATABASE_URL is set before the module loads.
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  describe('lib/pricesStore.js (Postgres integration)', () => {
    it('is skipped - set TEST_DATABASE_URL to a disposable Postgres database to run this suite', { skip: true }, () => {});
  });
} else {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const store = require('../lib/pricesStore');
  const { getPool } = require('../lib/figuresStore');
  const SYMBOL = `TEST${process.pid}.L`;

  describe('lib/pricesStore.js (Postgres integration)', () => {
    after(async () => {
      await getPool().query('DELETE FROM share_prices WHERE symbol = $1', [SYMBOL]);
      await getPool().query('DELETE FROM price_symbols WHERE symbol = $1', [SYMBOL]);
    });

    it('stores closes, adds later ones, corrects overlaps and keeps the rest', async () => {
      assert.equal(await store.loadPrices(SYMBOL), null);
      const before = Date.now() - 1000;
      await store.savePrices(SYMBOL, 'GBP', [['2026-02-26', 2.4], ['2026-02-27', 2.5]]);
      await store.savePrices(SYMBOL, 'GBP', [['2026-02-27', 2.51], ['2026-03-02', 2.6]]);
      const got = await store.loadPrices(SYMBOL);
      assert.equal(got.currency, 'GBP');
      assert.ok(got.fetchedAt >= before);
      assert.deepEqual(got.closes, [['2026-02-26', 2.4], ['2026-02-27', 2.51], ['2026-03-02', 2.6]]);
    });

    it('records a fetch that brought no new closes', async () => {
      const first = (await store.loadPrices(SYMBOL)).fetchedAt;
      await new Promise((r) => setTimeout(r, 20));
      await store.savePrices(SYMBOL, 'GBP', []);
      assert.ok((await store.loadPrices(SYMBOL)).fetchedAt > first);
    });
  });
}
