// Minimal MCP server (Streamable HTTP transport, stateless,
// JSON responses only) so Claude can query this app's data as tools, and
// save to it when MCP_ALLOW_WRITES is set. Hand-rolled rather than pulling in
// @modelcontextprotocol/sdk: stateless request/response JSON-RPC is all
// this needs. server.js mounts it at /mcp (ADR-007).
const crypto = require('crypto');
const net = require('net');
const { fetchReports, lookupCompanies, refreshCompany, LEI_RE } = require('./fetchReports');
const { normaliseTicker } = require('./ticker');
const watchlistStore = require('./watchlistStore');
const figuresStore = require('./figuresStore');
const { CORE_FIGURES, UNIT_CODES, PERIOD_TYPES, validateFigures, fetchDocument } = require('./figures');
const statementsStore = require('./statementsStore');
const buildLogStore = require('./buildLogStore');
const { validateStatements } = require('./reportedStatements');
const defaultWatchlist = require('../config/watchlist');
const defaultTickers = require('../config/tickers');
const sectors = require('../config/sectors');
const priceStore = require('./priceStore');
const { eodhdCode, tradingDay, addDays, FX_CODES, INDEX_CODE, status: priceStatus } = require('./prices');
const portfolio = require('./portfolio');
const portfolioStore = require('./portfolioStore');
const portfolioChecks = require('./portfolioChecks');
const dividendCheck = require('./dividendCheck');
const cacheStore = require('./cacheStore');
const factors = require('./factors');
const factorHistory = require('./factorHistory');
const delistedStore = require('./delistedStore');
const shareCounts = require('./shareCount');
const directorDeals = require('./directorDeals');
const market = require('./market');


const MCP_MAX_DAYS = 5 * 365; // same as fetchReports' MAX_WINDOW_DAYS

const SUPPORTED_VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

// One printed statement, as save_statements takes it (ADR-024).
const STATEMENT = {
  type: 'object',
  properties: {
    title: { type: 'string', description: 'The heading as printed, e.g. "Group income statement".' },
    columns: {
      type: 'array',
      description: 'The number columns as printed, left to right.',
      items: { type: 'object', properties: { label: { type: 'string' }, period_start: { type: 'string' }, period_end: { type: 'string' } }, required: ['label', 'period_end'] },
    },
    lines: {
      type: 'array',
      description: 'Every printed row in order, headings included.',
      items: {
        type: 'object',
        properties: {
          label: { type: 'string' },
          kind: { type: 'string', enum: ['heading', 'line', 'subtotal', 'total'] },
          concept: { type: 'string', description: 'XBRL tag, e.g. ifrs-full:Revenue.' },
          values: { type: 'array', items: { type: ['number', 'null'] } },
        },
        required: ['label', 'kind'],
      },
    },
  },
  required: ['columns', 'lines'],
};

