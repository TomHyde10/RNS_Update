// Statements as written (ADR-024): the shape stored per filing, its validation (for Claude's
// transcriptions) and the checks behind the grades.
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

// What a statement can't do without (ADR-044): [name, tag test]. A cash flow may lack one total (a bank's often has no
// financing one).
const KEY_LINES = {
  income: [['profit for the year', /:(ProfitLoss(?!BeforeTax|FromOperating)|ComprehensiveIncome)/], ['tax or profit before tax', /IncomeTax|TaxExpense|BeforeTax/i]],
  balance: [['equity or net assets', /:(Equity|NetAssets)/], ['assets total', /:(Assets|CurrentAssets|NoncurrentAssets|NetAssets)/]],
  cashflow: [['operating total', /CashFlowsFromUsedInOperat/], ['investing total', /CashFlowsFromUsedInInvesting/], ['financing total', /CashFlowsFromUsedInFinancing/]],
};
const MIN_LINES = 8;

// The key lines no tag was given for: the screener finds figures by tag, so without them it can't use the report.
function untaggedParts(key, statement) {
  const absent = KEY_LINES[key].filter(([, tag]) => !statement.lines.some((l) => l.kind !== 'heading' && tag.test(l.concept || ''))).map(([name]) => name);
  return absent.length >= (key === 'cashflow' ? 2 : 1) ? absent : [];
}

// Why a statement looks cut short ("only 3 lines, no equity or net assets"), or '' if it doesn't. The sums can't show
// it: lines that weren't read are left out of them.
function missingParts(key, statement) {
  const n = statement.lines.filter((l) => l.kind !== 'heading').length;
  return [...(n < MIN_LINES ? [`only ${n} line${n === 1 ? '' : 's'}`] : []), ...untaggedParts(key, statement).map((name) => `no ${name}`)].join(', ');
}

// Lines whose sign is never a matter of layout: a bracket lost on one turns a loss into a profit.
const SIGNED = /^ifrs-full:(ProfitLoss(BeforeTax|AttributableToOwnersOfParent)?|(Basic|Diluted|BasicAndDiluted)EarningsLossPerShare|ComprehensiveIncome|CashFlowsFromUsedIn(Operating|Investing|Financing)Activities|Equity)$/;
// A footnote with a tagged number in it, read as a line: an amount cut out of a sentence ("Includes £"; not "Earnings per
// £"), or its opening words.
const MAX_NAMED = 6; // lines a warning names
const FOOTNOTE = /(?<!\bper )[£$€](\s(?!cents?\b)|$)|^\W*(\d\W+)?(includes|comprises|included within|the accompanying|the notes)\b/i;

// What else can be told from a statement alone (ADR-045). The sums can't show these: a sheet that doesn't balance,
// footnotes among the lines, and one year in two columns because some of it is tagged with the wrong dates (Chesnara 2023).
function checkContent(key, statement) {
  const out = [];
  if (key === 'balance') {
    statement.columns.forEach((col, c) => {
      const last = (concept) => statement.lines.filter((l) => l.concept === `ifrs-full:${concept}` && Number.isFinite(l.values[c])).pop()?.values[c];
      const [assets, both, liabilities, net, equity] = ['Assets', 'EquityAndLiabilities', 'Liabilities', 'NetAssetsLiabilities', 'Equity'].map(last);
      const gap = both !== undefined ? assets - Math.abs(both) : net !== undefined ? net - equity : assets - Math.abs(liabilities) - equity;
      if (Math.abs(gap) > 2) out.push(`doesn't balance in "${col.label}" (out by ${Math.round(Math.abs(gap) * 1000) / 1000}).`); // NaN: a total isn't printed
    });
  }
  const spans = statement.columns.filter((c) => c.period_start && !c.label.includes(' · '));
  const twice = spans.find((c, i) => spans.findIndex((d) => d.period_end === c.period_end) < i);
  if (twice) out.push(`the period to ${twice.period_end} is split over two columns.`);
  const notes = statement.lines.filter((l) => l.kind !== 'heading' && FOOTNOTE.test(l.label));
  if (notes.length) out.push(`${notes.length} footnote${notes.length === 1 ? '' : 's'} read as lines, e.g. "${notes[0].label.slice(0, 60)}".`);
  return out;
}

