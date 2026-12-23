// Postgres storage for statements as written (ADR-024), one row per (lei, filing_url); a save
// overwrites it. Shares figuresStore's pool.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { enabled, getPool } = require('./db');
const { checkSizes, checkStatements, gradeStatements, faultKey, unprinted } = require('./reportedStatements');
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
      -- ADR-068: failed checks where the filing prints the figures so.
      ALTER TABLE reported_statements ADD COLUMN IF NOT EXISTS confirmed JSONB NOT NULL DEFAULT '[]';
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
    confirmed: r.confirmed || [],
    saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  };
}

// The checks a graded row fails: [{ statement, detail }], none for grade 1.
const failedOf = (row) => Object.entries(row.grades).flatMap(([statement, g]) => (g.details.length ? g.details.map((detail) => ({ statement, detail })) : g.grade > 1 ? [{ statement, detail: 'not read' }] : []));

// The saved reports to read again (ADR-067): [{ lei, filing_url, period_type, period_end, failed: [what each check said] }].
async function readAgain(lei) {
  return (await listStatements([lei])).map((r) => ({ lei, filing_url: r.filing_url, period_type: r.period_type, period_end: r.period_end, failed: failedOf(r).map((f) => f.detail) })).filter((r) => r.failed.length);
}

// `row` is already validated (lib/reportedStatements.js). `printed`: { quotes, text }, rows quoted from the filing and the
// filing's text; a check whose every line they bear out is settled (ADR-068). Returns { row, replaced, failed, to_quote }:
// the checks it still fails and the lines to quote if the report prints them so.
async function saveStatements(lei, row, printed) {
  await ensureSchema();
  const find = async () => (await listStatements([lei])).find((r) => r.filing_url === row.filing_url);
  const { rows } = await getPool().query(
    `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, warnings)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT (lei, filing_url) DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
       source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
       warnings = EXCLUDED.warnings, confirmed = '[]', saved_at = now()
     RETURNING *, (xmax <> 0) AS replaced`,
    [lei, row.filing_url, row.period_end, row.period_type, row.source, row.currency, row.scale, JSON.stringify(row.statements), JSON.stringify(row.warnings || [])]
  );
  let saved = await find();
  const missing = ({ statement, detail }) => saved.statements[statement] && unprinted(saved.statements[statement], detail, printed);
  const confirmed = printed ? failedOf(saved).filter((f) => { const m = missing(f); return m && !m.length; }).map((f) => faultKey(f.detail)) : [];
  if (confirmed.length) {
    await getPool().query('UPDATE reported_statements SET confirmed = $3 WHERE lei = $1 AND filing_url = $2', [lei, row.filing_url, JSON.stringify(confirmed)]);
    saved = await find();
  }
  const failed = failedOf(saved);
  return { row: { ...toRow(rows[0]), confirmed: saved.confirmed }, replaced: rows[0].replaced, failed: failed.map((f) => f.detail), to_quote: [...new Set(failed.flatMap((f) => missing(f) || []))] };
}

// EPS saved in the wrong unit (3i: 539.4 pence as £539.4) put right, with a warning: the shares it implies are 100 times out.
function checkEps(row, count) {
  const income = count && row.statements.income;
  if (!income) return row;
  const own = income.columns.findIndex((c) => c.period_end === row.period_end && !String(c.label || '').includes(' · '));
  const units = new Map([...shareCount.epsUnits(income.lines, own, row.scale, count.shares)].filter(([, unit]) => unit !== null && unit !== 1));
  if (!units.size) return row;
  const [[line, unit]] = units;
  const times = unit > 1 ? `${unit.toLocaleString('en-GB')} times too large` : `${(1 / unit).toLocaleString('en-GB')} times too small`;
  return { ...row, warnings: [...row.warnings, `Income statement: check the size: "${line.label}" is ${times} for the ${Math.round(count.shares / 1e6).toLocaleString('en-GB')}m shares in issue; corrected.`],
    statements: { ...row.statements, income: { ...income, lines: income.lines.map((l) => (units.has(l) ? shareCount.inUnit(l, units.get(l)) : l)) } } };
}

// Saved rows for these LEIs, newest period first, each checked by itself and against the company's other reports, and graded.
// Checked here, not as saved, so that a new check reaches every report at once (ADR-067).
async function listStatements(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT * FROM reported_statements WHERE lei = ANY($1) ORDER BY period_end DESC, saved_at DESC',
    [leis]
  );
  const counts = await shareCount.latest(leis);
  return checkSizes(rows.map((r) => checkEps({ ...toRow(r), warnings: checkStatements(r.statements) }, counts.get(r.lei)))).map((r) => ({ ...r, grades: gradeStatements(r) }));
}

// The filing links already saved for one company (the extraction plan's "done"), without reading the statements.
async function savedUrls(lei) {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT filing_url FROM reported_statements WHERE lei = $1', [lei]);
  return new Set(rows.map((r) => r.filing_url));
}

