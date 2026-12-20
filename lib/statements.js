// Normalised financial statements for operating companies (ADR-018): the
// fixed line template, save_statements validation and the one-off
// adjustments that turn reported profit into normalised profit. Pure
// functions; ESEF parsing lives in lib/esef.js, storage in lib/statementsStore.js.
const { isFcaArtefactUrl, validDate } = require('./figures');

// id -> [label, statement, IFRS concepts tried in order for ESEF]. A concept is a
// name, a list of names to add up (all must be tagged), or { wider, note } for a
// broader concept that fills the line but is flagged. After the list, lib/esef.js
// tries company-specific concepts the filing anchors as wider than a listed name.
// Amounts are millions of the filing's currency; eps_* are pence/cents;
// weighted_shares is millions. Costs and tax keep the IFRS sign (a charge is positive).
const LINES = {
  revenue: ['Revenue', 'income', ['Revenue', 'RevenueFromContractsWithCustomers']],
  gross_profit: ['Gross profit', 'income', ['GrossProfit']],
  operating_profit: ['Operating profit', 'income', ['ProfitLossFromOperatingActivities']],
  finance_income: ['Finance income', 'income', ['FinanceIncome']],
  finance_costs: ['Finance costs', 'income', ['FinanceCosts']],
  associates: ['Share of associates and JVs', 'income', ['ShareOfProfitLossOfAssociatesAndJointVenturesAccountedForUsingEquityMethod']],
  pre_tax_profit: ['Profit before tax', 'income', ['ProfitLossBeforeTax']],
  tax: ['Tax charge', 'income', ['IncomeTaxExpenseContinuingOperations']],
  profit: ['Profit for the period', 'income', ['ProfitLoss']],
  profit_to_owners: ['Profit attributable to owners', 'income', ['ProfitLossAttributableToOwnersOfParent']],
  weighted_shares: ['Weighted average shares (m)', 'income', ['WeightedAverageShares']],
  eps_basic: ['Basic EPS', 'income', ['BasicEarningsLossPerShare', 'BasicEarningsLossPerShareFromContinuingOperations']],
  eps_diluted: ['Diluted EPS', 'income', ['DilutedEarningsLossPerShare', 'DilutedEarningsLossPerShareFromContinuingOperations']],
  goodwill: ['Goodwill', 'balance', ['Goodwill']],
  intangibles: ['Goodwill and intangibles', 'balance', ['IntangibleAssetsAndGoodwill', ['Goodwill', 'IntangibleAssetsOtherThanGoodwill']]],
  ppe: ['Property, plant and equipment', 'balance', ['PropertyPlantAndEquipment',
    { wider: 'PropertyPlantAndEquipmentIncludingRightofuseAssets', note: 'includes right-of-use assets' }]],
  right_of_use: ['Right-of-use assets', 'balance', ['RightofuseAssets']],
  non_current_assets: ['Non-current assets', 'balance', ['NoncurrentAssets']],
  inventories: ['Inventories', 'balance', ['Inventories']],
  cash: ['Cash and cash equivalents', 'balance', ['CashAndCashEquivalents']],
  current_assets: ['Current assets', 'balance', ['CurrentAssets']],
  total_assets: ['Total assets', 'balance', ['Assets']],
  borrowings_current: ['Borrowings (current)', 'balance', ['CurrentBorrowingsAndCurrentPortionOfNoncurrentBorrowings', 'ShorttermBorrowings']],
  borrowings_non_current: ['Borrowings (non-current)', 'balance', ['NoncurrentPortionOfNoncurrentBorrowings', 'LongtermBorrowings']],
  leases_current: ['Lease liabilities (current)', 'balance', ['CurrentLeaseLiabilities']],
  leases_non_current: ['Lease liabilities (non-current)', 'balance', ['NoncurrentLeaseLiabilities']],
  current_liabilities: ['Current liabilities', 'balance', ['CurrentLiabilities']],
  non_current_liabilities: ['Non-current liabilities', 'balance', ['NoncurrentLiabilities']],
  total_liabilities: ['Total liabilities', 'balance', ['Liabilities']],
  equity: ['Total equity', 'balance', ['Equity']],
  equity_to_owners: ['Equity attributable to owners', 'balance', ['EquityAttributableToOwnersOfParent']],
  shares_outstanding: ['Shares in issue at period end, excluding treasury (m)', 'balance', ['NumberOfSharesOutstanding']],
  operating_cash_flow: ['Cash from operating activities', 'cash', ['CashFlowsFromUsedInOperatingActivities']],
  capex_ppe: ['Purchase of PP&E', 'cash', ['PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities']],
  capex_intangibles: ['Purchase of intangibles', 'cash', ['PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities']],
  investing_cash_flow: ['Cash from investing activities', 'cash', ['CashFlowsFromUsedInInvestingActivities']],
  dividends_paid: ['Dividends paid', 'cash', ['DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid']],
  financing_cash_flow: ['Cash from financing activities', 'cash', ['CashFlowsFromUsedInFinancingActivities']],
  // Non-cash charges from the cash flow reconciliation: EBITDA and "add" rules use them (ADR-021).
  depreciation_amortisation: ['Depreciation and amortisation', 'cash', ['AdjustmentsForDepreciationAndAmortisationExpense', ['AdjustmentsForDepreciationExpense', 'AdjustmentsForAmortisationExpense']]],
  impairment: ['Impairment losses', 'cash', ['AdjustmentsForImpairmentLossReversalOfImpairmentLossRecognisedInProfitOrLoss']],
  share_based_payments: ['Share-based payments', 'cash', ['AdjustmentsForSharebasedPayments']],
  // The company's own adjusted figures as it states them; never tagged, Claude reads them. They check the bridge.
  stated_ebitda: ['Company adjusted EBITDA', 'stated', []],
  stated_operating_profit: ['Company adjusted operating profit', 'stated', []],
  stated_pre_tax_profit: ['Company adjusted profit before tax', 'stated', []],
  stated_profit: ['Company adjusted profit after tax', 'stated', []],
  stated_eps: ['Company adjusted basic EPS', 'stated', []],
};
const LINE_IDS = Object.keys(LINES);
const CURRENCIES = ['GBP', 'USD', 'EUR'];
const PERIOD_TYPES = ['annual', 'half-year'];
const MAX_ADJUSTMENTS = 30;
const MAX_NAME = 80;
const MAX_RULES = 20;
// Lines an "add" rule can take its amount from, each period.
const ADDABLE_LINES = ['share_based_payments', 'impairment', 'depreciation_amortisation'];

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);

