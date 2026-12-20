// ESEF annual reports (ADR-018): the FCA serves them as a zip report package
// holding one inline-XBRL .xhtml. This unzips it, reads the tagged facts
// without dimensions (the consolidated totals) and maps them onto the
// statement template in lib/statements.js.
const zlib = require('zlib');
const { LINES } = require('./statements');
const { isFcaArtefactUrl } = require('./figures');

const MAX_ZIP_BYTES = 60 * 1024 * 1024;
const MAX_REPORT_BYTES = 150 * 1024 * 1024;
const TIMEOUT_MS = 90000;

const isEsefUrl = (url) => isFcaArtefactUrl(url) && /\.zip$/i.test(new URL(url).pathname);

// Zip -> { report, definitions }: the largest .xhtml/.html under reports/ and
// the text of every *_def.xml (definition linkbases, which hold the ESEF anchors).
// shortcut: no ZIP64 (entries over 4 GB); ESEF packages are tens of MB.
function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let best = null;
  const defs = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip directory.');
    const entry = { method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), usize: buf.readUInt32LE(p + 24), local: buf.readUInt32LE(p + 42) };
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (/(^|\/)reports\/[^/]+\.x?html?$/i.test(name) && (!best || entry.usize > best.usize)) best = entry;
    if (/_def\.xml$/i.test(name)) defs.push(entry);
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (!best) throw new Error('No inline XBRL report found in this zip.');
  if (best.usize > MAX_REPORT_BYTES) throw new Error('The report in this zip is too large to read.');
  return { report: entryText(buf, best), definitions: defs.map((d) => entryText(buf, d)) };
}

function entryText(buf, e) {
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const data = buf.subarray(start, start + e.csize);
  if (e.method !== 0 && e.method !== 8) throw new Error(`Unsupported zip compression (${e.method}).`);
  const bytes = e.method === 0 ? data : zlib.inflateRawSync(data, { maxOutputLength: MAX_REPORT_BYTES });
  // latin1 keeps one byte per character (utf8 text with £ or curly quotes becomes a two-byte string, doubling
  // memory). Tags, attributes and numbers are ASCII, so nothing the parser reads changes.
  return dropDataUris(bytes).toString('latin1');
}

