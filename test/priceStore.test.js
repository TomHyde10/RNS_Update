// The closing-price store (ADR-034/035), against a real database (TEST_DATABASE_URL only). Dates are in January
// 2001 so they can't meet real closes.
const { it, after } = require('node:test');
const assert = require('node:assert/strict');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
const skip = !TEST_DATABASE_URL;

const CODE = 'ZZPRICETEST.LSE';
const store = require('../lib/priceStore');
const pool = () => require('../lib/db').getPool();

after(async () => {
  if (skip) return;
  await pool().query("DELETE FROM price_closes WHERE code = $1 OR (code IN ('GBPUSD.FOREX', 'FTAS.INDX') AND date < '2002-01-01')", [CODE]);
  for (const t of ['price_closes', 'price_codes', 'price_unavailable']) await pool().query(`DELETE FROM ${t} WHERE code LIKE 'ZZGAP%'`);
  await pool().query('DELETE FROM price_splits WHERE code = $1', [CODE]);
  await pool().query("DELETE FROM price_days WHERE date BETWEEN '2001-01-01' AND '2001-01-31'");
  await pool().end();
});

const close = (date, value) => ({ code: CODE, date, close: value, volume: 1000, currency: 'GBX' });

it('adjusts the move on a split day, and a recorded split stops the split check', { skip }, async () => {
  await store.saveCloses([close('2001-01-08', 680), close('2001-01-09', 345)]);
  assert.deepEqual(await store.bigMoves([CODE], ['2001-01-09'], 20), [{ code: CODE, date: '2001-01-09' }]);
  await store.saveSplits([{ code: CODE, date: '2001-01-09', ratio: 2 }]); // 2-for-1
  assert.deepEqual(await store.bigMoves([CODE], ['2001-01-09'], 20), []);
  const rows = await store.closes([CODE], '2001-01-08', '2001-01-09', 10);
  assert.deepEqual(rows.map((r) => [r.date, r.close, r.change_p]), [['2001-01-08', 680, null], ['2001-01-09', 345, 1.47]]);
});

it('lists empty weekdays but not ones already answered for (a bank holiday); exchange rates and the index don\'t count', { skip }, async () => {
  await store.saveCloses([close('2001-01-10', 350), close('2001-01-12', 352), close('2001-01-16', 360)]);
  await store.saveCloses(['GBPUSD.FOREX', 'FTAS.INDX'].map((code) => ({ code, date: '2001-01-11', close: 1.48, currency: '' })));
  assert.deepEqual(await store.missingDays('2001-01-08', '2001-01-16'), ['2001-01-11', '2001-01-15']);
  await store.markDays(['2001-01-15']);
  assert.deepEqual(await store.missingDays('2001-01-08', '2001-01-16'), ['2001-01-11']);
});

it('reads a weekend filing against the next trading day, moved from the close before', { skip }, async () => {
  const found = await store.reactions([{ code: CODE, day: '2001-01-13' }]); // a Saturday; Monday the 15th was a holiday
  assert.deepEqual(found.get(`${CODE}|2001-01-13`), { date: '2001-01-16', close: 360, change_p: 2.27, currency: 'GBX' });
  assert.deepEqual((await store.latest([CODE])).get(CODE).date, '2001-01-16');
});

it('reads a code\'s closes as one series, oldest first', { skip }, async () => {
  const s = (await store.series([CODE], '2001-01-09')).get(CODE);
  assert.deepEqual(s, { dates: ['2001-01-09', '2001-01-10', '2001-01-12', '2001-01-16'], closes: [345, 350, 352, 360] });
});

it('reads volumes newest first, on the latest share count, with the value as traded', { skip }, async () => {
  const rows = (await store.volumes(CODE, 10)).map((r) => [r.date, Math.round(r.shares), r.value]);
  assert.deepEqual([rows[0], rows.at(-2), rows.at(-1)], [['2001-01-16', 1000, 360000], ['2001-01-09', 1000, 345000], ['2001-01-08', 2000, 680000]]);
  assert.equal((await store.volumes(CODE, 2)).length, 2);
});

it('finds the dates single codes lack, from their first close, on days the market traded (ADR-040)', { skip }, async () => {
  const save = async (code, dates) => {
    await store.saveCloses(dates.map((date) => ({ code, date, close: 10, currency: 'GBX' })));
    await store.logCode({ code, from: '2001-01-01', rows: dates.length });
  };
  await save('ZZGAPA', ['2001-01-22', '2001-01-23', '2001-01-24', '2001-01-26']); // the 25th was a holiday
  await save('ZZGAPB', ['2001-01-22', '2001-01-26']);
  await save('ZZGAPC', ['2001-01-24', '2001-01-26', '2001-01-27']); // listed on the 24th; the 27th is a Saturday
  await store.saveCloses([{ code: 'ZZGAPD', date: '2001-01-22', close: 1, currency: '' }]); // history never fetched: left out
  const codes = ['ZZGAPA', 'ZZGAPB', 'ZZGAPC', 'ZZGAPD'];
  const read = async () => (await store.gaps(codes, '2001-01-01', '2001-01-31')).map((r) => [r.code, r.first, r.expected, r.stored, r.unavailable, r.missing, r.currency]);
  assert.deepEqual(await read(), [
    ['ZZGAPA', '2001-01-22', 4, 4, 0, [], 'GBX'],
    ['ZZGAPB', '2001-01-22', 4, 2, 0, ['2001-01-23', '2001-01-24'], 'GBX'],
    ['ZZGAPC', '2001-01-24', 2, 2, 0, [], 'GBX'],
  ]);
  await store.markUnavailable('ZZGAPB', ['2001-01-23']);
  assert.deepEqual((await read())[1], ['ZZGAPB', '2001-01-22', 4, 2, 1, ['2001-01-24'], 'GBX']);
});
