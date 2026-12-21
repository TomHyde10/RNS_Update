// Background jobs (ADR-026): UK-time scheduling, warm-up batching, nightly ESEF build.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { nextUkTime, warmCache, buildAllEsef, failedFilings } = require('../lib/backgroundJobs');

describe('nextUkTime', () => {
  it('reads times as UK wall clock in winter (GMT) and summer (BST)', () => {
    assert.equal(nextUkTime(new Date('2026-12-21T06:00:00Z'), ['07:15']).toISOString(), '2026-12-21T07:15:00.000Z');
    assert.equal(nextUkTime(new Date('2026-07-01T05:00:00Z'), ['07:15']).toISOString(), '2026-07-01T06:15:00.000Z');
  });
  it('takes the next time today, else tomorrow, and skips weekends when asked', () => {
    assert.equal(nextUkTime(new Date('2026-12-21T08:00:00Z'), ['07:15', '13:15']).toISOString(), '2026-12-21T13:15:00.000Z');
    assert.equal(nextUkTime(new Date('2026-12-21T14:00:00Z'), ['02:30']).toISOString(), '2026-12-22T02:30:00.000Z');
    // Friday 25 Dec 2026 afternoon -> Monday 28 Dec
    assert.equal(nextUkTime(new Date('2026-12-25T14:00:00Z'), ['07:15', '13:15'], { weekdaysOnly: true }).toISOString(), '2026-12-28T07:15:00.000Z');
  });
  it('handles the clocks changing overnight', () => {
    // UK clocks go forward 29 March 2026 at 01:00 UTC.
    assert.equal(nextUkTime(new Date('2026-03-28T12:00:00Z'), ['02:30']).toISOString(), '2026-03-29T01:30:00.000Z');
  });
});

describe('warmCache', () => {
  it('refreshes two companies a request, in turn, and counts failures', async () => {
    const asked = [];
    let active = 0;
    let peak = 0;
    const fetchReports = async ({ leis }) => {
      peak = Math.max(peak, ++active);
      asked.push(leis);
      await new Promise((r) => setTimeout(r, 1));
      active--;
      return leis.includes('E') ? { status: 200, body: { failedLeis: [{ lei: 'E' }] } } : { status: 200, body: {} };
    };
    const r = await warmCache({ leis: ['A', 'B', 'C', 'D', 'E'], fetchReports });
    assert.deepEqual(asked, [['A', 'B'], ['C', 'D'], ['E']]);
    assert.equal(peak, 1);
    assert.deepEqual(r, { companies: 5, failed: 1 });
  });
});

describe('buildAllEsef', () => {
  it('builds only server_can_build filings, and skips one that failed until restart', async () => {
    failedFilings.clear();
    const plan = async () => ({ filings: [
      { url: 'a.zip', status: 'server_can_build' }, { url: 'b.zip', status: 'done' },
      { url: 'c.pdf', status: 'claude_must_read' }, { url: 'bad.zip', status: 'server_can_build' },
    ] });
    const built = [];
    const build = async (lei, url) => { if (url === 'bad.zip') throw new Error('unreadable'); built.push(url); };
    const realError = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await buildAllEsef({ leis: ['L'], plan, build }), { companies: 1, built: 1, failed: 1 });
      assert.deepEqual(built, ['a.zip']);
      assert.deepEqual(await buildAllEsef({ leis: ['L'], plan, build }), { companies: 1, built: 1, failed: 0 });
    } finally {
      console.error = realError;
    }
  });
});
