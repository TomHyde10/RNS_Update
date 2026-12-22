// Background jobs (ADR-026): UK-time scheduling, warm-up batching, the nightly list of reports to read.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { nextUkTime, refreshAll, refreshStatus, planReports, planStatus, pauseReading, resumeReading, planLeis } = require('../lib/backgroundJobs');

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

describe('refreshAll (ADR-031)', () => {
  it('refreshes every company, at most `concurrency` at once, with progress and failures', async () => {
    let active = 0;
    let peak = 0;
    const progress = [];
    const refreshCompany = async (lei) => {
      peak = Math.max(peak, ++active);
      progress.push(refreshStatus.running.done);
      await new Promise((r) => setTimeout(r, 5));
      active--;
      if (lei === 'E') return { lei, error: 'NSM down' };
      if (lei === 'F') throw new Error('boom');
      return { lei };
    };
    const run = refreshAll({ leis: ['A', 'B', 'C', 'D', 'E', 'F'], refreshCompany, concurrency: 2, trigger: 'startup' });
    assert.equal(await refreshAll({ leis: ['X'], refreshCompany }), null, 'one run at a time');
    assert.deepEqual(await run, { companies: 6, failed: 2 });
    assert.equal(peak, 2);
    assert.ok(progress.some((d) => d > 0));
    assert.equal(refreshStatus.running, null);
    assert.equal(refreshStatus.last.done, 6);
    assert.equal(refreshStatus.last.trigger, 'startup');
    assert.deepEqual(refreshStatus.last.errors, { 'NSM down': 1, boom: 1 });
  });
});

describe('planReports (ADR-062)', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  it('logs each company\'s plan or why there is none, one run at a time, and survives a log that throws', async () => {
    const calls = [];
    const log = {
      recordPlan: async (lei, filings) => { calls.push(['plan', lei, filings.length]); if (lei === 'B') throw new Error('db down'); },
      recordPlanFailure: async (lei, error) => { calls.push(['plan_failed', lei, error]); if (lei === 'B') throw new Error('db down'); },
    };
    const plan = async (lei) => { if (lei === 'C') throw new Error('NSM 503'); return { filings: [{ url: `${lei}.zip`, status: 'claude_must_read' }] }; };
    const realError = console.error;
    console.error = () => {};
    try {
      const run = planReports({ leis: ['A', 'B', 'C'], names: { A: 'Alpha plc' }, plan, log, trigger: 'startup' });
      assert.equal(planStatus.running.companies, 3);
      assert.equal(await planReports({ leis: ['A'], plan, log }), null);
      assert.deepEqual(await run, { companies: 3, failed: 2 });
    } finally {
      console.error = realError;
    }
    assert.deepEqual(calls, [['plan', 'A', 1], ['plan', 'B', 1], ['plan_failed', 'B', 'db down'], ['plan_failed', 'C', 'NSM 503']]);
    assert.equal(planStatus.running, null);
    assert.equal(planStatus.last.trigger, 'startup');
  });

  it('waits while paused (ADR-028)', async () => {
    pauseReading();
    let planned = 0;
    const run = planReports({ leis: ['A'], plan: async () => { planned++; return { filings: [] }; }, log: { recordPlan: async () => {} } });
    assert.equal(planned, 0);
    resumeReading();
    assert.deepEqual(await run, { companies: 1, failed: 0 });
    assert.equal(planStatus.paused, false);
  });
});

describe('planLeis', () => {
  const DAY = 86400000;
  const now = Date.parse('2026-12-22T02:30:00Z');
  const leis = ['NEW', 'RESULTS', 'QUIET', 'LATE'];
  const results = new Map([['RESULTS', '2026-12-21T07:00:00Z'], ['QUIET', '2026-06-01T07:00:00Z'], ['LATE', '2026-12-20T16:00:00Z']]);
  it('plans every company with no full plan, or one over a week old', () => {
    assert.deepEqual(planLeis({ leis, plannedAt: null, now }), { full: true, leis });
    assert.deepEqual(planLeis({ leis, plannedAt: now - 8 * DAY, checkedAt: now - DAY, results, now }), { full: true, leis });
  });
  it('otherwise only new results (with a 2-day margin for the cache) and never-planned companies', () => {
    // Last plan 02:30 on the 21st: LATE filed at 16:00 on the 20th only reached the cache after it.
    const r = planLeis({ leis, plannedAt: now - 3 * DAY, checkedAt: now - DAY, results, unplanned: new Set(['NEW']), now });
    assert.deepEqual(r, { full: false, leis: ['NEW', 'RESULTS', 'LATE'] });
    // A company whose last plan failed is planned again.
    assert.deepEqual(planLeis({ leis, plannedAt: now - 3 * DAY, checkedAt: now - DAY, failed: new Set(['QUIET']), now }).leis, ['QUIET']);
  });
});
