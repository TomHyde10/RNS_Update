// Postgres storage for key figures saved through MCP (ADR-012). A save
// overwrites the row for (lei, filing_url); no history (ADR-015). Same pool/TLS pattern as
// lib/watchlistStore.js; no in-memory fallback (figures must survive restarts).
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(DATABASE_URL);

let pool = null;
let schemaReady = null;

function sslOptions() {
  if (process.env.DATABASE_SSL_VERIFY === 'false') return { rejectUnauthorized: false };
  const ca = process.env.DATABASE_SSL_CA;
  return ca ? { ca: ca.replace(/\\n/g, '\n') } : { rejectUnauthorized: true };
}

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: DATABASE_URL, ssl: sslOptions() });
    pool.on('error', (err) => console.error('Postgres idle connection error:', err.message || err));
  }
  return pool;
}

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS filing_figures (
        id SERIAL PRIMARY KEY,
        lei TEXT NOT NULL,
        filing_url TEXT NOT NULL,
        period_end DATE NOT NULL,
        period_type TEXT NOT NULL,
        figures JSONB NOT NULL DEFAULT '{}',
        extras JSONB NOT NULL DEFAULT '[]',
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        superseded_at TIMESTAMPTZ
      );
      CREATE INDEX IF NOT EXISTS filing_figures_lei_period ON filing_figures (lei, period_end);
      CREATE UNIQUE INDEX IF NOT EXISTS filing_figures_current ON filing_figures (lei, filing_url) WHERE superseded_at IS NULL;
      -- ADR-015: history is no longer kept; clears rows superseded under ADR-012.
      DELETE FROM filing_figures WHERE superseded_at IS NOT NULL;
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

function toRow(r) {
  return {
    id: r.id,
    lei: r.lei,
    filing_url: r.filing_url,
    period_end: r.period_end instanceof Date ? r.period_end.toISOString().slice(0, 10) : String(r.period_end),
    period_type: r.period_type,
    figures: r.figures || {},
    extras: r.extras || [],
    saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  };
}

// `row` is already validated (lib/figures.js). Returns { row, replaced }.
async function saveFigures(lei, row) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const old = await client.query(
      'DELETE FROM filing_figures WHERE lei = $1 AND filing_url = $2',
      [lei, row.filing_url]
    );
    const { rows } = await client.query(
      `INSERT INTO filing_figures (lei, filing_url, period_end, period_type, figures, extras)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING *`,
      [lei, row.filing_url, row.period_end, row.period_type, JSON.stringify(row.figures), JSON.stringify(row.extras)]
    );
    await client.query('COMMIT');
    return { row: toRow(rows[0]), replaced: old.rowCount > 0 };
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// Saved rows for these LEIs, newest period first.
async function listFigures(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT * FROM filing_figures WHERE lei = ANY($1)
     ORDER BY period_end DESC, saved_at DESC`,
    [leis]
  );
  return rows.map(toRow);
}

module.exports = { enabled, saveFigures, listFigures, getPool };
