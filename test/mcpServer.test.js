// End-to-end check of the /mcp/<token> route in server.js: auth gate,
// JSON-RPC handshake and tools/list. Doesn't call search_reports, which
// would hit the live NSM API.
const { describe, it, before, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_PORT = 48174;
const TOKEN = 'test-mcp-token-0123456789';
const URL_OK = `http://localhost:${TEST_PORT}/mcp/${TOKEN}`;

const rpc = (url, body) => fetch(url, {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
  body: JSON.stringify(body),
});

describe('/mcp', () => {
  let httpServer;

  before(async () => {
    process.env.PORT = String(TEST_PORT);
    process.env.MCP_TOKEN = TOKEN;
    process.env.APP_PASSWORD = 'set-so-we-know-mcp-bypasses-basic-auth';
    delete process.env.DATABASE_URL;
    httpServer = require('../server.js').server;
    if (!httpServer.listening) await new Promise((r) => httpServer.once('listening', r));
  });

  after(() => new Promise((resolve) => httpServer.close(resolve)));

  it('404s on a wrong token', async () => {
    const res = await rpc(`http://localhost:${TEST_PORT}/mcp/wrong`, { jsonrpc: '2.0', id: 1, method: 'ping' });
    assert.equal(res.status, 404);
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
    assert.deepEqual(list.result.tools.map((t) => t.name), ['list_companies', 'search_reports']);

    const call = await (await rpc(URL_OK, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'list_companies', arguments: {} } })).json();
    assert.ok(call.result.structuredContent.companies.length > 0);
  });

  it('rejects GET with 405', async () => {
    assert.equal((await fetch(URL_OK)).status, 405);
  });
});
