// With Postgres behind it, the in-memory NSM cache keeps only the most recent companies (TEST_DATABASE_URL only).
const { it } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

it('drops the least recently used companies past the limit', { skip: !TEST_DATABASE_URL }, async () => {
  const { memoryCache } = require('../lib/fetchReports');
  const items = (n) => ({ items: new Array(n).fill({}), size: n, fetchedAt: Date.now() });
  const third = Math.floor(memoryCache.limit / 3);
  memoryCache.set('A', items(third));
  memoryCache.set('B', items(third));
  memoryCache.set('C', items(third));
  memoryCache.get('A'); // used again, so B is now the oldest
  memoryCache.set('D', items(third));
  assert.equal(memoryCache.get('B'), undefined);
  for (const lei of ['A', 'C', 'D']) assert.ok(memoryCache.get(lei));
  assert.ok(memoryCache.items() <= memoryCache.limit);
  await require('../lib/figuresStore').getPool().end();
});
