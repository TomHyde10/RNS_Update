// Directors' dealings (ADR-057), read from "Director/PDMR Shareholding" announcements, which follow one form: for each
// deal its nature, then prices and volumes, date and place. Only shares bought or sold in the market with their own money
// say anything: plans, awards, options, tax sales, reinvested dividends and moves between accounts count as nothing.
const { enabled, getPool } = require('./db');
const { politeFetch } = require('./politeFetch');
const { htmlToText } = require('./figures');
const { isHalfYearUrl: isAnnouncementUrl } = require('./halfYear');

const READER_VERSION = 1; // raise to read every announcement again
const DAYS = 183; // how far back dealings count
const NSM = 'https://data.fca.org.uk/artefacts/';

const BOUGHT = /purchas|acqui|bought|\bbuy|subscri/i;
const SOLD = /\bs ?ale\b|\bsales\b|\bsell|\bsold|dispos/i;
const ROUTINE = /\bplans?\b|scheme|\bSIP\b|\bSAYE\b|sharesave|partnership|matching|free shares|award|\boptions?\b|vest(ed|ing)|exercis|\bgrant|bonus|LTIP|incentive|dividend|\bDRIP\b|re-?invest|\btax\b|national insurance|withh|trustee|transfer|nominee|\bgift|donat|\bnil\b|in lieu|salary|\bfees?\b|remuneration|buy as you earn|\bBAYE\b|rights? (issue|acquired|to purchase)|in accordance with|under (an?|the|his|her|their) |allot|receipt|received|in specie|consideration|pledge|securit(y|ies) (for|over)|\bSIPP? provider/i;
const NATURE = /Nature of (?:the )?transactions?\b(?!\s*Prices?\b)\s*:?/gi; // not the heading of a table inside the box
// The whole deal in a sentence: "On 29 October 2026, A Person purchased 12,338 ordinary shares of US$0.50 each ... at £12.9672 per Share".
const SENTENCE = /\b(purchased|acquired|bought|sold)\s+(\d[\d,]*)\s+(?:[A-Z][\w&.]*\s+|plc\s+){0,4}(?:ordinary )?shares\b[^]{0,250}?\bat (?:an? (?:average )?price of )?£\d/gi;

// The numbers of the "Price(s) and volume(s)" box, in order. Item numbers, "1." or "(1)", aren't figures.
const numbers = (box) => [...box.replace(/^\s*(?:\(\d{1,2}\)|\d{1,2}[.)])(?=\s|$)/gm, ' ').matchAll(/(?<![\d.,])\d+(?:,\d{3})*(?:\.\d+)?|(?<![\d.,])\.\d+/g)].map((m) => Number(m[0].replace(/,/g, '')));

// [price, volume, price, volume...] without totals: some forms print price x volume beside each, and their sum.
function withoutTotals(list) {
  const out = [];
  let sum = 0;
  for (const n of list) {
    const product = out.length > 1 ? out[out.length - 1] * out[out.length - 2] : NaN;
    if (n > 100 && [product, product / 100, sum].some((t) => Math.abs(n - t) < Math.max(t * 0.0005, 0.02))) { if (Math.abs(n - sum) > 0.02) sum += n; } else out.push(n);
  }
  return out;
}