// Returns { row } ready to store (lines still Claude's only; ESEF lines are merged
// by the caller) or { error } with a message for Claude.
function validateStatements(input) {
  const a = input || {};
  if (!isFcaArtefactUrl(a.filing_url)) return { error: 'filing_url must be an FCA filing link (https://data.fca.org.uk/artefacts/...), as returned by search_reports.' };
  if (!validDate(a.period_end)) return { error: 'period_end must be a real past date, YYYY-MM-DD.' };
  if (!PERIOD_TYPES.includes(a.period_type)) return { error: `period_type must be one of: ${PERIOD_TYPES.join(', ')}.` };
  if (a.currency !== undefined && !CURRENCIES.includes(a.currency)) return { error: `currency must be one of: ${CURRENCIES.join(', ')}.` };

  const linesIn = a.lines === undefined ? [] : a.lines;
  if (!Array.isArray(linesIn)) return { error: 'lines must be a list of { id, value }.' };
  const lines = {};
  for (const l of linesIn) {
    const id = l && l.id;
    if (!LINES[id]) return { error: `Unknown line "${id}". Lines: ${LINE_IDS.join(', ')}.` };
    if (lines[id]) return { error: `Line "${id}" is given twice.` };
    if (!isNum(l.value)) return { error: `Line "${id}" needs a numeric value.` };
    lines[id] = { value: l.value, source: 'claude' };
  }

  const adjIn = a.adjustments === undefined ? [] : a.adjustments;
  if (!Array.isArray(adjIn) || adjIn.length > MAX_ADJUSTMENTS) return { error: `adjustments must be a list of at most ${MAX_ADJUSTMENTS}.` };
  const adjustments = [];
  for (const j of adjIn) {
    const name = j && typeof j.name === 'string' ? j.name.trim() : '';
    if (!name || name.length > MAX_NAME) return { error: `Each adjustment needs a name of 1 to ${MAX_NAME} characters.` };
    if (!isNum(j.amount)) return { error: `Adjustment "${name}" needs a numeric amount.` };
    if (j.tax_effect !== undefined && !isNum(j.tax_effect)) return { error: `Adjustment "${name}": tax_effect must be a number.` };
    for (const flag of ['below_operating_profit', 'in_depreciation']) {
      if (j[flag] !== undefined && typeof j[flag] !== 'boolean') return { error: `Adjustment "${name}": ${flag} must be true or false.` };
    }
    adjustments.push({ name, amount: j.amount, tax_effect: j.tax_effect || 0, below_operating_profit: Boolean(j.below_operating_profit), in_depreciation: Boolean(j.in_depreciation) });
  }

  return { row: { filing_url: a.filing_url, period_end: a.period_end, period_type: a.period_type, currency: a.currency || null, lines, adjustments } };
}

