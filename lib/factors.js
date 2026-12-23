// Value, growth and momentum factors (ADR-037), calculated from data the app already stores: annual statements
// (with per-share amounts in whole currency), daily closes with splits, GBP/USD and GBP/EUR, and results filing dates. Each
// metric is ranked as a percentile among all the companies (ADR-057). compute() is pure; load() reads the stores for today,
// gather() for past dates too (ADR-046).
const { addDays, FX_CODES } = require('./prices');
const valuation = require('./valuation');
const { epsUnits, inUnit } = require('./shareCount');
const { scoreCompanies } = require('../score');
const DAY = 86400000;

const CONCEPTS = {
  eps: 'ifrs-full:BasicEarningsLossPerShare',
  epsContinuing: 'ifrs-full:BasicEarningsLossPerShareFromContinuingOperations',
  profit: 'ifrs-full:ProfitLossAttributableToOwnersOfParent',
  profitTotal: 'ifrs-full:ProfitLoss',
  profitContinuing: 'ifrs-full:ProfitLossFromContinuingOperations', // for checkedLines only
  minorityProfit: 'ifrs-full:ProfitLossAttributableToNoncontrollingInterests',
  minorities: 'ifrs-full:NoncontrollingInterests',
  equityOwners: 'ifrs-full:EquityAttributableToOwnersOfParent',
  equity: 'ifrs-full:Equity',
  capital: 'ifrs-full:IssuedCapital',
  equityAndLiabilities: 'ifrs-full:EquityAndLiabilities', // for its sign only
  revenue: 'ifrs-full:Revenue',
};

// The four scores (ADR-057), after SmartGARP: each is the average of its measures' ranks against every company, ranked
// again so that all four spread from 0 to 100 however many measures they have.
const FACTORS = {
  growth: ['return_on_assets', 'return_on_capital', 'return_on_equity', 'eps_growth', 'eps_growth_3y', 'revenue_growth', 'cash_growth', 'dividend_growth'],
  value: ['earnings_yield', 'cash_yield', 'dividend_yield', 'book_yield', 'ebitda_yield'],
  momentum: ['return_12_1', 'return_6m', 'results_reaction'],
  accruals: ['accrual_ratio', 'director_buying'],
};
const LOWER_IS_BETTER = new Set(['accrual_ratio']);
const MIN_MEASURES = { growth: 2, value: 2, momentum: 2, accruals: 1 }; // fewer than this: no score
const ANNUAL = [...FACTORS.growth.slice(0, 3), 'cash_growth', 'dividend_growth', 'cash_yield', 'pcf', 'accrual_ratio']; // half-year figures don't have what these need
const MULTIPLES = ['pb', 'pe', 'pcf', 'ev_ebitda', 'ev_ebita', 'ev_ebit', 'dividend_yield']; // shown beside the sector's middle (ADR-042)
const MIN_FOR_FAR = 50; // companies, to say one is far beyond the rest
const MIN_SECTOR = 5; // fewer companies than this: no middle

const days = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const round = (v, dp = 4) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);

// The column of a statement for one period: the plain one (no " · " breakdown), else the only one for that period. A balance
// sheet's is the one at the date: some also have "12 months to", for a profit shown within equity (EnQuest, Zigup).
function columnFor(columns, periodEnd, statement) {
  const same = columns.map((c, i) => ({ c, i })).filter(({ c }) => c.period_end === periodEnd && !(statement === 'balance' && c.period_start));
  const plain = same.filter(({ c }) => !String(c.label || '').includes(' · '));
  if (plain.length) return plain[0].i;
  return same.length === 1 ? same[0].i : -1;
}

// A period that isn't about a year (Mobico's 15 months, NCC's 16) counts at its rate for a year. 18 months is the longest a company
// may report on, so a longer one is a year with a wrong start date (Chesnara's "24 months"), as is one a month out.
function yearRate({ period_start, period_end } = {}) {
  const months = period_start && period_end ? Math.round((days(period_end, period_start) + 1) / 30.44) : 12;
  return months >= 6 && months <= 18 && Math.abs(months - 12) > 1 ? 12 / months : 1;
}

// How far rounding alone can move a printed figure, as a fraction: 0.4 printed to one decimal could be 0.35 to 0.45.
function roundingError(values, col) {
  const printed = (values || [])[col];
  if (!printed) return 0;
  const decimals = Math.max(...values.map((v) => (String(v ?? '').split('.')[1] || '').length));
  return (0.5 * 10 ** -decimals) / Math.abs(printed);
}
// Profit attributable to shareholders: as tagged, else the total less the minority interests' share (Smiths), or all of it
// when there are none (Greggs). Undefined when there are some but their share isn't given.
function shareholdersProfit(f) {
  if (f.profit !== undefined) return f.profit;
  if (f.profitTotal === undefined || (f.minorityProfit === undefined && f.minorityEquity)) return undefined;
  return f.profitTotal - (f.minorityProfit || 0);
}
const MAX_EPS_ERROR = 0.1; // a share count from EPS less exact than this isn't used
// Shares implied by profit attributable / basic EPS (statements seldom print a share count). Total EPS, or continuing
// where that is all there is: nothing was discontinued then (Shell).
function impliedShares(f) {
  const profit = shareholdersProfit(f);
  const [eps, error] = f.eps !== undefined ? [f.eps, f.epsError] : [f.epsContinuing, f.epsContinuingError];
  return profit !== undefined && eps && f.epsCurrency === f.currency && error <= MAX_EPS_ERROR && profit / eps > 0 ? profit / eps : undefined;
}
// The year's average, so no use for the shares at its end where many were issued in it (Princes listed: 96.5m on average, 244.7m
// at the end). Then nothing, rather than a wrong market value.
const MAX_ISSUED = 1.25; // share capital against the year before
function yearEndShares(byPeriod, pe) {
  const f = byPeriod.get(pe);
  const was = byPeriod.get(periodBefore(byPeriod, pe, 1));
  return was && was.capital > 0 && was.currency === f.currency && f.capital / was.capital > MAX_ISSUED ? undefined : impliedShares(f);
}
const EQUITY = [(f) => f.equityOwners, (f) => f.equityTotal - (f.minorityEquity || 0), (f) => f.equityTotal];
const shareholdersEquity = (f) => (f.equityOwners !== undefined ? f.equityOwners : f.equityTotal === undefined ? undefined : EQUITY[1](f));

