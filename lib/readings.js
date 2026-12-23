// Two blind readings of one report held against each other (ADR-070). Pure: lib/statementsStore.js keeps them.
const { WANTED } = require('./valuation');
const { CONCEPTS, reportsOf } = require('./factors');

const STATEMENTS = ['income', 'balance', 'cashflow'];
const TAGS = new Set(Object.values(CONCEPTS));
const SCORED = new RegExp(WANTED, 'i');
// Whether the scores can use a line.
const scored = (l) => TAGS.has(l.concept) || SCORED.test(`${l.concept || ''} ${l.label || ''}`);

const same = (a, b) => Math.abs((a || 0) - (b || 0)) < 1e-6; // a blank, a dash and a nought are one
const words = (s) => new Set((String(s || '').toLowerCase().match(/\p{L}{3,}/gu) || []).map((w) => w.slice(0, 5)));
// What a line's earnings per share are printed in: its currency and unit (0.01 for pence).
function unitOf(l) {
  const c = l.per_share ? l.values.findIndex((v) => v) : -1;
  return c < 0 ? null : `${l.per_share.currency} ${Number((l.per_share.values[c] / l.values[c]).toPrecision(3))}`;
}

// What the scores take from a reading through its lines' tags and kinds (debt, cash, depreciation...).
const taken = (r) => JSON.stringify([...reportsOf(STATEMENTS.filter((s) => r.statements[s]).flatMap((statement) => r.statements[statement].lines.map((line) => (
  { lei: '', period_end: r.period_end, scale: 1, statement, columns: r.statements[statement].columns, line })))).values()]);
// Whether two readings' tags for one line (x of `one`) make a difference to the scores: readers of a report without printed tags
// choose their own, and most of what they choose comes to the same.
function tagsMatter(one, x, y) {
  if (x.concept !== y.concept && (TAGS.has(x.concept) || TAGS.has(y.concept))) return true;
  if (x.concept === y.concept && x.kind === y.kind) return false;
  const { concept, kind } = x;
  const before = taken(one);
  Object.assign(x, { concept: y.concept, kind: y.kind });
  const after = taken(one);
  Object.assign(x, { concept, kind });
  return before !== after;
}

// How far two labels' words (sets) are the same, 0 to 1.
function alike(x, y) {
  let both = 0;
  for (const w of x) if (y.has(w)) both++;
  return both && both / (x.size + y.size - both);
}

// A column by what it covers, not its wording: its last day, whether it is a part (" · ") and, of several such, which.
function columnKeys(columns) {
  const seen = {};
  return columns.map((c) => {
    const key = `${c.period_end}${String(c.label).includes(' · ') ? ' part' : ''}`;
    seen[key] = (seen[key] || 0) + 1;
    return `${key} ${seen[key]}`;
  });
}

// The lines of two readings of a statement in pairs, in printed order: [[line or null, line or null]].
function pairLines(a, b, columns) {
  const [wa, wb] = [a, b].map((lines) => lines.map((l) => words(l.label)));
  const score = (x, y, wx, wy) => {
    const figures = columns.map(([i, j]) => [x.values[i], y.values[j]]).filter(([v, w]) => v || w);
    const equal = figures.length ? figures.filter(([v, w]) => same(Math.abs(v || 0), Math.abs(w || 0))).length / figures.length : 0;
    const label = alike(wx, wy);
    const tag = x.concept && x.concept === y.concept ? 1 : 0;
    return equal >= 0.5 || label >= 0.5 || tag ? 3 * equal + label + tag : -1;
  };
  const n = a.length;
  const m = b.length;
  const s = a.map((x, i) => b.map((y, j) => score(x, y, wa[i], wb[j])));
  const best = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) best[i][j] = Math.max(best[i + 1][j], best[i][j + 1], s[i][j] > 0 ? s[i][j] + best[i + 1][j + 1] : -1);
  const out = [];
  let left = [];
  let right = [];
  // Between two pairs, as many lines left over in one as in the other are the same lines read differently.
  const flush = () => {
    if (left.length === right.length) left.forEach((x, k) => out.push([x, right[k]]));
    else out.push(...left.map((x) => [x, null]), ...right.map((y) => [null, y]));
    left = [];
    right = [];
  };
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (s[i][j] > 0 && best[i][j] === s[i][j] + best[i + 1][j + 1]) { flush(); out.push([a[i++], b[j++]]); } else if (best[i][j] === best[i + 1][j]) left.push(a[i++]); else right.push(b[j++]);
  }
  left.push(...a.slice(i));
  right.push(...b.slice(j));
  flush();
  return out;
}

