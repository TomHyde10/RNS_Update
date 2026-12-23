// Postgres storage for statements as written (ADR-024), one row per (lei, filing_url), and for the blind readings that have to
// agree before a report gets there (ADR-070). Shares figuresStore's pool.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { enabled, getPool, transaction } = require('./db');
const { checkSizes, gradeStatements } = require('./reportedStatements');
const { compareReadings, versions, agrees, settle } = require('./readings');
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
      -- ADR-070: how many readings agreed on it, and what in it disagrees with the company's other reports.
      ALTER TABLE reported_statements ADD COLUMN IF NOT EXISTS readings INTEGER NOT NULL DEFAULT 1;
      ALTER TABLE reported_statements ADD COLUMN IF NOT EXISTS disagrees TEXT;
      ALTER TABLE reported_statements DROP COLUMN IF EXISTS confirmed;
      -- Readings of a report that haven't settled yet; n = 3 waits for the owner.
      CREATE TABLE IF NOT EXISTS statement_readings (
        lei TEXT NOT NULL,
        filing_url TEXT NOT NULL,
        n INTEGER NOT NULL CHECK (n IN (1, 2, 3)),
        reading JSONB NOT NULL,
        saved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lei, filing_url, n)
      );
      -- ADR-024 replaced the template statements and adjustment rules (both emptied 2026-12-21).
      DROP TABLE IF EXISTS filing_statements;
      DROP TABLE IF EXISTS adjustment_rules;
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : String(d));
function toRow(r) {
  return {
    lei: r.lei,
    filing_url: r.filing_url,
    period_end: day(r.period_end),
    period_type: r.period_type,
    source: r.source,
    currency: r.currency,
    scale: Number(r.scale),
    statements: r.statements || {},
    warnings: r.warnings || [],
    readings: r.readings,
    saved_at: r.saved_at instanceof Date ? r.saved_at.toISOString() : r.saved_at,
  };
}

// The filings with a reading, saved or not: what each still needs (`status`, 'done' for nothing), for lib/buildLogStore.js too.
const STATES = `
  SELECT lei, filing_url, coalesce(p.period_type, r.period_type) AS period_type, coalesce(p.period_end, r.period_end) AS period_end,
    CASE WHEN p.n = 3 THEN 'needs_owner' WHEN p.n = 2 THEN 'needs_third_reading' WHEN p.n = 1 OR r.readings = 1 THEN 'needs_second_reading' ELSE 'done' END AS status
  FROM reported_statements r
  FULL JOIN (SELECT lei, filing_url, max(n) AS n, min(reading->>'period_type') AS period_type, min(reading->>'period_end')::date AS period_end FROM statement_readings GROUP BY lei, filing_url) p USING (lei, filing_url)`;

// A report's unsettled readings: [first, second, third], undefined where there is none. A report saved after one reading is its first.
async function readingsOf(db, lei, url) {
  const { rows } = await db.query('SELECT n, reading FROM statement_readings WHERE lei = $1 AND filing_url = $2', [lei, url]);
  const out = [1, 2, 3].map((n) => (rows.find((r) => r.n === n) || {}).reading);
  if (!out[0]) {
    const { rows: [saved] } = await db.query('SELECT * FROM reported_statements WHERE lei = $1 AND filing_url = $2 AND readings = 1', [lei, url]);
    if (saved) out[0] = toRow(saved);
  }
  return out;
}

// What a third reader is asked: where to look, never what the two read. whole: what only the whole report again can settle.
function question(one, two) {
  const { whole, rows } = compareReadings(one, two);
  return { whole, rows: whole.length ? [] : rows.map((r) => ({
    id: r.id, statement: r.statement, label: r.label, after: r.after, columns: one.statements[r.statement].columns.map((c) => c.label), differ_in: [...r.columns, ...(r.tags ? ['concept', 'kind'] : [])],
  })) };
}

