// Daily closing prices from EODHD into Postgres (ADR-034), using as few API calls as possible:
// nothing when the last weekday's close is stored; 100 calls per missing weekday (whole-exchange call, at most 5);
// 1 call per watched code with no history (5 years in one request); 1 call for the exchange's symbol list whenever
// any of that is needed, for currencies and to skip codes EODHD doesn't list.
const priceStore = require('./priceStore');
const { londonOffsetMinutes } = require('./backgroundJobs');

const HISTORY_YEARS = 5;
const MAX_GAP_DAYS = 5;
const BACKFILL_CONCURRENCY = 4;

const enabled = () => Boolean(process.env.EODHD_API_KEY) && priceStore.enabled;

// EODHD writes the LSE's trailing dot without it (JD. -> JD) and share classes with a dash (BT.A -> BT-A).
function eodhdCode(ticker) {
  return String(ticker || '').trim().toUpperCase().replace(/\.+$/, '').replace(/\./g, '-');
}

// UK calendar date of an instant, as YYYY-MM-DD.
function ukDate(at) {
  return new Date(at.getTime() + londonOffsetMinutes(at) * 60000).toISOString().slice(0, 10);
}
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * 86400000).toISOString().slice(0, 10);
const isWeekday = (ymd) => ![0, 6].includes(new Date(`${ymd}T00:00:00Z`).getUTCDay());

// The trading day a filing's price reaction belongs to: its UK date, or the next day when published at or after the
// 16:30 close. The store then takes the first stored trading day on or after it (weekends, holidays).
function tradingDay(publishedAt) {
  const at = new Date(publishedAt);
  if (Number.isNaN(at.getTime())) return null;
  const local = new Date(at.getTime() + londonOffsetMinutes(at) * 60000);
  const afterClose = local.getUTCHours() * 60 + local.getUTCMinutes() >= 16 * 60 + 30;
  return afterClose ? addDays(local.toISOString().slice(0, 10), 1) : local.toISOString().slice(0, 10);
}

// Weekdays after `after` up to the last weekday before today (UK), newest MAX_GAP_DAYS only.
// shortcut: older gaps (server down over a week) stay empty; a manual backfill would fill them if ever needed.
function missingWeekdays(after, now) {
  const days = [];
  for (let d = addDays(ukDate(now), -1); d > after && days.length < 14; d = addDays(d, -1)) if (isWeekday(d)) days.unshift(d);
  return days.slice(-MAX_GAP_DAYS);
}

async function eodhd(path, calls) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`https://eodhd.com/api/${path}${sep}fmt=json&api_token=${encodeURIComponent(process.env.EODHD_API_KEY)}`);
  calls.n += path.startsWith('eod-bulk-last-day/') ? 100 : 1;
  const text = await res.text();
  // The URL holds the key, so errors name the endpoint only.
  if (!res.ok) throw new Error(`EODHD ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 120)}`);
  return JSON.parse(text);
}

const row = (code, r, currency) => (r && Number(r.close) > 0 ? { code, date: String(r.date).slice(0, 10), close: Number(r.close), volume: r.volume, currency } : null);

const status = { running: null, last: null };
const triedDays = new Set(); // whole-exchange days already fetched by this process (bank holidays come back empty)

// codes: the watchlist's EODHD codes. get/store are swappable for tests.
async function update({ codes, trigger = 'scheduled', now = new Date(), get = eodhd, store = priceStore }) {
  if (status.running) return null;
  const run = { trigger, started: new Date().toISOString(), calls: 0, saved: 0, days: [], backfilled: 0, notListed: [], unusual: [], errors: [] };
  status.running = run;
  const calls = { n: 0 };
  try {
    const wanted = [...new Set(codes.filter(Boolean))];
    const latest = await store.latestDate();
    const days = latest ? missingWeekdays(latest, now).filter((d) => !triedDays.has(d)) : [];
    const have = await store.codesWithRows(wanted);
    const noHistory = wanted.filter((c) => !have.has(c));
    if (!days.length && !noHistory.length) {
      // Up to date: keep what the last real run found, for the jobs panel.
      Object.assign(run, { upToDate: true, notListed: (status.last && status.last.notListed) || [], unusual: (status.last && status.last.unusual) || [] });
      return run;
    }

    const symbols = new Map((await get('exchange-symbol-list/LSE', calls)).map((s) => [String(s.Code).toUpperCase(), s]));
    const currency = (code) => (symbols.get(code) || {}).Currency || '';
    run.notListed = wanted.filter((c) => !symbols.has(c));
    run.unusual = wanted.filter((c) => symbols.has(c) && !/^(Common Stock|FUND)$/.test(symbols.get(c).Type)).map((c) => `${c} (${symbols.get(c).Type})`);
    const watched = new Set(wanted);

    for (const d of days) {
      try {
        const rows = (await get(`eod-bulk-last-day/LSE?date=${d}`, calls))
          .map((r) => (watched.has(String(r.code).toUpperCase()) ? row(String(r.code).toUpperCase(), r, currency(String(r.code).toUpperCase())) : null))
          .filter(Boolean);
        run.saved += await store.saveCloses(rows);
        run.days.push(d);
        triedDays.add(d);
      } catch (err) {
        run.errors.push(err.message || String(err));
      }
    }

    const from = addDays(ukDate(now), -Math.round(HISTORY_YEARS * 365.25));
    const queue = noHistory.filter((c) => symbols.has(c));
    const worker = async () => {
      while (queue.length) {
        const code = queue.shift();
        try {
          const rows = (await get(`eod/${code}.LSE?from=${from}`, calls)).map((r) => row(code, r, currency(code))).filter(Boolean);
          run.saved += await store.saveCloses(rows);
          run.backfilled += 1;
        } catch (err) {
          run.errors.push(`${code}: ${err.message || err}`);
        }
      }
    };
    await Promise.all(Array.from({ length: BACKFILL_CONCURRENCY }, worker));
    return run;
  } catch (err) {
    run.errors.push(err.message || String(err));
    return run;
  } finally {
    run.calls = calls.n;
    run.finished = new Date().toISOString();
    run.errors = run.errors.slice(0, 20);
    status.last = run;
    status.running = null;
  }
}

module.exports = { enabled, eodhdCode, tradingDay, missingWeekdays, update, status };
