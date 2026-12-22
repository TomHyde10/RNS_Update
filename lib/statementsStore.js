// Postgres storage for statements as written (ADR-024), one row per (lei, filing_url); a save
// overwrites it. Shares figuresStore's pool.
const { enabled, getPool } = require('./db');
const { checkSizes, gradeStatements } = require('./reportedStatements');
const shareCount = require('./shareCount');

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
      -- ADR-030: which builder version made an ESEF row (null for statements Claude read). Rows from before are v1.
      ALTER TABLE reported_statements ADD COLUMN IF NOT EXISTS builder_version INTEGER;
      UPDATE reported_statements SET builder_version = 1 WHERE source = 'esef' AND builder_version IS NULL;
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
    builder_version: r.builder_version == null ? null : Number(r.builder_version),
  };
}

// `row` is already validated (lib/reportedStatements.js) or built (lib/esef.js). Returns { row, replaced }.
async function saveStatements(lei, row) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, warnings, builder_version)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     ON CONFLICT (lei, filing_url) DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
       source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
       warnings = EXCLUDED.warnings, builder_version = EXCLUDED.builder_version, saved_at = now()
     RETURNING *, (xmax <> 0) AS replaced`,
    [lei, row.filing_url, row.period_end, row.period_type, row.source, row.currency, row.scale, JSON.stringify(row.statements), JSON.stringify(row.warnings || []), row.builder_version ?? null]
  );
  return { row: toRow(rows[0]), replaced: rows[0].replaced };
}

// EPS tagged in the wrong unit (3i: 539.4 pence as £539.4) put right, with a warning: the shares it implies are 100 times out.
function checkEps(row, count) {
  const income = row.source === 'esef' && count && row.statements.income;
  if (!income) return row;
  const own = income.columns.findIndex((c) => c.period_end === row.period_end && !String(c.label || '').includes(' · '));
  const units = new Map([...shareCount.epsUnits(income.lines, own, row.scale, count.shares)].filter(([, unit]) => unit !== null && unit !== 1));
  if (!units.size) return row;
  const [[line, unit]] = units;
  const times = unit > 1 ? `${unit.toLocaleString('en-GB')} times too large` : `${(1 / unit).toLocaleString('en-GB')} times too small`;
  return { ...row, warnings: [...row.warnings, `Income statement: check the size: "${line.label}" is tagged ${times} for the ${Math.round(count.shares / 1e6).toLocaleString('en-GB')}m shares in issue; corrected.`],
    statements: { ...row.statements, income: { ...income, lines: income.lines.map((l) => (units.has(l) ? shareCount.inUnit(l, units.get(l)) : l)) } } };
}

// Saved rows for these LEIs, newest period first, each checked against the company's other reports and graded.
async function listStatements(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT * FROM reported_statements WHERE lei = ANY($1) ORDER BY period_end DESC, saved_at DESC',
    [leis]
  );
  const counts = await shareCount.latest(leis);
  return checkSizes(rows.map((r) => checkEps(toRow(r), counts.get(r.lei)))).map((r) => ({ ...r, grades: gradeStatements(r) }));
}

// The filing links already saved for one company (the extraction plan's "done"), without reading the statements.
async function savedUrls(lei) {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT filing_url FROM reported_statements WHERE lei = $1', [lei]);
  return new Set(rows.map((r) => r.filing_url));
}

// ESEF statements built by an older builder than `version`: [{ lei, filing_url, builder_version, period_end }].
async function outdated(version) {
  await ensureSchema();
  const { rows } = await getPool().query(
    "SELECT lei, filing_url, builder_version, period_end FROM reported_statements WHERE source = 'esef' AND builder_version < $1",
    [version]
  );
  return rows.map((r) => ({ ...r, period_end: r.period_end instanceof Date ? r.period_end.toISOString().slice(0, 10) : r.period_end }));
}

// ADR-037: the lines tagged with `concepts` from companies' annual ESEF statements, each with its statement's columns,
// read in SQL so whole statements never reach memory: [{ lei, filing_url, period_end, scale, currency, statement, columns, line }].
async function factorLines(leis, concepts) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT r.lei, r.filing_url, r.period_end::text AS period_end, r.scale, r.currency, s.key AS statement, s.value->'columns' AS columns, l.value AS line
     FROM reported_statements r
     CROSS JOIN LATERAL jsonb_each(r.statements) s(key, value)
     CROSS JOIN LATERAL jsonb_array_elements(s.value->'lines') l(value)
     WHERE r.source = 'esef' AND r.period_type = 'annual' AND r.lei = ANY($1) AND l.value->>'concept' = ANY($2)
     ORDER BY r.lei, r.period_end DESC`,
    [leis, concepts]
  );
  return rows.map((r) => ({ ...r, scale: Number(r.scale) }));
}

// ADR-042: from each company's latest annual ESEF statements (`all`: every year's, ADR-046), the lines whose tag or label matches `pattern`:
// [{ lei, period_end, scale, currency, statement, columns, line }].
async function valuationLines(leis, pattern, { all = false } = {}) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT r.lei, r.period_end::text AS period_end, r.scale, r.currency, s.key AS statement, s.value->'columns' AS columns, l.value AS line
     FROM (SELECT DISTINCT ON (lei${all ? ', period_end' : ''}) * FROM reported_statements WHERE source = 'esef' AND period_type = 'annual' AND lei = ANY($1) ORDER BY lei, period_end DESC) r
     CROSS JOIN LATERAL jsonb_each(r.statements) s(key, value)
     CROSS JOIN LATERAL jsonb_array_elements(s.value->'lines') WITH ORDINALITY l(value, n)
     WHERE concat(l.value->>'concept', ' ', l.value->>'label') ~* $2
     ORDER BY r.lei, s.key, l.n`,
    [leis, pattern]
  );
  return rows.map((r) => ({ ...r, scale: Number(r.scale) }));
}

module.exports = { enabled, saveStatements, listStatements, savedUrls, outdated, ensureSchema, factorLines, valuationLines };
