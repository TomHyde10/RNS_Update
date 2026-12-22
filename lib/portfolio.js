// The portfolio (ADR-052): ranked companies + what is held + the rules -> new holdings and trades. Pure: the same inputs
// always give the same answer. It lists trades; nothing here or anywhere else in the app places them.
const { align, splitAdjusted } = require('./market');
const { splitRatio } = require('./factors');

const RULES = { holdings: 25, keepTo: 50, perSector: 6, stampDuty: 0.005, spread: 0.0025 };
const DEFAULT_AMOUNT = 100000; // pounds

const quarterOf = (ymd) => `${ymd.slice(0, 4)}-Q${Math.ceil(Number(ymd.slice(5, 7)) / 3)}`;
// The month the quarter after this date starts in: '2027-01'.
function nextQuarter(ymd) {
  const [year, q] = [Number(ymd.slice(0, 4)), Math.ceil(Number(ymd.slice(5, 7)) / 3)];
  return q === 4 ? `${year + 1}-01` : `${year}-${String(q * 3 + 1).padStart(2, '0')}`;
}
const pence = (v) => Math.round(v * 100) / 100;

// Why a company (its get_factors row) can't be held at the next rebalance, or null.
function ineligible(r) {
  if (!r) return 'No longer followed';
  if (r.issues && r.issues.length) return `No longer eligible: ${r.issues.join('. ')}`;
  return r.place ? null : 'No longer has all four ranks';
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
  const sizeFor = (costs) => {
    const part = Math.max(0, total - costs) / rules.holdings;
    const shares = new Map(picks.map(({ row }) => [row.lei, Math.floor(part / row.price_gbp)]));
    const trades = [];
    for (const lei of new Set([...picks.map((p) => p.row.lei), ...heldBy.keys()])) {
      const pick = chosen.get(lei);
      const { name, ticker, sector } = byLei.get(lei) || heldBy.get(lei);
      const price = pick ? pick.row.price_gbp : heldBy.get(lei).price_gbp;
      const was = heldBy.has(lei) ? heldBy.get(lei).shares : 0;
      const change = (shares.get(lei) || 0) - was;
      if (change) trades.push({ lei, name, ticker, sector, side: change > 0 ? 'buy' : 'sell', shares: Math.abs(change), price_gbp: price, value: pence(Math.abs(change) * price), why: !pick ? whySold(heldBy.get(lei)) : was ? 'Back to an equal part' : pick.why });
    }
    const sum = (side) => trades.filter((t) => t.side === side).reduce((n, t) => n + t.value, 0);
    const [bought, sold] = [sum('buy'), sum('sell')];
    const cost = bought * (rules.stampDuty + rules.spread) + sold * rules.spread;
    const invested = picks.reduce((n, { row }) => n + shares.get(row.lei) * row.price_gbp, 0);
    return { shares, trades, bought, sold, cost, invested, cash: total - invested - cost };
  };
  let costs = 0;
  let s = sizeFor(costs);
  for (let i = 0; s.cash < 0 && i < 50; i++) { costs -= s.cash; s = sizeFor(costs); }
  const tooDear = picks.filter(({ row }) => !s.shares.get(row.lei)).sort((a, b) => b.row.price_gbp - a.row.price_gbp)[0];
  if (tooDear || s.cash < 0) {
    const least = Math.ceil((tooDear ? tooDear.row.price_gbp * rules.holdings * 1.02 : total * 2) / 1000) * 1000;
    return { problem: `Too little to hold ${rules.holdings} companies equally. Enter at least £${least.toLocaleString('en-GB')}.` };
  }

  const last = picks.length ? picks[picks.length - 1].row.place : 0;
  return {
    amount: pence(total),
    holdings: picks.map(({ row: r, why }) => ({
      lei: r.lei, name: r.name, ticker: r.ticker, sector: r.sector, place: r.place, score: r.score, ranks: r.ranks,
      price_gbp: r.price_gbp, shares: s.shares.get(r.lei), value: pence(s.shares.get(r.lei) * r.price_gbp), why,
    })),
    trades: s.trades.sort((a, b) => (a.side === b.side ? b.value - a.value || (a.lei < b.lei ? -1 : 1) : a.side === 'sell' ? -1 : 1)), // sell first, to pay for the rest
    passed: passed.filter((r) => r.place < last && !heldBy.has(r.lei)).map(({ lei, name, place, sector }) => ({ lei, name, place, sector })),
    bought: pence(s.bought), sold: pence(s.sold), cost: pence(s.cost), cash: pence(s.cash),
    turnover: held.length && total ? Math.round((Math.min(s.bought, s.sold) / total) * 1e4) / 1e4 : null, // the smaller of the two, as funds report it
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

module.exports = { RULES, DEFAULT_AMOUNT, quarterOf, nextQuarter, rebalance, ineligible, dividendsOn, track };
