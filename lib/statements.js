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
  operating_cash_flow: ['Cash from operating activities', 'cash', ['CashFlowsFromUsedInOperatingActivities']],
  capex_ppe: ['Purchase of PP&E', 'cash', ['PurchaseOfPropertyPlantAndEquipmentClassifiedAsInvestingActivities']],
  capex_intangibles: ['Purchase of intangibles', 'cash', ['PurchaseOfIntangibleAssetsClassifiedAsInvestingActivities']],
  investing_cash_flow: ['Cash from investing activities', 'cash', ['CashFlowsFromUsedInInvestingActivities']],
  dividends_paid: ['Dividends paid', 'cash', ['DividendsPaidClassifiedAsFinancingActivities', 'DividendsPaid']],
  financing_cash_flow: ['Cash from financing activities', 'cash', ['CashFlowsFromUsedInFinancingActivities']],
};
const LINE_IDS = Object.keys(LINES);
const CURRENCIES = ['GBP', 'USD', 'EUR'];
const PERIOD_TYPES = ['annual', 'half-year'];
const MAX_ADJUSTMENTS = 30;
const MAX_NAME = 80;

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
    if (j.below_operating_profit !== undefined && typeof j.below_operating_profit !== 'boolean') return { error: `Adjustment "${name}": below_operating_profit must be true or false.` };
    adjustments.push({ name, amount: j.amount, tax_effect: j.tax_effect || 0, below_operating_profit: Boolean(j.below_operating_profit) });
  }

  return { row: { filing_url: a.filing_url, period_end: a.period_end, period_type: a.period_type, currency: a.currency || null, lines, adjustments } };
}

const round = (v) => Math.round(v * 100) / 100;

// Reported -> normalised: each adjustment's amount is added back (a one-off
// charge is positive, a one-off gain negative) and its tax_effect taken off.
// Returns only the figures it can work out from the stored lines.
function normalise({ lines = {}, adjustments = [] }) {
  const v = (id) => (lines[id] && isNum(lines[id].value) ? lines[id].value : null);
  const opAdj = adjustments.filter((j) => !j.below_operating_profit).reduce((s, j) => s + j.amount, 0);
  const allAdj = adjustments.reduce((s, j) => s + j.amount, 0);
  const netAdj = adjustments.reduce((s, j) => s + j.amount - (j.tax_effect || 0), 0);
  const out = { total_adjustments: round(allAdj) };
  if (v('operating_profit') !== null) out.operating_profit = round(v('operating_profit') + opAdj);
  if (v('pre_tax_profit') !== null) out.pre_tax_profit = round(v('pre_tax_profit') + allAdj);
  if (v('profit') !== null) out.profit = round(v('profit') + netAdj);
  // shortcut: every adjustment is treated as wholly the owners'; split out a non-controlling share if one ever matters.
  if (v('profit_to_owners') !== null) {
    const owners = v('profit_to_owners') + netAdj;
    out.profit_to_owners = round(owners);
    if (v('weighted_shares')) out.eps = round((owners / v('weighted_shares')) * 100);
    else if (v('eps_basic') !== null && v('profit_to_owners')) out.eps = round(v('eps_basic') * (owners / v('profit_to_owners')));
  }
  return out;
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

module.exports = { LINES, LINE_IDS, TEMPLATE, mergeEsef, CURRENCIES, PERIOD_TYPES, validateStatements, normalise };
