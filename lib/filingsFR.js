// France (ADR-040): two official sources. Large companies file their annual report with the AMF as a universal
// registration document, and only a notice reaches info-financiere; everything else is on info-financiere, which
// has the LEI. company.source_id is the AMF's own company ID (RS00001689), confirmed by the user when it is added.
const { politeFetch, withOffset } = require('./politeFetch');

const INFO_URL = 'https://www.info-financiere.gouv.fr/api/explore/v2.0/catalog/datasets/flux-amf-new-prod/records';
const AMF_URL = 'https://bdif.amf-france.org/back/api/';
const HOSTS = new Set(['www.info-financiere.gouv.fr', 'bdif.amf-france.org']);
const allowed = (url) => { const u = new URL(url); return u.protocol === 'https:' && HOSTS.has(u.host); };
const ANNUAL = 'Annual Financial Report';
const HALF_YEAR = 'Half-year Financial Report';
const LANGUAGES = { 'Français': 'fr', Anglais: 'en' };
const SOURCE_ID_RE = /^RS\d{8}$/;

async function getJson(url, params) {
  const body = await politeFetch(`${url}?${new URLSearchParams(params)}`, { allowed });
  try { return JSON.parse(body.toString('utf8')); } catch { throw new Error(`${new URL(url).hostname} returned something other than JSON.`); }
}

// 003000 is the annual report code and 004000 the half-year one, but LVMH files its audited annual accounts under
// 004000 every year, so the title decides there.
const ANNUAL_TITLE = /comptes consolid|consolidated financial st/i;
const HALF_YEAR_TITLE = /semestr|half|interim|six.month|\b(30 juin|june 30|30 june)\b/i;
const typeOf = (code, title) => (code === '003000' || (ANNUAL_TITLE.test(title) && !HALF_YEAR_TITLE.test(title)) ? ANNUAL : HALF_YEAR);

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

async function fromInfoFinanciere(company, from, to) {
  const fields = await infoRecords(`identificationsociete_iso_cd_lei="${company.lei}" and informationdeposee_inf_stp_inf in ("003000","004000") and uin_dat_amf>=date'${from.toISOString().slice(0, 10)}'`);
  return fields.map((f) => {
    if (!f.uin_idt_uin || !f.uin_dat_amf || !f.informationdeposee_inf_stp_inf || !f.url_de_recuperation || f.identificationsociete_iso_cd_lei !== company.lei) {
      throw new Error('The info-financiere.gouv.fr response has changed: a filing is missing its ID, LEI, date, type or link.');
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
  if (!company.source_id) return [];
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
  return { companies, amf_companies: matches, note: "add_company needs the lei and, as source_id, the same company's ID from amf_companies. Subsidiaries share names: ask the user to confirm the match first." };
}

async function checkCompany({ lei, source_id: sourceId }) {
  const [found] = await infoCompanies(`identificationsociete_iso_cd_lei="${lei}"`);
  if (!found) throw new Error(`${lei} has no filings on info-financiere.gouv.fr, so there would be nothing to track.`);
  if (sourceId === 'none') return { name: found.name, source_id: '', note: 'No AMF ID: annual reports filed only with the AMF will be missing.' };
  if (!SOURCE_ID_RE.test(sourceId || '')) {
    const options = (await amfCompanies(found.name)).map((c) => `${c.source_id} ${c.name}`).join('; ');
    throw new Error(`source_id must be the AMF's company ID for ${found.name}. Possible matches: ${options || 'none found under that name'}. Ask the user to confirm one, or pass "none" if the AMF doesn't list the company.`);
  }
  const { result } = await amfSearch({ Jetons: sourceId });
  const issuer = result.flatMap((r) => r.societes || []).find((s) => s.jeton === sourceId);
  if (!issuer) throw new Error(`The AMF has no filings under ${sourceId}.`);
  return { name: found.name, source_id: sourceId, amf_name: issuer.raisonSociale };
}

module.exports = { fetchFilings, findCompanies, checkCompany };
