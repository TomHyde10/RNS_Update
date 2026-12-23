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
  await pool().query("DELETE FROM price_closes WHERE code = $1 OR (code IN ('GBPUSD.FOREX', 'FTAL.INDX') AND date < '2002-01-01')", [CODE]);
  for (const t of ['price_closes', 'price_codes', 'price_unavailable']) await pool().query(`DELETE FROM ${t} WHERE code LIKE 'ZZGAP%'`);
  for (const t of ['price_splits', 'price_dividends', 'price_dividend_codes']) await pool().query(`DELETE FROM ${t} WHERE code = $1`, [CODE]);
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

it('gives dividends in pounds at the ex-date’s rate, puts pence given as pounds right, and asks again only when due', { skip }, async () => {
  await store.saveCloses([close('2001-01-02', 200), { code: 'GBPUSD.FOREX', date: '2001-01-02', close: 1.5, currency: '' }, { code: 'GBPUSD.FOREX', date: '2001-01-20', close: 2, currency: '' }]);
  const soon = new Date(Date.now() - 60000);
  assert.deepEqual(await store.dividendsDue([CODE], soon), [CODE]);
  await store.saveDividends(CODE, [{ date: '2001-01-03', amount: 3, currency: 'USD' }]);
  await store.saveDividends(CODE, [{ date: '2001-01-03', amount: 0.3, currency: 'USD' }, { date: '2001-01-04', amount: 4, currency: 'GBX' }, { date: '2001-01-05', amount: 5, currency: 'GBP' }, { date: '2001-01-06', amount: 5, currency: 'JPY' }]);
  await store.saveDividends(CODE, []);
  assert.deepEqual(await store.dividendsFor([CODE]), [{ code: CODE, date: '2001-01-03', gbp: 0.2 }, { code: CODE, date: '2001-01-04', gbp: 0.04 }, { code: CODE, date: '2001-01-05', gbp: 0.05 }]);
  assert.deepEqual(await store.dividendsDue([CODE], soon), []);
  await pool().query("DELETE FROM price_closes WHERE code IN ($1, 'GBPUSD.FOREX') AND date IN ('2001-01-02', '2001-01-20')", [CODE]);
});

it('uses the announced dividend where EODHD’s is wrong, however often it is fetched', { skip }, async () => {
  const codes = ['BLND', 'INVP', 'LRE'];
  try {
    await store.saveCloses([{ code: 'GBPUSD.FOREX', date: '2026-11-12', close: 1.25, currency: '' }]);
    const row = (date, amount) => ({ date, amount, currency: 'GBX' });
    await store.saveDividends('BLND', [row('2025-12-04', 12.32), row('2026-12-03', 1.66)]);
    await store.saveDividends('INVP', [row('2026-12-03', 18.5), row('2026-12-10', 18.5)]);
    await store.saveDividends('LRE', [row('2026-11-12', 75)]);
    assert.deepEqual((await store.dividendsFor(codes)).map((d) => [d.code, d.date, d.gbp]),
      [['BLND', '2025-12-04', 0.1232], ['BLND', '2026-12-03', 0.1288], ['INVP', '2026-12-10', 0.185], ['LRE', '2026-11-12', 0.6]]);
  } finally {
    await pool().query('DELETE FROM price_dividends WHERE code = ANY($1)', [codes]);
    await pool().query('DELETE FROM price_dividend_codes WHERE code = ANY($1)', [codes]);
    await pool().query("DELETE FROM price_closes WHERE code = 'GBPUSD.FOREX' AND date = '2026-11-12'");
  }
});

it('puts closes given in pounds back into pence, and leaves splits and other currencies alone', { skip }, async () => {
  const put = (code, currency, ...values) => values.map((v, i) => ({ code, date: `2001-01-${String(i + 10)}`, close: v, volume: 1, currency }));
  await store.saveCloses([
    ...put('ZZGAPP1', 'GBX', 77, 0.768, 0.75, 76, 75), // a spell that ended
    ...put('ZZGAPP2', 'GBX', 500, 510, 5.05), // still going
    ...put('ZZGAPP3', 'GBX', 500, 5), // a 100-for-1 split
    ...put('ZZGAPP4', 'USD', 500, 5),
    ...put('ZZGAPP5', 'GBX', 5, 500, 5), // a jump that came back
    ...put('ZZGAPP6', 'GBX', 500, 20), // a real fall
  ]);
  await store.saveSplits([{ code: 'ZZGAPP3', date: '2001-01-11', ratio: 100 }]);
  assert.equal(await store.fixPounds(), 3);
  const now = async (code) => (await store.closes([code], '2001-01-10', '2001-01-14', 9)).map((r) => r.close);
  assert.deepEqual(await now('ZZGAPP1'), [77, 76.8, 75, 76, 75]);
  assert.deepEqual(await now('ZZGAPP2'), [500, 510, 505]);
  for (const [code, values] of [['ZZGAPP3', [500, 5]], ['ZZGAPP4', [500, 5]], ['ZZGAPP5', [5, 500, 5]], ['ZZGAPP6', [500, 20]]]) assert.deepEqual(await now(code), values, code);
  assert.equal(await store.fixPounds(), 0, 'nothing left to correct');
  await store.saveCloses([{ code: 'ZZGAPP2', date: '2001-01-15', close: 5.1, volume: 1, currency: 'GBX' }]);
  assert.equal(await store.fixPounds(), 1, 'the next day of a spell');
  await pool().query("DELETE FROM price_splits WHERE code = 'ZZGAPP3'");
  await pool().query("DELETE FROM price_closes WHERE code LIKE 'ZZGAPP%'");
});

it('lists empty weekdays but not ones already answered for (a bank holiday); exchange rates and the index don\'t count', { skip }, async () => {
  await store.saveCloses([close('2001-01-10', 350), close('2001-01-12', 352), close('2001-01-16', 360)]);
  await store.saveCloses(['GBPUSD.FOREX', 'FTAL.INDX'].map((code) => ({ code, date: '2001-01-11', close: 1.48, currency: '' })));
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
