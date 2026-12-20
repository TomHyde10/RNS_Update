// LSE share prices from Yahoo Finance's chart endpoint (ADR-023), for valuation ratios.
// Unofficial: no key and no published terms, so it can change or refuse without notice; a failure only
// leaves the valuation rows blank. Closes are kept in Postgres (lib/pricesStore.js) and Yahoo is asked at
// most once per ticker per trading day: five years the first time, then only the days since the last close.
// "Now" is the latest end-of-day close, not a live price.
const { valuation } = require('./statements');
const store = require('./pricesStore');

const DAY_MS = 86400000;
const RETRY_AFTER_MS = 60 * 60 * 1000; // after a failed fetch, use what's stored for an hour before asking again
const failedAt = new Map(); // symbol -> { at, error }
const inflight = new Map(); // symbol -> promise, so concurrent requests share one fetch

// LSE tickers with a dot inside (BT.A) take a dash on Yahoo (BT-A.L); a trailing dot (JD.) is dropped (JD.L).
const yahooSymbol = (ticker) => (ticker ? `${ticker.replace(/\.+$/, '').replace(/\./g, '-')}.L` : null);

// The latest weekday 17:00 UTC at or before now: after it, that day's close is final (LSE shuts at 16:30
// London, 15:30 or 16:30 UTC). A fetch before it can bring no new close.
function lastCloseTime(now = Date.now()) {
  const d = new Date(now);
  d.setUTCHours(17, 0, 0, 0);
  if (d.getTime() > now) d.setTime(d.getTime() - DAY_MS);
  while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setTime(d.getTime() - DAY_MS);
  return d.getTime();
}

// Daily closes from Yahoo since `from` (YYYY-MM-DD), or five years when from is null. Today's bar is left
// out until the close is final, so a mid-session price is never stored as a close.
async function fetchCloses(symbol, from, now = Date.now()) {
  const span = from ? `period1=${Math.floor(Date.parse(from) / 1000)}&period2=${Math.floor(now / 1000)}` : 'range=5y';
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?${span}&interval=1d`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Yahoo Finance answered ${res.status} for ${symbol}`);
  const result = (await res.json())?.chart?.result?.[0];
  if (!result || !result.meta) throw new Error(`Yahoo Finance has no prices for ${symbol}`);
  // London prices come in pence (GBp, sometimes GBX); statements are in pounds.
  const pence = /^(GBp|GBX)$/.test(result.meta.currency);
  const currency = pence ? 'GBP' : String(result.meta.currency || '').toUpperCase();
  const money = (v) => Math.round(v * (pence ? 0.01 : 1) * 1e6) / 1e6; // drops float noise like 4.8060000610351565
  const lastFinal = new Date(lastCloseTime(now)).toISOString().slice(0, 10);
  const closes = (result.timestamp || [])
    .map((t, i) => [new Date(t * 1000).toISOString().slice(0, 10), result.indicators?.quote?.[0]?.close?.[i]])
    .filter(([d, c]) => typeof c === 'number' && Number.isFinite(c) && d <= lastFinal)
    .map(([d, c]) => [d, money(c)]);
  return { currency, closes };
}

async function refresh(symbol) {
  const stored = await store.loadPrices(symbol);
  if (stored && stored.fetchedAt >= lastCloseTime()) return stored;
  const failed = failedAt.get(symbol);
  if (failed && Date.now() - failed.at < RETRY_AFTER_MS) {
    if (stored) return stored;
    throw failed.error;
  }
  try {
    // A week of overlap picks up any corrected closes.
    const last = stored && stored.closes.length ? stored.closes[stored.closes.length - 1][0] : null;
    const from = last ? new Date(Date.parse(last) - 7 * DAY_MS).toISOString().slice(0, 10) : null;
    const fresh = await fetchCloses(symbol, from);
    await store.savePrices(symbol, fresh.currency, fresh.closes);
    failedAt.delete(symbol);
    return store.loadPrices(symbol);
  } catch (err) {
    failedAt.set(symbol, { at: Date.now(), error: err });
    if (stored) return stored;
    throw err;
  }
}

function history(symbol) {
  if (!inflight.has(symbol)) inflight.set(symbol, refresh(symbol).finally(() => inflight.delete(symbol)));
  return inflight.get(symbol);
}

// The last close on or before date, if within a week of it (a period end can fall on a weekend or holiday).
function closeOn(h, date) {
  const limit = new Date(Date.parse(date) - 7 * 86400000).toISOString().slice(0, 10);
  for (let i = h.closes.length - 1; i >= 0; i -= 1) {
    const [d, c] = h.closes[i];
    if (d <= date) return d >= limit ? { price: c, date: d } : null;
  }
  return null;
}

// Adds valuation to each statement row (at its period-end close) and returns, per company, a valuation of the
// latest period at today's price. companies: [{ lei, ticker }].
async function attachValuation(statements, companies) {
  const tickerOf = new Map(companies.map((c) => [c.lei, c.ticker]));
  const current = {};
  const leis = [...new Set(statements.map((r) => r.lei))];
  await Promise.all(leis.map(async (lei) => {
    const rows = statements.filter((r) => r.lei === lei);
    const symbol = yahooSymbol(tickerOf.get(lei));
    const fail = (error) => {
      for (const r of rows) r.valuation = { error };
      current[lei] = { error };
    };
    if (!symbol) return fail('No ticker set for this company.');
    let h;
    try {
      h = await history(symbol);
    } catch (err) {
      return fail(`No share price: ${err.message}`);
    }
    const value = (row, at) => {
      if (h.currency !== row.currency) return { error: `Prices are in ${h.currency}, statements in ${row.currency}.` };
      if (!at) return { error: 'No share price for this date.' };
      return { price: at.price, price_date: at.date, ...valuation(row, rows, at.price) };
    };
    for (const r of rows) r.valuation = value(r, closeOn(h, r.period_end));
    const latest = rows.reduce((a, r) => (!a || r.period_end > a.period_end ? r : a), null);
    const [date, price] = h.closes[h.closes.length - 1] || [];
    current[lei] = { period_end: latest.period_end, ...value(latest, date ? { price, date } : null) };
  }));
  return current;
}

module.exports = { attachValuation, yahooSymbol, closeOn, fetchCloses, lastCloseTime, failedAt };
