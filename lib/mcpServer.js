// Minimal read-only MCP server (Streamable HTTP transport, stateless,
// JSON responses only) so Claude can query this app's watchlist and NSM
// reports as tools. Hand-rolled rather than pulling in
// @modelcontextprotocol/sdk: stateless request/response JSON-RPC with two
// tools is all this needs. server.js mounts it at /mcp/<MCP_TOKEN>.
const crypto = require('crypto');
const { fetchReports } = require('./fetchReports');
const watchlistStore = require('./watchlistStore');
const defaultWatchlist = require('../config/watchlist');

// MCP requests reuse a company's cached NSM results for up to an hour and
// only call NSM again once they're older than that.
const MCP_CACHE_MAX_AGE_MS = 60 * 60 * 1000;

// MCP can look further back than the web app's 365-day limit.
const MCP_MAX_DAYS = 5 * 365;

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'list_companies',
    description: 'List the companies on the RNS Update watchlist (LEI and name).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'search_reports',
    description:
      'Search UK regulatory disclosures from the FCA National Storage Mechanism for watchlist companies. ' +
      'Defaults to the whole watchlist, the last 7 days, and Half-year/Annual Financial Reports. ' +
      'Results come from a cache refreshed from NSM when older than an hour.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' }, description: 'Company LEIs (20 chars). Omit for the whole watchlist.' },
        days: { type: 'integer', minimum: 1, maximum: MCP_MAX_DAYS, description: 'Look-back window in days (default 7, up to 5 years).' },
        categories: { type: 'array', items: { type: 'string' }, description: 'Exact NSM report types, e.g. "Dividend Declaration". NAV announcements are excluded. Default: Half-year and Annual Financial Report.' },
        keyword: { type: 'string', description: 'Also include any filing whose headline or type contains this text, regardless of category.' },
        all_types: { type: 'boolean', description: 'Return every filing in the window, ignoring categories and keyword.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
];

// The real, editable watchlist when there's a database, otherwise the
// hardcoded defaults - same split as /api/companies vs /api/watchlist.
async function listCompanies() {
  if (!watchlistStore.enabled) return defaultWatchlist.map(({ lei, name }) => ({ lei, name }));
  const companies = await watchlistStore.listCompanies();
  return companies.filter((c) => c.enabled).map(({ lei, name }) => ({ lei, name }));
}

async function callTool(name, args = {}) {
  if (name === 'list_companies') return { companies: await listCompanies() };

  if (name === 'search_reports') {
    const leis = Array.isArray(args.leis) && args.leis.length ? args.leis : (await listCompanies()).map((c) => c.lei);
    const { status, body } = await fetchReports({ leis, days: args.days, categories: args.categories, keyword: args.keyword, maxAgeMs: MCP_CACHE_MAX_AGE_MS, maxDays: MCP_MAX_DAYS });
    if (status !== 200) throw new Error(body.error || `NSM search failed (${status})`);
    const { scannedItems, reports, ...rest } = body;
    return args.all_types
      ? { ...rest, count: scannedItems.length, reports: scannedItems }
      : { ...rest, reports };
  }

  throw new Error(`Unknown tool: ${name}`);
}

// Returns the JSON-RPC response for one message, or null for a notification
// (no id), which the transport answers with 202 and no body.
async function handleMessage(msg) {
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return { jsonrpc: '2.0', id: msg && msg.id != null ? msg.id : null, error: { code: -32600, message: 'Invalid Request' } };
  }
  if (msg.id === undefined) return null;
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });

  switch (msg.method) {
    case 'initialize': {
      const requested = msg.params && msg.params.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'rns-update', version: '1.0.0' },
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: TOOLS });
    case 'tools/call': {
      const { name, arguments: args } = msg.params || {};
      try {
        const data = await callTool(name, args);
        return reply({ content: [{ type: 'text', text: JSON.stringify(data) }], structuredContent: data });
      } catch (err) {
        // Tool failures go back to the model as a result, per the MCP spec,
        // so it can see what went wrong rather than a protocol error.
        return reply({ content: [{ type: 'text', text: String(err.message || err) }], isError: true });
      }
    }
    default:
      return { jsonrpc: '2.0', id: msg.id, error: { code: -32601, message: `Method not found: ${msg.method}` } };
  }
}

// Constant-time check of the path token against MCP_TOKEN. MCP is off
// (returns false) unless MCP_TOKEN is set.
// shortcut: the token lives in the URL (claude.ai custom connectors can't
// send custom headers), so it can appear in hosting request logs; move to
// OAuth if that matters.
function tokenMatches(token) {
  const expected = process.env.MCP_TOKEN;
  if (!expected || !token) return false;
  const a = crypto.createHash('sha256').update(token).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { handleMessage, tokenMatches, TOOLS };
