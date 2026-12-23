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
      { url: 'x.html', status: 'no_statements' },
    ]);
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => [r.filing_url, r.status]), [['h.html', 'needs_claude'], ['a.pdf', 'needs_claude']]);
    // Next plan: the half-year is gone (say, now listed under another URL).
    await log.recordPlan(LEI, [{ url: 'a.pdf', status: 'claude_must_read', kind: 'annual' }, { url: 'z.zip', status: 'claude_must_read', kind: 'annual', filed: '2025-05-01' }]);
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => r.filing_url).sort(), ['a.pdf', 'z.zip']);
  });

  it('leaves out a filing once two readings of it agree', async () => {
    await pool.query(`INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, readings)
      VALUES ($1, 'a.pdf', '2021-02-27', 'annual', 'claude', 'GBP', 1000000, '{}', 1)`, [LEI]);
    assert.deepEqual((await log.listLog({ leis: [LEI] })).map((r) => [r.filing_url, r.status]).sort(), [['a.pdf', 'needs_second_reading'], ['z.zip', 'needs_claude']]);
    await pool.query('UPDATE reported_statements SET readings = 2 WHERE lei = $1', [LEI]);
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

  it('save_statements: a first reading waits, a second that differs is told where, a third settles it (ADR-070)', async () => {
    const { handleMessage } = require('../lib/mcpServer');
    const watchlistStore = require('../lib/watchlistStore');
    const TESCO = '2138002P5RNKC5W2JZ46';
    const url = 'https://data.fca.org.uk/artefacts/NSM/RNS/blind-test.html';
    const tesco = JSON.parse(require('zlib').gunzipSync(require('fs').readFileSync(require('path').join(__dirname, '..', 'data', 'statements.json.gz')))).find((r) => r.lei === TESCO && r.period_end === '2025-02-22');
    const save = async (over) => { const r = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_statements', arguments: { lei: TESCO, filing_url: url, ...over } } })).result; return r.isError ? r.content[0].text : r.structuredContent; };
    const whole = { period_end: tesco.period_end, period_type: 'annual', currency: 'GBP', scale: 1000000, eps_scale: 0.01, ...tesco.statements };
    const wrong = structuredClone(whole);
    const revenue = (r) => r.income.lines.find((l) => l.concept === 'ifrs-full:Revenue');
    revenue(wrong).values[0] += 1000;
    const status = async () => (await log.listLog({ leis: [TESCO] })).filter((r) => r.filing_url === url).map((r) => r.status);
    const before = await watchlistStore.listCompanies();
    process.env.MCP_ALLOW_WRITES = '1';
    try {
      await watchlistStore.replaceCompanies([...before.filter((c) => c.lei !== TESCO), { lei: TESCO, name: 'Tesco', ticker: 'TSCO', kind: 'company' }]);
      assert.match(await save(whole), /reading must be 1, 2 or 3/);
      assert.equal((await save({ ...wrong, reading: 1 })).status, 'needs_second_reading');
      assert.deepEqual(await status(), ['needs_second_reading']);
      const { ask, next } = await save({ ...whole, reading: 2 });
      assert.match(next, /third fresh session/);
      assert.deepEqual([ask.rows.length, ask.rows[0].statement, await status()], [1, 'income', ['needs_third_reading']]);
      const done = await save({ reading: 3, rows: [{ id: 1, values: revenue(whole).values }] });
      assert.deepEqual([done.status, done.saved.period_end, await status()], ['saved', '2025-02-22', []]);
    } finally {
      delete process.env.MCP_ALLOW_WRITES;
      await watchlistStore.replaceCompanies(before);
      for (const t of ['reported_statements', 'statement_readings', 'build_log']) await pool.query(`DELETE FROM ${t} WHERE lei = $1`, [TESCO]);
    }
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