const round = (v) => Math.round(v * 100) / 100;

// Your own adjustments: standing rules per company, applied to every period (ADR-021).
//   { type: 'reverse', item, tax_rate? }  undo a company adjustment by its name (any case), i.e. treat it as ordinary;
//     its tax comes off too: the item's own tax_effect, else amount x tax_rate%.
//   { type: 'add', line, name, sign?, tax_rate?, below_operating_profit?, in_depreciation? }  adjust by a statement
//     line's value each period (sign 1 adds it back, -1 deducts it), taxed at tax_rate%.
// Returns { rules } or { error }.
function validateRules(input) {
  if (!Array.isArray(input) || input.length > MAX_RULES) return { error: `rules must be a list of at most ${MAX_RULES}.` };
  const rules = [];
  for (const [i, r] of input.entries()) {
    const at = `Rule ${i + 1}`;
    if (!r || typeof r !== 'object') return { error: `${at} must be an object.` };
    if (r.tax_rate !== undefined && !(isNum(r.tax_rate) && r.tax_rate >= 0 && r.tax_rate <= 100)) return { error: `${at}: tax_rate must be a percentage from 0 to 100.` };
    const tax_rate = r.tax_rate || 0;
    if (r.type === 'reverse') {
      const item = typeof r.item === 'string' ? r.item.trim() : '';
      if (!item || item.length > MAX_NAME) return { error: `${at}: item must be the name of a company adjustment (1 to ${MAX_NAME} characters).` };
      rules.push({ type: 'reverse', item, tax_rate });
    } else if (r.type === 'add') {
      if (!ADDABLE_LINES.includes(r.line)) return { error: `${at}: line must be one of ${ADDABLE_LINES.join(', ')}.` };
      const name = typeof r.name === 'string' && r.name.trim() ? r.name.trim() : LINES[r.line][0];
      if (name.length > MAX_NAME) return { error: `${at}: name is longer than ${MAX_NAME} characters.` };
      if (r.sign !== undefined && r.sign !== 1 && r.sign !== -1) return { error: `${at}: sign must be 1 (add back) or -1 (deduct).` };
      for (const flag of ['below_operating_profit', 'in_depreciation']) {
        if (r[flag] !== undefined && typeof r[flag] !== 'boolean') return { error: `${at}: ${flag} must be true or false.` };
      }
      rules.push({ type: 'add', line: r.line, name, sign: r.sign || 1, tax_rate, below_operating_profit: Boolean(r.below_operating_profit), in_depreciation: Boolean(r.in_depreciation) });
    } else {
      return { error: `${at}: type must be "reverse" or "add".` };
    }
  }
  return { rules };
}

const MEASURES = ['ebitda', 'operating_profit', 'pre_tax_profit', 'profit', 'profit_to_owners', 'eps'];

