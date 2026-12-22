// ADR-059: checks what EODHD says a held company pays against what the company announced. It only points out what it couldn't
// confirm; a wrong one is put right by hand in priceStore's DIVIDEND_FIXES.
const { enabled, getPool } = require('./db');
const { politeFetch } = require('./politeFetch');
const { htmlToText } = require('./figures');
const { isHalfYearUrl: isAnnouncementUrl } = require('./halfYear');
const { DIVIDEND_FIXES } = require('./priceStore');

const READER_VERSION = 1; // raise to check every dividend again
const DAYS = 130; // from a final dividend's announcement to its ex-date, at most
const AFTER = 45; // to the meeting that votes on it, whose results give the amount again
const MOST = 6; // announcements read for one dividend
const NSM = 'https://data.fca.org.uk/artefacts/';
const WANTED = /\bresults?\b|divid|\bhalf\b|annual fin|trading statement|quarter|interim|distribution|return of capital/i;
const NOT = /notice of|pdmr|voting rights|own shares|holding\(s\)|block (listing|admission)|tender offer|equity issue/i;

const NEAR = 160; // characters from the word "dividend" to its amount
const AMOUNT = /(?:(US\$|\$|€|£)\s?(\d+(?:\.\d+)?)(?!\s?(?:m|bn|k|million|billion|thousand)\b|[\d,.]*\d))|(?:(?<![\d.,])(\d+(?:\.\d+)?)\s?(?:(pence|pps|p)\b|(?:(US|euro?)[\s-]?)?(cents?|c|¢)(?![a-z])))/gi;
// The different amounts a share in an announcement's sentences about dividends, in order: [{ value, currencies }], in pounds,
// dollars or euros. With an ordinary and a special dividend, which EODHD adds up, their sum too.
function amountsIn(text) {
  const flat = String(text).replace(/\s+/g, ' ');
  // A REIT's dividend in its two parts isn't the dividend; EODHD sometimes has only one of them.
  const parts = /\bnon-?\s?(PID|property income)/i.test(flat);
  const out = [];
  for (const m of flat.matchAll(AMOUNT)) {
    const around = flat.slice(Math.max(0, m.index - NEAR), m.index + m[0].length + NEAR);
    if (!/dividend|distribution|return of capital/i.test(around)) continue;
    if (parts && /^[^.;]{0,60}\b(PID|property income)/i.test(flat.slice(m.index + m[0].length, m.index + m[0].length + 80))) continue;
    const [, sign, whole, small, pence, , cents] = m;
    if (sign) out.push({ value: Number(whole), currencies: [{ '£': 'GBP', '€': 'EUR' }[sign] || 'USD'] });
    else if (pence) out.push({ value: Number(small) / 100, currencies: ['GBP'] });
    else if (cents) out.push({ value: Number(small) / 100, currencies: ['USD', 'EUR'] });
  }
  const list = [...new Map(out.map((a) => [`${a.value} ${a.currencies}`, a])).values()];
  if (!/special dividend/i.test(flat)) return list;
  const pence = list.filter((a) => a.currencies[0] === 'GBP').slice(0, 8);
  return [...list, ...pence.flatMap((a, i) => pence.slice(i + 1).map((b) => ({ value: a.value + b.value, currencies: ['GBP'] })))];
}
// rates: { USD, EUR } to the pound on the ex-date. The company sets its own rate on another day, so other currencies get 5%. That
// is loose enough for last year's dividend to fit by chance, so only the first few count: this year's comes before it.
const FIRST = 4;
function agrees(gbp, amounts, rates) {
  const close = (a, currency) => (currency === 'GBP' ? Math.abs(a - gbp) <= Math.max(0.0000501, gbp * 0.002) : rates[currency] > 0 && Math.abs(a / rates[currency] / gbp - 1) <= 0.05);
  const other = amounts.filter((a) => a.currencies[0] !== 'GBP').slice(0, FIRST);
  return [...amounts.filter((a) => a.currencies[0] === 'GBP'), ...other].some((a) => a.currencies.some((c) => close(a.value, c)));
}


