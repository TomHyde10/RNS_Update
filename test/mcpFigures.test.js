// MCP key-figure tools (ADR-012), called through handleMessage with a fake FCA.
// The save/read round trip runs only with TEST_DATABASE_URL (a disposable database).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
else delete process.env.DATABASE_URL;
const { handleMessage } = require('../lib/mcpServer');

const MRCH = '5299008VJFXCUD2EG312'; // a default trust
const URL_OK = 'https://data.fca.org.uk/artefacts/NSM/RNS/key-figures-test.html';
let id = 0;
async function call(name, args) {
  const res = await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
  return res.result;
}
const toolNames = async () => (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/list' })).result.tools.map((t) => t.name);

describe('MCP key figures (ADR-012)', () => {
  const realFetch = global.fetch;
  let fetched = [];
  let savedWatchlist = null;
  before(async () => {
    if (TEST_DATABASE_URL) {
      const watchlistStore = require('../lib/watchlistStore');
      savedWatchlist = await watchlistStore.listCompanies();
      await watchlistStore.replaceCompanies([...savedWatchlist.filter((c) => c.lei !== MRCH), { lei: MRCH, name: 'Merchants Trust', ticker: 'MRCH', kind: 'trust' }]);
    }
    const page = fs.readFileSync(path.join(__dirname, 'fixtures', 'shell-dividend.html'));
    global.fetch = async (url, opts) => {
      fetched.push([url, opts && opts.redirect]);
      if (url.endsWith('moved.html')) return { ok: false, status: 302, headers: new Map([['content-type', 'text/html']]) };
      if (url.endsWith('report.pdf') || url.endsWith('binary.html')) return { ok: true, status: 200, headers: new Map([['content-type', 'application/pdf']]), arrayBuffer: async () => new ArrayBuffer(4) };
      return { ok: true, status: 200, headers: new Map([['content-type', 'text/html;charset=UTF-8']]), arrayBuffer: async () => page.buffer.slice(page.byteOffset, page.byteOffset + page.length) };
    };
  });
  after(async () => {
    global.fetch = realFetch;
    delete process.env.MCP_ALLOW_WRITES;
    if (savedWatchlist) await require('../lib/watchlistStore').replaceCompanies(savedWatchlist);
  });

  it('get_document returns FCA filing text and refuses anything else', async () => {
    const ok = await call('get_document', { url: 'https://data.fca.org.uk/artefacts/NSM/GNW/doc.html' });
    assert.equal(ok.isError, undefined);
    assert.match(ok.structuredContent.text, /US\$0\.3906 per ordinary share/);
    assert.deepEqual(fetched[0], ['https://data.fca.org.uk/artefacts/NSM/GNW/doc.html', 'manual']);

    fetched = [];
    assert.match((await call('get_document', { url: 'https://example.com/x.html' })).content[0].text, /Only FCA filing links/);
    assert.match((await call('get_document', { url: 'https://data.fca.org.uk/artefacts/NSM/x/moved.html' })).content[0].text, /redirected/);
    assert.match((await call('get_document', { url: 'https://data.fca.org.uk/artefacts/NSM/x/report.pdf' })).content[0].text, /PDF/);
    assert.match((await call('get_document', { url: 'https://data.fca.org.uk/artefacts/NSM/x/binary.html' })).content[0].text, /PDF/);
    assert.ok(fetched.every(([u]) => u.startsWith('https://data.fca.org.uk/')), 'never fetched another host');
  });

  it('save_figures is hidden and refused unless MCP_ALLOW_WRITES=1', async () => {
    delete process.env.MCP_ALLOW_WRITES;
    assert.ok(!(await toolNames()).includes('save_figures'));
    assert.ok((await toolNames()).includes('get_figures'));
    const res = await call('save_figures', { lei: MRCH });
    assert.equal(res.isError, true);
    assert.match(res.content[0].text, /switched off/);
    process.env.MCP_ALLOW_WRITES = '1';
    assert.ok((await toolNames()).includes('save_figures'));
    for (const v of [' true ', 'ON', 'yes']) {
      process.env.MCP_ALLOW_WRITES = v;
      assert.ok((await toolNames()).includes('save_figures'), v);
    }
    process.env.MCP_ALLOW_WRITES = '0';
    assert.ok(!(await toolNames()).includes('save_figures'));
  });

  it('save_figures checks the watchlist and validates before storing', async () => {
    process.env.MCP_ALLOW_WRITES = '1';
    const base = { lei: MRCH, filing_url: URL_OK, period_end: '2025-07-31', period_type: 'half-year' };
    assert.match((await call('save_figures', { ...base, lei: 'AAAAAAAAAAAAAAAAAAAA', figures: { nav_per_share: { value: 1, unit: 'p' } } })).content[0].text, /not on the watchlist/);
    assert.match((await call('save_figures', { ...base, figures: { revenue: { value: 1, unit: '£m' } } })).content[0].text, /Unknown figure "revenue" for a trust/);
  });

  it('without a database, figures tools say so', { skip: Boolean(TEST_DATABASE_URL) }, async () => {
    process.env.MCP_ALLOW_WRITES = '1';
    const res = await call('save_figures', { lei: MRCH, filing_url: URL_OK, period_end: '2025-07-31', period_type: 'half-year', figures: { nav_per_share: { value: 1, unit: 'p' } } });
    assert.match(res.content[0].text, /need the database/);
    assert.match((await call('get_figures', {})).content[0].text, /need the database/);
  });

  it('saves and reads back through MCP', { skip: !TEST_DATABASE_URL }, async () => {
    const { Pool } = require('pg');
    const pool = new Pool({ connectionString: TEST_DATABASE_URL });
    try {
      process.env.MCP_ALLOW_WRITES = '1';
      const base = { lei: MRCH, filing_url: URL_OK, period_end: '2025-07-31', period_type: 'half-year' };
      const first = await call('save_figures', { ...base, figures: { nav_per_share: { value: 560.2, unit: 'p' } } });
      assert.equal(first.structuredContent.replaced, false);
      const again = await call('save_figures', { ...base, figures: [{ id: 'nav_per_share', value: 561, unit: 'p' }], extras: [{ name: 'Net assets', value: 830, unit: 'GBPm' }] });
      assert.equal(again.structuredContent.replaced, true);
      const read = (await call('get_figures', { tickers: ['MRCH'] })).structuredContent;
      assert.equal(read.saving_enabled, true);
      assert.equal(read.count, 1);
      assert.equal(read.figures[0].figures.nav_per_share.value, 561);
      assert.deepEqual(read.figures[0].extras, [{ name: 'Net assets', value: 830, unit: '£m' }]);
      assert.equal(read.figures[0].name, 'Merchants Trust');
      assert.equal((await call('get_figures', { tickers: ['MRCH'], include_history: true })).structuredContent.count, 2);
    } finally {
      await pool.query('DELETE FROM filing_figures WHERE filing_url = $1', [URL_OK]);
      await pool.end();
    }
  });
});
