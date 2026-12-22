// Statements as written (ADR-024): the shape stored per filing, its validation (for Claude's
// transcriptions) and the subtotal check shared with the ESEF builder.
const { isFcaArtefactUrl } = require('./figures');

const STATEMENT_KEYS = ['income', 'balance', 'cashflow'];
const KINDS = ['heading', 'line', 'subtotal', 'total'];
const PERIOD_TYPES = ['annual', 'half-year'];
const SCALES = [1, 1000, 1000000, 1000000000];
const MAX_LINES = 150;
const MAX_COLUMNS = 8;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A real calendar date: 2025-02-30 would otherwise roll over to March and never match a period.
const validDate = (d) => typeof d === 'string' && DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

// Each subtotal or total against its sum_of lines less its minus lines, per column. Values are as printed and
// rounded, so each component may be out by half a unit. Returns failure messages.
function checkSums(statement) {
  const failures = [];
  statement.lines.forEach((line, i) => {
    const minus = line.minus || [];
    if (!(line.sum_of || []).length && !minus.length) return;
    const terms = [...(line.sum_of || []).map((j) => [j, 1]), ...minus.map((j) => [j, -1])];
    statement.columns.forEach((col, c) => {
      const v = line.values[c];
      if (v === null || v === undefined) return;
      const parts = terms.map(([j, w]) => [statement.lines[j] && statement.lines[j].values[c], w]);
      if (parts.every(([p]) => p === null || p === undefined)) return;
      const sum = parts.reduce((t, [p, w]) => t + w * (p || 0), 0);
      const tolerance = 0.5 * (terms.length + 1) + 1e-9;
      if (Math.abs(sum - v) > tolerance) {
        failures.push(`line ${i} "${line.label}" is ${v} in "${col.label}" but its sum_of less minus lines comes to ${Math.round(sum * 1000) / 1000}.`);
      }
    });
  });
  return failures;
}

// What a statement can't do without (ADR-040): [name, tag test]. A cash flow may lack one total (a bank's often has no
// financing one).
const KEY_LINES = {
  income: [['profit for the year', /:(ProfitLoss(?!BeforeTax|FromOperating)|ComprehensiveIncome)/], ['tax or profit before tax', /IncomeTax|TaxExpense|BeforeTax/i]],
  balance: [['equity or net assets', /:(Equity|NetAssets)/], ['assets total', /:(Assets|CurrentAssets|NoncurrentAssets|NetAssets)/]],
  cashflow: [['operating total', /CashFlowsFromUsedInOperat/], ['investing total', /CashFlowsFromUsedInInvesting/], ['financing total', /CashFlowsFromUsedInFinancing/]],
};
const MIN_LINES = 8;

// Why a built statement looks cut short ("only 3 lines, no equity or net assets"), or '' if it doesn't. The sums can't show
// it: lines that weren't read are left out of them.
function missingParts(key, statement) {
  const lines = statement.lines.filter((l) => l.kind !== 'heading');
  const absent = KEY_LINES[key].filter(([, tag]) => !lines.some((l) => tag.test(l.concept || ''))).map(([name]) => `no ${name}`);
  return [
    ...(lines.length < MIN_LINES ? [`only ${lines.length} line${lines.length === 1 ? '' : 's'}`] : []),
    ...(absent.length >= (key === 'cashflow' ? 2 : 1) ? absent : []),
  ].join(', ');
}

// Two reports print the same year: this year's figure and next year's comparative. The same tagged figure 10, 100, 1,000...
// times the other means a dropped decimal point or a wrong scale, which the sums can't show (every line is out alike).
// Saved rows (any companies) -> the same rows, with a warning on both of each pair that disagrees (ADR-039).
function checkSizes(rows) {
  const figures = rows.map((row) => {
    const out = new Map();
    for (const [key, s] of Object.entries(row.statements)) {
      s.columns.forEach((col, c) => {
        if (String(col.label).includes(' · ')) return;
        for (const line of s.lines) {
          const perShare = line.per_share ? line.per_share.values[c] : null;
          const v = perShare ?? line.values[c];
          if (!v || !line.concept) continue;
          // With the length in months: a half-year to the same date is another period.
          const id = [key, col.period_end, Math.round((Date.parse(col.period_end) - Date.parse(col.period_start || col.period_end)) / 2.6e9), line.concept].join('|');
          // Printed twice (opening and closing cash): which is which isn't known.
          out.set(id, out.has(id) ? null : { label: line.label, end: col.period_end, amount: Math.abs(perShare !== null || /Per\w*Share/.test(line.concept) ? v : v * row.scale) });
        }
      });
    }
    return out;
  });
  return rows.map((row, i) => {
    const found = rows.flatMap((other, j) => {
      if (i === j || other.lei !== row.lei || other.period_end === row.period_end) return [];
      const hits = [];
      for (const [id, a] of figures[i]) {
        const b = figures[j].get(id);
        if (!a || !b) continue;
        const power = Math.round(Math.log10(a.amount / b.amount));
        if (power && Math.abs(a.amount / b.amount / 10 ** power - 1) < 0.001) hits.push({ ...a, power });
      }
      if (!hits.length) return [];
      const { label, end, power } = hits[0];
      const times = (10 ** Math.abs(power)).toLocaleString('en-GB');
      return [`Check the size: "${label}" for ${end} is ${power > 0 ? `${times} times` : `1/${times} of`} the figure in the report to ${other.period_end}${hits.length > 1 ? ` (and ${hits.length - 1} more)` : ''}.`];
    });
    return found.length ? { ...row, warnings: [...(row.warnings || []), ...found] } : row;
  });
}