// One company's lines -> per period end: { eps, epsCurrency, profit, equity, revenue, currency } in whole units.
// The newest statement's figure for a period wins (comparatives restated by later reports are not used over it).
// EPS is put on today's share count: divided by the splits after its report was published. One between the year end
// and publication is already in the printed EPS (IAS 33.64), so the period end is only used when `filed` is unknown.
function annualFigures(lines, splits = [], upTo = '9999-12-31') {
  const byPeriod = new Map();
  const sorted = [...lines].sort((a, b) => (a.period_end < b.period_end ? 1 : -1));
  // B&M prints liabilities and equity as negatives: its equity isn't a deficit.
  const sheetOf = (row, col) => `${row.filing_url}|${row.period_end}|${col}`;
  const negative = new Set(sorted.filter((r) => r.line.concept === CONCEPTS.equityAndLiabilities).flatMap((r) => (r.line.values || []).map((v, col) => (v < 0 ? sheetOf(r, col) : null))));
  for (const row of sorted) {
    const { line, columns } = row;
    const periodEnds = [...new Set(columns.map((c) => c.period_end).filter(Boolean))];
    for (const pe of periodEnds) {
      const col = columnFor(columns, pe, row.statement);
      if (col < 0) continue;
      const f = byPeriod.get(pe) || byPeriod.set(pe, { currency: row.currency }).get(pe);
      const concept = line.concept;
      const rate = row.half || row.statement === 'balance' ? 1 : yearRate(columns[col]);
      if (rate !== 1) f.rate = rate;
      if (concept === CONCEPTS.eps || concept === CONCEPTS.epsContinuing) {
        const key = concept === CONCEPTS.eps ? 'eps' : 'epsContinuing';
        const v = line.per_share && line.per_share.values ? line.per_share.values[col] : null;
        if (v !== null && v !== undefined && f[key] === undefined && (!f.epsCurrency || f.epsCurrency === line.per_share.currency)) { f[key] = (v * rate) / splitRatio(splits, row.filed || row.period_end, upTo); f.epsCurrency = line.per_share.currency; f[`${key}Error`] = roundingError(line.values, col); }
        continue;
      }
      const printed = line.values ? line.values[col] : null;
      if (printed === null || printed === undefined || row.currency !== f.currency) continue;
      const amount = printed * row.scale * rate * (row.statement === 'balance' && negative.has(sheetOf(row, col)) ? -1 : 1);
      if (concept === CONCEPTS.profit && f.profit === undefined) f.profit = amount;
      if (concept === CONCEPTS.profitTotal && row.statement === 'income' && f.profitTotal === undefined) f.profitTotal = amount;
      if (concept === CONCEPTS.minorityProfit && f.minorityProfit === undefined) f.minorityProfit = amount;
      if (concept === CONCEPTS.minorities && f.minorityEquity === undefined) f.minorityEquity = amount;
      if (concept === CONCEPTS.revenue && f.revenue === undefined) f.revenue = amount;
      if (concept === CONCEPTS.equityOwners && f.equityOwners === undefined) f.equityOwners = amount;
      if (concept === CONCEPTS.equity && f.equityTotal === undefined) f.equityTotal = amount;
      if (concept === CONCEPTS.capital && f.capital === undefined) f.capital = amount;
    }
  }
  return byPeriod;
}

// The period about `years` before `pe` (within ±65 days), or null.
function periodBefore(byPeriod, pe, years) {
  const target = 365.25 * years;
  let best = null;
  for (const p of byPeriod.keys()) {
    const d = days(pe, p);
    if (Math.abs(d - target) <= 65 && (!best || Math.abs(d - target) < Math.abs(days(pe, best) - target))) best = p;
  }
  return best;
}

// amount in `from` -> `to`, with fx = { GBP: 1, USD: per pound, EUR: per pound }. GBX is pence.
function convert(amount, from, to, fx) {
  if (amount === null || amount === undefined) return null;
  if (to === 'GBX') { const pounds = convert(amount, from, 'GBP', fx); return pounds === null ? null : pounds * 100; }
  let value = amount;
  let cur = from;
  if (cur === 'GBX') { value /= 100; cur = 'GBP'; }
  if (cur === to) return value;
  if (!fx[cur] || !fx[to]) return null;
  return (value / fx[cur]) * fx[to];
}

// Product of split ratios after `after` up to and including `upTo`.
function splitRatio(splits, after, upTo) {
  return (splits || []).filter((s) => s.date > after && s.date <= upTo).reduce((r, s) => r * s.ratio, 1);
}

// earlier/later: { date, close }. The return from earlier to later, adjusted for splits, with dividends ([{ date, amount }], in
// the closes' currency, on the shares of the day) that went ex in between.
function adjustedReturn(earlier, later, splits, dividends = []) {
  if (!earlier || !later || !(earlier.close > 0) || later.date <= earlier.date) return null;
  const shares = (date) => splitRatio(splits, earlier.date, date); // one share then is this many by `date`
  const paid = dividends.filter((d) => d.date > earlier.date && d.date <= later.date).reduce((n, d) => n + d.amount * shares(d.date), 0);
  return (later.close * shares(later.date) + paid) / earlier.close - 1;
}