// Reported -> company adjusted -> your adjusted, for one stored period.
// An adjustment's amount is added back (a charge positive, a gain negative) and its tax_effect taken off after tax.
// EBITDA = operating profit + depreciation and amortisation, so items inside D&A (in_depreciation) don't move it.
// Returns { reported, company, self, stated, check, own_items, not_applied } with only what the lines allow.
function bridge({ lines = {}, adjustments = [] }, rules = []) {
  const v = (id) => (lines[id] && isNum(lines[id].value) ? lines[id].value : null);
  const own = [];
  const notApplied = [];
  for (const r of rules) {
    if (r.type === 'reverse') {
      const j = adjustments.find((a) => a.name.toLowerCase() === r.item.toLowerCase());
      if (!j) { notApplied.push({ rule: r, reason: 'no company adjustment of that name this period' }); continue; }
      own.push({ name: `Reverse: ${j.name}`, amount: -j.amount, tax_effect: -(j.tax_effect || (j.amount * r.tax_rate) / 100),
        below_operating_profit: j.below_operating_profit, in_depreciation: Boolean(j.in_depreciation) });
    } else {
      const value = v(r.line);
      if (value === null) { notApplied.push({ rule: r, reason: `no ${LINES[r.line][0].toLowerCase()} saved this period` }); continue; }
      const amount = r.sign * value;
      own.push({ name: r.name, amount, tax_effect: (amount * r.tax_rate) / 100, below_operating_profit: r.below_operating_profit, in_depreciation: r.in_depreciation });
    }
  }
  const effect = (items) => {
    const sum = (keep, f = (j) => j.amount) => items.filter(keep).reduce((t, j) => t + f(j), 0);
    const pat = sum(() => true, (j) => j.amount - (j.tax_effect || 0));
    return { ebitda: sum((j) => !j.below_operating_profit && !j.in_depreciation), operating_profit: sum((j) => !j.below_operating_profit),
      pre_tax_profit: sum(() => true), profit: pat, profit_to_owners: pat }; // shortcut: adjustments treated as wholly the owners'
  };
  const reported = {
    ebitda: v('operating_profit') !== null && v('depreciation_amortisation') !== null ? v('operating_profit') + v('depreciation_amortisation') : null,
    operating_profit: v('operating_profit'), pre_tax_profit: v('pre_tax_profit'), profit: v('profit'), profit_to_owners: v('profit_to_owners'),
  };
  const step = (from, e) => Object.fromEntries(Object.keys(e).map((k) => [k, from[k] === null ? null : from[k] + e[k]]));
  const company = step(reported, effect(adjustments));
  const self = step(company, effect(own));
  // EPS from profit to owners over weighted shares, else reported basic EPS scaled by the change in profit to owners.
  const eps = (p) => {
    if (p.profit_to_owners === null) return null;
    if (v('weighted_shares')) return (p.profit_to_owners / v('weighted_shares')) * 100;
    return v('eps_basic') !== null && v('profit_to_owners') ? v('eps_basic') * (p.profit_to_owners / v('profit_to_owners')) : null;
  };
  company.eps = eps(company);
  self.eps = eps(self);
  reported.eps = v('eps_basic');
  const tidy = (o) => Object.fromEntries(MEASURES.filter((k) => o[k] !== null && o[k] !== undefined).map((k) => [k, round(o[k])]));
  const stated = tidy({ ebitda: v('stated_ebitda'), operating_profit: v('stated_operating_profit'), pre_tax_profit: v('stated_pre_tax_profit'), profit: v('stated_profit'), eps: v('stated_eps') });
  const c = tidy(company);
  // Company's stated figure less what its own adjustments give: non-zero means a missing or mis-signed item.
  const check = Object.fromEntries(Object.keys(stated).filter((k) => c[k] !== undefined).map((k) => [k, round(stated[k] - c[k])]));
  return { reported: tidy(reported), company: c, self: tidy(self), stated, check, own_items: own.map((j) => ({ ...j, amount: round(j.amount), tax_effect: round(j.tax_effect) })), not_applied: notApplied };
}

