// Postgres log of the annual and half-year reports still to be read (ADR-029, ADR-062), one row per (lei, filing_url):
//   needs_claude  - a report without saved statements
//   read_again    - one whose saved statements fail a check; error says which (ADR-067)
//   plan_failed   - the company's filing list couldn't be fetched (filing_url '')
// A filing with saved statements that fail none drops out of listLog(). Shares figuresStore's pool.
const { enabled, getPool, transaction } = require('./db');
const statementsStore = require('./statementsStore');

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = statementsStore.ensureSchema().then(() => getPool().query(`
      CREATE TABLE IF NOT EXISTS build_log (
        lei TEXT NOT NULL,
        filing_url TEXT NOT NULL,
        kind TEXT,
        period_end DATE,
        filed DATE,
        status TEXT NOT NULL,
        error TEXT,
        attempts INTEGER NOT NULL DEFAULT 0,
        first_seen TIMESTAMPTZ NOT NULL DEFAULT now(),
        last_tried TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (lei, filing_url)
      );
      -- ADR-028: whether the nightly reading is paused, so a pause survives a restart. One row.
      CREATE TABLE IF NOT EXISTS build_state (id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1), paused BOOLEAN NOT NULL DEFAULT FALSE);
      -- ADR-036: when a run that planned every company last finished, so startup can catch up a missed 02:30.
      ALTER TABLE build_state ADD COLUMN IF NOT EXISTS planned_at TIMESTAMPTZ;
      ALTER TABLE build_state ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ
    `)).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d || null);

// The company's plan as of now: replaces its rows.
async function recordPlan(lei, filings) {
  await ensureSchema();
  await transaction(async (client) => {
    await client.query("DELETE FROM build_log WHERE lei = $1 AND status <> 'read_again'", [lei]);
    for (const f of filings.filter((x) => x.status === 'claude_must_read')) {
      await client.query(
        `INSERT INTO build_log (lei, filing_url, kind, period_end, filed, status) VALUES ($1, $2, $3, $4, $5, 'needs_claude')
         ON CONFLICT (lei, filing_url) DO NOTHING`,
        [lei, f.url, f.kind || null, f.period_end || null, f.filed || null]
      );
    }
  });
}

// Which of the company's saved reports fail a check now: replaces its read_again rows. Returns whether they changed.
async function recordChecks(lei) {
  await ensureSchema();
  const failing = (await statementsStore.readAgain(lei)).map((r) => [r.filing_url, r.period_type, r.period_end, r.failed.join(' ').slice(0, 1000)]);
  return transaction(async (client) => {
    const { rows } = await client.query("DELETE FROM build_log WHERE lei = $1 AND status = 'read_again' RETURNING filing_url, error", [lei]);
    for (const row of failing) {
      await client.query(
        `INSERT INTO build_log (lei, filing_url, kind, period_end, status, error) VALUES ($1, $2, $3, $4, 'read_again', $5)
         ON CONFLICT (lei, filing_url) DO UPDATE SET kind = EXCLUDED.kind, period_end = EXCLUDED.period_end, status = EXCLUDED.status, error = EXCLUDED.error`,
        [lei, ...row]
      );
    }
    const key = (list) => JSON.stringify(list.sort((a, b) => (a[0] < b[0] ? -1 : 1)));
    return key(rows.map((r) => [r.filing_url, r.error])) !== key(failing.map((r) => [r[0], r[3]]));
  });
}

async function recordPlanFailure(lei, error) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO build_log (lei, filing_url, status, error, attempts) VALUES ($1, '', 'plan_failed', $2, 1)
     ON CONFLICT (lei, filing_url) DO UPDATE SET error = $2, attempts = build_log.attempts + 1, last_tried = now()`,
    [lei, String(error).slice(0, 1000)]
  );
}

// Outstanding rows, newest filing first; optionally for some LEIs or one status. Saved filings are left out unless they fail a check.
async function listLog({ leis = null, status = null } = {}) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT b.* FROM build_log b
     LEFT JOIN reported_statements r ON r.lei = b.lei AND r.filing_url = b.filing_url
     WHERE (r.filing_url IS NULL OR b.status = 'read_again') AND ($1::text[] IS NULL OR b.lei = ANY($1)) AND ($2::text IS NULL OR b.status = $2)
     ORDER BY b.lei, b.filed DESC NULLS FIRST`,
    [leis, status]
  );
  return rows.map((r) => ({
    lei: r.lei, filing_url: r.filing_url || null, kind: r.kind, period_end: day(r.period_end), filed: day(r.filed),
    status: r.status, error: r.error, attempts: r.attempts,
    first_seen: r.first_seen.toISOString(), last_tried: r.last_tried.toISOString(),
  }));
}

async function getPaused() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT paused FROM build_state WHERE id = 1');
  return Boolean(rows[0] && rows[0].paused);
}

async function setPaused(paused) {
  await ensureSchema();
  await getPool().query('INSERT INTO build_state (id, paused) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET paused = $1', [paused]);
}

// Milliseconds since the last full planned run finished, or null if never.
async function getPlannedAt() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT planned_at FROM build_state WHERE id = 1');
  return rows[0] && rows[0].planned_at ? new Date(rows[0].planned_at).getTime() : null;
}

// planned_at: the last plan of every company; checked_at: the last plan of any kind (every company, or only those with
// new results).
async function getCheckedAt() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT coalesce(checked_at, planned_at) AS at FROM build_state WHERE id = 1');
  return rows[0] && rows[0].at ? new Date(rows[0].at).getTime() : null;
}

async function setPlannedAt({ full = true } = {}) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO build_state (id, planned_at, checked_at) VALUES (1, CASE WHEN $1 THEN now() END, now())
     ON CONFLICT (id) DO UPDATE SET planned_at = CASE WHEN $1 THEN now() ELSE build_state.planned_at END, checked_at = now()`,
    [full]
  );
}

// Of `leis`, those never planned: nothing in the build log and no saved statements (e.g. just added).
async function unplannedLeis(leis) {
  if (!leis.length) return new Set();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT l FROM unnest($1::text[]) AS l
     WHERE NOT EXISTS (SELECT 1 FROM build_log b WHERE b.lei = l)
       AND NOT EXISTS (SELECT 1 FROM reported_statements r WHERE r.lei = l)`,
    [leis]
  );
  return new Set(rows.map((r) => r.l));
}

module.exports = { enabled, getPaused, setPaused, getPlannedAt, getCheckedAt, setPlannedAt, unplannedLeis, recordPlan, recordChecks, recordPlanFailure, listLog };
