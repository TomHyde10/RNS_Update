// The parts of a valuation (ADR-042) read from one annual report: debt, leases, minority interests, cash,
// operating profit, depreciation, amortisation and dividends paid. Standard tags come first in reports, but many
// companies use their own ("greggsplc:AdjustmentsForDepreciationRightOfUseAssets"), so lines are matched on tag and label.

// What statementsStore.valuationLines fetches: a line whose tag or label matches (Postgres regular expression).
const WANTED = 'borrow|overdraft|FinancialLiabilities|bond|loan|debenture|lease|cash|controlling|minority|deprec|amorti|intangible|dividend|ProfitLossFromOperatingActivities|full:(Assets|CurrentAssets|NoncurrentAssets|CurrentLiabilities|EquityAndLiabilities|Liabilities) ';

const DEBT = /borrowings|overdraft|bonds|debentures|loan notes|loans? (received|payable)|LoansReceived|bank loans?|interest-?bearing|DebtInstrumentsIssued|NotesAndDebentures/i;
const NOT_DEBT = /receivable|asset|held|associate|joint venture|JointVenture|investment|derivative|reserve|non-?debt|lease|equity/i;
const CASH = /^[^:]+:(CashAndCashEquivalents\w*|Cash|CashAtBank\w*|CashAndDeposits|CashAndBankBalances\w*|ShorttermDepositsNotClassifiedAsCashEquivalents)$/;
const NOT_CASH = /IfDifferent|IncludedIn|restricted/i;
// Loan costs and grants written off over time aren't depreciation of what the business runs on.
const NOT_DA = /debt|borrowing|financ|facilit|arrangement|grant|discount|issue cost|contract|premium|dividend/i;
// "Operating costs excluding depreciation" (QinetiQ) is the rest of the costs; "Amortisation excluding software" is amortisation.
const LEFT_OUT = /^((?!deprec|amorti).)*(excluding|before) ?(dep|amorti|acquisition)/i;
// Rent, which IFRS 16 counts as repaying a debt: money out that cash from operations leaves out.
const LEASE_PAID = /paid|payment|repay|principal|capital element|interest/i;
const NOT_LEASE_PAID = /other than|OtherThan|excluding|interest paid and|receiv|receipt|proceeds|incentive|sub-?lease|direct cost|adjustment|asset|borrowings|terminat|leasehold|improvement|profit|assignment/i;
const NOT_OWN_DIVIDEND = /preference|perpetual|hybrid|received|subsidiar|per share|joint venture/i;
const MINORITY = /controlling|minority/i;
const WITH_MINORITY = /holders.*and.*(controlling|minority)/i; // one line for both (HSBC)
const has = (re) => (l) => re.test(l.concept) || re.test(l.label);

