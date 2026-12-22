// The screener's combined score (ADR-051). The page loads this file and the server requires it, so both give the same order.
const SCORED = ['growth', 'value', 'momentum', 'accruals'];

// rows: /api/factors rows. weights: { value: 1, ... }, relative to each other; 0 leaves a factor out.
// Returns Map(lei -> { score, place }) for every eligible row with all the weighted ranks but accruals, which Financials and
// Real Estate don't have: theirs is the average of the others (ADR-060). Any other missing one is never taken as average. place 1 is the best; score runs from 100 down to 0 by place.
function scoreCompanies(rows, weights = {}) {
  const used = SCORED.map((f) => [f, weights[f] ?? 1]).filter(([, w]) => w > 0);
  const list = rows.flatMap((r) => {
    const got = used.filter(([f]) => r.ranks[f] != null);
    if (!r.eligible || !got.length || used.some(([f]) => f !== 'accruals' && r.ranks[f] == null)) return [];
    const total = got.reduce((n, [, w]) => n + w, 0);
    return [{ lei: r.lei, average: got.reduce((n, [f, w]) => n + w * r.ranks[f], 0) / total, lowest: Math.min(...got.map(([f]) => r.ranks[f])) }];
  });
  // Equal averages: the one without a very weak factor first, then by LEI, so the order never changes by chance.
  list.sort((a, b) => b.average - a.average || b.lowest - a.lowest || (a.lei < b.lei ? -1 : 1));
  return new Map(list.map(({ lei }, i) => [lei, { score: list.length === 1 ? 100 : Math.round((1 - i / (list.length - 1)) * 100), place: i + 1 }]));
}

if (typeof module !== 'undefined') module.exports = { SCORED, scoreCompanies };
