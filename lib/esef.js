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

// The largest .xhtml/.html under reports/ in the zip, as text.
// shortcut: no ZIP64 (entries over 4 GB); ESEF packages are tens of MB.
function reportFromZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) { eocd = i; break; }
  }
  if (eocd < 0) throw new Error('Not a zip file.');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  let best = null;
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip directory.');
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const usize = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28);
    const skip = nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    const local = buf.readUInt32LE(p + 42);
    if (/(^|\/)reports\/[^/]+\.x?html?$/i.test(name) && (!best || usize > best.usize)) best = { method, csize, usize, local, name };
    p += 46 + skip;
  }
  if (!best) throw new Error('No inline XBRL report found in this zip.');
  if (best.usize > MAX_REPORT_BYTES) throw new Error('The report in this zip is too large to read.');
  const start = best.local + 30 + buf.readUInt16LE(best.local + 26) + buf.readUInt16LE(best.local + 28);
  const data = buf.subarray(start, start + best.csize);
  if (best.method === 0) return data.toString('utf8');
  if (best.method !== 8) throw new Error(`Unsupported zip compression (${best.method}).`);
  return zlib.inflateRawSync(data, { maxOutputLength: MAX_REPORT_BYTES }).toString('utf8');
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

// Parsed iXBRL -> { period_end, period_type, currency, lines, warnings }.
function mapStatements({ contexts, units, facts }) {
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
  const lines = {};
  for (const [id, [label, statement, concepts]] of Object.entries(LINES)) {
    for (const concept of concepts) {
      const hits = plain.filter((f) => {
        if (f.name !== `ifrs-full:${concept}`) return false;
        const c = contexts[f.context];
        return statement === 'balance' ? c.instant && sameDay(c.instant) : c.end && sameDay(c.end) && Math.abs(months(c.start, c.end) - span) < 1;
      });
      if (!hits.length) continue;
      const values = [...new Set(hits.map((f) => r6(f.value)))];
      if (values.length > 1) warnings.push(`${label}: the report tags ${values.length} different values (${values.join(', ')}); the first was used.`);
      const f = hits[0];
      const unit = units[f.unit] || {};
      let value;
      if (id === 'weighted_shares') value = f.value / 1e6;
      else if (unit.perShare) value = f.value * 100; // pence / cents
      else value = f.value / 1e6;
      if (unit.currency && currencyUnit.currency && unit.currency !== currencyUnit.currency) {
        warnings.push(`${label} is in ${unit.currency}, not ${currencyUnit.currency}; left out.`);
        break;
      }
      lines[id] = { value: Math.round(value * 1000) / 1000, source: 'esef', concept };
      break;
    }
  }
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
  const result = { url, ...mapStatements(parseIxbrl(reportFromZip(buf))) };
  if (cache.size >= 20) cache.clear();
  cache.set(url, { at: Date.now(), result });
  return result;
}

module.exports = { isEsefUrl, reportFromZip, parseIxbrl, mapStatements, readEsef };
