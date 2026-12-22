// European filings (ADR-041): picks the national source for a company and reads its documents. To remove the
// feature, follow "Removing it" in the README's European filings section.
const { politeFetch } = require('./politeFetch');
const cacheStore = require('./cacheStore');
const { htmlToText, title } = require('./figures');
const { pdfToText } = require('./pdfText');
const { readZip, buildStatements, inEsefQueue, BUILDER_VERSION } = require('./esef');

const SOURCES = { FR: require('./filingsFR'), NL: require('./filingsNL') };
const COUNTRIES = ['GB', ...Object.keys(SOURCES)];
const isEuropean = (country) => Boolean(SOURCES[country]);

// A common record in the shape the filing cache and its readers use for NSM filings (lib/fetchReports.js).
function toItem(r) {
  return {
    lei: r.lei, company: r.company, headline: r.title, type: r.type, disclosure_id: `${r.country}:${r.id}`, publication_date: r.published_at,
    html_link: r.url, country: r.country, source_type: r.source_type, period_end: r.period_end, language: r.language,
  };
}

// Returns { items, error? }: a failed source still gives whatever the company's other source returned.
async function fetchItems(company, from) {
  try {
    return { items: (await SOURCES[company.country].fetchFilings(company, from)).map(toItem) };
  } catch (err) {
    return { items: (err.partial || []).map(toItem), error: err.message || String(err) };
  }
}

const findCompanies = (country, q) => SOURCES[country].findCompanies(q);
const checkCompany = (country, company) => SOURCES[country].checkCompany(company, async (url) => (await loadDocument(url)).lei || null);

// Where get_document may read, besides the FCA: https, these exact hosts, and only their document paths.
const DOCUMENTS = {
  'www.afm.nl': /^\/downloadregisterfile\.aspx$/i,
  'bdif.amf-france.org': /^\/back\/api\/v1\/documents\//,
  'fr.ftp.opendatasoft.com': /^\/datadila\/INFOFI\//,
};
function isDocumentUrl(value) {
  let url;
  try { url = new URL(String(value || '')); } catch { return false; }
  return url.protocol === 'https:' && !url.port && !url.username && !url.password && Object.hasOwn(DOCUMENTS, url.hostname)
    && DOCUMENTS[url.hostname].test(url.pathname);
}

const MAX_BYTES = 60 * 1024 * 1024; // ESEF packages and full annual reports run to tens of MB

async function readPackage(buf) {
  const { report, ...linkbases } = await readZip(buf);
  const lei = /<(?:\w+:)?identifier\b[^>]*>\s*([A-Z0-9]{20})\s*</.exec(report);
  return { esef: buildStatements(report, linkbases), lei: lei && lei[1], builder_version: BUILDER_VERSION };
}

async function parseDocument(buf) {
  const start = buf.subarray(0, 1024).toString('latin1');
  if (start.startsWith('PK')) return inEsefQueue(() => readPackage(buf));
  if (start.includes('%PDF-')) return { title: '', text: await pdfToText(buf) };
  if (/<(\?xml|!doctype html|html)/i.test(start)) {
    const html = buf.toString('utf8').replace(/data:[a-z]+\/[^"')]+/gi, ''); // embedded images
    return { title: title(html), text: htmlToText(html) };
  }
  throw new Error('It is not a PDF, web page or ESEF package.');
}

// Reads a document once: what was read is kept (lib/cacheStore.js) and used from then on.
const loading = new Map();
function loadDocument(url) {
  if (!loading.has(url)) loading.set(url, load(url).finally(() => loading.delete(url)));
  return loading.get(url);
}
async function load(url) {
  const kept = await cacheStore.readDocument(url).catch(() => null);
  if (kept && (!kept.esef || kept.builder_version === BUILDER_VERSION)) return kept;
  const buf = await politeFetch(url, { allowed: isDocumentUrl, timeoutMs: 90000, maxBytes: MAX_BYTES });
  let doc;
  try {
    doc = await parseDocument(buf);
  } catch (err) {
    throw new Error(`This document can't be read here: ${err.message || err} Open it directly: ${url}`);
  }
  await cacheStore.saveDocument(url, doc).catch((err) => console.error('Keeping a European document failed:', err.message || err));
  return doc;
}

module.exports = { COUNTRIES, isEuropean, fetchItems, findCompanies, checkCompany, isDocumentUrl, loadDocument };
