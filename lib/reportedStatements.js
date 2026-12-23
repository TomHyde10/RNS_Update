// Statements as written (ADR-024): the shape stored per filing, its validation (for Claude's
// transcriptions) and the check against a company's other reports.
const { isFcaArtefactUrl } = require('./figures');

const STATEMENT_KEYS = ['income', 'balance', 'cashflow'];
const STATEMENT_TITLES = { income: 'Income statement', balance: 'Balance sheet', cashflow: 'Cash flow statement' };
const KINDS = ['heading', 'line', 'subtotal', 'total'];
const PERIOD_TYPES = ['annual', 'half-year'];
const SCALES = [1, 1000, 1000000, 1000000000];
const MAX_LINES = 150;
const MAX_COLUMNS = 10;
// Prefix and name, as in the filing: ifrs-full:Revenue, or a company's own (tsco:...).
const CONCEPT_RE = /^[\w.-]{1,60}:[\w.-]{1,300}$/;
const PER_SHARE = /^ifrs-full:(Basic|Diluted|BasicAndDiluted)EarningsLossPerShare/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
// A real calendar date: 2025-02-30 would otherwise roll over to March and never match a period.
const validDate = (d) => typeof d === 'string' && DATE_RE.test(d) && new Date(`${d}T00:00:00Z`).toISOString().slice(0, 10) === d;

// What a statement can't do without (ADR-044): [name, tag test]. A cash flow may lack one total (a bank's often has no
// financing one).
const KEY_LINES = {
  income: [['profit for the year', /:(ProfitLoss(?!BeforeTax|FromOperating)|ComprehensiveIncome)/], ['tax or profit before tax', /IncomeTax|TaxExpense|BeforeTax/i]],
  balance: [['equity or net assets', /:(Equity|NetAssets)/], ['assets total', /:(Assets|CurrentAssets|NoncurrentAssets|NetAssets)/]],
  cashflow: [['operating total', /CashFlowsFromUsedInOperat/], ['investing total', /CashFlowsFromUsedInInvesting/], ['financing total', /CashFlowsFromUsedInFinancing/]],
};

// The key lines no tag was given for: the screener finds figures by tag, so without them it can't use the report.
function untaggedParts(key, statement) {
  const absent = KEY_LINES[key].filter(([, tag]) => !statement.lines.some((l) => l.kind !== 'heading' && tag.test(l.concept || ''))).map(([name]) => name);
  return absent.length >= (key === 'cashflow' ? 2 : 1) ? absent : [];
}

// Lines whose sign is never a matter of layout: a bracket lost on one turns a loss into a profit.
const SIGNED = /^ifrs-full:(ProfitLoss(BeforeTax|AttributableToOwnersOfParent)?|(Basic|Diluted|BasicAndDiluted)EarningsLossPerShare|ComprehensiveIncome|CashFlowsFromUsedIn(Operating|Investing|Financing)Activities|Equity)$/;
const REASONS = [['sign', /lost minus/], ['size', /check the size/]];

// How far to trust each statement of a saved row (ADR-045): 1 agrees with the company's other reports, 2 has a figure
// that doesn't, 3 not read. 1 doesn't mean right: the two blind readings (ADR-070) are what a figure rests on.
function gradeStatements(row) {
  return Object.fromEntries(STATEMENT_KEYS.map((key) => {
    const details = (row.warnings || []).filter((w) => w.startsWith(`${STATEMENT_TITLES[key]}:`));
    if (!row.statements[key]) return [key, { grade: 3, reasons: ['not read'], details }];
    const reasons = [...new Set(details.map((w) => (REASONS.find(([, re]) => re.test(w)) || ['other'])[0]))];
    return [key, { grade: details.length ? 2 : 1, reasons, details }];
  }));
}

