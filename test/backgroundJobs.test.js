// Background jobs (ADR-026): UK-time scheduling, warm-up batching, nightly ESEF build.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { nextUkTime, refreshAll, refreshStatus, buildAllEsef, failedFilings, esefStatus, pauseEsef, resumeEsef, rebuildTargets, planLeis } = require('../lib/backgroundJobs');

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
      assert.equal(esefStatus.last.built, 1);
      assert.equal(esefStatus.running, null);
    } finally {
      console.error = realError;
    }
  });
});

describe('esefStatus', () => {
  it('shows the run in progress, and refuses a second run meanwhile', async () => {
    failedFilings.clear();
    let release;
    const gate = new Promise((r) => { release = r; });
    const plan = async () => ({ filings: [{ url: 'x.zip', status: 'server_can_build', period_end: '2025-02-22' }] });
    const build = () => gate;
    const first = buildAllEsef({ leis: ['A', 'B'], names: { A: 'Alpha plc' }, plan, build, trigger: 'startup' });
    await new Promise((r) => setImmediate(r));
    assert.equal(esefStatus.running.trigger, 'startup');
    assert.equal(esefStatus.running.done, 0);
    assert.deepEqual(esefStatus.running.current, { lei: 'A', name: 'Alpha plc', period_end: '2025-02-22' });
    assert.equal(await buildAllEsef({ leis: ['A'], plan, build }), null);
    release();
    assert.deepEqual(await first, { companies: 2, built: 2, failed: 0 });
    assert.equal(esefStatus.running, null);
    assert.equal(esefStatus.last.trigger, 'startup');
  });
});

describe('pause and resume (ADR-028)', () => {
  const tick = () => new Promise((r) => setImmediate(r));
  it('finishes the filing in hand, waits while paused, and carries on when resumed', async () => {
    failedFilings.clear();
    const builtUrls = [];
    let releaseFirst;
    const firstGate = new Promise((r) => { releaseFirst = r; });
    const plan = async (lei) => ({ filings: [1, 2].map((n) => ({ url: `${lei}${n}.zip`, status: 'server_can_build' })) });
    const build = async (lei, url) => { if (url === 'A1.zip') await firstGate; builtUrls.push(url); };
    const run = buildAllEsef({ leis: ['A', 'B'], plan, build });
    await tick();
    pauseEsef();
    assert.equal(esefStatus.running.busy, true, 'A1 still building: "Pausing after this filing"');
    releaseFirst();
    for (let i = 0; i < 5; i++) await tick();
    assert.deepEqual(builtUrls, ['A1.zip'], 'nothing new starts while paused');
    assert.equal(esefStatus.running.busy, false);
    resumeEsef();
    assert.deepEqual(await run, { companies: 2, built: 4, failed: 0 });
    assert.deepEqual(builtUrls, ['A1.zip', 'A2.zip', 'B1.zip', 'B2.zip']);
  });

  it('a run that starts while paused waits before its first company', async () => {
    pauseEsef();
    let planned = 0;
    const run = buildAllEsef({ leis: ['A'], plan: async () => { planned++; return { filings: [] }; }, build: async () => {} });
    for (let i = 0; i < 5; i++) await tick();
    assert.equal(planned, 0);
    assert.equal(esefStatus.running.done, 0);
    resumeEsef();
    assert.deepEqual(await run, { companies: 1, built: 0, failed: 0 });
    assert.equal(esefStatus.paused, false);
  });
});

