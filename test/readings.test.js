// Two blind readings held against each other (ADR-069), on real reports.
const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { compareReadings, versions, agrees, settle } = require('../lib/readings');

const reports = JSON.parse(require('zlib').gunzipSync(fs.readFileSync(path.join(__dirname, '..', 'data', 'statements.json.gz'))));
const tesco = reports.find((r) => r.lei === '2138002P5RNKC5W2JZ46' && r.period_end === '2025-02-22');
const line = (r, statement, concept) => r.statements[statement].lines.find((l) => l.concept === `ifrs-full:${concept}`);
const second = (change) => { const r = structuredClone(tesco); change(r); return r; };
const seen = (r) => { const { whole, rows } = compareReadings(tesco, r); return [whole, rows.map((x) => x.statement)]; };

describe('lib/readings.js', () => {
  it('finds nothing in other wording, blanks for noughts, columns in another order or headings left out', () => {
    assert.deepEqual(seen(tesco), [[], []]);
    assert.deepEqual(seen(second((r) => {
      for (const s of Object.values(r.statements)) {
        s.lines = s.lines.filter((l) => l.kind !== 'heading');
        // Last year first, each year's columns in their printed order.
        const order = s.columns.map((c, i) => i).sort((i, j) => s.columns[i].period_end.localeCompare(s.columns[j].period_end) || i - j);
        s.columns = order.map((i) => s.columns[i]);
        for (const l of s.lines) {
          l.label = l.label.toUpperCase();
          l.values = order.map((i) => l.values[i] || (l.values[i] === 0 ? null : 0));
          if (l.per_share) l.per_share.values = order.map((i) => l.per_share.values[i]);
        }
      }
    })), [[], []]);
  });

  it('finds a sign, a figure, a missing row, a tag the scores go by, and what is wrong as a whole', () => {
    assert.deepEqual(seen(second((r) => { line(r, 'income', 'ProfitLoss').values[0] *= -1; })), [[], ['income']]);
    assert.deepEqual(seen(second((r) => { line(r, 'balance', 'Equity').values[1] += 1; })), [[], ['balance']]);
    assert.deepEqual(seen(second((r) => { r.statements.income.lines = r.statements.income.lines.filter((l) => l.concept !== 'ifrs-full:Revenue'); })), [[], ['income']]);
    assert.deepEqual(seen(second((r) => { line(r, 'income', 'Revenue').concept = 'ifrs-full:OtherRevenue'; })), [[], ['income']]);
    assert.deepEqual(seen(second((r) => { line(r, 'income', 'ProfitLossFromOperatingActivities').concept = 'x:Other'; })), [[], ['income']], 'EBIT, through what the scores take');
    assert.deepEqual(seen(second((r) => { line(r, 'income', 'IncomeTaxExpenseContinuingOperations').concept = 'x:Tax'; })), [[], []], 'nothing goes by it');
    assert.deepEqual(seen(second((r) => { r.scale = 1000; r.currency = 'USD'; for (const l of r.statements.income.lines) if (l.per_share) l.per_share.values = l.values; r.statements.balance.columns.pop(); delete r.statements.cashflow; }))[0], ['currency', 'scale', 'earnings per share unit', 'balance columns', 'cashflow missing']);
  });

  it('a third reading settles what it shares with one of the two, and nothing else', () => {
    const wrong = second((r) => {
      line(r, 'income', 'ProfitLoss').values[0] *= -1;
      line(r, 'balance', 'Equity').concept = 'ifrs-full:NetAssetsLiabilities';
      r.statements.income.lines = r.statements.income.lines.filter((l) => l.concept !== 'ifrs-full:Revenue');
    });
    for (const [one, two] of [[tesco, wrong], [wrong, tesco]]) {
      const { rows } = compareReadings(one, two);
      assert.equal(rows.length, 3);
      const right = new Map(rows.map((r) => [r.id, versions(r)[one === tesco ? 0 : 1]]));
      assert.ok(rows.every((r) => agrees(r, right.get(r.id))));
      const settled = compareReadings(tesco, settle(one, two, right));
      assert.deepEqual([settled.whole, settled.rows], [[], []]);
      const r = rows.find((x) => x.a && x.b && !x.tags);
      assert.equal(agrees(r, { ...right.get(r.id), values: right.get(r.id).values.map(() => 12345) }), false);
      const tag = rows.find((x) => x.tags);
      assert.equal(agrees(tag, { ...right.get(tag.id), concept: 'x:Neither' }), false);
    }
  });
});
