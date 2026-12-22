// The portfolio (ADR-052, ADR-058): ranked companies + what is held + the rules -> new holdings and trades. Pure: the same inputs
// always give the same answer. It lists trades; nothing here or anywhere else in the app places them.
const { align, splitAdjusted } = require('./market');
const { splitRatio } = require('./factors');

// ADR-058: bought from the top tenth, sold below 50, looked at monthly, sized by score and by how long it has been held.
const MONTHLY = { buyFrom: 90, sellBelow: 50, most: 40, start: 0.02, largest: 0.05, sectorGap: 0.1, band: 0.005, stampDuty: 0.005, spread: 0.0025 };
// ADR-052: the rules before those, still followed on paper to judge the new ones by.
const RULES = { holdings: 25, keepTo: 50, perSector: 6, stampDuty: 0.005, spread: 0.0025 };
const DEFAULT_AMOUNT = 100000; // pounds

const quarterOf = (ymd) => `${ymd.slice(0, 4)}-Q${Math.ceil(Number(ymd.slice(5, 7)) / 3)}`;
// The month the quarter after this date starts in: '2027-01'.
function nextQuarter(ymd) {
  const [year, q] = [Number(ymd.slice(0, 4)), Math.ceil(Number(ymd.slice(5, 7)) / 3)];
  return q === 4 ? `${year + 1}-01` : `${year}-${String(q * 3 + 1).padStart(2, '0')}`;
}
const monthOf = (ymd) => ymd.slice(0, 7);
function nextMonth(ymd) {
  const [y, m] = [Number(ymd.slice(0, 4)), Number(ymd.slice(5, 7))];
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
}
const pence = (v) => Math.round(v * 100) / 100;

// Why a company (its get_factors row) can't be held at the next rebalance, or null.
function ineligible(r) {
  if (!r) return 'No longer followed';
  if (r.issues && r.issues.length) return `No longer eligible: ${r.issues.join('. ')}`;
  return r.place ? null : 'No longer has the ranks it needs';
}

// rows: get_factors rows (place, sector, price_gbp, issues). held: [{ lei, name, ticker, sector, shares, price_gbp }] at
// today's share counts and prices. cash: what the last rebalance left. amount: the pounds to invest; without it, what the
// portfolio is worth. Returns { problem } where the amount is too small to hold them all.
function rebalance({ rows, held = [], cash = 0, amount, rules = RULES }) {
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  const heldBy = new Map(held.map((h) => [h.lei, h]));
  const worth = held.reduce((n, h) => n + h.shares * h.price_gbp, 0) + cash;
  const total = amount ?? (held.length ? worth : DEFAULT_AMOUNT);
  const ranked = rows.filter((r) => r.place && r.price_gbp > 0).sort((a, b) => a.place - b.place);

  // Holdings still in the top 50 first, then the best of the rest, never more than six from a sector.
  const chosen = new Map();
  const passed = [];
  const sectors = new Map();
  const take = (r, why) => {
    if (chosen.size >= rules.holdings) return;
    const n = sectors.get(r.sector) || 0;
    if (n >= rules.perSector) { passed.push(r); return; }
    sectors.set(r.sector, n + 1);
    chosen.set(r.lei, { row: r, why });
  };
  for (const r of ranked) if (heldBy.has(r.lei) && r.place <= rules.keepTo) take(r, `Kept: number ${r.place}, inside the top ${rules.keepTo}`);
  for (const r of ranked) if (!chosen.has(r.lei) && !passed.includes(r)) take(r, `New: number ${r.place}`);

  const whySold = (h) => {
    const r = byLei.get(h.lei);
    if (ineligible(r)) return ineligible(r);
    if (passed.includes(r)) return `Number ${r.place}, but ${rules.perSector} from its sector are ahead of it`;
    return `Fell to number ${r.place}`;
  };
  const picks = [...chosen.values()].sort((a, b) => a.row.place - b.row.place);
  // Equal parts of 1/25 whole shares, after costs. With too few eligible companies the rest stays in cash.
  const s = settle({ picks, weights: new Map(picks.map(({ row }) => [row.lei, 1 / rules.holdings])), total, heldBy, byLei, whySold, resized: () => 'Back to an equal part', rules });
  if (s.problem) return { problem: `Too little to hold ${rules.holdings} companies equally. ${s.problem}` };
  const last = picks.length ? picks[picks.length - 1].row.place : 0;
  return { ...s, passed: passed.filter((r) => r.place < last && !heldBy.has(r.lei)).map(({ lei, name, place, sector }) => ({ lei, name, place, sector })) };
}

