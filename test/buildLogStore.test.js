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

  it('sends a saved report that fails a check back to be read, until a second reading confirms it (ADR-067)', async () => {
    const url = 'https://data.fca.org.uk/artefacts/again.zip';
    // A real report that passes, and with its total assets changed.
    const readings = JSON.parse(require('zlib').gunzipSync(require('fs').readFileSync(require('path').join(__dirname, '..', 'data', 'statements.json.gz'))));
    const tesco = readings.find((r) => r.lei === '2138002P5RNKC5W2JZ46' && r.period_end === '2025-02-22');
    const row = (wrong) => {
      const r = { ...structuredClone(tesco), filing_url: url, source: 'claude' };
      const line = r.statements.income.lines.filter((l) => l.kind === 'total' || l.kind === 'subtotal').pop();
      line.values[0] += wrong;
      return r;
    };
    const again = async () => { const changed = await log.recordChecks(LEI); return [changed, (await log.listLog({ leis: [LEI], status: 'read_again' })).map((r) => [r.filing_url, r.kind, r.period_end, r.error])]; };
    await log.recordChecks(LEI); // what the tests above saved
    const others = (await again())[1];
    const added = async () => { const [changed, rows] = await again(); return [changed, rows.filter((r) => !others.some((o) => o[0] === r[0]))]; };

    // The first reading can't vouch for itself.
    const first = await statementsStore.saveStatements(LEI, row(5), { confirm: true });
    assert.deepEqual([first.unconfirmed, first.failed.length], [true, 1]);
    const [changed, [[link, kind, end, error]]] = await added();
    assert.deepEqual([changed, link, kind, end], [true, url, 'annual', '2025-02-22']);
    assert.match(error, /^Income statement: line \d+ .* but its sum_of/);
    await log.recordPlan(LEI, []);
    assert.deepEqual((await added())[1].length, 1, 'a new plan keeps it');

    // Read again and printed so: settled, until something else is wrong.
    const second = await statementsStore.saveStatements(LEI, row(5), { confirm: true });
    assert.deepEqual([second.unconfirmed, second.failed], [false, []]);
    assert.deepEqual(await added(), [true, []]);
    assert.deepEqual(await added(), [false, []]);
    assert.equal((await statementsStore.listStatements([LEI])).find((r) => r.filing_url === url).grades.income.grade, 1);
    await statementsStore.saveStatements(LEI, row(7));
    assert.equal((await added())[1].length, 1, 'a save without it asks again');
    await statementsStore.saveStatements(LEI, row(0));
    assert.deepEqual((await added())[1], [], 'put right');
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
