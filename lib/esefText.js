// ESEF annual reports (ADR-018, ADR-062): the FCA serves them as a zip report package holding one inline-XBRL .xhtml.
// This gives the report's text for Claude to read (get_document): one line per printed row, columns separated by tabs, and
// the XBRL tags of a row's numbers in square brackets at its end, which save_statements takes as each line's concept.
const zlib = require('zlib');
const { Readable, Writable } = require('stream');
const { pipeline } = require('stream/promises');

const MAX_ZIP_BYTES = 60 * 1024 * 1024; // held whole up to here; above it, read in parts (remoteZip)
const MAX_PACKAGE_BYTES = 400 * 1024 * 1024; // Harbour Energy 2025: 255 MB, nearly all of it pictures
const MAX_REPORT_BYTES = 600 * 1024 * 1024; // inflated, pictures included: they are dropped as they arrive
const MAX_TEXT_BYTES = 60 * 1024 * 1024; // without them: what is held
const TIMEOUT_MS = 90000;
const LARGE_TIMEOUT_MS = 5 * 60000;

// Zip -> the text of the largest .xhtml/.html under reports/.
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
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new Error('Damaged zip directory.');
    const entry = { method: buf.readUInt16LE(p + 10), csize: buf.readUInt32LE(p + 20), usize: buf.readUInt32LE(p + 24), local: buf.readUInt32LE(p + 42) };
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.toString('utf8', p + 46, p + 46 + nameLen);
    if (/(^|\/)reports\/[^/]+\.x?html?$/i.test(name) && (!best || entry.usize > best.usize)) best = entry;
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  if (!best) throw new Error('No inline XBRL report found in this zip.');
  if (best.usize > MAX_REPORT_BYTES) throw new Error('The report in this zip is too large to read.');
  return entryText(zip, best);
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
// A character code outside Unicode (a malformed filing) stays as written rather than failing the whole report.
const decode = (s) => s.replace(/&(#x?[0-9a-f]+|\w+);/gi, (m, e) => {
  if (e[0] === '#') {
    const code = e[1].toLowerCase() === 'x' ? parseInt(e.slice(2), 16) : Number(e.slice(1));
    return code >= 0 && code <= 0x10ffff ? String.fromCodePoint(code) : m;
  }
  return ENTITIES[e.toLowerCase()] ?? m;
});
// Report text is read as latin1 (see entryText); re-read it as utf8 for display text.
const utf8 = (s) => Buffer.from(s, 'latin1').toString('utf8');
// Block tags separate words; inline tags (spacer spans in PDF-converted reports) don't.
// Entities are decoded after the utf8 re-read: decoding first would turn "&#163;" into a lone latin1 byte, then garble it.
const cleanText = (html) => decode(utf8(html.replace(/<\/?(?:div|p|br|td|th|tr|li|table)\b[^>]*>/gi, ' ').replace(/<[^>]*>/g, '')))
  .replace(/\s+/g, ' ').replace(/\(\s+/g, '(').replace(/\s+\)/g, ')').replace(/\s+([,.:;])/g, '$1').trim();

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

// The tags of a row's numbers are marked in place, then moved to the end of the row.
const TAGS = /\u0001([^\u0002]*)\u0002/g;
function printedRow(cells) {
  const tags = new Set();
  const text = cells.map((c) => c.replace(TAGS, (m, name) => { tags.add(name); return ''; }).trim()).filter(Boolean).join('\t');
  return text && [text, ...(tags.size ? [`[${[...tags].join(' ')}]`] : [])].join('\t');
}

// Anything else in document order: a table row is a line, and so is each other block.
const BLOCK = /<\/?(?:div|p|br|h\d|li|ul|ol|table|section|tr)\b[^>]*>/i;
function flowRows(html) {
  const out = [];
  const blocks = (part) => { for (const b of part.split(BLOCK)) out.push([cleanText(b)]); };
  let from = 0;
  for (const m of html.matchAll(/<tr\b[\s\S]*?<\/tr>/gi)) {
    blocks(html.slice(from, m.index));
    out.push([...m[0].matchAll(/<t[dh]\b[^>]*?(?:\/>|>([\s\S]*?)<\/t[dh]>)/gi)].map((c) => cleanText(c[1] || '')));
    from = m.index + m[0].length;
  }
  blocks(html.slice(from));
  return out;
}