// The shares, trades and costs that turn what is held into the picks at these weights (parts of the total). kept: Map(lei ->
// shares) left exactly as they are. Whole shares, after costs; cash never goes below nothing.
function settle({ picks, weights, kept = new Map(), total, heldBy, byLei, whySold, resized, rules }) {
  const chosen = new Map(picks.map((p) => [p.row.lei, p]));
  // Holdings left alone pay none of the costs, so the ones that trade pay them all.
  const traded = picks.reduce((n, { row }) => n + (kept.has(row.lei) ? 0 : weights.get(row.lei)), 0);
  const part = (w, costs) => (kept.size ? total * w - (costs * w) / traded : (total - costs) * w);
  const sizeFor = (costs) => {
    const shares = new Map(picks.map(({ row }) => [row.lei, kept.get(row.lei) ?? Math.floor(Math.max(0, part(weights.get(row.lei), costs)) / row.price_gbp)]));
    const trades = [];
    for (const lei of new Set([...picks.map((p) => p.row.lei), ...heldBy.keys()])) {
      const pick = chosen.get(lei);
      const { name, ticker, sector } = byLei.get(lei) || heldBy.get(lei);
      const price = pick ? pick.row.price_gbp : heldBy.get(lei).price_gbp;
      const was = heldBy.has(lei) ? heldBy.get(lei).shares : 0;
      const change = (shares.get(lei) || 0) - was;
      if (change) trades.push({ lei, name, ticker, sector, side: change > 0 ? 'buy' : 'sell', shares: Math.abs(change), price_gbp: price, value: pence(Math.abs(change) * price), why: !pick ? whySold(heldBy.get(lei)) : was ? resized(lei, change) : pick.why });
    }
    const sum = (side) => trades.filter((t) => t.side === side).reduce((n, t) => n + t.value, 0);
    const [bought, sold] = [sum('buy'), sum('sell')];
    const cost = bought * (rules.stampDuty + rules.spread) + sold * rules.spread;
    const invested = picks.reduce((n, { row }) => n + shares.get(row.lei) * row.price_gbp, 0);
    return { shares, trades, bought, sold, cost, invested, cash: total - invested - cost };
  };
  let costs = 0;
  let s = sizeFor(costs);
  const short = () => s.cash < -0.005; // less than a penny is rounding
  for (let i = 0; short() && i < 500; i++) { costs -= s.cash; s = sizeFor(costs); }
  const needs = ({ row }) => row.price_gbp / weights.get(row.lei);
  const tooDear = picks.filter(({ row }) => !s.shares.get(row.lei)).sort((a, b) => needs(b) - needs(a))[0];
  if (tooDear || short()) {
    const least = Math.ceil((tooDear ? needs(tooDear) * 1.02 : total * 2) / 1000) * 1000;
    return { problem: `Enter at least £${least.toLocaleString('en-GB')}.` };
  }
  return {
    amount: pence(total),
    holdings: picks.map(({ row: r, why, since }) => ({
      lei: r.lei, name: r.name, ticker: r.ticker, sector: r.sector, place: r.place, score: r.score, ranks: r.ranks,
      price_gbp: r.price_gbp, shares: s.shares.get(r.lei), value: pence(s.shares.get(r.lei) * r.price_gbp), why, ...(since && { since }),
    })),
    trades: s.trades.sort((a, b) => (a.side === b.side ? b.value - a.value || (a.lei < b.lei ? -1 : 1) : a.side === 'sell' ? -1 : 1)), // sell first, to pay for the rest
    bought: pence(s.bought), sold: pence(s.sold), cost: pence(s.cost), cash: Math.max(0, pence(s.cash)),
    turnover: heldBy.size && total ? Math.round((Math.min(s.bought, s.sold) / total) * 1e4) / 1e4 : null, // the smaller of the two, as funds report it
  };
}

