// The one Postgres pool every lib/*Store.js module shares, so the app holds
// one set of connections rather than one per store. Off without DATABASE_URL.
const { Pool } = require('pg');

const enabled = Boolean(process.env.DATABASE_URL);
let pool = null;

// The server's certificate is verified by default. DATABASE_SSL_CA (the
// provider's CA certificate as PEM text - env var or secret file, see
// lib/secretFiles.js) trusts a CA that isn't in Node's default store.
// DATABASE_SSL_VERIFY=false is the last-resort opt-out: still encrypted, but
// anyone able to intercept the connection could impersonate the database.
// An `sslmode` in DATABASE_URL itself overrides all of this, since pg applies
// connection string params last.
function sslOptions() {
  if (process.env.DATABASE_SSL_VERIFY === 'false') return { rejectUnauthorized: false };
  const ca = process.env.DATABASE_SSL_CA;
  // A PEM pasted into a single-line env var usually carries literal "\n"s.
  return ca ? { ca: ca.replace(/\\n/g, '\n') } : { rejectUnauthorized: true };
}

function getPool() {
  if (!pool) {
    pool = new Pool({ connectionString: process.env.DATABASE_URL, ssl: sslOptions() });
    // An idle connection dropped by the database (restart, maintenance) is
    // emitted here; with no listener Node treats it as fatal and the whole
    // app exits. The pool replaces the connection on next use.
    pool.on('error', (err) => console.error('Postgres idle connection error:', err.message || err));
    // The same while a transaction holds the connection: its own query fails and reports it.
    pool.on('connect', (client) => client.on('error', (err) => console.error('Postgres connection lost:', err.message || err)));
  }
  return pool;
}

// Runs fn(client) in one transaction: all of its changes are saved, or none.
async function transaction(fn) {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {}); // the first error is the one to report
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { enabled, getPool, transaction };
