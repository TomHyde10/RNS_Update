// MCP find_company / add_company (ADR-025), with a fake NSM register.
// The add round trip runs only with TEST_DATABASE_URL (a disposable database).
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
else delete process.env.DATABASE_URL;
const { handleMessage } = require('../lib/mcpServer');

const TSCO = '2138002P5RNKC5W2JZ46';
let id = 0;
const call = async (name, args) => (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } })).result;
const toolNames = async () => (await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/list' })).result.tools.map((t) => t.name);

describe('MCP find_company / add_company (ADR-025)', () => {
  const realFetch = global.fetch;
  const asked = [];
  before(() => {
    global.fetch = async (url, opts) => {
      const value = JSON.parse(opts.body).criteriaObj.criteria[0].value;
      asked.push(value);
      const hits = value[1] === TSCO || /tesco/i.test(value[0])
        ? [{ _source: { lei: TSCO, company: 'TESCO PLC', type: 'Annual Financial Report', submitted_date: '2026-05-01' } }]
        : [];
      return { ok: true, status: 200, json: async () => ({ hits: { hits } }) };
    };
  });
  after(async () => {
    global.fetch = realFetch;
    delete process.env.MCP_ALLOW_WRITES;
    if (TEST_DATABASE_URL) {
      const { Pool } = require('pg');
      const pool = new Pool({ connectionString: TEST_DATABASE_URL });
      await pool.query('DELETE FROM watchlist_companies WHERE lei = $1', [TSCO]);
      await pool.query('DELETE FROM nsm_filings WHERE lei = $1', [TSCO]);
      await pool.query('DELETE FROM nsm_refresh WHERE lei = $1', [TSCO]);
      await pool.end();
    }
  });

  it('find_company searches by name, or by LEI in the register\'s LEI slot', async () => {
    const byName = (await call('find_company', { query: 'Tesco' })).structuredContent;
    assert.equal(byName.companies[0].lei, TSCO);
    assert.deepEqual(asked.at(-1).slice(0, 2), ['Tesco', '']);
    const byLei = (await call('find_company', { query: TSCO.toLowerCase() })).structuredContent;
    assert.equal(byLei.companies[0].name, 'TESCO PLC');
    assert.equal(byLei.companies[0].listed, true);
    assert.deepEqual(asked.at(-1).slice(0, 2), ['', TSCO]);
    assert.match((await call('find_company', { query: 'ab' })).content[0].text, /3 to 60/);
  });

  it('add_company is hidden and refused unless MCP_ALLOW_WRITES=1', async () => {
    delete process.env.MCP_ALLOW_WRITES;
    assert.ok(!(await toolNames()).includes('add_company'));
    assert.ok((await toolNames()).includes('find_company'));
    assert.match((await call('add_company', { lei: TSCO, kind: 'company' })).content[0].text, /switched off/);
  });

  it('without a database, add_company says so', { skip: Boolean(TEST_DATABASE_URL) }, async () => {
    process.env.MCP_ALLOW_WRITES = '1';
    assert.match((await call('add_company', { lei: TSCO, kind: 'company' })).content[0].text, /needs the database/);
  });

  it('add_company validates, checks the NSM, and adds once', { skip: !TEST_DATABASE_URL }, async () => {
    process.env.MCP_ALLOW_WRITES = '1';
    assert.match((await call('add_company', { lei: 'short', kind: 'company' })).content[0].text, /20 letters/);
    assert.match((await call('add_company', { lei: TSCO, kind: 'fund' })).content[0].text, /trust or company/);
    assert.match((await call('add_company', { lei: TSCO, kind: 'company', ticker: 'BAD TICKER!' })).content[0].text, /ticker/);
    assert.match((await call('add_company', { lei: 'AAAAAAAAAAAAAAAAAAAA', kind: 'company' })).content[0].text, /no filings on the NSM/);
    const first = (await call('add_company', { lei: TSCO, kind: 'company', ticker: 'tsco' })).structuredContent;
    assert.equal(first.added, true);
    assert.deepEqual(first.company, { lei: TSCO, name: 'TESCO PLC', enabled: true, group: '', ticker: 'TSCO', kind: 'company', sector: '', starred: false });
    const again = (await call('add_company', { lei: TSCO, kind: 'trust' })).structuredContent;
    assert.equal(again.added, false);
    assert.equal(again.company.kind, 'company');
  });
});