// Claude's transcription -> { row } or { error }. Shape as stored; see lib/mcpServer.js save_statements.
function validateStatements(args) {
  if (!isFcaArtefactUrl(args.filing_url)) return { error: 'filing_url must be an FCA filing link (https://data.fca.org.uk/artefacts/...), as returned by search_reports.' };
  if (/\.(zip|xbri)$/i.test(new URL(args.filing_url).pathname)) return { error: 'This is an ESEF filing: use build_statements, which reads it exactly.' };
  if (!validDate(args.period_end) || new Date(`${args.period_end}T00:00:00Z`) > new Date()) return { error: 'period_end must be a real past date, YYYY-MM-DD.' };
  if (!PERIOD_TYPES.includes(args.period_type)) return { error: `period_type must be one of: ${PERIOD_TYPES.join(', ')}.` };
  if (!/^[A-Z]{3}$/.test(args.currency || '')) return { error: 'currency must be a three-letter code such as GBP.' };
  if (!SCALES.includes(Number(args.scale))) return { error: `scale must be one of ${SCALES.join(', ')} (1000000 for figures printed in millions).` };
  const statements = {};
  for (const key of STATEMENT_KEYS) {
    const s = args[key];
    if (!s) return { error: `${key} is required: the ${key === 'cashflow' ? 'cash flow statement' : key === 'income' ? 'income statement' : 'balance sheet'} as printed.` };
    const columns = Array.isArray(s.columns) ? s.columns : [];
    if (!columns.length || columns.length > MAX_COLUMNS) return { error: `${key}.columns must list 1 to ${MAX_COLUMNS} columns as printed.` };
    for (const c of columns) {
      if (!c || typeof c.label !== 'string' || !c.label.trim()) return { error: `${key}: every column needs a label as printed.` };
      if (!validDate(c.period_end)) return { error: `${key}: column "${c.label}" needs period_end, YYYY-MM-DD.` };
      if (c.period_start !== undefined && c.period_start !== null && !validDate(c.period_start)) return { error: `${key}: column "${c.label}" has a bad period_start.` };
    }
    const lines = Array.isArray(s.lines) ? s.lines : [];
    if (!lines.length || lines.length > MAX_LINES) return { error: `${key}.lines must hold 1 to ${MAX_LINES} lines.` };
    const out = [];
    for (const [i, l] of lines.entries()) {
      if (!l || typeof l.label !== 'string' || l.label.length > 200) return { error: `${key} line ${i}: label must be the printed text (up to 200 characters).` };
      const kind = l.kind || 'line';
      if (!KINDS.includes(kind)) return { error: `${key} line ${i}: kind must be one of ${KINDS.join(', ')}.` };
      const values = Array.isArray(l.values) ? l.values : [];
      if (kind === 'heading' ? values.some((v) => v !== null) : values.length !== columns.length) {
        return { error: `${key} line ${i} "${l.label}": ${kind === 'heading' ? 'a heading has no values' : `give one value per column (${columns.length}), null where blank`}.` };
      }
      if (values.some((v) => v !== null && !Number.isFinite(v))) return { error: `${key} line ${i} "${l.label}": values must be numbers or null.` };
      const line = { label: l.label.trim(), kind, values: kind === 'heading' ? columns.map(() => null) : values };
      if (kind === 'subtotal' || kind === 'total') {
        const sumOf = Array.isArray(l.sum_of) ? l.sum_of : [];
        const minus = Array.isArray(l.minus) ? l.minus : [];
        if (!sumOf.length && !minus.length) return { error: `${key} line ${i} "${l.label}": a ${kind} needs sum_of (indexes of the lines it adds) and, for lines printed as positive amounts it takes away, minus.` };
        if ([...sumOf, ...minus].some((j) => !Number.isInteger(j) || j < 0 || j >= lines.length || j === i)) return { error: `${key} line ${i} "${l.label}": sum_of and minus must be indexes of other lines (0 to ${lines.length - 1}).` };
        line.sum_of = [...new Set(sumOf)].sort((a, b) => a - b);
        if (minus.length) line.minus = [...new Set(minus)].sort((a, b) => a - b);
      }
      out.push(line);
    }
    statements[key] = { title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 120) : null, columns: columns.map((c) => ({ label: c.label.trim(), period_start: c.period_start || null, period_end: c.period_end })), lines: out };
    const failures = checkSums(statements[key]);
    if (failures.length) return { error: `${key} doesn't add up: ${failures.slice(0, 5).join(' ')} Check signs (brackets are negative) and sum_of, then save again.` };
  }
  return {
    row: {
      filing_url: args.filing_url,
      period_end: args.period_end,
      period_type: args.period_type,
      source: 'claude',
      currency: args.currency,
      scale: Number(args.scale),
      statements,
      warnings: [],
    },
  };
}

module.exports = { STATEMENT_KEYS, KINDS, PERIOD_TYPES, checkSums, checkSizes, missingParts, validateStatements };
