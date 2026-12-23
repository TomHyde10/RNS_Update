// lib/statementsStore.js against a real Postgres (ADR-024). Skipped unless TEST_DATABASE_URL points at
// a disposable database, as figuresStore.test.js.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

if (!TEST_DATABASE_URL) {
  describe('lib/statementsStore.js (Postgres integration)', () => {
    it('is skipped - set TEST_DATABASE_URL to a disposable Postgres database to run this suite', { skip: true }, () => {});
  });
} else {
  process.env.DATABASE_URL = TEST_DATABASE_URL;
  const { Pool } = require('pg');
  const LEI = 'TESTSTATEMENTS000001';
  const URL1 = 'https://data.fca.org.uk/artefacts/NSM/RNS/stmt-1.html';
  const statements = (revenue) => ({ income: { title: 'Income statement', columns: [{ label: 'FY', period_end: '2025-12-31' }], lines: [{ label: 'Revenue', kind: 'line', values: [revenue] }] } });
  const row = (revenue) => ({ filing_url: URL1, period_end: '2025-12-31', period_type: 'annual', source: 'claude', currency: 'GBP', scale: 1000000, statements: statements(revenue), warnings: ['w'] });
  let pool;
  let store;

  describe('lib/statementsStore.js (Postgres integration)', () => {
    before(async () => {
      pool = new Pool({ connectionString: TEST_DATABASE_URL });
      await pool.query('CREATE TABLE IF NOT EXISTS filing_statements (lei TEXT); CREATE TABLE IF NOT EXISTS adjustment_rules (lei TEXT)');
      store = require('../lib/statementsStore');
    });
    after(async () => {
      await pool.query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
      await pool.query('DELETE FROM statement_readings WHERE lei = $1', [LEI]);
      await pool.end();
    });

    const tesco = JSON.parse(zlib.gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'statements.json.gz')))).find((r) => r.lei === '2138002P5RNKC5W2JZ46' && r.period_end === '2025-02-22');
    const reading = (change = () => {}) => { const r = { ...structuredClone(tesco), filing_url: URL1, source: 'claude' }; change(r.statements); return r; };
    const send = (n, r) => store.saveReading(LEI, URL1, n, r);
    const profit = (st) => st.income.lines.find((l) => l.concept === 'ifrs-full:ProfitLoss');
    const state = async () => ((await store.readingStates(LEI)).get(URL1) || {}).status;

    it('saves a report once two readings agree, not before; drops the ADR-018 tables', async () => {
      assert.match((await send(2, reading())).error, /no first reading/);
      assert.deepEqual(await send(1, reading()), { status: 'needs_second_reading' });
      assert.deepEqual([await store.listStatements([LEI]), await store.factorLines([LEI], ['ifrs-full:ProfitLoss']), await state()], [[], [], 'needs_second_reading']);
      assert.match((await send(3, reading())).error, /one reading/);
      assert.equal((await send(2, reading())).status, 'saved');
      const [row, ...more] = await store.listStatements([LEI]);
      assert.deepEqual([row.readings, more.length, await state()], [2, 0, 'done']);
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('filing_statements', 'adjustment_rules')");
      assert.equal(rows[0].n, 0);
    });

    it('two that differ: names the row without a figure, and saves what the third shares with one', async () => {
      const right = profit(tesco.statements).values;
      await send(1, reading((st) => { profit(st).values = [-right[0], ...right.slice(1)]; }));
      const { status, ask } = await send(2, reading());
      assert.deepEqual([status, ask.whole, ask.rows.map((r) => [r.id, r.statement])], ['needs_third_reading', [], [[1, 'income']]]);
      assert.ok(!JSON.stringify(ask).includes(String(Math.abs(right[0]))), 'no figure told');
      assert.match((await send(2, reading())).error, /two readings already/);
      assert.equal((await store.listStatements([LEI])).length, 1, 'the report saved before stays meanwhile');
      assert.deepEqual((await store.readingStates(LEI)).get(URL1).ask, ask);
      assert.match((await send(3, { answers: [] })).error, /rows needs id 1/);
      const { row } = await send(3, { answers: [{ id: 1, values: right }] });
      assert.deepEqual([profit(row.statements).values, await state()], [right, 'done']);
    });

    it('three that differ wait for the owner, who picks one or has it read afresh', async () => {
      const right = profit(tesco.statements).values;
      const off = (n) => right.map((v) => v + n);
      const differ = async () => {
        await send(1, reading((st) => { profit(st).values = off(1); }));
        await send(2, reading((st) => { profit(st).values = off(2); }));
        assert.equal((await send(3, { answers: [{ id: 1, values: right }] })).status, 'needs_owner');
      };
      await differ();
      assert.match((await send(3, { answers: [] })).error, /waits for the owner/);
      const [waiting] = (await store.toSettle()).filter((r) => r.lei === LEI);
      assert.deepEqual(waiting.rows[0].readings.map((r) => r.values), [off(1), off(2), right]);
      assert.equal(await store.settleByOwner(LEI, URL1, {}), false, 'a pick is missing');
      assert.equal(await store.settleByOwner(LEI, URL1, { 1: 3 }), true);
      assert.deepEqual([profit((await store.listStatements([LEI]))[0].statements).values, await state()], [right, 'done']);
      await differ();
      assert.equal(await store.settleByOwner(LEI, URL1, null), true);
      assert.equal(await store.settleByOwner(LEI, URL1, null), false, 'no longer waiting');
      assert.equal(await state(), 'done', 'what was saved still stands');
    });

    it('settles a wrong unit only by the whole report', async () => {
      await send(1, { ...reading(), scale: 1000 });
      assert.deepEqual((await send(2, reading())).ask, { whole: ['scale'], rows: [] });
      assert.match((await send(3, { answers: [] })).error, /send the whole report/);
      assert.equal((await send(3, reading())).row.scale, 1000000);
    });

    it('a report saved after one reading is its first reading, and its figures are kept from the tools until the second (ADR-070)', async () => {
      const { handleMessage } = require('../lib/mcpServer');
      const callTool = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.structuredContent;
      await pool.query('UPDATE reported_statements SET readings = 1 WHERE lei = $1', [LEI]);
      assert.equal(await state(), 'needs_second_reading');
      assert.deepEqual((await store.doubtful([LEI])).map((d) => [d.period_end, d.once, d.disagrees]), [['2025-02-22', true, false]]);
      const [hidden] = (await callTool('get_statements', { leis: [LEI] })).statements;
      assert.deepEqual([hidden.statements, hidden.hidden], [null, 'Waiting for another blind reading.']);
      assert.equal((await send(2, reading())).status, 'saved');
      const [shown] = (await callTool('get_statements', { leis: [LEI] })).statements;
      assert.ok(shown.statements.income);
      assert.deepEqual(await store.doubtful([LEI]), []);
    });

    it('marks both of two reports that disagree, for the scores (ADR-045)', async () => {
      const { handleMessage } = require('../lib/mcpServer');
      const next = reading((st) => { const l = st.income.lines.find((x) => x.concept === 'ifrs-full:ProfitLossBeforeTax'); l.values = l.values.map((v) => -v); });
      Object.assign(next, { filing_url: `${URL1}?next`, period_end: '2026-02-28' });
      for (const n of [1, 2]) await store.saveReading(LEI, next.filing_url, n, next);
      assert.equal(await store.recordChecks(LEI), true);
      assert.equal(await store.recordChecks(LEI), false);
      assert.deepEqual((await store.doubtful([LEI])).map((d) => [d.once, d.disagrees]), [[false, true], [false, true]]);
      const grades = (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_statement_grades', arguments: { leis: [LEI] } } })).result.structuredContent;
      assert.deepEqual([grades.counts, grades.reasons], [{ 1: 4, 2: 2, 3: 0 }, { sign: 2 }]);
      await pool.query('DELETE FROM reported_statements WHERE lei = $1', [LEI]);
    });

    it('loads the readings once, removes what the old reader made, keeps a copy, and leaves Claude\'s own rows alone (ADR-062)', async () => {
      const file = path.join(os.tmpdir(), `readings-${process.pid}.json.gz`);
      const old = 'https://data.fca.org.uk/artefacts/old.zip';
      const other = 'https://data.fca.org.uk/artefacts/other.zip';
      const mine = 'https://data.fca.org.uk/artefacts/mine.zip';
      const { source, ...reading } = { ...row(500), filing_url: old, lei: LEI, warnings: [] };
      fs.writeFileSync(file, zlib.gzipSync(JSON.stringify([reading])));
      await pool.query('DROP TABLE IF EXISTS reported_statements_before_adr062');
      try {
        const put = (r) => pool.query(`INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [LEI, r.filing_url, r.period_end, r.period_type, r.source, r.currency, r.scale, JSON.stringify(r.statements)]);
        await put({ ...row(5), filing_url: old, source: 'esef' });
        await put({ ...row(6), filing_url: other, source: 'esef' });
        await put({ ...row(7), filing_url: mine });
        await assert.rejects(() => store.loadReadings('/no/such/file'));
        assert.deepEqual(await Promise.all([store.loadReadings(file), store.loadReadings(file)]).then((n) => n.sort()), [0, 1], 'once, even when started twice, and after a failure');
        const saved = new Map((await store.listStatements([LEI])).map((r) => [r.filing_url, [r.source, r.statements.income.lines[0].values[0]]]));
        assert.deepEqual([saved.get(old), saved.get(other), saved.get(mine)], [['claude', 500], undefined, ['claude', 7]]);
        const readings = async () => (await pool.query('SELECT filing_url, readings FROM reported_statements WHERE lei = $1 ORDER BY filing_url', [LEI])).rows.map((r) => r.readings);
        assert.deepEqual(await readings(), [1, 2], 'the page readings count as read twice, the other once');
        // A database loaded before that was recorded.
        await pool.query('UPDATE reported_statements SET readings = 1');
        assert.equal(await store.loadReadings(file), 0);
        assert.deepEqual(await readings(), [1, 2]);
        const { rows } = await pool.query("SELECT source, statements #>> '{income,lines,0,values,0}' AS v FROM reported_statements_before_adr062 WHERE filing_url = $1", [old]);
        assert.deepEqual(rows, [{ source: 'esef', v: '5' }]);
      } finally {
        fs.unlinkSync(file);
        await pool.query('DROP TABLE IF EXISTS reported_statements_before_adr062');
      }
    });

    it('adds the later readings once, but no period already saved (ADR-069)', async () => {
      const file = path.join(os.tmpdir(), `more-${process.pid}.json.gz`);
      const url = (name) => `https://data.fca.org.uk/artefacts/${name}.html`;
      const base = { ...row(900), lei: LEI, period_type: 'half-year', warnings: [] };
      const day = '2019-06-30';
      const write = (rows) => fs.writeFileSync(file, zlib.gzipSync(JSON.stringify(rows)));
      write([{ ...base, filing_url: url('late'), period_end: '2019-06-28' }, { ...base, filing_url: url('new'), period_end: '2018-06-30' }]);
      await pool.query("DELETE FROM reported_statements WHERE filing_url LIKE '%.html'");
      try {
        await pool.query(`INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements) VALUES ($1, $2, $3, 'half-year', 'claude', 'GBP', 1, '{}')`, [LEI, url('mine'), day]);
        await assert.rejects(() => store.loadMoreReadings('/no/such/file', 'test'));
        const loads = await Promise.all([store.loadMoreReadings(file, 'test'), store.loadMoreReadings(file, 'test')]);
        assert.deepEqual(loads.sort(), [0, 1], 'once, even when started twice, and after a failure');
        const saved = await store.readingStates(LEI);
        assert.deepEqual([saved.has(url('mine')), saved.has(url('late')), saved.has(url('new'))], [true, false, true]);
        assert.equal(saved.get(url('new')).status, 'needs_second_reading', 'read once so far');
      } finally {
        fs.unlinkSync(file);
        await pool.query("DELETE FROM loaded_readings WHERE name = 'test'");
        await pool.query("DELETE FROM reported_statements WHERE filing_url LIKE '%.html'");
      }
    });

    it('returns nothing for no LEIs', async () => {
      assert.deepEqual(await store.listStatements([]), []);
    });
  });
}
