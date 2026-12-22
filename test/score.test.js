// The screener's combined score (ADR-051).
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { scoreCompanies } = require('../score');

const row = (lei, value, growth, momentum, accruals, eligible = true) => ({ lei, eligible, ranks: { value, growth, momentum, accruals } });
const order = (rows, weights) => [...scoreCompanies(rows, weights)].map(([lei, { score, place }]) => `${place} ${lei} ${score}`);

describe('score.js', () => {
  it('orders eligible companies by their average rank, 100 for the best and 0 for the last', () => {
    assert.deepEqual(order([row('A', 10, 10, 10, 10), row('B', 90, 90, 90, 90), row('C', 50, 50, 50, 50), row('D', 99, 99, 99, 99, false)]), ['1 B 100', '2 C 50', '3 A 0']);
    assert.deepEqual(order([row('A', 10, 10, 10, 10)]), ['1 A 100']);
    assert.deepEqual(order([]), []);
  });
  it('gives none to a company missing a rank, unless that factor has no weight', () => {
    const rows = [row('A', undefined, 90, 90, 90), row('B', 20, 20, 20, 20)];
    assert.deepEqual(order(rows), ['1 B 100']);
    assert.deepEqual(order(rows, { value: 0 }), ['1 A 100', '2 B 0']);
    assert.deepEqual(order(rows, { value: 0, growth: 0, momentum: 0, accruals: 0 }), []);
  });
  it('averages the other three where there is no accruals rank, as for a bank (ADR-060)', () => {
    const rows = [row('BANK', 60, 60, 60, undefined), row('A', 60, 60, 60, 90), row('B', 60, 60, 60, 20)];
    assert.deepEqual(order(rows), ['1 A 100', '2 BANK 50', '3 B 0']);
    assert.deepEqual(order(rows, { value: 0, growth: 0, momentum: 0 }), ['1 A 100', '2 B 0'], 'nothing to score it on');
  });
  it('weighs the factors, and settles ties the same way whatever order the rows come in', () => {
    const rows = [row('A', 90, 10, 50, 50), row('B', 50, 50, 50, 50), row('C', 10, 90, 50, 50)];
    assert.deepEqual(order(rows).map((x) => x[2]), ['B', 'A', 'C'], 'the one with no very weak rank, then by LEI');
    assert.deepEqual(order([...rows].reverse()), order(rows));
    assert.deepEqual(order(rows, { value: 2 }).map((x) => x[2]), ['A', 'B', 'C']);
  });
});
