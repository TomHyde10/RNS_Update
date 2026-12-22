// The parts of a valuation (ADR-042) read from one annual ESEF report: debt, leases, minority interests, cash,
// operating profit, depreciation, amortisation and dividends paid. Standard tags come first in reports, but many
// companies use their own ("greggsplc:AdjustmentsForDepreciationRightOfUseAssets"), so lines are matched on tag and label.

// What statementsStore.valuationLines fetches: a line whose tag or label matches (Postgres regular expression).
const WANTED = 'borrow|overdraft|FinancialLiabilities|bond|loan|debenture|lease|cash|controlling|minority|deprec|amorti|intangible|dividend|ProfitLossFromOperatingActivities|full:(Assets|CurrentAssets|NoncurrentAssets|CurrentLiabilities|ProfitLoss|ProfitLossFromContinuingOperations|ProfitLossAttributableToOwnersOfParent) ';

const DEBT = /borrowings|overdraft|bonds|debentures|loan notes|loans? (received|payable)|LoansReceived|bank loans?|interest-?bearing|DebtInstrumentsIssued|NotesAndDebentures/i;
const NOT_DEBT = /receivable|asset|held|associate|joint venture|JointVenture|investment|derivative|reserve|non-?debt|lease|equity/i;
const CASH = /^[^:]+:(CashAndCashEquivalents\w*|Cash|CashAtBank\w*|CashAndDeposits|CashAndBankBalances\w*|ShorttermDepositsNotClassifiedAsCashEquivalents)$/;
const NOT_CASH = /IfDifferent|IncludedIn|restricted/i;
// Loan costs and grants written off over time aren't depreciation of what the business runs on.
const NOT_DA = /debt|borrowing|financ|facilit|arrangement|grant|discount|issue cost|contract|premium|dividend/i;
const NOT_OWN_DIVIDEND = /controlling|minority|preference|perpetual|hybrid|received|subsidiar|per share|joint venture/i;
const has = (re) => (l) => re.test(l.concept) || re.test(l.label);

