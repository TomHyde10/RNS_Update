// Postgres storage for statements as written (ADR-024), one row per (lei, filing_url); a save
// overwrites it. Shares figuresStore's pool.
const { enabled, getPool } = require('./figuresStore');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS reported_statements (
        lei TEXT NOT NULL,
        filing_url TEXT NOT NULL,
        period_end DATE NOT NULL,
        period_type TEXT NOT NULL,
        source TEXT NOT NULL,
        currency TEXT NOT NULL,
        scale BIGINT NOT NULL,
        statements JSONB NOT NULL,
        warnings JSONB NOT NULL DEFAULT '[]',
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lei, filing_url)
      );
      -- ADR-024 replaced the template statements and adjustment rules (both emptied 2026-12-21).
      DROP TABLE IF EXISTS filing_statements;
      DROP TABLE IF EXISTS adjustment_rules;
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

function toRow(r) {
  return {
    lei: r.lei,
    filing_url: r.filing_url,
    period_end: r.period_end instanceof Date ? r.period_end.toISOString().slice(0, 10) : String(r.period_end),
    period_type: r.period_type,
    source: r.source,
    currency: r.currency,
    scale: Number(r.scale),
    statements: r.statements || {},
    warnings: r.warnings || [],
    saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  };
}

// `row` is already validated (lib/reportedStatements.js) or built (lib/esef.js). Returns { row, replaced }.
async function saveStatements(lei, row) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, warnings)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (lei, filing_url) DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
       source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
       warnings = EXCLUDED.warnings, saved_at = now()
     RETURNING *, (xmax <> 0) AS replaced`,
    [lei, row.filing_url, row.period_end, row.period_type, row.source, row.currency, row.scale, JSON.stringify(row.statements), JSON.stringify(row.warnings || [])]
  );
  return { row: toRow(rows[0]), replaced: rows[0].replaced };
}

// Saved rows for these LEIs, newest period first.
async function listStatements(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT * FROM reported_statements WHERE lei = ANY($1) ORDER BY period_end DESC, saved_at DESC',
    [leis]
  );
  return rows.map(toRow);
}

module.exports = { enabled, saveStatements, listStatements, ensureSchema };
