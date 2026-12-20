// Daily closing prices kept in Postgres (ADR-023), so each ticker is fetched from Yahoo at most once per
// trading day: the first time for five years, after that only the missing days. Without DATABASE_URL the
// closes live in memory for the life of the process. Prices are stored in major units (pounds, not pence).
const { enabled, getPool } = require('./figuresStore');

const memory = new Map(); // symbol -> { currency, fetchedAt, closes: Map(date -> close) }

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS price_symbols (
        symbol TEXT PRIMARY KEY,
        currency TEXT NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS share_prices (
        symbol TEXT NOT NULL,
        date DATE NOT NULL,
        close DOUBLE PRECISION NOT NULL,
        PRIMARY KEY (symbol, date)
      );
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// { currency, fetchedAt (ms), closes: [[YYYY-MM-DD, close]] oldest first }, or null if never fetched.
async function loadPrices(symbol) {
  if (!enabled) {
    const m = memory.get(symbol);
    return m ? { currency: m.currency, fetchedAt: m.fetchedAt, closes: [...m.closes].sort(([a], [b]) => (a < b ? -1 : 1)) } : null;
  }
  await ensureSchema();
  const pool = getPool();
  const head = (await pool.query('SELECT currency, fetched_at FROM price_symbols WHERE symbol = $1', [symbol])).rows[0];
  if (!head) return null;
  const { rows } = await pool.query("SELECT to_char(date, 'YYYY-MM-DD') AS date, close FROM share_prices WHERE symbol = $1 ORDER BY date", [symbol]);
  return { currency: head.currency, fetchedAt: head.fetched_at.getTime(), closes: rows.map((r) => [r.date, r.close]) };
}

// Adds or corrects closes and records the fetch time. Earlier closes not in `closes` are kept.
async function savePrices(symbol, currency, closes) {
  if (!enabled) {
    const m = memory.get(symbol) || { closes: new Map() };
    for (const [d, c] of closes) m.closes.set(d, c);
    memory.set(symbol, { currency, fetchedAt: Date.now(), closes: m.closes });
    return;
  }
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (closes.length) {
      await client.query(
        `INSERT INTO share_prices (symbol, date, close)
         SELECT $1, d, c FROM unnest($2::date[], $3::float8[]) AS t(d, c)
         ON CONFLICT (symbol, date) DO UPDATE SET close = EXCLUDED.close`,
        [symbol, closes.map(([d]) => d), closes.map(([, c]) => c)]
      );
    }
    await client.query(
      `INSERT INTO price_symbols (symbol, currency, fetched_at) VALUES ($1, $2, now())
       ON CONFLICT (symbol) DO UPDATE SET currency = EXCLUDED.currency, fetched_at = now()`,
      [symbol, currency]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { enabled, loadPrices, savePrices, memory };