// Reports laid out by position (pdf2htmlEX: <div id="pfN">, text divs placed by CSS classes xNN = left, yNN = bottom;
// DataTracks: <div class="page" id="pageN">, left and bottom in each div's own style), one page at a time; [] for others.
// Text inside a clip box (<div class="c xN yN ...">) is placed from the box's corner, so the box's position is added.
// shortcut: a two-page spread gives one line holding both pages' rows, and letters a font keeps in the private-use range
// stay unreadable; the numbers and their tags are right in both. Upgrade if Claude can't tell the rows apart.
function pageRows(html) {
  const px = (axis) => {
    const out = {};
    for (const m of html.matchAll(new RegExp(`\\.(${axis}[0-9a-f]+(?:_\\d+)?)\\{${axis === 'x' ? 'left' : 'bottom'}:(-?[\\d.]+)px;?\\}`, 'g'))) out[m[1]] = Number(m[2]);
    return out;
  };
  const left = px('x');
  const bottom = px('y');
  const starts = [...html.matchAll(/<div (?:id="pf[0-9a-f]+(?:_\d+)?"|class="pf[^"]*" id="pf[0-9a-f]+(?:_\d+)?"|class="page" id="page\d+")/g)].map((m) => m.index);
  return starts.map((start, i) => {
    const page = html.slice(start, i + 1 < starts.length ? starts[i + 1] : html.length);
    const lines = new Map();
    const boxes = clipBoxes(page).map((b) => ({ ...b, x: left[b.cls.find((c) => c in left)] || 0, y: bottom[b.cls.find((c) => c in bottom)] || 0 }));
    let at = 0;
    let rest = ''; // what has no position of its own (Glencore 2023 has real tables on such pages): after the page's other text
    let from = 0;
    for (const m of textDivs(page)) {
      while (at < boxes.length && boxes[at].end <= m.index) at++;
      const box = at < boxes.length && boxes[at].start < m.index ? boxes[at] : { x: 0, y: 0 };
      const cls = attr(m[1], 'class').split(' ');
      const style = attr(m[1], 'style') || '';
      const inline = (prop) => { const v = new RegExp(`(?:^|;)\\s*${prop}:\\s*(-?[\\d.]+)px`).exec(style); return v ? Number(v[1]) : undefined; };
      const x = inline('left') ?? left[cls.find((c) => c in left)];
      const y = inline('bottom') ?? bottom[cls.find((c) => c in bottom)];
      if (x === undefined || y === undefined) continue;
      rest += page.slice(from, m.index);
      from = m.index + m[0].length;
      // A spacer inside one div is a gap between printed columns; inline divs are runs of the same text, not breaks.
      const text = m[2].split(/<span class="_(?: |_\d+ )_[0-9a-f]+">\s+<\/span>|<div class="_ _[0-9a-f]+ ?"[^>]*>\s+<\/div>/)
        .map((part) => cleanText(part.replace(/<\/?div\b[^>]*>/g, ''))).filter(Boolean);
      const key = Math.round(y + box.y);
      if (text.length) (lines.get(key) || lines.set(key, []).get(key)).push({ x: x + box.x, text });
    }
    rest += page.slice(from);
    return [...[...lines].sort((a, b) => b[0] - a[0]).map(([, cells]) => cells.sort((a, b) => a.x - b.x).flatMap((c) => c.text)), ...flowRows(rest)];
  });
}

function reportText(html) {
  const marked = html.replace(/<ix:header\b[\s\S]*?<\/ix:header>/g, '')
    .replace(/<ix:nonFraction\b[^>]*>/g, (tag) => (/\/>$/.test(tag) ? tag : `${tag}\u0001${attr(tag, 'name')}\u0002`))
    // One tag, one number: converted PDFs leave kerning gaps in it (Tesco: "6 9,91 6").
    .replace(/\u0002([^<]*)(?=<\/ix:nonFraction>)/g, (m) => m.replace(/\s+/g, ''));
  const pages = pageRows(marked);
  if (pages.some((rows) => rows.length)) return pages.map((rows, i) => [`[page ${i + 1}]`, ...rows.map(printedRow).filter(Boolean)].join('\n')).join('\n');
  return flowRows(marked.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, '')).map(printedRow).filter(Boolean).join('\n');
}

// Fetches an ESEF package from the FCA and returns its report's text. One at a time across the whole process: each can
// take ~150 MB. The caller (lib/figures.js) has checked the link.
let queue = Promise.resolve();
function readEsefText(url) {
  const run = queue.then(() => readNow(url));
  queue = run.catch(() => {});
  return run;
}

async function readNow(url) {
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
  return reportText(await readZip(source));
}

module.exports = { readZip, reportText, readEsefText };
