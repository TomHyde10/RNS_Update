// End-to-end check of the /mcp route in server.js: IP allowlist and header
// token (ADR-007), JSON-RPC handshake and tools/list. Doesn't call search_reports, which
// would hit the live NSM API.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_PORT = 48174;
const TOKEN = 'test-mcp-token-0123456789';
const URL_OK = `http://localhost:${TEST_PORT}/mcp`;
// The server sits behind one proxy in production; the rightmost
// X-Forwarded-For entry is the caller. This one is inside Anthropic's range.
const ANTHROPIC_IP = '160.79.106.153';

const rpc = (url, body, headers = {}) => fetch(url, {
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'X-Forwarded-For': ANTHROPIC_IP,
    Authorization: `Bearer ${TOKEN}`,
    ...headers,
  },
  body: JSON.stringify(body),
});
const PING = { jsonrpc: '2.0', id: 1, method: 'ping' };

describe('/mcp', () => {
  let httpServer;

  before(async () => {
    process.env.PORT = String(TEST_PORT);
    process.env.MCP_TOKEN = TOKEN;
    process.env.APP_PASSWORD = 'set-so-we-know-mcp-bypasses-basic-auth';
    delete process.env.DATABASE_URL;
    delete process.env.MCP_ALLOWED_IPS;
    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));
  });

  after(() => new Promise((resolve) => httpServer.close(resolve)));

  it('401s on a wrong or missing token', async () => {
    assert.equal((await rpc(URL_OK, PING, { Authorization: 'Bearer wrong' })).status, 401);
    assert.equal((await rpc(URL_OK, PING, { Authorization: '' })).status, 401);
  });

  it('accepts the token as X-Api-Key too', async () => {
    assert.equal((await rpc(URL_OK, PING, { Authorization: '', 'X-Api-Key': TOKEN })).status, 200);
  });

  it('no longer accepts the token in the URL', async () => {
    const res = await rpc(`http://localhost:${TEST_PORT}/mcp/${TOKEN}`, PING, { Authorization: '' });
    assert.notEqual(res.status, 200);
  });

  it('403s callers outside the allowed IPs, even with the token', async () => {
    assert.equal((await rpc(URL_OK, PING, { 'X-Forwarded-For': '8.8.8.8' })).status, 403);
    // A forged Anthropic address on the left doesn't help: the proxy appends
    // the real one on the right.
    assert.equal((await rpc(URL_OK, PING, { 'X-Forwarded-For': `${ANTHROPIC_IP}, 8.8.8.8` })).status, 403);
  });

  it('MCP_ALLOWED_IPS overrides the ranges; "any" turns the check off', async () => {
    process.env.MCP_ALLOWED_IPS = '8.8.8.0/24';
    try {
      assert.equal((await rpc(URL_OK, PING, { 'X-Forwarded-For': '8.8.8.8' })).status, 200);
      assert.equal((await rpc(URL_OK, PING)).status, 403);
      process.env.MCP_ALLOWED_IPS = 'any';
      assert.equal((await rpc(URL_OK, PING, { 'X-Forwarded-For': '8.8.8.8' })).status, 200);
    } finally {
      delete process.env.MCP_ALLOWED_IPS;
    }
  });

  it('initializes, echoing a supported protocol version', async () => {
    const res = await rpc(URL_OK, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } } });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.result.protocolVersion, '2025-06-18');
    assert.deepEqual(body.result.capabilities, { tools: {} });
  });

  it('accepts notifications with 202', async () => {
    const res = await rpc(URL_OK, { jsonrpc: '2.0', method: 'notifications/initialized' });
    assert.equal(res.status, 202);
  });

  it('lists tools and calls list_companies', async () => {
    const list = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 2, method: 'tools/list' })).json();
    assert.deepEqual(list.result.tools.map((t) => t.name), ['list_companies', 'find_company', 'search_reports', 'get_document', 'get_figures', 'get_prices', 'get_factors', 'get_extraction_plan', 'get_portfolio', 'get_build_log', 'get_statement_grades', 'get_statements']);

    const call = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_companies', arguments: {} } })).json();
    assert.ok(call.result.structuredContent.companies.length > 0);
    const merchants = call.result.structuredContent.companies.find((c) => c.lei === '5299008VJFXCUD2EG312');
    assert.equal(merchants.ticker, 'MRCH');
    assert.equal(merchants.kind, 'trust');
  });

  it('search_reports with kind=company and no companies returns nothing, not the default trusts', async () => {
    const call = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'search_reports', arguments: { kind: 'company' } } })).json();
    assert.deepEqual(call.result.structuredContent.reports, []);
  });

  it('search_reports refuses an unknown ticker before calling NSM', async () => {
    const call = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 4, method: 'tools/call', params: { name: 'search_reports', arguments: { tickers: ['nope'] } } })).json();
    const text = JSON.stringify(call);
    assert.match(text, /Unknown ticker\(s\): NOPE/);
  });

  it('reads one ticker given as a string, and get_extraction_plan with no company is refused, not the first company', async () => {
    const one = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'search_reports', arguments: { tickers: 'nope' } } })).json();
    assert.match(JSON.stringify(one), /Unknown ticker\(s\): NOPE/);
    const plan = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'get_extraction_plan', arguments: {} } })).json();
    assert.match(JSON.stringify(plan), /Give the company's lei or ticker/);
  });

  it('rejects GET with 405', async () => {
    const res = await fetch(URL_OK, { headers: { 'X-Forwarded-For': ANTHROPIC_IP, Authorization: `Bearer ${TOKEN}` } });
    assert.equal(res.status, 405);
  });
});

