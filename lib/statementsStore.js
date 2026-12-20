// Postgres storage for normalised statements (ADR-018), one row per
// (lei, filing_url); a save overwrites it. Shares figuresStore's pool.
const { enabled, getPool } = require('./figuresStore');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS filing_statements (
        lei TEXT NOT NULL,
        filing_url TEXT NOT NULL,
        period_end DATE NOT NULL,
        period_type TEXT NOT NULL,
        currency TEXT NOT NULL,
        lines JSONB NOT NULL DEFAULT '{}',
        adjustments JSONB NOT NULL DEFAULT '[]',
        warnings JSONB NOT NULL DEFAULT '[]',
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lei, filing_url)
      );
      -- ADR-021: your own adjustment rules, one list per company, applied to every period.
      CREATE TABLE IF NOT EXISTS adjustment_rules (
        lei TEXT PRIMARY KEY,
        rules JSONB NOT NULL DEFAULT '[]',
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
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
    currency: r.currency,
    lines: r.lines || {},
    adjustments: r.adjustments || [],
    warnings: r.warnings || [],
    saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  };
}

// `row` is already validated and merged (lib/statements.js, lib/esef.js). Returns { row, replaced }.
async function saveStatements(lei, row) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `INSERT INTO filing_statements (lei, filing_url, period_end, period_type, currency, lines, adjustments, warnings)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT (lei, filing_url) DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
       currency = EXCLUDED.currency, lines = EXCLUDED.lines, adjustments = EXCLUDED.adjustments, warnings = EXCLUDED.warnings, saved_at = now()
     RETURNING *, (xmax <> 0) AS replaced`,
    [lei, row.filing_url, row.period_end, row.period_type, row.currency, JSON.stringify(row.lines), JSON.stringify(row.adjustments), JSON.stringify(row.warnings || [])]
  );
  return { row: toRow(rows[0]), replaced: rows[0].replaced };
}

// Saved rows for these LEIs, newest period first.
async function listStatements(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT * FROM filing_statements WHERE lei = ANY($1) ORDER BY period_end DESC, saved_at DESC',
    [leis]
  );
  return rows.map(toRow);
}

// lei -> rules list (validated by lib/statements.js), for these LEIs; absent means none.
async function listRules(leis) {
  if (!leis.length) return {};
  await ensureSchema();
  const { rows } = await getPool().query('SELECT lei, rules FROM adjustment_rules WHERE lei = ANY($1)', [leis]);
  return Object.fromEntries(rows.map((r) => [r.lei, r.rules || []]));
}

// Replaces the company's whole rule list; an empty list removes the row.
async function saveRules(lei, rules) {
  await ensureSchema();
  if (!rules.length) {
    await getPool().query('DELETE FROM adjustment_rules WHERE lei = $1', [lei]);
    return [];
  }
  const { rows } = await getPool().query(
    `INSERT INTO adjustment_rules (lei, rules) VALUES ($1, $2)
     ON CONFLICT (lei) DO UPDATE SET rules = EXCLUDED.rules, saved_at = now() RETURNING rules`,
    [lei, JSON.stringify(rules)]
  );
  return rows[0].rules;
}

// Saved statements for these LEIs with each period's bridge worked out from its company's rules.
async function listWithBridge(leis, bridge) {
  const [rows, rules] = await Promise.all([listStatements(leis), listRules(leis)]);
  const { ratios } = require('./statements');
  return { rules, statements: rows.map((r) => ({ ...r, bridge: bridge(r, rules[r.lei] || []), ratios: ratios(r, rows) })) };
}

module.exports = { enabled, saveStatements, listStatements, listRules, saveRules, listWithBridge };
