// The NSM filing cache (ADR-032): one row per filing, so a reader asks for a date window instead of loading
// every company's whole history. Postgres when DATABASE_URL is set, so the cache survives a restart or
// redeploy; otherwise the same shape in memory (lost on restart). lib/fetchReports.js is the only caller.
//
// A row is { key, filedAt, item }: key is itemKey(), filedAt an ISO date (or null when unknown), item the slim
// NSM filing. A company's state is { size, fetchedAt }: how deep it was fetched, and when.
const { enabled, getPool } = require('./db');

let schemaReady = null;

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS nsm_filings (
        lei TEXT NOT NULL,
        key TEXT NOT NULL,
        filed_at TIMESTAMPTZ,
        item JSONB NOT NULL,
        PRIMARY KEY (lei, key)
      );
      CREATE INDEX IF NOT EXISTS nsm_filings_lei_filed ON nsm_filings (lei, filed_at);
      CREATE TABLE IF NOT EXISTS nsm_refresh (
        lei TEXT PRIMARY KEY,
        size INTEGER NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL
      );
      CREATE TABLE IF NOT EXISTS eu_documents (
        url TEXT PRIMARY KEY,
        doc JSONB NOT NULL,
        read_at TIMESTAMPTZ NOT NULL DEFAULT now()
      );
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Without Postgres: lei -> { size, fetchedAt, rows: Map(key -> row) }.
const memory = new Map();

async function getStates(leis) {
  const states = new Map();
  if (!enabled) {
    for (const lei of leis) {
      const m = memory.get(lei);
      if (m && m.fetchedAt) states.set(lei, { size: m.size, fetchedAt: m.fetchedAt });
    }
    return states;
  }
  await ensureSchema();
  const { rows } = await getPool().query('SELECT lei, size, fetched_at FROM nsm_refresh WHERE lei = ANY($1)', [leis]);
  for (const r of rows) states.set(r.lei, { size: r.size, fetchedAt: new Date(r.fetched_at).getTime() });
  return states;
}

// Filings of these companies dated on or after `from`, newest first. Undated filings are left out.
async function readFilings(leis, from) {
  if (!enabled) {
    const out = [];
    for (const lei of leis) {
      const m = memory.get(lei);
      if (m) for (const row of m.rows.values()) if (row.filedAt && new Date(row.filedAt) >= from) out.push({ lei, filedAt: row.filedAt, item: row.item });
    }
    return out.sort((a, b) => new Date(b.filedAt) - new Date(a.filedAt));
  }
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT lei, item FROM nsm_filings WHERE lei = ANY($1) AND filed_at >= $2 ORDER BY filed_at DESC',
    [leis, from]
  );
  return rows;
}

// shortcut: one JSON parameter per batch of 5,000 rows; a company with more is written in several statements.
const BATCH = 5000;
const UPSERT = `
  INSERT INTO nsm_filings (lei, key, filed_at, item)
  SELECT $1, r.key, r.filed_at, r.item FROM jsonb_to_recordset($2::jsonb) AS r(key TEXT, filed_at TIMESTAMPTZ, item JSONB)
  ON CONFLICT (lei, key) DO UPDATE SET filed_at = EXCLUDED.filed_at, item = EXCLUDED.item
  WHERE nsm_filings.item IS DISTINCT FROM EXCLUDED.item`;

// replace: the rows are the company's whole history (a full fetch); otherwise they're added to what's there.
// Either way rows dated before `oldest` are dropped and the company's state is saved (not when fetchedAt is null: a
// partly failed European refresh, ADR-041, keeps what it got without counting as a refresh).
async function write(lei, rows, { size, fetchedAt = Date.now(), oldest, replace }) {
  if (!enabled) {
    const m = (!replace && memory.get(lei)) || { rows: new Map() };
    for (const row of rows) m.rows.set(row.key, row);
    for (const [key, row] of m.rows) if (row.filedAt && new Date(row.filedAt) < oldest) m.rows.delete(key);
    memory.set(lei, fetchedAt === null ? m : { ...m, size, fetchedAt });
    return;
  }
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    if (replace) await client.query('DELETE FROM nsm_filings WHERE lei = $1', [lei]);
    for (let i = 0; i < rows.length; i += BATCH) {
      const batch = rows.slice(i, i + BATCH).map((r) => ({ key: r.key, filed_at: r.filedAt, item: r.item }));
      await client.query(UPSERT, [lei, JSON.stringify(batch)]);
    }
    await client.query('DELETE FROM nsm_filings WHERE lei = $1 AND filed_at < $2', [lei, oldest]);
    if (fetchedAt !== null) await client.query(
      `INSERT INTO nsm_refresh (lei, size, fetched_at) VALUES ($1, $2, $3)
       ON CONFLICT (lei) DO UPDATE SET size = $2, fetched_at = $3`,
      [lei, size, new Date(fetchedAt)]
    );
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}