// ADR-046: a half-year report's figures as the twelve months to its end, to stand beside the annual ones. `lines`: the
// company's factorLines; `halves`: [{ period_end, filed, currency, scale, now, prior, end }] (lib/halfYear.js);
// `annualInputs(period_end)`: valuation.inputs of that year. EPS and shares are as at the half-year's filing date.
const REPORT_DELAY = { annual: 122, half: 90 }; // days from period end to publication, when the filing date is unknown
function trailing(lines, halves, annualInputs = () => undefined, splits = []) {
  const years = [...new Set(lines.map((r) => r.period_end))];
  const within = (a, b, tolerance) => a !== undefined && b !== undefined && Math.abs(a - b) <= tolerance;
  const points = [];
  for (const h of halves) {
    const year = years.find((p) => days(h.period_end, p) >= 130 && days(h.period_end, p) <= 240);
    const inYear = year && annualFigures(lines.filter((r) => r.period_end === year), splits, h.filed);
    const a = inYear && inYear.get(year);
    const equity = a && shareholdersEquity(a);
    // The equity line whose year-end figure is the annual report's. A wrong column, scale or line has none, nor has a
    // restated year end.
    const line = equity !== undefined && a.currency === h.currency && EQUITY.find((of) => within(of(h.end), equity, Math.max(Math.abs(equity) * 0.002, h.scale * 0.6)));
    if (!line || !Number.isFinite(line(h.now))) continue;
    // As last corrected before this report.
    const before = halves.filter((x) => Math.abs(days(h.period_end, x.period_end) - 365) <= 30 && (!x.filed || !h.filed || x.filed <= h.filed)).pop();
    // The year to the half's end, unless the half restates last year (a business sold since): then the parts don't add up.
    const add = (key, base, was = before && before.now[key]) => {
      const [now, prior, end] = [h.now[key], h.prior[key], h.end[key]];
      if (base === undefined || now === undefined || prior === undefined) return undefined;
      if (end !== undefined && !within(end, base, Math.abs(base) * 0.01 + h.scale * 0.6 * !key.startsWith('eps'))) return undefined;
      // Half a year's sales or depreciation is somewhere near half: a full-year column taken for it isn't.
      if (/revenue|^da$|amort/.test(key) && !(prior > base * 0.15 && prior < base * 0.85)) return undefined;
      // With neither the year nor last year's report to check it against, most of a year's figure is likely the year's.
      if (end === undefined && was === undefined && Math.abs(prior) > Math.abs(base) * 0.85) return undefined;
      return was === undefined || within(prior, was, Math.abs(base) * 0.05) ? base + now - prior : undefined;
    };
    const half = { ...h.now, currency: h.currency, epsCurrency: h.currency };
    const point = { period_end: h.period_end, filed: h.filed, half: true, currency: h.currency, equity: line(h.now), revenue: add('revenue', a.revenue) };
    const [shares, yearShares] = [impliedShares(half), impliedShares(a)];
    const sameShares = within(shares, yearShares, yearShares * 0.35);
    point.shares = sameShares ? shares : yearEndShares(inYear, year);
    if (a.epsCurrency === h.currency) {
      const ratio = before ? splitRatio(splits, before.filed, h.filed) : 1;
      for (const key of ['eps', 'epsContinuing']) {
        // Pence, cents and whole units look alike in a table: the year's EPS or the share count has to bear it out.
        if (a[key] === undefined || !(sameShares || within(h.end[key], a[key], Math.abs(a[key]) * 0.02))) continue;
        const v = add(key, a[key], before && before.now[key] !== undefined ? before.now[key] / ratio : undefined);
        if (v !== undefined) Object.assign(point, { [key]: v, epsCurrency: h.currency });
      }
    }
    // A year with a business sold has it in its total EPS: no use without the continuing figure (Unilever 2025).
    if (a.epsContinuing !== undefined && point.epsContinuing === undefined && !within(a.eps, a.epsContinuing, Math.abs(a.epsContinuing) * 0.01)) delete point.eps;
    const ai = annualInputs(year);
    if (ai) {
      point.kept = new Set(); // inputs still the annual report's
      const net = (x, minorities) => x.debt + x.leases + minorities - x.cash;
      const sheet = ai.cash !== undefined && ai.debt !== undefined && h.now.cash !== undefined && h.now.debt !== undefined
        && within(net(h.end, h.end.minorityEquity || 0), net(ai, ai.minorities), (ai.debt + ai.leases + ai.cash) * 0.02 + h.scale);
      point.inputs = { ...ai, ...(sheet ? { cash: h.now.cash, debt: h.now.debt, leases: h.now.leases, minorities: h.now.minorityEquity || 0 } : {}) };
      if (!sheet) point.kept.add('sheet');
      for (const key of ['ebit', 'da', 'amortisation', 'dividends']) { const v = add(key, ai[key]); if (v !== undefined) point.inputs[key] = v; else point.kept.add(key); }
    }
    points.push(point);
  }
  return points;
}

// What each multiple rests on in a half-year point's inputs ('sheet': its net debt).
const EV_INPUTS = { enterprise_value: ['sheet'], ev_ebit: ['sheet', 'ebit'], ev_ebitda: ['sheet', 'ebit', 'da'], ev_ebita: ['sheet', 'ebit', 'amortisation'], ebitda_yield: ['sheet', 'ebit', 'da'], dividend_yield: ['dividends'] };

// One company's factorLines with each EPS checked against the number of shares in issue (lib/shareCount.js): put right where
// it is a round number of times out (3i tags pence as pounds), left out where it is out by some other amount. An old report's
// may be: a company can issue many times its shares. Of two lines for one figure (BP: per share and per ADS) the one that fits is kept.
const MONTHS_18 = 548; // days
// `conflict`: nothing in a report of about the count's date fits it, so one of the two is wrong.
function checkedLines(rows, count, splits = []) {
  if (!count) return { rows };
  let conflict = false;
  const filings = new Map();
  for (const r of rows) (filings.get(r.filing_url) || filings.set(r.filing_url, []).get(r.filing_url)).push(r);
  const checked = [...filings.values()].flatMap((list) => {
    const income = list.filter((r) => r.statement === 'income');
    if (!income.length) return list;
    const { columns, period_end, scale, filed = period_end } = income[0];
    const shares = (count.shares * splitRatio(splits, count.filed, filed)) / splitRatio(splits, filed, count.filed);
    const units = epsUnits(income.map((r) => r.line), columnFor(columns, period_end), scale, shares);
    const fits = (r) => income.some((o) => o.line.concept === r.line.concept && units.get(o.line));
    return list.flatMap((r) => {
      const unit = units.get(r.line);
      if (unit === undefined || unit === 1) return [r];
      if (unit !== null) return [{ ...r, line: inUnit(r.line, unit) }];
      if (fits(r)) return [];
      if (Math.abs(days(count.filed, period_end)) > MONTHS_18) return [r];
      conflict = true;
      return [];
    });
  });
  return { rows: checked, conflict };
}

