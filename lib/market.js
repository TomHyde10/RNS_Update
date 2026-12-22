// Betas, price returns and group averages (ADR-038) from the stored closes. Everything but load() is pure.
// A series is { dates, closes }, oldest first.
const { addDays } = require('./prices');

const WEEKS = 104; // weekly moves used for a beta
const MIN_WEEKS = 52; // fewer than this: no beta
const TRUSTS = 'Investment trusts';
// The group a company is compared with: its sector, or all trusts together ('' without a sector).
const groupOf = (c) => (c.kind === 'company' ? c.sector || '' : TRUSTS);

const round = (v, dp) => Math.round(v * 10 ** dp) / 10 ** dp;
// Monday-Friday weeks, numbered (1970-01-01 was a Thursday).
const weekOf = (ymd) => Math.floor((Date.parse(ymd) / 86400000 + 3) / 7);

// Earlier closes put on the latest share count: divided by every later split (ratio = new/old shares).
function splitAdjusted({ dates, closes }, splits = []) {
  const out = closes.slice();
  for (const s of splits) for (let i = 0; i < dates.length && dates[i] < s.date; i++) if (s.date <= dates[dates.length - 1]) out[i] /= s.ratio;
  return { dates, closes: out };
}

const VOLUME_DAYS = [5, 30, 90];
// The latest day's volume against the average of the trading days before it. rows: priceStore.volumes', newest first.
// An average is null until that many days are stored. Pence become pounds.
function volumeTable([latest, ...before]) {
  if (!latest) return null;
  const unit = latest.currency === 'GBX' ? 100 : 1;
  const averages = VOLUME_DAYS.map((days) => {
    const rows = before.slice(0, days);
    if (rows.length < days) return { days, shares: null, value: null, percent: null };
    const mean = (key) => rows.reduce((t, r) => t + r[key], 0) / days;
    const shares = mean('shares');
    return { days, shares: Math.round(shares), value: Math.round(mean('value') / unit), percent: shares ? round((latest.shares / shares) * 100, 1) : null };
  });
  return { date: latest.date, currency: latest.currency === 'GBX' ? 'GBP' : latest.currency, shares: Math.round(latest.shares), value: Math.round(latest.value / unit), averages };
}

// `series` read on each of `dates`: the last close on or before it, null before the first.
function align(series, dates) {
  let i = -1;
  return dates.map((d) => {
    while (i + 1 < series.dates.length && series.dates[i + 1] <= d) i++;
    return i < 0 ? null : series.closes[i];
  });
}

// The same day `years` earlier (29 February: the 28th).
const yearsBefore = (ymd, years) => `${Number(ymd.slice(0, 4)) - years}${ymd.slice(4) === '-02-29' ? '-02-28' : ymd.slice(4)}`;

// The move from the last close on or before the day `years` before `to` to the latest close; null if not listed then.
function returnOver(series, years, to) {
  const [then] = align(series, [yearsBefore(to, years)]);
  return then ? round(series.closes[series.closes.length - 1] / then - 1, 4) : null;
}

// Share against index over the latest 104 complete weeks. A week counts only when both have a close in it and in the
// week before. { raw, adjusted, explained (R²), weeks } or null.
function beta(share, index) {
  if (!share || !index || !index.dates.length) return null;
  const weekly = ({ dates, closes }) => new Map(dates.map((d, i) => [weekOf(d), closes[i]]));
  const s = weekly(share);
  const m = weekly(index);
  const end = weekOf(addDays(index.dates[index.dates.length - 1], 3)) - 1; // a week is complete once it has Friday's close, or a later week has begun
  const moves = [];
  for (let w = end - WEEKS + 1; w <= end; w++) {
    if (s.has(w) && s.has(w - 1) && m.has(w) && m.has(w - 1)) moves.push([s.get(w) / s.get(w - 1) - 1, m.get(w) / m.get(w - 1) - 1]);
  }
  const n = moves.length;
  if (n < MIN_WEEKS) return null;
  const my = moves.reduce((t, x) => t + x[0], 0) / n;
  const mx = moves.reduce((t, x) => t + x[1], 0) / n;
  let sxy = 0;
  let sxx = 0;
  let syy = 0;
  for (const [y, x] of moves) { sxy += (y - my) * (x - mx); sxx += (x - mx) ** 2; syy += (y - my) ** 2; }
  if (!sxx || !syy) return null;
  const raw = sxy / sxx;
  return { raw: round(raw, 2), adjusted: round(0.67 * raw + 0.33, 2), explained: round((sxy * sxy) / sxx / syy, 2), weeks: n };
}

// Equal-weighted average of the members, starting at 100. Weights are reset at each month's end, which is also when a
// new listing joins.
function average(members) {
  const dates = [...new Set(members.flatMap((m) => m.dates))].sort();
  const rows = members.map((m) => align(m, dates));
  const closes = [];
  let level = 100;
  let base = 0;
  dates.forEach((d, i) => {
    const moves = rows.filter((r) => r[base] !== null).map((r) => r[i] / r[base]);
    closes.push((level * moves.reduce((t, x) => t + x, 0)) / moves.length);
    if (dates[i + 1] && dates[i + 1].slice(0, 7) !== d.slice(0, 7)) { level = closes[i]; base = i; }
  });
  return { dates, closes: closes.map((v) => round(v, 2)) };
}

// companies: [{ lei, kind, sector, code }]. Returns { byLei: Map(lei -> { return_1y, return_5y, beta, date }),
// averages: Map(group -> series) }. One group's closes are held at a time.
async function load(companies, { priceStore, indexCode, now = new Date() }) {
  const byLei = new Map();
  const averages = new Map();
  if (!priceStore.enabled) return { byLei, averages };
  const from = addDays(yearsBefore(now.toISOString().slice(0, 10), 5), -10); // a few days' slack for weekends and holidays
  const index = (await priceStore.series([indexCode], from)).get(indexCode) || null;
  const groups = new Map();
  for (const c of companies) if (c.code) (groups.get(groupOf(c)) || groups.set(groupOf(c), []).get(groupOf(c))).push(c);
  for (const [group, list] of groups) {
    const codes = [...new Set(list.map((c) => c.code))];
    const closes = await priceStore.series(codes, from);
    const splits = await priceStore.splitsFor(codes);
    const adjusted = new Map([...closes].map(([code, s]) => [code, splitAdjusted(s, splits.filter((x) => x.code === code))]));
    for (const c of list) {
      const s = adjusted.get(c.code);
      if (!s) continue;
      const date = s.dates[s.dates.length - 1];
      byLei.set(c.lei, { return_1y: returnOver(s, 1, date), return_5y: returnOver(s, 5, date), beta: beta(s, index), date });
    }
    if (group && adjusted.size > 1) averages.set(group, average([...adjusted.values()]));
  }
  return { byLei, averages };
}

module.exports = { TRUSTS, VOLUME_DAYS, groupOf, splitAdjusted, volumeTable, align, yearsBefore, returnOver, beta, average, load };
