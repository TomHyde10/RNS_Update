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

  it('replaces a company\'s rows with each plan, a plan failure too', async () => {
    await log.recordPlanFailure(LEI, 'NSM 503');
    assert.equal((await log.listLog({ leis: [LEI] }))[0].status, 'plan_failed');
    await log.recordPlan(LEI, [
      { url: 'a.pdf', status: 'claude_must_read', kind: 'annual', filed: '2021-06-01' },
      { url: 'h.html', status: 'claude_must_read', kind: 'half-year', filed: '2024-10-01' },
      { url: 'z.zip', status: 'done' },
    ]);
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => [r.filing_url, r.status]), [['h.html', 'needs_claude'], ['a.pdf', 'needs_claude']]);
    // Next plan: the half-year is gone (say, now listed under another URL).
    await log.recordPlan(LEI, [{ url: 'a.pdf', status: 'claude_must_read', kind: 'annual' }, { url: 'z.zip', status: 'claude_must_read', kind: 'annual', filed: '2025-05-01' }]);
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => r.filing_url).sort(), ['a.pdf', 'z.zip']);
  });

  it('leaves out a filing once its statements are saved, whoever saved them', async () => {
    await statementsStore.saveStatements(LEI, {
      filing_url: 'a.pdf', period_end: '2021-02-27', period_type: 'annual', source: 'claude', currency: 'GBP', scale: 1000000,
      statements: { income: { title: 'Income statement', columns: [], lines: [] } }, warnings: [],
    });
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => r.filing_url), ['z.zip']);
  });

  it('get_build_log gives the newest few, by kind, and counts them all', async () => {
    const { handleMessage } = require('../lib/mcpServer');
    const ask = async (args) => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_build_log', arguments: { leis: [LEI], ...args } } })).result.structuredContent;
    await log.recordPlan(LEI, [['n1.pdf', 'annual', '2021-06-01'], ['n2.pdf', 'annual', '2026-03-17'], ['n3.html', 'half-year', '2026-08-01']]
      .map(([url, kind, filed]) => ({ url, kind, filed, status: 'claude_must_read' })));
    const got = await ask({ kind: 'annual', limit: 1 });
    assert.deepEqual([got.needs_claude, got.shown, got.companies[0].items.map((i) => i.filing_url)], [2, 1, ['n2.pdf']]);
    assert.equal((await ask({})).shown, 3);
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