describe('ipAllowed', () => {
  const { ipAllowed } = require('../lib/mcpServer.js');
  it('matches both Anthropic ranges and IPv4-mapped IPv6', () => {
    assert.ok(ipAllowed('160.79.104.1'));
    assert.ok(ipAllowed('160.79.111.254'));
    assert.ok(ipAllowed('153.61.223.9'));
    assert.ok(ipAllowed('::ffff:160.79.106.153'));
    assert.ok(!ipAllowed('160.79.112.1'));
    assert.ok(!ipAllowed('127.0.0.1'));
    assert.ok(!ipAllowed('unknown'));
    assert.ok(!ipAllowed(''));
  });
  it('handles IPv6 entries and single addresses', () => {
    assert.ok(ipAllowed('2001:db8::5', '2001:db8::/32'));
    assert.ok(ipAllowed('10.0.0.7', '10.0.0.7'));
    assert.ok(!ipAllowed('10.0.0.8', '10.0.0.7, junk'));
  });
});

describe('normaliseTicker', () => {
  const { normaliseTicker } = require('../lib/ticker.js');
  it('upper-cases valid tickers and blanks anything else', () => {
    assert.equal(normaliseTicker(' mrch '), 'MRCH');
    assert.equal(normaliseTicker('BT.A'), 'BT.A');
    assert.equal(normaliseTicker('<script>'), '');
    assert.equal(normaliseTicker('ABCDEFGHIJKLM'), '');
    assert.equal(normaliseTicker(42), '');
  });
});

describe('extractionPlan', () => {
  it('says why a filing opened before has nothing to save, and leaves it out of what is to be read (ADR-069)', async () => {
    const { extractionPlan } = require('../lib/mcpServer.js');
    const noStatements = require('../data/no-statements.json');
    const lei = 'PLANTEST000000000001';
    const day = '2025-08-01T07:00:00Z';
    const item = { lei, company: 'Test Co', headline: 'Half-year Report', type: 'Half-year Financial Report', disclosure_id: 'plan-1', download_link: 'NSM/RNS/plan-1.html', publication_date: day, submitted_date: day };
    const realFetch = global.fetch;
    global.fetch = async () => ({ ok: true, json: async () => ({ hits: { hits: [{ _source: item }] } }) });
    try {
      const before = await extractionPlan(lei);
      assert.equal(before.claude_must_read, 1);
      const { url } = before.filings[0];
      noStatements[url] = 'highlights only';
      const after = await extractionPlan(lei);
      assert.deepEqual([after.claude_must_read, after.no_statements, after.filings[0].status, after.filings[0].note], [0, 1, 'no_statements', 'highlights only']);
      delete noStatements[url];
    } finally {
      global.fetch = realFetch;
    }
  });
});