// What two readings (saved rows: { currency, scale, statements }) disagree on. whole: what no single row can settle (units, or
// the columns), []: none. rows: [{ id, statement, label, after, columns, a, b }], `a` and `b` the two lines, null where a reading
// lacks it, `tags` whether their tag or kind for it differs in a way that counts. A row only one of them has counts when the scores can use it: how much of
// the page below a statement is read varies.
function compareReadings(one, two) {
  const whole = [];
  if (one.currency !== two.currency) whole.push('currency');
  if (Number(one.scale) !== Number(two.scale)) whole.push('scale');
  const rows = [];
  for (const statement of STATEMENTS) {
    const [a, b] = [one.statements[statement], two.statements[statement]];
    if (!a || !b) { if (a || b) whole.push(`${statement} missing`); continue; } // an old saved report may lack one
    const [ka, kb] = [columnKeys(a.columns), columnKeys(b.columns)];
    if ([...ka].sort().join() !== [...kb].sort().join()) { whole.push(`${statement} columns`); continue; }
    const columns = ka.map((k, i) => [i, kb.indexOf(k)]);
    const read = (s) => s.lines.filter((l) => l.kind !== 'heading' && l.values.some((v) => v));
    const elsewhere = (l, lines, mine) => lines.some((o) => (l.concept ? o.concept === l.concept : alike(words(o.label), words(l.label)) >= 0.5)
      && columns.every(([i, j]) => (mine ? same(l.values[i], o.values[j]) : same(l.values[j], o.values[i]))));
    const [la, lb] = [read(a), read(b)];
    let after = null;
    for (const [x, y] of pairLines(la, lb, columns)) {
      const line = x || y;
      const differ = x && y
        ? columns.filter(([i, j]) => !same(x.values[i], y.values[j]))
        : scored(line) && !elsewhere(line, x ? lb : la, Boolean(x)) ? columns.filter(([i, j]) => (x ? x.values[i] : y.values[j])) : [];
      const tags = Boolean(x && y && tagsMatter(one, x, y));
      if (x && y && unitOf(x) && unitOf(y) && unitOf(x) !== unitOf(y) && !whole.includes('earnings per share unit')) whole.push('earnings per share unit');
      if (differ.length || tags) rows.push({ id: rows.length + 1, statement, label: line.label, after, columns: differ.map(([i]) => a.columns[i].label), tags, a: x, b: y, order: columns.map(([, j]) => j) });
      after = (x || y).label || after;
    }
  }
  return { whole, rows };
}

// The lines of a difference as reading 1 orders the columns: [reading 1's, reading 2's], { values, concept, per_share }.
const versions = ({ a, b, order }) => [a, b && { ...b, values: order.map((j) => b.values[j]), ...(b.per_share ? { per_share: { ...b.per_share, values: order.map((j) => b.per_share.values[j]) } } : {}) }];

// Whether a third reading of a row ({ values, concept, kind }) prints in each column what one of the two did, and tags it as one of them.
function agrees(row, answer) {
  const lines = versions(row);
  return answer.values.every((v, c) => lines.some((l) => same(l && l.values[c], v))) && (!row.tags || lines.some((l) => (l.concept || null) === (answer.concept || null) && l.kind === answer.kind));
}

// Reading 1 with the answers to its differences with reading 2 put in: answers, a Map of id -> { values, concept, kind }. A row without
// a figure in any column goes.
function settle(one, two, answers) {
  const out = structuredClone(one);
  const { rows } = compareReadings(out, two);
  for (const row of rows) {
    const { values, concept, kind } = answers.get(row.id);
    const { lines } = out.statements[row.statement];
    const [a, b] = versions(row);
    if (values.every((v) => !v)) { if (a) lines.splice(lines.indexOf(a), 1); continue; }
    const line = a || { ...b };
    if (!a) lines.splice(lines.findIndex((l) => l.label === row.after) + 1, 0, line);
    line.values = values;
    if (row.tags) { line.kind = kind; if (concept) line.concept = concept; else delete line.concept; }
    const unit = [a, b].map((l) => l && unitOf(l)).find(Boolean);
    if (unit) line.per_share = { currency: unit.split(' ')[0], values: values.map((v) => (v === null ? null : Number((v * unit.split(' ')[1]).toPrecision(12)))) };
  }
  return out;
}

module.exports = { compareReadings, versions, agrees, settle };