// lines: [{ statement, concept, label, kind, value }] of the report's own year, in whole currency units. A figure
// that can't be told is undefined.
function inputs(lines) {
  // One tag has one value per date, so a repeat (a note under the statement) is the same money. Subtotals would count twice.
  // Lines without a tag are told apart by label and value, and those printed after the closing cash are a note, such as
  // Halma's net debt, which gives its rent again (ADR-064).
  const seen = new Set();
  const end = lines.findLastIndex((l) => l.statement === 'cashflow' && /:CashAndCashEquivalents/.test(l.concept));
  const single = lines.filter((l, i) => {
    if (l.kind !== 'line' || l.value == null || (!l.concept && l.statement === 'cashflow' && end >= 0 && i > end)) return false;
    const key = `${l.statement}|${l.concept || `${l.label}|${l.value}`}`;
    return !seen.has(key) && seen.add(key);
  });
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
  if (out.minorities && tagged('balance', 'EquityAndLiabilities') < 0) out.minorities *= -1; // B&M's layout: that side is printed negative
  const [fixed, current] = [tagged('balance', 'NoncurrentAssets'), tagged('balance', 'CurrentAssets')];
  const totals = {
    // UK layouts often stop at net assets, with no total (Tesco), or tag net assets as the total (Johnson Service).
    assets: Math.max(tagged('balance', 'Assets') ?? 0, fixed !== undefined && current !== undefined ? fixed + current : 0) || undefined,
    liabilities: tagged('balance', 'Liabilities'), // to check equity against
    currentLiabilities: tagged('balance', 'CurrentLiabilities'),
    operatingCash: tagged('cashflow', 'CashFlowsFromUsedInOperatingActivities'),
  };
  for (const [k, v] of Object.entries(totals)) if (v !== undefined) out[k] = /liabilities/i.test(k) ? Math.abs(v) : v;

  // After rent, so that a company that leases its shops compares with one that owns them.
  if (out.operatingCash !== undefined) {
    out.operatingCash -= sum(of('cashflow').filter((l) => has(/lease/i)(l) && has(LEASE_PAID)(l) && !has(NOT_LEASE_PAID)(l) && !/OperatingActivities$/.test(l.concept)));
  }

  // From the cash flow, or the income statement where that has the whole of it.
  const intangibles = balance.some((l) => /intangible/i.test(l.concept) && l.value);
  for (const statement of ['cashflow', 'income']) {
    const da = of(statement).filter((l) => has(/deprec|amorti/i)(l) && !has(NOT_DA)(l) && !has(LEFT_OUT)(l));
    const both = da.filter((l) => has(/deprec/i)(l) && has(/amorti/i)(l));
    const dep = da.filter((l) => has(/deprec/i)(l) && !both.includes(l));
    const amort = da.filter((l) => !both.includes(l) && !dep.includes(l));
    if (!both.length && !(dep.length && (amort.length || !intangibles))) continue;
    out.da = sum(da);
    if (!both.length && amort.length) out.amortisation = sum(amort);
    break;
  }

  const all = of('cashflow').filter((l) => has(/dividends?.*paid|DividendsPaid/i)(l) && !has(NOT_OWN_DIVIDEND)(l));
  const own = all.filter((l) => !has(MINORITY)(l));
  const paid = own.length ? own : all.filter(has(WITH_MINORITY));
  const owners = paid.filter((l) => /EquityHoldersOfParent|OwnersOfParent|OrdinaryShare/i.test(l.concept));
  if (paid.length) out.dividends = owners.length ? sum(owners) : Math.abs(paid[0].value);
  return out;
}

// marketValue and every input in the reporting currency. null: worked out, but not meaningful.
function multiples(v, marketValue, { financial = false } = {}) {
  const m = {};
  if (v.dividends !== undefined) m.dividend_yield = v.dividends / marketValue;
  if (!financial && v.operatingCash !== undefined) {
    m.cash_yield = v.operatingCash / marketValue;
    m.pcf = v.operatingCash > 0 ? marketValue / v.operatingCash : null;
  }
  if (financial || v.cash === undefined || v.debt === undefined) return m;
  m.ev = marketValue + v.debt + v.leases + v.minorities - v.cash;
  const over = (profit) => (m.ev > 0 && profit > 0 ? m.ev / profit : null);
  if (v.ebit === undefined) return m;
  m.ev_ebit = over(v.ebit);
  if (v.da !== undefined) {
    m.ev_ebitda = over(v.ebit + v.da);
    if (m.ev > 0) m.ebitda_yield = (v.ebit + v.da) / m.ev;
  }
  if (v.amortisation !== undefined) m.ev_ebita = over(v.ebit + v.amortisation);
  return m;
}

// Returns, growth in cash and dividends, and accruals (ADR-057), from one annual report: `v` its inputs() with the year before's
// cash flow in `was`; `equity` and `earnings` the shareholders', `profit` the whole group's. A bank's assets and cash flow are
// customers' money, and a property company's profit has its buildings' revaluation in it, so what rests on those is left out.
function quality(v = {}, { equity, earnings, profit }, { sector } = {}) {
  const m = {};
  const { was = {} } = v;
  if (equity > 0 && earnings !== undefined) m.return_on_equity = earnings / equity;
  // Paid last year and not this: stopped.
  if (was.dividends > 0) m.dividend_growth = (v.dividends || 0) / was.dividends - 1;
  if (sector === 'Financials') return m;
  if (v.operatingCash !== undefined && was.operatingCash > 0) m.cash_growth = v.operatingCash / was.operatingCash - 1;
  if (!(v.assets > 0)) return m;
  const employed = v.assets - v.currentLiabilities;
  if (v.ebit !== undefined && employed > 0) m.return_on_capital = v.ebit / employed;
  if (earnings !== undefined) m.return_on_assets = earnings / v.assets;
  if (v.operatingCash !== undefined && profit !== undefined && sector !== 'Real Estate') m.accrual_ratio = (profit - v.operatingCash) / v.assets;
  return m;
}

module.exports = { WANTED, inputs, multiples, quality };
