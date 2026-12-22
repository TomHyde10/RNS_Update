// France (ADR-041, ADR-047): info-financiere has every annual and half-year report. Filings match on LEI or on
// the share's ISIN: about 1 report in 11 has no LEI, and AXA's are under an old one. company.source_id is that ISIN, or
// the AMF's own company ID (RS00001689, confirmed by the user): then the registration documents come from the AMF
// instead, which also has them as PDFs.
const { politeFetch, withOffset } = require('./politeFetch');

const INFO_URL = 'https://www.info-financiere.gouv.fr/api/explore/v2.0/catalog/datasets/flux-amf-new-prod/records';
const AMF_URL = 'https://bdif.amf-france.org/back/api/';
const HOSTS = new Set(['www.info-financiere.gouv.fr', 'bdif.amf-france.org']);
const allowed = (url) => { const u = new URL(url); return u.protocol === 'https:' && HOSTS.has(u.host); };
const ANNUAL = 'Annual Financial Report';
const HALF_YEAR = 'Half-year Financial Report';
const LANGUAGES = { 'Français': 'fr', Anglais: 'en' };
const AMF_ID_RE = /^RS\d{8}$/;
const ISIN_RE = /^[A-Z]{2}[A-Z0-9]{9}\d$/;
const LEI = 'identificationsociete_iso_cd_lei';
const ISIN = 'identificationsociete_iso_cd_isi';
const isinOf = (company) => (ISIN_RE.test(company.source_id || '') ? company.source_id : null);
const isTheirs = (f, company) => f[LEI] === company.lei || Boolean(isinOf(company) && f[ISIN] === isinOf(company));
const theirs = (company) => (isinOf(company) ? `(${LEI}="${company.lei}" or ${ISIN}="${isinOf(company)}")` : `${LEI}="${company.lei}"`);

async function getJson(url, params) {
  const body = await politeFetch(`${url}?${new URLSearchParams(params)}`, { allowed });
  try { return JSON.parse(body.toString('utf8')); } catch { throw new Error(`${new URL(url).hostname} returned something other than JSON.`); }
}

// 003000 is the annual report code and 004000 the half-year one, but LVMH files its audited annual accounts under
// 004000 every year, so the title decides there.
const ANNUAL_TITLE = /comptes consolid|consolidated financial st/i;
const HALF_YEAR_TITLE = /semestr|half|interim|six.month|\b(30 juin|june 30|30 june)\b/i;
const typeOf = (code, title) => (code.includes('003000') || (ANNUAL_TITLE.test(title) && !HALF_YEAR_TITLE.test(title)) ? ANNUAL : HALF_YEAR);

async function infoRecords(where) {
  const out = [];
  for (let offset = 0; ; offset += 100) {
    const data = await getJson(INFO_URL, { where, order_by: 'uin_dat_amf desc', limit: 100, offset });
    if (!data || !Array.isArray(data.records) || typeof data.total_count !== 'number' || (data.total_count > offset && !data.records.length)) {
      throw new Error('The info-financiere.gouv.fr response has changed: no list of records.');
    }
    out.push(...data.records.map((r) => (r && r.record && r.record.fields) || {}));
    if (out.length >= data.total_count) return out;
  }
}

// A registration document has two codes, as text: ["300005", "003000"].
const REPORTS = '(informationdeposee_inf_stp_inf like "003000" or informationdeposee_inf_stp_inf like "004000")';
const REGISTRATION = '300005';

// A scheduled refresh asks for the last few days: one answer for the whole of France, shared by every company. A
// failed one is kept too, so hundreds of companies don't each retry a site that is down.
const TTL_MS = 10 * 60 * 1000;
const SHARED_DAYS = 31;
const shared = new Map(); // first day -> { at, records }
function sinceDay(day) {
  for (const [key, s] of shared) if (Date.now() - s.at > TTL_MS) shared.delete(key);
  if (!shared.has(day)) shared.set(day, { at: Date.now(), records: infoRecords(`${REPORTS} and uin_dat_amf>=date'${day}'`) });
  return shared.get(day).records;
}

