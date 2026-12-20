// LSE share prices from Yahoo Finance's chart endpoint (ADR-023), for valuation ratios.
// Unofficial: no key and no published terms, so it can change or refuse without notice; a failure only
// leaves the valuation rows blank. One call per ticker brings five years of daily closes and the latest
// price, kept in memory for PRICE_TTL_MS.
const { valuation } = require('./statements');

const PRICE_TTL_MS = 6 * 60 * 60 * 1000;
const cache = new Map(); // symbol -> { at, promise }

// LSE tickers with a dot (BT.A) are written with a dash on Yahoo (BT-A.L).
const yahooSymbol = (ticker) => (ticker ? `${ticker.replace(/\./g, '-')}.L` : null);

async function fetchHistory(symbol) {
  const url = `https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(symbol)}?range=5y&interval=1d`;
  const res = await fetch(url, { headers: { 'User-Agent': 'Mozilla/5.0', Accept: 'application/json' }, signal: AbortSignal.timeout(15000) });
  if (!res.ok) throw new Error(`Yahoo Finance answered ${res.status} for ${symbol}`);
  const result = (await res.json())?.chart?.result?.[0];
  if (!result || !result.meta) throw new Error(`Yahoo Finance has no prices for ${symbol}`);
  // London prices come in pence (GBp, sometimes GBX); statements are in pounds.
  const pence = /^(GBp|GBX)$/.test(result.meta.currency);
  const currency = pence ? 'GBP' : String(result.meta.currency || '').toUpperCase();
  const scale = pence ? 0.01 : 1;
  const money = (v) => Math.round(v * scale * 1e6) / 1e6; // drops float noise like 4.8060000610351565
  const closes = (result.timestamp || [])
    .map((t, i) => [new Date(t * 1000).toISOString().slice(0, 10), result.indicators?.quote?.[0]?.close?.[i]])
    .filter(([, c]) => typeof c === 'number' && Number.isFinite(c))
    .map(([d, c]) => [d, money(c)]);
  const latest = result.meta.regularMarketPrice;
  return {
    symbol,
    currency,
    closes,
    now: typeof latest === 'number' ? { price: money(latest), date: new Date(result.meta.regularMarketTime * 1000).toISOString().slice(0, 10) } : null,
  };
}

function history(symbol) {
  const hit = cache.get(symbol);
  if (hit && Date.now() - hit.at < PRICE_TTL_MS) return hit.promise;
  const promise = fetchHistory(symbol);
  cache.set(symbol, { at: Date.now(), promise });
  promise.catch(() => cache.delete(symbol)); // retry a failure on the next request
  return promise;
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
    current[lei] = { period_end: latest.period_end, ...value(latest, h.now) };
  }));
  return current;
}

module.exports = { attachValuation, yahooSymbol, closeOn, fetchHistory, cache };
