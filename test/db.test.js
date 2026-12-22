// Transactions (ADR-064; runs only with TEST_DATABASE_URL, a disposable database).
const { describe, it, after } = require('node:test');
const assert = require('node:assert/strict');

const { TEST_DATABASE_URL } = process.env;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;

describe('lib/db.js transaction', { skip: !TEST_DATABASE_URL }, () => {
  const { getPool, transaction } = require('../lib/db');
  after(async () => { await getPool().query('DROP TABLE IF EXISTS db_test'); await getPool().end(); });

  it('saves nothing when a step fails', async () => {
    await getPool().query('DROP TABLE IF EXISTS db_test; CREATE TABLE db_test (n int)');
    await assert.rejects(transaction(async (c) => { await c.query('INSERT INTO db_test VALUES (1)'); throw new Error('stop'); }), /stop/);
    assert.equal(await transaction(async (c) => (await c.query('SELECT 1 FROM db_test')).rowCount), 0);
  });

  it('survives the database closing the connection halfway', async () => {
    await assert.rejects(transaction(async (c) => {
      const { rows: [{ pid }] } = await c.query('SELECT pg_backend_pid() AS pid');
      await getPool().query('SELECT pg_terminate_backend($1)', [pid]);
      await new Promise((r) => setTimeout(r, 100)); // an unhandled error here would end this process
      await c.query('SELECT 1');
    }));
    assert.equal((await getPool().query('SELECT 1')).rowCount, 1);
  });
});