async function fromInfoFinanciere(company, from, to) {
  const day = from.toISOString().slice(0, 10);
  const fields = Date.now() - from < SHARED_DAYS * 86400000
    ? (await sinceDay(day)).filter((f) => !(LEI in f) || !(ISIN in f) || isTheirs(f, company))
    : await infoRecords(`${theirs(company)} and ${REPORTS} and uin_dat_amf>=date'${day}'`);
  return fields.filter((f) => !(AMF_ID_RE.test(company.source_id || '') && String(f.informationdeposee_inf_stp_inf).includes(REGISTRATION))).map((f) => {
    if (!f.uin_idt_uin || !f.uin_dat_amf || !f.informationdeposee_inf_stp_inf || !f.url_de_recuperation || !isTheirs(f, company)) {
      throw new Error('The info-financiere.gouv.fr response has changed: a filing is missing its ID, issuer, date, type or link.');
    }
    const title = f.informationdeposee_inf_tit_inf || '';
    return {
      country: 'FR', id: f.uin_idt_uin, lei: company.lei, company: f.identificationsociete_iso_nom_soc, type: typeOf(f.informationdeposee_inf_stp_inf, title),
      source_type: f.sous_type_d_information || f.informationdeposee_inf_stp_inf, period_end: null, published_at: f.uin_dat_amf, title,
      url: f.url_de_recuperation, language: LANGUAGES[f.informationdeposee_inf_lng_inf] || null,
    };
  }).filter((r) => new Date(r.published_at) >= from && new Date(r.published_at) <= to);
}

async function amfSearch(params) {
  const data = await getJson(`${AMF_URL}v1/informations`, { ...params, From: 0, Size: 50 });
  if (!data || !Array.isArray(data.result) || typeof data.total !== 'number' || (data.total && !data.result.length)) throw new Error('The AMF response has changed: no list of filings.');
  return data;
}

// Each document is one record: the ESEF package (its figures) and the PDF (its text), as the NSM also lists both.
async function fromAmf(company, from, to) {
  if (!AMF_ID_RE.test(company.source_id || '')) return [];
  const { result, total } = await amfSearch({ Jetons: company.source_id, TypesInformation: 'VISA', TypesDocument: 'DocumentEnregistrementUniversel' });
  if (total > result.length) throw new Error(`The AMF lists ${total} registration documents for this company, more than one request returns.`);
  return result.flatMap((r) => {
    const issuer = Array.isArray(r.societes) && r.societes.find((s) => s.jeton === company.source_id);
    if (!r.numero || !r.dateMiseEnLigne || !r.datePublication || !Array.isArray(r.documents) || !issuer) throw new Error('The AMF response has changed: a filing is missing its number, date, issuer or documents.');
    // datePublication moves when the AMF re-issues an entry; dateMiseEnLigne is when it first went online, Paris time.
    const published = withOffset(r.dateMiseEnLigne.slice(0, 19), 'Europe/Paris');
    if (new Date(r.datePublication) < from || new Date(published) > to) return [];
    const files = r.documents.filter((d) => d.path && d.accessible !== false);
    const pick = [files.find((d) => /\.(zip|xbri)$/i.test(d.path)), files.find((d) => /\.pdf$/i.test(d.path))].filter(Boolean);
    if (!pick.length) throw new Error(`The AMF response has changed: ${r.numero} has no readable document.`);
    return pick.map((d) => {
      const kind = /\.pdf$/i.test(d.path) ? 'PDF' : 'ESEF';
      return {
        country: 'FR', id: `${r.numero}/${kind}`, lei: company.lei, company: issuer.raisonSociale, type: ANNUAL, source_type: "Document d'enregistrement universel",
        period_end: null, published_at: published, title: r.titre || `Document d'enregistrement universel ${r.anneeComptable || ''} ${r.numero} (${kind})`.replace(/ +/g, ' '),
        url: `${AMF_URL}v1/documents/${d.path}`, language: r.langue ? r.langue.toLowerCase() : null,
      };
    });
  });
}

// If one source fails, the error carries the other's records as `partial`.
async function fetchFilings(company, from, to = new Date()) {
  const results = await Promise.allSettled([fromAmf(company, from, to), fromInfoFinanciere(company, from, to)]);
  const records = results.flatMap((r) => r.value || []);
  const errors = results.filter((r) => r.status === 'rejected').map((r) => r.reason.message || String(r.reason));
  if (errors.length) throw Object.assign(new Error(errors.join(' ')), { partial: records });
  return records;
}

