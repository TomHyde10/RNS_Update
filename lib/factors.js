// Value, growth and momentum factors (ADR-037), calculated from data the app already stores: annual ESEF statements
// (builder v3 per-share amounts), daily closes with splits, GBP/USD and GBP/EUR, and results filing dates. Each
// metric is ranked as a percentile within the company's GICS sector. compute() is pure; load() reads the stores.
const { addDays, FX_CODES } = require('./prices');
const valuation = require('./valuation');
const DAY = 86400000;

const CONCEPTS = {
  eps: 'ifrs-full:BasicEarningsLossPerShare',
  epsContinuing: 'ifrs-full:BasicEarningsLossPerShareFromContinuingOperations',
  profit: 'ifrs-full:ProfitLossAttributableToOwnersOfParent',
  profitTotal: 'ifrs-full:ProfitLoss',
  minorityProfit: 'ifrs-full:ProfitLossAttributableToNoncontrollingInterests',
  minorities: 'ifrs-full:NoncontrollingInterests',
  equityOwners: 'ifrs-full:EquityAttributableToOwnersOfParent',
  equity: 'ifrs-full:Equity',
  revenue: 'ifrs-full:Revenue',
};

// Which metrics make up each factor, and whether a higher value ranks higher.
const FACTORS = {
  value: ['book_yield'], // price to book alone (ADR-041)
  growth: ['eps_growth', 'revenue_growth', 'eps_growth_3y'],
  momentum: ['return_12_1', 'return_6m'],
  earnings_momentum: ['eps_acceleration', 'results_reaction'],
};
// The rest of a valuation (ADR-041): ranked within the sector for information only, never into a factor. false: the
// lower, the better.
const INFORMATION = { pe: false, ev_ebitda: false, ev_ebita: false, ev_ebit: false, dividend_yield: true };
const MIN_SECTOR = 5; // fewer companies with a metric than this in a sector: ranked across the watchlist

const days = (a, b) => (Date.parse(`${a}T00:00:00Z`) - Date.parse(`${b}T00:00:00Z`)) / DAY;
const round = (v, dp = 4) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** dp) / 10 ** dp);