// lines: [{ statement, concept, label, kind, value }] of the report's own year, in whole currency units. A figure
// that can't be told is undefined.
function inputs(lines) {
  // One tag has one value per date, so a repeat (a note under the statement) is the same money. Subtotals would count twice.
  const seen = new Set();
  const single = lines.filter((l) => l.kind === 'line' && l.value != null && !seen.has(`${l.statement}|${l.concept}`) && seen.add(`${l.statement}|${l.concept}`));
  const of = (statement) => single.filter((l) => l.statement === statement);
  const sum = (list) => list.reduce((n, l) => n + Math.abs(l.value), 0);
  const balance = of('balance');
  const out = {};

  const cash = balance.filter((l) => CASH.test(l.concept) && !NOT_CASH.test(l.concept));
  if (cash.length) out.cash = sum(cash);
  if (balance.length) {
    const debt = balance.filter((l) => has(DEBT)(l) && !has(NOT_DEBT)(l) && !CASH.test(l.concept));
    // Unilever's borrowings are its "Financial liabilities" (leases included).
    out.debt = sum(debt.length ? debt : balance.filter((l) => /:(Current|Noncurrent)?FinancialLiabilities$/i.test(l.concept)));
    out.leases = sum(balance.filter((l) => /LeaseLiabilit/i.test(l.concept) || /^lease liabilit/i.test(l.label)));
    out.minorities = balance.filter((l) => /:NoncontrollingInterests$/i.test(l.concept) || /^(non-?controlling|minority) interests?/i.test(l.label)).reduce((n, l) => n + l.value, 0);
  }
  const ebit = lines.find((l) => l.statement === 'income' && l.concept === 'ifrs-full:ProfitLossFromOperatingActivities' && l.value != null);
  if (ebit) out.ebit = ebit.value;

  // For quality(): totals, so found by their standard tag alone.
  const tagged = (statement, concept) => (lines.find((l) => l.statement === statement && l.concept === `ifrs-full:${concept}` && l.value != null) || {}).value;
  const [fixed, current] = [tagged('balance', 'NoncurrentAssets'), tagged('balance', 'CurrentAssets')];
  // Continuing where given: a gain on selling a business isn't operating cash (Smiths 2026: £1.8bn).
  const profit = tagged('income', 'ProfitLossFromContinuingOperations') ?? tagged('income', 'ProfitLoss') ?? tagged('income', 'ProfitLossAttributableToOwnersOfParent');
  const totals = {
    // UK layouts often stop at net assets, with no total (Tesco), or tag net assets as the total (Johnson Service).
    assets: Math.max(tagged('balance', 'Assets') ?? 0, fixed !== undefined && current !== undefined ? fixed + current : 0) || undefined,
    currentLiabilities: tagged('balance', 'CurrentLiabilities'),
    operatingCash: tagged('cashflow', 'CashFlowsFromUsedInOperatingActivities'),
    profit,
  };
  for (const [k, v] of Object.entries(totals)) if (v !== undefined) out[k] = k === 'currentLiabilities' ? Math.abs(v) : v;

  // From the cash flow, or the income statement where that has the whole of it.
  const intangibles = balance.some((l) => /intangible/i.test(l.concept) && l.value);
  for (const statement of ['cashflow', 'income']) {
    const da = of(statement).filter((l) => has(/deprec|amorti/i)(l) && !has(NOT_DA)(l));
    const both = da.filter((l) => has(/deprec/i)(l) && has(/amorti/i)(l));
    const dep = da.filter((l) => has(/deprec/i)(l) && !both.includes(l));
    const amort = da.filter((l) => !both.includes(l) && !dep.includes(l));
    if (!both.length && !(dep.length && (amort.length || !intangibles))) continue;
    out.da = sum(da);
    if (!both.length && amort.length) out.amortisation = sum(amort);
    break;
  }

  const paid = of('cashflow').filter((l) => has(/dividends?.*paid|DividendsPaid/i)(l) && !has(NOT_OWN_DIVIDEND)(l));
  const owners = paid.filter((l) => /EquityHoldersOfParent|OwnersOfParent|OrdinaryShare/i.test(l.concept));
  if (paid.length) out.dividends = owners.length ? sum(owners) : Math.abs(paid[0].value);
  return out;
}

// marketValue and every input in the reporting currency. null: worked out, but not meaningful.
function multiples(v, marketValue, { financial = false } = {}) {
  const m = {};
  if (v.dividends !== undefined) m.dividend_yield = v.dividends / marketValue;
  if (financial || v.cash === undefined || v.debt === undefined) return m;
  m.ev = marketValue + v.debt + v.leases + v.minorities - v.cash;
  const over = (profit) => (m.ev > 0 && profit > 0 ? m.ev / profit : null);
  if (v.ebit === undefined) return m;
  m.ev_ebit = over(v.ebit);
  if (v.da !== undefined) m.ev_ebitda = over(v.ebit + v.da);
  if (v.amortisation !== undefined) m.ev_ebita = over(v.ebit + v.amortisation);
  return m;
}

// How good the business is (ADR-050), from one annual report: `v` its inputs(), `equity` and `earnings` the shareholders'.
// Banks and insurers get return on equity alone: their assets are customers' money.
function quality(v = {}, { equity, earnings }, { financial = false } = {}) {
  const m = {};
  if (financial) {
    if (equity > 0 && earnings !== undefined) m.return_on_equity = earnings / equity;
    return m;
  }
  if (!(v.assets > 0)) return m;
  const employed = v.assets - v.currentLiabilities;
  if (v.ebit !== undefined && employed > 0) m.return_on_capital = v.ebit / employed;
  if (v.operatingCash !== undefined && v.profit !== undefined) m.cash_backing = (v.operatingCash - v.profit) / v.assets;
  if (equity !== undefined) m.equity_ratio = equity / v.assets;
  return m;
}

module.exports = { WANTED, inputs, multiples, quality };
