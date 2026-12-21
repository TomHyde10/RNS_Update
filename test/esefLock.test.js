// One ESEF build at a time across build_statements and the background runs.
const { it } = require('node:test');
const assert = require('node:assert/strict');
const { buildEsef } = require('../lib/mcpServer');

it('runs ESEF builds one after another', async () => {
  const realFetch = global.fetch;
  let active = 0;
  let peak = 0;
  global.fetch = async () => {
    active++;
    peak = Math.max(peak, active);
    await new Promise((r) => setTimeout(r, 20));
    active--;
    return new Response('', { status: 404 });
  };
  try {
    const url = (n) => `https://data.fca.org.uk/artefacts/NSM/Portal/NI-000/lock-${n}.zip`;
    const results = await Promise.allSettled([1, 2, 3].map((n) => buildEsef('LEI', url(n))));
    assert.ok(results.every((r) => r.status === 'rejected' && /404/.test(r.reason.message)));
    assert.equal(peak, 1);
  } finally {
    global.fetch = realFetch;
  }
});
