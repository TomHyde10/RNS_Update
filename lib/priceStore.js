// Daily closing prices (ADR-034), one row per EODHD code and trading day. Everything that shows a price reads
// from here; only lib/prices.js writes. Off without DATABASE_URL, like the other stores.
const { enabled, getPool, transaction } = require('./db');

let schemaReady = null;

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
      -- Codes whose history has been fetched once (row_count may be 0: EODHD had none), so it is never fetched again.
      CREATE TABLE IF NOT EXISTS price_codes (
        code TEXT PRIMARY KEY,
        history_from DATE NOT NULL,
        fetched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        row_count INTEGER NOT NULL
      );
      -- Dates EODHD was asked for and had no close (a suspended share), so they aren't asked for again (ADR-040).
      CREATE TABLE IF NOT EXISTS price_unavailable (code TEXT NOT NULL, date DATE NOT NULL, PRIMARY KEY (code, date));
      -- Dividends as declared, by ex-date (ADR-057), and when each code's were last asked for.
      CREATE TABLE IF NOT EXISTS price_dividends (code TEXT NOT NULL, date DATE NOT NULL, amount NUMERIC NOT NULL, currency TEXT NOT NULL, PRIMARY KEY (code, date));
      CREATE TABLE IF NOT EXISTS price_dividend_codes (code TEXT PRIMARY KEY, fetched_at TIMESTAMPTZ NOT NULL);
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

// Weekdays from..to (inclusive) with no stored close for any listing and not already answered for (exchange rates,
// the index and de-listed companies don't count: none says the share prices are in).
async function missingDays(from, to) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT d::date::text AS date FROM generate_series($1::date, $2::date, interval '1 day') d
     WHERE extract(isodow FROM d) < 6
       AND NOT EXISTS (SELECT 1 FROM price_days x WHERE x.date = d::date)
       AND NOT EXISTS (SELECT 1 FROM price_closes c WHERE c.date = d::date AND c.code NOT LIKE '%.FOREX' AND c.code NOT LIKE '%.INDX' AND c.code NOT LIKE '%.GONE')
     ORDER BY d`,
    [from, to]
  );
  return rows.map((r) => r.date);
}

// ADR-040: each fetched code's closes against the trading days since its first: [{ code, first, currency, expected,
// stored, unavailable, missing: [dates] }]. A trading day is a weekday on which a tenth of the codes then listed have
// a close; days with no closes at all are missingDays'.
async function gaps(codes, from, to) {
  if (!codes.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `WITH firsts AS (
       SELECT code, min(date) AS first FROM price_closes JOIN price_codes USING (code) WHERE code = ANY($1) GROUP BY code
     ), counts AS (
       SELECT date, count(*) AS n FROM price_closes WHERE code = ANY($1) AND date BETWEEN $2 AND $3 GROUP BY date
     ), days AS (
       SELECT date FROM counts WHERE extract(isodow FROM date) < 6
         AND n * 10 >= (SELECT count(*) FROM firsts WHERE first <= counts.date)
     )
     SELECT f.code, f.first::text AS first, count(*)::int AS expected, count(c.date)::int AS stored,
       (count(*) FILTER (WHERE c.date IS NULL AND u.date IS NOT NULL))::int AS unavailable,
       coalesce(array_agg(d.date::text ORDER BY d.date) FILTER (WHERE c.date IS NULL AND u.date IS NULL), '{}') AS missing,
       (SELECT currency FROM price_closes p WHERE p.code = f.code ORDER BY date DESC LIMIT 1) AS currency
     FROM firsts f JOIN days d ON d.date >= f.first
     LEFT JOIN price_closes c ON c.code = f.code AND c.date = d.date
     LEFT JOIN price_unavailable u ON u.code = f.code AND u.date = d.date
     GROUP BY f.code, f.first ORDER BY f.code`,
    [codes, from, to]
  );
  return rows;
}

async function markUnavailable(code, dates) {
  if (!dates.length) return;
  await ensureSchema();
  await getPool().query('INSERT INTO price_unavailable (code, date) SELECT $1, * FROM unnest($2::date[]) ON CONFLICT DO NOTHING', [code, dates]);
}

// Which of `codes` have had their history fetched (price_codes).
async function loggedCodes(codes) {
  if (!codes.length) return new Set();
  await ensureSchema();
  const { rows } = await getPool().query('SELECT code FROM price_codes WHERE code = ANY($1)', [codes]);
  return new Set(rows.map((r) => r.code));
}

async function logCode({ code, from, rows }) {
  await ensureSchema();
  await getPool().query(
    `INSERT INTO price_codes (code, history_from, row_count) VALUES ($1, $2, $3)
     ON CONFLICT (code) DO UPDATE SET history_from = $2, row_count = $3, fetched_at = now()`,
    [code, from, rows]
  );
}

// For the Data integrity window: of `codes`, how many have history, which came back empty, and the dates covered.
async function coverage(codes) {
  if (!codes.length) return { withHistory: 0, noData: [], from: null, to: null };
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT count(*) FILTER (WHERE row_count > 0)::int AS with_history,
       coalesce(array_agg(code ORDER BY code) FILTER (WHERE row_count = 0), '{}') AS no_data,
       min(history_from)::text AS first_date,
       (SELECT max(date)::text FROM price_closes WHERE code = ANY($1)) AS last_date
     FROM price_codes WHERE code = ANY($1)`,
    [codes]
  );
  return { withHistory: rows[0].with_history, noData: rows[0].no_data, from: rows[0].first_date, to: rows[0].last_date };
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

