// Minimal read-only MCP server (Streamable HTTP transport, stateless,
// JSON responses only) so Claude can query this app's watchlist and NSM
// reports as tools. Hand-rolled rather than pulling in
// @modelcontextprotocol/sdk: stateless request/response JSON-RPC with two
// tools is all this needs. server.js mounts it at /mcp (ADR-007).
const crypto = require('crypto');
const net = require('net');
const { fetchReports } = require('./fetchReports');
const watchlistStore = require('./watchlistStore');
const figuresStore = require('./figuresStore');
const { CORE_FIGURES, UNIT_CODES, PERIOD_TYPES, validateFigures, fetchDocument } = require('./figures');
const statementsStore = require('./statementsStore');
const { attachValuation } = require('./prices');
const { LINE_IDS, ADDABLE_LINES, CURRENCIES, PERIOD_TYPES: STATEMENT_PERIODS, validateStatements, validateRules, bridge, mergeEsef } = require('./statements');
const { isEsefUrl, readEsef } = require('./esef');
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
  {
    name: 'get_document',
    description: 'Read one filing as plain text, by its url from search_reports (FCA links only): HTML announcements and PDFs. ' +
      'PDF text keeps one line per printed line, table columns separated by tabs, and [page N] markers. ' +
      'Long documents come 200,000 characters at a time: when truncated is true, call again with offset = next_offset, ' +
      'or pass find (e.g. "Group income statement") to start at its first match. ' +
      'An ESEF annual report (a .zip url) is returned instead as the statement lines read from its XBRL tags (see save_statements).',
    inputSchema: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'A filing url from search_reports.' },
        offset: { type: 'integer', minimum: 0, description: 'Character offset to read from (next_offset of the previous call). Default 0.' },
        find: { type: 'string', description: 'Start at the first case-insensitive match of this text at or after offset.' },
      },
      required: ['url'],
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_figures',
    description: 'Key figures previously saved with save_figures, newest period first, each with the filing it came from.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        tickers: { type: 'array', items: { type: 'string' } },
        kind: { type: 'string', enum: ['trust', 'company'], description: 'Used when leis and tickers are omitted.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_statements',
    description: 'Financial statements previously saved with save_statements (operating companies), newest period first: reported lines, the company\'s one-off adjustments, ' +
      'and for each period a bridge the app works out: reported -> company adjusted -> self adjusted (after the user\'s own rules, see save_adjustment_rules) ' +
      'for EBITDA, operating profit, profit before tax, profit after tax, profit to owners and basic EPS, plus check = company\'s stated adjusted figure minus company adjusted ' +
      '(non-zero means a missing or mis-signed adjustment). Also returns each company\'s rules, and for each period ratios the app works out ' +
      '(margins, returns, liquidity, leverage, coverage; fractions, so 0.046 is 4.6%; basis annual, ltm for a half-year with the last twelve months, or null): ' +
      'quote them rather than recalculating. Each period also has valuation at its period-end share price (Yahoo Finance; market cap and EV in millions, ' +
      'multiples as plain numbers, dividend_yield a fraction), and current_valuation gives each company\'s latest period at the latest end-of-day close.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        tickers: { type: 'array', items: { type: 'string' } },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'save_statements',
    description:
      'Store one period of an operating company\'s financial statements and its one-off adjustments, so the app can bridge reported to adjusted figures. ' +
      'Saving again for the same filing overwrites it. ' +
      'Annual: pass the ESEF .zip url from search_reports (Annual Financial Report); the server reads the lines from its XBRL tags itself and ' +
      'your lines only fill ids the tags did not give, or replace lines marked approx (a wider tag, e.g. PP&E including right-of-use assets) when you have the exact figure. Half-year: pass the results announcement url and give the lines yourself. ' +
      `Line ids: ${LINE_IDS.join(', ')}. Amounts in millions of the currency; eps_basic and eps_diluted in pence or cents; weighted_shares and shares_outstanding (shares in issue at the period end, excluding treasury shares, from the share capital note) in millions. ` +
      'Costs, finance_costs, tax, capex, dividends_paid, depreciation_amortisation, impairment and share_based_payments are positive numbers; profits and cash flows keep their sign. ' +
      'stated_* are the company\'s own adjusted figures as it reports them (adjusted EBITDA, operating profit, profit before tax, profit after tax, basic EPS); save them when given, they check the bridge. ' +
      'adjustments are the one-off items the company excludes from its adjusted/underlying profit (from its alternative performance measures reconciliation): ' +
      'amount is the pre-tax amount added back to reported profit (a one-off charge is positive, a one-off gain negative), tax_effect the tax on it, so that normalised profit after tax = reported + amount - tax_effect ' +
      '(a charge that earned a tax credit has a positive tax_effect), below_operating_profit true for items in finance costs, associates or discontinued operations, ' +
      'in_depreciation true for items inside depreciation and amortisation (e.g. amortisation of acquired intangibles), so EBITDA does not count them twice. ' +
      'Name items the same way every period (e.g. always "Amortisation of acquired intangibles"): the user\'s rules find them by name. ' +
      'Do not save adjusted figures you calculated; the app works them out.',
    inputSchema: {
      type: 'object',
      properties: {
        lei: { type: 'string', description: 'A watchlist LEI of kind company.' },
        filing_url: { type: 'string', description: 'The filing url from search_reports.' },
        period_end: { type: 'string', description: 'Last day of the reporting period, YYYY-MM-DD.' },
        period_type: { type: 'string', enum: STATEMENT_PERIODS },
        currency: { type: 'string', enum: CURRENCIES, description: 'Reporting currency. Required unless filing_url is an ESEF zip.' },
        lines: {
          type: 'array',
          description: 'Statement lines, e.g. [{ "id": "revenue", "value": 73712 }].',
          items: { type: 'object', properties: { id: { type: 'string' }, value: { type: 'number' } }, required: ['id', 'value'] },
        },
        adjustments: {
          type: 'array',
          description: 'One-off items, e.g. [{ "name": "Restructuring costs", "amount": 120, "tax_effect": 30, "below_operating_profit": false }].',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, amount: { type: 'number' }, tax_effect: { type: 'number' }, below_operating_profit: { type: 'boolean' }, in_depreciation: { type: 'boolean' } },
            required: ['name', 'amount'],
          },
        },
      },
      required: ['lei', 'filing_url', 'period_end', 'period_type'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'save_adjustment_rules',
    description:
      'Replace the user\'s own adjustment rules for one operating company; they apply to every saved period of it and give the "self adjusted" step of the bridge. ' +
      'Send the whole list each time (get_statements returns the current one); an empty list removes them. Two types: ' +
      '"reverse" undoes one of the company\'s adjustments by its name (case-insensitive), treating it as an ordinary cost or gain; its tax_effect comes off too, ' +
      'or amount x tax_rate percent when the company gave its tax as a separate item. ' +
      `"add" adjusts by a statement line each period: line is one of ${ADDABLE_LINES.join(', ')}, sign 1 adds the line back (default) and -1 deducts it, ` +
      'taxed at tax_rate percent; set below_operating_profit and in_depreciation as for company adjustments. ' +
      'Warn the user before adding back a line the company already adjusts for (e.g. impairment), which would count it twice. Only save rules the user asked for.',
    inputSchema: {
      type: 'object',
      properties: {
        lei: { type: 'string', description: 'A watchlist LEI of kind company.' },
        rules: {
          type: 'array',
          description: 'e.g. [{ "type": "reverse", "item": "Amortisation of acquired intangibles", "tax_rate": 25 }, { "type": "add", "line": "share_based_payments", "tax_rate": 25 }].',
          items: {
            type: 'object',
            properties: {
              type: { type: 'string', enum: ['reverse', 'add'] }, item: { type: 'string' }, line: { type: 'string', enum: ADDABLE_LINES }, name: { type: 'string' },
              sign: { type: 'integer', enum: [1, -1] }, tax_rate: { type: 'number' }, below_operating_profit: { type: 'boolean' }, in_depreciation: { type: 'boolean' },
            },
            required: ['type'],
          },
        },
      },
      required: ['lei', 'rules'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    // Kept plain (ASCII text, flat lists, no nested open-ended objects) so every MCP client accepts it.
    name: 'save_figures',
    description:
      'Store key figures extracted from one filing. Saving again for the same filing overwrites its values. ' +
      `Core figure ids for trusts: ${CORE_FIGURES.trust.join(', ')}. For companies: ${CORE_FIGURES.company.join(', ')}. ` +
      'Trust ids: dividend_per_share = dividends declared for the period; revenue_return_per_share = revenue earnings per share for the period; ' +
      'revenue_reserve_per_share = revenue reserve per share at period end; borrowings = total borrowings at period end (GBPm); ' +
      'shares_bought_back = cost of shares bought back in the period (GBPm); benchmark_total_return = the benchmark return for the period. ' +
      'Dividend cover is calculated by the app, do not save it. ' +
      `Anything else goes in extras (at most 20). Units: ${Object.keys(UNIT_CODES).join(', ')} ` +
      '(pct = percent; p and c = pence and cents per share; GBP/USD/EUR = pounds, dollars, euros per share; GBPm/USDm/EURm = millions). ' +
      'Percentages as plain numbers (6.1 for 6.1 percent). A discount is negative and a premium positive.',
    inputSchema: {
      type: 'object',
      properties: {
        lei: { type: 'string', description: 'A watchlist LEI.' },
        filing_url: { type: 'string', description: 'The filing url from search_reports.' },
        period_end: { type: 'string', description: 'Last day of the reporting period, YYYY-MM-DD.' },
        period_type: { type: 'string', enum: PERIOD_TYPES },
        figures: {
          type: 'array',
          description: 'Core figures, e.g. [{ "id": "nav_per_share", "value": 561.2, "unit": "p" }].',
          items: {
            type: 'object',
            properties: { id: { type: 'string' }, value: { type: 'number' }, unit: { type: 'string' } },
            required: ['id', 'value', 'unit'],
          },
        },
        extras: {
          type: 'array',
          description: 'Other figures, e.g. [{ "name": "Net assets", "value": 830, "unit": "GBPm" }].',
          items: {
            type: 'object',
            properties: { name: { type: 'string' }, value: { type: 'number' }, unit: { type: 'string' } },
            required: ['name', 'value', 'unit'],
          },
        },
      },
      required: ['lei', 'filing_url', 'period_end', 'period_type'],
    },
    annotations: { readOnlyHint: false },
  },
];

// save_figures is the only write; it is offered only when this is set (ADR-012).
function writesAllowed() {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env.MCP_ALLOW_WRITES || '').trim().toLowerCase());
}