// Whether today's figures are fit to choose a share on, and the reasons where not. Only what makes them wrong, out of date
// or untradeable: a share that has fallen 75% in a day, or a dividend bigger than the company, is a fact and stays in.
const SCREEN = { maxStatementDays: MONTHS_18, maxPriceDays: 10, minMarketValue: 100e6, minTraded: 250000, tradedDays: 60 };
function issuesOf({ metrics: m, as_of }, { count, conflict, unread = [], traded, redeemed, today }, fx) {
  const issues = [];
  if (!as_of.statement) issues.push('No annual report the app can read');
  else if (days(today, as_of.statement) > SCREEN.maxStatementDays) issues.push('The latest accounts it has are over 18 months old');
  if (as_of.statement) for (const s of unread) issues.push(`The ${s} in its latest annual report couldn’t be read`);
  if (!as_of.price || days(today, as_of.price) > SCREEN.maxPriceDays) issues.push('No share price in the last 10 days');
  if (redeemed) issues.push('It has redeemed shares, which its price history doesn’t allow for');
  if (conflict) issues.push('Its earnings per share don’t fit the number of shares it has announced');
  const value = m.market_value === undefined ? null : convert(m.market_value, as_of.currency, 'GBP', fx);
  if (as_of.statement && as_of.price && value === null) issues.push('No market value: the number of shares isn’t known');
  // 100 times out leaves earnings, or a loss, bigger than the share price; so does a real disaster, but nothing tells them apart.
  else if (!(count && count.exact) && Math.abs(m.earnings_yield) > 1) issues.push('Its earnings are bigger than its share price, and there is no share count to check them against');
  else if (value !== null && value < SCREEN.minMarketValue) issues.push('Market value under £100m');
  const daily = traded && convert(traded.value, traded.currency, 'GBP', fx);
  if (as_of.price && !(daily >= SCREEN.minTraded)) issues.push('Under £250,000 of shares traded on a typical day');
  return issues;
}

// ADR-066: figures that disagree with something they should agree with. Each is said beside the score, which they don't
// change: some are true (a company bought with new shares). The limits are where real reports stop, not what looks odd.
const apart = (a, b, limit) => a / b > limit || b / a > limit;
function cautionsOf(annual, { counted, implied, dividends }) {
  const { equityTotal, revenue, rate, inputs = {} } = annual;
  const out = [];
  if (equityTotal !== undefined && inputs.assets && inputs.liabilities && Math.abs(inputs.assets - inputs.liabilities - equityTotal) > inputs.assets * 0.01) out.push('Its equity isn’t its assets less its liabilities');
  if (revenue > 0 && inputs.da > revenue / 2) out.push('Its depreciation is over half its sales');
  if (rate) out.push(`Its last accounts cover ${Math.round(12 / rate)} months, taken here at the rate for a year`);
  if (counted && implied && apart(counted, implied, 1.25)) out.push(`It has ${counted > implied ? 'many more' : 'far fewer'} shares now than its accounts rest on, so its value figures mix the two`);
  if (dividends) out.push(`The dividends in its accounts don’t match those in the price data${dividends.used ? ', which are used instead' : ''}`);
  return out;
}

// The statements of the latest report (`rows`: factorLines') these figures couldn't be read from. A balance sheet is read
// when its equity is: share capital alone gives no book value.
function unreadOf(rows = []) {
  const last = rows.reduce((a, r) => (r.period_end > a ? r.period_end : a), '');
  const read = (test) => rows.some((r) => r.period_end === last && test(r));
  return [
    ...(read((r) => r.statement === 'income') ? [] : ['income statement']),
    ...(read((r) => r.statement === 'balance' && [CONCEPTS.equity, CONCEPTS.equityOwners].includes(r.line.concept)) ? [] : ['balance sheet']),
  ];
}

// ADR-067: what one share (as `latest` counts them) was paid in the year to `pe`, in the price's currency: what went ex `lag` days before
// each end of the year is what was paid in it.
const LAG = 40;
const paidIn = ({ dividends = [], splits, latest }, pe, lag = LAG) => dividends.filter((d) => d.date > addDays(pe, -365 - lag) && d.date <= addDays(pe, -lag))
  .reduce((n, d) => n + d.amount / splitRatio(splits, d.date, latest.date), 0);
// The price data goes back about five years: only after its first dividend is a year's sum sure to be whole.
const wholeYear = ({ dividends = [] }, pe, lag = LAG) => dividends.some((d) => d.date <= addDays(pe, -365 - lag));
// Whether the accounts' dividends can't be the price data's (`paid`: a lag -> the whole company's), whatever the lag: IAG's
// go ex days before they are paid. Under 0.1% of its market value it doesn't matter.
function dividendsApart({ rate, inputs = {} }, paid, marketValue) {
  if (!paid || rate) return false;
  const own = inputs.dividends || 0;
  return [10, 25, LAG, 60].every((lag) => Math.abs(paid(lag) - own) > marketValue / 1000 && (!paid(lag) || !own || apart(paid(lag), own, 1.5)));
}

