// Key figures (ADR-012): the core figure lists, input validation for
// save_figures, and the FCA-only URL rule and HTML-to-text used by
// get_document. Pure functions; storage lives in lib/figuresStore.js.

const CORE_FIGURES = {
  trust: ['nav_per_share', 'share_price', 'discount', 'dividend_per_share', 'gearing', 'ongoing_charge', 'nav_total_return', 'share_price_total_return',
    'net_assets', 'benchmark_total_return', 'revenue_return_per_share', 'dividend_yield', 'revenue_reserve_per_share', 'borrowings', 'shares_bought_back'],
  company: ['revenue', 'operating_profit', 'pre_tax_profit', 'eps', 'dividend_per_share', 'net_debt'],
};
const UNITS = ['%', 'p', 'c', '£', '$', '€', '£m', '$m', '€m'];
// Plain-ASCII names for the units, as the MCP tool advertises them; stored as the symbols above.
const UNIT_CODES = { pct: '%', p: 'p', c: 'c', GBP: '£', USD: '$', EUR: '€', GBPm: '£m', USDm: '$m', EURm: '€m' };
function toUnit(u) {
  return UNITS.includes(u) ? u : UNIT_CODES[u];
}
const PERIOD_TYPES = ['annual', 'half-year', 'quarter'];
const MAX_EXTRAS = 20;
const MAX_EXTRA_NAME = 60;

// Only FCA filing documents: https, exactly data.fca.org.uk, no port, under /artefacts/.
function isFcaArtefactUrl(value) {
  let url;
  try {
    url = new URL(String(value || ''));
  } catch {
    return false;
  }
  return url.protocol === 'https:' && url.hostname === 'data.fca.org.uk' && url.port === '' && !url.username && !url.password
    && url.pathname.startsWith('/artefacts/') && !url.pathname.includes('..');
}

const ENTITIES = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', pound: '£', euro: '€', ndash: '–', mdash: '—', rsquo: '’', lsquo: '‘', rdquo: '”', ldquo: '“', hellip: '…', bull: '•' };

function htmlToText(html) {
  return String(html || '')
    .replace(/<(script|style|head)\b[\s\S]*?<\/\1\s*>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<(br|\/p|\/div|\/tr|\/li|\/h[1-6]|\/table)\b[^>]*>/gi, '\n')
    .replace(/<\/t[dh]\s*>/gi, '\t')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (m, e) => {
      if (e[0] === '#') {
        const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
        return Number.isFinite(code) && code > 0 && code < 0x110000 ? String.fromCodePoint(code) : ' ';
      }
      return ENTITIES[e.toLowerCase()] ?? m;
    })
    .replace(/[ \u00a0]+/g, ' ')
    .replace(/ *\t[ \t]*/g, '\t')
    .replace(/[ \t]*\n[ \t\n]*/g, '\n')
    .trim();
}

function title(html) {
  const m = /<title[^>]*>([\s\S]*?)<\/title>/i.exec(String(html || ''));
  return m ? htmlToText(m[1]) : '';
}

function validFigure(f) {
  return f && typeof f === 'object' && typeof f.value === 'number' && Number.isFinite(f.value) && Boolean(toUnit(f.unit));
}

