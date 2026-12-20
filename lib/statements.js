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
  // Non-cash charges from the cash flow reconciliation: EBITDA and "add" rules use them (ADR-021).
  depreciation_amortisation: ['Depreciation and amortisation', 'cash', ['AdjustmentsForDepreciationAndAmortisationExpense']],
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

module.exports = { LINES, LINE_IDS, TEMPLATE, ADDABLE_LINES, MEASURES, mergeEsef, CURRENCIES, PERIOD_TYPES, validateStatements, validateRules, bridge };