// `at`: a past date, to use only what was published by then. Without it, everything. `count`: the shares in issue today.
function metricsFor(company, lines, prices, fx, { reports, halves = [], at, count, bought }) {
  const m = {};
  const as_of = { statement: null, price: null };
  let cautions = [];
  let fromPrices = false; // the dividends, where the accounts' can't be right
  const p = prices || {};
  const latest = p.latest || null;
  const upTo = latest ? latest.date : undefined;
  const known = (r, delay) => !at || (r.filed || addDays(r.period_end, delay)) <= at;
  const byPeriod = annualFigures(lines.filter((r) => known(r, REPORT_DELAY.annual)), p.splits, upTo);
  const annualPe = [...byPeriod.keys()].sort().reverse().find((pe) => ['eps', 'epsContinuing', 'revenue', 'equityOwners', 'equityTotal'].some((k) => byPeriod.get(pe)[k] !== undefined)) || null;
  if (latest) as_of.price = latest.date;

  if (annualPe) {
    const annual = byPeriod.get(annualPe);
    Object.assign(annual, { equity: shareholdersEquity(annual), shares: yearEndShares(byPeriod, annualPe), inputs: reports && reports.get(`${company.lei}|${annualPe}`) });
    for (const h of halves) {
      if (!known(h, REPORT_DELAY.half)) continue;
      const ratio = splitRatio(p.splits, h.filed || h.period_end, upTo || '9999-12-31');
      const eps = {};
      for (const key of ['eps', 'epsContinuing']) if (h[key] !== undefined) eps[key] = h[key] / ratio;
      byPeriod.set(h.period_end, { ...h, ...eps, shares: h.shares && h.shares * ratio });
    }
    const halfPe = [...byPeriod.keys()].filter((pe) => byPeriod.get(pe).half && pe > annualPe).sort().pop();
    const sheet = halfPe ? byPeriod.get(halfPe) : annual; // the latest report's balance sheet
    as_of.statement = halfPe || annualPe;
    if (halfPe) as_of.half_year = true;

    // Continuing EPS where tagged (Unilever 2025: €2.60 continuing vs €4.33 with the ice-cream demerger); compared
    // with another year only on the same basis and in the same currency.
    const pair = (a, b) => (a.epsCurrency !== b.epsCurrency ? [] : a.epsContinuing !== undefined && b.epsContinuing !== undefined ? [a.epsContinuing, b.epsContinuing] : [a.eps, b.eps]);
    const earningsOf = (f) => (f.epsContinuing !== undefined ? f.epsContinuing : f.eps);
    const now = earningsOf(sheet) !== undefined ? sheet : annual;
    const earnings = earningsOf(now);
    const price = latest && convert(latest.close, latest.currency, now.epsCurrency, fx);
    if (earnings !== undefined && price > 0) {
      m.price_in_reporting = round(price, 6);
      m.eps = round(earnings, 6);
      m.earnings_yield = round(earnings / price);
      m.pe = earnings > 0 ? round(price / earnings, 2) : null;
    }
    const sheetPrice = latest && convert(latest.close, latest.currency, sheet.currency, fx);
    if (sheetPrice > 0) {
      const { equity } = sheet;
      const implied = sheet.shares || annual.shares;
      const announced = count && count.exact && count.shares * splitRatio(p.splits, count.filed, upTo);
      // Over a year old, only where the accounts bear it out: Melrose's, Ithaca's and Aston Martin's were never updated here.
      const counted = announced && (days(latest.date, count.filed) <= 400 || (implied && !apart(announced, implied, 1.15))) ? announced : 0;
      const shares = counted || implied;
      const paid = shares && wholeYear(p, annualPe, 60) && fx[annual.currency] ? (lag) => convert(paidIn(p, annualPe, lag), latest.currency, annual.currency, fx) * shares : null;
      const off = dividendsApart(annual, paid, shares * convert(latest.close, latest.currency, annual.currency, fx));
      fromPrices = off && paid(LAG) > 0;
      cautions = cautionsOf(annual, { counted, implied, dividends: off && { used: fromPrices } });
      if (shares) {
        if (counted) as_of.shares = { count: Math.round(counted), filed: count.filed, url: count.url };
        const marketValue = shares * sheetPrice;
        m.market_value = Math.round(marketValue);
        as_of.currency = sheet.currency;
        // null: negative equity, so no meaningful P/B and no rank.
        if (equity !== undefined) m.pb = equity > 0 ? round(marketValue / equity, 2) : null;
        if (equity > 0) m.book_yield = round(equity / marketValue);
        if (bought !== undefined) m.director_buying = round(bought / shares, 8);
        const inputs = sheet.inputs || annual.inputs;
        if (inputs) {
          const { ev, ...rest } = valuation.multiples(inputs, marketValue, { financial: company.sector === 'Financials' });
          if (ev !== undefined) m.enterprise_value = Math.round(ev);
          for (const [k, v] of Object.entries(rest)) m[k] = round(v, /yield/.test(k) ? 4 : 2);
        }
      }
    }
    // Always the annual report's: half-year figures have no total assets.
    const quality = valuation.quality(annual.inputs, { equity: annual.equity, earnings: shareholdersProfit(annual), profit: annual.profitTotal ?? shareholdersProfit(annual) }, { sector: company.sector });
    for (const [k, v] of Object.entries(quality)) m[k] = round(v);
    if (fromPrices) {
      const end = sheet.inputs && !(sheet.kept || new Set()).has('dividends') ? as_of.statement : annualPe;
      m.dividend_yield = round(paidIn(p, end) / latest.close);
      const yearBefore = addDays(annualPe, -365);
      const before = wholeYear(p, yearBefore) ? paidIn(p, yearBefore) : 0;
      if (before > 0) m.dividend_growth = round(paidIn(p, annualPe) / before - 1); else delete m.dividend_growth;
    }
    // Growth to the half-year's end where it can be worked out, else to the year's.
    const toHalf = new Set();
    const grew = (key, v, pe) => { m[key] = v; if (pe === halfPe) toHalf.add(key); };
    for (const pe of [annualPe, halfPe].filter(Boolean)) {
      const back = (from, years) => { const found = from && periodBefore(byPeriod, from, years); return found ? [found, byPeriod.get(found)] : []; };
      const end = byPeriod.get(pe);
      const [, prev] = back(pe, 1);
      const [, back3] = back(pe, 3);
      const [g1, g0] = prev ? pair(end, prev) : [];
      const growth = g1 !== undefined && g0 > 0 ? round(g1 / g0 - 1) : undefined;
      if (growth !== undefined) grew('eps_growth', growth, pe);
      if (end.revenue !== undefined && prev && prev.revenue > 0 && prev.currency === end.currency) grew('revenue_growth', round(end.revenue / prev.revenue - 1), pe);
      const [t3, b3] = back3 ? pair(end, back3) : [];
      if (t3 > 0 && b3 > 0) grew('eps_growth_3y', round((t3 / b3) ** (1 / 3) - 1), pe);
    }
    // Which measures the half-year report couldn't bring up to date.
    if (halfPe) {
      const kept = sheet.kept || new Set();
      const old = [...(now === annual ? ['eps', 'earnings_yield', 'pe'] : []),
        ...Object.entries(EV_INPUTS).filter(([, needs]) => needs.some((k) => kept.has(k))).map(([k]) => k),
        ...['eps_growth', 'revenue_growth', 'eps_growth_3y'].filter((k) => !toHalf.has(k)), ...ANNUAL].filter((k) => m[k] !== undefined);
      if (old.length) Object.assign(as_of, { annual: annualPe, annual_metrics: old });
    }
  }

  if (latest) {
    const r12 = adjustedReturn(p.m12, p.m1, p.splits, p.dividends);
    const r6 = adjustedReturn(p.m6, latest, p.splits, p.dividends);
    if (r12 !== null) m.return_12_1 = round(r12);
    if (r6 !== null) m.return_6m = round(r6);
  }
  if (p.reaction) m.results_reaction = round(p.reaction.value);
  return { metrics: m, as_of, cautions };
}

