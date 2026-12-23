// Factor and valuation history (ADR-046): the figures read from half-year reports (lib/halfYear.js), and every company's
// factors at each completed month end of the last five years. Postgres only, like the statements they come from.
const crypto = require('crypto');
const { enabled, getPool } = require('./db');
const { politeFetch } = require('./politeFetch');
const halfYear = require('./halfYear');
const factors = require('./factors');
const { DIVIDEND_FIXES } = require('./priceStore');
const statementsStore = require('./statementsStore');
const cacheStore = require('./cacheStore');
const shareCount = require('./shareCount');

const HISTORY_VERSION = 10; // raise when the calculation changes, to work every month out again
const MONTHS = 60;
const NSM = 'https://data.fca.org.uk/artefacts/';

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS half_year_figures (
        filing_url TEXT PRIMARY KEY,
        lei TEXT NOT NULL,
        filed DATE NOT NULL,
        figures JSONB, -- null: it couldn't be read, and \`error\` says why
        error TEXT,
        reader_version INTEGER NOT NULL,
        read_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
      CREATE INDEX IF NOT EXISTS half_year_figures_lei ON half_year_figures (lei);
      CREATE TABLE IF NOT EXISTS factor_history (
        lei TEXT NOT NULL,
        month DATE NOT NULL,
        data JSONB NOT NULL,
        PRIMARY KEY (lei, month)
      );
      CREATE TABLE IF NOT EXISTS factor_history_state (id INTEGER PRIMARY KEY CHECK (id = 1), signature TEXT NOT NULL);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// The half-year figures of these companies, a row a filing, in the order filed. A later filing for the same period (a
// correction, or the full report after the announcement) has the earlier one's figures where it gives none itself.
async function halfYearFigures(leis) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, filed::text AS filed, figures FROM half_year_figures
     WHERE lei = ANY($1) AND figures IS NOT NULL ORDER BY lei, figures->>'period_end', filed, read_at`,
    [leis]
  );
  // Claude's reading of a period stands in for the page reader's (ADR-063).
  const saved = await statementsStore.halfYearStatements(leis);
  const link = (r) => r.filing_url.split('/artefacts/')[1];
  const filed = saved.length ? await cacheStore.filedDates(leis, saved.map(link)) : new Map();
  const claude = new Set(saved.map((r) => `${r.lei}|${r.period_end}`));
  const key = (r) => `${r.lei}|${r.period_end}|${r.filed || ''}`;
  const all = [...rows.map(({ figures, ...r }) => ({ ...figures, ...r })).filter((r) => !claude.has(`${r.lei}|${r.period_end}`)),
    ...saved.map((r) => ({ ...factors.halfFigures(r), lei: r.lei, filed: filed.get(link(r)) }))].sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  let last = null;
  return all.map((row) => {
    if (last && last.lei === row.lei && last.period_end === row.period_end && last.currency === row.currency) for (const k of ['now', 'prior', 'end']) row[k] = { ...last[k], ...row[k] };
    last = row;
    return row;
  });
}

// Reads every half-year report not read by this READER_VERSION, newest first, saving each before the next. A report that
// can't be read is saved with why; one that couldn't be downloaded is tried again next time. Returns null if already running.
const reading = { done: 0, total: 0, running: false };
async function readHalfYears(leis, { cacheStore, whilePaused = () => null, fetch = politeFetch }) {
  if (!enabled || reading.running) return null;
  Object.assign(reading, { running: true, done: 0, total: 0 });
  const out = { read: 0, unreadable: 0, failed: 0 };
  try {
    await ensureSchema();
    const { rows } = await getPool().query('SELECT filing_url FROM half_year_figures WHERE reader_version = $1', [halfYear.READER_VERSION]);
    const have = new Set(rows.map((r) => r.filing_url));
    const todo = (await cacheStore.halfYearFilings(leis)).map((f) => ({ ...f, url: NSM + f.link })).filter((f) => halfYear.isHalfYearUrl(f.url) && !have.has(f.url));
    reading.total = todo.length;
    let failures = 0;
    for (const { lei, url, filed } of todo) {
      if (failures >= 10) break; // ten in a row: the FCA's site is down
      await whilePaused();
      let figures = null;
      let error = null;
      try {
        const html = (await fetch(url, { allowed: halfYear.isHalfYearUrl, maxBytes: halfYear.MAX_BYTES, timeoutMs: 60000 })).toString('utf8');
        failures = 0;
        try { figures = halfYear.read(html, filed); } catch (err) { error = err.message || String(err); }
      } catch (err) {
        if (!/returned 4(04|10)\.|too large/.test(err.message)) { failures++; out.failed++; reading.done++; continue; }
        error = err.message;
      }
      await getPool().query(
        `INSERT INTO half_year_figures (filing_url, lei, filed, figures, error, reader_version) VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (filing_url) DO UPDATE SET lei = $2, filed = $3, figures = $4, error = $5, reader_version = $6, read_at = now()`,
        [url, lei, filed, figures, error && error.slice(0, 300), halfYear.READER_VERSION]
      );
      out[figures ? 'read' : 'unreadable']++;
      reading.done++;
    }
    return out;
  } finally {
    reading.running = false;
  }
}

// The last day of each of the MONTHS completed months before `now`, oldest first.
function monthEnds(now, count = MONTHS) {
  return Array.from({ length: count }, (_, i) => new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - count + 1 + i, 0)).toISOString().slice(0, 10));
}

// What the past months were worked out from. Closes since the last month end don't count, so a normal day changes nothing.
async function signatureOf(companies, months) {
  const last = months[months.length - 1];
  const { rows: [r] } = await getPool().query(
    `SELECT (SELECT concat(count(*), max(saved_at)) FROM reported_statements) AS statements,
       (SELECT concat(count(*), max(read_at)) FROM half_year_figures) AS halves,
       (SELECT concat(count(*), ' ', sum(close)) FROM price_closes WHERE date <= $1) AS closes, -- the sum: a corrected close counts
       (SELECT count(*) FROM price_splits) AS splits,
       (SELECT concat(count(*), ' ', sum(amount)) FROM price_dividends WHERE date <= $1) AS dividends,
       (SELECT count(DISTINCT lei) FROM share_counts WHERE shares IS NOT NULL) AS counts, -- they check past EPS
       (SELECT concat(count(*), max(filed_at)) FROM nsm_filings WHERE lei = ANY($3) AND filed_at >= $2::date AND filed_at < $1::date + 1
          AND lower(item->>'type') IN ('final results', 'preliminary results', 'annual financial report', 'half-year financial report')) AS filings`,
    [last, months[0], companies.map((c) => c.lei)]
  );
  const list = companies.map((c) => [c.lei, c.sector, c.code, c.last_day].join()).sort();
  return crypto.createHash('sha256').update(JSON.stringify([HISTORY_VERSION, halfYear.READER_VERSION, DIVIDEND_FIXES, last, r, list])).digest('hex');
}

// Works the past months out again if anything they rest on has changed. companies: as factors.load's. One run at a time: a
// call during one returns 0, and that run goes round once more. Returns the number of months written.
let updating = false;
let again = null;
async function update(all, stores) {
  if (!enabled) return 0;
  if (updating) { again = [all, stores]; return 0; }
  updating = true;
  try {
    let written = await updateOnce(all, stores);
    while (again) { const next = again; again = null; written += await updateOnce(...next); }
    return written;
  } finally {
    updating = false;
    again = null;
  }
}
async function updateOnce(all, stores) {
  const companies = all.filter((c) => c.kind === 'company');
  if (!companies.length) return 0;
  await Promise.all([ensureSchema(), shareCount.ensureSchema(), stores.statementsStore.ensureSchema(), stores.priceStore.splitsFor(['-']), stores.cacheStore.resultsDates(['-'])]); // the tables read below
  const months = monthEnds(stores.now || new Date());
  const signature = await signatureOf(companies, months);
  const { rows: [state] } = await getPool().query('SELECT signature FROM factor_history_state WHERE id = 1');
  if (state && state.signature === signature) return 0;
  const inputsAt = await factors.gather(companies, { ...stores, halfYears: module.exports, shareCounts: shareCount }, months);
  for (const month of months) {
    const inputs = inputsAt(month);
    // ADR-049: a de-listed company counts up to its last trading day; its last close would otherwise be carried on.
    const listed = inputs.companies.filter((c) => !c.last_day || c.last_day >= month);
    const rows = factors.compute({ ...inputs, companies: listed }).filter((r) => Object.keys(r.metrics).length)
      .map(({ lei, sector, metrics, ranks, metric_ranks, medians, as_of }) => ({ lei, data: { sector, metrics, ranks, metric_ranks, medians, as_of } }));
    await getPool().query(
      `WITH fresh AS (SELECT lei, data FROM jsonb_to_recordset($2::jsonb) AS r(lei TEXT, data JSONB)),
       gone AS (DELETE FROM factor_history WHERE month = $1 AND lei NOT IN (SELECT lei FROM fresh))
       INSERT INTO factor_history (month, lei, data) SELECT $1, lei, data FROM fresh
       ON CONFLICT (lei, month) DO UPDATE SET data = EXCLUDED.data WHERE factor_history.data IS DISTINCT FROM EXCLUDED.data`,
      [month, JSON.stringify(rows)]
    ); // awaiting it also lets the server answer requests between months
  }
  await getPool().query('DELETE FROM factor_history WHERE month < $1', [months[0]]); // no longer worked out again
  await getPool().query('INSERT INTO factor_history_state (id, signature) VALUES (1, $1) ON CONFLICT (id) DO UPDATE SET signature = $1', [signature]);
  return months.length;
}

// How many annual reports (tagged) and half-year reports have been read for each: Map(lei -> n).
async function reportCounts(leis) {
  await Promise.all([ensureSchema(), statementsStore.ensureSchema()]);
  const { rows } = await getPool().query(
    `SELECT lei, count(*)::int AS n FROM (SELECT lei, filing_url FROM reported_statements UNION SELECT lei, filing_url FROM half_year_figures WHERE figures IS NOT NULL) r
     WHERE lei = ANY($1) GROUP BY lei`,
    [leis]
  );
  return new Map(rows.map((r) => [r.lei, r.n]));
}

// One company's months, oldest first: [{ month, sector, metrics, ranks, ... }].
async function history(lei) {
  if (!enabled) return [];
  await ensureSchema();
  const { rows } = await getPool().query('SELECT month::text AS month, data FROM factor_history WHERE lei = $1 ORDER BY month', [lei]);
  return rows.map((r) => ({ month: r.month, ...r.data }));
}

module.exports = { enabled, ensureSchema, halfYearFigures, readHalfYears, reading, monthEnds, update, reportCounts, history };
