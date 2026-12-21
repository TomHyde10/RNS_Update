// One-off check that EODHD covers the watchlist before we build on it.
// Usage: node scripts/eodhd-check.js [--sample N] [--bulk]
// The key comes from EODHD_API_KEY or the secret file /etc/secrets/EODHD_API_KEY.
// Reads the watchlist from Postgres when DATABASE_URL is set, else the
// default tickers in config/tickers.js. Uses 1 + N API calls (default N=3);
// --bulk also tries the whole-exchange last-day call, which costs ~100 calls
// and may not be on the free plan.
require('../lib/secretFiles'); // before watchlistStore, which reads DATABASE_URL at load
const defaultTickers = require('../config/tickers');
const watchlistStore = require('../lib/watchlistStore');

const KEY = process.env.EODHD_API_KEY;
const args = process.argv.slice(2);
const sample = Number(args[args.indexOf('--sample') + 1]) || 3;

async function get(path) {
  const url = `https://eodhd.com/api/${path}${path.includes('?') ? '&' : '?'}fmt=json&api_token=${encodeURIComponent(KEY)}`;
  const res = await fetch(url);
  const text = await res.text();
  if (!res.ok) throw new Error(`${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 200)}`);
  return JSON.parse(text);
}

// EODHD writes share classes with '-' where the LSE uses '.' (BT.A -> BT-A).
const codeFor = (ticker) => ticker.replace(/\./g, '-');

async function watchlist() {
  if (watchlistStore.enabled) {
    const rows = await watchlistStore.listCompanies();
    return rows.map((c) => ({ name: c.name, kind: c.kind, ticker: c.ticker || defaultTickers[c.lei] || '' }));
  }
  return Object.entries(defaultTickers).map(([lei, ticker]) => ({ name: lei, kind: '?', ticker }));
}

const count = (items, key) => Object.entries(items.reduce((m, i) => ((m[i[key]] = (m[i[key]] || 0) + 1), m), {}))
  .sort((a, b) => b[1] - a[1]).map(([k, n]) => `${k || '(blank)'} ${n}`).join(', ');

async function main() {
  if (!KEY) throw new Error('Set EODHD_API_KEY first.');
  const companies = await watchlist();
  const noTicker = companies.filter((c) => !c.ticker);
  console.log(`Watchlist: ${companies.length} companies (${watchlistStore.enabled ? 'database' : 'config/tickers.js'}), ${noTicker.length} without a ticker.`);

  const symbols = await get('exchange-symbol-list/LSE');
  console.log(`\nEODHD LSE symbol list: ${symbols.length} symbols. Types: ${count(symbols, 'Type')}.`);
  const byCode = new Map(symbols.map((s) => [String(s.Code).toUpperCase(), s]));

  const found = [];
  const missing = [];
  for (const c of companies.filter((c) => c.ticker)) {
    const s = byCode.get(codeFor(c.ticker));
    (s ? found : missing).push({ ...c, symbol: s });
  }
  console.log(`Matched ${found.length} of ${found.length + missing.length} watchlist tickers.`);
  console.log(`Matched currencies: ${count(found.map((f) => f.symbol), 'Currency')}.`);
  console.log(`Matched types: ${count(found.map((f) => f.symbol), 'Type')}.`);
  if (missing.length) console.log(`Missing: ${missing.map((m) => `${m.ticker} (${m.name})`).join('; ')}`);
  const oddCurrency = found.filter((f) => f.symbol.Currency !== 'GBX');
  if (oddCurrency.length) console.log(`Not in pence: ${oddCurrency.map((f) => `${f.ticker} ${f.symbol.Currency}`).join(', ')}`);

  // A few real prices, one trust and one company where possible, to see the units.
  const picks = [found.find((f) => f.kind === 'trust'), found.find((f) => f.kind === 'company'), ...found]
    .filter((f, i, a) => f && a.indexOf(f) === i).slice(0, sample);
  const from = new Date(Date.now() - 10 * 864e5).toISOString().slice(0, 10);
  console.log('\nRecent closes:');
  for (const p of picks) {
    try {
      const rows = await get(`eod/${codeFor(p.ticker)}.LSE?from=${from}`);
      const last = rows[rows.length - 1];
      console.log(`  ${p.ticker} (${p.name}, ${p.symbol.Currency}): ${rows.length} days, last ${last ? `${last.date} close ${last.close} volume ${last.volume}` : 'none'}`);
    } catch (err) {
      console.log(`  ${p.ticker}: ${err.message}`);
    }
  }

  if (args.includes('--bulk')) {
    try {
      const bulk = await get('eod-bulk-last-day/LSE');
      const codes = new Set(bulk.map((b) => String(b.code).toUpperCase()));
      console.log(`\nBulk last day: ${bulk.length} rows, date ${bulk[0] && bulk[0].date}; covers ${found.filter((f) => codes.has(codeFor(f.ticker))).length} of ${found.length} matched tickers.`);
    } catch (err) {
      console.log(`\nBulk last day failed: ${err.message}`);
    }
  }
}

main().then(() => process.exit(0), (err) => { console.error(err.message); process.exit(1); });