// The announcement's text -> shares bought less shares sold in the market, or null when it can't be told.
function parse(announcement) {
  const text = announcement.replace(/made in accordance with/gi, ''); // the law, not a plan
  const parts = text.split(NATURE).slice(1);
  const net = parts.length ? parseForm(parts) : null;
  if (net !== null) return net;
  const said = [...text.matchAll(SENTENCE)];
  if (said.length === 1) {
    const around = text.slice(Math.max(0, said[0].index - 300), said[0].index + said[0][0].length + 200);
    if (!ROUTINE.test(around)) return (/sold/i.test(said[0][1]) ? -1 : 1) * Number(said[0][2].replace(/,/g, ''));
  }
  // Some set the deals out in a table of their own.
  return !parts.length && ROUTINE.test(text) && !/market purchase|purchased? [^.]{0,40}(in|on) the (open )?market/i.test(text) ? 0 : null;
}
function parseForm(parts) {
  const deals = new Set();
  let net = 0;
  for (const part of parts) {
    const at = part.search(/Prices?(?:\(s\))?\s*(?:and|&)\s*volumes?/i);
    const nature = (at < 0 ? part.slice(0, 300).split(/^\s*Prices?\b/im)[0] : part.slice(0, at)).replace(/\s+/g, ' ');
    const [bought, sold] = [BOUGHT.test(nature), SOLD.test(nature)];
    if (ROUTINE.test(nature) || (bought && sold)) continue; // both: "bed and breakfast" into an ISA
    if (!bought && !sold) return null;
    const box = (at < 0 ? '' : part.slice(at).replace(/^.*?volumes?\s*(?:\(s\))?/is, '')).split(/Aggregated\s+information|Date of (?:the )?transaction/i)[0];
    if (/\bnil\b|for no payment/i.test(box)) continue; // given, not bought
    const found = withoutTotals(numbers(box.replace(/(\d) \. (\d)/g, '$1.$2')));
    if (at < 0 || !found.length || found.length % 2) return null;
    const volumeFirst = /^\W*volume/i.test(box);
    const volumes = found.filter((_, i) => (i % 2 === 1) !== volumeFirst);
    const prices = found.filter((_, i) => (i % 2 === 0) !== volumeFirst);
    if (volumes.some((v) => !(v > 0)) || prices.every((p) => p === 0)) return null;
    // One deal by two connected people is often announced once for each.
    const date = (/Date of (?:the )?transaction\S*\s*:?\s*([^\n]+)/i.exec(part) || [])[1] || '';
    const id = JSON.stringify([bought, found, date.trim()]);
    if (deals.has(id)) continue;
    deals.add(id);
    net += (bought ? 1 : -1) * volumes.reduce((a, b) => a + b, 0);
  }
  return Math.round(net);
}

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS director_deals (
        filing_url TEXT PRIMARY KEY,
        lei TEXT NOT NULL,
        filed DATE NOT NULL,
        net_shares BIGINT, -- null: the announcement was read and isn't clear
        reader_version INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS director_deals_lei ON director_deals (lei, filed DESC);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Reads the last DAYS' announcements not read yet: about 2,100 the first time, 20 a working day after. One that couldn't be
// downloaded is tried again next time. Returns { read, unclear, failed }, or null without a database or while running.
let reading = false;
async function readNew(leis, { cacheStore, whilePaused = () => null, fetch = politeFetch, now = new Date() }) {
  if (!enabled || reading) return null;
  reading = true;
  try {
    await ensureSchema();
    const out = { read: 0, unclear: 0, failed: 0 };
    const { rows } = await getPool().query('SELECT filing_url FROM director_deals WHERE lei = ANY($1) AND reader_version = $2', [leis, READER_VERSION]);
    const have = new Set(rows.map((r) => r.filing_url));
    let failures = 0;
    for (const { lei, link, filed } of await cacheStore.directorFilings(leis, new Date(now - DAYS * 86400000))) {
      const url = NSM + link;
      if (have.has(url) || !isAnnouncementUrl(url)) continue;
      if (failures >= 10) break; // ten in a row: the FCA's site is down
      await whilePaused();
      let net;
      try {
        net = parse(htmlToText((await fetch(url, { allowed: isAnnouncementUrl })).toString('utf8')));
        failures = 0;
      } catch {
        failures++;
        out.failed++;
        continue;
      }
      await getPool().query(
        `INSERT INTO director_deals (filing_url, lei, filed, net_shares, reader_version) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (filing_url) DO UPDATE SET net_shares = $4, reader_version = $5`,
        [url, lei, filed, net, READER_VERSION]
      );
      out[net === null ? 'unclear' : 'read']++;
    }
    return out;
  } finally {
    reading = false;
  }
}

// Shares the directors bought less sold in the DAYS to today: Map(lei -> number). A company with none filed has 0; one with an
// announcement that isn't clear or hasn't been read is left out. Empty until something has been read.
async function netBought(leis, { cacheStore, now = new Date() }) {
  if (!enabled || !leis.length) return new Map();
  await ensureSchema();
  const filings = (await cacheStore.directorFilings(leis, new Date(now - DAYS * 86400000)));
  const { rows } = await getPool().query('SELECT filing_url, net_shares FROM director_deals WHERE lei = ANY($1)', [leis]);
  if (!rows.length) return new Map();
  const read = new Map(rows.map((r) => [r.filing_url, r.net_shares === null ? null : Number(r.net_shares)]));
  const out = new Map(leis.map((lei) => [lei, 0]));
  for (const { lei, link } of filings) {
    const net = read.get(NSM + link);
    if (net == null) out.set(lei, null);
    else if (out.get(lei) !== null) out.set(lei, out.get(lei) + net);
  }
  return new Map([...out].filter(([, n]) => n !== null));
}

module.exports = { READER_VERSION, DAYS, enabled, ensureSchema, parse, readNew, netBought };