// Puts readEsef's lines into a validated row (mutates it). Exact tags beat Claude's
// values (with a warning when they differ); a flagged (approx) tag only fills a gap.
function mergeEsef(row, esef) {
  row.warnings = row.warnings || [];
  for (const [id, l] of Object.entries(esef.lines)) {
    const given = row.lines[id];
    if (given && l.approx) continue;
    if (given && Math.abs(given.value - l.value) > Math.max(0.5, Math.abs(l.value) * 0.005)) {
      row.warnings.push(`${LINES[id][0]}: you gave ${given.value}, the XBRL tag says ${l.value}; the tag was used.`);
    }
    row.lines[id] = l;
  }
  row.currency = esef.currency;
  row.warnings.push(...esef.warnings);
  return row;
}

// For the page: [id, label, statement] in display order.
const TEMPLATE = LINE_IDS.map((id) => [id, LINES[id][0], LINES[id][1]]);

// Financial ratios worked out in the app from the saved lines, so Claude never has to (ADR-022).
// [id, label, group, unit, fn(flows, closing balances), needs a year]. Margins use the period's own flows. Ratios
// marked as needing a year (flows against balances, and dividends, which fall unevenly between halves) use an
// annual period's own flows or, for a half-year, the last twelve months (previous annual + this half - the same
// half a year earlier); they are left out when those periods aren't saved.
const FLOW_STATEMENTS = new Set(['income', 'cash']);
const DAY_MS = 86400000;
const RATIOS = [
  ['gross_margin', 'Gross margin', 'Profitability', 'pct', (f) => div(f.gross_profit, f.revenue)],
  ['ebitda_margin', 'EBITDA margin', 'Profitability', 'pct', (f) => div(ebitda(f), f.revenue)],
  ['operating_margin', 'Operating margin', 'Profitability', 'pct', (f) => div(f.operating_profit, f.revenue)],
  ['pretax_margin', 'Pre-tax margin', 'Profitability', 'pct', (f) => div(f.pre_tax_profit, f.revenue)],
  ['net_margin', 'Net margin', 'Profitability', 'pct', (f) => div(f.profit, f.revenue)],
  ['fcf_margin', 'Free cash flow margin', 'Profitability', 'pct', (f) => div(fcf(f), f.revenue)],
  ['tax_rate', 'Effective tax rate', 'Profitability', 'pct', (f) => div(f.tax, f.pre_tax_profit)],
  ['roa', 'Return on assets', 'Profitability', 'pct', (f, b) => div(f.profit, totalAssets(b)), true],
  ['roe', 'Return on equity', 'Profitability', 'pct', (f, b) => div(f.profit_to_owners, b.equity_to_owners), true],
  ['roic', 'Return on invested capital', 'Profitability', 'pct', (f, b) => {
    const rate = div(f.tax, f.pre_tax_profit);
    return rate === null || rate < 0 || rate > 1 ? null : div(f.operating_profit * (1 - rate), investedCapital(b));
  }, true],
  ['asset_turnover', 'Asset turnover', 'Efficiency', 'x', (f, b) => div(f.revenue, totalAssets(b)), true],
  ['inventory_turnover', 'Inventory turnover', 'Efficiency', 'x', (f, b) => (isNum(f.revenue) && isNum(f.gross_profit) ? div(f.revenue - f.gross_profit, b.inventories) : null), true],
  ['current_ratio', 'Current ratio', 'Liquidity', 'x', (f, b) => div(b.current_assets, b.current_liabilities)],
  ['quick_ratio', 'Quick ratio', 'Liquidity', 'x', (f, b) => (isNum(b.current_assets) && isNum(b.inventories) ? div(b.current_assets - b.inventories, b.current_liabilities) : null)],
  ['cash_ratio', 'Cash ratio', 'Liquidity', 'x', (f, b) => div(b.cash, b.current_liabilities)],
  ['cfo_current_liabilities', 'Operating cash flow / current liabilities', 'Liquidity', 'pct', (f, b) => div(f.operating_cash_flow, b.current_liabilities), true],
  ['net_debt', 'Net debt (incl. leases)', 'Leverage', 'm', (f, b) => netDebt(b)],
  ['net_debt_ebitda', 'Net debt / EBITDA', 'Leverage', 'x', (f, b) => divPos(netDebt(b), ebitda(f)), true],
  ['net_debt_ebitda_capex', 'Net debt / (EBITDA − capex)', 'Leverage', 'x', (f, b) => divPos(netDebt(b), isNum(ebitda(f)) && isNum(capex(f)) ? ebitda(f) - capex(f) : null), true],
  ['debt_ebitda', 'Total debt / EBITDA', 'Leverage', 'x', (f, b) => divPos(debt(b), ebitda(f)), true],
  ['gearing', 'Net debt / equity', 'Leverage', 'pct', (f, b) => divPos(netDebt(b), b.equity)],
  ['fcf_debt', 'Free cash flow / total debt', 'Leverage', 'x', (f, b) => div(fcf(f), debt(b)), true],
  ['cfo_debt', 'Operating cash flow / total debt', 'Leverage', 'x', (f, b) => div(f.operating_cash_flow, debt(b)), true],
  ['interest_cover', 'Operating profit / finance costs', 'Coverage', 'x', (f) => divPos(f.operating_profit, f.finance_costs)],
  ['ebitda_interest', 'EBITDA / finance costs', 'Coverage', 'x', (f) => divPos(ebitda(f), f.finance_costs)],
  ['cfo_interest', 'Operating cash flow / finance costs', 'Coverage', 'x', (f) => divPos(f.operating_cash_flow, f.finance_costs)],
  ['dividend_cover', 'Dividend cover (earnings)', 'Coverage', 'x', (f) => divPos(f.profit_to_owners, f.dividends_paid), true],
  ['cash_dividend_cover', 'Dividend cover (free cash flow)', 'Coverage', 'x', (f) => divPos(fcf(f), f.dividends_paid), true],
  ['payout_ratio', 'Payout ratio', 'Coverage', 'pct', (f) => divPos(f.dividends_paid, f.profit_to_owners), true],
];
const div = (a, b) => (isNum(a) && isNum(b) && b !== 0 ? a / b : null);
// For ratios that mean nothing on a negative or zero base (e.g. debt / negative EBITDA).
const divPos = (a, b) => (isNum(b) && b > 0 ? div(a, b) : null);
const sum = (...xs) => (xs.every(isNum) ? xs.reduce((t, x) => t + x, 0) : null);
const ebitda = (f) => sum(f.operating_profit, f.depreciation_amortisation);
const capex = (f) => sum(f.capex_ppe, f.capex_intangibles ?? 0);
const fcf = (f) => (isNum(f.operating_cash_flow) && isNum(capex(f)) ? f.operating_cash_flow - capex(f) : null);
const totalAssets = (b) => b.total_assets ?? sum(b.non_current_assets, b.current_assets);
const debt = (b) => sum(b.borrowings_current ?? 0, b.borrowings_non_current, b.leases_current ?? 0, b.leases_non_current ?? 0);
const netDebt = (b) => (isNum(debt(b)) && isNum(b.cash) ? debt(b) - b.cash : null);
const investedCapital = (b) => sum(b.equity, netDebt(b));

