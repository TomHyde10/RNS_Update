// Accepted rebalances (ADR-052, ADR-058). Rows are only ever added, never changed or removed. Two records share the table, told
// apart by `quarter`: '2027-01' is a month by today's rules, '2026-Q4' a quarter by the old ones.
const { enabled, getPool } = require('./db');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS portfolio_rebalances (
        quarter TEXT PRIMARY KEY,
        price_date DATE NOT NULL,
        result JSONB NOT NULL,
        rules JSONB NOT NULL,
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )`).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Newest first: [{ quarter, price_date, saved_at, rules, amount, holdings, trades, ... }].
async function list() {
  if (!enabled) return [];
  await ensureSchema();
  const { rows } = await getPool().query('SELECT quarter, price_date::text AS price_date, result, rules, saved_at FROM portfolio_rebalances ORDER BY quarter DESC');
  return rows.map(({ result, ...r }) => ({ ...r, ...result }));
}

// False if the month or quarter already has one.
async function save({ quarter, price_date, rules, result }) {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    'INSERT INTO portfolio_rebalances (quarter, price_date, result, rules) VALUES ($1, $2, $3, $4) ON CONFLICT (quarter) DO NOTHING',
    [quarter, price_date, JSON.stringify(result), JSON.stringify(rules)]
  );
  return rowCount === 1;
}

module.exports = { enabled, list, save };