const TOOLS = [
  {
    name: 'list_companies',
    description: 'List the companies on the RNS Update watchlist (LEI, name, LSE ticker, kind: trust or company and GICS sector).',
    inputSchema: { type: 'object', properties: {} },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'find_company',
    description: 'Find a company on the FCA National Storage Mechanism by name or LEI, to add it to the watchlist. ' +
      'Returns up to 8 filers: LEI, registered name, filings seen, last filing date, and listed (files as a listed share issuer). ' +
      'Prefer a listed match; a bond-issuing subsidiary or fund can share the name.',
    inputSchema: { type: 'object', properties: { query: { type: 'string', description: 'A company name (3-60 characters) or a 20-character LEI.' } }, required: ['query'] },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'add_company',
    description: 'Add a company to the watchlist by LEI (from find_company). The LEI must file on the NSM; its registered name is used. ' +
      'kind is trust for investment trusts, company for operating companies. Already on the watchlist: returned unchanged.',
    inputSchema: {
      type: 'object',
      properties: {
        lei: { type: 'string', description: 'The 20-character LEI.' },
        kind: { type: 'string', enum: ['trust', 'company'] },
        ticker: { type: 'string', description: 'LSE ticker, e.g. "TSCO" (optional).' },
        sector: { type: 'string', enum: sectors.SECTORS, description: 'GICS sector (optional; trusts default to Financials).' },
      },
      required: ['lei', 'kind'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'search_reports',
    description:
      'Search UK regulatory disclosures from the FCA National Storage Mechanism for watchlist companies. ' +
      'Defaults to the whole watchlist, the last 7 days, and Half-year/Annual Financial Reports. ' +
      'Results come from a cache the server refreshes from the NSM at startup and at 07:15 and 13:15 UK on weekdays. ' +
      'source_warnings lists companies whose last check failed or is old, with the last successful one: for those, say the source could not be checked, not that there are no filings.',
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
    description: 'Read one filing as plain text, by its url from search_reports (FCA links): HTML announcements and PDFs. ' +
      'PDF text keeps one line per printed line, table columns separated by tabs, and [page N] markers. ' +
      'Long documents come 200,000 characters at a time: when truncated is true, call again with offset = next_offset, ' +
      'or pass find (e.g. "Group income statement") to start at its first match. ' +
      'An annual report filed as a .zip or .xbri has the XBRL tags of each row\'s numbers in square brackets at the end of the row: find "ifrs-full:Revenue", "ifrs-full:Assets" or "ifrs-full:CashFlowsFromUsedInOperatingActivities" goes straight to a statement; ' +
      'then read again from an offset a few thousand characters earlier for its headings and first rows.',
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
    name: 'get_prices',
    description: 'London closing prices (EODHD, end of day) stored by the server. Without from: each company\'s latest close and day move. ' +
      'With from (and optional to, YYYY-MM-DD): every daily close in that range, oldest first, up to 5000 rows. Prices are in the listing\'s currency: ' +
      'GBX means pence; USD and EUR are whole dollars and euros. change_p is the % move from the previous stored close. ' +
      'With from, dividends lists those going ex in the range, in pounds a share (0.12 is 12p).',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        tickers: { type: 'array', items: { type: 'string' } },
        kind: { type: 'string', enum: ['trust', 'company'], description: 'Used when leis and tickers are omitted.' },
        from: { type: 'string', description: 'First date, YYYY-MM-DD. Omit for the latest close only.' },
        to: { type: 'string', description: 'Last date, YYYY-MM-DD (default today).' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_factors',
    description: 'Combined score, factor ranks and valuation multiples per company (ADR-042, ADR-051, ADR-057), calculated by the server from annual statements, half-year reports, stored closes and dividends, and directors\' dealings (no forecasts). ' +
      'metrics are fractions, not %. Growth: return_on_assets, return_on_capital (operating profit / (total assets - current liabilities)), return_on_equity, eps_growth, eps_growth_3y (annualised), revenue_growth, cash_growth and dividend_growth (cash from operations and dividends paid against the year before). ' +
      'Value: earnings_yield, cash_yield (cash from operations / market value), dividend_yield, book_yield, ebitda_yield (EBITDA / enterprise value), with pe, pcf, pb, ev_ebitda, ev_ebita and ev_ebit beside them for information. EPS is basic, over the latest twelve months, from continuing operations where tagged. ' +
      'Momentum: return_12_1 (12 months to a month ago) and return_6m, both with dividends, and results_reaction (move over the latest results day and the next, less the watchlist median). ' +
      'Accruals: accrual_ratio ((profit - cash from operations) / total assets; lower is better) and director_buying (shares directors bought less sold in the market over six months / shares in issue; plans, awards, options and tax sales don\'t count). ' +
      'Financials have no measures resting on total assets, cash flow or enterprise value; Real Estate has no accrual_ratio (revaluations). market_value and enterprise_value are whole units of as_of.currency (borrowings + leases + minority interests - cash, no pensions; profit as reported, one-offs included). ' +
      'return_1y and return_5y are split-adjusted price moves without dividends. beta is against the ' +
      'FTSE All-Share (the SPDR tracker fund FTAL, ADR-054) on weekly moves over up to two years (raw, adjusted = 0.67 x raw + 0.33, explained = R², weeks). as_of.statement is the latest report\'s period end; as_of.half_year: true means it is a half-year report, so profits, sales and dividends are for the ' +
      'twelve months to that date (last year + this half - the same half a year before) and the balance sheet is that report\'s, except as_of.annual_metrics, still from the annual report to as_of.annual. null: not meaningful (a loss or negative equity). ' +
      'metric_ranks and ranks: 0-100 percentiles among all the companies, whatever their sector. A factor\'s rank is the average of its measures\' ranks, ranked again. score (0-100) and place (1 is best) order the eligible companies by the plain average of their growth, value, momentum and accruals ranks, as on the Screener page; without an accrual_ratio (Financials, Real Estate) there is no accruals rank and it is the average of the other three (ADR-060). null when not eligible or growth, value or momentum is missing. market_value_gbp and price_gbp are in pounds. eligible: false means today\'s figures aren\'t fit to choose a share on, and issues says why (old accounts, no share count, under £100m or thinly traded): say so when using them. cautions: figures that disagree with something they should agree with (equity, period, shares, dividends) or are far beyond the others; the score is unchanged, so say so when using it. as_of.shares: the announced share count behind market_value; without it, one worked out from EPS. Trusts have return_1y, return_5y and beta only, and are left out of the ranks.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        tickers: { type: 'array', items: { type: 'string' } },
        kind: { type: 'string', enum: ['trust', 'company'], description: 'Used when leis and tickers are omitted.' },
        sector: { type: 'string', enum: sectors.SECTORS },
        factor: { type: 'string', enum: ['score', ...Object.keys(factors.FACTORS)], description: 'Sort by the combined score or this factor\'s rank, highest first.' },
        top: { type: 'integer', minimum: 1, maximum: 400, description: 'Only the first N rows (after sorting).' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_extraction_plan',
    description: 'Step 1 of extracting an operating company\'s financial statements (ADR-024): every annual report and half-year report it filed on the NSM since April 2020 (when the NSM starts), ' +
      'newest first, each with what it needs next (status): claude_must_read (a first reading, with get_document and save_statements), needs_second_reading (if read_from turns out to lack the statements, use url), needs_third_reading (ask says which rows), needs_owner (three readings differ; the owner settles it on the site) done, or no_statements (opened before and nothing to save: note says why). ' +
      'Each reading is by someone who hasn\'t seen the others (ADR-070): give it to a fresh session or subagent with nothing but the lei, the link in read_from, the url to save it under and, for a third reading, ask. Never do two readings of one report yourself, and never pass on a figure. ' +
      'Work through every filing that is not done, no_statements or needs_owner. If a period seems missing (e.g. a half-year filed under another category), look with search_reports and all_types.',
    inputSchema: { type: 'object', properties: { lei: { type: 'string' }, ticker: { type: 'string' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'save_statements',
    description: 'Send one blind reading of the three primary statements of an annual or half-year report exactly as printed: the group (consolidated) income statement, balance sheet and cash flow statement. ' +
      'Copy, do not interpret: every printed row in order, with the printed label, and every number column as printed (current and comparative periods, and any breakdown columns such as before / after adjusting items). ' +
      'values: one per column, as printed in the stated scale, a bracketed number is negative, null where blank. kind: heading (no numbers), line, subtotal or total. Never put right what looks wrong and never work a figure out. ' +
      'The screener reads figures by tag, from annual and half-year reports, so give every line its concept: the XBRL tag get_document shows at the end of its row, or for a PDF the ifrs-full tag that fits (never a guess for a line that has no obvious one: leave it out). ' +
      'Columns: exactly one column to the period end holds the total (statutory) figures; label any breakdown column "<period> · <what it shows>", e.g. "2025 · Before adjusting items". ' +
      'For a half-year give each income and cash flow column its period_start, and copy the last year-end column too. ' +
      'Earnings per share go in as printed, with eps_scale. ' +
      'A report counts only once two readings agree (ADR-070). reading: 1 for the first, 2 for one by a session that has seen no figure of the first, not in the app either; the reply then says that it is saved, or which rows differ, never the figures. ' +
      'Reading 3, by yet another session, answers just those rows in rows (or sends the whole report where the reply\'s ask.whole isn\'t empty): what two of the three print is saved, and what all three read differently goes to the owner. Reading 1 again starts the report afresh; what is saved stays until two readings agree. ' +
      'Use the income statement, not the statement of comprehensive income, unless the company prints only one combined statement. Skip the parent company statements.',
    inputSchema: {
      type: 'object',
      properties: {
        lei: { type: 'string', description: 'A watchlist LEI of kind company.' },
        filing_url: { type: 'string', description: 'The url from get_extraction_plan, also when read from another form of the report (read_from).' },
        reading: { type: 'integer', enum: [1, 2, 3], description: 'Which reading of this report this is; see the plan\'s status.' },
        period_end: { type: 'string', description: 'Last day of the period the filing reports, YYYY-MM-DD.' },
        period_type: { type: 'string', enum: ['annual', 'half-year'] },
        currency: { type: 'string', description: 'Three-letter code, e.g. GBP.' },
        scale: { type: 'integer', enum: [1, 1000, 1000000, 1000000000], description: '1000000 when the statements are printed in millions, 1000 in thousands. Per-share lines keep their printed units.' },
        eps_scale: { type: 'number', enum: [0.01, 1], description: 'Needed when a line has an earnings per share tag: 0.01 when it is printed in pence or cents, 1 in pounds, dollars or euros. Go by what is printed, not the tag.' },
        eps_currency: { type: 'string', description: 'The currency earnings per share are printed in, when not the statements\' own (e.g. GBP pence in a USD report).' },
        rows: {
          type: 'array',
          description: 'Reading 3 only: an answer to every row of ask.rows, found in the report by its label and the row before it (after).',
          items: {
            type: 'object',
            properties: {
              id: { type: 'integer' },
              values: { type: 'array', items: { type: ['number', 'null'] }, description: 'As printed, one per column in columns, null where blank; all null if the report has no such row.' },
              concept: { type: 'string', description: 'Where differ_in has concept: its tag, as in income.lines.' },
              kind: { type: 'string', enum: ['line', 'subtotal', 'total'], description: 'Where differ_in has kind.' },
            },
            required: ['id', 'values'],
          },
        },
        income: { ...STATEMENT },
        balance: { ...STATEMENT },
        cashflow: { ...STATEMENT },
      },
      required: ['lei', 'filing_url', 'reading'],
    },
    annotations: { readOnlyHint: false },
  },
  {
    name: 'get_portfolio',
    description: 'The model portfolio (ADR-052, ADR-058): saved holds every accepted rebalance, one a month at most, newest first, with its holdings (shares, price in pounds, value, why), trades, cash and estimated costs, at the prices of price_date. ' +
      'track is its record since the first one: value, gain, costs and added in pounds; return and index_return (the FTSE All-Share tracker fund FTAL) as fractions; daily levels of both from 100; and the pounds each holding and sector added or lost. After estimated costs. Dividends count in both. old_rules: the same start followed by the rules used until 2026-Q4 (25 equal holdings, kept to number 50, quarterly), to judge today\'s rules by. index_error: why the fund has no new closes, if its last update failed. ' +
      'due: true means a new rebalance is waiting for the owner, and proposal is what it would be at the latest closes; only the owner can accept it, on the Portfolio page, after passing every one of its new_companies. checks says what to look at in each (takeovers, one-off profits, late accounts, odd prices; best and worst are measures with their ranks) and the owner\'s verdict and reason; rejected lists those turned down this month. dividend_doubts: dividends of companies held whose amount wasn\'t found in the company\'s announcements (ADR-059). next is the month of the following one. ' +
      'rules: how it is built. The app never places trades.',
    inputSchema: { type: 'object', properties: { amount: { type: 'number', minimum: 1000, maximum: 1e9, description: 'Pounds to invest in the proposal. Default: what the portfolio is worth, or £100,000 for the first.' } } },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_build_log',
    description: 'The annual and half-year reports still to be read, by company (ADR-029, ADR-062): ' +
      'needs_claude (read it with get_document, then save_statements; the screener has no figures from it until then, except half-years its own reader could read), needs_second_reading and needs_third_reading (by a session that hasn\'t seen the earlier ones; get_extraction_plan gives the link and the rows), needs_owner (three readings differ), and plan_failed (the company\'s filing list could not be fetched). ' +
      'Settled filings are left out. Newest first, `limit` at a time (50 unless given); the totals count them all. ' +
      'Updated each night at 02:30 UK and at server startup, for operating companies, de-listed ones included.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        kind: { type: 'string', enum: ['annual', 'half-year'] },
        limit: { type: 'integer', minimum: 1, maximum: 500 },
        tickers: { type: 'array', items: { type: 'string' } },
        status: { type: 'string', enum: ['needs_claude', 'needs_second_reading', 'needs_third_reading', 'needs_owner', 'plan_failed'] },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_statement_grades',
    description: 'How far to trust each saved statement (ADR-045): 1 agrees with the company\'s other reports and share count (not proof it is right), 2 has a figure that doesn\'t, 3 could not be read. ' +
      'Returns counts by grade and by reason, and the grade 2 and 3 statements with why. Defaults to every operating company; narrow with leis, tickers or grade.',
    inputSchema: {
      type: 'object',
      properties: {
        leis: { type: 'array', items: { type: 'string' } },
        tickers: { type: 'array', items: { type: 'string' } },
        grade: { type: 'integer', enum: [2, 3], description: 'List only this grade. The counts still cover all.' },
      },
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_statements',
    description: 'Statements saved with save_statements, newest period first: for each filing the three statements as printed (columns, lines), ' +
      'with currency, scale (1000000 = millions), warnings and grades (see get_statement_grades). One still waiting for another reading comes without its figures, so that the next reader can\'t see them (ADR-070). Give leis or tickers.',
    inputSchema: {
      type: 'object',
      properties: { leis: { type: 'array', items: { type: 'string' } }, tickers: { type: 'array', items: { type: 'string' } } },
    },
    annotations: { readOnlyHint: true },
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

// The tools that save are offered only when this is set (ADR-012).
function writesAllowed() {
  return ['1', 'true', 'yes', 'on'].includes(String(process.env.MCP_ALLOW_WRITES || '').trim().toLowerCase());
}

const NO_DATABASE = 'Key figures and statements need the database (DATABASE_URL).';

// The real, editable watchlist when there's a database, otherwise the
// hardcoded defaults - same split as /api/companies vs /api/watchlist.
// A blank ticker falls back to config/tickers.js (ADR-009).
async function listCompanies() {
  const companies = watchlistStore.enabled
    ? (await watchlistStore.listCompanies()).filter((c) => c.enabled)
    : defaultWatchlist;
  return companies.map((c) => ({ lei: c.lei, name: c.name, ticker: c.ticker || defaultTickers[c.lei] || '', kind: c.kind === 'company' ? 'company' : 'trust', sector: sectors.sectorOf(c) }));
}

// LEIs for the requested leis + tickers; unknown tickers are an error rather
// than silently searching fewer companies than asked.
async function resolveLeis(args) {
  // A single string is read as a list of one, not ignored (which would mean every company).
  const leis = [].concat(args.leis || []).map((l) => String(l).trim().toUpperCase()).filter(Boolean);
  const tickers = [].concat(args.tickers || []).map((t) => String(t).trim().toUpperCase()).filter(Boolean);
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

// A watchlist LEI of kind company, or a de-listed one (ADR-049), or throws. Paused companies count: they're still on the watchlist.
async function companyLei(value) {
  const lei = String(value || '').trim().toUpperCase();
  const all = watchlistStore.enabled ? await watchlistStore.listCompanies() : defaultWatchlist;
  const company = all.find((c) => c.lei === lei);
  if (!company && delistedStore.enabled && (await delistedStore.list()).companies.some((c) => c.lei === lei)) return lei;
  if (!company) throw new Error(`${lei || 'That LEI'} is not on the watchlist. Use list_companies.`);
  if (company.kind !== 'company') throw new Error('Statements are for operating companies; use save_figures for trusts.');
  return lei;
}

// A save's reply: what was stored, without echoing every number back.
const MAX_GRADED = 200; // about as much as one reply can carry

// Statement grades across companies, one company at a time so whole libraries never sit in memory together.
async function statementGrades(leis, only) {
  const companies = new Map((await listCompanies()).map((c) => [c.lei, c]));
  const counts = { 1: 0, 2: 0, 3: 0 };
  const reasons = {};
  const items = [];
  const add = (r, statement, { grade, reasons: why, details }) => {
    counts[grade]++;
    for (const w of why) reasons[w] = (reasons[w] || 0) + 1;
    if (!(grade > 1) || (only && grade !== only)) return;
    const { name = '', ticker = '' } = companies.get(r.lei) || {};
    items.push({ lei: r.lei, name, ticker, period_end: r.period_end, filing_url: r.filing_url, source: r.source, statement, grade, reasons: why, details: details.slice(0, 3) });
  };
  for (const lei of leis) {
    for (const row of await statementsStore.listStatements([lei])) for (const [key, g] of Object.entries(row.grades)) add(row, key, g);
  }
  return { counts, reasons, statements: items.slice(0, MAX_GRADED), not_listed: Math.max(0, items.length - MAX_GRADED) };
}

function summarise(url, { status, row, ask }) {
  if (row) return { status, saved: { filing_url: url, period_end: row.period_end, period_type: row.period_type, currency: row.currency, scale: row.scale, lines: Object.fromEntries(Object.entries(row.statements).map(([k, st]) => [k, st.lines.length])) } };
  const next = {
    needs_second_reading: 'Kept apart, not saved yet. It needs a second reading by a fresh session or subagent that is given the lei, the filing link and nothing else: no figure, no hint of what you read. Don\'t do it yourself.',
    needs_third_reading: 'The two readings differ. Give ask, the lei and the filing link to a third fresh session or subagent, and nothing else. Don\'t look at those rows again yourself.',
    needs_owner: 'All three readings differ somewhere. Tell the user: they settle it on the site under Settings, Background jobs.',
  }[status];
  return { status, ...(ask ? { ask } : {}), next };
}

// After a report's statements change: held against the company's others (each against this one too; the night's run does it again), and
// the scores worked out again.
async function statementsSaved(lei) {
  await statementsStore.recordChecks(lei).catch((err) => console.error(`Couldn't check the statements of ${lei}:`, err.message || err));
  refreshFactors();
}

const NSM_START = '2020-04-01';
const ANNUAL_REPORT = /^annual financial report$/i;
const HALF_YEAR_REPORT = /^half[- ]year(ly)? (financial )?report$/i;

// ADR-069: filings Claude opened and found no statements to save in, by link, with the reason: a notice, highlights only, a damaged file.
const NO_STATEMENTS = require('../data/no-statements.json');

// Every annual and half-year report since the NSM started, with what is left to do (ADR-024).
async function extractionPlan(lei) {
  const days = Math.ceil((Date.now() - new Date(`${NSM_START}T00:00:00Z`)) / 86400000);
  const { status, body } = await fetchReports({ leis: [lei], days, allTypes: true, maxDays: days });
  if (status !== 200) throw new Error(body.error || `NSM search failed (${status})`);
  const items = (body.reports || []).filter((r) => r.url && r.publishedAt);
  const states = statementsStore.enabled ? await statementsStore.readingStates(lei) : new Map();
  // A report is often filed in several forms within days (ESEF zip, PDF, announcement): take one, best first.
  // Annual: the ESEF zip (its rows carry their tags), else the PDF. Half-year: the announcement, lighter to read than the PDF.
  const ranks = { annual: [/\.(zip|xbri)$/i, /\.pdf$/i], 'half-year': [/\.html?$/i, /\.pdf$/i] };
  const rank = (kind, url) => { const i = ranks[kind].findIndex((re) => re.test(url)); return i < 0 ? 9 : i; };
  const picked = [];
  for (const [kind, test] of [['annual', ANNUAL_REPORT], ['half-year', HALF_YEAR_REPORT]]) {
    const found = items.filter((r) => test.test(r.category || '')).sort((a, b) => rank(kind, a.url) - rank(kind, b.url));
    for (const r of found) {
      const day = new Date(r.publishedAt).getTime();
      if (picked.some((p) => p.kind === kind && Math.abs(new Date(p.filed).getTime() - day) < 14 * 86400000)) continue;
      picked.push({ kind, filed: r.publishedAt.slice(0, 10), title: r.title, url: r.url });
    }
  }
  // One read from another form of the report than the plan would pick.
  for (const [url, s] of states) {
    const from = items.find((r) => r.url === url);
    if (s.status !== 'done' && !picked.some((p) => p.url === url)) picked.push({ kind: s.period_type, filed: from ? from.publishedAt.slice(0, 10) : s.period_end, title: from ? from.title : '', url });
  }
  // The second reader's link: the report's other form, so that one bad page of text doesn't mislead both. Not an annual report's
  // announcement, which rarely has the statements.
  const otherForm = (f) => (items.filter((r) => (f.kind === 'annual' ? ANNUAL_REPORT : HALF_YEAR_REPORT).test(r.category || '') && r.url !== f.url && rank(f.kind, r.url) < 9
    && Math.abs(new Date(r.publishedAt) - new Date(f.filed)) < 14 * 86400000).sort((a, b) => rank(f.kind, a.url) - rank(f.kind, b.url))[0] || f).url;
  const filings = picked
    .map((f) => {
      const zipPeriod = /-(\d{4}-\d{2}-\d{2})\.(zip|xbri)$/i.exec(f.url);
      const { status = NO_STATEMENTS[f.url] ? 'no_statements' : 'claude_must_read', ask } = states.get(f.url) || {};
      return {
        ...f,
        period_end: zipPeriod ? zipPeriod[1] : null,
        status,
        ...(status === 'no_statements' ? { note: NO_STATEMENTS[f.url] } : status === 'done' || status === 'needs_owner' ? {} : { read_from: status === 'needs_second_reading' ? otherForm(f) : f.url }),
        ...(ask ? { ask } : {}),
      };
    })
    .sort((a, b) => b.filed.localeCompare(a.filed));
  const count = (s) => filings.filter((f) => f.status === s).length;
  return { lei, since: NSM_START, filings, ...Object.fromEntries(['done', 'no_statements', 'claude_must_read', 'needs_second_reading', 'needs_third_reading', 'needs_owner'].map((s) => [s, count(s)])) };
}

const WRITE_TOOLS = new Set(['save_statements', 'add_company', 'save_figures']);

async function callTool(name, args = {}) {
  if (WRITE_TOOLS.has(name) && !writesAllowed()) throw new Error('Saving is switched off on this server (MCP_ALLOW_WRITES).');
  if (name === 'list_companies') return { companies: await listCompanies() };

  if (name === 'get_document') return fetchDocument(args.url, args.offset, args.find);

  if (name === 'get_extraction_plan') {
    if (!args.lei && !args.ticker) throw new Error('Give the company\'s lei or ticker.');
    const lei = await companyLei(args.lei || (await resolveLeis({ tickers: args.ticker }))[0]);
    return extractionPlan(lei);
  }

  if (name === 'get_portfolio') {
    const amount = args.amount === undefined ? undefined : portfolioAmount(args.amount);
    if (amount === null) throw new Error('amount must be from 1,000 to 1,000,000,000 pounds.');
    return portfolioNow(amount);
  }
  if (name === 'get_build_log') {
    if (!buildLogStore.enabled) throw new Error(NO_DATABASE);
    const wanted = (args.leis && args.leis.length) || (args.tickers && args.tickers.length) ? (await resolveLeis(args)).map((l) => String(l).trim().toUpperCase()) : null;
    const rows = await buildLogStore.listLog({ leis: wanted, status: args.status || null });
    const companies = await listCompanies();
    const gone = (await delistedStore.list()).companies; // ADR-049
    const limit = Math.min(Math.max(Math.trunc(Number(args.limit)) || 50, 1), 500);
    const all = rows.filter((r) => !args.kind || r.kind === args.kind).sort((a, b) => String(b.filed || '').localeCompare(String(a.filed || '')));
    const byLei = new Map();
    for (const r of all.slice(0, limit)) {
      if (!byLei.has(r.lei)) {
        const c = [...companies, ...gone].find((x) => x.lei === r.lei) || {};
        byLei.set(r.lei, { lei: r.lei, name: c.name || '', ticker: c.ticker || '', items: [] });
      }
      const { filing_url, kind, period_end, filed, status, error } = r;
      byLei.get(r.lei).items.push({ filing_url, kind, period_end, filed, status, error });
    }
    const total = (status) => all.filter((r) => r.status === status).length;
    return { companies: [...byLei.values()], shown: Math.min(limit, all.length), ...Object.fromEntries(['needs_claude', 'needs_second_reading', 'needs_third_reading', 'needs_owner', 'plan_failed'].map((s) => [s, total(s)])) };
  }

  if (name === 'save_statements') {
    const lei = await companyLei(args.lei);
    if (![1, 2, 3].includes(args.reading)) throw new Error('reading must be 1, 2 or 3: which blind reading of this report this is (get_extraction_plan says what it needs).');
    let reading;
    if (args.reading === 3 && Array.isArray(args.rows)) {
      reading = { answers: args.rows.slice(0, 1000).filter(Boolean).map(({ id, values, concept, kind }) => ({ id, values, concept, kind })) };
    } else {
      const { row, error } = validateStatements(args);
      if (error) throw new Error(error);
      reading = row;
    }
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    const result = await statementsStore.saveReading(lei, args.filing_url, args.reading, reading);
    if (result.error) throw new Error(result.error);
    if (result.status === 'saved') await statementsSaved(lei);
    return summarise(args.filing_url, result);
  }

  if (name === 'get_statement_grades') {
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    const leis = await resolveLeis({ ...args, kind: 'company' });
    return statementGrades(leis, args.grade);
  }

  if (name === 'get_statements') {
    if (!statementsStore.enabled) throw new Error(NO_DATABASE);
    // Every company's statements at once would be far more than one reply can carry.
    if (![].concat(args.leis || [], args.tickers || []).length) throw new Error('Give leis or tickers: statements are fetched a few companies at a time.');
    const leis = await resolveLeis({ ...args, kind: 'company' });
    const byLei = new Map((await listCompanies()).map((c) => [c.lei, c]));
    const statements = await statementsStore.listStatements(leis);
    const waiting = new Set((await Promise.all(leis.map((lei) => statementsStore.readingStates(lei)))).flatMap((m) => [...m].filter(([, s]) => s.status !== 'done').map(([url]) => url)));
    return {
      saving_enabled: writesAllowed(),
      count: statements.length,
      statements: statements.map((r) => ({ ...(waiting.has(r.filing_url) ? { ...r, statements: null, hidden: 'Waiting for another blind reading.' } : r), name: (byLei.get(r.lei) || {}).name || '', ticker: (byLei.get(r.lei) || {}).ticker || '' })),
    };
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

  if (name === 'get_prices') {
    if (!priceStore.enabled) throw new Error('Prices need the database (DATABASE_URL).');
    const DATE = /^\d{4}-\d{2}-\d{2}$/;
    if (args.from && !DATE.test(args.from)) throw new Error('from must be YYYY-MM-DD.');
    if (args.to && !DATE.test(args.to)) throw new Error('to must be YYYY-MM-DD.');
    const leis = new Set(await resolveLeis(args));
    const companies = (await listCompanies()).filter((c) => leis.has(c.lei) && c.ticker);
    const codes = [...new Set(companies.map((c) => eodhdCode(c.ticker)))];
    const who = (c) => ({ lei: c.lei, name: c.name || '', ticker: c.ticker });
    if (!args.from) {
      const latest = await priceStore.latest(codes);
      return { prices: companies.map((c) => ({ ...who(c), ...(latest.get(eodhdCode(c.ticker)) || { close: null }) })) };
    }
    const LIMIT = 5000;
    const rows = await priceStore.closes(codes, args.from, args.to || new Date().toISOString().slice(0, 10), LIMIT + 1);
    if (rows.length > LIMIT) throw new Error(`More than ${LIMIT} closes: ask for fewer companies or a shorter range.`);
    const byCode = new Map();
    for (const { code, ...r } of rows) (byCode.get(code) || byCode.set(code, []).get(code)).push(r);
    const dividends = (await priceStore.dividendsFor(codes)).filter((d) => d.date >= args.from && (!args.to || d.date <= args.to));
    return { prices: companies.map((c) => ({ ...who(c), closes: byCode.get(eodhdCode(c.ticker)) || [], dividends: dividends.filter((d) => d.code === eodhdCode(c.ticker)).map(({ date, gbp }) => ({ ex_date: date, gbp })) })) };
  }

  if (name === 'get_factors') {
    const leis = new Set(await resolveLeis(args));
    const table = await factorTable();
    let rows = table.rows.filter((r) => leis.has(r.lei) && (!args.sector || r.sector === args.sector));
    if (args.factor) {
      if (args.factor !== 'score' && !factors.FACTORS[args.factor]) throw new Error(`factor must be one of: score, ${Object.keys(factors.FACTORS).join(', ')}.`);
      const by = args.factor === 'score' ? (r) => -(r.place ?? Infinity) : (r) => r.ranks[args.factor] ?? -1;
      rows = rows.sort((a, b) => (by(a) === by(b) ? 0 : by(b) - by(a)));
    }
    if (args.top) rows = rows.slice(0, Math.max(1, Math.min(400, Number(args.top) || 0)));
    return { computed_at: table.computed_at, companies: rows };
  }

  if (name === 'find_company') {
    const q = String(args.query || '').trim();
    if (q.length < 3 || q.length > 60) throw new Error('Search for 3 to 60 characters, or an LEI.');
    const result = await lookupCompanies(q);
    if (result.error) throw new Error("Couldn't search the FCA register just now.");
    return result;
  }
  if (name === 'add_company') {
    if (!watchlistStore.enabled) throw new Error('Adding companies needs the database (DATABASE_URL).');
    const lei = String(args.lei || '').trim().toUpperCase();
    if (!LEI_RE.test(lei)) throw new Error('lei must be 20 letters and digits.');
    if (args.kind !== 'trust' && args.kind !== 'company') throw new Error('kind must be trust or company.');
    const ticker = normaliseTicker(args.ticker);
    if (args.ticker && !ticker) throw new Error('ticker must be up to 12 letters, digits or dots.');
    if (args.sector && !sectors.SECTORS.includes(args.sector)) throw new Error(`sector must be one of: ${sectors.SECTORS.join(', ')}.`);
    const result = await lookupCompanies(lei);
    if (result.error) throw new Error("Couldn't check the LEI on the FCA register just now.");
    const found = result.companies.find((c) => c.lei === lei);
    if (!found) throw new Error(`${lei} has no filings on the NSM, so there would be nothing to track.`);
    const saved = await watchlistStore.addCompany({ lei, name: found.name, ticker, kind: args.kind, sector: args.sector || '' });
    // ADR-031: its filings are fetched now, not at the next scheduled refresh.
    if (saved.added) saved.filings_fetched = !(await refreshCompany(lei)).error;
    if (saved.added) refreshFactors();
    return saved;
  }
  if (name === 'save_figures') {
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
    const { status, body } = await fetchReports({ leis, days: args.days, categories: args.categories, keyword: args.keyword, maxDays: MCP_MAX_DAYS });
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
      const tools = TOOLS.filter((t) => t.annotations.readOnlyHint || writesAllowed());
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

// Constant-time check against MCP_TOKEN. MCP is off (returns false) unless it is set.
function tokenMatches(token) {
  const expected = process.env.MCP_TOKEN;
  if (!expected || !token) return false;
  const a = crypto.createHash('sha256').update(token).digest();
  const b = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}

// ADR-037: the latest factor table, shared by the page (/api/factors) and get_factors. Recomputed after each price
// update and saved statement (refreshFactors), and on first use. A failed recompute keeps the last good table.
// The betas, returns and group averages (lib/market.js) are worked out in the same pass.
const factorCache = { rows: null, averages: null, computed_at: null, running: null, again: false };
// A refresh asked for while one runs (new closes or statements saved mid-way) runs once after it, however many asked.
function refreshFactors() {
  if (factorCache.running) {
    factorCache.again = true;
    return factorCache.running.then(() => (factorCache.running || Promise.resolve()));
  }
  {
    factorCache.running = (async () => {
      const companies = (await listCompanies()).map((c) => ({ ...c, code: c.ticker ? eodhdCode(c.ticker) : '' }));
      const rows = await factors.load(companies, { priceStore, statementsStore, cacheStore, halfYears: factorHistory, shareCounts, directorDeals, tradingDay });
      const { byLei, averages } = await market.load(companies, { priceStore, indexCode: INDEX_CODE });
      // The page and Claude don't need the EODHD code.
      factorCache.rows = rows.map(({ code, ...r }) => {
        const { date = r.as_of.price, ...m } = byLei.get(r.lei) || { return_1y: null, return_5y: null, beta: null };
        return { ...r, ...m, as_of: { ...r.as_of, price: date } };
      });
      factorCache.averages = averages;
      factorCache.computed_at = new Date().toISOString();
      // ADR-046: the past months too, if what they rest on has changed; not awaited, as a full run takes a while.
      const t = Date.now();
      delistedStore.forHistory(new Set(companies.map((c) => c.lei))) // ADR-049: in past months only
        .then((gone) => factorHistory.update([...companies, ...gone], { priceStore, statementsStore, cacheStore, tradingDay }))
        .then((months) => { if (months) console.log(`Factor history: ${months} months in ${Math.round((Date.now() - t) / 1000)}s`); }, (err) => console.error('Factor history failed:', err.message || err));
    })().catch((err) => console.error('Factor calculation failed:', err.message || err))
      .finally(() => {
        factorCache.running = null;
        if (factorCache.again) { factorCache.again = false; refreshFactors(); }
      });
  }
  return factorCache.running;
}
async function factorTable() {
  if (!factorCache.rows) await refreshFactors();
  if (!factorCache.rows) throw new Error("Factors couldn't be calculated just now.");
  return { rows: factorCache.rows, averages: factorCache.averages, computed_at: factorCache.computed_at };
}

// { USD: per pound, … } on a day, or the last one before it.
const ratesOn = async (day) => Object.fromEntries((await priceStore.pointCloses(FX_CODES, [day])).map((r) => [r.code.slice(3, 6), r.close]));

// ADR-052. What is held today, from the last rebalance: splits since then change the number of shares. A company
// that isn't in the table any more (paused, removed, taken over) counts at its latest stored close (ADR-064), else the price saved.
async function heldNow(last, rows, today) {
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  const held = last.holdings.map((h) => ({ ...h, code: eodhdCode((byLei.get(h.lei) || h).ticker) }));
  const splits = await priceStore.splitsFor(held.map((h) => h.code).filter(Boolean));
  const gone = held.filter((h) => h.code && !(byLei.get(h.lei) || {}).price_gbp).map((h) => h.code);
  const [closes, fx] = gone.length ? await Promise.all([priceStore.latest(gone), ratesOn(today)]) : [new Map(), {}];
  const lastClose = (code) => { const c = closes.get(code); return c && c.date >= last.price_date ? factors.convert(c.close, c.currency, 'GBP', { GBP: 1, ...fx }) : null; };
  return held.map(({ code, ...h }) => ({
    ...h,
    shares: Math.floor(h.shares * factors.splitRatio(splits.filter((s) => s.code === code), last.price_date, today) + 1e-9),
    price_gbp: (byLei.get(h.lei) || {}).price_gbp || lastClose(code) || h.price_gbp,
  }));
}
// Dividends ([{ code, date, gbp }]) on what the last rebalance bought, by ex-date, up to today: pounds, for its cash.
async function dividendsSince(last, rows, today) {
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  const held = last.holdings.map((h) => ({ ...h, code: eodhdCode((byLei.get(h.lei) || h).ticker) }));
  const codes = held.map((h) => h.code).filter(Boolean);
  const [splits, dividends] = await Promise.all([priceStore.splitsFor(codes), priceStore.dividendsFor(codes)]);
  return held.reduce((n, h) => n + portfolio.dividendsOn(h, { from: last.price_date, to: today, splits: splits.filter((s) => s.code === h.code), dividends: dividends.filter((d) => d.code === h.code) }), 0);
}
// ADR-059: what is held in either record, and its dividends since the first: { held: [{ lei, name, ticker, code }], since, dividends }.
async function heldDividends() {
  const { main, old } = await records();
  if (!main.length) return { held: [], since: null, dividends: [] };
  const byLei = new Map((await factorTable()).rows.map((r) => [r.lei, r]));
  const held = [...new Map([main[0], old[0]].filter(Boolean).flatMap((p) => p.holdings).map((h) => [h.lei, h])).values()].map(({ lei, name, ticker }) => {
    const now = (byLei.get(lei) || {}).ticker || ticker;
    return { lei, name, ticker: now, code: eodhdCode(now) };
  }).filter((h) => h.code);
  const since = main[main.length - 1].price_date;
  return { held, since, dividends: (await priceStore.dividendsFor(held.map((h) => h.code))).filter((d) => d.date > since) };
}
async function checkDividends(opts = {}) {
  return dividendCheck.checkNew({ ...await heldDividends(), rates: ratesOn, cacheStore, ...opts });
}
async function dividendDoubts() {
  const { held, dividends } = await heldDividends();
  const byCode = new Map(held.map(({ code, ...h }) => [code, h]));
  return (await dividendCheck.unconfirmed(dividends)).map(({ code, date, gbp, url }) => ({ ...byCode.get(code), ex_date: date, gbp, url }));
}
const portfolioAmount = (v) => (Number.isFinite(Number(v)) && Number(v) >= 1000 && Number(v) <= 1e9 ? Number(v) : null);
// Both records, newest first (ADR-058): the portfolio (`main`), which goes on from what was held under the old rules, and those
// rules carried on by themselves (`old`).
async function records() {
  const all = await portfolioStore.list();
  const [months, old] = [all.filter((p) => !p.quarter.includes('Q')), all.filter((p) => p.quarter.includes('Q'))];
  const first = months.length ? months[months.length - 1].price_date : '9999';
  return { main: [...months, ...old.filter((p) => p.price_date < first)], old, months };
}
const heldInputs = async (last, rows, today) => ({ held: (await heldNow(last, rows, today)).map((h) => ({ ...h, since: h.since || last.price_date })), cash: last.cash + await dividendsSince(last, rows, today) });
// The saved rebalances and, once a month has a closing price and no rebalance, the one proposed. Its id stands for exactly
// what would be saved, so accepting can't save something else. The four ranks aren't shown and move by a point whenever another
// company's figures are read, so they are left out; so are the checks.
async function portfolioNow(amount) {
  const { rows } = await factorTable();
  const { main: saved, old, months } = await records();
  const today = rows.reduce((max, r) => (r.as_of.price > max ? r.as_of.price : max), '');
  const base = {
    enabled: portfolioStore.enabled, rules: portfolio.MONTHLY, saved, track: saved.length ? await trackNow(saved, rows) : null,
    old_rules: months.length && old.length ? (({ value, return: total, costs }) => ({ value, return: total, costs }))(await trackNow(old, rows)) : null,
    index_error: priceStatus.indexError || null, due: false, next: today ? portfolio.nextMonth(today) : null, proposal: null, rejected: [],
    dividend_doubts: await dividendDoubts(),
  };
  const [last] = saved;
  if (!today || (last && portfolio.monthOf(today) <= portfolio.monthOf(last.price_date))) return base;
  const month = portfolio.monthOf(today);
  const decided = await portfolioChecks.decisions();
  const now = new Map(decided.filter((d) => d.month === month).map((d) => [d.lei, d]));
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  const rejected = [...now.values()].filter((d) => d.verdict === 'reject' && byLei.has(d.lei));
  const result = portfolio.monthly({ rows, today, amount, rejected: new Set(rejected.map((d) => d.lei)), ...(last ? await heldInputs(last, rows, today) : {}) });
  const id = crypto.createHash('sha256').update(JSON.stringify([today, { ...result, holdings: result.holdings && result.holdings.map(({ ranks, ...h }) => h) }])).digest('hex').slice(0, 16);
  const looked = result.problem ? {} : await portfolioChecks.look(result.new_companies.map((lei) => byLei.get(lei)), { cacheStore, priceStore, today, codeOf: (r) => eodhdCode(r.ticker) });
  const checks = Object.fromEntries(Object.entries(looked).map(([lei, c]) => {
    const before = decided.find((d) => d.lei === lei && d.month < month);
    return [lei, { ...c, verdict: (now.get(lei) || {}).verdict || null, reason: (now.get(lei) || {}).reason || '', ...(before && { before }) }];
  }));
  return { ...base, due: true, rejected: rejected.map((d) => ({ lei: d.lei, name: byLei.get(d.lei).name, reason: d.reason })), proposal: { id, quarter: month, price_date: today, ...result, checks } };
}
// The old rules' rebalance, saved beside the first one accepted in each quarter (ADR-058). Null when it isn't due.
async function oldRulesNow() {
  const { rows } = await factorTable();
  const { old: [last] } = await records();
  const today = rows.reduce((max, r) => (r.as_of.price > max ? r.as_of.price : max), '');
  if (!last || portfolio.quarterOf(today) <= last.quarter) return null;
  const result = portfolio.rebalance({ rows, ...await heldInputs(last, rows, today) });
  return result.problem ? null : { quarter: portfolio.quarterOf(today), price_date: today, rules: portfolio.RULES, result };
}

// ADR-053: the daily record since the first saved rebalance.
async function trackNow(saved, rows) {
  const tickers = new Map(saved.flatMap((p) => p.holdings).map((h) => [h.lei, h.ticker]));
  for (const r of rows) if (tickers.has(r.lei)) tickers.set(r.lei, r.ticker);
  const codes = new Map([...tickers].filter(([, t]) => t).map(([lei, t]) => [lei, eodhdCode(t)]));
  const list = [...codes.values()];
  const from = addDays(saved[saved.length - 1].price_date, -10); // the index and rates may have no close on the day itself
  const [stored, splits, latest, dividends] = await Promise.all([priceStore.series([...list, INDEX_CODE, ...FX_CODES], from), priceStore.splitsFor(list), priceStore.latest(list), priceStore.dividendsFor(list)]);
  const series = new Map();
  for (const [lei, code] of codes) {
    const s = stored.get(code);
    if (!s) continue;
    // shortcut: today's trading currency for the whole record, store it by day if a held line ever changes currency.
    const { currency } = latest.get(code);
    const rates = FX_CODES.map((c) => [c.slice(3, 6), stored.has(c) ? market.align(stored.get(c), s.dates) : []]);
    const closes = s.closes.map((c, i) => factors.convert(c, currency, 'GBP', { GBP: 1, ...Object.fromEntries(rates.map(([cur, v]) => [cur, v[i]])) }));
    const known = closes.map((c, i) => i).filter((i) => closes[i] !== null);
    if (known.length) series.set(lei, { dates: known.map((i) => s.dates[i]), closes: known.map((i) => closes[i]) });
  }
  return portfolio.track({
    saved: [...saved].reverse(), series, index: stored.get(INDEX_CODE) || { dates: [], closes: [] },
    splits: new Map([...codes].map(([lei, code]) => [lei, splits.filter((s) => s.code === code)])),
    dividends: new Map([...codes].map(([lei, code]) => [lei, dividends.filter((d) => d.code === code)])),
  });
}
// ADR-053: what is held, for the digests: [{ lei, name, problem }], problem being why it can't be kept (null: it can).
// Null when it can't be worked out just now, so a digest still goes out without it.
async function digestHoldings() {
  try {
    const { main: [last] } = await records();
    if (!last) return [];
    const byLei = new Map((await factorTable()).rows.map((r) => [r.lei, r]));
    return last.holdings.map(({ lei, name }) => ({ lei, name, problem: portfolio.ineligible(byLei.get(lei)) }));
  } catch (err) {
    console.error('Holdings for the digest failed:', err.message || err);
    return null;
  }
}

module.exports = { checkDividends, statementsSaved, digestHoldings, portfolioNow, oldRulesNow, portfolioAmount, factorTable, refreshFactors, listCompanies, extractionPlan, handleMessage, tokenMatches, ipAllowed, requestToken, writesAllowed };
