// Postgres-backed storage for the company watchlist, mirroring
// lib/subscriptionStore.js's pattern - shared across every visitor to this
// deployment instead of trapped in one browser's localStorage, so renaming
// or removing a company is permanent regardless of device or browser.
// Same "no in-memory fallback" reasoning as subscriptions: a change here
// only means something as "permanent" if it survives process restarts, so
// this is simply unavailable without DATABASE_URL rather than silently
// degrading - app.js falls back to localStorage itself in that case (see
// initWatchlist() there), not this module.
const { enabled, getPool } = require('./db');

let schemaReady = null;

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS watchlist_companies (
        lei TEXT PRIMARY KEY,
        name TEXT NOT NULL DEFAULT '',
        enabled BOOLEAN NOT NULL DEFAULT true,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    // Added after the table above (kept a separate ALTER rather than
    // rewriting CREATE TABLE, same reasoning as subscriptionStore.js's
    // schedule_type/send_time_utc columns) - a free-text sector/portfolio
    // tag per company, used to filter the main report list and to build
    // watchlist "views" (see app.js). Named group_name rather than `group`
    // since GROUP is a reserved SQL keyword.
    schemaReady = schemaReady.then(() => getPool().query(`
      ALTER TABLE watchlist_companies
        ADD COLUMN IF NOT EXISTS group_name TEXT NOT NULL DEFAULT ''
    `)).then(() => getPool().query(`
      ALTER TABLE watchlist_companies
        ADD COLUMN IF NOT EXISTS ticker TEXT NOT NULL DEFAULT ''
    `)).then(() => getPool().query(`
      ALTER TABLE watchlist_companies
        ADD COLUMN IF NOT EXISTS kind TEXT NOT NULL DEFAULT 'trust'
    `)).then(() => getPool().query(`
      ALTER TABLE watchlist_companies
        ADD COLUMN IF NOT EXISTS sector TEXT NOT NULL DEFAULT '',
        ADD COLUMN IF NOT EXISTS starred BOOLEAN NOT NULL DEFAULT false
    `)).then(() => getPool().query(`
      ALTER TABLE watchlist_companies
        ADD COLUMN IF NOT EXISTS country TEXT NOT NULL DEFAULT 'GB',
        ADD COLUMN IF NOT EXISTS source_id TEXT NOT NULL DEFAULT ''
    `)); // ADR-041; the page's saves don't send these, so saveCompanies leaves them alone
    // A failed setup (Postgres briefly down) is tried again on the next call, not kept until restart.
    schemaReady = schemaReady.catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

function toCompany(row) {
  return { lei: row.lei, name: row.name || '', enabled: row.enabled, group: row.group_name || '', ticker: row.ticker || '', kind: row.kind === 'company' ? 'company' : 'trust', sector: row.sector || '', starred: row.starred,
    ...(row.country && row.country !== 'GB' ? { country: row.country, source_id: row.source_id } : {}) }; // no country: GB
}

async function listCompanies() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT * FROM watchlist_companies ORDER BY created_at ASC');
  return rows.map(toCompany);
}

// Full-list replace rather than individual add/rename/remove operations -
// matches the client's own saveWatchlist(list) exactly (mutate the whole
// list locally, persist the whole thing), so this one function is all the
// server needs regardless of which UI action produced the new list.
// Upserts everything in `companies` and deletes anything no longer
// present, in one transaction so a partial failure can't leave the two
// sides inconsistent.
async function replaceCompanies(companies) {
  return saveCompanies(companies, null);
}

// Upserts `companies` and deletes the `removed` LEIs (null: every LEI not in `companies`), in one transaction.
async function saveCompanies(companies, removed) {
  await ensureSchema();
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const leis = companies.map((c) => c.lei);
    if (removed) {
      if (removed.length) await client.query('DELETE FROM watchlist_companies WHERE lei = ANY($1) AND lei <> ALL($2)', [removed, leis]);
    } else if (leis.length) {
      await client.query('DELETE FROM watchlist_companies WHERE lei <> ALL($1)', [leis]);
    } else {
      await client.query('DELETE FROM watchlist_companies');
    }
    for (const c of companies) {
      await client.query(
        `INSERT INTO watchlist_companies (lei, name, enabled, group_name, ticker, kind, sector, starred)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         ON CONFLICT (lei) DO UPDATE SET name = $2, enabled = $3, group_name = $4, ticker = $5, kind = $6, sector = $7, starred = $8`,
        [c.lei, c.name || '', c.enabled !== false, c.group || '', c.ticker || '', c.kind === 'company' ? 'company' : 'trust', c.sector || '', c.starred === true]
      );
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
  return listCompanies();
}

// One company, for MCP's add_company: an insert, not a full-list replace, so it can't race the page's save
// into deleting rows. Returns { company, added } (added false when the LEI was already there).
async function addCompany(c) {
  await ensureSchema();
  const { rowCount } = await getPool().query(
    `INSERT INTO watchlist_companies (lei, name, enabled, group_name, ticker, kind, sector, country, source_id)
     VALUES ($1, $2, TRUE, '', $3, $4, $5, $6, $7) ON CONFLICT (lei) DO NOTHING`,
    [c.lei, c.name || '', c.ticker || '', c.kind === 'company' ? 'company' : 'trust', c.sector || '', c.country || 'GB', c.source_id || '']
  );
  const { rows } = await getPool().query('SELECT * FROM watchlist_companies WHERE lei = $1', [c.lei]);
  return { company: toCompany(rows[0]), added: rowCount === 1 };
}

module.exports = { enabled, listCompanies, replaceCompanies, saveCompanies, addCompany };