let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS dividend_checks (
        code TEXT NOT NULL,
        date DATE NOT NULL,
        gbp NUMERIC NOT NULL, -- what was checked: another amount is checked afresh
        confirmed BOOLEAN NOT NULL,
        filing_url TEXT, -- the announcement it was found in, or the latest one read
        reader_version INTEGER NOT NULL,
        checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (code, date)
      )`).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}
const same = (d, c) => c && c.reader_version === READER_VERSION && Math.abs(Number(c.gbp) / d.gbp - 1) < 1e-6;
async function stored(codes) {
  await ensureSchema();
  const { rows } = await getPool().query('SELECT code, date::text AS date, gbp, confirmed, filing_url, reader_version FROM dividend_checks WHERE code = ANY($1)', [codes]);
  return new Map(rows.map((r) => [`${r.code} ${r.date}`, r]));
}

// Checks the dividends from `since` not checked yet, and for AFTER days from the ex-date those not confirmed. held: [{ lei, code }].
// rates: (day) -> { USD, EUR } to the pound. Returns { confirmed, unconfirmed, failed }; one it couldn't download is left for next time.
async function checkNew({ held, since, dividends, rates, cacheStore, fetch = politeFetch, now = new Date() }) {
  const out = { confirmed: 0, unconfirmed: 0, failed: 0 };
  if (!enabled || !held.length) return out;
  const leiOf = new Map(held.map((h) => [h.code, h.lei]));
  const before = await stored([...leiOf.keys()]);
  const recent = new Date(now - AFTER * 86400000).toISOString().slice(0, 10);
  const due = dividends.filter((d) => leiOf.has(d.code) && d.date >= since && !(`${d.code} ${d.date}` in DIVIDEND_FIXES))
    .filter((d) => { const c = before.get(`${d.code} ${d.date}`); return !same(d, c) || (!c.confirmed && d.date >= recent); });
  if (!due.length) return out;
  const filings = await cacheStore.readFilings([...new Set(due.map((d) => leiOf.get(d.code)))], new Date(Date.parse(since) - DAYS * 86400000));
  const texts = new Map();
  for (const d of due) {
    const near = filings.filter(({ lei, item }) => {
      const after = (Date.parse(String(item.publication_date || item.document_date || item.submitted_date || '').slice(0, 10)) - Date.parse(d.date)) / 86400000;
      const what = `${item.type || ''} ${item.headline || ''}`;
      return lei === leiOf.get(d.code) && after >= -DAYS && after <= AFTER
        && WANTED.test(what) && !NOT.test(what) && item.download_link && isAnnouncementUrl(NSM + item.download_link);
    }).slice(0, MOST).map((f) => NSM + f.item.download_link);
    const twice = dividends.some((o) => o.code === d.code && o.date !== d.date && Math.abs(Date.parse(o.date) - Date.parse(d.date)) <= 14 * 86400000 && Math.abs(o.gbp / d.gbp - 1) < 1e-6);
    const rate = await rates(d.date);
    let found = null;
    let failed = false;
    for (const url of twice ? [] : near) {
      try {
        if (!texts.has(url)) texts.set(url, amountsIn(htmlToText((await fetch(url, { allowed: isAnnouncementUrl })).toString('utf8'))));
      } catch { failed = true; continue; }
      if (agrees(d.gbp, texts.get(url), rate)) { found = url; break; }
    }
    if (!found && failed) { out.failed++; continue; }
    await getPool().query(
      `INSERT INTO dividend_checks (code, date, gbp, confirmed, filing_url, reader_version) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (code, date) DO UPDATE SET gbp = $3, confirmed = $4, filing_url = $5, reader_version = $6, checked_at = now()`,
      [d.code, d.date, d.gbp, Boolean(found), found || near[0] || null, READER_VERSION]
    );
    out[found ? 'confirmed' : 'unconfirmed']++;
  }
  return out;
}

// Of these dividends, the ones that were checked and not confirmed, as they stand now: [{ code, date, gbp, url }].
async function unconfirmed(dividends) {
  if (!enabled || !dividends.length) return [];
  const checks = await stored([...new Set(dividends.map((d) => d.code))]);
  return dividends.flatMap((d) => {
    const c = checks.get(`${d.code} ${d.date}`);
    return same(d, c) && !c.confirmed && !(`${d.code} ${d.date}` in DIVIDEND_FIXES) ? [{ ...d, url: c.filing_url }] : [];
  });
}

module.exports = { amountsIn, agrees, checkNew, unconfirmed, WANTED, NOT, DAYS, AFTER, MOST };
