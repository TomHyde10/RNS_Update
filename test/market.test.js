// Betas, returns and group averages (ADR-038).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { splitAdjusted, volumeTable, align, yearsBefore, returnOver, beta, average, load } = require('../lib/market');
const { load: loadFactors } = require('../lib/factors');
const { addDays, weekdays } = require('../lib/prices');

// 120 weeks of weekdays ending on a Friday; the index's weekly move varies.
const DATES = weekdays(addDays('2026-12-18', -7 * 120 + 3), '2026-12-18');
const week = (i) => Math.floor(i / 5);
const move = (w) => 0.02 * Math.sin(w * 1.7) + 0.001 * (w % 3);
// A close that steps once a week by `times` the index's move.
const stepped = (times, dates = DATES) => {
  let v = 100;
  return { dates, closes: dates.map((d, i) => { if (i % 5 === 0) v *= 1 + times * move(week(i)); return v; }) };
};
const index = stepped(1);
const pick = (s, keep) => { const at = s.dates.map((d, i) => i).filter((i) => keep(s.dates[i], i)); return { dates: at.map((i) => s.dates[i]), closes: at.map((i) => s.closes[i]) }; };

describe('lib/market.js beta', () => {
  it('is 1 for the index against itself and 2 for twice its moves', () => {
    assert.deepEqual(beta(index, index), { raw: 1, adjusted: 1, explained: 1, weeks: 104 });
    assert.deepEqual(beta(stepped(2), index), { raw: 2, adjusted: 1.67, explained: 1, weeks: 104 });
  });

  it('drops the week with no closes and the one after it, and needs 52 weeks', () => {
    const gap = pick(stepped(2), (d, i) => week(i) !== 80);
    assert.equal(beta(gap, index).weeks, 102);
    assert.equal(beta(gap, index).raw, 2);
    assert.equal(beta(pick(index, (d, i) => week(i) >= 120 - 53), index).weeks, 52);
    assert.equal(beta(pick(index, (d, i) => week(i) >= 120 - 52), index), null);
    assert.equal(beta(index, null), null);
  });

  it('leaves out an unfinished week', () => {
    const more = { dates: [...index.dates, '2026-12-21'], closes: [...index.closes, 1] }; // a Monday crash
    assert.equal(beta(more, more).raw, 1);
    assert.deepEqual(beta(more, index), beta(index, index));
  });

  it('is unchanged by a split inside the window once adjusted', () => {
    const day = DATES[500];
    const printed = { dates: DATES, closes: index.closes.map((v, i) => (DATES[i] >= day ? v / 10 : v)) };
    assert.notEqual(beta(printed, index).raw, 1);
    assert.equal(beta(splitAdjusted(printed, [{ date: day, ratio: 10 }]), index).raw, 1);
  });
});

describe('lib/market.js returns and averages', () => {
  it('measures from the last close on or before the day, blank when not listed then', () => {
    const s = { dates: ['2021-12-17', '2025-12-19', '2026-12-21'], closes: [50, 80, 100] };
    assert.equal(returnOver(s, 1, '2026-12-21'), 0.25); // 21 Dec 2025 was a Sunday
    assert.equal(returnOver(s, 5, '2026-12-21'), 1);
    assert.equal(returnOver({ dates: s.dates.slice(1), closes: [80, 100] }, 5, '2026-12-21'), null);
    assert.equal(yearsBefore('2028-02-29', 1), '2027-02-28');
    assert.deepEqual(align(s, ['2021-12-16', '2022-01-01']), [null, 50]);
  });

  it('weights equally, resets each month, and lets a new listing in at the next month', () => {
    const a = { dates: ['2026-01-30', '2026-02-02', '2026-02-27', '2026-03-31'], closes: [10, 10, 20, 20] };
    const b = { dates: ['2026-01-30', '2026-02-02', '2026-02-27', '2026-03-31'], closes: [10, 10, 10, 20] };
    const late = { dates: ['2026-02-27', '2026-03-31'], closes: [5, 10] }; // listed in February: joins in March
    assert.deepEqual(average([a, b, late]).closes, [100, 100, 150, 250]); // +50%; then (0 + 100 + 100)/3 = +66.7%
  });

  it('load() keeps trusts together, and works without the index or a price', async () => {
    const closes = new Map([['A', index], ['B', stepped(2)], ['T', index], ['I', index]]);
    const priceStore = { enabled: true, splitsFor: async () => [], series: async (codes) => new Map(codes.filter((c) => closes.has(c)).map((c) => [c, closes.get(c)])) };
    const companies = [{ lei: 'a', code: 'A', kind: 'company', sector: 'Energy' }, { lei: 'b', code: 'B', kind: 'company', sector: 'Energy' }, { lei: 't', code: 'T', kind: 'trust', sector: 'Financials' }, { lei: 'n', code: 'NONE', kind: 'company', sector: 'Energy' }];
    const now = new Date('2026-12-21T08:00:00Z');
    const { byLei, averages } = await load(companies, { priceStore, indexCode: 'I', now });
    assert.equal(byLei.get('b').beta.raw, 2);
    assert.equal(byLei.get('t').beta.raw, 1);
    assert.equal(byLei.get('t').return_5y, null);
    assert.equal(byLei.has('n'), false);
    assert.deepEqual([...averages.keys()], ['Energy'], 'no average of one');
    closes.delete('I');
    assert.equal((await load(companies, { priceStore, indexCode: 'I', now })).byLei.get('b').beta, null);
  });
});

it('factors: a trust gets no ranks and does not change a company\'s', async () => {
  const close = { A: 110, B: 120, T: 150 };
  const asked = [];
  const priceStore = {
    enabled: true, splitsFor: async () => [], dividendsFor: async () => [], medianTraded: async () => new Map(), closesAround: async () => [], marketDaily: async () => new Map(),
    pointCloses: async (codes, dates) => { asked.push(...codes); return codes.filter((c) => close[c]).flatMap((code) => dates.map((d) => ({ code, asked: d, date: d, close: d > '2026-12-01' ? close[code] : 100, currency: 'GBX' }))); },
  };
  const run = (companies) => loadFactors(companies, { priceStore, statementsStore: { enabled: false }, tradingDay: () => null, now: new Date('2026-12-18T12:00:00Z') });
  const companies = [{ lei: 'a', code: 'A', kind: 'company' }, { lei: 'b', code: 'B', kind: 'company' }];
  const rows = await run([{ lei: 't', code: 'T', kind: 'trust' }, ...companies]);
  assert.deepEqual(rows[0].ranks, {});
  assert.deepEqual(rows.slice(1), await run(companies));
  assert.equal(asked.includes('T'), false);
});

it('volume: the latest day against the days before it, in pounds, with no average until enough days are stored', () => {
  const day = (shares, i) => ({ date: `day ${i}`, shares, value: shares * 200, currency: 'GBX' });
  assert.deepEqual(volumeTable([500, ...Array(5).fill(1000), ...Array(25).fill(400)].map(day)), {
    date: 'day 0', currency: 'GBP', shares: 500, value: 1000,
    averages: [{ days: 5, shares: 1000, value: 2000, percent: 50 }, { days: 30, shares: 500, value: 1000, percent: 100 }, { days: 90, shares: null, value: null, percent: null }],
  });
  assert.equal(volumeTable(Array(6).fill(0).map(day)).averages[0].percent, null, 'nothing traded');
  assert.equal(volumeTable([]), null);
});
