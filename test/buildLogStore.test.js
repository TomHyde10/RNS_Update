// Build log (ADR-029) against a disposable Postgres (TEST_DATABASE_URL only).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

describe('lib/buildLogStore.js', { skip: !TEST_DATABASE_URL }, () => {
  const LEI = 'BUILDLOGTEST00000001';
  let log;
  let statementsStore;
  let pool;
  before(async () => {
    log = require('../lib/buildLogStore');
    statementsStore = require('../lib/statementsStore');
    pool = require('../lib/db').getPool();
    await log.listLog(); // creates the tables
    await pool.query('DELETE FROM build_log WHERE lei = $1', [LEI]);
    await pool.query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
  });
  after(async () => {
    await pool.query('DELETE FROM build_log WHERE lei = $1', [LEI]);
    await pool.query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
  });

  it('keeps failures (counting attempts), replaces needs_claude per plan, clears plan failures', async () => {
    await log.recordPlanFailure(LEI, 'NSM 503');
    assert.equal((await log.listLog({ leis: [LEI] }))[0].status, 'plan_failed');
    await log.recordPlan(LEI, [
      { url: 'a.pdf', status: 'claude_must_read', kind: 'annual', filed: '2021-06-01' },
      { url: 'h.html', status: 'claude_must_read', kind: 'half-year', filed: '2024-10-01' },
      { url: 'z.zip', status: 'server_can_build' },
    ]);
    await log.recordFailure(LEI, { url: 'z.zip', kind: 'annual', period_end: '2025-02-22', filed: '2025-05-01' }, 'unreadable');
    await log.recordFailure(LEI, { url: 'z.zip', kind: 'annual', period_end: '2025-02-22', filed: '2025-05-01' }, 'still unreadable');
    let rows = await log.listLog({ leis: [LEI] });
    assert.deepEqual(rows.map((r) => [r.filing_url, r.status]), [['z.zip', 'failed'], ['h.html', 'needs_claude'], ['a.pdf', 'needs_claude']]);
    assert.equal(rows[0].attempts, 2);
    assert.equal(rows[0].error, 'still unreadable');
    assert.ok((await log.failedUrls()).has('z.zip'));
    assert.ok(!(await log.failedUrls(2)).has('z.zip'), 'a failure by an older (unrecorded) builder is tried again');
    await log.recordFailure(LEI, { url: 'z.zip', kind: 'annual', period_end: '2025-02-22', filed: '2025-05-01' }, 'still unreadable', 2);
    assert.ok((await log.failedUrls(2)).has('z.zip'), 'but not once the current builder has failed it');
    // Next plan: the half-year is gone (say, now listed under another URL); failures stay.
    await log.recordPlan(LEI, [{ url: 'a.pdf', status: 'claude_must_read', kind: 'annual' }]);
    rows = await log.listLog({ leis: [LEI] });
    assert.deepEqual(rows.map((r) => r.filing_url).sort(), ['a.pdf', 'z.zip']);
    assert.deepEqual((await log.listLog({ leis: [LEI], status: 'failed' })).map((r) => r.filing_url), ['z.zip']);
  });

  it('leaves out a filing once its statements are saved, whoever saved them', async () => {
    await statementsStore.saveStatements(LEI, {
      filing_url: 'a.pdf', period_end: '2021-02-27', period_type: 'annual', source: 'claude', currency: 'GBP', scale: 1000000,
      statements: { income: { title: 'Income statement', columns: [], lines: [] } }, warnings: [],
    });
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => r.filing_url), ['z.zip']);
  });

  it('clears failures for a retry: only the URLs asked for, or all', async () => {
    await log.recordFailure(LEI, { url: 'v1.zip' }, 'bad', 1);
    await log.recordFailure(LEI, { url: 'v2.zip' }, 'bad', 2);
    const some = await log.clearFailed({ urls: ['v1.zip'] });
    assert.deepEqual(some.map((r) => r.filing_url), ['v1.zip']);
    const all = await log.clearFailed();
    assert.ok(all.some((r) => r.filing_url === 'v2.zip'));
    assert.deepEqual(await log.listLog({ leis: [LEI], status: 'failed' }), []);
  });
  it('keeps the pause across restarts', async () => {
    await log.setPaused(true);
    assert.equal(await log.getPaused(), true);
    await log.setPaused(false);
    assert.equal(await log.getPaused(), false);
  });

  it('records when every company was last planned, keeping the pause', async () => {
    await log.setPaused(true);
    await log.setPlannedAt();
    assert.ok(Date.now() - (await log.getPlannedAt()) < 60 * 1000);
    assert.equal(await log.getPaused(), true);
    await log.setPaused(false);
  });

  it('a partial plan moves only the last-checked time; a company with no log or statements is unplanned', async () => {
    await pool.query("UPDATE build_state SET planned_at = now() - interval '3 days' WHERE id = 1");
    await log.setPlannedAt({ full: false });
    assert.ok(Date.now() - (await log.getPlannedAt()) > 2 * 86400000, 'full plan time kept');
    assert.ok(Date.now() - (await log.getCheckedAt()) < 60 * 1000);
    await pool.query('DELETE FROM build_log WHERE lei = $1', [LEI]);
    await pool.query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
    assert.deepEqual([...await log.unplannedLeis([LEI])], [LEI]);
    await log.recordPlanFailure(LEI, 'NSM 503');
    assert.deepEqual([...await log.unplannedLeis([LEI])], []);
  });
});
