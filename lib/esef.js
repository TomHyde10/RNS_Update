// ESEF annual reports (ADR-018, ADR-024): the FCA serves them as a zip report package holding one
// inline-XBRL .xhtml and the company's linkbases. buildStatements() rebuilds the income statement,
// balance sheet and cash flow as printed: the statement's own table rows, in order, with the printed
// label, the printed sign (brackets) and each tagged number in its column. The presentation linkbase
// says which concepts belong to each statement; the calculation linkbase says which lines a total adds up.
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { Readable, Writable } = require('stream');
const { pipeline } = require('stream/promises');
const { isFcaArtefactUrl } = require('./figures');
const { checkSums, checkContent, missingParts, SIGNED, STATEMENT_KEYS, STATEMENT_TITLES } = require('./reportedStatements');

// Bump when a change to the builder changes what it reads from a filing (ADR-030): statements built by an older
// version are offered for rebuilding in the Statement builds panel. 1 = as-written builder with converted-PDF pages.
// 2 = DataTracks pages, two-page spreads, suffixed pdf2htmlEX classes, labels sharing a div with numbers, entity fix,
// private-use glyphs read as words, and any other layout read in document order. 3 = per-share amounts with currency.
// 4 = dot decimals under a comma-decimal tag, brackets in their own cell, the fullest table run not the first, no
// changes-in-equity rows (ADR-039). 5 = the period is the latest column, not the first (ASML prints the oldest first).
// 6 = a role split over several links read whole, more role names, text in clip boxes, a warning on a statement that looks
// incomplete (ADR-044), and the checks behind the grades (ADR-045). 7 = statements that go on past another table or share
// their second page, tables printed in two halves side by side, earnings per share printed after the comprehensive
// income, and rows a filer tagged with the wrong dates placed as printed (ADR-059).
const BUILDER_VERSION = 7;

const MAX_ZIP_BYTES = 60 * 1024 * 1024; // held whole up to here; above it, read in parts (remoteZip)
const MAX_PACKAGE_BYTES = 400 * 1024 * 1024; // Harbour Energy 2025: 255 MB, nearly all of it pictures
const MAX_REPORT_BYTES = 600 * 1024 * 1024; // inflated, pictures included: they are dropped as they arrive
const MAX_TEXT_BYTES = 60 * 1024 * 1024; // without them: what is held
const TIMEOUT_MS = 90000;
const LARGE_TIMEOUT_MS = 5 * 60000;

// An ESEF report package: .zip, or .xbri, the report-package extension some filers now use (BAT 2025); same zip inside.
const isEsefUrl = (url) => isFcaArtefactUrl(url) && /\.(zip|xbri)$/i.test(new URL(url).pathname);

// Zip -> { report, pre, cal, lab }: the largest .xhtml/.html under reports/ and the text of each
// presentation, calculation and label linkbase.
// shortcut: no ZIP64 (entries over 4 GB); ESEF packages are tens of MB.
// `source`: a Buffer, or { size, read(from, to), stream(from, to) } for a package too large to hold (`to` exclusive).
async function readZip(source) {
  const zip = Buffer.isBuffer(source) ? { size: source.length, read: async (from, to) => source.subarray(from, to), stream: async (from, to) => [source.subarray(from, to)] } : source;
  const tail = await zip.read(Math.max(0, zip.size - 65557), zip.size);
  let eocd = -1;
  for (let i = tail.length - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file.');
  const count = tail.readUInt16LE(eocd + 10);
  const start = tail.readUInt32LE(eocd + 16);
  if (start >= zip.size) throw new Error('Damaged zip directory.');
  const buf = await zip.read(start, zip.size);
  let p = 0;
  let best = null;
  const linkbases = { pre: [], cal: [], lab: [] };
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip directory.');
    const entry = { method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), usize: buf.readUInt32LE(p + 24), local: buf.readUInt32LE(p + 42) };
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (/(^|\/)reports\/[^/]+\.x?html?$/i.test(name) && (!best || entry.usize > best.usize)) best = entry;
    const kind = /_(pre|cal|lab)[^/]*\.xml$/i.exec(name);
    if (kind) linkbases[kind[1].toLowerCase()].push(entry);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (!best) throw new Error('No inline XBRL report found in this zip.');
  if (best.usize > MAX_REPORT_BYTES) throw new Error('The report in this zip is too large to read.');
  const text = async (list) => { const out = []; for (const e of list) out.push(await entryText(zip, e)); return out; };
  return { report: await entryText(zip, best), pre: await text(linkbases.pre), cal: await text(linkbases.cal), lab: await text(linkbases.lab) };
}

// An entry's text with embedded images (base64 data: URIs) cut out as it is inflated, so a report that is mostly
// pictures (Shell 2025: 106 MB inflated, 16 MB without them) is never held whole.
async function entryText(zip, e) {
  if (e.method !== 0 && e.method !== 8) throw new Error(`Unsupported zip compression (${e.method}).`);
  const head = await zip.read(e.local, e.local + 30);
  const start = e.local + 30 + head.readUInt16LE(26) + head.readUInt16LE(28);
  const drop = dataUriDropper();
  let total = 0;
  const keep = new Writable({
    write(chunk, encoding, done) {
      total += chunk.length;
      if (total > MAX_REPORT_BYTES) return done(new Error('The report in this zip is too large to read.'));
      drop.push(chunk);
      return done(drop.size() > MAX_TEXT_BYTES ? new Error('The report in this zip is too large to read, even without its pictures.') : null);
    },
  });
  const packed = Readable.from(await zip.stream(start, start + e.csize), { objectMode: false });
  await pipeline(...(e.method === 0 ? [packed, keep] : [packed, zlib.createInflateRaw(), keep]));
  // latin1 keeps one byte per character (utf8 text with £ or curly quotes becomes a two-byte string, doubling
  // memory). Tags, attributes and numbers are ASCII, so nothing the parser reads changes.
  return drop.end().toString('latin1');
}

// A package on the FCA's site read in parts, for readZip.
function remoteZip(url, size) {
  const part = async (from, to) => {
    let res;
    try {
      res = await fetch(url, { redirect: 'manual', headers: { range: `bytes=${from}-${to - 1}` }, signal: AbortSignal.timeout(LARGE_TIMEOUT_MS) });
    } catch (err) {
      throw new Error(`Couldn't reach the FCA: ${err.message || err}`);
    }
    if (res.status === 206) return res;
    await res.body?.cancel();
    throw new Error(`The FCA returned ${res.status} for part of this link.`);
  };
  return { size, read: async (from, to) => Buffer.from(await (await part(from, to)).arrayBuffer()), stream: async (from, to) => (await part(from, to)).body };
}