// Embedded images (base64 data: URIs) can be most of a report (Next's 2026: 43MB of 52MB). They are cut out
// while still bytes, so the parser's string is small enough for a small server.
const B64 = new Uint8Array(256);
for (const c of 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/=\r\n') B64[c.charCodeAt(0)] = 1;
function dropDataUris(bytes) {
  const parts = [];
  let from = 0;
  for (let i = bytes.indexOf(';base64,'); i !== -1; i = bytes.indexOf(';base64,', from)) {
    parts.push(bytes.subarray(from, i + 8));
    let j = i + 8;
    while (j < bytes.length && B64[bytes[j]]) j++;
    from = j;
  }
  if (!parts.length) return bytes;
  parts.push(bytes.subarray(from));
  return Buffer.concat(parts);
}

const reportFromZip = (buf) => readZip(buf).report;

// ESEF anchoring: definition arcs with the wider-narrower arcrole link each
// company-specific concept to the nearest IFRS one. Returns [[wider, narrower], ...]
// as QNames ("ifrs-full:Revenue", "tescoplc:Foo"); a locator's href ends in #prefix_Name.
function parseAnchors(definitions) {
  const pairs = [];
  for (const xml of definitions) {
    const locs = {};
    for (const m of xml.matchAll(/<(?:\w+:)?loc\b([^>]*)>/g)) {
      const href = /href\s*=\s*"[^"#]*#([^"]+)"/.exec(m[1]);
      const label = attr(m[1], 'xlink:label');
      if (href && label) locs[label] = href[1].replace('_', ':');
    }
    for (const m of xml.matchAll(/<(?:\w+:)?definitionArc\b([^>]*)>/g)) {
      if (!/arcrole\s*=\s*"[^"]*\/wider-narrower"/.test(m[1])) continue;
      const from = locs[attr(m[1], 'xlink:from')];
      const to = locs[attr(m[1], 'xlink:to')];
      if (from && to) pairs.push([from, to]);
    }
  }
  return pairs;
}

const attr = (s, name) => {
  const m = new RegExp(`\\b${name}\\s*=\\s*"([^"]*)"`).exec(s);
  return m ? m[1] : null;
};
const stripTags = (s) => s.replace(/<[^>]*>/g, '');

// Inline XBRL -> { contexts, units, facts }. Regex-based: ESEF files are machine-written.
// shortcut: a fact nested inside another fact's text is read with the outer fact's closing tag; fine for primary statements.
function parseIxbrl(html) {
  const contexts = {};
  for (const m of html.matchAll(/<(?:\w+:)?context\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?context>/g)) {
    const body = m[2];
    const get = (tag) => { const t = new RegExp(`<(?:\\w+:)?${tag}>\\s*([^<\\s]+)`).exec(body); return t ? t[1] : null; };
    contexts[attr(m[1], 'id')] = {
      start: get('startDate'), end: get('endDate'), instant: get('instant'),
      dims: /<(?:\w+:)?(segment|scenario)\b/.test(body),
    };
  }
  const units = {};
  for (const m of html.matchAll(/<(?:\w+:)?unit\b([^>]*)>([\s\S]*?)<\/(?:\w+:)?unit>/g)) {
    const measures = [...m[2].matchAll(/<(?:\w+:)?measure>\s*([^<\s]+)/g)].map((x) => x[1]);
    units[attr(m[1], 'id')] = { currency: (measures.find((x) => /^iso4217:/i.test(x)) || '').replace(/^iso4217:/i, '').toUpperCase(), perShare: measures.some((x) => /:shares$/.test(x)), shares: measures.length === 1 && /:shares$/.test(measures[0]) };
  }
  const facts = [];
  for (const m of html.matchAll(/<ix:nonFraction\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ix:nonFraction>)/g)) {
    const a = m[1];
    if (/\bxsi:nil\s*=\s*"true"/.test(a)) continue;
    const format = attr(a, 'format') || '';
    const text = stripTags(m[2] || '');
    let value;
    if (/zero|dash/i.test(format)) value = 0;
    else {
      const dec = /comma-?decimal|numcommadecimal/i.test(format) ? ',' : '.';
      const digits = text.replace(new RegExp(`[^0-9${dec === ',' ? ',' : '.'}]`, 'g'), '').replace(dec, '.').replace(/[,]/g, '');
      value = parseFloat(digits);
    }
    if (!Number.isFinite(value)) continue;
    value *= 10 ** Number(attr(a, 'scale') || 0);
    if (attr(a, 'sign') === '-') value = -value;
    facts.push({ name: attr(a, 'name'), context: attr(a, 'contextRef'), unit: attr(a, 'unitRef'), value });
  }
  return { contexts, units, facts };
}

const months = (start, end) => (new Date(end) - new Date(start)) / (30.44 * 86400000);
const r6 = (v) => Math.round(v * 1e6) / 1e6;

