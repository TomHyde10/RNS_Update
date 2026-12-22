// Half-year reports (ADR-046). UK half-year reports aren't tagged, so the figures the factors need are read from the
// announcement's tables by their labels and column headings. A label can mislead, so a report is only used once its
// year-end column agrees with the tagged annual report (trailing() in lib/factors.js).
const { isFcaArtefactUrl } = require('./figures');
const valuation = require('./valuation');

const READER_VERSION = 1; // raise to read every report again
const isHalfYearUrl = (url) => isFcaArtefactUrl(url) && /\.html?$/i.test(new URL(url).pathname);
const MAX_BYTES = 20 * 1024 * 1024;

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€', cent: '¢', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', ldquo: '“', rdquo: '”', minus: '−', shy: '' };
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] !== '#') return ENTITIES[e.toLowerCase()] ?? m;
  const code = /^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1));
  return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
});
const text = (html) => decode(html.replace(/<(sup)\b[^>]*>[\s\S]*?<\/\1>/gi, '').replace(/<[^>]*>/g, ' ')).replace(/[\s\u200b]+/g, ' ').trim();

const NUMBER = /^[£$€]?\s*[(\-−–]?\s*[£$€]?\s*(\d{1,3}(?:(?:, ?| )\d{3})+|\d+)?(\.\d+)?\s*(cts|pence|[pc¢%]|m|bn)?\s*\)?\s*([pc¢%])?$/i;
const NIL = /^[£$€]?\s*[-–—−]\s*[pc¢]?$/;
// A cell's figure: a number, 0 for a dash, or null.
function figure(t) {
  t = t.replace(/(\d) \.(?=\d)/, '$1.');
  if (NIL.test(t)) return 0;
  const m = NUMBER.exec(t);
  if (!m || (!m[1] && !m[2]) || /%/.test(t)) return null;
  return Number(`${(m[1] || '0').replace(/[ ,]/g, '')}${m[2] || ''}`) * (/^[£$€]?\s*[(\-−–]/.test(t) ? -1 : 1);
}

// The tables' rows, each a list of { t, from, to } on the table's own column grid.
function tablesOf(html) {
  const tables = [];
  let table = null;
  for (const m of html.matchAll(/<table\b[^>]*>|<\/table>|<tr\b[^>]*>([\s\S]*?)(?=<\/tr>|<tr\b|<\/table>)/gi)) {
    if (/^<table/i.test(m[0])) { table = { rows: [], held: [] }; tables.push(table); continue; }
    if (/^<\/table/i.test(m[0]) || !table) continue;
    const cells = [];
    const { held } = table; // columns still covered by a cell of a row above: how many more rows
    const skip = () => { while (held[col] > 0) held[col++]--; };
    let col = 0;
    for (const c of m[1].matchAll(/<t[dh]\b([^>]*)>([\s\S]*?)(?=<\/t[dh]>|<t[dh]\b|$)/gi)) {
      const span = Math.min(60, Math.max(1, Number((/colspan\s*=\s*["']?(\d+)/i.exec(c[1]) || [])[1]) || 1));
      const down = Math.min(20, Number((/rowspan\s*=\s*["']?(\d+)/i.exec(c[1]) || [])[1]) || 1) - 1;
      skip();
      const t = text(c[2]);
      const last = cells[cells.length - 1];
      // A bracket, a unit or a currency sign in a cell of its own belongs to its number.
      if (t && last && /^[)pc%¢]+$/i.test(t) && /\d$|[-–]$/.test(last.t)) { last.t += t; last.to = col + span; } else if (t && last && /^[£$€(]+$/.test(last.t) && /^[\d(]/.test(t)) { last.t += t; last.to = col + span; } else if (t) cells.push({ t, from: col, to: col + span });
      for (let k = 0; k < span; k++) held[col + k] = down;
      col += span;
    }
    for (; col < held.length; col++) if (held[col] > 0) held[col]--;
    if (cells.length) table.rows.push(cells);
  }
  return tables.filter((x) => x.rows.length);
}

const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
const DATE = new RegExp(`(\\d{1,2})(?:st|nd|rd|th)?\\s+(${MONTHS.map((m) => `${m.slice(0, 3)}(?:${m.slice(3)})?`).join('|')})\\b\\.?,?\\s*(20\\d\\d)?`, 'i');
const NOTE = /^\d{1,2}\s?[a-z]?(\s?[,.&/]\s?\d{1,2}\s?[a-z]?|\s\d{1,2})*$|^notes?\b/i;
const HALF = /six|6\s?months|half|\b2[4-8]\s?weeks|\bH1\b|\bHY\b/i;
const FULL = /year\s*(ended|to|ending)|\b5[23]\s?weeks|(12|twelve)\s?months|full[- ]?year|\bFY\b|(ended|to)\b.*\byear\b|20\d\d (full )?year\b|^(full )?year 20\d\d\b/i;

// The columns of figures in some rows: [{ from, to, head, values }] beside the rows' labels; note columns left out.
function grid(rows) {
  const isYear = (t) => /^(19|20)\d\d(\s?\*)?$/.test(t);
  const isData = (r) => r.length > 1 && !NOTE.test(r[0].t) && r.slice(1).some((c) => figure(c.t) !== null && !isYear(c.t) && !(NOTE.test(c.t) && r.length === 2));
  let start = rows.findIndex((r) => (figure(r[0].t) === null || isYear(r[0].t)) && isData(r));
  if (start < 0) return null;
  const counts = new Map();
  for (const r of rows.slice(start)) for (const c of r.slice(1)) if (figure(c.t) !== null || NOTE.test(c.t)) { const k = `${c.from}|${c.to}`; counts.set(k, (counts.get(k) || 0) + 1); }
  const columns = [];
  for (const [k] of [...counts].sort((a, b) => b[1] - a[1])) {
    const [from, to] = k.split('|').map(Number);
    if (!columns.some((c) => from < c.to && to > c.from)) columns.push({ from, to });
  }
  columns.sort((a, b) => a.from - b.from);
  // Each cell belongs to the column it lines up with best, as cells often run into the next column's space.
  const gap = (x, c) => (x.from < c.to && x.to > c.from ? Math.abs(x.from - c.from) + Math.abs(x.to - c.to) : Infinity);
  const home = (x) => columns.reduce((best, c) => (gap(x, c) < gap(x, best) ? c : best));
  const body = rows.slice(start);
  const cellOf = (r, c) => { const hit = r.slice(1).filter((x) => gap(x, home(x)) < Infinity && home(x) === c).sort((a, b) => gap(a, c) - gap(b, c)); return hit.length ? hit[0].t : null; };
  for (const c of columns) {
    c.cells = body.map((r) => cellOf(r, c));
    c.head = rows.slice(0, start).flatMap((r) => r.filter((x) => x.from < c.to && x.to > c.from && (x.from > 0 || r.length === 1 || x.to > c.from)).map((x) => x.t)).join(' ');
  }
  const kept = columns.filter((c) => {
    const got = c.cells.filter((t) => t && !NIL.test(t));
    return got.length && !(got.every((t) => NOTE.test(t)) && (/\bnotes?\b/i.test(c.head) || (c === columns[0] && got.length < c.cells.length * 0.8))) && !/%|change|growth|variance/i.test(c.head);
  });
  const labels = body.map((r) => (figure(r[0].t) !== null && r.length > 1 ? '' : r[0].t));
  return kept.length ? { columns: kept, labels, lead: rows.slice(0, start).map((r) => r.map((c) => c.t).join(' ')).join(' ') } : null;
}

// Which period each column is for. `now` is the half-year's end. Several columns for one period (before one-off items,
// the items, the total): the one headed total, else the last.
function assign(columns, now, balance) {
  const [year, month] = [Number(now.slice(0, 4)), Number(now.slice(5, 7))];
  let carried = {};
  const read = columns.map((c) => {
    const d = [...c.head.matchAll(new RegExp(DATE.source, 'gi'))].pop(); // a title over every column can carry the first
    const years = [...c.head.matchAll(/\b(20\d\d)\b/g)].map((m) => Number(m[1]));
    const short = /\b(?:H1|HY|FY)\s?'?(\d\d)\b/i.exec(c.head);
    const y = years.length ? years[years.length - 1] : short ? 2000 + Number(short[1]) : null;
    const mon = d ? MONTHS.findIndex((m) => m.startsWith(d[2].toLowerCase().slice(0, 3))) + 1 : null;
    const full = FULL.test(c.head) && !/half[- ]year|six months|26 weeks/i.test(c.head);
    const own = { y, mon, full, half: HALF.test(c.head) };
    if (y === null && carried.y) return carried; // the heading sits over the first of a period's columns
    carried = own;
    return own;
  });
  const near = (a, b) => a !== null && Math.min(Math.abs(a - b), 12 - Math.abs(a - b)) <= 1;
  const kinds = read.map((r) => {
    if (r.y === null) return null;
    if (balance && r.mon === null && r.full) return 'end';
    if (balance) return r.mon === null || near(r.mon, month) ? (r.y === year ? 'now' : r.y === year - 1 ? (r.mon === null && !r.half ? 'other' : 'prior') : null) : r.y >= year - 1 ? 'end' : null;
    if (r.full || (r.mon !== null && !near(r.mon, month))) return 'end';
    return r.y === year ? 'now' : r.y === year - 1 ? 'prior' : null;
  });
  // No dates over an income statement: this half, the one before and the year, as nearly all print them.
  if (!balance && read.every((r) => r.y === null) && columns.length >= 2 && columns.length <= 3) ['now', 'prior', 'end'].slice(0, columns.length).forEach((k, i) => { kinds[i] = k; });
  // Years alone over a balance sheet: this half and the year end.
  if (kinds.includes('other')) { const alone = kinds.filter((k) => k === 'other').length === 1 && !kinds.includes('end'); kinds.forEach((k, i) => { if (k === 'other') kinds[i] = alone ? 'end' : null; }); }
  const out = {};
  for (const k of ['now', 'prior', 'end']) {
    const list = columns.filter((_, i) => kinds[i] === k);
    if (list.length) out[k] = list.find((c) => /\b(total|statutory|reported)\b/i.test(c.head) && !/before|excluding/i.test(c.head)) || list[list.length - 1];
  }
  return out;
}

const OWNERS = /owners|equity\s?-?(share)?holders|shareholders|holders of|(the )?parent|members of|equity interests/i;
const MINORITY = /non-?\s?controlling|minorit/i;
const ADJUSTED = /underlying|adjusted|headline|before|excluding|normalised|core\b|margin|EPRA|pro forma|like-for-like/i;
const DILUTED = /dilut/i;

// Rows of a statement with their figures per period: [{ label, head (the heading above), v: { now, prior, end } }].
function rowsOf(g, now, balance) {
  const cols = assign(g.columns, now, balance);
  if (!cols.now || (!balance && !cols.prior)) return null;
  let head = '';
  return g.labels.map((label, i) => {
    const raw = Object.fromEntries(Object.entries(cols).map(([k, c]) => [k, c.cells[i]]));
    const v = Object.fromEntries(Object.entries(raw).map(([k, t]) => [k, t === null ? null : figure(t)]));
    const any = Object.values(v).some((x) => x !== null);
    if (!any && label) head = label;
    return { label, head, v, raw: Object.values(raw).join(' '), any };
  });
}

function eps(rows, lead, currency) {
  const out = {};
  for (const r of rows) {
    if (!r.any) continue;
    const under = `${r.head} ${r.label}`;
    const basic = /basic/i.test(r.label) || /^(statutory |total |reported )?earnings per (ordinary )?share\b/i.test(r.label) || (/basic/i.test(r.head) && !DILUTED.test(r.label) && /continuing|total|^-? ?from|earnings|profit|^$/i.test(r.label));
    if (!basic || (DILUTED.test(r.label) && !/basic (and|&|\/) ?diluted/i.test(r.label)) || ADJUSTED.test(under) || /discontinued/i.test(r.label) && !/and discontinued/i.test(r.label) || /weighted|number|\bused\b/i.test(r.label)) continue;
    const key = /continuing/i.test(r.label) && !/discontinued/i.test(r.label) ? 'epsContinuing' : 'eps';
    if (out[key] || !Number.isFinite(r.v.now)) continue;
    const seen = `${r.raw} ${r.label} ${r.head}`;
    const whole = /\d\s?([pc]\b|¢|cts)|pence|\bcents?\b|\(p\)|\([cp]\)/i.test(seen) ? false : /[£$€]\s?\d|\([£$€]\)|\((euros?|dollars?)\)/i.test(seen) ? true : /pence|\bcents?\b/i.test(lead) ? false : currency !== 'GBP' && Math.abs(r.v.now) < 10;
    out[key] = Object.fromEntries(Object.entries(r.v).map(([k, x]) => [k, x === null ? null : whole ? x : x / 100]));
    const printed = r.raw.match(/\d+(?:\.\d+)?/g) || ['0'];
    out[`${key}Decimals`] = Math.max(...printed.map((s) => (s.split('.')[1] || '').length)) + (whole ? 0 : 2);
  }
  return out;
}

const camel = (s) => s.replace(/[^A-Za-z ]/g, ' ').replace(/\s+/g, ' ').trim().split(' ').map((w) => w[0]?.toUpperCase() + w.slice(1).toLowerCase()).join('');
// Labels -> the standard tags lib/valuation.js looks for; anything else keeps its words.
function tagOf(label, statement) {
  if (statement === 'balance') {
    if (/^(cash and (cash equivalents?|short[- ]term deposits|bank balances|deposits|cash deposits)|cash at bank|cash$|cash, |net cash and cash equivalents|cash and equivalents)/i.test(label)) return 'ifrs-full:CashAndCashEquivalents';
    if (/^loans?( and overdrafts?)?$/i.test(label)) return 'x:LoansReceived';
    if (/^intangible|goodwill and .*intangible|^other intangible/i.test(label)) return 'ifrs-full:IntangibleAssets';
  }
  return `x:${camel(label)}`;
}

// A half-year announcement -> { period_end, currency, scale, now, prior, end }: flows and balances for the half-year, the
// flows of the same half a year before, and the last year end as this report prints it. Throws when it can't be told.
function read(html, filed) {
  // 30.6.26 and June 30, 2026 -> 30 June 2026.
  html = html.replace(/\b(\d{1,2})[./](\d{1,2})[./](?:20)?(\d\d)\b(?![.\d])/g, (m, d, mon, y) => (MONTHS[mon - 1] && d > 0 && d <= 31 ? `${d} ${MONTHS[mon - 1]} 20${y}` : m))
    .replace(new RegExp(`\\b(${MONTHS.join('|')})\\s+(\\d{1,2}),?\\s+(20\\d\\d)`, 'gi'), '$2 $1 $3');
  html = html.replace(/<!--[\s\S]*?-->|<(style|script)\b[\s\S]*?<\/\1>/gi, '');
  const all = text(html);
  // Its period: the date most often given for the half-year, among those in the nine months before it was filed.
  const dates = new Map();
  for (const m of all.matchAll(new RegExp(`(?:months|half[- ]?year|weeks|period|half)\\b[^.]{0,25}?(?:ended|ending|to)\\s+(?:on\\s+)?${DATE.source}`, 'gi'))) {
    if (!m[3]) continue;
    const iso = `${m[3]}-${String(MONTHS.findIndex((x) => x.startsWith(m[2].toLowerCase().slice(0, 3))) + 1).padStart(2, '0')}-${m[1].padStart(2, '0')}`;
    const age = (Date.parse(filed) - Date.parse(iso)) / 86400000;
    if (age > 0 && age < 200) dates.set(iso, (dates.get(iso) || 0) + 1);
  }
  const period_end = [...dates].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!period_end) throw new Error("The half-year's end date wasn't found.");

  const tables = tablesOf(html);
  const say = (rows) => rows.map((r) => r[0].t).join('\n');
  const balanceGood = ({ rows }) => rows.some((r) => r.any && r.v.end !== undefined);
  const parsed = (hit, balance) => {
    if (!hit) return null;
    // The heading row may be only on the first table, on a grid the others don't share.
    const parts = tables.slice(hit.i, hit.i + hit.n).map((t) => grid(t.rows)).filter(Boolean);
    let last = null;
    const rows = parts.flatMap((g) => {
      if (last && g.columns.length === last.length && !assign(g.columns, period_end, balance).now) g.columns.forEach((c, k) => { c.head = last[k].head; });
      const got = rowsOf(g, period_end, balance);
      if (got) last = g.columns;
      return got || [];
    });
    return rows.length ? { rows, lead: parts.map((g) => `${g.lead} ${g.columns.map((c) => c.head).join(' ')}`).join(' ') } : null;
  };
  const find = (tests, min, avoid, good) => {
    const hits = [];
    for (let i = 0; i < tables.length; i++) {
      // A statement can run over a page break into the next table or two.
      for (let n = 1; n <= 3 && i + n <= tables.length; n++) {
        const rows = tables.slice(i, i + n).flatMap((t) => t.rows);
        const words = say(rows);
        const score = tests.filter((re) => re.test(words)).length - (avoid && avoid.test(words) ? 2 : 0) - (n - 1) * 0.5;
        if (score >= min) hits.push({ i, n, score });
      }
    }
    // The best match that can be read: a review table can hold the same words with other columns.
    for (const hit of hits.sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 12)) { const got = parsed(hit, good === balanceGood); if (got && good(got)) return got; }
    return null;
  };
  const revenueRow = (r) => /^(total |group |consolidated )*(revenues?|turnover|sales( revenue)?)\b/i.test(r.label) && !ADJUSTED.test(r.label) && !/other|cost/i.test(r.label);
  const incomeGood = ({ rows }) => { const rev = rows.filter((r) => r.any && revenueRow(r)); return !rev.length || rev.some((r) => r.v.now && r.v.prior); };
  const balance = find([/^total assets/im, /^net assets|^total equity/im, /^(trade|inventor|current assets)/im, /^cash/im, /share capital|ordinary shares|called up/im, /retained|reserves/im, /liabilities/i], 4, /^(operating profit|revenue|at 1 )/im, balanceGood);
  const income = find([/^(group |total |consolidated )?(revenue|turnover|sales|net interest income|total (operating )?income)/im, /operating (profit|loss)|(profit|loss)[^\n]* from operations/i, /(profit|loss)[^\n]*before (income )?tax/i, /tax/i, /(profit|loss)[^\n]*(for the|after tax)/i, /basic/i, /dilut/i, /(cost of sales|expense|costs|finance)/i], 5, /^(total assets|net assets|share capital|cash (flows?|generated))/im, incomeGood);
  const cash = find([/operating activities/i, /investing activities/i, /financing activities/i, /^(net )?(increase|decrease|\(decrease)/im, /purchase|acquisition/i, /dividend/i], 4, null, () => true);
  if (!balance) throw new Error("The balance sheet couldn't be read.");
  if (!income) throw new Error("The income statement couldn't be read.");

  const unitText = `${balance.lead} ${income.lead}`;
  const unit = /([£$€])\s?'?’?‘?\s?(m\b|million|bn|billion|0{3})/i.exec(unitText) || /()\b(million|0{3})\b/i.exec(unitText) || /([£$€])\s?(m\b|million|’?'?000)/i.exec(all.slice(0, 60000));
  if (!unit) throw new Error("Whether figures are in thousands or millions wasn't found.");
  const scale = /^0/.test(unit[2].replace(/['’]/g, '')) ? 1e3 : /^b/i.test(unit[2]) ? 1e9 : 1e6;
  const sign = unit[1] || (/[£$€]/.exec(unitText) || /[£$€]/.exec(all) || ['£'])[0];
  const currency = { '£': 'GBP', $: 'USD', '€': 'EUR' }[sign];

  const out = { period_end, currency, scale };
  const KEYS = ['now', 'prior', 'end'];
  for (const k of KEYS) out[k] = {};
  const put = (key, row) => { for (const k of KEYS) if (row && Number.isFinite(row.v[k])) out[k][key] = row.v[k] * scale; };
  // Up to the comprehensive income, which repeats the profit's split with other figures.
  const stop = income.rows.findIndex((r, i) => i > 3 && /comprehensive/i.test(r.label));
  const top = (stop > 0 ? income.rows.slice(0, stop) : income.rows).filter((r) => r.any);
  const plain = (re, not = ADJUSTED) => top.filter((r) => re.test(r.label) && !not.test(r.label)).sort((a, b) => a.label.length - b.label.length)[0];
  put('revenue', top.find((r) => revenueRow(r) && r.v.now));
  put('ebit', plain(/^(total |group |statutory |consolidated )*(\(?(profit|loss)\)?[ /]*(and |or )?)*\(?(operating (profit|loss|\(loss\))|profit from operations|(profit|loss)[^a-z]*(loss|profit)?\)? from (operations|operating)|(profit|loss) (before|on) .*operating)/i, /underlying|adjusted|headline|before|excluding|margin|discontinued|associates|joint/i));
  const profitRow = (r) => /profit|loss|earnings|income/i.test(r.label) || /attributable/i.test(r.head) || /attributable/i.test(r.label);
  put('profit', top.find((r) => OWNERS.test(r.label) && !MINORITY.test(r.label) && profitRow(r) && !ADJUSTED.test(r.label) && !/continuing|per (ordinary )?share|basic|dilut|equity.accounted/i.test(r.label)));
  put('minorityProfit', top.find((r) => MINORITY.test(r.label) && !/before|excluding|continuing/i.test(r.label)));
  put('profitTotal', plain(/^(net )?\(?(profit|loss)\b.*(for the|after tax|period)|^net income$|^(net )?(profit|earnings)$/i, /underlying|adjusted|headline|before|excluding|continuing|attributable|owners|per share/i));
  // Earnings per share: with the income statement, else the first note that has it.
  let shares = eps(income.rows, income.lead, currency);
  for (let i = 0; i < tables.length && !shares.eps && !shares.epsContinuing; i++) {
    if (!/basic/i.test(say(tables[i].rows))) continue;
    const g = grid(tables[i].rows);
    const rows = g && rowsOf(g, period_end, false);
    if (rows) shares = eps(rows, g.lead, currency);
  }
  for (const key of ['eps', 'epsContinuing']) for (const k of KEYS) if (shares[key] && Number.isFinite(shares[key][k])) { out[k][key] = shares[key][k]; out[k][`${key}Error`] = 0.5 * 10 ** -shares[`${key}Decimals`] / Math.abs(shares[key][k] || 1); }

  const sheet = balance.rows.filter((r) => r.any);
  const equityFrom = sheet.filter((r) => !/liabilities|assets less/i.test(r.label));
  put('equityOwners', equityFrom.find((r) => OWNERS.test(r.label) && !MINORITY.test(r.label) && /equity|funds|attributable|interests/i.test(r.label) && !/loan|payable|due/i.test(r.label)));
  put('equityTotal', equityFrom.find((r) => /^total (shareholders?.? |group )?(equity|(shareholders.? )?funds)( \(?deficit\)?)?$|^(net assets|total equity|equity)$/i.test(r.label.replace(/[^A-Za-z' ]/g, '').trim())) || equityFrom.find((r) => /^(total equity|net assets|net \(?liabilities)/i.test(r.label)));

  // The same reading of debt, cash, depreciation and dividends as an annual report gets.
  const kind = (r) => (!r.label || /^(total|net) /i.test(r.label) || /^net (cash|debt)/i.test(r.label) ? 'subtotal' : 'line');
  const lines = (part, statement, k) => (part ? part.rows.filter((r) => r.any).map((r) => ({ statement, label: r.label, concept: tagOf(r.label, statement), kind: kind(r), value: Number.isFinite(r.v[k]) ? r.v[k] * scale : null })) : []);
  for (const k of KEYS) {
    const own = [...lines(balance, 'balance', k), ...lines(cash, 'cashflow', k), ...lines(income, 'income', k)];
    // Two rows can share a label (borrowings due now and later): both count.
    const used = new Map();
    for (const l of own) { const id = `${l.statement}|${l.concept}`; const n = used.get(id) || 0; used.set(id, n + 1); if (n && !/^ifrs/.test(l.concept)) l.concept += '_'.repeat(n); }
    const { ebit, minorities, ...more } = valuation.inputs(own);
    Object.assign(out[k], more, minorities === undefined ? {} : { minorityEquity: minorities });
  }
  for (const k of KEYS) for (const [key, v] of Object.entries(out[k])) if (v === undefined || !Number.isFinite(v) || (v === 0 && /^(revenue|profit|profitTotal|eps|epsContinuing|equityOwners|equityTotal)$/.test(key))) delete out[k][key];
  if (out.now.equityOwners === undefined && out.now.equityTotal === undefined) throw new Error("Equity wasn't found on the balance sheet.");
  return out;
}

module.exports = { READER_VERSION, MAX_BYTES, isHalfYearUrl, textOf: text, read, figure, tablesOf };