// EODHD sometimes gives a pence price in pounds for days or weeks (Living REIT, July 2026): a hundredth of the close before,
// with no split. Those closes are multiplied by 100 until the price jumps back. Returns how many.
// shortcut: a real fall of about 99% in one day would be undone too; look at volume or news if one ever happens.
async function fixPounds() {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT c.code, c.date::text AS date, c.close < c.prev AS down FROM (
       SELECT code, date, close, LAG(close) OVER w AS prev, LAG(date) OVER w AS prev_date FROM price_closes
       WHERE currency = 'GBX' WINDOW w AS (PARTITION BY code ORDER BY date)) c
     WHERE c.prev > 0 AND (c.close / c.prev BETWEEN 0.008 AND 0.0125 OR c.close / c.prev BETWEEN 80 AND 125)
       AND NOT EXISTS (SELECT 1 FROM price_splits s WHERE s.code = c.code AND s.date > c.prev_date AND s.date <= c.date)
     ORDER BY c.code, c.date`
  );
  const spells = [];
  let code = null;
  let state = null; // 'low' (in pounds), 'high' (a jump up first: coming back down isn't an error), or null
  for (const r of rows) {
    if (r.code !== code) { code = r.code; state = null; }
    if (r.down) {
      if (!state) spells.push([r.code, r.date, null]);
      state = state === 'high' ? null : 'low';
    } else {
      if (state === 'low') spells[spells.length - 1][2] = r.date;
      state = state === 'low' ? null : 'high';
    }
  }
  let fixed = 0;
  for (const spell of spells) {
    fixed += (await getPool().query("UPDATE price_closes SET close = close * 100 WHERE code = $1 AND currency = 'GBX' AND date >= $2 AND ($3::date IS NULL OR date < $3)", spell)).rowCount;
    console.log(`Prices: ${spell[0]} was in pounds from ${spell[1]}${spell[2] ? ` until ${spell[2]}` : ''}; corrected to pence`);
  }
  return fixed;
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

// A code's latest `limit` days with a volume, newest first: [{ date, shares, value, currency }]. Shares are on the latest
// share count; value is close x volume as traded, in the listing's currency (GBX: pence).
async function volumes(code, limit) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT c.date::text AS date, c.volume * coalesce((SELECT exp(sum(ln(s.ratio))) FROM price_splits s WHERE s.code = c.code AND s.date > c.date AND s.date <= current_date), 1) AS shares,
       c.close * c.volume AS value, c.currency
     FROM price_closes c WHERE c.code = $1 AND c.volume IS NOT NULL ORDER BY c.date DESC LIMIT $2`,
    [code, limit]
  );
  return rows.map((r) => ({ date: r.date, shares: num(r.shares), value: num(r.value), currency: r.currency }));
}

// Every close since `from` per code, for charts and betas: Map(code -> { dates, closes }), oldest first.
async function series(codes, from) {
  if (!codes.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT code, array_agg(date::text ORDER BY date) AS dates, array_agg(close::float8 ORDER BY date) AS closes
     FROM price_closes WHERE code = ANY($1) AND date >= $2 AND close > 0 GROUP BY code`,
    [codes, from]
  );
  return new Map(rows.map((r) => [r.code, { dates: r.dates, closes: r.closes }]));
}

// ADR-037 factor inputs.
// The last close on or before each date, per code: [{ code, asked, date, close, currency }].
async function pointCloses(codes, dates) {
  if (!codes.length || !dates.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT q.code, a.asked::text AS asked, c.date::text AS date, c.close, c.currency
     FROM unnest($1::text[]) AS q(code) CROSS JOIN unnest($2::date[]) AS a(asked)
     CROSS JOIN LATERAL (SELECT date, close, currency FROM price_closes WHERE code = q.code AND date <= a.asked ORDER BY date DESC LIMIT 1) c`,
    [codes, dates]
  );
  return rows.map((r) => ({ code: r.code, asked: r.asked, date: r.date, close: num(r.close), currency: r.currency }));
}