// Each sector's part of the whole market, by market value: Map(sector -> 0 to 1). The market is every eligible company.
function marketWeights(rows) {
  const by = new Map();
  let all = 0;
  for (const r of rows) if (r.place && r.market_value_gbp > 0) { by.set(r.sector, (by.get(r.sector) || 0) + r.market_value_gbp); all += r.market_value_gbp; }
  return new Map([...by].map(([s, v]) => [s, Math.round((v / all) * 1000) / 1000]));
}

// Parts of the portfolio in proportion to units, with fixed ones left alone, none above the largest and each sector between its
// floor and ceiling. They add up to 1 unless those limits stop them, and then the rest is cash.
function weigh(list, { fixed, largest, floor, ceiling }) {
  const w = new Map(list.map(({ lei, units }) => [lei, fixed.get(lei) ?? units]));
  const free = list.filter(({ lei }) => !fixed.has(lei));
  const sum = (l) => l.reduce((n, { lei }) => n + w.get(lei), 0);
  const scale = (l, to) => { const now = sum(l); if (now > 0) for (const { lei } of l) w.set(lei, (w.get(lei) * Math.max(0, to)) / now); };
  const sectors = [...new Set(list.map((x) => x.sector))].map((sector) => ({ sector, all: list.filter((x) => x.sector === sector), free: free.filter((x) => x.sector === sector) }));
  const locked = [...fixed.values()].reduce((a, b) => a + b, 0);
  for (let i = 0; i < 300; i++) {
    scale(free, 1 - locked);
    for (const s of sectors) {
      const [now, still] = [sum(s.all), sum(s.all) - sum(s.free)];
      if (now < floor(s.sector)) scale(s.free, floor(s.sector) - still);
      if (now > ceiling(s.sector)) scale(s.free, ceiling(s.sector) - still);
    }
    for (const { lei } of free) w.set(lei, Math.min(w.get(lei), largest));
  }
  if (locked + sum(free) > 1) scale(free, 1 - locked);
  return w;
}

