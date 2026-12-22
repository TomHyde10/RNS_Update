// ADR-058: what to look at before a purchase is accepted, and what the owner decided about it. Flags point things out; only
// the owner passes or rejects. One decision a company a month; earlier ones are kept.
const { enabled, getPool } = require('./db');
const { splitAdjusted } = require('./market');
const { addDays } = require('./prices');

const BID = /^(offer (for|by|update|document|talks)|statement re possible offer|scheme of arrangement|rule 2\.|form 8)/i; // NSM filing types
const BID_DAYS = 183;
const MOVE_DAYS = 90;
const BIG_MOVE = 0.2;
const LATE_DAYS = 305; // six months to the next period end and four to publish it
const NSM = 'https://data.fca.org.uk/artefacts/';

const longDate = (ymd) => new Date(`${String(ymd).slice(0, 10)}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' });
const pct = (v) => `${Math.round(Math.abs(v) * 100)}%`;
// row: a get_factors row. filings: [{ item }], newest first. series: { dates, closes } or undefined. -> [{ text, url? }]
function flagsOf(row, { filings = [], series, splits = [], today }) {
  const m = row.metrics || {};
  const flags = [];
  const bid = filings.find((f) => BID.test(f.item.type || ''));
  if (bid) flags.push({ text: `Takeover: “${bid.item.headline || bid.item.type}”, ${longDate(bid.item.publication_date || bid.item.document_date || bid.item.submitted_date)}`, ...(bid.item.download_link && { url: NSM + bid.item.download_link }) });
  // Profit after tax above operating profit: something outside trading added to it. Neither figure is used for Financials.
  const [profit, operating] = [m.earnings_yield * m.market_value, m.ev_ebit > 0 ? m.enterprise_value / m.ev_ebit : NaN];
  if (profit > operating) flags.push({ text: 'One-off profit: profit after tax is above operating profit, so something outside trading added to it' });
  else if (m.eps_growth > 1) flags.push({ text: `One-off profit: earnings per share rose ${pct(m.eps_growth)} in a year, so check what was unusual in either year` });
  if (m.accrual_ratio > 0.1) flags.push({ text: 'Profit is well above the cash it brought in' });
  const age = row.as_of && row.as_of.statement ? (Date.parse(today) - Date.parse(row.as_of.statement)) / 86400000 : null;
  if (age > LATE_DAYS) flags.push({ text: `Old accounts: the latest the app has are to ${longDate(row.as_of.statement)}, so newer ones are late or couldn’t be read` });
  if (series) {
    const { closes } = splitAdjusted(series, splits);
    let worst = 0;
    let when = null;
    for (let i = 1; i < closes.length; i++) if (series.dates[i] >= addDays(today, -MOVE_DAYS)) {
      const move = closes[i] / closes[i - 1] - 1;
      if (Math.abs(move) > Math.abs(worst)) { worst = move; when = series.dates[i]; }
    }
    if (Math.abs(worst) >= BIG_MOVE) flags.push({ text: `Odd price: it ${worst > 0 ? 'rose' : 'fell'} ${pct(worst)} in a day, ${longDate(when)}` });
  }
  return flags;
}
// The measures that lift the score most, and the one that holds it back most.
function driversOf(row) {
  const list = Object.entries(row.metric_ranks || {}).filter(([, v]) => v != null).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1));
  return { best: list.slice(0, 3), worst: list.length > 3 ? list[list.length - 1] : null };
}

// Flags and drivers for these get_factors rows: { [lei]: { flags, best, worst } }. codeOf: row -> its EODHD code.
async function look(rows, { cacheStore, priceStore, today, codeOf }) {
  const codes = rows.map(codeOf).filter(Boolean);
  const [filings, series, splits] = await Promise.all([
    cacheStore.readFilings(rows.map((r) => r.lei), new Date(Date.parse(today) - BID_DAYS * 86400000)),
    priceStore.series(codes, addDays(today, -MOVE_DAYS - 10)), priceStore.splitsFor(codes),
  ]);
  return Object.fromEntries(rows.map((r) => [r.lei, {
    flags: flagsOf(r, { filings: filings.filter((f) => f.lei === r.lei), series: series.get(codeOf(r)), splits: splits.filter((s) => s.code === codeOf(r)), today }), ...driversOf(r),
  }]));
}

let schemaReady = null;
function ensureSchema() {
  if (!schemaReady) {
    schemaReady = getPool().query(`
      CREATE TABLE IF NOT EXISTS portfolio_checks (
        month TEXT NOT NULL,
        lei TEXT NOT NULL,
        verdict TEXT NOT NULL CHECK (verdict IN ('pass', 'reject')),
        reason TEXT NOT NULL,
        checked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
        PRIMARY KEY (month, lei)
      )`).catch((err) => { schemaReady = null; throw err; });
  }
  return schemaReady;
}
// Every decision, newest month first: [{ month, lei, verdict, reason }].
async function decisions() {
  if (!enabled) return [];
  await ensureSchema();
  return (await getPool().query('SELECT month, lei, verdict, reason FROM portfolio_checks ORDER BY month DESC, lei')).rows;
}
// verdict null takes this month's decision back.
async function decide({ month, lei, verdict, reason }) {
  await ensureSchema();
  if (!verdict) { await getPool().query('DELETE FROM portfolio_checks WHERE month = $1 AND lei = $2', [month, lei]); return; }
  await getPool().query(
    `INSERT INTO portfolio_checks (month, lei, verdict, reason) VALUES ($1, $2, $3, $4)
     ON CONFLICT (month, lei) DO UPDATE SET verdict = $3, reason = $4, checked_at = now()`, [month, lei, verdict, reason]);
}

module.exports = { flagsOf, driversOf, look, decisions, decide };
