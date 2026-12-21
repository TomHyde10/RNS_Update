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
      CREATE INDEX IF NOT EXISTS price_closes_date ON price_closes (date);
      -- ratio = new shares / old shares on the ex-date (2 for 2-for-1, 0.1 for a 1-for-10 consolidation).
      CREATE TABLE IF NOT EXISTS price_splits (
        code TEXT NOT NULL,
        date DATE NOT NULL,
        ratio NUMERIC NOT NULL,
        PRIMARY KEY (code, date)
      );
      -- Weekdays EODHD has already answered for, so bank holidays (no rows) aren't asked for again.
      CREATE TABLE IF NOT EXISTS price_days (date DATE PRIMARY KEY);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

const num = (v) => (v == null ? null : Number(v));
// Dates are read as text (::text) so the server's time zone can't shift them.
const day = (d) => String(d).slice(0, 10);
// The move against the previous close, adjusted for any split since it (ratio = new/old shares).
const move = (close, prev, ratio) => (prev ? Math.round(((close * (ratio || 1)) / prev - 1) * 10000) / 100 : null);
// SQL: the product of split ratios for `c` after the previous close's date `p` up to its own date.
const RATIO = (c, p) => `(SELECT exp(sum(ln(s.ratio))) FROM price_splits s WHERE s.code = ${c}.code AND s.date > ${p}.date AND s.date <= ${c}.date)`;
const PREV = (c) => `LEFT JOIN LATERAL (SELECT date, close FROM price_closes WHERE code = ${c}.code AND date < ${c}.date ORDER BY date DESC LIMIT 1) p ON true`;
const price = (r) => ({ date: day(r.date), close: num(r.close), change_p: move(num(r.close), num(r.prev), num(r.ratio)), currency: r.currency });

async function upsert(sql, columns) {
  const n = columns[0].length;
  for (let i = 0; i < n; i += 1000) await getPool().query(sql, columns.map((c) => c.slice(i, i + 1000)));
  return n;
}

// rows: [{ code, date, close, volume, currency }].
async function saveCloses(rows) {
  if (!rows.length) return 0;
  await ensureSchema();
  return upsert(
    `INSERT INTO price_closes (code, date, close, volume, currency)
     SELECT * FROM unnest($1::text[], $2::date[], $3::numeric[], $4::bigint[], $5::text[])
     ON CONFLICT (code, date) DO UPDATE SET close = EXCLUDED.close, volume = EXCLUDED.volume, currency = EXCLUDED.currency`,
    [rows.map((r) => r.code), rows.map((r) => r.date), rows.map((r) => r.close),
      rows.map((r) => (r.volume == null ? null : Math.round(r.volume))), rows.map((r) => r.currency || '')]
  );
}

// rows: [{ code, date, ratio }].
async function saveSplits(rows) {
  if (!rows.length) return 0;
  await ensureSchema();
  return upsert(
    `INSERT INTO price_splits (code, date, ratio) SELECT * FROM unnest($1::text[], $2::date[], $3::numeric[])
     ON CONFLICT (code, date) DO UPDATE SET ratio = EXCLUDED.ratio`,
    [rows.map((r) => r.code), rows.map((r) => r.date), rows.map((r) => r.ratio)]
  );
}

async function markDays(dates) {
  if (!dates.length) return;
  await ensureSchema();
  await upsert('INSERT INTO price_days (date) SELECT * FROM unnest($1::date[]) ON CONFLICT DO NOTHING', [dates]);
}

// Weekdays from..to (inclusive) with no stored close for any code and not already answered for.
async function missingDays(from, to) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT d::date::text AS date FROM generate_series($1::date, $2::date, interval '1 day') d
     WHERE extract(isodow FROM d) < 6
       AND NOT EXISTS (SELECT 1 FROM price_days x WHERE x.date = d::date)
       AND NOT EXISTS (SELECT 1 FROM price_closes c WHERE c.date = d::date)
     ORDER BY d`,
    [from, to]
  );
  return rows.map((r) => r.date);
}

// Which of `codes` have any rows at all.
async function codesWithRows(codes) {
  if (!codes.length) return new Set();
  await ensureSchema();
  const { rows } = await getPool().query('SELECT DISTINCT code FROM price_closes WHERE code = ANY($1)', [codes]);
  return new Set(rows.map((r) => r.code));
}

// Closes on `dates` whose unadjusted move is at least `pct`% either way and with no split recorded since the
// previous close: the days worth one call to check for a split. [{ code, date }].
async function bigMoves(codes, dates, pct) {
  if (!codes.length || !dates.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT c.code, c.date::text AS date FROM price_closes c ${PREV('c')}
     WHERE c.code = ANY($1) AND c.date = ANY($2::date[]) AND p.close > 0
       AND abs(c.close / p.close - 1) * 100 >= $3 AND ${RATIO('c', 'p')} IS NULL`,
    [codes, dates, pct]
  );
  return rows;
}

// Latest close and day move per code: Map(code -> { date, close, change_p, currency }).
async function latest(codes) {
  if (!codes.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `WITH c AS (SELECT DISTINCT ON (code) code, date, close, currency FROM price_closes WHERE code = ANY($1) ORDER BY code, date DESC)
     SELECT c.code, c.date::text AS date, c.close, c.currency, p.close AS prev, ${RATIO('c', 'p')} AS ratio FROM c ${PREV('c')}`,
    [codes]
  );
  return new Map(rows.map((r) => [r.code, price(r)]));
}

// The first stored trading day on or after each (code, day), with its move: Map(`${code}|${day}` -> price).
async function reactions(pairs) {
  const unique = [...new Map(pairs.map((p) => [`${p.code}|${p.day}`, p])).values()];
  if (!unique.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT q.code || '|' || q.day::text AS key, c.date::text AS date, c.close, c.currency, p.close AS prev, ${RATIO('c', 'p')} AS ratio
     FROM unnest($1::text[], $2::date[]) AS q(code, day)
     CROSS JOIN LATERAL (SELECT code, date, close, currency FROM price_closes WHERE code = q.code AND date >= q.day ORDER BY date LIMIT 1) c
     ${PREV('c')}`,
    [unique.map((p) => p.code), unique.map((p) => p.day)]
  );
  return new Map(rows.map((r) => [r.key, price(r)]));
}

// Daily closes for codes between from and to (inclusive), oldest first, with each day's move. At most `limit` rows.
async function closes(codes, from, to, limit) {
  if (!codes.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT c.code, c.date::text AS date, c.close, c.volume, c.currency, p.close AS prev, ${RATIO('c', 'p')} AS ratio
     FROM price_closes c ${PREV('c')}
     WHERE c.code = ANY($1) AND c.date >= $2 AND c.date <= $3 ORDER BY c.code, c.date LIMIT $4`,
    [codes, from, to, limit]
  );
  return rows.map((r) => ({ code: r.code, ...price(r), volume: num(r.volume) }));
}

module.exports = { enabled, saveCloses, saveSplits, markDays, missingDays, codesWithRows, bigMoves, latest, reactions, closes };