// Two reports print the same year: this year's figure and next year's comparative. The same tagged figure 10, 100, 1,000...
// times the other means a dropped decimal point or a wrong scale, which two readings of the page can agree on, and
// a result of the same size with the other sign means a lost bracket. Other differences are mostly restatements.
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
          out.set(id, out.has(id) ? null : { key, label: line.label, end: col.period_end, signed: SIGNED.test(line.concept) && Math.sign(line.values[c]), amount: Math.abs(perShare !== null || /Per\w*Share/.test(line.concept) ? v : v * row.scale) });
        }
      });
    }
    return out;
  });
  return rows.map((row, i) => {
    const found = rows.flatMap((other, j) => {
      if (i === j || other.lei !== row.lei || other.period_end === row.period_end) return [];
      const hits = [];
      const flipped = [];
      for (const [id, a] of figures[i]) {
        const b = figures[j].get(id);
        if (!a || !b) continue;
        if (a.signed && a.signed === -b.signed && Math.abs(a.amount / b.amount - 1) < 0.001) flipped.push(a);
        const power = Math.round(Math.log10(a.amount / b.amount));
        if (power && Math.abs(a.amount / b.amount / 10 ** power - 1) < 0.001) hits.push({ ...a, power });
      }
      const more = (list) => (list.length > 1 ? ` (and ${list.length - 1} more)` : '');
      return STATEMENT_KEYS.flatMap((key) => {
        const [sizes, signs] = [hits, flipped].map((list) => list.filter((h) => h.key === key));
        const out = [];
        if (sizes.length) {
          const { label, end, power } = sizes[0];
          const times = (10 ** Math.abs(power)).toLocaleString('en-GB');
          out.push(`${STATEMENT_TITLES[key]}: check the size: "${label}" for ${end} is ${power > 0 ? `${times} times` : `1/${times} of`} the figure in the report to ${other.period_end}${more(sizes)}.`);
        }
        if (signs.length) out.push(`${STATEMENT_TITLES[key]}: "${signs[0].label}" for ${signs[0].end} has the opposite sign in the report to ${other.period_end}${more(signs)}; check for a lost minus.`);
        return out;
      });
    });
    return found.length ? { ...row, warnings: [...(row.warnings || []), ...found] } : row;
  });
}

// Claude's transcription -> { row } or { error }. Shape as stored; see lib/mcpServer.js save_statements.
function validateStatements(args) {
  if (!isFcaArtefactUrl(args.filing_url)) return { error: 'filing_url must be an FCA filing link (https://data.fca.org.uk/artefacts/...), as returned by search_reports.' };
  if (!validDate(args.period_end) || new Date(`${args.period_end}T00:00:00Z`) > new Date()) return { error: 'period_end must be a real past date, YYYY-MM-DD.' };
  if (!PERIOD_TYPES.includes(args.period_type)) return { error: `period_type must be one of: ${PERIOD_TYPES.join(', ')}.` };
  if (!/^[A-Z]{3}$/.test(args.currency || '')) return { error: 'currency must be a three-letter code such as GBP.' };
  if (!SCALES.includes(Number(args.scale))) return { error: `scale must be one of ${SCALES.join(', ')} (1000000 for figures printed in millions).` };
  if (args.eps_scale !== undefined && ![0.01, 1].includes(args.eps_scale)) return { error: 'eps_scale must be 0.01 (earnings per share printed in pence or cents) or 1 (in pounds, dollars or euros).' };
  if (args.eps_currency !== undefined && !/^[A-Z]{3}$/.test(args.eps_currency)) return { error: 'eps_currency must be a three-letter code such as GBP.' };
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
    // The screener reads the plain column to the period end; " · " in a label marks part of a period.
    if (columns.filter((c) => c.period_end === args.period_end && !c.label.includes(' · ')).length !== 1) {
      return { error: `${key} needs exactly one column to ${args.period_end} for the total (statutory) figures. Label any other column to that date "… · what it shows", e.g. "2025 · Before adjusting items".` };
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
      if (l.concept !== undefined && l.concept !== null && !(typeof l.concept === 'string' && CONCEPT_RE.test(l.concept))) return { error: `${key} line ${i} "${l.label}": concept must be the filing's XBRL tag, e.g. ifrs-full:Revenue.` };
      const line = { label: l.label.trim(), kind, values: kind === 'heading' ? columns.map(() => null) : values, ...(l.concept && kind !== 'heading' ? { concept: l.concept } : {}) };
      if (PER_SHARE.test(line.concept || '')) {
        if (!args.eps_scale) return { error: 'eps_scale is needed for the earnings per share: 0.01 when printed in pence or cents, 1 in pounds, dollars or euros.' };
        line.per_share = { currency: args.eps_currency || args.currency, values: values.map((v) => (v === null ? null : Number((v * args.eps_scale).toPrecision(12)))) };
      }
      out.push(line);
    }
    statements[key] = { title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 120) : null, columns: columns.map((c) => ({ label: c.label.trim(), period_start: (key !== 'balance' && c.period_start) || null, period_end: c.period_end })), lines: out };
    const untagged = untaggedParts(key, statements[key]);
    if (untagged.length) return { error: `${key}: no line has the tag for its ${untagged.join(', ')}. Give each line its concept: the tag get_document shows in square brackets, or for a PDF the ifrs-full tag that fits.` };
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
    },
  };
}

module.exports = { STATEMENT_KEYS, STATEMENT_TITLES, SIGNED, gradeStatements, KINDS, PERIOD_TYPES, checkSizes, validateStatements };