// Takes bytes in chunks and keeps all but the base64 payload after each ";base64," marker.
const B64 = new Uint8Array(256);
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\r\n') B64[c.charCodeAt(0)] = 1;
const MARKER = Buffer.from(';base64,');
function dataUriDropper() {
  const kept = [];
  let size = 0;
  const hold = (bytes) => { size += bytes.length; kept.push(Buffer.from(bytes)); };
  let carry = Buffer.alloc(0); // the end of a chunk that may be the start of a marker
  let inData = false;
  return {
    push(chunk) {
      const bytes = carry.length ? Buffer.concat([carry, chunk]) : chunk;
      carry = Buffer.alloc(0);
      let i = 0;
      while (i < bytes.length) {
        if (inData) {
          while (i < bytes.length && B64[bytes[i]]) i++;
          if (i < bytes.length) inData = false;
          continue;
        }
        const at = bytes.indexOf(MARKER, i);
        if (at < 0) {
          const keepTo = Math.max(i, bytes.length - (MARKER.length - 1));
          hold(bytes.subarray(i, keepTo));
          carry = Buffer.from(bytes.subarray(keepTo));
          break;
        }
        hold(bytes.subarray(i, at + MARKER.length));
        i = at + MARKER.length;
        inData = true;
      }
    },
    size: () => size,
    end() {
      kept.push(carry);
      return Buffer.concat(kept);
    },
  };
}

const attr = (s, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(s);
  return m ? m[1] : null;
};
const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘',
  ldquo: '“', rdquo: '”', hellip: '…', bull: '•', minus: '−', shy: '' };