// ADR-038: the five-year table, newest first, from saved statements (statementsStore.listStatements rows, `filed` set for
// split companies). Each year is as its own report printed it, with `was`: the prior-year column of the same report, so
// growth compares like with like. Whole currency units; EPS on today's share count.
const YEAR_LINES = [
  ['revenue', 'income', (c) => c === CONCEPTS.revenue],
  ['operating_profit', 'income', (c) => c === 'ifrs-full:ProfitLossFromOperatingActivities'],
  ['operating_cash_flow', 'cashflow', (c) => c === 'ifrs-full:CashFlowsFromUsedInOperatingActivities'],
  // Companies also use their own tags here (Sainsbury's: "...:DividendsPaidOnOrdinaryShares...").
  ['dividends', 'cashflow', (c) => /:DividendsPaid/.test(c) && !/noncontrolling|perpetual|preference/i.test(c)],
];
function yearTable(rows, splits = [], upTo = '9999-12-31') {
  const years = [];
  for (const row of rows.filter((r) => r.period_type === 'annual')) {
    if (years.some((y) => y.period_end === row.period_end)) continue;
    const year = { period_end: row.period_end, currency: row.currency, was: {} };
    const pick = (key, statement, wanted, valuesOf) => {
      const { columns = [], lines = [] } = row.statements[statement] || {};
      const now = columnFor(columns, row.period_end, statement);
      const before = columnFor(columns, periodBefore(new Map(columns.map((c) => [c.period_end])), row.period_end, 1), statement);
      for (const line of lines) {
        const values = wanted(line.concept || '') && valuesOf(line);
        if (!values || values[now] == null) continue;
        year[key] = values[now];
        year.was[key] = values[before] ?? null;
        return true;
      }
      return false;
    };
    for (const [key, statement, wanted] of YEAR_LINES) pick(key, statement, wanted, (l) => l.values && l.values.map((v) => (v == null ? null : (key === 'dividends' ? Math.abs(v) : v) * row.scale)));
    const ratio = splitRatio(splits, row.filed || row.period_end, upTo);
    const eps = (l) => { if (l.per_share) year.eps_currency = l.per_share.currency; return l.per_share && l.per_share.values.map((v) => (v == null ? null : round(v / ratio, 6))); };
    if (!pick('eps', 'income', (c) => c === CONCEPTS.epsContinuing, eps)) pick('eps', 'income', (c) => c === CONCEPTS.eps, eps);
    if (Object.keys(year.was).length) years.push(year);
  }
  return years.sort((a, b) => (a.period_end < b.period_end ? 1 : -1)).slice(0, 5);
}

// statementsStore.valuationLines rows -> Map(`lei|period_end` -> valuation.inputs), from each report's own year. `was`: the cash
// flow of the year before as the same report prints it, so that growth compares like with like.
function reportsOf(rows) {
  const reports = new Map();
  for (const { lei, period_end, scale, statement, columns, line } of rows) {
    const key = `${lei}|${period_end}`;
    const r = reports.get(key) || reports.set(key, { now: [], was: [] }).get(key);
    const add = (list, end) => {
      const col = columnFor(columns, end, statement);
      const v = line.values && line.values[col];
      list.push({ statement, concept: line.concept || '', label: line.label || '', kind: line.kind, value: v == null ? null : v * scale * (statement === 'balance' ? 1 : yearRate(columns[col])) });
    };
    add(r.now, period_end);
    if (statement === 'cashflow') add(r.was, periodBefore(new Map(columns.map((c) => [c.period_end])), period_end, 1));
  }
  return new Map([...reports].map(([key, { now, was }]) => {
    const { operatingCash, dividends } = valuation.inputs(was);
    return [key, { ...valuation.inputs(now), was: { operatingCash, dividends } }];
  }));
}

// A half-year report's statements as Claude saved them -> the figures trailing() takes: this half, the same half a year
// before, and the last year end (what lib/halfYear.js reads from a web page).
function halfFigures({ period_end, currency, scale, statements }) {
  const yearEnd = (end) => days(period_end, end) >= 130 && days(period_end, end) <= 240;
  // Some print the second quarter beside the half, to the same date: only six months count, and only a full year at the year end.
  const right = ({ period_start, period_end: end }) => { const n = period_start && days(end, period_start); return !n || (yearEnd(end) ? n > 330 : n > 150 && n < 215); };
  const lines = Object.entries(statements).flatMap(([statement, s]) => {
    const columns = s.columns.map((c) => (right(c) ? c : { ...c, period_end: null }));
    return s.lines.map((line) => ({ period_end, currency, scale, statement, columns, line, half: true }));
  });
  const ends = new Map(lines.flatMap((r) => r.columns.map((c) => [c.period_end])).filter(([end]) => end));
  const at = { now: period_end, prior: periodBefore(ends, period_end, 1), end: [...ends.keys()].find(yearEnd) };
  const byPeriod = annualFigures(lines);
  const out = { period_end, currency, scale };
  for (const [k, end] of Object.entries(at)) {
    const { currency: _, epsCurrency, ...f } = byPeriod.get(end) || {};
    if (epsCurrency !== currency) { delete f.eps; delete f.epsContinuing; } // trailing() takes both to be in one currency
    const { minorities, ...more } = valuation.inputs(lines.map(({ statement, columns, line }) => {
      const v = end && line.values && line.values[columnFor(columns, end, statement)];
      return { statement, concept: line.concept || '', label: line.label || '', kind: line.kind, value: v == null ? null : v * scale };
    }));
    out[k] = { ...f, ...more, ...(minorities === undefined ? {} : { minorityEquity: minorities }) };
  }
  return out;
}

// Percentiles (0-100) of values, ties averaged: Map(key -> pct).
function percentiles(entries) {
  const sorted = [...entries].sort((a, b) => a.v - b.v);
  const out = new Map();
  const n = sorted.length;
  for (let i = 0; i < n;) {
    let j = i;
    while (j + 1 < n && sorted[j + 1].v === sorted[i].v) j++;
    const pct = n === 1 ? 50 : (((i + j) / 2) / (n - 1)) * 100;
    for (let k = i; k <= j; k++) out.set(sorted[k].key, Math.round(pct));
    i = j + 1;
  }
  return out;
}