const lineValues = (r) => Object.fromEntries(Object.entries(r.lines || {}).filter(([, l]) => isNum(l.value)).map(([id, l]) => [id, l.value]));

// A year of flows for a period: its own if annual; for a half-year the last twelve months
// (previous annual + this half - the same half a year earlier), or null when those aren't saved.
function yearFlows(row, rows) {
  if (row.period_type === 'annual') return { f: lineValues(row), basis: 'annual' };
  const flowIds = LINE_IDS.filter((id) => FLOW_STATEMENTS.has(LINES[id][1]) && !['weighted_shares', 'eps_basic', 'eps_diluted'].includes(id));
  const end = Date.parse(row.period_end);
  const monthsBefore = (r, m) => Math.abs(end - Date.parse(r.period_end) - m * 30.44 * DAY_MS) < 20 * DAY_MS;
  const fy = rows.find((r) => r.lei === row.lei && r.period_type === 'annual' && monthsBefore(r, 6));
  const prior = rows.find((r) => r.lei === row.lei && r.period_type === row.period_type && monthsBefore(r, 12));
  if (!fy || !prior) return { f: null, basis: null };
  const [b, y, p] = [lineValues(row), lineValues(fy), lineValues(prior)];
  return { f: Object.fromEntries(flowIds.filter((id) => isNum(y[id]) && isNum(b[id]) && isNum(p[id])).map((id) => [id, y[id] + b[id] - p[id]])), basis: 'ltm' };
}
const round4 = (v) => Math.round(v * 1e4) / 1e4; // plenty for display, and short for Claude