describe('build log (ADR-029)', () => {
  it('skips logged failures, records plans, failures and plan errors, and survives a log that throws', async () => {
    failedFilings.clear();
    const calls = [];
    const log = {
      failedUrls: async (version) => { calls.push(['failedUrls', version]); return new Set(['old-bad.zip']); },
      recordPlan: async (lei, filings) => { calls.push(['plan', lei, filings.length]); if (lei === 'B') throw new Error('db down'); },
      recordFailure: async (lei, f, error) => calls.push(['failed', lei, f.url, error]),
      recordPlanFailure: async (lei, error) => calls.push(['plan_failed', lei, error]),
    };
    const plan = async (lei) => {
      if (lei === 'C') throw new Error('NSM 503');
      return { filings: [
        { url: `${lei}.zip`, status: 'server_can_build' }, { url: 'old-bad.zip', status: 'server_can_build' },
        { url: `${lei}.pdf`, status: 'claude_must_read' },
      ] };
    };
    const built = [];
    const build = async (lei, url) => { if (url === 'B.zip') throw new Error('unreadable'); built.push(url); };
    const realError = console.error;
    console.error = () => {};
    try {
      assert.deepEqual(await buildAllEsef({ leis: ['A', 'B', 'C'], plan, build, log, version: 3 }), { companies: 3, built: 1, failed: 1 });
    } finally {
      console.error = realError;
    }
    assert.deepEqual(built, ['A.zip'], 'old-bad.zip is never retried');
    assert.deepEqual(calls, [['failedUrls', 3], ['plan', 'A', 3], ['plan', 'B', 3], ['failed', 'B', 'B.zip', 'unreadable'], ['plan_failed', 'C', 'NSM 503']]);
  });
});

describe('retry and rebuild targets (ADR-030)', () => {
  it('builds exactly the targets, even ones that failed before, without asking for a plan', async () => {
    failedFilings.clear();
    const failures = [];
    const log = {
      failedUrls: async () => new Set(['old.zip']),
      recordPlan: async () => assert.fail('no plan is recorded for targets'),
      recordPlanFailure: async () => {},
      recordFailure: async (lei, f, error, version) => failures.push([f.url, version]),
    };
    const plan = async () => assert.fail('targets skip the plan');
    const built = [];
    const build = async (lei, url) => { if (url === 'bad.zip') throw new Error('bad'); built.push([lei, url]); };
    let cleared = false;
    const realError = console.error;
    console.error = () => {};
    try {
      const run = buildAllEsef({
        plan, build, log, version: 2, trigger: 'rebuild',
        targets: [{ lei: 'A', url: 'old.zip' }, { lei: 'B', url: 'bad.zip' }],
        before: async () => { cleared = true; },
      });
      // Claimed before the first await: a second run in the same tick is refused.
      assert.ok(esefStatus.running);
      assert.equal(await buildAllEsef({ leis: ['C'], plan, build }), null);
      assert.deepEqual(await run, { companies: 2, built: 1, failed: 1 });
    } finally {
      console.error = realError;
    }
    assert.ok(cleared);
    assert.deepEqual(built, [['A', 'old.zip']]);
    assert.deepEqual(failures, [['bad.zip', 2]]);
  });
});

describe('rebuildTargets', () => {
  it('leaves out an outdated statement whose rebuild already failed with this builder, and old failures of unwatched companies', () => {
    const targets = rebuildTargets({
      names: { A: 'A plc' },
      failed: [
        { lei: 'A', filing_url: 'a-v1.zip', kind: 'annual', period_end: '2023-12-31', filed: '2024-03-01', builder_version: 1 },
        { lei: 'B', filing_url: 'b-v1.zip', builder_version: 1 },
        { lei: 'A', filing_url: 'a-v3.zip', builder_version: 3 },
        { lei: 'A', filing_url: 'a-big.zip', builder_version: 3, error: 'The ESEF package is too large to read.' }, // now read in parts
      ],
      outdated: [{ lei: 'A', filing_url: 'a-old.zip', period_end: '2024-12-31' }, { lei: 'A', filing_url: 'a-tried.zip', period_end: '2022-12-31' }, { lei: 'GONE', filing_url: 'gone-old.zip', period_end: '2024-12-31' }],
      failedNow: new Set(['a-tried.zip', 'a-v3.zip']),
      version: 3,
    });
    assert.deepEqual(targets.map((t) => t.url), ['a-v1.zip', 'a-big.zip', 'a-old.zip']);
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
    // A filing logged for Claude that the server can now read (.xbri) gets its company planned.
    assert.deepEqual(planLeis({ leis, plannedAt: now - 3 * DAY, checkedAt: now - DAY, readable: new Set(['QUIET']), now }).leis, ['QUIET']);
  });
});
