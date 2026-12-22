// French and Dutch filings (ADR-041), from saved responses: no network. The add round trip runs only with
// TEST_DATABASE_URL (a disposable database).
const { describe, it, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;
if (TEST_DATABASE_URL) process.env.DATABASE_URL = TEST_DATABASE_URL;
else delete process.env.DATABASE_URL;
const { LIMITS, politeFetch } = require('../lib/politeFetch');
Object.assign(LIMITS, { gapMs: 0, backoffMs: 1 });
const watchlistStore = require('../lib/watchlistStore');
const cacheStore = require('../lib/cacheStore');
const { fetchReports, refreshCompany, fullyFetched } = require('../lib/fetchReports');
const { handleMessage } = require('../lib/mcpServer');
const { isDocumentUrl } = require('../lib/euFilings');
const FR = require('../lib/filingsFR');

const fixture = (name) => fs.readFileSync(path.join(__dirname, 'fixtures', name), 'utf8');
const LVMH = { lei: 'IOG4E947OATN0KJYSD45', name: 'LVMH', kind: 'company', enabled: true, country: 'FR', source_id: 'RS00001689' };
const ASML = { lei: '724500Y6DUVHQD6OXN27', name: 'ASML', kind: 'company', enabled: true, country: 'NL', source_id: 'ASML Holding N.V.' };
const FROM = new Date('2024-01-01');
const ANNUAL = 'Annual Financial Report';
const HALF_YEAR = 'Half-year Financial Report';

// What each site answers; a test swaps one out to break it. Values: text, or a function returning a Response.
const WORKING = {
  info: () => fixture('fr-lvmh-reports.json'), infoGroup: () => fixture('fr-lvmh-company.json'), amf: () => fixture('fr-amf-lvmh.json'),
  autocomplete: () => '{"societesResult":[{"jeton":"RS00002845","raisonSociale":"LV GROUP"},{"jeton":"RS00001689","raisonSociale":"LVMH MOET HENNESSY-LOUIS VUITTON"}]}',
  afm: () => fixture('nl-afm-register.xml'), afmEntry: () => fixture('nl-asml-entry.html'),
};
let site;
let asked;
const realFetch = global.fetch;
global.fetch = async (url) => {
  asked.push(String(url));
  const u = new URL(url);
  const key = u.hostname === 'www.info-financiere.gouv.fr' ? (u.searchParams.has('group_by') ? 'infoGroup' : 'info')
    : u.pathname.endsWith('/Autocomplete') ? 'autocomplete' : u.pathname.endsWith('/informations') ? 'amf'
      : u.pathname === '/export.aspx' ? 'afm' : u.pathname.endsWith('/details') ? 'afmEntry' : 'document';
  if (!site[key]) throw new Error(`unexpected request: ${url}`);
  const answer = site[key](u);
  return typeof answer === 'string' ? new Response(answer) : answer;
};
after(() => { global.fetch = realFetch; });
beforeEach(() => { site = { ...WORKING }; asked = []; });
// A fresh copy, so one test's cached register doesn't answer the next.
const freshNL = () => { delete require.cache[require.resolve('../lib/filingsNL')]; return require('../lib/filingsNL'); };

let id = 0;
const call = async (name, args) => {
  const { result } = await handleMessage({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } });
  return result.structuredContent || result.content[0].text;
};

