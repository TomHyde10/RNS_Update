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
      await pool.end();
    });

    it('saves, overwrites on resave and lists newest first; drops the ADR-018 tables', async () => {
      const first = await store.saveStatements(LEI, row(100));
      assert.equal(first.replaced, false);
      assert.equal(first.row.scale, 1000000);
      const second = await store.saveStatements(LEI, row(120));
      assert.equal(second.replaced, true);
      const list = await store.listStatements([LEI]);
      assert.equal(list.length, 1);
      assert.deepEqual(list[0].statements.income.lines[0].values, [120]);
      assert.match(list[0].warnings[0], /^Income statement: looks incomplete/, 'checked when read, whatever was saved with it');
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('filing_statements', 'adjustment_rules')");
      assert.equal(rows[0].n, 0);
    });

    it('lists every saved link once (the plan\'s "done")', async () => {
      await store.saveStatements(LEI, { ...row(1), filing_url: 'https://data.fca.org.uk/artefacts/v1.zip' });
      assert.deepEqual([...await store.savedUrls(LEI)].sort(), [URL1, 'https://data.fca.org.uk/artefacts/v1.zip'].sort());
    });

    it('grades rows across companies (ADR-045)', async () => {
      const { handleMessage } = require('../lib/mcpServer');
      const callTool = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.structuredContent;
      await store.saveStatements(LEI, { ...row(1), filing_url: 'https://data.fca.org.uk/artefacts/v1.zip', warnings: ['Income statement: looks incomplete (only 1 line); check it against the report.'] });
      const all = await callTool('get_statement_grades', { leis: [LEI] });
      assert.deepEqual(all.counts, { 1: 0, 2: 2, 3: 4 }); // one line of income only in both
      assert.deepEqual(all.reasons, { 'not read': 4, incomplete: 2 });
      const two = await callTool('get_statement_grades', { leis: [LEI], grade: 2 });
      assert.deepEqual(two.statements.map((s) => [s.statement, s.reasons]), [['income', ['incomplete']], ['income', ['incomplete']]]);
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
        await store.saveStatements(LEI, { ...row(5), filing_url: old, source: 'esef' });
        await store.saveStatements(LEI, { ...row(6), filing_url: other, source: 'esef' });
        await store.saveStatements(LEI, { ...row(7), filing_url: mine });
        await assert.rejects(() => store.loadReadings('/no/such/file'));
        assert.deepEqual(await Promise.all([store.loadReadings(file), store.loadReadings(file)]).then((n) => n.sort()), [0, 1], 'once, even when started twice, and after a failure');
        const saved = new Map((await store.listStatements([LEI])).map((r) => [r.filing_url, [r.source, r.statements.income.lines[0].values[0]]]));
        assert.deepEqual([saved.get(old), saved.get(other), saved.get(mine)], [['claude', 500], undefined, ['claude', 7]]);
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
        await store.saveStatements(LEI, { ...base, filing_url: url('mine'), period_end: day, source: 'claude' });
        await assert.rejects(() => store.loadMoreReadings('/no/such/file', 'test'));
        const loads = await Promise.all([store.loadMoreReadings(file, 'test'), store.loadMoreReadings(file, 'test')]);
        assert.deepEqual(loads.sort(), [0, 1], 'once, even when started twice, and after a failure');
        const saved = await store.savedUrls(LEI);
        assert.deepEqual([saved.has(url('mine')), saved.has(url('late')), saved.has(url('new'))], [true, false, true]);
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