// ADR-058. As rebalance(), by the monthly rules. held: also { since }, the day each was first bought. today: the price date.
// rejected: Set(lei) the owner turned down. Also returns new_companies, which need checking, and sectors against the market.
function monthly({ rows, held = [], cash = 0, amount, today, rejected = new Set(), rules = MONTHLY }) {
  const byLei = new Map(rows.map((r) => [r.lei, r]));
  const heldBy = new Map(held.map((h) => [h.lei, h]));
  const worth = held.reduce((n, h) => n + h.shares * h.price_gbp, 0) + cash;
  const total = amount ?? (held.length ? worth : DEFAULT_AMOUNT);
  const ranked = rows.filter((r) => r.place && r.price_gbp > 0).sort((a, b) => a.place - b.place);
  const market = marketWeights(rows);
  const floor = (s) => Math.max(0, (market.get(s) || 0) - rules.sectorGap);
  const ceiling = (s) => (market.get(s) || 0) + rules.sectorGap;

  const chosen = new Map();
  const passed = [];
  const take = (row, why) => chosen.set(row.lei, { row, why, since: heldBy.has(row.lei) ? heldBy.get(row.lei).since : today });
  const inSector = (s) => [...chosen.values()].filter(({ row }) => row.sector === s).length;
  for (const r of ranked) if (heldBy.has(r.lei) && r.score >= rules.sellBelow) take(r, `Kept: score ${r.score}`);
  const fresh = ranked.filter((r) => !heldBy.has(r.lei) && !rejected.has(r.lei));
  // A sector too far under the market takes its best company, whatever tenth it is in, as long as it would be kept.
  for (const [sector, part] of market) {
    if (part - rules.sectorGap <= 0) continue;
    for (const r of fresh) {
      if (inSector(sector) * rules.largest >= floor(sector)) break;
      if (r.sector === sector && r.score >= rules.sellBelow) take(r, r.score >= rules.buyFrom ? `New: score ${r.score}` : `New: score ${r.score}, the best left in ${sector}, to stay within ${rules.sectorGap * 100} points of the market`);
    }
  }
  // More than can be held: the lowest go, unless their sector needs them.
  for (const { row } of [...chosen.values()].sort((a, b) => b.row.place - a.row.place)) {
    if (chosen.size <= rules.most) break;
    if ((inSector(row.sector) - 1) * rules.largest >= floor(row.sector) - 1e-9) chosen.delete(row.lei);
  }
  for (const r of fresh) {
    if (r.score < rules.buyFrom || chosen.size >= rules.most) break;
    if (chosen.has(r.lei)) continue;
    if ((inSector(r.sector) + 1) * rules.start > ceiling(r.sector) + 1e-9) passed.push(r); else take(r, `New: score ${r.score}`);
  }
  const full = chosen.size < rules.most ? [] : fresh.filter((r) => r.score >= rules.buyFrom && !chosen.has(r.lei) && !passed.includes(r));

  // Sized by score, and up to double after a year. A holding within half a point of its size is left alone.
  const age = (since) => Math.min(12, Math.max(0, (Number(today.slice(0, 4)) - Number(since.slice(0, 4))) * 12 + Number(today.slice(5, 7)) - Number(since.slice(5, 7))));
  const picks = [...chosen.values()].sort((a, b) => a.row.place - b.row.place);
  const list = picks.map(({ row, since }) => ({ lei: row.lei, sector: row.sector, units: (row.score / 100) * (1 + age(since) / 12) }));
  const limits = { largest: rules.largest, floor, ceiling };
  const ideal = weigh(list, { ...limits, fixed: new Map() });
  let weights = ideal;
  let kept = new Map();
  const near = new Map(picks.filter(({ row }) => heldBy.has(row.lei)).map(({ row }) => [row.lei, (heldBy.get(row.lei).shares * row.price_gbp) / total]).filter(([lei, now]) => now <= rules.largest && Math.abs(now - ideal.get(lei)) <= rules.band));
  if (near.size && amount === undefined) {
    const w = weigh(list, { ...limits, fixed: near });
    const part = (s) => list.filter((x) => x.sector === s).reduce((n, x) => n + w.get(x.lei), 0);
    // Only if the rest can still be about the size it should be and no sector ends up outside its limits.
    const fits = [...w].every(([lei, v]) => near.has(lei) || v >= ideal.get(lei) * 0.6) && [...w.values()].reduce((a, b) => a + b, 0) >= [...ideal.values()].reduce((a, b) => a + b, 0) - 0.02
      && [...market.keys()].every((s) => part(s) <= Math.max(ceiling(s), 0) + 1e-6 && part(s) >= Math.min(floor(s), inSector(s) * rules.largest) - 1e-3);
    if (fits) { weights = w; kept = new Map([...near.keys()].map((lei) => [lei, heldBy.get(lei).shares])); }
  }

  const whySold = (h) => {
    const r = byLei.get(h.lei);
    return ineligible(r) || (r.score < rules.sellBelow ? `Score ${r.score}, below ${rules.sellBelow}` : `Only ${rules.most} can be held`);
  };
  const build = (w, k) => settle({ picks, weights: w, kept: k, total, heldBy, byLei, whySold, resized: (lei, change) => `${change > 0 ? 'Up' : 'Down'} to ${(ideal.get(lei) * 100).toFixed(1)}% for its score and time held`, rules });
  let s = build(weights, kept);
  if (s.problem && kept.size) s = build(ideal, new Map()); // the few that trade couldn't pay the costs
  if (s.problem) return { problem: `Too little to hold ${picks.length} companies in these sizes. ${s.problem}` };
  return {
    ...s,
    passed: [...passed, ...full].map((r) => ({ lei: r.lei, name: r.name, place: r.place, sector: r.sector, ...(full.includes(r) && { full: true }) })),
    new_companies: picks.filter(({ row }) => !heldBy.has(row.lei)).map(({ row }) => row.lei),
    sectors: [...market].map(([sector, part]) => ({ sector, market: part, weight: Math.round((s.holdings.filter((h) => h.sector === sector).reduce((n, h) => n + h.value, 0) / total) * 1000) / 1000 })).sort((a, b) => b.weight - a.weight || (a.sector < b.sector ? -1 : 1)),
  };
}