// The middle of a sector's meaningful figures; too few to say anything below MIN_SECTOR.
function median(values) {
  if (values.length < MIN_SECTOR) return undefined;
  const v = [...values].sort((a, b) => a - b);
  return round((v[(v.length - 1) >> 1] + v[v.length >> 1]) / 2);
}

// inputs: { companies: [{ lei, sector, ... }], lines: Map(lei -> rows), prices: Map(lei -> { latest, m1, m6, m12,
// splits, dividends, reaction }), reports: reportsOf's, halves: Map(lei -> trailing's), fx, at, screen: (company) -> { count, bought, traded,
// redeemed, today } for today's table }. Returns [{ ...company, metrics, ranks, metric_ranks, medians, as_of }].
function compute({ companies, lines = new Map(), reports = new Map(), halves = new Map(), prices = new Map(), fx = { GBP: 1 }, at, screen }) {
  const rows = companies.map((c) => ({ ...c, ...metricsFor(c, lines.get(c.lei) || [], prices.get(c.lei), fx, { reports, halves: halves.get(c.lei), at, ...(screen && (({ count, bought }) => ({ count, bought }))(screen(c))) }), ranks: {} }));
  if (screen) for (const r of rows) {
    const s = screen(r);
    r.issues = issuesOf(r, s, fx);
    r.eligible = !r.issues.length;
    // ADR-069: it counts all the same, so that the ranks don't go blank.
    const doubts = (s.doubtful || []).filter((d) => d.period_end === r.as_of.statement || d.period_end === r.as_of.annual);
    if (doubts.some((d) => d.disagrees)) r.cautions.push('A report behind these figures disagrees with the company’s other reports');
    if (doubts.some((d) => d.once)) r.cautions.push('A report behind these figures has been read only once');
  }
  for (const r of rows) r.metric_ranks = {};
  const rank = (value, put) => { for (const [lei, pct] of percentiles(rows.filter((r) => value(r) != null).map((r) => ({ key: r.lei, v: value(r) })))) put(byLei.get(lei), pct); };
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  for (const [factor, measures] of Object.entries(FACTORS)) {
    for (const k of measures) rank(({ metrics: m }) => (m[k] != null && LOWER_IS_BETTER.has(k) ? -m[k] : m[k]), (r, pct) => { r.metric_ranks[k] = pct; });
    const average = (r) => {
      if (factor === 'accruals' && r.metric_ranks.accrual_ratio === undefined) return null; // directors' dealings alone are too thin (ADR-060)
      const got = measures.map((k) => r.metric_ranks[k]).filter((v) => v !== undefined);
      return got.length >= MIN_MEASURES[factor] ? got.reduce((a, b) => a + b, 0) / got.length : null;
    };
    rank(average, (r, pct) => { r.ranks[factor] = pct; });
  }
  // The net for what no check above knows of: a figure far beyond nearly all the others' (Princes at 82% EBITDA yield).
  for (const k of rows.length >= MIN_FOR_FAR ? [...FACTORS.value, ...FACTORS.accruals] : []) {
    const sizes = rows.flatMap((r) => (r.metrics[k] == null ? [] : [Math.abs(r.metrics[k])])).sort((a, b) => a - b);
    const far = 2.5 * sizes[Math.floor(sizes.length * 0.95)];
    for (const r of rows) if (far && Math.abs(r.metrics[k]) > far) r.cautions.push(`Its ${k.replace('ebitda', 'EBITDA').replaceAll('_', ' ')} is far beyond nearly every other company’s`);
  }
  if (screen) {
    const scores = scoreCompanies(rows);
    for (const r of rows) {
      const value = r.metrics.market_value === undefined ? null : convert(r.metrics.market_value, r.as_of.currency, 'GBP', fx);
      const { latest } = prices.get(r.lei) || {};
      const price = latest ? convert(latest.close, latest.currency, 'GBP', fx) : null;
      Object.assign(r, { price_gbp: price && Number(price.toFixed(6)), market_value_gbp: value && Math.round(value), score: null, place: null }, scores.get(r.lei));
    }
  }
  for (const sector of new Set(rows.map((r) => r.sector).filter(Boolean))) {
    const own = rows.filter((r) => r.sector === sector);
    const medians = {};
    for (const metric of MULTIPLES) {
      const v = median(own.map((r) => r.metrics[metric]).filter((x) => x != null));
      if (v !== undefined) medians[metric] = v;
    }
    for (const r of own) r.medians = medians;
  }
  return rows;
}

