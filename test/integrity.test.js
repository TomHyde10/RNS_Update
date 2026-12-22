// The Data integrity report (ADR-040): what counts as missing.
const { it } = require('node:test');
const assert = require('node:assert/strict');
const { filingsReport, pricesReport } = require('../lib/integrity');

it('lists companies whose filings are missing, incomplete, failed or old, and why', () => {
  const now = Date.parse('2026-12-22T10:00:00Z');
  const days = (n) => now - n * 86400000;
  const states = new Map([
    ['OK', { size: 1e9, fetchedAt: days(3) }], ['SHALLOW', { size: 1, fetchedAt: days(0) }],
    ['FAILED', { size: 1e9, fetchedAt: days(1) }], ['OLD', { size: 1e9, fetchedAt: days(5) }],
  ]);
  const r = filingsReport(['OK', 'NEW', 'SHALLOW', 'FAILED', 'OLD'].map((lei) => ({ lei, name: lei })), states, new Set(['FAILED']), now);
  assert.deepEqual(r.missing.map((c) => [c.lei, c.reason]), [
    ['NEW', 'never fetched'], ['SHALLOW', 'history not complete'], ['FAILED', 'last refresh failed'], ['OLD', 'not refreshed for over 4 days'],
  ]);
  assert.equal(r.refreshed, '2026-12-22T10:00:00.000Z');
});

it('counts empty days for every listed code, rounds the percentage down, and prices the request', () => {
  const row = (code, first, stored, missing, unavailable = 0) => ({ code, first, stored, missing, unavailable, expected: stored + missing.length + unavailable });
  const r = pricesReport({
    rows: [row('A', '2022-01-03', 1000, []), row('B', '2022-01-03', 997, ['2023-05-02'], 1), row('C', '2026-12-22', 1, [])],
    emptyDays: ['2026-12-21'],
    unfetched: ['D', 'PAC'], notListed: ['PAC'], noData: ['E'],
    names: new Map([['A', 'Alpha'], ['B', 'Beta'], ['PAC', 'Pacific']]),
  });
  assert.deepEqual([r.stored, r.expected, r.unavailable, r.missing, r.pct], [1998, 2002, 1, 3, 99.8]);
  assert.deepEqual(r.gaps, [
    { name: 'Beta', code: 'B', missing: 2, from: '2023-05-02', to: '2026-12-21' },
    { name: 'Alpha', code: 'A', missing: 1, from: '2026-12-21', to: '2026-12-21' },
  ]);
  assert.deepEqual([r.unfetched, r.notListed, r.noData], [['D'], ['Pacific'], ['E']]);
  assert.equal(r.calls, 7); // the list, B's gap, D's history and splits, the empty day at one call each for 3 codes
  const full = pricesReport({ rows: [row('A', '2022-01-03', 10, [])], emptyDays: [], unfetched: [], noData: [], names: new Map() });
  assert.deepEqual([full.pct, full.calls, full.missing], [100, 0, 0]);
});
