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
// Either way rows dated before `oldest` are dropped and the company's state is saved.
async function write(lei, rows, { size, fetchedAt = Date.now(), oldest, replace }) {
  if (!enabled) {
    const m = (!replace && memory.get(lei)) || { rows: new Map() };
    for (const row of rows) m.rows.set(row.key, row);
    for (const [key, row] of m.rows) if (row.filedAt && new Date(row.filedAt) < oldest) m.rows.delete(key);
    memory.set(lei, { ...m, size, fetchedAt });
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
    await client.query(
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

// The days a company told the market its results, from its results filings oldest first: [{ at, type, link }] -> [at]. Most
// announce a year as "Final Results" and file the annual report weeks later, some twice, and copies of an announcement are
// uploaded as files: neither is news (ADR-065).
const REPEAT_DAYS = 130;
function announcements(filings) {
  const last = {};
  return filings.filter(({ at, type, link }) => {
    const half = /^half/i.test(type);
    const repeat = last[half] && Date.parse(at) - Date.parse(last[half]) < REPEAT_DAYS * 86400000;
    if (repeat && (!half || !/\.html?$/i.test(link || ''))) return false;
    last[half] = at;
    return true;
  }).map((f) => f.at);
}

// ADR-046: when each company announced its results, oldest first, for the move on results: Map(lei -> [filed_at ISO]).
async function resultsDates(leis) {
  if (!enabled || !leis.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, json_agg(json_build_object('at', filed_at, 'type', item->>'type', 'link', item->>'download_link') ORDER BY filed_at) AS filings FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at IS NOT NULL
       AND lower(item->>'type') IN ('final results', 'preliminary results', 'annual financial report', 'half-year financial report') GROUP BY lei`,
    [leis]
  );
  return new Map(rows.map((r) => [r.lei, announcements(r.filings).map((d) => new Date(d).toISOString())]));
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

// These companies' Director/PDMR Shareholding announcements since `from`, newest first: [{ lei, link, filed }].
async function directorFilings(leis, from) {
  if (!enabled || !leis.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT lei, item->>'download_link' AS link, (filed_at AT TIME ZONE 'Europe/London')::date::text AS filed FROM nsm_filings
     WHERE lei = ANY($1) AND filed_at >= $2 AND lower(item->>'type') = 'director/pdmr shareholding' AND item->>'download_link' IS NOT NULL
     ORDER BY filed_at DESC`,
    [leis, from]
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

module.exports = { enabled, getStates, readFilings, write, latestResults, announcements, resultsDates, halfYearFilings, votingRightsFilings, directorFilings, redemptions, filedDates };
