// Daily closing prices (ADR-034), one row per EODHD code and trading day. Everything that shows a price reads
// from here; only lib/prices.js writes. Off without DATABASE_URL, like the other stores.
const { Pool } = require('pg');

const DATABASE_URL = process.env.DATABASE_URL;
const enabled = Boolean(DATABASE_URL);

let pool = null;
let schemaReady = null;

// Same TLS handling as lib/cacheStore.js.
function sslOptions() {
  if (process.env.DATABASE_SSL_VERIFY === 'false') return { rejectUnauthorized: false };
  const ca = process.env.DATABASE_SSL_CA;
  return ca ? { ca: ca.replace(/\\n/g, '\n') } : { rejectUnauthorized: true };
}

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: DATABASE_URL, ssl: sslOptions() });
    pool.on('error', (err) => console.error('Postgres idle connection error:', err.message || err));
  }
  return pool;
}

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS price_closes (
        code TEXT NOT NULL,
        date DATE NOT NULL,
        close NUMERIC NOT NULL,
        volume BIGINT,
        currency TEXT NOT NULL DEFAULT '',
        PRIMARY KEY (code, date)
      );
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const num = (v) => (v == null ? null : Number(v));
// Dates are read as text (::text) so the server's time zone can't shift them.
const day = (d) => String(d).slice(0, 10);
const move = (close, prev) => (prev ? Math.round(((close / prev) - 1) * 10000) / 100 : null);

// rows: [{ code, date, close, volume, currency }]. Upserts in batches of 1000.
async function saveCloses(rows) {
  if (!rows.length) return 0;
  await ensureSchema();
  for (let i = 0; i < rows.length; i += 1000) {
    const batch = rows.slice(i, i + 1000);
    await getPool().query(
      `INSERT INTO price_closes (code, date, close, volume, currency)
       SELECT * FROM unnest($1::text[], $2::date[], $3::numeric[], $4::bigint[], $5::text[])
       ON CONFLICT (code, date) DO UPDATE SET close = EXCLUDED.close, volume = EXCLUDED.volume, currency = EXCLUDED.currency`,
      [batch.map((r) => r.code), batch.map((r) => r.date), batch.map((r) => r.close),
        batch.map((r) => (r.volume == null ? null : Math.round(r.volume))), batch.map((r) => r.currency || '')]
    );
  }
  return rows.length;
}

// The newest stored date across all codes, or null.
async function latestDate() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT max(date)::text AS d FROM price_closes');
  return rows[0].d ? day(rows[0].d) : null;
}

// Which of `codes` have any rows at all.
async function codesWithRows(codes) {
  if (!codes.length) return new Set();
  await ensureSchema();
  const { rows } = await getPool().query('SELECT DISTINCT code FROM price_closes WHERE code = ANY($1)', [codes]);
  return new Set(rows.map((r) => r.code));
}

// Latest close and day move per code: Map(code -> { date, close, change_p, currency }).
async function latest(codes) {
  if (!codes.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT DISTINCT ON (c.code) c.code, c.date::text AS date, c.close, c.currency,
       (SELECT p.close FROM price_closes p WHERE p.code = c.code AND p.date < c.date ORDER BY p.date DESC LIMIT 1) AS prev
     FROM price_closes c WHERE c.code = ANY($1) ORDER BY c.code, c.date DESC`,
    [codes]
  );
  return new Map(rows.map((r) => [r.code, { date: day(r.date), close: num(r.close), change_p: move(num(r.close), num(r.prev)), currency: r.currency }]));
}

// The first stored trading day on or after each (code, day), with its move: Map(`${code}|${day}` -> price).
async function reactions(pairs) {
  const unique = [...new Map(pairs.map((p) => [`${p.code}|${p.day}`, p])).values()];
  if (!unique.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT q.code, q.day::text AS day, c.date::text AS date, c.close, c.currency,
       (SELECT p.close FROM price_closes p WHERE p.code = q.code AND p.date < c.date ORDER BY p.date DESC LIMIT 1) AS prev
     FROM unnest($1::text[], $2::date[]) AS q(code, day)
     CROSS JOIN LATERAL (SELECT date, close, currency FROM price_closes WHERE code = q.code AND date >= q.day ORDER BY date LIMIT 1) c`,
    [unique.map((p) => p.code), unique.map((p) => p.day)]
  );
  return new Map(rows.map((r) => [`${r.code}|${day(r.day)}`, { date: day(r.date), close: num(r.close), change_p: move(num(r.close), num(r.prev)), currency: r.currency }]));
}

// Daily closes for codes between from and to (inclusive), oldest first, with each day's move. At most `limit` rows.
async function closes(codes, from, to, limit) {
  if (!codes.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT code, date::text AS date, close, volume, currency, prev FROM (
       SELECT code, date, close, volume, currency, LAG(close) OVER (PARTITION BY code ORDER BY date) AS prev
       FROM price_closes WHERE code = ANY($1) AND date <= $3 AND date >= ($2::date - 10)
     ) t WHERE date >= $2 ORDER BY code, date LIMIT $4`,
    [codes, from, to, limit]
  );
  return rows.map((r) => ({ code: r.code, date: day(r.date), close: num(r.close), change_p: move(num(r.close), num(r.prev)), volume: num(r.volume), currency: r.currency }));
}

module.exports = { enabled, saveCloses, latestDate, codesWithRows, latest, reactions, closes };
