// Postgres-backed storage for automatic email digest subscriptions (see
// lib/sendDigest.js and the scheduler in server.js). Unlike lib/cacheStore.js
// there is no in-memory fallback: a subscription has to survive process
// restarts and redeploys to mean anything as "automatic",
// so this feature is simply unavailable without DATABASE_URL rather than
// silently degrading to something that resets itself. `enabled` (checked by
// server.js before ever routing to /api/subscriptions or running the
// scheduler) reflects that.
const { enabled, getPool } = require('./db');
const crypto = require('crypto');

let schemaReady = null;

function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS notification_subscriptions (
        id TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        frequency_minutes INTEGER NOT NULL DEFAULT 0,
        prefs JSONB NOT NULL DEFAULT '{}'::jsonb,
        last_sent_at TIMESTAMPTZ,
        created_at TIMESTAMPTZ NOT NULL DEFAULT now()
      )
    `);
    // Added after frequency_minutes (kept around, unused, rather than
    // migrated - this is a personal-use deployment, not a multi-tenant one
    // needing a careful backfill). schedule_type replaces the old
    // paused/hourly/6h/daily/weekly picker with paused/daily/monthly/
    // immediate; send_time_utc ("HH:MM") is the GMT time of day daily/
    // monthly sends fire at - see lib/digestScheduler.js's isDue().
    schemaReady = schemaReady.then(() => getPool().query(`
      ALTER TABLE notification_subscriptions
        ADD COLUMN IF NOT EXISTS schedule_type TEXT NOT NULL DEFAULT 'daily',
        ADD COLUMN IF NOT EXISTS send_time_utc TEXT NOT NULL DEFAULT '08:00'
    `));
    // A subscription-wide keyword (unlike prefs, which are per-company/
    // per-category) - matched the same way the main report list's own
    // Keyword field is (lib/fetchReports.js's matchesKeyword), so a filing
    // mentioning it surfaces in this digest even for a company/category
    // combination the subscription hasn't otherwise selected. Empty string
    // (the default) means no keyword matching, same as today.
    schemaReady = schemaReady.then(() => getPool().query(`
      ALTER TABLE notification_subscriptions
        ADD COLUMN IF NOT EXISTS keyword TEXT NOT NULL DEFAULT ''
    `)).then(() => getPool().query(`
      ALTER TABLE notification_subscriptions ADD COLUMN IF NOT EXISTS covered_until TIMESTAMPTZ,
        ADD COLUMN IF NOT EXISTS ineligible_told JSONB NOT NULL DEFAULT '[]'::jsonb
    `));
    // A failed setup (Postgres briefly down) is tried again on the next call, not kept until restart.
    schemaReady = schemaReady.catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

function toSubscription(row) {
  return {
    id: row.id,
    email: row.email,
    scheduleType: row.schedule_type,
    sendTimeUtc: row.send_time_utc,
    prefs: row.prefs || {},
    keyword: row.keyword || '',
    lastSentAt: row.last_sent_at ? new Date(row.last_sent_at).toISOString() : null,
    // How far the last digest covered (lib/fetchReports.js coveredUntil); the next one starts there.
    coveredUntil: row.covered_until ? new Date(row.covered_until).toISOString() : null,
    // The holdings its last digest found ineligible (ADR-053), so each is reported once.
    ineligibleTold: row.ineligible_told || [],
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function listSubscriptions() {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT * FROM notification_subscriptions ORDER BY created_at ASC');
  return rows.map(toSubscription);
}

async function createSubscription({ email, scheduleType, sendTimeUtc, prefs, keyword }) {
  await ensureSchema();
  const id = crypto.randomUUID();
  const { rows } = await getPool().query(
    `INSERT INTO notification_subscriptions (id, email, schedule_type, send_time_utc, prefs, keyword)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [id, email, scheduleType || 'daily', sendTimeUtc || '08:00', JSON.stringify(prefs || {}), keyword || '']
  );
  return toSubscription(rows[0]);
}

// Email is deliberately not editable here - it's the row's identity from
// the UI's point of view (one dropdown entry per address); changing it is a
// remove-and-re-add.
async function updateSubscription(id, { scheduleType, sendTimeUtc, prefs, keyword }) {
  await ensureSchema();
  const { rows } = await getPool().query(
    `UPDATE notification_subscriptions
     SET schedule_type = $2, send_time_utc = $3, prefs = $4, keyword = $5,
       -- "As they occur" switched on after a pause: from a day ago, not from before the pause.
       covered_until = CASE WHEN $2 = 'immediate' AND schedule_type = 'paused' THEN GREATEST(covered_until, now() - interval '1 day') ELSE covered_until END
     WHERE id = $1
     RETURNING *`,
    [id, scheduleType || 'daily', sendTimeUtc || '08:00', JSON.stringify(prefs || {}), keyword || '']
  );
  return rows.length ? toSubscription(rows[0]) : null;
}

async function markSent(id, sentAt, coveredUntil = null, ineligibleTold = null) {
  await ensureSchema();
  await getPool().query('UPDATE notification_subscriptions SET last_sent_at = $2, covered_until = COALESCE($3, covered_until), ineligible_told = COALESCE($4, ineligible_told) WHERE id = $1', [id, sentAt, coveredUntil, ineligibleTold && JSON.stringify(ineligibleTold)]);
}

async function markCovered(id, coveredUntil) {
  await ensureSchema();
  await getPool().query('UPDATE notification_subscriptions SET covered_until = $2 WHERE id = $1', [id, coveredUntil]);
}

async function deleteSubscription(id) {
  await ensureSchema();
  await getPool().query('DELETE FROM notification_subscriptions WHERE id = $1', [id]);
}

module.exports = { enabled, listSubscriptions, createSubscription, updateSubscription, markSent, markCovered, deleteSubscription };