function ratios(row, rows) {
  const b = lineValues(row);
  const { f, basis } = yearFlows(row, rows);
  const out = {};
  for (const [id, , , , fn, year] of RATIOS) {
    const v = year ? (f ? fn(f, b) : null) : fn(b, b);
    if (isNum(v)) out[id] = round4(v);
  }
  return { basis, values: out };
}

// Valuation at a share price (ADR-023). price is in the statements' currency, major units (pounds, not pence).
// Market cap = price x shares in issue at the period end; failing that the weighted average, then profit to
// owners / basic EPS (both approximate). EV = market cap + net debt (incl. leases) + non-controlling interests.
// P/E, sales, cash flow and yield need a year of flows, as the ratios do; P/B needs only the balance sheet.
const VALUATION = [
  ['pe', 'Price / earnings', (f, b, m) => divPos(m, f && f.profit_to_owners)],
  ['price_sales', 'Price / sales', (f, b, m) => divPos(m, f && f.revenue)],
  ['price_book', 'Price / book value', (f, b, m) => divPos(m, b.equity_to_owners)],
  ['price_tangible_book', 'Price / tangible book value', (f, b, m) => divPos(m, isNum(b.equity_to_owners) && isNum(b.intangibles) ? b.equity_to_owners - b.intangibles : null)],
  ['price_cash_flow', 'Price / operating cash flow', (f, b, m) => divPos(m, f && f.operating_cash_flow)],
  ['price_fcf', 'Price / free cash flow', (f, b, m) => divPos(m, f && fcf(f))],
  ['dividend_yield', 'Dividend yield (dividends paid)', (f, b, m) => divPos(f && f.dividends_paid, m)],
  ['ev_sales', 'EV / sales', (f, b, m, ev) => divPos(ev, f && f.revenue)],
  ['ev_ebit', 'EV / operating profit', (f, b, m, ev) => divPos(ev, f && f.operating_profit)],
  ['ev_ebitda', 'EV / EBITDA', (f, b, m, ev) => divPos(ev, f && ebitda(f))],
];
const VALUATION_TEMPLATE = VALUATION.map(([id, label]) => [id, label, id === 'dividend_yield' ? 'pct' : 'x']);

function valuation(row, rows, price) {
  const b = lineValues(row);
  const { f, basis } = yearFlows(row, rows);
  const [shares, sharesFrom] = isNum(b.shares_outstanding) ? [b.shares_outstanding, 'shares in issue']
    : isNum(b.weighted_shares) ? [b.weighted_shares, 'weighted average shares (approximate)']
      : isNum(b.profit_to_owners) && isNum(b.eps_basic) && b.eps_basic > 0 ? [(b.profit_to_owners / b.eps_basic) * 100, 'profit to owners / basic EPS (approximate)']
        : [null, null];
  if (!isNum(price) || !shares) return { basis, error: shares ? 'No share price.' : 'No share count saved for this period.' };
  const marketCap = price * shares;
  const nci = isNum(b.equity) && isNum(b.equity_to_owners) ? b.equity - b.equity_to_owners : 0;
  const ev = isNum(netDebt(b)) ? marketCap + netDebt(b) + nci : null;
  const values = {};
  for (const [id, , fn] of VALUATION) {
    const v = fn(f, b, marketCap, ev);
    if (isNum(v)) values[id] = round4(v);
  }
  return { basis, shares: round4(shares), shares_from: sharesFrom, market_cap: round4(marketCap), enterprise_value: ev === null ? null : round4(ev), values };
}
const RATIO_TEMPLATE = RATIOS.map(([id, label, group, unit]) => [id, label, group, unit]);

module.exports = { RATIO_TEMPLATE, ratios, VALUATION_TEMPLATE, valuation, LINES, LINE_IDS, TEMPLATE, ADDABLE_LINES, MEASURES, mergeEsef, CURRENCIES, PERIOD_TYPES, validateStatements, validateRules, bridge };