// Reads every input from the stores for these operating companies ([{ lei, sector, code }]). Returns inputsAt(date) for
// compute(). `dates`: past dates (ADR-046); without them, today, from each company's latest reports.
async function gather(companies, { priceStore, statementsStore, cacheStore, halfYears, shareCounts, directorDeals, tradingDay, now = new Date() }, dates) {
  const leis = companies.map((c) => c.lei);
  const codes = [...new Set(companies.map((c) => c.code).filter(Boolean))];
  const today = now.toISOString().slice(0, 10);
  const asked = dates || [today];
  const group = (rows, key) => { const m = new Map(); for (const r of rows) (m.get(r[key]) || m.set(r[key], []).get(r[key])).push(r); return m; };

  const lines = group(statementsStore.enabled ? await statementsStore.factorLines(leis, Object.values(CONCEPTS)) : [], 'lei');
  // A few companies at a time: every year's lines at once would be a lot to hold.
  const reports = new Map();
  for (let i = 0; statementsStore.enabled && i < leis.length; i += 40) {
    for (const [key, v] of reportsOf(await statementsStore.valuationLines(leis.slice(i, i + 40), valuation.WANTED, { all: Boolean(dates) }))) reports.set(key, v);
  }

  const splits = group(priceStore.enabled && codes.length ? await priceStore.splitsFor(codes) : [], 'code');
  const splitsOf = (c) => splits.get(c.code) || [];
  const dividends = group(priceStore.enabled && codes.length ? await priceStore.dividendsFor(codes) : [], 'code');
  // When statements were published: for past dates, and to tell which came before a split.
  const dated = companies.filter((c) => lines.has(c.lei) && (dates || splitsOf(c).length)).map((c) => c.lei);
  const linkOf = (r) => r.filing_url.split('/artefacts/')[1];
  const filed = cacheStore && dated.length ? await cacheStore.filedDates(dated, [...new Set(dated.flatMap((lei) => lines.get(lei).map(linkOf)))]) : new Map();
  for (const lei of dated) for (const r of lines.get(lei)) r.filed = filed.get(linkOf(r));

  const counts = shareCounts && shareCounts.enabled ? await shareCounts.latest(leis) : new Map();
  const conflicts = new Set();
  for (const c of companies) {
    if (!lines.has(c.lei)) continue;
    const { rows, conflict } = checkedLines(lines.get(c.lei), counts.get(c.lei), splitsOf(c));
    lines.set(c.lei, rows);
    if (conflict) conflicts.add(c.lei);
  }

  const read = group(halfYears && halfYears.enabled ? await halfYears.halfYearFigures(leis) : [], 'lei');
  const halves = new Map(companies.filter((c) => read.has(c.lei) && lines.has(c.lei)).map((c) => [c.lei,
    trailing(lines.get(c.lei), read.get(c.lei), (pe) => reports.get(`${c.lei}|${pe}`), splitsOf(c))]));

  const inputs = { companies, lines, reports, halves };
  if (!dates) {
    const traded = priceStore.enabled && codes.length ? await priceStore.medianTraded(codes, SCREEN.tradedDays) : new Map();
    const redeemed = cacheStore ? await cacheStore.redemptions(leis, addDays(today, -365)) : new Set();
    const bought = directorDeals && directorDeals.enabled ? await directorDeals.netBought(leis, { cacheStore, now }) : new Map();
    const doubtful = group(statementsStore.enabled ? await statementsStore.doubtful(leis) : [], 'lei');
    inputs.screen = (c) => ({ doubtful: doubtful.get(c.lei) || [], unread: unreadOf(lines.get(c.lei)), count: counts.get(c.lei), bought: bought.get(c.lei), conflict: conflicts.has(c.lei), traded: traded.get(c.code), redeemed: redeemed.has(c.lei), today });
  }
  if (!priceStore.enabled || !codes.length) return (date) => ({ ...inputs, at: dates && date });

  const byAsked = (rows, key) => new Map(rows.map((r) => [`${r.code}|${r[key]}`, r]));
  const latestRows = await priceStore.pointCloses(codes, asked);
  const newest = new Map(asked.map((d) => [d, d]));
  for (const [d, rows] of group(latestRows, 'asked')) newest.set(d, rows.reduce((max, r) => (r.date > max ? r.date : max), ''));
  const back = (d) => ({ m1: addDays(newest.get(d), -30), m6: addDays(newest.get(d), -182), m12: addDays(newest.get(d), -365) });
  const latestAt = byAsked(latestRows, 'asked');
  const pointAt = byAsked(await priceStore.pointCloses(codes, [...new Set(asked.flatMap((d) => Object.values(back(d))))]), 'asked');
  const fxAt = byAsked(await priceStore.pointCloses(FX_CODES, asked), 'asked');

  // Results reaction: the move over the results day and the next, less the watchlist's median move.
  const announced = cacheStore ? await cacheStore.resultsDates(leis) : new Map();
  const results = dates ? announced : new Map([...announced].map(([lei, at]) => [lei, at.slice(-1)]));
  const pairs = companies.filter((c) => c.code).flatMap((c) => (results.get(c.lei) || []).map((at) => ({ code: c.code, day: tradingDay(at) }))).filter((p) => p.day);
  const around = await priceStore.closesAround(pairs);
  // The market's median return only on the days inside some company's window (after its close before results,
  // up to its close after), not every day since the earliest.
  const windowDays = new Set();
  for (const r of around) for (let d = addDays(r.prev_date, 1); d <= r.end_date; d = addDays(d, 1)) windowDays.add(d);
  const market = windowDays.size ? await priceStore.marketDaily(codes, [...windowDays]) : new Map();
  const moves = byAsked(around, 'day');
  const daysOf = group(pairs, 'code');
  const reactionAt = (c, date) => {
    const day = (daysOf.get(c.code) || []).map((p) => p.day).filter((d) => d <= date).sort().pop();
    const a = day && moves.get(`${c.code}|${day}`);
    if (!a || a.end_date > date) return undefined;
    const own = adjustedReturn({ date: a.prev_date, close: a.prev_close }, { date: a.end_date, close: a.end_close }, splitsOf(c));
    let mkt = 1;
    for (let d = addDays(a.prev_date, 1); d <= a.end_date; d = addDays(d, 1)) mkt *= 1 + (market.get(d) || 0);
    return own === null ? undefined : { value: own - (mkt - 1), day };
  };

  return (date = today) => {
    const fx = { GBP: 1 };
    for (const code of FX_CODES) { const r = fxAt.get(`${code}|${date}`); if (r && r.close > 0) fx[code.slice(3, 6)] = r.close; }
    const prices = new Map();
    for (const c of companies) {
      const latest = c.code && latestAt.get(`${c.code}|${date}`);
      if (!latest) continue;
      const entry = { latest, splits: splitsOf(c), dividends: (dividends.get(c.code) || []).map((d) => ({ date: d.date, amount: convert(d.gbp, 'GBP', latest.currency, fx) || 0 })) };
      for (const [k, d] of Object.entries(back(date))) {
        const point = pointAt.get(`${c.code}|${d}`);
        entry[k] = point && days(d, point.date) <= SCREEN.maxPriceDays ? point : null; // an older close isn't that day's price
      }
      const reaction = reactionAt(c, date);
      if (reaction) entry.reaction = reaction;
      prices.set(c.lei, entry);
    }
    return { ...inputs, prices, fx, at: dates && date };
  };
}

// Today's table for `all` ([{ lei, name, ticker, kind, sector, code }]). Trusts get no measures or ranks and don't count in
// anyone else's (ADR-038).
async function load(all, stores) {
  const companies = all.filter((c) => c.kind === 'company');
  const ranked = new Map(compute((await gather(companies, stores))()).map((r) => [r.lei, r]));
  return all.map((c) => ranked.get(c.lei) || { ...c, metrics: {}, as_of: { statement: null, price: null }, ranks: {}, metric_ranks: {} });
}

module.exports = { CONCEPTS, FACTORS, unreadOf, checkedLines, reportsOf, halfFigures, columnFor, annualFigures, yearTable, convert, adjustedReturn, splitRatio, percentiles, trailing, compute, gather, load };