describe('adapters', () => {
  it('France: AMF registration documents and info-financiere reports become common records', async () => {
    const records = await FR.fetchFilings(LVMH, FROM);
    assert.deepEqual(records.find((r) => r.id === 'D.26-0195/ESEF'), {
      country: 'FR', id: 'D.26-0195/ESEF', lei: LVMH.lei, company: 'LVMH MOET HENNESSY-LOUIS VUITTON', type: ANNUAL,
      source_type: "Document d'enregistrement universel", period_end: null, published_at: '2026-04-01T16:04:08+02:00',
      title: "Document d'enregistrement universel 2025 D.26-0195 (ESEF)", language: 'fr',
      url: 'https://bdif.amf-france.org/back/api/v1/documents/2026/D.26-0195/CA8A1E35A6C70FC2DE6B35F0939523887728C2FE2C11DFAC7F9B5F7675629928.zip',
    });
    const half = records.find((r) => r.id === '114648_20260727');
    assert.equal(half.type, HALF_YEAR);
    assert.equal(half.language, 'en');
    assert.equal(half.period_end, null);
    assert.equal(half.published_at, '2026-07-27T15:50:00+00:00');
    assert.ok(records.every((r) => isDocumentUrl(r.url)));
    // Filed under the half-year code, but these are the audited annual accounts.
    assert.deepEqual(records.filter((r) => /consolid/i.test(r.title)).map((r) => r.type), [ANNUAL, ANNUAL]);
  });

  it('France: without an AMF ID, everything comes from info-financiere on LEI', async () => {
    const records = await FR.fetchFilings({ ...LVMH, source_id: '' }, FROM);
    const doc = records.find((r) => /FC156622038/.test(r.url));
    assert.deepEqual([doc.type, doc.language, isDocumentUrl(doc.url)], [ANNUAL, 'fr', true]); // filed under two codes
    assert.ok(asked.every((u) => u.includes('info-financiere')));
    // With one, the AMF's copies are used, not both.
    assert.ok(!(await FR.fetchFilings(LVMH, FROM)).some((r) => /FC156622038/.test(r.url)));
  });

  it('France: matches on the ISIN too, for filings with no LEI or an old one', async () => {
    const d = JSON.parse(fixture('fr-lvmh-reports.json'));
    d.records[0].record.fields.identificationsociete_iso_cd_lei = null;
    d.records[1].record.fields.identificationsociete_iso_cd_lei = 'OLD0OLD0OLD0OLD0OL11';
    d.records[2].record.fields.identificationsociete_iso_cd_isi = '999999999999';
    site.info = () => JSON.stringify(d);
    const company = { ...LVMH, source_id: 'FR0000121014' };
    assert.equal((await FR.fetchFilings(company, FROM)).length, d.records.length);
    assert.match(decodeURIComponent(asked[0]), /cd_isi="FR0000121014"/);
    const group = (rows) => () => JSON.stringify({ records: rows.map(([lei, isin]) => ({ record: { fields: { identificationsociete_iso_cd_lei: lei, identificationsociete_iso_cd_isi: isin, identificationsociete_iso_nom_soc: 'LVMH', filings: 1 } } })) });
    site.infoGroup = group([['OLD0OLD0OLD0OLD0OL11', 'FR0000121014'], [LVMH.lei, 'FR0000121014']]);
    assert.equal((await FR.checkCompany(company)).source_id, 'FR0000121014');
    site.infoGroup = group([['OLD0OLD0OLD0OLD0OL11', 'FR0000121014']]);
    await assert.rejects(FR.checkCompany(company), /not IOG4/);
    site.infoGroup = group([[null, 'FR0000121014']]);
    assert.equal((await FR.checkCompany(company)).name, 'LVMH');
  });

  it('France: a refresh of recent days asks once for every company, and a failure once too', async () => {
    const recent = (days) => new Date(Date.now() - days * 86400000);
    const companies = [LVMH.lei, 'A'.repeat(20), 'B'.repeat(20)].map((lei) => ({ lei, source_id: '' }));
    const got = await Promise.all(companies.map((c) => FR.fetchFilings(c, recent(2))));
    assert.equal(asked.length, 1);
    assert.deepEqual(got.slice(1), [[], []]);
    asked = [];
    site.info = () => new Response('', { status: 503 });
    for (const r of await Promise.allSettled(companies.map((c) => FR.fetchFilings(c, recent(5))))) assert.equal(r.status, 'rejected');
    assert.equal(asked.length, 3); // the 3 attempts of one request
  });

  it('Netherlands: only the exact filed name, annual and half-year, with Amsterdam times', async () => {
    const records = await freshNL().fetchFilings(ASML, FROM);
    assert.ok(records.length && records.every((r) => r.company === 'ASML Holding N.V.' && [ANNUAL, HALF_YEAR].includes(r.type)));
    const { url, ...annual } = records.find((r) => r.id === 'A2510-03564');
    assert.deepEqual(annual, {
      country: 'NL', id: 'A2510-03564', lei: ASML.lei, company: 'ASML Holding N.V.', type: ANNUAL, source_type: 'Annual financial report',
      period_end: '2025-12-31', published_at: '2026-02-25T11:11:34+01:00', title: 'asml-2025-12-31-1-en-A2510-03564.xbri', language: null,
    });
    assert.ok(isDocumentUrl(url) && !url.includes('&amp;'));
    const half = records.find((r) => r.type === HALF_YEAR);
    assert.equal(half.period_end, null);
    assert.match(half.published_at, /\+02:00$/);
    assert.deepEqual(await freshNL().fetchFilings({ ...ASML, source_id: 'ASML' }, FROM), []);
  });

  it('a changed or empty response is an error, not zero filings', async () => {
    const edit = (name, fn) => { const d = JSON.parse(fixture(name)); fn(d); return () => JSON.stringify(d); };
    for (const [key, answer] of [
      ['info', () => '{}'], ['info', () => '<html>'], ['info', edit('fr-lvmh-reports.json', (d) => { delete d.records[0].record.fields.uin_idt_uin; })],
      ['info', () => '{"total_count":4,"records":[]}'],
      ['amf', () => '{}'], ['amf', edit('fr-amf-lvmh.json', (d) => { delete d.result[0].documents; })], ['amf', edit('fr-amf-lvmh.json', (d) => { d.total = 90; })],
    ]) {
      site = { ...WORKING, [key]: answer };
      await assert.rejects(FR.fetchFilings(LVMH, FROM), /changed|other than JSON|more than one request/);
    }
    for (const xml of ['', '<vermeldingen></vermeldingen>', fixture('nl-afm-register.xml').replaceAll('<datum>', '<date>')]) {
      site = { ...WORKING, afm: () => xml };
      await assert.rejects(freshNL().fetchFilings(ASML, FROM), /changed/);
    }
    site = { ...WORKING, afmEntry: () => '<html></html>' };
    await assert.rejects(freshNL().fetchFilings(ASML, FROM), /no longer has a document link/);
  });
});

