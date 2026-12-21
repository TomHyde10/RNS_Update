// Postgres log of what the server's statement builds can't complete (ADR-029), one row per (lei, filing_url):
//   failed        - an ESEF filing the server tried and couldn't read (not retried automatically)
//   needs_claude  - a filing only Claude can read (PDF annual reports, half-years)
//   plan_failed   - the company's filing list couldn't be fetched (filing_url '')
// A filing with saved statements drops out of listLog() whoever saved it. Shares figuresStore's pool.
const { enabled, getPool } = require('./db');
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
      ALTER TABLE build_log ADD COLUMN IF NOT EXISTS builder_version INTEGER;
      -- ADR-028: whether the ESEF builds are paused, so a pause survives a restart. One row.
      CREATE TABLE IF NOT EXISTS build_state (id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1), paused BOOLEAN NOT NULL DEFAULT FALSE);
      -- ADR-036: when a run that planned every company last finished, so startup can catch up a missed 02:30.
      ALTER TABLE build_state ADD COLUMN IF NOT EXISTS planned_at TIMESTAMPTZ;
      ALTER TABLE build_state ADD COLUMN IF NOT EXISTS checked_at TIMESTAMPTZ
    `)).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const day = (d) => (d instanceof Date ? d.toISOString().slice(0, 10) : d || null);

async function recordFailure(lei, filing, error, builderVersion = null) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO build_log (lei, filing_url, kind, period_end, filed, status, error, attempts, builder_version)
     VALUES ($1, $2, $3, $4, $5, 'failed', $6, 1, $7)
     ON CONFLICT (lei, filing_url) DO UPDATE SET status = 'failed', error = $6, attempts = build_log.attempts + 1,
       builder_version = $7, last_tried = now()`,
    [lei, filing.url, filing.kind || null, filing.period_end || null, filing.filed || null, String(error).slice(0, 1000), builderVersion]
  );
}

// Takes failures off the log: all of them, or only these filing URLs (the ones a retry run is about to build).
// Returns the removed [{ lei, filing_url }].
async function clearFailed({ urls = null } = {}) {
  await ensureSchema();
  const { rows } = await getPool().query(
    "DELETE FROM build_log WHERE status = 'failed' AND ($1::text[] IS NULL OR filing_url = ANY($1)) RETURNING lei, filing_url",
    [urls]
  );
  return rows;
}

// The company's plan as of now: replaces its needs_claude rows and clears a plan failure.
async function recordPlan(lei, filings) {
  await ensureSchema();
  const pool = getPool();
  await pool.query("DELETE FROM build_log WHERE lei = $1 AND status IN ('needs_claude', 'plan_failed')", [lei]);
  for (const f of filings.filter((x) => x.status === 'claude_must_read')) {
    await pool.query(
      `INSERT INTO build_log (lei, filing_url, kind, period_end, filed, status) VALUES ($1, $2, $3, $4, $5, 'needs_claude')
       ON CONFLICT (lei, filing_url) DO NOTHING`,
      [lei, f.url, f.kind || null, f.period_end || null, f.filed || null]
    );
  }
}

async function recordPlanFailure(lei, error) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO build_log (lei, filing_url, status, error, attempts) VALUES ($1, '', 'plan_failed', $2, 1)
     ON CONFLICT (lei, filing_url) DO UPDATE SET error = $2, attempts = build_log.attempts + 1, last_tried = now()`,
    [lei, String(error).slice(0, 1000)]
  );
}

// URLs the nightly build should leave alone (already failed once).
// With a builder version, only failures by that version or later: an older builder's failure is worth a retry.
async function failedUrls(version = null) {
  await ensureSchema();
  const { rows } = await getPool().query(
    "SELECT filing_url FROM build_log WHERE status = 'failed' AND ($1::int IS NULL OR COALESCE(builder_version, 0) >= $1)",
    [version]
  );
  return new Set(rows.map((r) => r.filing_url));
}

// Outstanding rows, newest filing first; optionally for some LEIs or one status. Saved filings are left out.
async function listLog({ leis = null, status = null } = {}) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT b.* FROM build_log b
     LEFT JOIN reported_statements r ON r.lei = b.lei AND r.filing_url = b.filing_url
     WHERE r.filing_url IS NULL AND ($1::text[] IS NULL OR b.lei = ANY($1)) AND ($2::text IS NULL OR b.status = $2)
     ORDER BY b.lei, b.filed DESC NULLS FIRST`,
    [leis, status]
  );
  return rows.map((r) => ({
    lei: r.lei, filing_url: r.filing_url || null, kind: r.kind, period_end: day(r.period_end), filed: day(r.filed),
    status: r.status, error: r.error, attempts: r.attempts, builder_version: r.builder_version,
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

module.exports = { enabled, getPaused, setPaused, getPlannedAt, getCheckedAt, setPlannedAt, unplannedLeis, recordFailure, recordPlan, recordPlanFailure, failedUrls, clearFailed, listLog };