// Warnings -> why a statement isn't grade 1. A total with untagged parts isn't a fault: if it's wrong, its sum says so.
const NOT_A_FAULT = /tagged items but only/;
const REASONS = [
  ['incomplete', /looks incomplete/], ['sign', /lost minus/], ['balance', /doesn't balance/], ['footnotes', /read as lines/],
  ['columns', /split over two columns/], ['size', /check the size/], ['sums', /but its sum_of/],
];

// Warnings for an annual report's tagged statements.
function checkStatements(statements) {
  return Object.entries(statements).flatMap(([key, s]) => {
    const missing = missingParts(key, s);
    return [...(missing ? [`looks incomplete (${missing}); check it against the report.`] : []), ...checkSums(s), ...checkContent(key, s)].map((w) => `${STATEMENT_TITLES[key]}: ${w}`);
  });
}

// The lines a failed check rests on, as indexes: a figure misread in any of them could be why. None: no line can settle it
// (one is missing, or it may be the unit, which no row shows).
const BALANCE = /^ifrs-full:(Assets|EquityAndLiabilities|Liabilities|NetAssetsLiabilities|Equity)$/;
function faultLines(statement, detail) {
  const { lines } = statement;
  const all = (test) => lines.flatMap((l, i) => (l.kind !== 'heading' && test(l) ? [i] : []));
  const sum = /(?:^|: )line (\d+) ".*but its sum_of/.exec(detail);
  if (sum && lines[sum[1]]) return [Number(sum[1]), ...(lines[sum[1]].sum_of || []), ...(lines[sum[1]].minus || [])];
  if (/doesn't balance/.test(detail)) return all((l) => BALANCE.test(l.concept || ''));
  if (/read as lines/.test(detail)) return all((l) => FOOTNOTE.test(l.label));
  if (/lost minus/.test(detail) && !/ more\)/.test(detail)) return all((l) => l.concept && detail.includes(`"${l.label}"`));
  return [];
}

// A filing's text or a row copied from it, so that the two compare: without tags, on one line, one kind of minus.
const plainText = (text) => String(text).replace(/\[[\w.-]+:[^\]\n]*\]/g, ' ').replace(/[£$€]/g, '').replace(/(?<=\d)[\u2009\u202f\ufffd](?=\d{3}(?!\d))/g, ',').replace(/\s+/g, ' ').replace(/[−–—‑](?=[\d.])/g, '-').replace(/\( /g, '(').replace(/ \)/g, ')').trim();
const wordsOf = (text) => text.toLowerCase().match(/\p{L}{3,}/gu) || [];
// A dash on its own is a nought.
const numbersIn = (text) => [...text.matchAll(/(\(-?|-)?((?:\d[\d,]*)?\.?\d+)|(?<=\s)[-−–—](?=\s|$)/g)].map((m) => ({ at: m.index, v: m[2] ? (m[1] ? -1 : 1) * Number(m[2].replace(/,/g, '')) : 0 }));
const MAX_QUOTE = 400; // a row, not a page in which any figure can be found
const NOTES = 2; // numbers a row can have before its figures: "Trade receivables 14, 23"

// Whether the filing (`text`: its plainText) prints a line as saved (ADR-068): a quoted row that is in it, has at least
// half the words of its label ("Basic (continuing)" is often printed "Basic" under a heading), and then its
// figures side by side, signs too. One saved as blank must be printed as a dash or nought: a gap could be a figure
// left out. Its row must also end there, as another table's longer row can start with the same figure and dash.
function printsLine(line, quotes, text) {
  const label = plainText(line.label);
  const words = wordsOf(label);
  return quotes.map(plainText).some((q) => {
    const named = (before) => words.filter((w) => before.toLowerCase().includes(w)).length >= words.length / 2;
    if (!q || q.length > MAX_QUOTE || !named(q) || !text.includes(q)) return false;
    const printed = numbersIn(q);
    const blank = line.values.some((v) => !v);
    if (blank && !text.split(q).slice(1).some((after) => !/^\S? ?(\(?-?\.?\d|[−–—-](\s|$))/.test(after))) return false;
    return printed.some((n, at) => (!blank || at + line.values.length === printed.length) && at <= numbersIn(label).length + NOTES && named(q.slice(0, n.at)) && line.values.every((v, i) => printed[at + i] && printed[at + i].v === (v || 0)));
  });
}

// The labels of the lines behind a failed check that no quote bears out: none left settles it. null: no quote can.
function unprinted(statement, detail, { quotes = [], text = '' } = {}) {
  const lines = faultLines(statement, detail).map((i) => statement.lines[i]);
  return lines.length ? lines.filter((l) => !printsLine(l, quotes, text)).map((l) => l.label) : null;
}

// A fault as `confirmed` keeps it: without the share count some quote, which changes every month.
const faultKey = (w) => w.replace(/ for the [\d,]+m shares/, '');

// How far to trust each statement of a saved row (ADR-045): 1 passed every check, 2 needs checking, 3 not read.
// 1 doesn't mean right, only that nothing disagreed, or that the filing prints it so (`confirmed`, ADR-068).
function gradeStatements(row) {
  return Object.fromEntries(STATEMENT_KEYS.map((key) => {
    const details = (row.warnings || []).filter((w) => w.startsWith(`${STATEMENT_TITLES[key]}:`) && !NOT_A_FAULT.test(w) && !(row.confirmed || []).includes(faultKey(w)));
    if (!row.statements[key]) return [key, { grade: 3, reasons: ['not read'], details }];
    const reasons = [...new Set(details.map((w) => (REASONS.find(([, re]) => re.test(w)) || ['other'])[0]))];
    return [key, { grade: details.length ? 2 : 1, reasons, details }];
  }));
}

// Two reports print the same year: this year's figure and next year's comparative. The same tagged figure 10, 100, 1,000...
// times the other means a dropped decimal point or a wrong scale, which the sums can't show (every line is out alike), and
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
      const more = (list) => (list.length > MAX_NAMED ? ` (and ${list.length - 1} more)` : list.length > 1 ? ` (also ${list.slice(1).map((h) => `"${h.label}"`).join(', ')})` : '');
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

// Claude's transcription -> { row } or { error }. `printed`: rows quoted from the filing and its text, for sums it prints wrong. Shape as stored; see lib/mcpServer.js save_statements.
function validateStatements(args, printed) {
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
    statements[key] = { title: typeof s.title === 'string' && s.title.trim() ? s.title.trim().slice(0, 120) : null, columns: columns.map((c) => ({ label: c.label.trim(), period_start: (key !== 'balance' && c.period_start) || null, period_end: c.period_end })), lines: out };
    const failures = checkSums(statements[key]).filter((w) => (unprinted(statements[key], w, printed) || ['']).length);
    if (failures.length) return { error: `${key} doesn't add up: ${failures.slice(0, 5).join(' ')} Check signs (brackets are negative) and sum_of, then save again. If the report itself prints figures that don't add up, quote in printed the row of the total and of each line in its sum. No quote found in the filing bears out: ${(unprinted(statements[key], failures[0], printed) || []).slice(0, 30).map((l) => `"${l}"`).join(', ')}.` };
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
      warnings: checkStatements(statements),
    },
  };
}

module.exports = { STATEMENT_KEYS, STATEMENT_TITLES, SIGNED, checkContent, gradeStatements, faultKey, faultLines, plainText, printsLine, unprinted, KINDS, PERIOD_TYPES, checkSums, checkSizes, checkStatements, missingParts, validateStatements };
