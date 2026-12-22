// Shares in issue (excluding treasury), from the "Total Voting Rights" announcements companies must make when the number
// changes (DTR 5.6.1): one row per company, its latest that could be read. Statements seldom print a share count, and one
// worked out from EPS is 100 times out when a filer tags pence as pounds.
const { enabled, getPool } = require('./db');
const { politeFetch } = require('./politeFetch');
const { isHalfYearUrl: isAnnouncementUrl, textOf } = require('./halfYear');

const READER_VERSION = 1; // raise to read every announcement again
const MAX_TRIES = 3; // announcements read per company before giving up until it makes a new one
const MIN_SHARES = 100000;

const NUMBER = /(?<![\d.,£$€])\d{1,3}(?:,\s?\d{3})+(?![\d,]*\d|\.\d)/g;
const VOTES = /voting (?:rights?|shares?|share capital)|denominator|(?:above|this|these|following|total) (?:figure|number|total)|figure of/i;
const NO_TREASURY = /\b(?:no|not (?:currently )?(?:hold|have)|nil|none|zero)\b[^.;]{0,60}treasury|treasury[^.;]{0,30}\b(?:nil|none|zero)\b/i;
// Forms filed under the wrong type: a shareholder's stake, or shares still to be admitted.
const OTHER_FORM = /TR-1|notification of major holdings|threshold was crossed|covered by the notification/i;
// Classes that share in the company's worth, so the votes aren't the whole of it: "B" shares, convertible non-voting shares.
const CLASSES = /["“”'‘’]?\b[A-D]\b["“”'‘’]?\s+(?:limited |ordinary |voting |non-voting |preference )*shares|convertible[^.]{0,20}shares|limited voting|class [A-D]\b/i;

// The announcement's text -> { shares, exact }, or null when it isn't clear. The number has to agree with the rest of the
// text: the shares in issue less another number given (those in treasury), the same number twice, or every
// ordinary share where none are said to be in treasury.
// exact: false where there are other classes: near enough to catch EPS in the wrong unit, not to value the company.
function parse(text) {
  const t = text.replace(/\s+/g, ' ');
  if (OTHER_FORM.test(t)) return null;
  const found = [...t.matchAll(NUMBER)].map((m) => ({ n: Number(m[0].replace(/[,\s]/g, '')), before: t.slice(Math.max(0, m.index - 320), m.index), after: t.slice(m.index + m[0].length, m.index + m[0].length + 160) }));
  const all = [...new Set(found.map((f) => f.n))];
  // Several votes a share (NatWest: 4): the total isn't a number of shares.
  if (all.some((n) => n >= MIN_SHARES * 10 && [2, 3, 4, 5, 10].some((k) => all.includes(n * k)))) return null;
  const votes = [...new Set(found.filter((f) => f.n >= MIN_SHARES && (VOTES.test(f.before) || VOTES.test(f.after))).map((f) => f.n))];
  const less = votes.filter((n) => all.some((issued) => issued > n && all.includes(issued - n) && issued - n !== n && issued - n < issued / 2));
  const twice = votes.filter((n) => found.filter((f) => f.n === n).length > 1);
  const max = Math.max(...votes);
  // "15,706,393,602 ordinary shares (excluding treasury shares)", or every ordinary share where none are in treasury.
  const ordinary = found.filter((f) => f.n >= MIN_SHARES && /^\s*(?:issued )?(?:ordinary|common)\b/i.test(f.after));
  const net = [...new Set(ordinary.filter((f) => /^[^.;]{0,60}excluding [^.;)]{0,30}treasury/i.test(f.after)).map((f) => f.n))];
  const whole = NO_TREASURY.test(t) || !/treasury/i.test(t) ? [...new Set(ordinary.map((f) => f.n))].sort((a, b) => b - a).slice(0, 1) : [];
  const [good] = [less, net, twice.filter((n) => n >= max / 2), whole, all.length === 1 ? votes : []].find((list) => list.length === 1) || [];
  return good ? { shares: good, exact: !CLASSES.test(t) } : null;
}