// A character code outside Unicode (a malformed filing) stays as written rather than failing the whole build.
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') {
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});
// A printed negative in a table cell's text: a bracket before the first digit, or a minus right against it ("-12.3",
// "−12.3"). Not a dash with a space after it, which is a nil ("–") in a cell some layouts merge with the next number;
// in the raw-text readers only a bracket counts, for the same reason (459 real filings print no other negatives).
const NEGATIVE_CELL = /^[^\d(\-\u2212]*(?:\(|[-\u2212]\d)/;

// Report text is read as latin1 (see entryText); re-read it as utf8 for display text.
const utf8 = (s) => Buffer.from(s, 'latin1').toString('utf8');
// Block tags separate words; inline tags (spacer spans in PDF-converted reports) don't.
// Entities are decoded after the utf8 re-read: decoding first would turn "&#163;" into a lone latin1 byte, then garble it.
const cleanText = (html) => decode(utf8(html.replace(/<\/?(?:div|p|br|td|th|tr|li|table)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')))
  .replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+([,.:;])/g, '$1').trim();

// A locator href ends in #prefix_Name (the schema element id) -> "prefix:Name".
const qnameOf = (href) => {
  const id = (href || '').split('#')[1] || '';
  const i = id.indexOf('_');
  return i > 0 ? `${id.slice(0, i)}:${id.slice(i + 1)}` : id;
};

// Presentation or calculation links -> [{ role, concepts: Set, arcs: [{ from, to, order, weight }] }], one per role: some
// filers split a statement over several links of the same role (current assets, equity...).
function parseLinks(xmls, tag) {
  const links = [];
  const re = new RegExp(`<(?:\\w+:)?${tag}\\b([^>]*)>([\\s\\S]*?)<\\/(?:\\w+:)?${tag}>`, 'g');
  for (const xml of xmls) {
    for (const m of xml.matchAll(re)) {
      const locs = {};
      for (const l of m[2].matchAll(/<(?:\w+:)?loc\b([^>]*)>/g)) locs[attr(l[1], 'xlink:label')] = qnameOf(attr(l[1], 'xlink:href'));
      const arcs = [];
      for (const a of m[2].matchAll(/<(?:\w+:)?(?:presentation|calculation)Arc\b([^>]*)>/g)) {
        const from = locs[attr(a[1], 'xlink:from')];
        const to = locs[attr(a[1], 'xlink:to')];
        if (from && to) arcs.push({ from, to, order: Number(attr(a[1], 'order') || 0), weight: Number(attr(a[1], 'weight') || 1) });
      }
      const role = attr(m[1], 'xlink:role') || '';
      let link = links.find((l) => l.role === role);
      if (!link) links.push(link = { role, concepts: new Set(), arcs: [] });
      for (const c of Object.values(locs)) link.concepts.add(c);
      link.arcs.push(...arcs);
    }
  }
  return links;
}

// Label linkbases -> qname -> standard label (the company's own extension and member names).
function parseLabels(xmls) {
  const out = {};
  for (const xml of xmls) {
    const locs = {};
    for (const l of xml.matchAll(/<(?:\w+:)?loc\b([^>]*)>/g)) locs[attr(l[1], 'xlink:label')] = qnameOf(attr(l[1], 'xlink:href'));
    const texts = {};
    for (const l of xml.matchAll(/<(?:\w+:)?label\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?label>/g)) {
      const role = attr(l[1], 'xlink:role') || '';
      if (/\/role\/label$/.test(role)) texts[attr(l[1], 'xlink:label')] = utf8(decode(l[2])).trim();
    }
    for (const a of xml.matchAll(/<(?:\w+:)?labelArc\b([^>]*)>/g)) {
      const q = locs[attr(a[1], 'xlink:from')];
      const t = texts[attr(a[1], 'xlink:to')];
      if (q && t && !out[q]) out[q] = t;
    }
  }
  return out;
}

// Inline XBRL -> { contexts, units, facts }. Regex-based: ESEF files are machine-written.
// Facts keep their position, so the table row and cell holding each one can be found.
function parseIxbrl(html) {
  const contexts = {};
  for (const m of html.matchAll(/<(?:\w+:)?context\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?context>/g)) {
    const body = m[2];
    const get = (tag) => { const t = new RegExp(`<(?:\\w+:)?${tag}>\\s*([^<\\s]+)`).exec(body); return t ? t[1] : null; };
    const dims = [...body.matchAll(/<(?:\w+:)?explicitMember\b([^>]*)>\s*([^<\s]+)/g)].map((d) => [attr(d[1], 'dimension'), d[2]]).sort();
    contexts[attr(m[1], 'id')] = { start: get('startDate'), end: get('endDate'), instant: get('instant'), dims, typed: /<(?:\w+:)?typedMember\b/.test(body) };
  }
  const units = {};
  for (const m of html.matchAll(/<(?:\w+:)?unit\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?unit>/g)) {
    const measures = [...m[2].matchAll(/<(?:\w+:)?measure>\s*([^<\s]+)/g)].map((x) => x[1]);
    units[attr(m[1], 'id')] = { currency: (measures.find((x) => /^iso4217:/i.test(x)) || '').replace(/^iso4217:/i, '').toUpperCase(), perShare: measures.some((x) => /:shares$/.test(x)) && measures.length > 1, shares: measures.length === 1 && /:shares$/.test(measures[0]) };
  }
  const facts = [];
  for (const m of html.matchAll(/<ix:nonFraction\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ix:nonFraction>)/g)) {
    const a = m[1];
    if (/\bxsi:nil\s*=\s*"true"/.test(a)) continue;
    const shown = shownNumber(attr(a, 'format') || '', (m[2] || '').replace(/<[^>]*>/g, ''));
    if (shown === null) continue;
    facts.push({ name: attr(a, 'name'), context: attr(a, 'contextRef'), unit: attr(a, 'unitRef'), scale: Number(attr(a, 'scale') || 0), negative: attr(a, 'sign') === '-', shown, pos: m.index, end: m.index + m[0].length });
  }
  return { contexts, units, facts };
}

// The number as displayed (no sign, no scale), or null.
function shownNumber(format, text) {
  if (/zero|dash|nocontent/i.test(format)) return 0;
  // A dot without exactly three digits after it can't separate thousands: the number is tagged comma-decimal but printed
  // with a decimal point ("9.1" was read as 91).
  const comma = /comma-?decimal|numcommadecimal/i.test(format) && !/\.(?!\d{3}(?!\d))/.test(text.replace(/[^0-9.,]/g, ''));
  const digits = text.replace(comma ? /[^0-9,]/g : /[^0-9.]/g, '').replace(',', '.');
  const v = parseFloat(digits);
  return Number.isFinite(v) ? v : null;
}

// Which presentation role holds each statement: role names (ProfitOrLoss...) or ESMA role numbers, tested on the role's
// last part with its punctuation removed ("consolidated-income-statement", "role-310000").
const ROLE_TESTS = {
  income: [/ProfitOrLoss|IncomeStatement|StatementOfIncome|^ProfitLoss$|^Pnl$|role3[12]0000/i, /ComprehensiveIncome|role4[12]0000/i],
  balance: [/FinancialPosition|BalanceSheet|role2[12]0000/i],
  cashflow: [/CashFlow|role5[12]0000/i],
};
// Some filers file a statement under another's name (Shell's balance sheet is in a comprehensive income role): with no role
// by name, the largest one holding the concept only that statement totals to.
const ROLE_ANCHORS = { balance: ['ifrs-full:EquityAndLiabilities', 'ifrs-full:Assets'], cashflow: ['ifrs-full:CashFlowsFromUsedInOperatingActivities'] };
const parentCompany = /parent|\bcompany(?!.*group)/i;
const STRUCTURE = /(Abstract|Table|Axis|Member|LineItems|Domain)$/;

function findRole(links, key) {
  for (const test of ROLE_TESTS[key]) {
    const hits = links.filter((l) => test.test(l.role.split('/').pop().replace(/[^A-Za-z0-9]/g, '')) && l.concepts.size > 3);
    const group = hits.find((l) => !parentCompany.test(l.role.split('/').pop()));
    if (group || hits[0]) return group || hits[0];
  }
  for (const anchor of ROLE_ANCHORS[key] || []) {
    const hits = links.filter((l) => l.concepts.has(anchor)).sort((a, b) => b.concepts.size - a.concepts.size);
    if (hits[0]) return hits[0];
  }
  return null;
}

const DAY = 86400000;
const plusDays = (d, n) => new Date(new Date(`${d}T00:00:00Z`).getTime() + n * DAY).toISOString().slice(0, 10);
const months = (start, end) => Math.round((new Date(end) - new Date(start)) / (30.44 * DAY));

// Parsed report + linkbases -> { period_end, period_type, currency, scale, statements, warnings }.
function buildStatements(html, { pre, cal, lab }) {
  // A share's nominal value tagged inside a label ("Basic earnings per $0.25 Ordinary Share") is not the line's figure.
  // From the inside out: AstraZeneca tags it three times over.
  const parValue = /<ix:nonFraction\b[^>]*:ParValuePerShare"[^>]*>([^<]*)<\/ix:nonFraction>/g;
  while (html.search(parValue) >= 0) html = html.replace(parValue, '$1');
  const { contexts, units, facts } = parseIxbrl(html);
  const preLinks = parseLinks(pre, 'presentationLink');
  const calLinks = parseLinks(cal, 'calculationLink');
  const labels = parseLabels(lab);
  // Changes-in-equity figures are tagged with a component of equity; the balance sheet's own are not.
  const equityPart = (f) => ((contexts[f.context] || {}).dims || []).find(([d]) => /:ComponentsOfEquityAxis$/.test(d))?.[1];
  // Tables of one statement sit together. Pages are one table each; HTML can have layout tables in between.
  let maxGap = 5;
  let tables = [...html.matchAll(/<table\b[\s\S]*?<\/table>/g)].map((m) => ({ start: m.index, end: m.index + m[0].length, rows: splitSpread(tableRows(m), 0, 0.5) }));
  // Some reports are converted PDFs: each page is a "table" whose rows are text sharing a baseline. They can still
  // have a few real tables elsewhere, so go by where the tagged numbers are, not by whether any table exists.
  // shortcut: a report with some statements in tables and others as positioned text reads only one kind; none seen yet.
  const inTables = facts.filter((f) => tables.some((tb) => f.pos >= tb.start && f.pos < tb.end)).length;
  if (inTables < facts.length / 2) {
    const pages = pageTables(html, Object.values(labels).join(' '));
    if (pages.length) { tables = pages; maxGap = 1; }
  }
  // Facts are in document order; attach each to its table.
  let t = 0;
  for (const f of facts) {
    while (t < tables.length && tables[t].end < f.pos) t++;
    f.table = t < tables.length && tables[t].start <= f.pos ? t : -1;
  }
  const byTable = new Map();
  for (const f of facts) if (f.table >= 0) (byTable.get(f.table) || byTable.set(f.table, []).get(f.table)).push(f);
  const tablesWithFacts = [...byTable.keys()].sort((a, b) => a - b);

  const warnings = [];
  const statements = {};
  const used = new Set();
  let currency = null;
  const scales = [];
  for (const key of STATEMENT_KEYS) {
    const role = findRole(preLinks, key);
    if (!role) { warnings.push(`${STATEMENT_TITLES[key]}: no presentation role found in the filing.`); continue; }
    const concepts = new Set([...role.concepts].filter((c) => !STRUCTURE.test(c)));
    const qualifies = (ti) => {
      const fs = byTable.get(ti);
      const inRole = fs.filter((f) => concepts.has(f.name) && !equityPart(f)).length;
      return inRole >= 3 && inRole / fs.length >= 0.5;
    };
    // Runs of tables that are mostly its concepts; the statement is the one with the most of them (the first, if equal),
    // so a contents or highlights page before it doesn't win.
    const runs = [];
    for (const ti of tablesWithFacts) {
      if (used.has(ti) || !qualifies(ti)) continue;
      const run = runs[runs.length - 1];
      const last = run && run[run.length - 1];
      const broken = !run || ti - last > maxGap || tablesWithFacts.some((x) => x > last && x < ti);
      if (broken) runs.push([ti]); else run.push(ti);
    }
    const distinct = (list) => new Set(list.filter((f) => concepts.has(f.name) && !equityPart(f)).map((f) => f.name)).size;
    const size = (run) => distinct(run.flatMap((ti) => byTable.get(ti)));
    let run = runs.reduce((best, r) => (!best || size(r) > size(best) ? r : best), null);
    let rows = run && run.flatMap((ti) => readRows(tables[ti], byTable.get(ti)));
    // The statement can go on past a table of something else (Glencore), or on a page it shares with the changes in
    // equity (Speedy Hire): a table just after it is its next part if it is mostly the statement's concepts not seen yet.
    if (run) {
      const seen = new Set(rows.flatMap((r) => r.facts.map((e) => e.fact.name)));
      for (const ti of tablesWithFacts) {
        const last = run[run.length - 1];
        if (ti <= last || used.has(ti)) continue;
        if (ti - last > maxGap) break;
        const more = readRows(tables[ti], byTable.get(ti)).filter((r) => !r.facts.some((e) => equityPart(e.fact)));
        const own = more.flatMap((r) => r.facts.map((e) => e.fact.name));
        const fresh = new Set(own.filter((n) => concepts.has(n) && !seen.has(n)));
        if (fresh.size < 3 || own.filter((n) => fresh.has(n)).length < own.length / 2) continue;
        run.push(ti);
        rows.push(...more);
        own.forEach((n) => seen.add(n));
      }
    }
    // Tables holding under half of its concepts may be a note (Xaar's earnings per share), the statement being laid out
    // some other way: take the reading in document order if that finds more lines.
    if (!run || size(run) < distinct(facts) / 2) {
      const inOrder = documentRows(html, facts, concepts, contexts);
      const count = (rs) => (rs || []).filter((r) => r.facts.length).length;
      if (count(inOrder) > count(rows)) { rows = inOrder; run = null; }
      if (!rows) { warnings.push(`${STATEMENT_TITLES[key]}: its numbers aren't laid out in a table the server can read.`); continue; }
    }
    if (run) run.forEach((ti) => used.add(ti));
    if (key === 'income' && !rows.some(hasEps)) rows.push(...epsRows(rows, tables, byTable, maxGap));
    // A page can hold the end of the changes in equity as well: its rows have two or more components of equity.
    rows = rows.filter((r) => new Set(r.facts.map((e) => equityPart(e.fact)).filter(Boolean)).size < 2);
    const built = toStatement(key, rows, { contexts, units, labels, calc: calLinks.find((l) => l.role === role.role) });
    statements[key] = built.statement;
    const missing = missingParts(key, built.statement);
    if (missing) warnings.push(`${STATEMENT_TITLES[key]}: looks incomplete (${missing}); check it against the report.`);
    warnings.push(...built.warnings);
    currency = currency || built.currency;
    scales.push(...built.scales);
  }
  if (!statements.income) throw new Error(`No income statement could be read from this filing. ${warnings.join(' ')}`.trim());
  // The latest column, not the first: some companies (ASML) print the oldest year first.
  const cur = statements.income.columns.reduce((a, c) => (c.period_end > a.period_end ? c : a));
  const period = cur.period_start ? months(cur.period_start, cur.period_end) : 12;
  const scale = mode(scales);
  return {
    period_end: cur.period_end,
    period_type: period > 9 ? 'annual' : 'half-year',
    currency,
    scale: 10 ** scale,
    statements,
    warnings,
  };
}

const hasEps = (r) => r.facts.some((e) => /:(?:Basic|Diluted)\w*LossPerShare/.test(e.fact.name));
// Earnings per share printed apart from the income statement, after (or before) the comprehensive income: the lines from
// the nearest table that has them, up to three tables or one page away.
function epsRows(rows, tables, byTable, maxGap) {
  const at = rows.flatMap((r) => r.facts.map((e) => e.fact.table)).filter((t) => t >= 0);
  if (!at.length) return [];
  const last = Math.max(...at);
  for (const ti of maxGap > 1 ? [last, last + 1, last + 2, last + 3, Math.min(...at) - 1] : [last, last + 1]) {
    const found = byTable.has(ti) ? readRows(tables[ti], byTable.get(ti)).filter(hasEps) : [];
    if (found.length) return found;
  }
  return [];
}

const mode = (xs) => {
  const n = new Map();
  for (const x of xs) n.set(x, (n.get(x) || 0) + 1);
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? 0;
};

// An HTML table -> rows of cells [{ start, end, text, x }] (positions in the report; x = column, counting spans).
function tableRows(m) {
  return [...m[0].matchAll(/<tr\b[\s\S]*?<\/tr>/g)].map((r) => {
    const rowStart = m.index + r.index;
    let next = 0;
    return [...r[0].matchAll(/<t[dh]\b[^>]*?(?:\/>|>([\s\S]*?)<\/t[dh]>)/g)].map((c) => {
      const start = rowStart + c.index;
      const x = next;
      next += Number(/^<t[dh]\b[^>]*?\bcolspan\s*=\s*"(\d+)"/i.exec(c[0])?.[1]) || 1;
      return { start, end: start + c[0].length, text: cleanText(c[1] || ''), x };
    });
  });
}

// Converted-PDF pages, two styles: pdf2htmlEX (<div id="pfN">, text divs placed by CSS classes xNN = left, yNN = bottom)
// and DataTracks (<div class="page" id="pageN">, text divs with left/bottom in their own style attribute).
// Text inside a clip box (<div class="c xN yN ...">) is placed from the box's corner, so the box's position is added.
function pageTables(html, labelText = '') {
  // Built once, and only for a report that has a private-use glyph.
  let words = null;
  const vocab = { words: () => words || (words = vocabulary(html, labelText)), votes: new Map() };
  const px = (axis) => {
    const out = {};
    for (const m of html.matchAll(new RegExp(`\\.(${axis}[0-9a-f]+(?:_\\d+)?)\\{${axis === 'x' ? 'left' : 'bottom'}:(-?[\\d.]+)px;?\\}`, 'g'))) out[m[1]] = Number(m[2]);
    return out;
  };
  const left = px('x');
  const bottom = px('y');
  const starts = [...html.matchAll(/<div (?:id="pf[0-9a-f]+(?:_\d+)?"|class="pf[^"]*" id="pf[0-9a-f]+(?:_\d+)?"|class="page" id="page\d+")/g)].map((m) => m.index);
  return starts.map((start, i) => {
    const end = i + 1 < starts.length ? starts[i + 1] : html.length;
    const page = html.slice(start, end);
    const lines = new Map();
    const boxes = clipBoxes(page).map((b) => ({ ...b, x: left[b.cls.find((c) => c in left)] || 0, y: bottom[b.cls.find((c) => c in bottom)] || 0 }));
    let at = 0;
    for (const m of textDivs(page)) {
      while (at < boxes.length && boxes[at].end <= m.index) at++;
      const box = at < boxes.length && boxes[at].start < m.index ? boxes[at] : null;
      const cls = attr(m[1], 'class').split(' ');
      const style = attr(m[1], 'style') || '';
      const inline = (prop) => { const v = new RegExp(`(?:^|;)\\s*${prop}:\\s*(-?[\\d.]+)px`).exec(style); return v ? Number(v[1]) : undefined; };
      let x = inline('left') ?? left[cls.find((c) => c in left)];
      let y = inline('bottom') ?? bottom[cls.find((c) => c in bottom)];
      if (x === undefined || y === undefined || (x === 0 && !box)) continue;
      if (box) { x += box.x; y += box.y; }
      const key = Math.round(y);
      // A spacer span (<span class="_ _N"> </span>) inside one div is a gap between printed columns. Where a whole
      // row is one div ("Trading profit 426.8"), each tagged number also starts a cell, with its opening bracket.
      const inner = start + m.index + m[0].indexOf('>') + 1;
      const cuts = [...m[2].matchAll(/<span class="_(?: |_\d+ )_[0-9a-f]+">\s+<\/span>|<div class="_ _[0-9a-f]+ ?"[^>]*>\s+<\/div>/g)].map((p) => ({ index: p.index, length: p[0].length }));
      // Only at an outermost fact: one number tagged twice (profit = total comprehensive income) nests them.
      let depth = 0;
      for (const f of m[2].matchAll(/<(\/?)ix:nonFraction\b/g)) {
        if (f[1]) { depth--; continue; }
        if (depth++) continue;
        const bracket = /\(\s*(?:<[^>]*>\s*)*$/.exec(m[2].slice(0, f.index));
        cuts.push({ index: bracket ? bracket.index : f.index, length: 0 });
      }
      cuts.sort((a, b) => a.index - b.index).push({ index: m[2].length, length: 0 });
      let from = 0;
      let k = 0;
      for (const part of cuts) {
        if (part.index < from) continue;
        // Inline divs inside a text div are runs of the same text, not breaks.
        let text = unglyph(cleanText(m[2].slice(from, part.index).replace(/<\/?div\b[^>]*>/g, '')), vocab).trim();
        // shortcut: a note number printed with wide word spacing has no tag of its own; strip a trailing 1-2 digit
        // number from label text (not "IFRS 16"), upgrade if a real label ends in a small number.
        if (/[A-Za-z]/.test(text)) text = text.replace(/(?<!\b(?:IFRS|IAS|IFRIC|SIC|Note|notes?))\s+\d{1,2}(?:,\s*\d{1,2})*$/i, '');
        // k counts every cut, empty ones too, so a number never takes the x of the label before it.
        if (text) (lines.get(key) || lines.set(key, []).get(key)).push({ start: inner + from, end: inner + part.index, text, x: x + 0.001 * k });
        k++;
        from = part.index + part.length;
      }
    }
    const rows = [...lines.entries()].sort((a, b) => b[0] - a[0]).map(([, cells]) => cells.sort((a, b) => a.x - b.x));
    return { start, end, rows: splitSpread(rows) };
  });
}

// A converted PDF can print some glyphs as private-use characters: a word space, a ligature ("fi") or a plain letter,
// by font, so the same character means different things on one page. Each word holding one gets the reading that makes
// it words of the filing (or IFRS label words). Where two readings make words ("?ate": rate or date), the one this glyph
// had in words with a single reading wins, else the more-used word; with no reading, the glyph is dropped.
const PRIVATE = /[\uE000-\uF8FF]/;
// Tried in tiers (a ligature, then one letter or nothing, then a space); the first tier with a reading that is words wins.
const GLYPH_READINGS = [['fi', 'fl', 'ff', 'ffi', 'ffl', 'ft', 'tt', 'th'], ['', ...'abcdefghijklmnopqrstuvwxyz'], [' ']];
const SHORT_WORDS = new Set(['a', 'an', 'of', 'in', 'on', 'at', 'to', 'by', 'or', 'as', 'is', 'be', 'it', 'we', 'no', 'up', 'per']);
let ifrsWords = null;
function vocabulary(html, labelText) {
  if (!ifrsWords) ifrsWords = fs.readFileSync(path.join(__dirname, 'esef-words.txt'), 'utf8').split('\n')[1].split(' ');
  const words = new Map(ifrsWords.map((w) => [w, 1]));
  // A word may be split by empty spacer spans ("Administr<span class="_ _0"></span>ative"). Not the letters either side
  // of a glyph ("Insu", "ance"): the report is still UTF-8 bytes here.
  for (const text of [html, labelText]) {
    for (const m of text.matchAll(/(?<![A-Za-z\x80-\xff])[A-Za-z]+(?:<(?:span|div) class="_ _[0-9a-f]+ ?"[^>]*><\/(?:span|div)>[A-Za-z]+)*(?![A-Za-z\x80-\xff])/g)) {
      const w = m[0].replace(/<[^>]*>/g, '').toLowerCase();
      if (w.length < 3) continue;
      words.set(w, (words.get(w) || 0) + 1);
    }
  }
  return words;
}
function unglyph(text, vocab) {
  if (!PRIVATE.test(text)) return text;
  return text.replace(/[A-Za-z\uE000-\uF8FF]*[\uE000-\uF8FF][A-Za-z\uE000-\uF8FF]*/g, (word) => {
    // A glyph with no letters around it (a marker or bullet) has no word to check against.
    if (!/[A-Za-z]/.test(word)) return '';
    const words = vocab.words();
    // A reading scores by its least-used word; 0 if any is not a word.
    const score = (s) => Math.min(...s.toLowerCase().split(' ').filter(Boolean).map((t) => (t.length <= 2 ? (SHORT_WORDS.has(t) ? Infinity : 0) : words.get(t) || 0)));
    const parts = word.split(/([\uE000-\uF8FF])/);
    const glyphs = parts.filter((_, i) => i % 2).length;
    const read = (pick) => parts.map((p, i) => (i % 2 ? pick(Math.floor(i / 2)) : p)).join('');
    // Two glyphs in a word are tried in every pairing of readings; more share one reading.
    const all = GLYPH_READINGS.flat();
    for (const tier of GLYPH_READINGS) {
      const tries = glyphs === 2 ? tier.flatMap((a) => all.map((b) => ({ first: a, text: read((g) => (g ? b : a)) })))
        : tier.map((a) => ({ first: a, text: read(() => a) }));
      const good = tries.filter((t) => /[A-Za-z]/.test(t.text) && score(t.text) > 0);
      if (!good.length) continue;
      const glyph = parts[1];
      const tally = vocab.votes.get(glyph) || vocab.votes.set(glyph, new Map()).get(glyph);
      if (good.length === 1) { tally.set(good[0].first, (tally.get(good[0].first) || 0) + 1); return good[0].text; }
      return good.sort((a, b) => (tally.get(b.first) || 0) - (tally.get(a.first) || 0) || score(b.text) - score(a.text))[0].text;
    }
    return word.replace(/[\uE000-\uF8FF]/g, '');
  });
}

// Where the div whose content starts at `from` closes.
function divEnd(page, from) {
  const tag = /<(\/?)div\b[^>]*>/g;
  tag.lastIndex = from;
  let depth = 1;
  let t;
  while (depth && (t = tag.exec(page))) depth += t[1] ? -1 : 1;
  return t ? t.index : page.length;
}

// A page's clip boxes, in order: [{ start, end, cls }].
// shortcut: a box inside a box would take only the outer one's position; pdf2htmlEX doesn't nest them.
const clipBoxes = (page) => [...page.matchAll(/<div class="(c(?:_\d+)? x[^"]*)"[^>]*>/g)]
  .map((m) => ({ start: m.index, end: divEnd(page, m.index + m[0].length), cls: m[1].split(' ') }));

// A page's text divs as [, attributes, inner html] with .index: a text div may hold inline divs, nested (spacers and
// font runs: DataTracks), so its end is found by counting divs.
function textDivs(page) {
  const out = [];
  const open = /<div\b([^>]*\bclass="t(?:_\d+)? [^"]*"[^>]*)>/g;
  for (let m; (m = open.exec(page));) {
    const inner = m.index + m[0].length;
    const end = divEnd(page, inner);
    const div = [page.slice(m.index, end), m[1], page.slice(inner, end)];
    div.index = m.index;
    out.push(div);
    open.lastIndex = end;
  }
  return out;
}

// A page printed as a two-page spread has two statements side by side, so one baseline can hold a left and a right
// row. Seen as label text, on 3+ rows with numbers, starting at one x right of where the page's numbers start
// (a single statement's labels are all left of its numbers): read the left half, then the right.
// `near` = how far apart the right-hand labels' x may be, `pad` = the gutter's width (pixels; table columns for HTML tables).
function splitSpread(rows, near = 40, pad = 5) {
  const letters = (c) => /[A-Za-z]{2}/.test(c.text);
  const numeric = (c) => /^[(\-–—]*[\d.,%]*\d[\d.,%]*\)?$|^[–—-]$/.test(c.text);
  // Numbers after a label on their row (not a page number on its own).
  const numberRows = rows.filter((cells) => cells.some((c, i) => i > 0 && numeric(c)));
  if (!numberRows.length) return rows;
  const firstNumber = Math.min(...numberRows.flatMap((cells) => cells.filter((c, i) => i > 0 && numeric(c)).map((c) => c.x)));
  // A right-hand label has its own numbers after it ("132.7p 128.8p" is not a label).
  const starts = numberRows.flatMap((cells) => cells.filter((c, i) => letters(c) && c.x > firstNumber && cells.slice(i + 1).some(numeric)).map((c) => c.x)).sort((a, b) => a - b);
  if (starts.length < 3) return rows;
  const mid = starts[Math.floor(starts.length / 2)];
  const aligned = starts.filter((x) => Math.abs(x - mid) <= near);
  if (aligned.length < 3) return rows;
  const gutter = Math.min(...aligned) - pad;
  // A spread's gutter is mid-page, with numbers on both sides of it.
  const widest = Math.max(...rows.flatMap((cells) => cells.map((c) => c.x)));
  const numberXs = numberRows.flatMap((cells) => cells.filter((c, i) => i > 0 && numeric(c)).map((c) => c.x));
  if (gutter < widest / 3 || !numberXs.some((x) => x < gutter) || !numberXs.some((x) => x >= gutter)) return rows;
  // The right half's x is measured from the gutter, so its labels sit left of its numbers as the left half's do.
  const half = (right) => rows.map((cells) => cells.filter((c) => (c.x >= gutter) === right).map((c) => (right ? { ...c, x: c.x - gutter } : c)))
    .filter((cells) => cells.length);
  return [...half(false), ...half(true)];
}

// One table -> rows [{ label, facts: [{ fact, negative }] }] in printed order.
function readRows(table, tableFacts) {
  const rows = [];
  for (const cells of table.rows) {
    if (!cells.length) continue;
    const rowFacts = tableFacts.filter((f) => cells.some((c) => f.pos >= c.start && f.end <= c.end));
    let label = '';
    let labelCell = -1;
    const factCell = cells.find((c) => rowFacts.some((f) => f.pos >= c.start && f.end <= c.end))?.x ?? -1;
    for (const c of cells) {
      if (rowFacts.some((f) => f.pos >= c.start && f.end <= c.end)) continue;
      if (/[A-Za-z]/.test(c.text)) { label = c.text; labelCell = c.x; break; }
    }
    const entries = rowFacts.map((f) => {
      const at = cells.findIndex((c) => f.pos >= c.start && f.end <= c.end);
      const cell = cells[at];
      // Printed negative: a bracket or minus before the number ("(12.3)", "£(12.3)", "-12.3"), not one later in the
      // text ("2.4 (2021: 1.9)"). The bracket can also end the cell before ("(" | "12.3" | ")").
      return { fact: f, negative: cell ? NEGATIVE_CELL.test(cell.text) || /\($/.test(at > 0 ? cells[at - 1].text : '') : false };
    });
    rows.push({ label, labelCell, factCell, facts: entries });
  }
  return rows;
}

// For a layout the reader doesn't know (absolutely placed boxes, runs of spans): the statement's numbers in document
// order, which converters write in reading order. A line starts where words come between two numbers; the last piece of
// text before a line's numbers is its label, any before that are headings. Picks the stretch of facts with the most of
// the statement's concepts, letting up to 3 other facts sit inside it. Some converters (Goodwin) write a line's first
// number before its label: the same concept and breakdown in a period the line lacks stays on the line, and the words
// before it are the label after all.
// shortcut: a converter that writes the numbers before their labels reads wrongly; none seen yet.
function documentRows(html, facts, concepts, contexts) {
  let best = null;
  let from = -1;
  let last = -1;
  let gap = 0;
  let seen = new Set();
  for (let k = 0; k <= facts.length; k++) {
    if (k < facts.length && concepts.has(facts[k].name)) {
      if (from < 0) { from = k; seen = new Set(); }
      seen.add(facts[k].name);
      last = k;
      gap = 0;
    } else if (from >= 0 && (k === facts.length || ++gap > 3)) {
      if (!best || seen.size > best.size) best = { from, to: last, size: seen.size };
      from = -1;
      gap = 0;
    }
  }
  if (!best || best.size < 3) return null;
  const run = facts.slice(best.from, best.to + 1).filter((f) => concepts.has(f.name));
  const pieces = (between) => between.replace(/<\/(?:div|p|td|tr|li|h\d)>|<br\b[^>]*>|<\/span>\s+(?=<span\b)/gi, '\u0001').split('\u0001')
    .map((t) => cleanText(t).replace(/(?<!\b(?:IFRS|IAS|IFRIC|SIC|Note|notes?))\s+\d{1,2}(?:,\s*\d{1,2})*$/i, '').trim())
    .filter((t) => /[A-Za-z]{2}/.test(t) && !HEADER_LIKE.test(t));
  const rows = [];
  // From the end of a tag, so a cut-off one isn't read as text.
  let end = Math.max(0, html.indexOf('>', run[0].pos - 3000) + 1);
  if (end > run[0].pos) end = run[0].pos;
  let row = null;
  const ctx = (f) => contexts[f.context] || { dims: [] };
  const period = (f) => `${ctx(f).start}|${ctx(f).end}|${ctx(f).instant}`;
  // Only a line holding one number so far: opening and closing cash are one concept on two lines, each full.
  const sameLine = (f) => row.facts.length === 1 && row.facts.every((e) => e.fact.name === f.name && String(ctx(e.fact).dims) === String(ctx(f).dims) && period(e.fact) !== period(f));
  for (const f of run) {
    const between = html.slice(end, f.pos);
    const negative = /\(\s*(?:<[^>]*>\s*)*$/.test(between.slice(-300));
    // Nested (one number tagged twice) or no words since the last number: the same printed line.
    if (row && (f.pos < end || !/[A-Za-z]{2}/.test(cleanText(between)))) {
      row.facts.push({ fact: f, negative });
      end = Math.max(end, f.end);
      continue;
    }
    const text = pieces(between);
    if (row && text.length && sameLine(f)) {
      if (row.label) rows.splice(rows.indexOf(row), 0, { label: row.label, labelCell: 0, factCell: -1, facts: [] });
      for (const heading of text.slice(0, -1)) rows.splice(rows.indexOf(row), 0, { label: heading, labelCell: 0, factCell: -1, facts: [] });
      row.label = text[text.length - 1];
      row.facts.push({ fact: f, negative });
      end = f.end;
      continue;
    }
    for (const heading of text.slice(0, -1)) rows.push({ label: heading, labelCell: 0, factCell: -1, facts: [] });
    row = { label: text[text.length - 1] || '', labelCell: 0, factCell: 1, facts: [{ fact: f, negative }] };
    rows.push(row);
    end = f.end;
  }
  return rows;
}

const HEADER_LIKE = /\b(19|20)\d\d\b|£m|\$m|€m|£'000|\$'000|\bnotes?\b|\bweeks\b|\bmonths\b|restated|^[£$€]?\s*(m|million|thousand|bn|billion)?$|^[A-Z]{0,3}[£$€]\s*'?000$|^(year|period|six months|half[- ]year|\d\d weeks) ended\b|^\(?[a-z]{1,3}\)$|^\d{1,2} (january|february|march|april|may|june|july|august|september|october|november|december)\b|\b(financial statements|income statement|balance sheet|cash flow statement)\b/i;
// Lines that start in lower case but are lines of their own, not a wrapped label.
const OWN_LINE = /^(of which|including|excluding|comprising|less|add)\b/i;

function toStatement(key, rows, { contexts, units, labels, calc }) {
  const warnings = [];
  const scales = [];
  let currency = null;
  // Columns: a duration (or, on the balance sheet, an instant) plus any breakdown members, in printed order.
  const columns = [];
  const columnFor = (ctx) => {
    const dims = ctx.dims.map(([d, m]) => `${d}=${m}`).join(';');
    let match;
    if (ctx.instant && key !== 'balance') {
      // Opening and closing cash on a cash flow statement sit in the duration's column.
      match = columns.find((c) => c.dims === dims && c.period_start && (c.period_end === ctx.instant || plusDays(ctx.instant, 1) === c.period_start || ctx.instant === c.period_start));
      if (match) return match;
    }
    const start = ctx.instant ? null : ctx.start;
    const end = ctx.instant || ctx.end;
    match = columns.find((c) => c.dims === dims && c.period_end === end && c.period_start === start);
    if (match) return match;
    const members = ctx.dims.map(([, m]) => (labels[m] || humanise(m)).replace(/\s*\[member\]$/i, ''));
    const when = start ? `${months(start, end)} months to ${end}` : `At ${end}`;
    const col = { label: [when, ...members].join(' · '), period_start: start, period_end: end, dims, instantOnly: Boolean(ctx.instant) };
    columns.push(col);
    return col;
  };
  // Durations first so instants can join them.
  for (const r of rows) for (const e of r.facts) { const c = contexts[e.fact.context]; if (c && !c.instant && !c.typed) columnFor(c); }
  for (const r of rows) for (const e of r.facts) { const c = contexts[e.fact.context]; if (c && c.instant && !c.typed) columnFor(c); }
  // On a cash flow statement, an instant that found no duration column is left out (e.g. a stray balance).
  let cols = columns.filter((c) => key === 'balance' || !c.instantOnly || !columns.some((d) => d.period_start));
  // A breakdown column that never shares a row with the plain column of its period is the same printed
  // column (a single line tagged with a member, e.g. discontinued operations): fold it in.
  const rowCols = rows.map((r) => new Set(r.facts.map((e) => contexts[e.fact.context]).filter((c) => c && !c.typed).map((c) => columnFor(c))));
  const merged = new Map();
  for (const c of cols) {
    if (!c.dims) continue;
    const plain = cols.find((p) => !p.dims && p.period_end === c.period_end && p.period_start === c.period_start);
    if (plain && !rowCols.some((set) => set.has(c) && set.has(plain))) merged.set(c, plain);
  }
  cols = cols.filter((c) => !merged.has(c));
  // On a cash flow, a balance dated D is the closing of the period ending D or the opening of the one after it.
  const balanceCol = (ctx, open) => {
    const dims = ctx.dims.map(([d, m]) => `${d}=${m}`).join(';');
    return columns.find((d) => d.dims === dims && d.period_start && (open ? plusDays(ctx.instant, 1) === d.period_start || ctx.instant === d.period_start : d.period_end === ctx.instant));
  };
  const colIndex = (ctx, open) => {
    const c = (key !== 'balance' && ctx.instant && open !== null && balanceCol(ctx, open)) || columnFor(ctx);
    return cols.indexOf(merged.get(c) || c);
  };

  // Which column each of a row's numbers goes in.
  const placeRow = (r) => {
    // A row of balances is all openings or all closings: take the reading that places more of them.
    const balances = r.facts.map((e) => contexts[e.fact.context]).filter((c) => c && c.instant && !c.typed);
    const placed = (open) => balances.filter((c) => balanceCol(c, open)).length;
    const open = balances.length ? placed(true) > placed(false) : null;
    return r.facts.map((e) => { const ctx = contexts[e.fact.context]; return ctx && !ctx.typed ? colIndex(ctx, open) : -1; });
  };
  const places = new Map(rows.map((r) => [r, placeRow(r)]));
  // Filers put the wrong date on the odd row, opening cash above all. A row that fills every printed column but whose
  // tags put it in others than nearly all such rows is read by position. Only rows of one concept with no breakdown:
  // a footnote's numbers are several, and a breakdown's columns are its own.
  const width = mode(rows.map((r) => r.facts.length).filter((n) => n > 1));
  const full = rows.filter((r) => r.facts.length === width);
  const orders = full.map((r) => places.get(r).join());
  const usual = mode(orders);
  if (width > 1 && orders.filter((o) => o === usual).length > full.length * 0.7) {
    const as = usual.split(',').map(Number);
    if (new Set(as).size === width && as.every((c) => c >= 0 && !cols[c].dims)) {
      let moved = false;
      full.forEach((r, i) => {
        if (orders.filter((o) => o === orders[i]).length > 2 || as.every((c) => places.get(r).includes(c))) return;
        if (r.facts.some((e) => e.fact.name !== r.facts[0].fact.name || (contexts[e.fact.context] || { dims: [1] }).dims.length)) return;
        places.set(r, as);
        moved = true;
      });
      if (moved) {
        const kept = cols.map((c, i) => i).filter((i) => [...places.values()].some((p) => p.includes(i)));
        for (const [r, p] of places) places.set(r, p.map((c) => kept.indexOf(c)));
        cols = kept.map((i) => cols[i]);
      }
    }
  }

  // Text that sits over the number columns is a column heading, not a line label. Numbers printed in their label's own
  // text div (converted PDFs) sit a hair right of it and say little about where the columns are: used only if no others.
  const numberAt = (rs) => Math.min(...rs.filter((r) => r.factCell >= 0).map((r) => r.factCell));
  const apart = rows.filter((r) => r.factCell >= 0 && r.factCell - r.labelCell >= 1);
  const firstNumberCell = apart.length ? numberAt(apart) : numberAt(rows);
  const lines = [];
  for (const r of rows) {
    let label = r.labelCell >= 0 && (r.labelCell < firstNumberCell || r.labelCell < r.factCell) ? r.label : '';
    // A label starting in lower case is the wrapped end of the previous line's label. When that first part had no
    // numbers it was taken as a heading: the two make this line's label.
    // Numbers with no label of their own straight after a heading are that heading's line (a bare subtotal follows lines).
    if ((!label || (/^[a-z]/.test(label) && !OWN_LINE.test(label))) && r.facts.length && lines.length && lines[lines.length - 1].kind === 'heading') {
      label = `${lines.pop().label} ${label}`.trim();
    // Text with no numbers that ends a sentence or names a year is a footnote or page footer, not a wrapped label.
    } else if (/^[a-z]/.test(label) && !OWN_LINE.test(label) && lines.length && (r.facts.length || !/[.:]$|\b(19|20)\d\d\b/.test(label))) {
      const prev = r.facts.length ? [...lines].reverse().find((l) => l.kind !== 'heading') || lines[lines.length - 1] : lines[lines.length - 1];
      if (prev.label && (!r.facts.length || prev === lines[lines.length - 1])) {
        prev.label = `${prev.label} ${label}`.trim();
        if (!r.facts.length) continue;
      }
    }
    const values = cols.map(() => null);
    // ADR-037 (v3): a per-share line also keeps its tagged amount and currency, since the printed figure may be
    // pence or pounds. values[col] = shown x 10^scale, signed as tagged.
    const perShare = cols.map(() => null);
    let perShareCurrency = '';
    let concept = null;
    // flip: the printed sign is the opposite of the tagged value's (costs printed in brackets, say).
    let flip = null;
    let mixed = false;
    for (const [k, { fact, negative }] of r.facts.entries()) {
      const col = places.get(r)[k];
      if (col < 0 || values[col] !== null) continue;
      values[col] = negative ? -fact.shown : fact.shown;
      if (fact.shown !== 0) {
        if (flip === null) flip = negative !== fact.negative;
        else if (flip !== (negative !== fact.negative)) mixed = true;
      }
      concept = concept || fact.name;
      const unit = units[fact.unit] || {};
      if (!unit.perShare && !unit.shares) scales.push(fact.scale);
      if (unit.perShare && unit.currency) {
        perShare[col] = (fact.negative ? -1 : 1) * fact.shown * 10 ** fact.scale;
        perShareCurrency = perShareCurrency || unit.currency;
      }
      if (unit.currency && !unit.perShare) currency = currency || unit.currency;
    }
    if (r.facts.length) {
      const line = { label: /^[a-z]/.test(label) && !OWN_LINE.test(label) ? '' : label, kind: 'line', values, concept, flip };
      if (perShareCurrency) line.per_share = { currency: perShareCurrency, values: perShare };
      lines.push(line);
      if (mixed) warnings.push(`${STATEMENT_TITLES[key]}: "${line.label}" is printed with the same sign as its tag in one column and the opposite in another; check for a lost minus.`);
      else if (flip && SIGNED.test(concept)) warnings.push(`${STATEMENT_TITLES[key]}: "${line.label}" is read as ${values.find((v) => v)} but tagged with the opposite sign; check for a lost minus.`);
    } else if (label && !HEADER_LIKE.test(label) && !/^[a-z]/.test(label)) {
      lines.push({ label, kind: 'heading', values: cols.map(() => null) });
    }
  }
  // Headings after the last line are footnotes, not headings.
  while (lines.length && lines[lines.length - 1].kind === 'heading') lines.pop();

  if (calc) {
    const children = new Map();
    const isChild = new Set();
    for (const a of calc.arcs) {
      (children.get(a.from) || children.set(a.from, []).get(a.from)).push(a);
      isChild.add(a.to);
    }
    lines.forEach((line, li) => {
      const kids = line.concept && children.get(line.concept);
      // A concept printed twice (opening and closing cash) is the total on its last line only.
      if (!kids || lines.some((l, j) => j > li && l.concept === line.concept)) return;
      const plus = [];
      const minus = [];
      for (const a of kids) {
        const i = lines.findIndex((l, j) => j !== li && l.concept === a.to);
        if (i < 0) continue;
        // Tagged values add up by the calculation weights; printed values may carry the other sign.
        const w = a.weight * (line.flip ? -1 : 1) * (lines[i].flip ? -1 : 1);
        (w < 0 ? minus : plus).push(i);
      }
      if (!plus.length && !minus.length) return;
      line.kind = isChild.has(line.concept) ? 'subtotal' : 'total';
      line.sum_of = plus.sort((a, b) => a - b);
      if (minus.length) line.minus = minus.sort((a, b) => a - b);
      if (plus.length + minus.length < kids.length) warnings.push(`${STATEMENT_TITLES[key]}: "${line.label}" adds up ${kids.length} tagged items but only ${plus.length + minus.length} are printed lines.`);
    });
  }
  const statement = {
    title: STATEMENT_TITLES[key],
    columns: cols.map(({ label, period_start, period_end }) => ({ label, period_start, period_end })),
    lines: lines.map(({ flip, ...l }) => l),
  };
  for (const f of [...checkSums(statement), ...checkContent(key, statement)]) warnings.push(`${STATEMENT_TITLES[key]}: ${f}`);
  return { statement, warnings, currency, scales };
}

const humanise = (q) => (q.split(':').pop() || q).replace(/Member$/, '').replace(/([a-z])([A-Z])/g, '$1 $2');

const cache = new Map();

// Fetches an ESEF zip from the FCA and returns buildStatements' result. One at a time across the whole process
// (build_statements, get_document, the background builds): each can take ~150 MB.
let esefQueue = Promise.resolve();
function inEsefQueue(fn) {
  const run = esefQueue.then(fn);
  esefQueue = run.catch(() => {});
  return run;
}
const readEsef = (url) => inEsefQueue(() => readEsefNow(url));

async function readEsefNow(url) {
  if (!isEsefUrl(url)) throw new Error('Only FCA ESEF report links (https://data.fca.org.uk/artefacts/....zip or .xbri) can be read as ESEF.');
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.result;
  let res;
  try {
    res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(TIMEOUT_MS) });
  } catch (err) {
    throw new Error(`Couldn't reach the FCA: ${err.message || err}`);
  }
  if (res.status >= 300 && res.status < 400) throw new Error('The FCA redirected this link; it was not followed.');
  if (!res.ok) throw new Error(`The FCA returned ${res.status} for this link.`);
  const size = Number(res.headers.get('content-length')) || 0;
  let source;
  if (size > MAX_ZIP_BYTES) {
    await res.body.cancel();
    if (size > MAX_PACKAGE_BYTES) throw new Error('The ESEF package is over 400 MB: too large to read.');
    source = remoteZip(url, size);
  } else {
    source = Buffer.from(await res.arrayBuffer());
    if (source.length > MAX_ZIP_BYTES) throw new Error('The FCA gave no size for an ESEF package over 60 MB.');
  }
  const { report, ...linkbases } = await readZip(source);
  const result = buildStatements(report, linkbases);
  if (cache.size >= 20) cache.clear();
  cache.set(url, { at: Date.now(), result });
  return result;
}

module.exports = { BUILDER_VERSION, isEsefUrl, readZip, parseIxbrl, parseLinks, parseLabels, findRole, buildStatements, readEsef, inEsefQueue };
