// /api/chart and /api/years (ADR-038) answer only for watched companies.
const { it, before, after } = require('node:test');
const assert = require('node:assert/strict');

let server;
let base;
before(async () => {
  process.env.PORT = '48179';
  delete process.env.APP_PASSWORD;
  delete process.env.DATABASE_URL;
  server = require('../server.js').server;
  if (!server.listening) await new Promise((r) => server.once('listening', r));
  base = 'http://localhost:48179';
});
after(() => new Promise((r) => server.close(r)));

it('refuses a malformed LEI and one not on the watchlist, and is empty without a database', async () => {
  const status = async (path) => (await fetch(base + path)).status;
  for (const route of ['/api/chart', '/api/years']) {
    assert.equal(await status(`${route}?lei=nonsense`), 400);
    assert.equal(await status(`${route}?lei=AAAAAAAAAAAAAAAAAA01`), 404);
    assert.equal(await status(`${route}?lei=5299008VJFXCUD2EG312`), 200);
  }
  assert.equal(await status('/api/years'), 400);
  assert.deepEqual(await (await fetch(`${base}/api/chart`)).json(), { enabled: false, dates: [], closes: [] });
});