// The column of a statement for one period: the plain one (no " · " breakdown), else the only one for that period.
function columnFor(columns, periodEnd) {
  const same = columns.map((c, i) => ({ c, i })).filter(({ c }) => c.period_end === periodEnd);
  const plain = same.filter(({ c }) => !String(c.label || '').includes(' · '));
  if (plain.length) return plain[0].i;
  return same.length === 1 ? same[0].i : -1;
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

// One company's lines -> per period end: { eps, epsCurrency, profit, equity, revenue, currency } in whole units.
// The newest statement's figure for a period wins (comparatives restated by later reports are not used over it).
// EPS is put on today's share count: divided by the splits after its report was published. One between the year end
// and publication is already in the printed EPS (IAS 33.64), so the period end is only used when `filed` is unknown.
function annualFigures(lines, splits = [], upTo = '9999-12-31') {
  const byPeriod = new Map();
  const sorted = [...lines].sort((a, b) => (a.period_end < b.period_end ? 1 : -1));
  for (const row of sorted) {
    const { line, columns } = row;
    const periodEnds = [...new Set(columns.map((c) => c.period_end).filter(Boolean))];
    for (const pe of periodEnds) {
      const col = columnFor(columns, pe);
      if (col < 0) continue;
      const f = byPeriod.get(pe) || byPeriod.set(pe, { currency: row.currency }).get(pe);
      const concept = line.concept;
      if (concept === CONCEPTS.eps || concept === CONCEPTS.epsContinuing) {
        const key = concept === CONCEPTS.eps ? 'eps' : 'epsContinuing';
        const v = line.per_share && line.per_share.values ? line.per_share.values[col] : null;
        if (v !== null && v !== undefined && f[key] === undefined) { f[key] = v / splitRatio(splits, row.filed || row.period_end, upTo); f.epsCurrency = line.per_share.currency; f[`${key}Error`] = roundingError(line.values, col); }
        continue;
      }
      const printed = line.values ? line.values[col] : null;
      if (printed === null || printed === undefined) continue;
      const amount = printed * row.scale;
      if (concept === CONCEPTS.profit && f.profit === undefined) f.profit = amount;
      if (concept === CONCEPTS.profitTotal && row.statement === 'income' && f.profitTotal === undefined) f.profitTotal = amount;
      if (concept === CONCEPTS.minorityProfit && f.minorityProfit === undefined) f.minorityProfit = amount;
      if (concept === CONCEPTS.minorities && f.minorityEquity === undefined) f.minorityEquity = amount;
      if (concept === CONCEPTS.revenue && f.revenue === undefined) f.revenue = amount;
      if (concept === CONCEPTS.equityOwners && f.equityOwners === undefined) f.equityOwners = amount;
      if (concept === CONCEPTS.equity && f.equityTotal === undefined) f.equityTotal = amount;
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

// earlier/later: { date, close }. The split-adjusted return from earlier to later.
function adjustedReturn(earlier, later, splits) {
  if (!earlier || !later || !(earlier.close > 0) || later.date <= earlier.date) return null;
  return (later.close * splitRatio(splits, earlier.date, later.date)) / earlier.close - 1;
}

function metricsFor(company, lines, prices, fx, report) {
  const m = {};
  const as_of = { statement: null, price: null };
  const p = prices || {};
  const latest = p.latest || null;
  const byPeriod = annualFigures(lines, p.splits, latest ? latest.date : undefined);
  const latestPe = [...byPeriod.keys()].sort().reverse().find((pe) => byPeriod.get(pe).eps !== undefined || byPeriod.get(pe).epsContinuing !== undefined || byPeriod.get(pe).revenue !== undefined) || null;
  if (latest) as_of.price = latest.date;

  if (latestPe) {
    as_of.statement = latestPe;
    const now = byPeriod.get(latestPe);
    const prevPe = periodBefore(byPeriod, latestPe, 1);
    const prev = prevPe ? byPeriod.get(prevPe) : null;
    const prev2Pe = prevPe ? periodBefore(byPeriod, prevPe, 1) : null;
    const prev2 = prev2Pe ? byPeriod.get(prev2Pe) : null;
    const back3Pe = periodBefore(byPeriod, latestPe, 3);
    const back3 = back3Pe ? byPeriod.get(back3Pe) : null;

    // Continuing EPS where tagged (Unilever 2025: €2.60 continuing vs €4.33 with the ice-cream demerger); compared
    // with another year only on the same basis.
    const pair = (a, b) => (a.epsContinuing !== undefined && b.epsContinuing !== undefined ? [a.epsContinuing, b.epsContinuing] : [a.eps, b.eps]);
    const earnings = now.epsContinuing !== undefined ? now.epsContinuing : now.eps;
    if (earnings !== undefined && latest) {
      const price = convert(latest.close, latest.currency, now.epsCurrency, fx);
      if (price > 0) {
        m.price_in_reporting = round(price, 6);
        m.eps = round(earnings, 6);
        m.earnings_yield = round(earnings / price);
        m.pe = earnings > 0 ? round(price / earnings, 2) : null;
        const equity = now.equityOwners !== undefined ? now.equityOwners : now.equityTotal === undefined ? undefined : now.equityTotal - (now.minorityEquity || 0);
        // Shares implied by profit attributable / basic EPS (statements seldom print a share count). Total EPS, or
        // continuing where that is all there is: nothing was discontinued then (Shell).
        const profit = shareholdersProfit(now);
        const [eps, error] = now.eps !== undefined ? [now.eps, now.epsError] : [now.epsContinuing, now.epsContinuingError];
        if (profit !== undefined && eps && now.epsCurrency === now.currency && error <= MAX_EPS_ERROR && profit / eps > 0) {
          const marketValue = (profit / eps) * price;
          m.market_value = Math.round(marketValue);
          as_of.currency = now.currency;
          // null: negative equity, so no meaningful P/B and no rank.
          if (equity !== undefined) m.pb = equity > 0 ? round(marketValue / equity, 2) : null;
          if (equity > 0) m.book_yield = round(equity / marketValue);
          if (report && report.period_end === latestPe) {
            const { ev, ...rest } = valuation.multiples(valuation.inputs(report.lines), marketValue, { financial: company.sector === 'Financials' });
            if (ev !== undefined) m.enterprise_value = Math.round(ev);
            for (const [k, v] of Object.entries(rest)) m[k] = round(v, k === 'dividend_yield' ? 4 : 2);
          }
        }
      }
    }
    const [g1, g0] = prev ? pair(now, prev) : [];
    if (g1 !== undefined && g0 > 0) m.eps_growth = round(g1 / g0 - 1);
    if (now.revenue !== undefined && prev && prev.revenue > 0) m.revenue_growth = round(now.revenue / prev.revenue - 1);
    const [t3, b3] = back3 ? pair(now, back3) : [];
    if (t3 > 0 && b3 > 0) m.eps_growth_3y = round((t3 / b3) ** (1 / 3) - 1);
    const [p1, p0] = prev2 ? pair(prev, prev2) : [];
    if (m.eps_growth !== undefined && p1 !== undefined && p0 > 0) m.eps_acceleration = round(m.eps_growth - (p1 / p0 - 1));
  }

  if (latest) {
    const r12 = adjustedReturn(p.m12, p.m1, p.splits);
    const r6 = adjustedReturn(p.m6, latest, p.splits);
    if (r12 !== null) m.return_12_1 = round(r12);
    if (r6 !== null) m.return_6m = round(r6);
  }
  if (p.reaction) m.results_reaction = round(p.reaction.value);
  return { metrics: m, as_of };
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
  for (const row of rows.filter((r) => r.source === 'esef' && r.period_type === 'annual')) {
    if (years.some((y) => y.period_end === row.period_end)) continue;
    const year = { period_end: row.period_end, currency: row.currency, was: {} };
    const pick = (key, statement, wanted, valuesOf) => {
      const { columns = [], lines = [] } = row.statements[statement] || {};
      const now = columnFor(columns, row.period_end);
      const before = columnFor(columns, periodBefore(new Map(columns.map((c) => [c.period_end])), row.period_end, 1));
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

// statementsStore.valuationLines rows -> Map(lei -> { period_end, lines }) for valuation.inputs: each line's value for
// the report's own year.
function reportsOf(rows) {
  const out = new Map();
  for (const { lei, period_end, scale, statement, columns, line } of rows) {
    const report = out.get(lei) || out.set(lei, { period_end, lines: [] }).get(lei);
    const v = line.values && line.values[columnFor(columns, period_end)];
    report.lines.push({ statement, concept: line.concept || '', label: line.label || '', kind: line.kind, value: v == null ? null : v * scale });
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

// inputs: { companies: [{ lei, sector, ... }], lines: Map(lei -> rows), prices: Map(lei -> { latest, m1, m6, m12,
// splits, reaction }), reports: Map(lei -> reportsOf's), fx }. Returns [{ ...company, metrics, ranks, ranked_across, as_of }].
function compute({ companies, lines = new Map(), reports = new Map(), prices = new Map(), fx = { GBP: 1 } }) {
  const rows = companies.map((c) => ({ ...c, ...metricsFor(c, lines.get(c.lei) || [], prices.get(c.lei), fx, reports.get(c.lei)), ranks: {}, ranked_across: {} }));
  const metricRanks = new Map(rows.map((r) => [r.lei, {}]));
  const across = new Map(rows.map((r) => [r.lei, new Set()]));
  for (const metric of [...Object.values(FACTORS).flat(), ...Object.keys(INFORMATION)]) {
    const v = (r) => (INFORMATION[metric] === false ? -r.metrics[metric] : r.metrics[metric]);
    const have = rows.filter((r) => r.metrics[metric] !== undefined && r.metrics[metric] !== null);
    const bySector = new Map();
    for (const r of have) (bySector.get(r.sector || '') || bySector.set(r.sector || '', []).get(r.sector || '')).push(r);
    const wide = percentiles(have.map((r) => ({ key: r.lei, v: v(r) })));
    for (const [sector, list] of bySector) {
      const local = sector && list.length >= MIN_SECTOR ? percentiles(list.map((r) => ({ key: r.lei, v: v(r) }))) : null;
      if (!local && metric in INFORMATION) continue; // a multiple only means something beside its own sector's
      for (const r of list) {
        metricRanks.get(r.lei)[metric] = local ? local.get(r.lei) : wide.get(r.lei);
        if (!local) across.get(r.lei).add(metric);
      }
    }
  }
  for (const r of rows) {
    const mr = metricRanks.get(r.lei);
    for (const [factor, metrics] of Object.entries(FACTORS)) {
      const got = metrics.filter((k) => mr[k] !== undefined);
      if (!got.length) continue;
      r.ranks[factor] = Math.round(got.reduce((s, k) => s + mr[k], 0) / got.length);
      if (got.some((k) => across.get(r.lei).has(k))) r.ranked_across[factor] = 'watchlist';
    }
    r.metric_ranks = mr;
  }
  return rows;
}

// Reads every input from the stores for `all` ([{ lei, name, ticker, kind, sector, code }]) and computes. Trusts get no
// measures or ranks and don't count in anyone else's (ADR-038).
async function load(all, { priceStore, statementsStore, cacheStore, tradingDay, now = new Date() }) {
  const companies = all.filter((c) => c.kind === 'company');
  const leis = companies.map((c) => c.lei);
  const codes = [...new Set(companies.map((c) => c.code).filter(Boolean))];
  const lineRows = statementsStore.enabled ? await statementsStore.factorLines(leis, Object.values(CONCEPTS)) : [];
  const lines = new Map();
  for (const r of lineRows) (lines.get(r.lei) || lines.set(r.lei, []).get(r.lei)).push(r);

  const reports = reportsOf(statementsStore.enabled ? await statementsStore.valuationLines(leis, valuation.WANTED) : []);

  const prices = new Map();
  let fx = { GBP: 1 };
  if (priceStore.enabled && codes.length) {
    const today = now.toISOString().slice(0, 10);
    const latestRows = await priceStore.pointCloses(codes, [today]);
    const newest = latestRows.reduce((d, r) => (r.date > d ? r.date : d), '');
    const ref = newest || today;
    const asked = { m1: addDays(ref, -30), m6: addDays(ref, -182), m12: addDays(ref, -365) };
    const points = await priceStore.pointCloses(codes, Object.values(asked));
    const splits = await priceStore.splitsFor(codes);
    const fxRows = await priceStore.pointCloses(FX_CODES, [today]);
    for (const r of fxRows) if (r.close > 0) fx[r.code.slice(3, 6)] = r.close;

    // Results reaction: the move over the results day and the next, less the watchlist's median move.
    const filed = cacheStore ? await cacheStore.latestResults(leis) : new Map();
    const pairs = companies.filter((c) => c.code && filed.has(c.lei)).map((c) => ({ code: c.code, day: tradingDay(filed.get(c.lei)), lei: c.lei })).filter((p) => p.day);
    const around = await priceStore.closesAround(pairs);
    // The market's median return only on the days inside some company's window (after its close before results,
    // up to its close after), not every day since the earliest.
    const windowDays = new Set();
    for (const r of around) for (let d = addDays(r.prev_date, 1); d <= r.end_date; d = addDays(d, 1)) windowDays.add(d);
    const market = windowDays.size ? await priceStore.marketDaily(codes, [...windowDays]) : new Map();

    const byCode = (rows, key) => { const m = new Map(); for (const r of rows) m.set(`${r.code}|${r[key]}`, r); return m; };
    const lt = byCode(latestRows, 'asked');
    const pt = byCode(points, 'asked');
    const ar = byCode(around, 'day');
    const sp = new Map();
    for (const s of splits) (sp.get(s.code) || sp.set(s.code, []).get(s.code)).push(s);
    for (const c of companies) {
      if (!c.code) continue;
      const latest = lt.get(`${c.code}|${today}`);
      if (!latest) continue;
      const entry = { latest, splits: sp.get(c.code) || [] };
      for (const [k, d] of Object.entries(asked)) entry[k] = pt.get(`${c.code}|${d}`) || null;
      const pair = pairs.find((p) => p.lei === c.lei);
      const a = pair && ar.get(`${c.code}|${pair.day}`);
      if (a) {
        const own = adjustedReturn({ date: a.prev_date, close: a.prev_close }, { date: a.end_date, close: a.end_close }, entry.splits);
        let mkt = 1;
        for (const [d, r] of market) if (d > a.prev_date && d <= a.end_date) mkt *= 1 + r;
        if (own !== null) entry.reaction = { value: own - (mkt - 1), day: pair.day };
      }
      prices.set(c.lei, entry);
    }
  }
  // The publication dates of split companies' statements (few), to tell which reports came before the split.
  const split = [...prices].filter(([lei, p]) => p.splits.length && lines.has(lei)).map(([lei]) => lei);
  const filed = cacheStore && split.length ? await cacheStore.filedDates(split) : new Map();
  for (const lei of split) for (const r of lines.get(lei)) r.filed = filed.get(r.filing_url.split('/artefacts/')[1]);
  const ranked = new Map(compute({ companies, lines, reports, prices, fx }).map((r) => [r.lei, r]));
  return all.map((c) => ranked.get(c.lei) || { ...c, metrics: {}, as_of: { statement: null, price: null }, ranks: {}, ranked_across: {}, metric_ranks: {} });
}

module.exports = { CONCEPTS, FACTORS, reportsOf, columnFor, annualFigures, yearTable, convert, adjustedReturn, percentiles, compute, load };