// A grouped query's reply has no total_count and keeps the grouped fields' own names.
async function infoCompanies(where) {
  const names = 'identificationsociete_iso_cd_lei,identificationsociete_iso_nom_soc';
  const data = await getJson(INFO_URL, {
    where: `${where} and identificationsociete_iso_cd_lei is not null`,
    select: `${names},count(*) as filings,max(uin_dat_amf) as last`, group_by: names, order_by: 'filings desc', limit: 8,
  });
  if (!data || !Array.isArray(data.records)) throw new Error('The info-financiere.gouv.fr response has changed: no list of companies.');
  return data.records.map(({ record: { fields: f } }) => ({ lei: f.identificationsociete_iso_cd_lei, name: f.identificationsociete_iso_nom_soc, country: 'FR', filings: f.filings, lastFiled: f.last || null }));
}

async function amfCompanies(name) {
  const data = await getJson(`${AMF_URL}Autocomplete`, { Research: name, TypeDonneesAutocomplete: 1 });
  if (!data || !Array.isArray(data.societesResult)) throw new Error('The AMF response has changed: no list of companies.');
  return data.societesResult.map((s) => ({ source_id: s.jeton, name: s.raisonSociale }));
}

async function findCompanies(q) {
  const isLei = /^[A-Z0-9]{20}$/i.test(q);
  const text = q.replace(/["\\]/g, ' ').trim();
  const companies = (await infoCompanies(isLei ? `identificationsociete_iso_cd_lei="${q.toUpperCase()}"` : `identificationsociete_iso_nom_soc like "${text}"`));
  const matches = await amfCompanies(isLei ? (companies[0] ? companies[0].name : '') || q : text);
  return { companies, amf_companies: matches, note: "add_company needs the lei, and works best with the share's ISIN as source_id: some filings have no LEI. Or the same company's ID from amf_companies as source_id adds its registration documents as PDFs. Subsidiaries share names: ask the user to confirm that match first." };
}

async function checkCompany({ lei, source_id: sourceId }) {
  const isin = isinOf({ source_id: sourceId });
  if (isin) {
    // Its filings must have this LEI, or none at all: another company's LEI alone means the two don't belong together.
    const fields = `${LEI},${ISIN},identificationsociete_iso_nom_soc`;
    const data = await getJson(INFO_URL, { where: theirs({ lei, source_id: isin }), select: `${fields},count(*) as filings`, group_by: fields, order_by: 'filings desc', limit: 100 });
    if (!data || !Array.isArray(data.records)) throw new Error('The info-financiere.gouv.fr response has changed: no list of companies.');
    const rows = data.records.map((r) => r.record.fields);
    const own = rows.filter((f) => f[ISIN] === isin);
    if (!own.length) throw new Error(`No filings on info-financiere.gouv.fr have the ISIN ${isin}.`);
    if (!own.some((f) => f[LEI] === lei) && own.some((f) => f[LEI])) throw new Error(`Filings with the ISIN ${isin} have the LEI ${own.find((f) => f[LEI])[LEI]}, not ${lei}.`);
    return { name: (rows.find((f) => f[LEI] === lei) || own[0]).identificationsociete_iso_nom_soc, source_id: isin };
  }
  const [found] = await infoCompanies(`${LEI}="${lei}"`);
  if (!found) throw new Error(`${lei} has no filings on info-financiere.gouv.fr, so there would be nothing to track.`);
  if (!sourceId) return { name: found.name, source_id: '' };
  if (!AMF_ID_RE.test(sourceId)) throw new Error('source_id must be the share\'s ISIN, or the AMF\'s company ID, e.g. "RS00001689" (see find_company), or left out.');
  const { result } = await amfSearch({ Jetons: sourceId });
  const issuer = result.flatMap((r) => r.societes || []).find((s) => s.jeton === sourceId);
  if (!issuer) throw new Error(`The AMF has no filings under ${sourceId}.`);
  return { name: found.name, source_id: sourceId, amf_name: issuer.raisonSociale };
}

module.exports = { fetchFilings, findCompanies, checkCompany };