// ADR-062: replaces, once per database, what the old reader made of 1,547 annual reports with what Claude read from the printed
// pages (data/statements.json.gz), and removes what it made of any other report. The table as it was stays in reported_statements_before_adr062, which also marks the load
// as done; one transaction, so a failure leaves everything as it was and the next start tries again. Returns how many rows
// were loaded, 0 if they already were.
const READINGS = path.join(__dirname, '..', 'data', 'statements.json.gz');
async function insertReadings(client, rows, onConflict, where = '') {
  let n = 0;
  for (let i = 0; i < rows.length; i += 50) {
    n += (await client.query(
      `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, warnings)
         SELECT lei, filing_url, period_end, period_type, 'claude', currency, scale, statements, warnings
         FROM jsonb_to_recordset($1::jsonb) AS r(lei text, filing_url text, period_end date, period_type text, currency text, scale bigint, statements jsonb, warnings jsonb)
         ${where}
         ON CONFLICT (lei, filing_url) ${onConflict}`,
      [JSON.stringify(rows.slice(i, i + 50))]
    )).rowCount;
  }
  return n;
}
async function loadReadings(file = READINGS) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('loadReadings'))"); // two copies of the app starting together
    const { rows: [{ done }] } = await client.query("SELECT to_regclass('reported_statements_before_adr062') IS NOT NULL AS done");
    const rows = done ? [] : JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
    if (!done) await client.query('CREATE TABLE reported_statements_before_adr062 AS TABLE reported_statements');
    if (!done) await client.query("DELETE FROM reported_statements WHERE source = 'esef'");
    await insertReadings(client, rows, `DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
           source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
           warnings = EXCLUDED.warnings, confirmed = '[]', saved_at = now()`);
    await client.query('COMMIT');
    return rows.length;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ADR-069: adds, once per database, the untagged annual and the half-year reports Claude read afterwards. A period already
// saved, by any link, is left alone. `loaded_readings` marks the load as done. Returns how many rows were added.
const MORE_READINGS = path.join(__dirname, '..', 'data', 'statements-untagged.json.gz');
async function loadMoreReadings(file = MORE_READINGS, name = 'untagged-and-half-years') {
  await ensureSchema();
  await getPool().query('CREATE TABLE IF NOT EXISTS loaded_readings (name TEXT PRIMARY KEY, loaded_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // A second copy of the app starting waits here for the first, then finds the name taken.
    const { rowCount } = await client.query('INSERT INTO loaded_readings (name) VALUES ($1) ON CONFLICT DO NOTHING', [name]);
    const n = rowCount ? await insertReadings(client, JSON.parse(zlib.gunzipSync(fs.readFileSync(file))), 'DO NOTHING',
      `WHERE NOT EXISTS (SELECT 1 FROM reported_statements s WHERE s.lei = r.lei AND s.period_type = r.period_type AND abs(s.period_end - r.period_end) <= 10)`) : 0;
    await client.query('COMMIT');
    return n;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

// ADR-037: the lines tagged with `concepts` from companies' annual statements, each with its statement's columns,
// read in SQL so whole statements never reach memory: [{ lei, filing_url, period_end, scale, currency, statement, columns, line }].
async function factorLines(leis, concepts) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT r.lei, r.filing_url, r.period_end::text AS period_end, r.scale, r.currency, s.key AS statement, s.value->'columns' AS columns, l.value AS line
     FROM reported_statements r
     CROSS JOIN LATERAL jsonb_each(r.statements) s(key, value)
     CROSS JOIN LATERAL jsonb_array_elements(s.value->'lines') l(value)
     WHERE r.period_type = 'annual' AND r.lei = ANY($1) AND l.value->>'concept' = ANY($2)
     ORDER BY r.lei, r.period_end DESC, r.filing_url DESC`,
    [leis, concepts]
  );
  return rows.map((r) => ({ ...r, scale: Number(r.scale) }));
}

// The half-year reports Claude has read, for the factors (ADR-063).
async function halfYearStatements(leis) {
  await ensureSchema();
  const { rows } = await getPool().query("SELECT * FROM reported_statements WHERE period_type = 'half-year' AND lei = ANY($1)", [leis]);
  return rows.map(toRow);
}

// ADR-042: from each company's latest annual statements (`all`: every year's, ADR-046), the lines whose tag or label matches `pattern`:
// [{ lei, period_end, scale, currency, statement, columns, line }].
async function valuationLines(leis, pattern, { all = false } = {}) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT r.lei, r.period_end::text AS period_end, r.scale, r.currency, s.key AS statement, s.value->'columns' AS columns, l.value AS line
     FROM (SELECT DISTINCT ON (lei${all ? ', period_end' : ''}) * FROM reported_statements WHERE period_type = 'annual' AND lei = ANY($1) ORDER BY lei, period_end DESC, filing_url DESC) r
     CROSS JOIN LATERAL jsonb_each(r.statements) s(key, value)
     CROSS JOIN LATERAL jsonb_array_elements(s.value->'lines') WITH ORDINALITY l(value, n)
     WHERE concat(l.value->>'concept', ' ', l.value->>'label') ~* $2
     ORDER BY r.lei, s.key, l.n`,
    [leis, pattern]
  );
  return rows.map((r) => ({ ...r, scale: Number(r.scale) }));
}

module.exports = { enabled, saveStatements, readAgain, listStatements, savedUrls, loadReadings, loadMoreReadings, ensureSchema, factorLines, valuationLines, halfYearStatements };
