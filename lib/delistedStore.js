// Companies that have left the market, for the factor history only (ADR-049). config/delisted.js is the drafted list; a
// row here overrides or adds to it. Postgres only, like the history.
const { enabled, getPool } = require('./db');
const DRAFT = require('../config/delisted');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS delisted_companies (
        lei TEXT PRIMARY KEY,
        name TEXT, -- null in name, ticker, sector and last_day: as drafted
        ticker TEXT,
        sector TEXT,
        last_day DATE, -- the last trading day
        included BOOLEAN NOT NULL DEFAULT true,
        prices JSONB -- the last search for its closes: { ticker, closes, first, last } or { ticker, last_day, error }
      );
      CREATE TABLE IF NOT EXISTS delisted_state (id INTEGER PRIMARY KEY CHECK (id = 1), included BOOLEAN NOT NULL);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Its closes' code in price_closes: never the ticker, which another company may have now.
const priceCode = (lei) => `${lei}.GONE`;
// Whether closes ending on `last` can be those of a company whose last trading day was `day` (a reused ticker's aren't).
const SLACK_DAYS = 20;
const nearLastDay = (last, day) => Math.abs(Date.parse(last) - Date.parse(day)) <= SLACK_DAYS * 86400000;
// The last search still answers for this ticker and last trading day.
const settled = (p, c) => Boolean(p && p.ticker === c.ticker && (p.closes ? nearLastDay(p.last, c.last_day) : p.last_day === c.last_day));

// { included: the main switch, companies: [{ lei, name, ticker, sector, last_day, included, drafted, prices }] }.
// `prices` is null until they have been searched for with this ticker and date.
async function list() {
  await ensureSchema();
  const [{ rows }, { rows: [state] }] = await Promise.all([
    getPool().query('SELECT *, last_day::text AS last_day FROM delisted_companies'),
    getPool().query('SELECT included FROM delisted_state WHERE id = 1'),
  ]);
  const byLei = new Map(DRAFT.map((c) => [c.lei, { ...c, included: true, drafted: true, prices: null }]));
  for (const r of rows) {
    const base = byLei.get(r.lei) || { drafted: false };
    const c = { lei: r.lei, name: r.name ?? base.name ?? '', ticker: r.ticker ?? base.ticker ?? '', sector: r.sector ?? base.sector ?? '', last_day: r.last_day ?? base.last_day, included: r.included, drafted: base.drafted };
    byLei.set(r.lei, { ...c, prices: settled(r.prices, c) ? r.prices : null });
  }
  return { included: Boolean(state && state.included), companies: [...byLei.values()].sort((a, b) => a.name.localeCompare(b.name)) };
}

// Changes only the fields given; adds the company if it's new.
async function save({ lei, name = null, ticker = null, sector = null, last_day = null, included = null, prices = null }) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO delisted_companies AS d (lei, name, ticker, sector, last_day, included, prices) VALUES ($1, $2, $3, $4, $5, coalesce($6, true), $7)
     ON CONFLICT (lei) DO UPDATE SET name = coalesce($2, d.name), ticker = coalesce($3, d.ticker), sector = coalesce($4, d.sector),
       last_day = coalesce($5, d.last_day), included = coalesce($6, d.included), prices = coalesce($7, d.prices)`,
    [lei, name, ticker, sector, last_day, included, prices]
  );
}

async function remove(lei) {
  await ensureSchema();
  await getPool().query('DELETE FROM delisted_companies WHERE lei = $1', [lei]);
}

async function setIncluded(included) {
  await ensureSchema();
  await getPool().query('INSERT INTO delisted_state (id, included) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET included = $1', [included]);
}

// The companies to rank in past months, as factorHistory.update takes them: none with the main switch off, and none without closes. One back on
// the watchlist (`watched`: a Set of LEIs) counts there instead.
async function forHistory(watched = new Set()) {
  if (!enabled) return [];
  const { included, companies } = await list();
  return !included ? [] : companies.filter((c) => c.included && c.prices && c.prices.closes && !watched.has(c.lei))
    .map((c) => ({ lei: c.lei, name: c.name, kind: 'company', sector: c.sector, country: 'GB', last_day: c.last_day, code: priceCode(c.lei) }));
}

module.exports = { enabled, ensureSchema, priceCode, nearLastDay, list, save, remove, setIncluded, forHistory };