// What a holding ({ shares } as bought) was paid between two dates, by ex-date: pounds. ADR-057: counted on the ex-date, before tax;
// it is held as cash until the next rebalance.
function dividendsOn({ shares }, { from, to, splits, dividends }) {
  return dividends.filter((d) => d.date > from && d.date <= to).reduce((n, d) => n + shares * splitRatio(splits, from, d.date) * d.gbp, 0);
}

// ADR-053: the record since the first saved rebalance. saved: oldest first. series: Map(lei -> { dates, closes }) in pounds as
// quoted on the day, splits: Map(lei -> [{ date, ratio }]), dividends: Map(lei -> [{ date, gbp }]), index: { dates, closes }, which
// has its dividends in its price.
// The levels start at 100 before costs. Money added or taken out at a rebalance changes the value, not the level.
function track({ saved, series, splits, dividends = new Map(), index }) {
  const start = saved[0].price_date;
  const indexDays = new Set(index.dates);
  const days = new Set(saved.map((p) => p.price_date));
  for (const s of series.values()) for (const d of s.dates) if (d > start && (!indexDays.size || indexDays.has(d))) days.add(d);
  const dates = [...days].sort();

  const levels = [];
  const gains = new Map();
  let [level, value, added, received] = [100, saved[0].amount, 0, 0];
  saved.forEach((p, k) => {
    const next = saved[k + 1];
    if (k) added += p.amount - value;
    value = p.amount - p.cost;
    level *= value / p.amount;
    levels.push(level); // on the day itself, after its costs
    const span = dates.filter((d) => d > p.price_date && (!next || d <= next.price_date));
    const values = span.map(() => p.cash);
    for (const h of p.holdings) {
      const own = series.get(h.lei);
      const mine = splits.get(h.lei) || [];
      const ratio = own ? splitRatio(mine, p.price_date, own.dates[own.dates.length - 1]) : 1;
      // A holding with no close since (taken over, suspended) stays at its last price.
      const closes = own ? align(splitAdjusted(own, mine), span).map((c) => (c === null ? h.price_gbp : c * ratio)) : span.map(() => h.price_gbp);
      const paid = span.map((d) => dividendsOn(h, { from: p.price_date, to: d, splits: mine, dividends: dividends.get(h.lei) || [] }));
      closes.forEach((c, i) => { values[i] += h.shares * c + paid[i]; });
      const g = gains.get(h.lei) || { lei: h.lei, gain: 0 };
      if (span.length) { g.gain += h.shares * (closes[span.length - 1] - h.price_gbp) + paid[span.length - 1]; received += paid[span.length - 1]; }
      gains.set(h.lei, Object.assign(g, { name: h.name, ticker: h.ticker, sector: h.sector, held: !next }));
    }
    const [base, from] = [level, value];
    values.forEach((v, i) => { value = v; level = (base * v) / from; if (!next || span[i] < next.price_date) levels.push(level); });
  });

  const list = [...gains.values()].map((g) => ({ ...g, gain: pence(g.gain) })).sort((a, b) => b.gain - a.gain || (a.lei < b.lei ? -1 : 1));
  const sectors = new Map();
  for (const g of list) sectors.set(g.sector, (sectors.get(g.sector) || 0) + g.gain);
  const [then] = align(index, [start]);
  const market = align(index, dates).map((c) => (then && c !== null ? Math.round((c / then) * 1e4) / 100 : null));
  const costs = saved.reduce((n, p) => n + p.cost, 0);
  return {
    from: start, to: dates[dates.length - 1],
    value: pence(value), gain: pence(value - saved[0].amount - added), costs: pence(costs), added: pence(added), dividends: pence(received),
    return: Math.round((level / 100 - 1) * 1e4) / 1e4,
    index_return: then ? Math.round((market[market.length - 1] / 100 - 1) * 1e4) / 1e4 : null,
    dates, levels: levels.map((v, i) => (i ? Math.round(v * 100) / 100 : 100)), index: market,
    holdings: list, sectors: [...sectors].map(([sector, gain]) => ({ sector, gain: pence(gain) })).sort((a, b) => b.gain - a.gain),
  };
}

module.exports = { RULES, MONTHLY, DEFAULT_AMOUNT, monthOf, nextMonth, monthly, quarterOf, nextQuarter, rebalance, ineligible, dividendsOn, track };
