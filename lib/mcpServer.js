// Minimal read-only MCP server (Streamable HTTP transport, stateless,
// JSON responses only) so Claude can query this app's watchlist and NSM
// reports as tools. Hand-rolled rather than pulling in
// @modelcontextprotocol/sdk: stateless request/response JSON-RPC with two
// tools is all this needs. server.js mounts it at /mcp (ADR-007).
const crypto = require('crypto');
const net = require('net');
const { fetchReports } = require('./fetchReports');
const watchlistStore = require('./watchlistStore');
const defaultWatchlist = require('../config/watchlist');
const defaultTickers = require('../config/tickers');

// MCP requests reuse a company's cached NSM results for up to an hour and
// only call NSM again once they're older than that.
const MCP_CACHE_MAX_AGE_MS = 60 * 60 * 1000;

const MCP_MAX_DAYS = 5 * 365; // same as fetchReports' MAX_WINDOW_DAYS

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

const TOOLS = [
  {
    name: 'list_companies',
    description: 'List the companies on the RNS Update watchlist (LEI, name, LSE ticker, and kind: trust or company).',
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
        leis: { type: 'array', items: { type: 'string' }, description: 'Company LEIs (20 chars). Omit leis and tickers for the whole watchlist.' },
        tickers: { type: 'array', items: { type: 'string' }, description: 'Watchlist tickers, e.g. "MRCH". Combined with leis.' },
        kind: { type: 'string', enum: ['trust', 'company'], description: 'Only investment trusts or only operating companies. Used when leis and tickers are omitted.' },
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
// A blank ticker falls back to config/tickers.js (ADR-009).
async function listCompanies() {
  const companies = watchlistStore.enabled
    ? (await watchlistStore.listCompanies()).filter((c) => c.enabled)
    : defaultWatchlist;
  return companies.map(({ lei, name, ticker, kind }) => ({ lei, name, ticker: ticker || defaultTickers[lei] || '', kind: kind === 'company' ? 'company' : 'trust' }));
}

// LEIs for the requested leis + tickers; unknown tickers are an error rather
// than silently searching fewer companies than asked.
async function resolveLeis(args) {
  const leis = Array.isArray(args.leis) ? [...args.leis] : [];
  const tickers = Array.isArray(args.tickers) ? args.tickers.map((t) => String(t).trim().toUpperCase()).filter(Boolean) : [];
  if (leis.length === 0 && tickers.length === 0) {
    const kind = args.kind === 'company' || args.kind === 'trust' ? args.kind : null;
    return (await listCompanies()).filter((c) => !kind || c.kind === kind).map((c) => c.lei);
  }
  if (tickers.length) {
    const byTicker = new Map((await listCompanies()).filter((c) => c.ticker).map((c) => [c.ticker.toUpperCase(), c.lei]));
    const unknown = tickers.filter((t) => !byTicker.has(t));
    if (unknown.length) throw new Error(`Unknown ticker(s): ${unknown.join(', ')}. Use list_companies to see watchlist tickers.`);
    leis.push(...tickers.map((t) => byTicker.get(t)));
  }
  return leis;
}

async function callTool(name, args = {}) {
  if (name === 'list_companies') return { companies: await listCompanies() };

  if (name === 'search_reports') {
    const leis = await resolveLeis(args);
    // fetchReports treats no LEIs as "the default watchlist"; here it means none match.
    if (leis.length === 0) return { leis: [], count: 0, reports: [] };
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
// Anthropic's published outbound ranges, which Claude connectors call from
// (platform.claude.com/docs/en/api/ip-addresses). Shared by every Anthropic
// customer, so this only keeps non-Claude callers out; the token is still the
// access control (ADR-007). MCP_ALLOWED_IPS overrides; "any" turns it off.
const ANTHROPIC_OUTBOUND = '160.79.104.0/21,153.61.208.0/20';

function ipAllowed(ip, list = process.env.MCP_ALLOWED_IPS || ANTHROPIC_OUTBOUND) {
  if (list.trim().toLowerCase() === 'any') return true;
  const addr = String(ip || '').replace(/^::ffff:(?=\d+\.\d+\.\d+\.\d+$)/i, '');
  const type = net.isIP(addr);
  if (!type) return false;
  const blocks = new net.BlockList();
  for (const entry of list.split(',').map((e) => e.trim()).filter(Boolean)) {
    const [base, bits] = entry.split('/');
    const family = net.isIP(base) === 6 ? 'ipv6' : 'ipv4';
    if (!net.isIP(base)) continue;
    if (bits === undefined) blocks.addAddress(base, family);
    else blocks.addSubnet(base, Number(bits), family);
  }
  return blocks.check(addr, type === 6 ? 'ipv6' : 'ipv4');
}

// The token travels in a header, never the URL (ADR-007): Authorization:
// Bearer <token>, or X-Api-Key: <token>.
function requestToken(headers) {
  const auth = headers['authorization'] || '';
  const bearer = /^Bearer\s+(.+)$/i.exec(auth);
  if (bearer) return bearer[1].trim();
  return (headers['x-api-key'] || '').trim();
}

function tokenMatches(token) {
  const expected = process.env.MCP_TOKEN;
  if (!expected || !token) return false;
  const a = crypto.createHash('sha256').update(token).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

module.exports = { handleMessage, tokenMatches, ipAllowed, requestToken, ANTHROPIC_OUTBOUND, TOOLS };
