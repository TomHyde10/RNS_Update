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

  it('sends a saved report that fails a check back to be read, until the filing itself bears it out (ADR-067, ADR-068)', async () => {
    const { handleMessage } = require('../lib/mcpServer');
    const watchlistStore = require('../lib/watchlistStore');
    const TESCO = '2138002P5RNKC5W2JZ46';
    const url = 'https://data.fca.org.uk/artefacts/NSM/RNS/again-test.html';
    const readings = JSON.parse(require('zlib').gunzipSync(require('fs').readFileSync(require('path').join(__dirname, '..', 'data', 'statements.json.gz'))));
    const tesco = readings.find((r) => r.lei === TESCO && r.period_end === '2025-02-22');
    // Its last total is misprinted by 7 in the filing: saved as printed, the sum can't add up.
    const { income } = structuredClone(tesco.statements);
    const at = income.lines.findLastIndex((l) => l.sum_of && l.values[0]);
    income.lines[at].values[0] += 7;
    const printed = (l) => `${l.label} ${l.values.map((v) => (v === null ? '' : v < 0 ? `(${Math.abs(v).toLocaleString('en-GB')})` : v === 0 ? '–' : v.toLocaleString('en-GB'))).join(' ')}`.replace(/\s+/g, ' ').trim();
    const rows = [income.lines[at], ...[...income.lines[at].sum_of, ...(income.lines[at].minus || [])].map((i) => income.lines[i])].map(printed);
    const args = { lei: TESCO, filing_url: url, period_end: tesco.period_end, period_type: 'annual', currency: 'GBP', scale: 1000000, eps_scale: 0.01, ...structuredClone(tesco.statements), income };
    const save = async (over = {}) => { const r = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'save_statements', arguments: { ...args, ...over } } })).result; return r.isError ? r.content[0].text : r.structuredContent; };
    const again = async () => (await log.listLog({ leis: [TESCO], status: 'read_again' })).filter((r) => r.filing_url === url);

    const before = await watchlistStore.listCompanies();
    const realFetch = global.fetch;
    let up = true;
    global.fetch = async () => { if (!up) throw new Error('down'); return { ok: true, status: 200, headers: new Map([['content-type', 'text/plain']]), arrayBuffer: async () => Uint8Array.from(Buffer.from(`Group income statement\n${rows.join('\n')}\n`)).buffer }; };
    process.env.MCP_ALLOW_WRITES = '1';
    try {
      await watchlistStore.replaceCompanies([...before.filter((c) => c.lei !== TESCO), { lei: TESCO, name: 'Tesco', ticker: 'TSCO', kind: 'company' }]);
      assert.match(await save(), /doesn't add up.*No quote found in the filing bears out: "/s);
      assert.match(await save({ printed: rows.map((r) => r.replace(/\d$/, (d) => (Number(d) + 1) % 10)) }), /doesn't add up/, 'not what the filing says');
      up = false;
      assert.match(await save({ filing_url: `${url}?2`, printed: rows }), /doesn't add up.*couldn't be checked: .*down/s);
      up = true;
      const ok = await save({ printed: rows });
      assert.deepEqual([ok.failed, ok.confirmed.length > 0, ok.saved.period_end], [[], true, '2025-02-22']);
      assert.deepEqual(await again(), []);
      assert.equal((await statementsStore.listStatements([TESCO])).find((r) => r.filing_url === url).grades.income.grade, 1);

      // Saved without the quotes (as the first readings were): back on the list, whatever a plan does, and said what to quote.
      const { row } = require('../lib/reportedStatements').validateStatements({ ...args, income: tesco.statements.income });
      const saved = await statementsStore.saveStatements(TESCO, { ...row, statements: { ...row.statements, income } });
      assert.ok(saved.failed.length && saved.to_quote.includes(income.lines[at].label));
      assert.equal(await log.recordChecks(TESCO), true);
      assert.equal(await log.recordChecks(TESCO), false);
      await log.recordPlan(TESCO, []);
      assert.match((await again())[0].error, /^Income statement: line \d+ .* but its sum_of/);
    } finally {
      global.fetch = realFetch;
      delete process.env.MCP_ALLOW_WRITES;
      await watchlistStore.replaceCompanies(before);
      await pool.query('DELETE FROM reported_statements WHERE lei = $1', [TESCO]);
      await pool.query('DELETE FROM build_log WHERE lei = $1', [TESCO]);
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