// The median value traded a day over the latest `days` closes, in the listing's currency: Map(code -> { value, currency }).
async function medianTraded(codes, days) {
  if (!codes.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT q.code, percentile_cont(0.5) WITHIN GROUP (ORDER BY c.close * coalesce(c.volume, 0)) AS value, max(c.currency) AS currency
     FROM unnest($1::text[]) AS q(code)
     CROSS JOIN LATERAL (SELECT close, volume, currency FROM price_closes WHERE code = q.code ORDER BY date DESC LIMIT $2) c GROUP BY q.code`,
    [codes, days]
  );
  return new Map(rows.map((r) => [r.code, { value: num(r.value), currency: r.currency }]));
}

// Splits for codes: [{ code, date, ratio }].
async function splitsFor(codes) {
  if (!codes.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query('SELECT code, date::text AS date, ratio FROM price_splits WHERE code = ANY($1) ORDER BY date', [codes]);
  return rows.map((r) => ({ code: r.code, date: r.date, ratio: num(r.ratio) }));
}

// Which of these codes' dividends were last asked for before `before`, or never.
async function dividendsDue(codes, before) {
  if (!codes.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query('SELECT code FROM unnest($1::text[]) AS q(code) WHERE NOT EXISTS (SELECT 1 FROM price_dividend_codes d WHERE d.code = q.code AND d.fetched_at >= $2)', [codes, before]);
  return rows.map((r) => r.code);
}

// Everything EODHD gave for a code, in place of what was stored; nothing given leaves the stored ones. rows: [{ date, amount, currency }].
async function saveDividends(code, rows) {
  await ensureSchema();
  await transaction(async (client) => {
    if (rows.length) {
      const dates = rows.map((r) => r.date);
      await client.query('DELETE FROM price_dividends WHERE code = $1 AND date >= $2 AND date <> ALL($3::date[])', [code, dates.reduce((a, b) => (a < b ? a : b)), dates]);
      await client.query(
        `INSERT INTO price_dividends (code, date, amount, currency) SELECT $1, * FROM unnest($2::date[], $3::numeric[], $4::text[])
         ON CONFLICT (code, date) DO UPDATE SET amount = EXCLUDED.amount, currency = EXCLUDED.currency`,
        [code, dates, rows.map((r) => r.amount), rows.map((r) => r.currency)]
      );
    }
    await client.query('INSERT INTO price_dividend_codes (code, fetched_at) VALUES ($1, now()) ON CONFLICT (code) DO UPDATE SET fetched_at = now()', [code]);
  });
  return rows.length;
}

// Dividends EODHD has wrong, as the companies announced them: [amount, currency], or null for one that wasn't paid. Used on
// reading, as the weekly refresh would overwrite a corrected row.
const DIVIDEND_FIXES = {
  // Antofagasta: EODHD's are turned from dollars into pounds and still called dollars, so its next ones need adding too.
  'ANTO 2022-04-21': [1.189, 'USD'],
  'ANTO 2022-09-01': [0.092, 'USD'],
  'ANTO 2023-04-20': [0.505, 'USD'],
  'ANTO 2023-08-31': [0.117, 'USD'],
  'ANTO 2024-04-18': [0.243, 'USD'],
  'ANTO 2024-09-05': [0.079, 'USD'],
  'ANTO 2025-04-17': [0.235, 'USD'],
  'ANTO 2025-09-04': [0.166, 'USD'],
  'ANTO 2026-04-16': [0.48, 'USD'],
  'ANTO 2026-09-03': [0.301, 'USD'],
  'BLND 2025-06-19': [10.56, 'GBX'], // EODHD has only the part that isn't a Property Income Distribution
  'BLND 2026-06-18': [10.8, 'GBX'],
  'BLND 2026-12-03': [12.88, 'GBX'],
  'INVP 2026-12-03': null, // the preference shares' ex-date; the ordinary 18.5p is there on 10 December
  'JMAT 2026-08-17': [635.3333, 'GBX'], // 476.5p a share before that day's 3-for-4 consolidation, so 4/3 of it on the shares after
  'LRE 2026-11-12': [0.75, 'USD'], // 75 cents, given as 75p
};

// Dividends a share in pounds, on the shares of the day, at the ex-date's exchange rate: [{ code, date, gbp }].
async function dividendsFor(codes) {
  if (!codes.length) return [];
  await ensureSchema();
  const fx = (code) => `(SELECT close FROM price_closes WHERE code = '${code}.FOREX' AND date <= d.date ORDER BY date DESC LIMIT 1)`;
  const { rows } = await getPool().query(
    `SELECT d.code, d.date::text AS date, d.amount, d.currency, p.close, p.currency AS price_currency, ${fx('GBPUSD')} AS usd, ${fx('GBPEUR')} AS eur
     FROM price_dividends d LEFT JOIN LATERAL (SELECT close, currency FROM price_closes WHERE code = d.code AND date < d.date ORDER BY date DESC LIMIT 1) p ON true
     WHERE d.code = ANY($1) ORDER BY d.code, d.date`,
    [codes]
  );
  return rows.flatMap((r) => {
    const fix = DIVIDEND_FIXES[`${r.code} ${r.date}`];
    if (fix === null) return [];
    if (fix) [r.amount, r.currency] = fix;
    const per = { GBX: 100, GBP: 1, USD: num(r.usd), EUR: num(r.eur) };
    const pounds = (v, currency) => (per[currency] ? num(v) / per[currency] : null);
    let gbp = pounds(r.amount, r.currency);
    const close = pounds(r.close, r.price_currency);
    // More than the share cost the day before: pence given as pounds.
    if (gbp !== null && close && gbp > close) gbp /= 100;
    return gbp > 0 ? [{ code: r.code, date: r.date, gbp: Number(gbp.toFixed(8)) }] : [];
  });
}

// Around each (code, day): the last close before the day and the second close on or after it (the day and the next
// trading day): [{ code, day, prev_date, prev_close, end_date, end_close }].
async function closesAround(pairs) {
  if (!pairs.length) return [];
  await ensureSchema();
  const { rows } = await getPool().query(
    `SELECT q.code, q.day::text AS day, p.date::text AS prev_date, p.close AS prev_close, e.date::text AS end_date, e.close AS end_close
     FROM unnest($1::text[], $2::date[]) AS q(code, day)
     JOIN LATERAL (SELECT date, close FROM price_closes WHERE code = q.code AND date < q.day ORDER BY date DESC LIMIT 1) p ON true
     JOIN LATERAL (SELECT date, close FROM price_closes WHERE code = q.code AND date >= q.day ORDER BY date LIMIT 1 OFFSET 1) e ON true`,
    [pairs.map((p) => p.code), pairs.map((p) => p.day)]
  );
  return rows.map((r) => ({ code: r.code, day: r.day, prev_date: r.prev_date, prev_close: num(r.prev_close), end_date: r.end_date, end_close: num(r.end_close) }));
}

// The median split-adjusted daily move of codes on each of `dates` that is a trading day: Map(date -> fraction).
async function marketDaily(codes, dates) {
  if (!codes.length || !dates.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    `WITH r AS (
       SELECT c.date, c.close * coalesce(${RATIO('c', 'p')}, 1) / p.close - 1 AS ret
       FROM price_closes c ${PREV('c')}
       WHERE c.code = ANY($1) AND c.date = ANY($2::date[]) AND p.close > 0)
     SELECT date::text AS date, percentile_cont(0.5) WITHIN GROUP (ORDER BY ret) AS med FROM r GROUP BY date`,
    [codes, dates]
  );
  return new Map(rows.map((r) => [r.date, num(r.med)]));
}

// A company leaving the market keeps its closes under its own code (ADR-049): { closes, first, last }.
async function copyCode(from, to) {
  await ensureSchema();
  await getPool().query('INSERT INTO price_splits (code, date, ratio) SELECT $2, date, ratio FROM price_splits WHERE code = $1 ON CONFLICT DO NOTHING', [from, to]);
  await getPool().query('INSERT INTO price_closes (code, date, close, volume, currency) SELECT $2, date, close, volume, currency FROM price_closes WHERE code = $1 ON CONFLICT DO NOTHING', [from, to]);
  const { rows: [r] } = await getPool().query('SELECT count(*)::int AS closes, min(date)::text AS first, max(date)::text AS last FROM price_closes WHERE code = $1', [to]);
  return r;
}

async function deleteCode(code) {
  await ensureSchema();
  await getPool().query('DELETE FROM price_closes WHERE code = $1', [code]);
  await getPool().query('DELETE FROM price_splits WHERE code = $1', [code]);
}

module.exports = { DIVIDEND_FIXES, enabled, medianTraded, copyCode, deleteCode, saveCloses, saveSplits, markDays, missingDays, gaps, markUnavailable, loggedCodes, logCode, coverage, bigMoves, fixPounds, latest, reactions, closes, volumes, series, pointCloses, splitsFor, dividendsDue, saveDividends, dividendsFor, closesAround, marketDaily };