// Parsed iXBRL (+ anchors from parseAnchors) -> { period_end, period_type, currency, lines, warnings }.
function mapStatements({ contexts, units, facts }, anchors = []) {
  const plain = facts.filter((f) => contexts[f.context] && !contexts[f.context].dims && f.name);
  // The reporting period ends on the latest duration that profit is tagged for.
  const profit = plain.filter((f) => f.name === 'ifrs-full:ProfitLoss' && contexts[f.context].end);
  if (!profit.length) throw new Error('No consolidated profit tagged in this report; it may not be an IFRS ESEF filing.');
  const periodEnd = profit.map((f) => contexts[f.context].end).sort().pop();
  // XBRL instants and end dates are end-of-day; some filers write the next day for one of them.
  const sameDay = (d) => d === periodEnd || Math.abs(new Date(d) - new Date(periodEnd)) === 86400000;
  const span = Math.max(...profit.filter((f) => contexts[f.context].end === periodEnd).map((f) => months(contexts[f.context].start, periodEnd)));
  const currencyUnit = units[profit[0].unit] || {};
  const warnings = [];
  // One concept's value for a line, in the line's units, or null.
  const valueOf = (id, label, statement, qname) => {
    const hits = plain.filter((f) => {
      if (f.name !== qname) return false;
      const c = contexts[f.context];
      return statement === 'balance' ? c.instant && sameDay(c.instant) : c.end && sameDay(c.end) && Math.abs(months(c.start, c.end) - span) < 1;
    });
    if (!hits.length) return null;
    const values = [...new Set(hits.map((f) => r6(f.value)))];
    if (values.length > 1) warnings.push(`${label}: the report tags ${values.length} different values for ${qname} (${values.join(', ')}); the first was used.`);
    const f = hits[0];
    const unit = units[f.unit] || {};
    if (unit.currency && currencyUnit.currency && unit.currency !== currencyUnit.currency) {
      warnings.push(`${label}: ${qname} is in ${unit.currency}, not ${currencyUnit.currency}; left out.`);
      return null;
    }
    if (unit.shares) return f.value / 1e6; // a share count, in millions
    return unit.perShare ? f.value * 100 : f.value / 1e6; // pence / cents, or millions
  };
  const round3 = (v) => Math.round(v * 1000) / 1000;

  const lines = {};
  for (const [id, [label, statement, concepts]] of Object.entries(LINES)) {
    const get = (c) => valueOf(id, label, statement, `ifrs-full:${c}`);
    // In list order: a concept, a sum of concepts (all must be tagged), or a wider concept (flagged).
    for (const entry of concepts) {
      if (typeof entry === 'string') {
        const v = get(entry);
        if (v !== null) { lines[id] = { value: round3(v), source: 'esef', concept: `ifrs-full:${entry}` }; break; }
      } else if (Array.isArray(entry)) {
        const parts = entry.map(get);
        if (parts.every((v) => v !== null)) { lines[id] = { value: round3(parts.reduce((t, v) => t + v, 0)), source: 'esef', concept: entry.map((c) => `ifrs-full:${c}`).join(' + ') }; break; }
      } else {
        const v = get(entry.wider);
        if (v !== null) { lines[id] = { value: round3(v), source: 'esef', concept: `ifrs-full:${entry.wider}`, approx: true, note: `Tagged as ifrs-full:${entry.wider}, which ${entry.note}.` }; break; }
      }
    }
    if (lines[id]) continue;
    // A company-specific concept the filing anchors as wider than one of the line's concepts:
    // it holds the line's amount and possibly more, so it's flagged. One such concept fills one line only:
    // a combined tag (Pets at Home's PP&E and intangibles purchases) would otherwise be counted twice.
    const usedWide = new Set(Object.values(lines).filter((l) => l.approx).map((l) => l.concept));
    for (const c of concepts.filter((e) => typeof e === 'string')) {
      const ext = anchors.filter(([wide, narrow]) => narrow === `ifrs-full:${c}` && !wide.startsWith('ifrs-full:') && !usedWide.has(wide)).map(([wide]) => wide);
      const found = ext.map((q) => [q, valueOf(id, label, statement, q)]).find(([, v]) => v !== null);
      if (found) {
        lines[id] = { value: round3(found[1]), source: 'esef', concept: found[0], approx: true, note: `Tagged as ${found[0]}, which the filing links as wider than ifrs-full:${c}, so it may include more than the line's own amount.` };
        break;
      }
    }
  }
  for (const [id, l] of Object.entries(lines)) if (l.note) warnings.push(`${LINES[id][0]}: ${l.note}`);
  return {
    period_end: periodEnd,
    period_type: span > 9 ? 'annual' : span > 4 ? 'half-year' : 'other',
    currency: currencyUnit.currency || null,
    lines,
    warnings,
  };
}

const cache = new Map();

// Fetches an ESEF zip from the FCA and returns mapStatements' result plus the url.
async function readEsef(url) {
  if (!isEsefUrl(url)) throw new Error('Only FCA ESEF zip links (https://data.fca.org.uk/artefacts/....zip) can be read as ESEF.');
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
  if (Number(res.headers.get('content-length')) > MAX_ZIP_BYTES) throw new Error('The ESEF package is too large to read.');
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > MAX_ZIP_BYTES) throw new Error('The ESEF package is too large to read.');
  const { report, definitions } = readZip(buf);
  const result = { url, ...mapStatements(parseIxbrl(report), parseAnchors(definitions)) };
  if (cache.size >= 20) cache.clear();
  cache.set(url, { at: Date.now(), result });
  return result;
}

module.exports = { isEsefUrl, readZip, reportFromZip, parseAnchors, parseIxbrl, mapStatements, readEsef };
