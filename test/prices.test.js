const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { eodhdCode, tradingDay, missingWeekdays, update, status } = require('../lib/prices');

describe('eodhdCode', () => {
  it('drops a trailing dot and turns share-class dots into dashes', () => {
    assert.equal(eodhdCode('JD.'), 'JD');
    assert.equal(eodhdCode('bt.a'), 'BT-A');
    assert.equal(eodhdCode('MRCH'), 'MRCH');
  });
});

describe('tradingDay', () => {
  it('uses the UK date, and the next day from the 16:30 close', () => {
    assert.equal(tradingDay('2026-12-21T07:00:00Z'), '2026-12-21'); // winter: UK = UTC
    assert.equal(tradingDay('2026-12-21T16:29:00Z'), '2026-12-21');
    assert.equal(tradingDay('2026-12-21T16:30:00Z'), '2026-12-22');
    assert.equal(tradingDay('2026-06-22T15:45:00Z'), '2026-06-23'); // summer: 16:45 UK
    assert.equal(tradingDay('2026-06-21T23:30:00Z'), '2026-06-22'); // 00:30 UK next day
    assert.equal(tradingDay('nonsense'), null);
  });
});

describe('missingWeekdays', () => {
  it('lists weekdays after the last stored day up to yesterday, newest five only', () => {
    const tue = new Date('2026-12-22T08:00:00Z');
    assert.deepEqual(missingWeekdays('2026-12-21', tue), []);
    assert.deepEqual(missingWeekdays('2026-12-18', tue), ['2026-12-21']); // skips the weekend
    assert.deepEqual(missingWeekdays('2026-11-01', tue), ['2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-21']);
  });
});

function fakes({ latest, have = [] }) {
  const saved = [];
  const asked = [];
  const store = {
    latestDate: async () => latest,
    codesWithRows: async (codes) => new Set(codes.filter((c) => have.includes(c))),
    saveCloses: async (rows) => { saved.push(...rows); return rows.length; },
  };
  const get = async (path, calls) => {
    asked.push(path);
    calls.n += path.startsWith('eod-bulk-last-day/') ? 100 : 1;
    if (path === 'exchange-symbol-list/LSE') {
      return [{ Code: 'MRCH', Currency: 'GBX', Type: 'Common Stock' }, { Code: 'CPG', Currency: 'USD', Type: 'Common Stock' }, { Code: 'XYZ', Currency: 'GBX', Type: 'ETF' }];
    }
    if (path.startsWith('eod-bulk-last-day/LSE?date=')) {
      return [{ code: 'MRCH', date: path.slice(-10), close: 683, volume: 1 }, { code: 'OTHER', date: path.slice(-10), close: 5 }, { code: 'CPG', date: path.slice(-10), close: 0 }];
    }
    if (path.startsWith('eod/CPG.LSE')) return [{ date: '2026-12-18', close: 36.1, volume: 9 }];
    throw new Error(`unexpected ${path}`);
  };
  return { saved, asked, store, get };
}

describe('update', () => {
  const now = new Date('2026-12-22T08:00:00Z');

  it('makes no calls when up to date', async () => {
    const f = fakes({ latest: '2026-12-21', have: ['MRCH'] });
    const run = await update({ codes: ['MRCH'], now, get: f.get, store: f.store });
    assert.equal(run.calls, 0);
    assert.equal(run.upToDate, true);
    assert.deepEqual(f.asked, []);
  });

  it('fetches missing days for watched codes only, backfills new ones, skips unlisted ones', async () => {
    const f = fakes({ latest: '2026-12-18', have: ['MRCH'] });
    const run = await update({ codes: ['MRCH', 'CPG', 'PAC', 'XYZ'], now, get: f.get, store: f.store });
    assert.deepEqual(f.asked.sort(), ['eod-bulk-last-day/LSE?date=2026-12-21', 'eod/CPG.LSE?from=2021-12-22', 'eod/XYZ.LSE?from=2021-12-22', 'exchange-symbol-list/LSE'].sort());
    assert.ok(run.errors.some((e) => e.startsWith('XYZ:')));
    assert.equal(run.calls, 103);
    assert.deepEqual(run.notListed, ['PAC']);
    assert.deepEqual(run.unusual, ['XYZ (ETF)']);
    assert.deepEqual(f.saved, [
      { code: 'MRCH', date: '2026-12-21', close: 683, volume: 1, currency: 'GBX' },
      { code: 'CPG', date: '2026-12-18', close: 36.1, volume: 9, currency: 'USD' },
    ]);
    assert.equal(status.last, run);
    // The same day isn't fetched again by this process (a bank holiday stays empty).
    const again = await update({ codes: ['MRCH'], now, get: f.get, store: f.store });
    assert.equal(again.calls, 0);
  });
});
