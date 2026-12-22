// The FCA archive reader (lib/politeFetch.js), with a fake network.
const { describe, it, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const { LIMITS, politeFetch } = require('../lib/politeFetch');
Object.assign(LIMITS, { gapMs: 0, backoffMs: 1 });

let answer;
let asked;
const realFetch = global.fetch;
global.fetch = async (url) => { asked.push(String(url)); const a = answer(); return typeof a === 'string' ? new Response(a) : a; };
after(() => { global.fetch = realFetch; });
beforeEach(() => { asked = []; });

describe('politeFetch', () => {
  const url = 'https://example.org/a';
  it('tries 3 times on 429 and 5xx, and once on a refusal', async () => {
    answer = () => new Response('', { status: 503 });
    await assert.rejects(politeFetch(url, { allowed: () => true }), /returned 503/);
    assert.equal(asked.length, 3);
    answer = () => new Response('', { status: 403 });
    await assert.rejects(politeFetch(url, { allowed: () => true }), /returned 403/);
    assert.equal(asked.length, 4);
  });

  it('asks one host one request at a time, with the gap between them', async () => {
    LIMITS.gapMs = 40;
    const times = [];
    answer = () => { times.push(Date.now()); return 'ok'; };
    await Promise.all([1, 2, 3].map(() => politeFetch('https://gap.example.org/a', { allowed: () => true })));
    LIMITS.gapMs = 0;
    assert.ok(times[1] - times[0] >= 35 && times[2] - times[1] >= 35, String(times));
  });

  it('refuses a redirect to an address that is not allowed, without asking it', async () => {
    for (const location of ['https://example.com/a.pdf', 'http://169.254.169.254/']) {
      asked = [];
      answer = () => new Response(null, { status: 302, headers: { location } });
      await assert.rejects(politeFetch(url, { allowed: (u) => String(u).startsWith('https://example.org/') }));
      assert.equal(asked.length, 1);
    }
  });
});