// An announcement page's own text, without the code the FCA's viewer adds.
const pageText = (html) => textOf(html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, ' '));

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS share_counts (
        filing_url TEXT PRIMARY KEY,
        lei TEXT NOT NULL,
        filed DATE NOT NULL,
        shares BIGINT, -- null: the announcement was read and isn't clear
        exact BOOLEAN NOT NULL DEFAULT false,
        reader_version INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS share_counts_lei ON share_counts (lei, filed DESC);
    `).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}

// Reads each company's latest announcement, and the ones before it (up to MAX_TRIES) while none is clear. One that couldn't
// be downloaded is tried again next time. Returns { read, unclear, failed }, or null without a database.
const NSM = 'https://data.fca.org.uk/artefacts/';
async function readNew(leis, { cacheStore, whilePaused = () => null, fetch = politeFetch }) {
  if (!enabled) return null;
  await ensureSchema();
  const out = { read: 0, unclear: 0, failed: 0 };
  const { rows } = await getPool().query('SELECT filing_url, shares FROM share_counts WHERE lei = ANY($1) AND reader_version = $2', [leis, READER_VERSION]);
  const have = new Map(rows.map((r) => [r.filing_url, r.shares]));
  const settled = new Set();
  let failures = 0;
  for (const { lei, link, filed } of await cacheStore.votingRightsFilings(leis, MAX_TRIES)) {
    const url = NSM + link;
    if (settled.has(lei) || !isAnnouncementUrl(url)) continue;
    if (have.has(url)) { if (have.get(url) !== null) settled.add(lei); continue; }
    if (failures >= 10) break; // ten in a row: the FCA's site is down
    await whilePaused();
    let found;
    try {
      found = parse(pageText((await fetch(url, { allowed: isAnnouncementUrl })).toString('utf8')));
      failures = 0;
    } catch {
      failures++;
      out.failed++;
      settled.add(lei); // an older count mustn't stand in for one not read yet
      continue;
    }
    await getPool().query(
      `INSERT INTO share_counts (filing_url, lei, filed, shares, exact, reader_version) VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (filing_url) DO UPDATE SET shares = $4, exact = $5, reader_version = $6`,
      [url, lei, filed, found && found.shares, Boolean(found && found.exact), READER_VERSION]
    );
    out[found ? 'read' : 'unclear']++;
    if (found) settled.add(lei);
  }
  return out;
}

// Dual-listed groups: the UK company's shares are only part of the group whose accounts it publishes.
const PART_OF_GROUP = new Set(['213800YOEO5OQ72G2R82', '2138007Z3U5GWDN3MY22', '549300G0TJCT3K15ZG14']); // Rio Tinto, Investec, Ninety One

// Each company's latest clear count: Map(lei -> { shares, exact, filed, url }). Companies should
// announce every change but don't all, so metricsFor (lib/factors.js) trusts an old one only where the accounts agree.
async function latest(leis) {
  if (!enabled || !leis.length) return new Map();
  await ensureSchema();
  const { rows } = await getPool().query(
    'SELECT DISTINCT ON (lei) lei, shares, exact, filed::text AS filed, filing_url FROM share_counts WHERE lei = ANY($1) AND shares IS NOT NULL ORDER BY lei, filed DESC',
    [leis]
  );
  return new Map(rows.map((r) => [r.lei, { shares: Number(r.shares), exact: r.exact && !PART_OF_GROUP.has(r.lei), filed: r.filed, url: r.filing_url }]));
}

// How many times too large a tagged EPS is, going by the shares it implies: 1 when they're near enough the real number (buybacks,
// share issues and averages move it), 100 for pence tagged as pounds, 100,000 (Wetherspoon), 100,000,000 (Hostelworld), or 1/100 the other way.
// null: out by some other amount.
// shortcut: a company that has since issued 40 times its shares looks the same as pence tagged as pounds; compare with
// the count at each report's date if that ever happens.
function epsUnit(implied, shares) {
  const ratio = shares / implied;
  for (const power of [2, 3, 4, 5, 6, 7, 8, -2, -3]) if (ratio / 10 ** power > 0.4 && ratio / 10 ** power < 2.5) return 10 ** power;
  return ratio > 0.2 && ratio < 5 ? 1 : null;
}

const EPS = /^ifrs-full:(Basic|Diluted)EarningsLossPerShare(From(?:Continuing|Discontinued)Operations)?$/;
const PROFIT = ['ifrs-full:ProfitLossAttributableToOwnersOfParent', 'ifrs-full:ProfitLoss'];
// One report's income statement lines, `col` the column of its own year -> Map(EPS line -> epsUnit). Lines it can't tell are left out.
function epsUnits(lines, col, scale, shares) {
  const units = new Map();
  if (!shares) return units;
  const profitOf = (concepts) => concepts.map((c) => lines.find((l) => l.concept === c && l.values && l.values[col])).find(Boolean);
  for (const line of lines) {
    const match = EPS.exec(line.concept || '');
    const part = match && match[2]; // "FromContinuingOperations", or none
    const eps = match && line.per_share && line.per_share.values[col];
    // Each EPS against its own profit: Smiths' 2026 total has a £1.8bn gain on a sale that its continuing EPS leaves out.
    const own = eps && profitOf(part ? [`ifrs-full:ProfitLoss${part}`] : PROFIT);
    const profit = own || (eps && profitOf(PROFIT));
    const implied = profit && (profit.values[col] * scale) / eps;
    const unit = implied > 0 ? epsUnit(implied, shares) : null;
    if (unit !== null || (own && implied > 0)) units.set(line, unit);
  }
  return units;
}
const inUnit = (line, unit) => ({ ...line, per_share: { ...line.per_share, values: line.per_share.values.map((v) => (v == null ? v : Number((v / unit).toPrecision(12)))) } });

module.exports = { READER_VERSION, enabled, ensureSchema, parse, pageText, readNew, latest, epsUnit, epsUnits, inUnit };