async function accept(client, lei, row) {
  const { rows } = await client.query(
    `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, readings)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 2)
     ON CONFLICT (lei, filing_url) DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
       source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
       warnings = '[]', readings = 2, saved_at = now()
     RETURNING *`,
    [lei, row.filing_url, row.period_end, row.period_type, row.source, row.currency, row.scale, JSON.stringify(row.statements)]
  );
  await client.query('DELETE FROM statement_readings WHERE lei = $1 AND filing_url = $2', [lei, row.filing_url]);
  return { status: 'saved', row: toRow(rows[0]) };
}

// One blind reading of a report (ADR-070). n 1 and 2: `reading` is a whole row, validated (lib/reportedStatements.js). n 3: that, or
// { answers: [{ id, values, concept, kind }] } to the rows asked. Returns { status: 'saved', row }, { status, ask } with what the next
// reader is asked, or { error }.
async function saveReading(lei, url, n, reading) {
  await ensureSchema();
  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${lei} ${url}`]); // two readers at once
    const keep = (k, r) => client.query(
      `INSERT INTO statement_readings (lei, filing_url, n, reading) VALUES ($1, $2, $3, $4)
       ON CONFLICT (lei, filing_url, n) DO UPDATE SET reading = EXCLUDED.reading, saved_at = now()`,
      [lei, url, k, JSON.stringify(r)]
    );
    if (n === 1) {
      await client.query('DELETE FROM statement_readings WHERE lei = $1 AND filing_url = $2', [lei, url]);
      await keep(1, reading);
      return { status: 'needs_second_reading' };
    }
    const [one, two, three] = await readingsOf(client, lei, url);
    if (!one) return { error: 'This report has no first reading yet: send yours as reading 1.' };
    if (three) return { error: 'Three readings of this report differ: it waits for the owner. To start afresh, send reading 1.' };
    if (n === 2) {
      if (two) return { error: 'This report has two readings already, and they differ: it needs a third reader, not another second one.' };
      if (reading.period_end !== one.period_end || reading.period_type !== one.period_type) return { error: 'The first reading is of another period. Check period_end and period_type.' };
      const ask = question(one, reading);
      if (!ask.whole.length && !ask.rows.length) return accept(client, lei, one);
      await keep(1, one); // a report saved after one reading: that one, whatever happens to the saved row
      await keep(2, reading);
      return { status: 'needs_third_reading', ask };
    }
    if (!two) return { error: 'This report has one reading: it needs a second one, not a third.' };
    const { whole, rows } = compareReadings(one, two);
    if (reading.statements) {
      const match = [one, two].find((r) => { const d = compareReadings(r, reading); return !d.whole.length && !d.rows.length; });
      if (match) return accept(client, lei, match);
    } else {
      if (whole.length) return { error: `The two readings differ in ${whole.join(', ')}: send the whole report, not rows.` };
      const answers = new Map(reading.answers.map((a) => [a.id, a]));
      for (const r of rows) {
        const a = answers.get(r.id);
        const width = one.statements[r.statement].columns.length;
        if (!a || !Array.isArray(a.values) || a.values.length !== width || a.values.some((v) => v !== null && !Number.isFinite(v))) return { error: `rows needs id ${r.id} ("${r.label}") with ${width} values, one per column, null where blank.` };
        if (r.tags && !['line', 'subtotal', 'total'].includes(a.kind)) return { error: `rows: id ${r.id} ("${r.label}") needs its kind, line, subtotal or total, and its concept, or none where no tag fits.` };
      }
      if (rows.every((r) => agrees(r, answers.get(r.id)))) return accept(client, lei, settle(one, two, answers));
    }
    await keep(3, reading);
    return { status: 'needs_owner' };
  });
}

// What each report of a company with a reading still needs: Map of url -> { status, period_end, period_type, ask }.
async function readingStates(lei) {
  await ensureSchema();
  const { rows } = await getPool().query(`SELECT * FROM (${STATES}) s WHERE lei = $1`, [lei]);
  const out = new Map();
  for (const r of rows) {
    const state = { status: r.status, period_end: day(r.period_end), period_type: r.period_type };
    if (r.status === 'needs_third_reading') { const [one, two] = await readingsOf(getPool(), lei, r.filing_url); state.ask = question(one, two); }
    out.set(r.filing_url, state);
  }
  return out;
}

// The reports whose three readings differ, for the owner to settle: [{ lei, filing_url, period_end, rows: [{ id, statement, label, columns,
// readings: [{ values, concept }] }] }]. Where no row can settle it, one row 'whole' to pick a reading by; `differ`, in what.
async function toSettle() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT lei, filing_url FROM statement_readings WHERE n = 3 ORDER BY saved_at');
  const out = [];
  for (const { lei, filing_url } of rows) {
    const [one, two, three] = await readingsOf(getPool(), lei, filing_url);
    const { whole, rows: differ } = compareReadings(one, two);
    const third = new Map((three.answers || []).map((a) => [a.id, a]));
    out.push({
      lei, filing_url, period_end: one.period_end, differ: whole,
      rows: three.statements ? [] : differ.map((r) => {
        const answer = third.get(r.id);
        return {
          id: r.id, statement: r.statement, label: r.label, columns: one.statements[r.statement].columns.map((c) => c.label),
          readings: [...versions(r).map((l) => ({ values: l ? l.values : answer.values.map(() => null), concept: (l && l.concept) || null })), { values: answer.values, concept: answer.concept || null }],
          tags: r.tags,
        };
      }),
    });
  }
  return out;
}

// The owner's word on one of those: picks, { id: 1, 2 or 3 } for each row, or { whole: n } for a whole reading; null: all three go, and
// it is read from the start. Returns false when it isn't waiting any more or a pick is missing.
async function settleByOwner(lei, url, picks) {
  await ensureSchema();
  return transaction(async (client) => {
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`${lei} ${url}`]);
    const readings = await readingsOf(client, lei, url);
    const [one, two, three] = readings;
    if (!three) return false;
    if (!picks) { await client.query('DELETE FROM statement_readings WHERE lei = $1 AND filing_url = $2', [lei, url]); return true; }
    if (three.statements) {
      const row = readings[picks.whole - 1];
      if (!row) return false;
      await accept(client, lei, row);
      return true;
    }
    const answers = new Map();
    for (const r of compareReadings(one, two).rows) {
      const line = [...versions(r), three.answers.find((a) => a.id === r.id)][picks[r.id] - 1];
      if (line === undefined) return false;
      answers.set(r.id, line || { values: r.order.map(() => null) });
    }
    await accept(client, lei, settle(one, two, answers));
    return true;
  });
}

// What in a company's saved reports disagrees with its other reports, kept for the scores' "check" marks. Returns whether that changed.
async function recordChecks(lei) {
  const now = (await listStatements([lei])).map((r) => ({ filing_url: r.filing_url, disagrees: r.warnings.join(' ').slice(0, 1000) || null }));
  const { rowCount } = await getPool().query(
    `UPDATE reported_statements s SET disagrees = r.disagrees FROM jsonb_to_recordset($2::jsonb) AS r(filing_url text, disagrees text)
     WHERE s.lei = $1 AND s.filing_url = r.filing_url AND s.disagrees IS DISTINCT FROM r.disagrees`, [lei, JSON.stringify(now)]);
  return rowCount > 0;
}

// The reports a second reading or another report hasn't borne out: [{ lei, period_end, once, disagrees }].
async function doubtful(leis) {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT lei, period_end::text AS period_end, readings = 1 AS once, disagrees IS NOT NULL AS disagrees FROM reported_statements WHERE lei = ANY($1) AND (readings = 1 OR disagrees IS NOT NULL)', [leis]);
  return rows;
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

// Saved rows for these LEIs, newest period first, each checked against the company's other reports, and graded.
// Checked here, not as saved, so that a new check reaches every report at once.
async function listStatements(leis) {
  if (!leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT * FROM reported_statements WHERE lei = ANY($1) ORDER BY period_end DESC, saved_at DESC',
    [leis]
  );
  const counts = await shareCount.latest(leis);
  return checkSizes(rows.map((r) => checkEps({ ...toRow(r), warnings: [] }, counts.get(r.lei)))).map((r) => ({ ...r, grades: gradeStatements(r) }));
}

// ADR-062: replaces, once per database, what the old reader made of 1,547 annual reports with what Claude read from the printed
// pages (data/statements.json.gz), and removes what it made of any other report. The table as it was stays in reported_statements_before_adr062, which also marks the load
// as done; one transaction, so a failure leaves everything as it was and the next start tries again. Returns how many rows
// were loaded, 0 if they already were. They count as read twice: a page reading, held against the tagged figures and settled by a
// second reader (ADR-070); a database loaded before that was recorded gets it here, for the rows not saved again since.
const READINGS = path.join(__dirname, '..', 'data', 'statements.json.gz');
async function insertReadings(client, rows, readings, onConflict, where = '') {
  let n = 0;
  for (let i = 0; i < rows.length; i += 50) {
    n += (await client.query(
      `INSERT INTO reported_statements (lei, filing_url, period_end, period_type, source, currency, scale, statements, warnings, readings)
         SELECT lei, filing_url, period_end, period_type, 'claude', currency, scale, statements, warnings, $2::int
         FROM jsonb_to_recordset($1::jsonb) AS r(lei text, filing_url text, period_end date, period_type text, currency text, scale bigint, statements jsonb, warnings jsonb)
         ${where}
         ON CONFLICT (lei, filing_url) ${onConflict}`,
      [JSON.stringify(rows.slice(i, i + 50)), readings]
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
    const { rows: [{ counted }] } = await client.query('SELECT EXISTS (SELECT 1 FROM reported_statements WHERE readings = 2) AS counted');
    const bundle = done && counted ? [] : JSON.parse(zlib.gunzipSync(fs.readFileSync(file)));
    for (let i = 0; done && i < bundle.length; i += 50) {
      await client.query(
        `UPDATE reported_statements s SET readings = 2 FROM jsonb_to_recordset($1::jsonb) AS r(lei text, filing_url text, currency text, scale bigint, statements jsonb)
         WHERE s.lei = r.lei AND s.filing_url = r.filing_url AND s.currency = r.currency AND s.scale = r.scale AND s.statements = r.statements`,
        [JSON.stringify(bundle.slice(i, i + 50))]
      );
    }
    const rows = done ? [] : bundle;
    if (!done) await client.query('CREATE TABLE reported_statements_before_adr062 AS TABLE reported_statements');
    if (!done) await client.query("DELETE FROM reported_statements WHERE source = 'esef'");
    await insertReadings(client, rows, 2, `DO UPDATE SET period_end = EXCLUDED.period_end, period_type = EXCLUDED.period_type,
           source = EXCLUDED.source, currency = EXCLUDED.currency, scale = EXCLUDED.scale, statements = EXCLUDED.statements,
           warnings = EXCLUDED.warnings, readings = 2, saved_at = now()`);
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
// saved, by any link, is left alone. They count as read once (ADR-070). `loaded_readings` marks the load as done. Returns how many rows were added.
const MORE_READINGS = path.join(__dirname, '..', 'data', 'statements-untagged.json.gz');
async function loadMoreReadings(file = MORE_READINGS, name = 'untagged-and-half-years') {
  await ensureSchema();
  await getPool().query('CREATE TABLE IF NOT EXISTS loaded_readings (name TEXT PRIMARY KEY, loaded_at TIMESTAMPTZ NOT NULL DEFAULT now())');
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    // A second copy of the app starting waits here for the first, then finds the name taken.
    const { rowCount } = await client.query('INSERT INTO loaded_readings (name) VALUES ($1) ON CONFLICT DO NOTHING', [name]);
    const n = rowCount ? await insertReadings(client, JSON.parse(zlib.gunzipSync(fs.readFileSync(file))), 1, 'DO NOTHING',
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

module.exports = { enabled, STATES, saveReading, readingStates, toSettle, settleByOwner, recordChecks, doubtful, listStatements, loadReadings, loadMoreReadings, ensureSchema, factorLines, valuationLines, halfYearStatements };
