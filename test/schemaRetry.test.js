// A store whose table setup fails (Postgres briefly down) must try again on the next call, not stay broken until a
// restart. lib/db.js is swapped for a pool whose first query fails, so no database is needed.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const STORES = {
  watchlistStore: (s) => s.listCompanies(),
  seenStore: (s) => s.listSeenKeys(),
  subscriptionStore: (s) => s.listSubscriptions(),
  pushStore: (s) => s.listPushSubscriptions(),
};

describe('store setup after a failed first try', () => {
  const dbPath = require.resolve('../lib/db');
  const realDb = require.cache[dbPath];
  let queries;
  before(() => {
    const query = async () => {
      if (++queries === 1) throw new Error('connect ECONNREFUSED');
      return { rows: [], rowCount: 0 };
    };
    require.cache[dbPath] = { id: dbPath, filename: dbPath, loaded: true, exports: { enabled: true, getPool: () => ({ query }) } };
  });
  after(() => {
    if (realDb) require.cache[dbPath] = realDb; else delete require.cache[dbPath];
    for (const name of Object.keys(STORES)) delete require.cache[require.resolve(`../lib/${name}`)];
  });

  for (const [name, read] of Object.entries(STORES)) {
    it(`${name} reports the failure, then works on the next call`, async () => {
      queries = 0;
      delete require.cache[require.resolve(`../lib/${name}`)];
      const store = require(`../lib/${name}`);
      await assert.rejects(read(store), /ECONNREFUSED/);
      await read(store);
      assert.ok(queries > 2, 'setup ran again');
    });
  }
});