function validDate(s) {
  if (typeof s !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
  const d = new Date(`${s}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s && d.getTime() <= Date.now();
}

// Returns { row } ready to store, or { error } with a message for Claude.
// `kind` is the watchlist entry's kind, which picks the core list.
function validateFigures(input, kind) {
  const args = input || {};
  const core = CORE_FIGURES[kind === 'company' ? 'company' : 'trust'];
  if (!isFcaArtefactUrl(args.filing_url)) return { error: 'filing_url must be an FCA filing link (https://data.fca.org.uk/artefacts/...), as returned by search_reports.' };
  if (!validDate(args.period_end)) return { error: 'period_end must be a real past date, YYYY-MM-DD.' };
  if (!PERIOD_TYPES.includes(args.period_type)) return { error: `period_type must be one of: ${PERIOD_TYPES.join(', ')}.` };

  const figures = {};
  // A list of { id, value, unit } (the MCP tool's shape) or an object keyed by id.
  let given = [];
  if (Array.isArray(args.figures)) given = args.figures.map((f) => [f && f.id, f]);
  else if (args.figures && typeof args.figures === 'object') given = Object.entries(args.figures);
  else if (args.figures !== undefined) return { error: 'figures must be a list of { id, value, unit }.' };
  for (const [id, f] of given) {
    if (!core.includes(id)) return { error: `Unknown figure "${id}" for a ${kind === 'company' ? 'company' : 'trust'}. Core figures: ${core.join(', ')}. Put anything else in extras.` };
    if (figures[id]) return { error: `Figure "${id}" is given twice.` };
    if (!validFigure(f)) return { error: `Figure "${id}" needs a numeric value and a unit (${Object.keys(UNIT_CODES).join(', ')}).` };
    figures[id] = { value: f.value, unit: toUnit(f.unit) };
  }

  const extrasIn = args.extras === undefined ? [] : args.extras;
  if (!Array.isArray(extrasIn) || extrasIn.length > MAX_EXTRAS) return { error: `extras must be a list of at most ${MAX_EXTRAS} figures.` };
  const extras = [];
  const names = new Set();
  for (const e of extrasIn) {
    const name = e && typeof e.name === 'string' ? e.name.trim() : '';
    if (!name || name.length > MAX_EXTRA_NAME) return { error: `Each extra needs a name of 1 to ${MAX_EXTRA_NAME} characters.` };
    if (names.has(name.toLowerCase())) return { error: `Extra "${name}" is given twice.` };
    if (!validFigure(e)) return { error: `Extra "${name}" needs a numeric value and a unit (${Object.keys(UNIT_CODES).join(', ')}).` };
    names.add(name.toLowerCase());
    extras.push({ name, value: e.value, unit: toUnit(e.unit) });
  }
  if (Object.keys(figures).length === 0 && extras.length === 0) return { error: 'Give at least one figure or extra.' };

  return { row: { filing_url: args.filing_url, period_end: args.period_end, period_type: args.period_type, figures, extras } };
}

// An ESEF report package: .zip, or .xbri, the report-package extension some filers now use (BAT 2025); same zip inside.
const isEsefUrl = (url) => isFcaArtefactUrl(url) && /\.(zip|xbri)$/i.test(new URL(url).pathname);

const { pdfToText } = require('./pdfText');
const { readEsefText } = require('./esefText');

const DOC_TIMEOUT_MS = 30000;
const DOC_MAX_BYTES = 5 * 1024 * 1024;
const PDF_MAX_BYTES = 40 * 1024 * 1024; // full annual reports with images run to tens of MB
const DOC_MAX_CHARS = 200000;
const DOC_TTL_MS = 10 * 60 * 1000;
const docCache = new Map();

// get_document: an FCA filing (HTML announcement, PDF or ESEF report package) as text, DOC_MAX_CHARS
// at a time from `offset`, or from the first match of `find` at or after it. Redirects aren't followed, so the allow-list can't be
// sidestepped. Returns { url, title, text, offset, total_chars, truncated, next_offset? }
// or throws with a message for Claude.
async function fetchDocument(url, offset = 0, find = '') {
  const from = Number.isInteger(offset) && offset > 0 ? offset : 0;
  return documentPart(url, await wholeDocument(url), from, find);
}

// { title, text } of a filing, kept for a while.
async function wholeDocument(url) {
  if (!isFcaArtefactUrl(url)) throw new Error('Only FCA filing links (https://data.fca.org.uk/artefacts/...) can be read. Use a url from search_reports.');
  const hit = docCache.get(url);
  const full = hit && Date.now() - hit.at < DOC_TTL_MS ? hit.doc : await loadDocument(url);
  if (full !== (hit && hit.doc)) {
    if (docCache.size >= 20) docCache.clear();
    docCache.set(url, { at: Date.now(), doc: full });
  }
  return full;
}

// The part of a read document get_document returns: DOC_MAX_CHARS from `from`, or from the first match of `find`.
function documentPart(url, full, from, find) {
  if (find) {
    const at = full.text.toLowerCase().indexOf(String(find).toLowerCase(), from);
    if (at < 0) throw new Error(`"${String(find).slice(0, 100)}" does not appear in this document${from ? ` after offset ${from}` : ''}.`);
    from = at;
  }
  const text = full.text.slice(from, from + DOC_MAX_CHARS);
  const next = from + text.length;
  return {
    url, title: full.title, text, offset: from, total_chars: full.text.length,
    truncated: next < full.text.length, ...(next < full.text.length ? { next_offset: next } : {}),
  };
}

async function loadDocument(url) {
  if (isEsefUrl(url)) return { title: '', text: await readEsefText(url) };
  const isPdfPath = /\.pdf$/i.test(new URL(url).pathname);
  let res;
  try {
    res = await fetch(url, { redirect: 'manual', signal: AbortSignal.timeout(DOC_TIMEOUT_MS) });
  } catch (err) {
    throw new Error(`Couldn't reach the FCA: ${err.message || err}`);
  }
  if (res.status >= 300 && res.status < 400) throw new Error('The FCA redirected this link; it was not followed.');
  if (!res.ok) throw new Error(`The FCA returned ${res.status} for this link.`);
  const type = String((res.headers && res.headers.get && res.headers.get('content-type')) || '').toLowerCase();
  const pdf = type.includes('pdf') || (isPdfPath && !type.includes('html'));
  if (!pdf && !type.includes('html') && !type.includes('text/plain')) throw new Error(`Unsupported document type: ${type || 'unknown'}.`);
  const max = pdf ? PDF_MAX_BYTES : DOC_MAX_BYTES;
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.length > max) throw new Error(`The document is too large to read (over ${max / 1024 / 1024} MB).`);
  if (pdf) return { title: '', text: await pdfToText(buf) };
  const html = buf.toString('utf8');
  return type.includes('html') ? { title: title(html), text: htmlToText(html) } : { title: '', text: html.trim() };
}

module.exports = { CORE_FIGURES, UNIT_CODES, PERIOD_TYPES, isFcaArtefactUrl, isEsefUrl, validDate, htmlToText, title, validateFigures, fetchDocument, wholeDocument, documentPart };
