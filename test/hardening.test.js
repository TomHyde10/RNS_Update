// Covers the 2026-12-19 optimisation and security fixes against the real
// server.js: errors no longer crash the process (S1), body limit (S4),
// security headers (S5), login throttling (S3), https-only push endpoints
// (S6), feed links (S7), gzip/ETag (O2/O3) and scanned=0 (O4). NSM, the push
// store and web-push are fakes; nothing touches the network or Postgres.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const zlib = require('node:zlib');

const PORT = 48175;
const BASE = `http://localhost:${PORT}`;
const PASSWORD = 'correct horse battery staple';
const AUTH = `Basic ${Buffer.from(`admin:${PASSWORD}`).toString('base64')}`;
const LEI = 'HARDENINGTEST0000001';

let nsmMode = 'ok';
let nsmCalls = 0;
function nsmItem(i) {
  const when = new Date(Date.now() - i * 60 * 60 * 1000).toISOString();
  return { lei: LEI, company: 'Hardening plc', headline: `Report ${i} ${'x'.repeat(80)}`, type: 'Half-year Financial Report', disclosure_id: `h${i}`, publication_date: when, submitted_date: when, unused_field: 'dropped by slimItem' };
}

describe('server hardening', () => {
  let httpServer;

  before(async () => {
    process.env.PORT = String(PORT);
    process.env.APP_PASSWORD = PASSWORD;
    process.env.NSM_CACHE_TTL_MINUTES = '0'; // every request reaches the fake NSM
    delete process.env.DATABASE_URL;
    delete process.env.APP_URL;

    global.fetch = async () => {
      nsmCalls++;
      if (nsmMode === 'html') return { ok: true, json: async () => { throw new SyntaxError('Unexpected token <'); } };
      return { ok: true, json: async () => ({ hits: { hits: Array.from({ length: 30 }, (_, i) => ({ _source: nsmItem(i) })) } }) };
    };

    const fake = (rel, exports) => {
      const p = require.resolve(rel);
      require.cache[p] = { id: p, filename: p, loaded: true, exports };
    };
    fake('../lib/pushStore', {
      enabled: true,
      upsertPushSubscription: async () => ({ ok: true }),
      deletePushSubscription: async () => {},
      hasSubscriptions: async () => false,
      listPushSubscriptions: async () => [],
    });
    fake('../lib/webPush', { configured: true, publicKey: 'test-key', sendNotification: async () => {} });

    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));
  });

  after(() => new Promise((resolve) => httpServer.close(resolve)));

  const get = (path, headers = {}) => fetchReal(`${BASE}${path}`, { headers: { authorization: AUTH, ...headers } });
  // global.fetch is the fake NSM, so talk to the server with node:http.
  function fetchReal(url, { method = 'GET', headers = {}, body } = {}) {
    return new Promise((resolve, reject) => {
      const req = require('node:http').request(url, { method, headers }, (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
      });
      req.on('error', reject);
      if (body) req.write(body);
      req.end();
    });
  }
  const json = (r) => JSON.parse(r.body.toString('utf8'));

  it('S1: a non-JSON NSM response is a 502, and the server keeps running', async () => {
    nsmMode = 'html';
    const bad = await get(`/api/reports?leis=${LEI}`);
    assert.equal(bad.status, 502);
    nsmMode = 'ok';
    const good = await get(`/api/reports?leis=${LEI}&categories=Half-year%20Financial%20Report`);
    assert.equal(good.status, 200);
  });

  it('S1: a malformed URL escape is a 400, and the server keeps running', async () => {
    const res = await fetchReal(`${BASE}/api/subscriptions/%E0%A4%A`, { method: 'DELETE', headers: { authorization: AUTH } });
    assert.equal(res.status, 400);
    assert.equal((await get('/api/watchlist')).status, 200);
  });

  it('S4: a body over 1 MB is refused with 413', async () => {
    const res = await fetchReal(`${BASE}/api/seen`, {
      method: 'POST',
      headers: { authorization: AUTH, 'content-type': 'application/json' },
      body: JSON.stringify({ keys: ['x'.repeat(1024 * 1024 + 10)] }),
    });
    assert.equal(res.status, 413);
  });

  it('S5: security headers are on every response, including 401s', async () => {
    for (const res of [await get('/'), await fetchReal(`${BASE}/`)]) {
      assert.equal(res.headers['x-content-type-options'], 'nosniff');
      assert.equal(res.headers['x-frame-options'], 'DENY');
      assert.equal(res.headers['referrer-policy'], 'same-origin');
      assert.match(res.headers['strict-transport-security'], /max-age=/);
    }
  });

  it('S6: push endpoints must be https', async () => {
    const post = (endpoint) => fetchReal(`${BASE}/api/push/subscribe`, {
      method: 'POST',
      headers: { authorization: AUTH, 'content-type': 'application/json' },
      body: JSON.stringify({ subscription: { endpoint, keys: { p256dh: 'a', auth: 'b' } } }),
    });
    assert.equal((await post('http://169.254.169.254/latest')).status, 400);
    assert.equal((await post('not a url')).status, 400);
    assert.equal((await post('https://fcm.googleapis.com/fcm/send/abc')).status, 200);
  });

  it('S7: feed links follow the proxy scheme', async () => {
    const res = await get(`/api/feed?leis=${LEI}`, { 'x-forwarded-proto': 'https', host: 'rns.example.com' });
    assert.equal(res.status, 200);
    assert.match(res.body.toString('utf8'), /<link>https:\/\/rns\.example\.com\/<\/link>/);
  });

  it('O2: large JSON responses are gzipped when accepted', async () => {
    const res = await get(`/api/reports?leis=${LEI}`, { 'accept-encoding': 'gzip' });
    assert.equal(res.headers['content-encoding'], 'gzip');
    const body = JSON.parse(zlib.gunzipSync(res.body).toString('utf8'));
    assert.equal(body.count, 30);
  });

  it('O3: static files carry an ETag and revalidate with 304', async () => {
    const first = await get('/app.js', { 'accept-encoding': 'gzip' });
    assert.equal(first.status, 200);
    assert.equal(first.headers['content-encoding'], 'gzip');
    assert.ok(first.headers.etag);
    const again = await get('/app.js', { 'if-none-match': first.headers.etag });
    assert.equal(again.status, 304);
    assert.equal(again.body.length, 0);
  });

  it('O4: scanned=0 leaves out scannedItems; reports carry no raw copy or unused fields', async () => {
    const full = json(await get(`/api/reports?leis=${LEI}`));
    assert.ok(Array.isArray(full.scannedItems));
    assert.equal(full.reports[0].raw, undefined);
    const slim = json(await get(`/api/reports?leis=${LEI}&scanned=0`));
    assert.equal(slim.scannedItems, undefined);
    assert.equal(slim.count, full.count);
  });

  it('POST /api/reports takes the query as JSON, so hundreds of LEIs fit', async () => {
    const leis = [LEI, ...Array.from({ length: 399 }, (_, i) => `POST${String(i).padStart(16, '0')}`)];
    const post = (body, headers = {}) => fetchReal(`${BASE}/api/reports`, { method: 'POST', headers: { authorization: AUTH, 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const res = await post({ leis, days: '7', all: '1', scanned: '0' });
    assert.equal(res.status, 200);
    const body = json(res);
    assert.equal(body.leis.length, 400);
    assert.equal(body.scannedItems, undefined);
    assert.equal((await post({ leis }, { authorization: '' })).status, 401);
  });

  it('ADR-026: a several-company view is served from cache; one company, or refresh=1, goes to the NSM', async () => {
    // NSM_CACHE_TTL_MINUTES=0 here, so anything that honours the TTL always reaches the fake NSM.
    const two = [`${LEI.slice(0, 19)}2`, `${LEI.slice(0, 19)}3`];
    const post = (body) => fetchReal(`${BASE}/api/reports`, { method: 'POST', headers: { authorization: AUTH, 'content-type': 'application/json' }, body: JSON.stringify({ days: '7', all: '1', ...body }) });
    let before = nsmCalls;
    assert.equal((await post({ leis: two })).status, 200);
    assert.equal(nsmCalls - before, 2, 'never cached: fetched');
    before = nsmCalls;
    assert.equal((await post({ leis: two })).status, 200);
    assert.equal(nsmCalls - before, 0, 'cached: served as is');
    before = nsmCalls;
    await post({ leis: two, refresh: '1' });
    assert.equal(nsmCalls - before, 2, 'Refresh button: past the TTL, fetched');
    before = nsmCalls;
    await post({ leis: [two[0]] });
    assert.equal(nsmCalls - before, 1, 'one company: past the TTL, fetched');
  });

  it('ADR-028: /api/jobs is behind the login; pause/resume needs the database', async () => {
    assert.equal(json(await get('/api/jobs')).enabled, false);
    assert.equal((await get('/api/jobs', { authorization: '' })).status, 401);
    const res = await fetchReal(`${BASE}/api/jobs/esef`, { method: 'POST', headers: { authorization: AUTH, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'pause' }) });
    assert.equal(res.status, 503);
  });

  it('ADR-012: /api/figures answers disabled without a database, behind the login', async () => {
    assert.deepEqual(json(await get(`/api/figures?leis=${LEI}`)), { enabled: false, figures: [] });
    assert.equal((await get(`/api/figures?leis=${LEI}`, { authorization: '' })).status, 401);
  });

  it('ADR-011: /api/lookup validates, ranks filers by name and caches', async () => {
    assert.equal((await get('/api/lookup?q=ab')).status, 400);
    assert.equal((await get(`/api/lookup?q=${'x'.repeat(61)}`)).status, 400);
    const found = json(await get('/api/lookup?q=hardening'));
    assert.deepEqual(found.companies.map((c) => [c.lei, c.name, c.filings]), [[LEI, 'Hardening plc', 30]]);
    nsmMode = 'html';
    try {
      assert.equal((await get('/api/lookup?q=Hardening')).status, 200, 'served from the 10-minute cache');
      assert.equal((await get('/api/lookup?q=fresh query')).status, 502);
    } finally {
      nsmMode = 'ok';
    }
  });

  // Last: it locks this test's client out.
  it('ADR-008: removed routes are gone; all=1 returns every type', async () => {
    assert.equal((await get('/api/due-dates')).status, 404);
    assert.equal((await get('/api/calendar.ics')).status, 404);
    const notify = await fetchReal(`${BASE}/api/notify`, { method: 'POST', headers: { authorization: AUTH, 'content-type': 'application/json' }, body: '{}' });
    assert.equal(notify.status, 404);
    const res = await get('/api/reports?days=7&all=1');
    assert.equal(res.status, 200);
    const body = json(res);
    assert.equal(body.allTypes, true);
    assert.equal(body.scannedItems, undefined);
  });

  it('S3: ten wrong passwords lock the client out with 429', async () => {
    const wrong = `Basic ${Buffer.from('admin:wrong').toString('base64')}`;
    for (let i = 0; i < 10; i++) assert.equal((await fetchReal(`${BASE}/`, { headers: { authorization: wrong } })).status, 401);
    const blocked = await fetchReal(`${BASE}/`, { headers: { authorization: AUTH } });
    assert.equal(blocked.status, 429);
    assert.ok(Number(blocked.headers['retry-after']) > 0);
  });
});