// ADR-037: each company's latest annual or half-year results filing: Map(lei -> filed_at ISO).
async function latestResults(leis) {
  const RESULTS = ['annual financial report', 'half-year financial report'];
  const out = new Map();
  if (!leis.length) return out;
  if (!enabled) {
    for (const lei of leis) {
      const m = memory.get(lei);
      if (!m) continue;
      for (const row of m.rows.values()) {
        if (row.filedAt && RESULTS.includes(String(row.item.type || '').toLowerCase()) && (!out.has(lei) || row.filedAt > out.get(lei))) out.set(lei, row.filedAt);
      }
    }
    return out;
  }
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (lei) lei, filed_at FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at IS NOT NULL AND lower(item->>'type') = ANY($2) ORDER BY lei, filed_at DESC`,
    [leis, RESULTS]
  );
  for (const r of rows) out.set(r.lei, new Date(r.filed_at).toISOString());
  return out;
}

// ADR-046: every results filing's date, for the move on results at past dates: Map(lei -> [filed_at ISO]).
async function resultsDates(leis) {
  if (!enabled || !leis.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, array_agg(filed_at) AS dates FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at IS NOT NULL AND lower(item->>'type') IN ('annual financial report', 'half-year financial report') GROUP BY lei`,
    [leis]
  );
  return new Map(rows.map((r) => [r.lei, r.dates.map((d) => d.toISOString())]));
}

// ADR-046: these companies' half-year reports as filed, newest first: [{ lei, link, filed }].
async function halfYearFilings(leis) {
  if (!enabled || !leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, item->>'download_link' AS link, (filed_at AT TIME ZONE 'Europe/London')::date::text AS filed FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at IS NOT NULL AND lower(item->>'type') = 'half-year financial report' AND item->>'download_link' IS NOT NULL
     ORDER BY filed_at DESC`,
    [leis]
  );
  return rows;
}

// These companies' latest `count` Total Voting Rights announcements each, newest first: [{ lei, link, filed }].
async function votingRightsFilings(leis, count) {
  if (!enabled || !leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, link, filed FROM (
       SELECT lei, item->>'download_link' AS link, (filed_at AT TIME ZONE 'Europe/London')::date::text AS filed, filed_at,
         row_number() OVER (PARTITION BY lei ORDER BY filed_at DESC) AS n FROM nsm_filings
       WHERE lei = ANY($1) AND filed_at IS NOT NULL AND lower(item->>'type') = 'total voting rights' AND item->>'download_link' ~* '\\.html?$') f
     WHERE n <= $2 ORDER BY lei, filed_at DESC`,
    [leis, count]
  );
  return rows;
}

// Companies that compulsorily redeemed shares since `from` (Taylor Maritime, returning its capital in stages): the price
// falls by what was paid out, and no split records it. Set of leis.
async function redemptions(leis, from) {
  if (!enabled || !leis.length) return new Set();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT DISTINCT lei FROM nsm_filings WHERE lei = ANY($1) AND filed_at >= $2
       AND lower(item->>'type') = 'compulsory acquisition of shares' AND item->>'headline' ~* 'redemption'`,
    [leis, from]
  );
  return new Set(rows.map((r) => r.lei));
}

// When each of these companies' cached filings (only `links`, if given) was filed: Map(download_link -> YYYY-MM-DD).
// Only needed with stored statements, so only with Postgres.
async function filedDates(leis, links = null) {
  if (!enabled || !leis.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT item->>'download_link' AS link, (filed_at AT TIME ZONE 'Europe/London')::date::text AS filed FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at IS NOT NULL AND item->>'download_link' IS NOT NULL AND ($2::text[] IS NULL OR item->>'download_link' = ANY($2))`,
    [leis, links]
  );
  return new Map(rows.map((r) => [r.link, r.filed]));
}

// European documents already read (ADR-041), so none is downloaded twice: url -> what lib/euFilings.js read from it.
const documents = new Map();
async function readDocument(url) {
  if (!enabled) return documents.get(url) || null;
  await ensureSchema();
  const { rows } = await getPool().query('SELECT doc FROM eu_documents WHERE url = $1', [url]);
  return rows.length ? rows[0].doc : null;
}
async function saveDocument(url, doc) {
  if (!enabled) {
    if (documents.size >= 20) documents.clear();
    documents.set(url, doc);
    return;
  }
  await ensureSchema();
  // Postgres refuses NUL characters in JSON; some PDFs' text has them.
  const json = JSON.stringify(doc, (k, v) => (typeof v === 'string' ? v.replaceAll('\0', '') : v));
  await getPool().query('INSERT INTO eu_documents (url, doc) VALUES ($1, $2) ON CONFLICT (url) DO UPDATE SET doc = $2, read_at = now()', [url, json]);
}

module.exports = { readDocument, saveDocument, enabled, getStates, readFilings, write, latestResults, resultsDates, halfYearFilings, votingRightsFilings, redemptions, filedDates };
