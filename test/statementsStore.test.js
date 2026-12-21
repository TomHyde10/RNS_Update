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

    it('returns nothing for no LEIs', async () => {
      assert.deepEqual(await store.listStatements([]), []);
    });
  });
}