const NO_DATABASE = 'Key figures need the database (DATABASE_URL).';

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

// A watchlist LEI of kind company, or throws. Paused companies count: they're still on the watchlist.
async function companyLei(value) {
  const lei = String(value || '').trim().toUpperCase();
  const all = watchlistStore.enabled ? await watchlistStore.listCompanies() : defaultWatchlist;
  const company = all.find((c) => c.lei === lei);
  if (!company) throw new Error(`${lei || 'That LEI'} is not on the watchlist. Use list_companies.`);
  if (company.kind !== 'company') throw new Error('Statements are for operating companies; use save_figures for trusts.');
  return lei;
}

async function callTool(name, args = {}) {
  if (name === 'list_companies') return { companies: await listCompanies() };

  if (name === 'get_document') return isEsefUrl(args.url) ? readEsef(args.url) : fetchDocument(args.url, args.offset, args.find);

  if (name === 'get_statements') {
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    const leis = await resolveLeis({ ...args, kind: 'company' });
    const byLei = new Map((await listCompanies()).map((c) => [c.lei, c]));
    const { rules, statements } = await statementsStore.listWithBridge(leis, bridge);
    const current = await attachValuation(statements, [...byLei.values()]);
    return {
      saving_enabled: writesAllowed(),
      count: statements.length,
      rules,
      current_valuation: current,
      statements: statements.map((r) => ({ ...r, name: (byLei.get(r.lei) || {}).name || '', ticker: (byLei.get(r.lei) || {}).ticker || '' })),
    };
  }

  if (name === 'save_adjustment_rules') {
    if (!writesAllowed()) throw new Error('Saving is switched off on this server (MCP_ALLOW_WRITES).');
    const lei = await companyLei(args.lei);
    const { rules, error } = validateRules(args.rules);
    if (error) throw new Error(error);
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    return { lei, rules: await statementsStore.saveRules(lei, rules) };
  }

  if (name === 'save_statements') {
    if (!writesAllowed()) throw new Error('Saving is switched off on this server (MCP_ALLOW_WRITES).');
    const lei = await companyLei(args.lei);
    const { row, error } = validateStatements(args);
    if (error) throw new Error(error);
    row.warnings = [];
    if (isEsefUrl(row.filing_url)) {
      const esef = await readEsef(row.filing_url);
      if (esef.period_end !== row.period_end) throw new Error(`This ESEF report is for the period ending ${esef.period_end}, not ${row.period_end}.`);
      if (!CURRENCIES.includes(esef.currency)) throw new Error(`This report is in ${esef.currency || 'an unknown currency'}; only ${CURRENCIES.join(', ')} are supported.`);
      mergeEsef(row, esef);
    } else if (!row.currency) {
      throw new Error('currency is required unless filing_url is an ESEF zip.');
    }
    if (!Object.keys(row.lines).length) throw new Error('Give at least one statement line.');
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    const saved = await statementsStore.saveStatements(lei, row);
    const rules = (await statementsStore.listRules([lei]))[lei] || [];
    return { saved: saved.row, replaced: saved.replaced, bridge: bridge(saved.row, rules), missing_lines: LINE_IDS.filter((id) => !saved.row.lines[id]) };
  }

  if (name === 'get_figures') {
    if (!figuresStore.enabled) throw new Error(NO_DATABASE);
    const leis = await resolveLeis(args);
    const byLei = new Map((await listCompanies()).map((c) => [c.lei, c]));
    const rows = await figuresStore.listFigures(leis);
    return {
      saving_enabled: writesAllowed(), // whether this server offers save_figures
      count: rows.length,
      figures: rows.map(({ id, ...r }) => {
        const c = byLei.get(r.lei) || {};
        return { ...r, name: c.name || '', ticker: c.ticker || '', kind: c.kind || 'trust' };
      }),
    };
  }

  if (name === 'save_figures') {
    if (!writesAllowed()) throw new Error('Saving figures is switched off on this server (MCP_ALLOW_WRITES).');
    const lei = String(args.lei || '').trim().toUpperCase();
    // Paused companies count: they're still on the watchlist.
    const all = watchlistStore.enabled ? await watchlistStore.listCompanies() : defaultWatchlist;
    const company = all.find((c) => c.lei === lei);
    if (!company) throw new Error(`${lei || 'That LEI'} is not on the watchlist. Use list_companies.`);
    const { row, error } = validateFigures(args, company.kind);
    if (error) throw new Error(error);
    if (!figuresStore.enabled) throw new Error(NO_DATABASE);
    const saved = await figuresStore.saveFigures(lei, row);
    const { id, ...stored } = saved.row;
    return { saved: stored, replaced: saved.replaced };
  }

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
    {
      const tools = TOOLS.filter((t) => !t.name.startsWith('save_') || writesAllowed());
      // Lets the Northflank log show what a client was offered (no secrets in it).
      console.log(`MCP tools/list: ${tools.map((t) => t.name).join(', ')}`);
      return reply({ tools });
    }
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

module.exports = { listCompanies, handleMessage, tokenMatches, ipAllowed, requestToken, ANTHROPIC_OUTBOUND, TOOLS, writesAllowed };