describe('politeFetch', () => {
  const url = 'https://example.org/a';
  it('tries 3 times on 429 and 5xx, and once on a refusal', async () => {
    site.document = () => new Response('', { status: 503 });
    await assert.rejects(politeFetch(url, { allowed: () => true }), /returned 503/);
    assert.equal(asked.length, 3);
    site.document = () => new Response('', { status: 403 });
    await assert.rejects(politeFetch(url, { allowed: () => true }), /returned 403/);
    assert.equal(asked.length, 4);
  });

  it('asks one host one request at a time, with the gap between them', async () => {
    LIMITS.gapMs = 40;
    const times = [];
    site.document = () => { times.push(Date.now()); return 'ok'; };
    await Promise.all([1, 2, 3].map(() => politeFetch('https://gap.example.org/a', { allowed: () => true })));
    LIMITS.gapMs = 0;
    assert.ok(times[1] - times[0] >= 35 && times[2] - times[1] >= 35, String(times));
  });
});

describe('get_document', () => {
  const DOC = 'https://bdif.amf-france.org/back/api/v1/documents/2026/x/';
  it('refuses other hosts, plain http, look-alikes, and other paths', async () => {
    for (const url of ['https://example.com/a.pdf', DOC.replace('https', 'http'), 'https://bdif.amf-france.org.example.com/back/api/v1/documents/a',
      'https://bdif.amf-france.org/back/api/v1/informations', 'https://user@www.afm.nl/downloadregisterfile.aspx?enc=1', 'https://www.afm.nl:8443/downloadregisterfile.aspx']) {
      assert.equal(typeof await call('get_document', { url }), 'string', url);
    }
    assert.deepEqual(asked, []);
  });

  it('refuses an approved link that redirects elsewhere, without asking the new address', async () => {
    for (const location of ['https://example.com/a.pdf', 'http://169.254.169.254/', '/404']) {
      asked = [];
      site.document = () => new Response(null, { status: 302, headers: { location } });
      assert.match(await call('get_document', { url: `${DOC}redirect.pdf` }), /not an approved document link/);
      assert.equal(asked.length, 1);
    }
  });

  it('reads a document once, then uses the kept copy', async () => {
    site.document = () => '<!doctype html><title>Report</title><body>Revenue 100</body>';
    const url = `${DOC}once-${Date.now()}.xhtml`;
    assert.match((await call('get_document', { url })).text, /Revenue 100/);
    assert.match((await call('get_document', { url, find: 'Revenue' })).text, /Revenue 100/);
    assert.equal(asked.length, 1);
  });

  it('gives an error and the link for a package it cannot read', async () => {
    site.document = () => new Response(Buffer.from('PK broken'));
    const answer = await call('get_document', { url: `${DOC}bad.zip` });
    assert.match(answer, /can't be read here/);
    assert.ok(answer.includes(`${DOC}bad.zip`));
  });
});

describe('refresh and search', () => {
  const real = { enabled: watchlistStore.enabled, listCompanies: watchlistStore.listCompanies };
  const search = async (leis) => (await fetchReports({ leis, days: 1000 }));
  before(() => Object.assign(watchlistStore, { enabled: true, listCompanies: async () => [LVMH, ASML] }));
  after(async () => {
    Object.assign(watchlistStore, real);
    if (!TEST_DATABASE_URL) return;
    const { getPool } = require('../lib/db');
    for (const table of ['nsm_filings', 'nsm_refresh']) await getPool().query(`DELETE FROM ${table} WHERE lei = ANY($1)`, [[LVMH.lei, ASML.lei]]);
    await getPool().query('DELETE FROM eu_documents WHERE url LIKE $1', ['%/documents/2026/x/%']);
  });

  it('one failed source keeps the other\'s filings and says so; the next refresh clears it without duplicates', async () => {
    // Never checked: an error, not "no filings", and no request from a reader.
    const unchecked = await search([LVMH.lei]);
    assert.equal(unchecked.status, 502);
    assert.match(unchecked.body.error, /not been fetched yet/);
    assert.deepEqual(asked, []);

    site.info = () => new Response('', { status: 503 });
    assert.match((await refreshCompany(LVMH.lei)).error, /info-financiere\.gouv\.fr returned 503/);
    assert.ok(!(await refreshCompany(ASML.lei)).error);
    let { body } = await search([LVMH.lei, ASML.lei]);
    assert.ok(body.reports.some((r) => r.country === 'NL') && body.reports.some((r) => r.id === 'FR:D.26-0195/PDF'));
    assert.equal(body.source_warnings.length, 1);
    assert.equal(body.source_warnings[0].lei, LVMH.lei);
    assert.equal(body.source_warnings[0].last_successful_refresh, null);
    const partial = body.reports.filter((r) => r.country === 'FR').length;

    site = { ...WORKING };
    assert.ok(!(await refreshCompany(LVMH.lei)).error);
    await refreshCompany(LVMH.lei);
    ({ body } = await search([LVMH.lei, ASML.lei]));
    assert.equal(body.source_warnings, undefined);
    // The Data integrity window (ADR-040) must not ask for it again.
    assert.ok(fullyFetched((await cacheStore.getStates([LVMH.lei])).get(LVMH.lei)));
    assert.equal(new Set(body.reports.map((r) => r.id)).size, body.reports.length);
    assert.ok(body.reports.filter((r) => r.country === 'FR').length > partial);
    const annual = body.reports.find((r) => r.id === 'NL:A2510-03564');
    assert.equal(annual.period_end, '2025-12-31');
    assert.equal(annual.category, ANNUAL);

    // A later failure keeps what is cached and gives the last good refresh.
    const before = body.reports.length;
    site.amf = () => '{}';
    await refreshCompany(LVMH.lei);
    ({ body } = await search([LVMH.lei, ASML.lei]));
    assert.equal(body.reports.length, before);
    assert.match(body.source_warnings[0].problem, /AMF response has changed/);
    assert.ok(Date.parse(body.source_warnings[0].last_successful_refresh) > Date.now() - 60000);
  });

  it('search_reports filters by country and list_companies gives it', async () => {
    assert.deepEqual([...new Set((await call('search_reports', { days: 1000, country: 'NL' })).reports.map((r) => r.country))], ['NL']);
    assert.match(await call('search_reports', { country: 'NO' }), /country must be one of: GB, FR, NL/);
    assert.deepEqual((await call('list_companies', {})).companies.map((c) => c.country), ['FR', 'NL']);
  });
});

describe('find_company and add_company', () => {
  it('find_company offers candidates and never picks one', async () => {
    const fr = await call('find_company', { query: 'LVMH', country: 'FR' });
    assert.equal(fr.companies[0].lei, LVMH.lei);
    assert.equal(fr.amf_companies.length, 2);
    const nl = await call('find_company', { query: 'asml', country: 'NL' });
    assert.equal(nl.companies[0].source_id, 'ASML Holding N.V.');
  });

  it('France needs only the LEI; an AMF ID is checked', async () => {
    assert.deepEqual(await FR.checkCompany({ lei: LVMH.lei }), { name: 'LVMH MOET HENNESSY-LOUIS VUITTON', source_id: '' });
    await assert.rejects(FR.checkCompany({ ...LVMH, source_id: 'LVMH' }), /ISIN, or the AMF's company ID/);
    assert.equal((await FR.checkCompany(LVMH)).source_id, LVMH.source_id);
    site.amf = () => '{"total":0,"result":[]}';
    await assert.rejects(FR.checkCompany(LVMH), /no filings under/);
  });

  it('the Netherlands needs the exact filed name, and the LEI in its ESEF package must match', async () => {
    const NL = freshNL();
    await assert.rejects(NL.checkCompany({ lei: ASML.lei, source_id: 'ASML' }, async () => ASML.lei), /exact name/);
    await assert.rejects(NL.checkCompany(ASML, async () => LVMH.lei), /carries LEI/);
    assert.deepEqual(await NL.checkCompany(ASML, async () => ASML.lei), { name: 'ASML Holding N.V.', source_id: 'ASML Holding N.V.' });
  });

  it('adds a French company, and a page save keeps its country', { skip: !TEST_DATABASE_URL }, async () => {
    process.env.MCP_ALLOW_WRITES = '1';
    const { getPool } = require('../lib/db');
    const clear = () => Promise.all(['watchlist_companies', 'nsm_filings', 'nsm_refresh'].map((t) => getPool().query(`DELETE FROM ${t} WHERE lei = $1`, [LVMH.lei])));
    await watchlistStore.listCompanies(); // creates the tables
    await cacheStore.getStates([LVMH.lei]);
    await clear();
    try {
      const args = { lei: LVMH.lei, kind: 'company', country: 'FR', source_id: LVMH.source_id };
      const saved = await call('add_company', args);
      assert.equal(saved.filings_fetched, true);
      assert.equal(saved.company.country, 'FR');
      const listed = await watchlistStore.listCompanies();
      await watchlistStore.saveCompanies(listed.map(({ country, source_id, ...c }) => c));
      const after = (await watchlistStore.listCompanies()).find((c) => c.lei === LVMH.lei);
      assert.deepEqual([after.country, after.source_id], ['FR', LVMH.source_id]);
      assert.equal((await call('add_company', args)).added, false);
    } finally {
      delete process.env.MCP_ALLOW_WRITES;
      await clear();
    }
  });
});
