// Netherlands (ADR-041): the AFM's financial reporting register. One XML export lists every filing by every
// issuer; each filing's own page holds the link to its document. The register has no LEI and no issuer ID, so a
// company is matched on its exact filed name, confirmed by the user when it is added (company.source_id).
const { politeFetch, withOffset } = require('./politeFetch');

const SITE = 'https://www.afm.nl';
const EXPORT_URL = `${SITE}/export.aspx?type=e8825b05-4004-4301-b736-651e8c61053d&format=xml`;
const ENTRY_URL = `${SITE}/en/sector/registers/meldingenregisters/financiele-verslaggeving/details?id=`;
const TYPES = { 'Annual financial report': 'Annual Financial Report', 'Half-yearly financial report': 'Half-year Financial Report' };
const allowed = (url) => { const u = new URL(url); return u.protocol === 'https:' && u.host === 'www.afm.nl'; };

const unescape = (s) => s.replace(/&(amp|lt|gt|quot|apos);/g, (_, e) => ({ amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" })[e]);
const pad = (n) => String(n).padStart(2, '0');

function parseRegister(xml) {
  const rows = [...xml.matchAll(/<vermelding><id>[\s\S]*?<\/objecttype_eng>/g)].map(([entry]) => {
    const get = (tag) => { const m = new RegExp(`<${tag}>([^<]*)</${tag}>`).exec(entry); return m ? unescape(m[1]) : null; };
    const row = { id: get('id'), name: get('uitgevende-instelling'), type: get('objecttype_eng'), filename: get('filename') || '' };
    const d = /^(\d+)\/(\d+)\/(\d{4}) (\d+):(\d\d):(\d\d) (AM|PM)$/.exec(get('datum') || '');
    if (!row.id || !row.name || !row.type || !d) throw new Error('The AFM register export has changed: a filing is missing its ID, name, type or date.');
    // The AFM states no time zone: read as Amsterdam time.
    row.published = withOffset(`${d[3]}-${pad(d[1])}-${pad(d[2])}T${pad((d[4] % 12) + (d[7] === 'PM' ? 12 : 0))}:${d[5]}:${d[6]}`, 'Europe/Amsterdam');
    return row;
  });
  if (!rows.some((r) => TYPES[r.type])) throw new Error('The AFM register export has changed: no annual or half-year reports in it.');
  return rows;
}

// Every company shares one export per refresh.
const TTL_MS = 10 * 60 * 1000;
let register = null;
function readRegister() {
  if (!register || Date.now() - register.at > TTL_MS) {
    const rows = politeFetch(EXPORT_URL, { allowed, timeoutMs: 60000 }).then((b) => parseRegister(b.toString('utf8')));
    register = { at: Date.now(), rows };
    rows.catch(() => { if (register && register.rows === rows) register = null; });
  }
  return register.rows;
}

async function documentUrl(id) {
  const html = (await politeFetch(ENTRY_URL + encodeURIComponent(id), { allowed })).toString('utf8');
  const link = /href="(\/downloadregisterfile\.aspx\?[^"]+)"/i.exec(html);
  if (!link) throw new Error(`The AFM page for filing ${id} no longer has a document link.`);
  return SITE + unescape(link[1]);
}

// ESEF packages are named after the period they report (asml-2025-12-31-1-en); nothing else in the register gives it.
function periodEnd(row) {
  const m = /\.(zip|xbri|xhtml)$/i.test(row.filename) && /(?:^|\D)(\d{4}-\d\d-\d\d)-/.exec(row.filename);
  return m && !Number.isNaN(Date.parse(m[1])) && m[1] < row.published.slice(0, 10) ? m[1] : null;
}

async function fetchFilings(company, from, to = new Date()) {
  const rows = (await readRegister()).filter((r) => r.name === company.source_id && TYPES[r.type]
    && new Date(r.published) >= from && new Date(r.published) <= to);
  const records = [];
  for (const r of rows) {
    records.push({
      country: 'NL', id: r.id, lei: company.lei, company: r.name, type: TYPES[r.type], source_type: r.type, period_end: periodEnd(r),
      published_at: r.published, title: r.filename || r.type, url: r.filename ? await documentUrl(r.id) : ENTRY_URL + r.id, language: null,
    });
  }
  return records;
}

const leiIn = (filename) => (/^([A-Z0-9]{18}\d\d)-/.exec(filename) || [])[1] || null;

// Issuers whose filed name contains the query, or whose LEI appears in a file name (about 1 filing in 27).
async function findCompanies(q) {
  const byName = new Map();
  for (const r of await readRegister()) {
    const c = byName.get(r.name) || { lei: null, name: r.name, source_id: r.name, country: 'NL', filings: 0, lastFiled: r.published };
    c.filings++;
    if (r.published > c.lastFiled) c.lastFiled = r.published;
    c.lei = c.lei || leiIn(r.filename);
    byName.set(r.name, c);
  }
  const text = q.toLowerCase();
  const companies = [...byName.values()].filter((c) => c.name.toLowerCase().includes(text) || c.lei === q.toUpperCase())
    .sort((a, b) => b.filings - a.filings).slice(0, 8);
  return { companies, note: 'The AFM register has no company ID: source_id is the exact filed name. Ask the user to confirm it before add_company. A null lei is unknown; add_company checks the one you give.' };
}

// Checks a confirmed name and LEI before it is watched. readLei(url) returns the LEI inside an ESEF package.
async function checkCompany({ lei, source_id: name }, readLei) {
  const rows = (await readRegister()).filter((r) => r.name === name);
  if (!rows.length) throw new Error(`source_id must be the company's exact name in the AFM register; "${name || ''}" is not there. Use find_company with country NL, and ask the user to confirm the match.`);
  const packages = rows.filter((r) => /\.(zip|xbri)$/i.test(r.filename) && r.type === 'Annual financial report').sort((a, b) => b.published.localeCompare(a.published));
  if (!packages.length) return { name, source_id: name, note: 'The LEI could not be checked: this company has filed no ESEF package.' };
  const filed = leiIn(packages[0].filename) || await readLei(await documentUrl(packages[0].id));
  if (!filed) return { name, source_id: name, note: 'The LEI could not be checked: none was found in the latest ESEF package.' };
  if (filed !== lei) throw new Error(`${name}'s latest ESEF package carries LEI ${filed}, not ${lei}.`);
  return { name, source_id: name };
}

module.exports = { fetchFilings, findCompanies, checkCompany };
