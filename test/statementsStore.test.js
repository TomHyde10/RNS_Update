// lib/statementsStore.js against a real Postgres (ADR-024). Skipped unless TEST_DATABASE_URL points at
// a disposable database, as figuresStore.test.js.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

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
      assert.deepEqual(list[0].warnings, ['w']);
      const { rows } = await pool.query("SELECT count(*)::int AS n FROM information_schema.tables WHERE table_name IN ('filing_statements', 'adjustment_rules')");
      assert.equal(rows[0].n, 0);
    });

    it('records the builder version and lists ESEF rows built by an older one (ADR-030)', async () => {
      const esef = (url, version) => ({ ...row(1), filing_url: url, source: 'esef', builder_version: version });
      await store.saveStatements(LEI, esef('https://data.fca.org.uk/artefacts/v1.zip', 1));
      await store.saveStatements(LEI, esef('https://data.fca.org.uk/artefacts/v2.zip', 2));
      const saved = await store.listStatements([LEI]);
      assert.equal(saved.find((r) => r.filing_url.endsWith('v2.zip')).builder_version, 2);
      assert.equal(saved.find((r) => r.filing_url === URL1).builder_version, null, 'read by Claude: no builder');
      const old = (await store.outdated(2)).filter((r) => r.lei === LEI).map((r) => r.filing_url);
      assert.deepEqual(old, ['https://data.fca.org.uk/artefacts/v1.zip']);
      // The plan's "done": every saved link, a filing saved twice listed once.
      const urls = await store.savedUrls(LEI);
      assert.deepEqual([...urls].sort(), [URL1, 'https://data.fca.org.uk/artefacts/v1.zip', 'https://data.fca.org.uk/artefacts/v2.zip'].sort());
    });

    it('grades rows across companies, with failed builds as grade 3 (ADR-045)', async () => {
      const { handleMessage } = require('../lib/mcpServer');
      const callTool = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })).result.structuredContent;
      const log = require('../lib/buildLogStore');
      const failedUrl = 'https://data.fca.org.uk/artefacts/failed.zip';
      await store.saveStatements(LEI, { ...row(1), filing_url: 'https://data.fca.org.uk/artefacts/v6.zip', source: 'esef', builder_version: 6, warnings: ['Income statement: looks incomplete (only 1 line); check it against the report.'] });
      await log.listLog({ leis: [LEI] }); // makes the table
      await pool.query("INSERT INTO build_log (lei, filing_url, kind, status, error) VALUES ($1, $2, 'annual', 'failed', 'too large')", [LEI, failedUrl]);
      try {
        const all = await callTool('get_statement_grades', { leis: [LEI] });
        // One Claude row (income only), two from old readers, the v6 one and the failure.
        assert.deepEqual(all.counts, { 1: 1, 2: 1, 3: 7, ungraded: 6 });
        assert.deepEqual(all.reasons, { 'not read': 7, incomplete: 1 });
        const two = await callTool('get_statement_grades', { leis: [LEI], grade: 2 });
        assert.deepEqual(two.statements.map((s) => [s.statement, s.reasons]), [['income', ['incomplete']]]);
        assert.ok(all.statements.some((s) => s.filing_url === failedUrl && s.statement === 'all three' && s.details[0] === 'too large'));
      } finally {
        await pool.query('DELETE FROM build_log WHERE lei = $1', [LEI]);
      }
    });

    it('returns nothing for no LEIs', async () => {
      assert.deepEqual(await store.listStatements([]), []);
    });
  });
}
