// Daily closing prices from EODHD into Postgres (ADR-034), using as few API calls as possible. Each run (inside the
// filing refresh, behind the splash screen) fills every empty weekday of the last 5 years:
// - a watched code not yet in price_codes: its 5 years of closes and splits, 1 call each, then logged there (even
//   when EODHD has no rows), so no code's history is ever fetched twice;
// - weekdays with no closes at all and not already answered for (price_days): one whole-exchange call per day (100
//   calls), or, when that costs more, one call per code from the earliest empty day;
// - a fetched day whose move is 20% or more either way: 1 call for that code's splits.
// The exchange's symbol list (1 call) is fetched first whenever there is work, for currencies and to skip codes
// EODHD doesn't list. Up to date costs nothing. A run stops at MAX_CALLS; what it saved stays, and the next run
// carries on from there. With `fillGaps` (the Data integrity window, ADR-040), it also asks for the dates single codes
// lack, 1 call per code.
const priceStore = require('./priceStore');
const { nearLastDay } = require('./delistedStore');
const { londonOffsetMinutes } = require('./backgroundJobs');

const HISTORY_YEARS = 5;
const SPLIT_CHECK_PCT = 20;
const MAX_CALLS = 2000; // per run; the first full backfill is ~740
// The step holds the splash screen and the startup reading, so it never runs longer than this; a request
// that hangs is dropped after REQUEST_TIMEOUT_MS. What was saved stays, and the next refresh carries on.
const MAX_RUN_MS = 5 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 30 * 1000;
const CONCURRENCY = 4;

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

// The dates prices are kept for: 5 years back to yesterday.
const historyWindow = (now) => ({ from: addDays(ukDate(now), -Math.round(HISTORY_YEARS * 365.25)), to: addDays(ukDate(now), -1) });

// Weekdays from..to inclusive.
function weekdays(from, to) {
  const days = [];
  for (let d = from; d <= to; d = addDays(d, 1)) if (isWeekday(d)) days.push(d);
  return days;
}

async function eodhd(path, calls) {
  const sep = path.includes('?') ? '&' : '?';
  const res = await fetch(`https://eodhd.com/api/${path}${sep}fmt=json&api_token=${encodeURIComponent(process.env.EODHD_API_KEY)}`, { signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS) });
  calls.n += path.startsWith('eod-bulk-last-day/') ? 100 : 1;
  const text = await res.text();
  // The URL holds the key, so errors name the endpoint only.
  if (!res.ok) throw new Error(`EODHD ${path.split('?')[0]}: HTTP ${res.status} ${text.slice(0, 120)}`);
  return JSON.parse(text);
}

const row = (code, r, currency) => (r && Number(r.close) > 0 ? { code, date: String(r.date).slice(0, 10), close: Number(r.close), volume: r.volume, currency } : null);
// "2.000000/1.000000" (new/old shares) -> 2.
function splitRow(code, r) {
  const [a, b] = String((r && r.split) || '').split('/').map(Number);
  return a > 0 && b > 0 ? { code, date: String(r.date).slice(0, 10), ratio: a / b } : null;
}

const status = { running: null, last: null, indexError: null };

// Runs `fn` over items, `concurrency` at a time; errors are collected, not thrown.
async function each(items, fn, errors, run, label = String) {
  const queue = [...items];
  const worker = async () => {
    while (queue.length && !run.capped) {
      const item = queue.shift();
      try { await fn(item); } catch (err) { if (!run.capped) errors.push(`${label(item)}: ${err.message || err}`); }
    }
  };
  await Promise.all(Array.from({ length: CONCURRENCY }, worker));
}

// codes: the watchlist's EODHD codes. get/store are swappable for tests. `total`/`done` count requests, for the splash.
async function update({ codes, trigger = 'scheduled', fillGaps = false, now = new Date(), get = eodhd, store = priceStore, maxCalls = MAX_CALLS, maxMs = MAX_RUN_MS }) {
  if (status.running) return null;
  const run = { trigger, started: new Date().toISOString(), total: 0, done: 0, calls: 0, saved: 0, days: [], backfilled: 0, splits: 0, unavailable: 0, notListed: [], unusual: [], errors: [], capped: false };
  status.running = run;
  const calls = { n: 0 };
  const startedMs = Date.now();
  const stop = (why) => {
    if (!run.capped) run.errors.unshift(`Stopped ${why}; the next refresh carries on.`);
    run.capped = true;
    throw new Error('limit');
  };
  // Not `run.x += await …`: that reads run.x before waiting, so parallel requests lose each other's counts.
  const add = (key, n) => { run[key] += n; };
  const call = async (path) => {
    if (calls.n + (path.startsWith('eod-bulk-last-day/') ? 100 : 1) > maxCalls) stop(`at the ${maxCalls.toLocaleString('en-GB')}-call limit for one run`);
    if (Date.now() - startedMs > maxMs) stop(`after ${Math.round(maxMs / 60000)} minutes, the time limit for one run`);
    try { return await get(path, calls); } finally { run.done++; }
  };
  try {
    const wanted = [...new Set(codes.filter(Boolean))];
    const { from, to: yesterday } = historyWindow(now);
    const findGaps = async () => (fillGaps ? (await store.gaps(wanted, from, yesterday)).filter((g) => g.missing.length) : []);
    const have = await store.loggedCodes(wanted);
    // A code the last run found isn't on EODHD (e.g. PAC) doesn't make every run fetch the symbol list again; it is
    // looked for after a restart, or whenever a gap makes this run fetch the list anyway.
    const unlisted = new Set((status.last && status.last.notListed) || []);
    const noHistory = wanted.filter((c) => !have.has(c));
    const toBackfill = noHistory.filter((c) => !unlisted.has(c));
    // With no history anywhere, the backfill below fills every day; otherwise these are the gaps.
    let empty = have.size ? await store.missingDays(from, yesterday) : [];
    if (!empty.length && !toBackfill.length && !(await findGaps()).length) {
      // Up to date: keep what the last real run found, for the Data integrity window.
      Object.assign(run, { upToDate: true, notListed: (status.last && status.last.notListed) || [], unusual: (status.last && status.last.unusual) || [] });
      return run;
    }

    run.total = 1;
    const symbols = new Map((await call('exchange-symbol-list/LSE')).map((s) => [String(s.Code).toUpperCase(), s]));
    const currency = (code) => (symbols.get(code) || {}).Currency || '';
    run.notListed = wanted.filter((c) => !symbols.has(c));
    run.unusual = wanted.filter((c) => symbols.has(c) && !/^(Common Stock|FUND)$/.test(symbols.get(c).Type)).map((c) => `${c} (${symbols.get(c).Type})`);
    const listed = wanted.filter((c) => symbols.has(c));
    const watched = new Set(listed);
    const fetched = new Set(); // dates whose closes this run stored, for the split check
    let newest = null;
    const save = async (rows) => {
      for (const r of rows) { fetched.add(r.date); if (!newest || r.date > newest) newest = r.date; }
      add('saved', await store.saveCloses(rows));
    };
    // A code's closes from `start`, and its splits when it's new (1 call each).
    const history = async (code, start, isNew) => {
      const rows = (await call(`eod/${code}.LSE?from=${start}`)).map((r) => row(code, r, currency(code))).filter(Boolean);
      await save(rows);
      if (!isNew) return;
      add('splits', await store.saveSplits((await call(`splits/${code}.LSE?from=${start}`)).map((r) => splitRow(code, r)).filter(Boolean)));
      await store.logCode({ code, from: start, rows: rows.length });
    };

    // New codes: 5 years of closes and splits.
    const backfill = noHistory.filter((c) => watched.has(c));
    run.total += backfill.length * 2;
    await each(backfill, async (code) => { await history(code, from, true); run.backfilled++; }, run.errors, run);
    // A first backfill answers for every weekday up to the newest close it returned: a day no code has is a holiday.
    if (!have.size && newest) await store.markDays(weekdays(from, newest));
    if (have.size) empty = await store.missingDays(from, yesterday);

    if (empty.length * 100 > listed.length) {
      // Cheaper per code: everything from the first empty day, in one call each.
      run.total += listed.length;
      newest = null;
      await each(listed, (code) => history(code, empty[0], false), run.errors, run);
      // Days still without a close from any code are holidays; a code that failed keeps its own gap.
      if (newest && !run.capped) await store.markDays(empty.filter((d) => d <= newest));
      run.days = empty.filter((d) => !newest || d <= newest);
    } else {
      run.total += empty.length;
      for (const d of empty) {
        if (run.capped) break;
        try {
          const rows = (await call(`eod-bulk-last-day/LSE?date=${d}`)).map((r) => {
            const code = String(r.code).toUpperCase();
            return watched.has(code) ? row(code, r, currency(code)) : null;
          }).filter(Boolean);
          await save(rows);
          // EODHD answers a non-trading day with the day before. That settles a holiday, but not the newest day,
          // which may simply not be published yet: it is asked again next run.
          if (rows.some((r) => r.date === d) || d < empty[empty.length - 1]) {
            await store.markDays([d]);
            run.days.push(d);
          }
        } catch (err) {
          if (!run.capped) run.errors.push(`${d}: ${err.message || err}`);
        }
      }
    }

    // Dates single codes lack: only those are saved, and one EODHD has nothing for isn't asked for again, unless it is
    // recent enough to be published late.
    const gaps = run.capped ? [] : await findGaps();
    run.total += gaps.length;
    const settled = addDays(ukDate(now), -5);
    await each(gaps, async (g) => {
      const { code, missing } = g;
      let found = [];
      try {
        found = await call(`eod/${code}.LSE?from=${missing[0]}&to=${missing[missing.length - 1]}`);
      } catch (err) {
        if (!/HTTP 404/.test(err.message)) throw err; // 404: EODHD no longer has the code
      }
      const rows = found.map((r) => row(code, r, g.currency)).filter((r) => r && missing.includes(r.date));
      await save(rows);
      const none = missing.filter((d) => d < settled && !rows.some((r) => r.date === d));
      await store.markUnavailable(code, none);
      run.unavailable += none.length;
    }, run.errors, run, (g) => g.code);

    // A big move on a fetched day may be a split: 1 call for that code's splits from that day.
    // New codes already have their splits.
    const suspects = await store.bigMoves(listed.filter((c) => !backfill.includes(c)), [...fetched], SPLIT_CHECK_PCT);
    const firstDay = new Map();
    for (const m of suspects) if (!firstDay.has(m.code) || m.date < firstDay.get(m.code)) firstDay.set(m.code, m.date);
    run.total += firstDay.size;
    await each([...firstDay.keys()], async (code) => {
      add('splits', await store.saveSplits((await call(`splits/${code}.LSE?from=${firstDay.get(code)}`)).map((r) => splitRow(code, r)).filter(Boolean)));
    }, run.errors, run);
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

// ADR-037: the last 10 days of GBP/USD, GBP/EUR and GBP/GEL (units of the currency per pound; 5 years when the early ones aren't
// stored yet, ADR-046), 1 call each, stored in
// price_closes as GBPUSD.FOREX and so on, for comparing a pence price with earnings in another currency. GEL, the Georgian
// lari (Lion Finance and TBC Bank), is worked out from USD/GEL: EODHD doesn't list it against the pound (ADR-060).
const FX_CODES = ['GBPUSD.FOREX', 'GBPEUR.FOREX', 'GBPGEL.FOREX'];
// The last weekday before today: a code with that day's close is up to date (no call).
function lastWeekday(now) {
  let d = addDays(ukDate(now), -1);
  while (!isWeekday(d)) d = addDays(d, -1);
  return d;
}
async function updateFx({ now = new Date(), get = eodhd, store = priceStore } = {}) {
  const calls = { n: 0 };
  const errors = [];
  const { from } = historyWindow(now);
  const early = new Set((await store.pointCloses(FX_CODES, [addDays(from, 31)])).map((r) => r.code));
  const have = new Map((await store.pointCloses(FX_CODES, [ukDate(now)])).map((r) => [r.code, r.date]));
  let saved = 0;
  for (const code of FX_CODES) {
    if (early.has(code) && have.get(code) >= lastWeekday(now)) continue;
    const start = early.has(code) ? addDays(ukDate(now), -10) : from;
    try {
      const viaUsd = code === 'GBPGEL.FOREX';
      let rows = (await get(`eod/${viaUsd ? 'USDGEL.FOREX' : code}?from=${start}`, calls)).map((r) => row(code, r, '')).filter(Boolean);
      // The last stored rate is used however old it is, so a feed that has stopped mustn't be stored.
      if (!rows.some((r) => r.date >= addDays(ukDate(now), -10))) throw new Error('no rate in the last 10 days');
      if (viaUsd) {
        const usd = new Map((await store.pointCloses(['GBPUSD.FOREX'], rows.map((r) => r.date))).map((r) => [r.date, r.close]));
        rows = rows.filter((r) => usd.has(r.date)).map((r) => ({ ...r, close: r.close * usd.get(r.date) }));
      }
      saved += await store.saveCloses(rows);
    } catch (err) {
      errors.push(`${code}: ${err.message || err}`);
    }
  }
  return { calls: calls.n, saved, errors };
}

// ADR-054: a fund tracking the FTSE All-Share (SPDR, FTAL), as EODHD has no prices for the index itself. For betas and the
// portfolio's comparison; dividends are reinvested in its price. Its code ends in .INDX so that it never counts as a
// watched share (missingDays). Stored in price_closes; 5 years on the first run, then from the day after the
// last stored close, 1 call a run. price_codes keeps its first close.
const INDEX_CODE = 'FTAL.INDX';
const INDEX_SYMBOL = 'FTAL.LSE';
async function updateIndex({ now = new Date(), get = eodhd, store = priceStore } = {}) {
  const calls = { n: 0 };
  let saved = 0;
  status.indexError = null;
  try {
    const [latest] = await store.pointCloses([INDEX_CODE], [ukDate(now)]);
    if (latest && latest.date >= lastWeekday(now)) return { calls: 0, saved, error: null };
    const start = latest ? addDays(latest.date, 1) : addDays(ukDate(now), -Math.round(HISTORY_YEARS * 365.25));
    const rows = (await get(`eod/${INDEX_SYMBOL}?from=${start}`, calls)).map((r) => row(INDEX_CODE, r, '')).filter(Boolean);
    if (!latest && !rows.length) throw new Error('EODHD returned no closes');
    saved = await store.saveCloses(rows);
    if (!latest) await store.logCode({ code: INDEX_CODE, from: rows[0].date, rows: rows.length });
  } catch (err) {
    // The code may be wrong for this feed: say which ones it lists.
    const listed = await get('exchange-symbol-list/LSE', calls).then((all) => all.filter((s) => /all[- ]?share/i.test(s.Name)).map((s) => `${s.Code} (${s.Name})`), () => null);
    status.indexError = `${err.message || err}${listed ? `. EODHD's London All-Share codes: ${listed.slice(0, 20).join(', ') || 'none'}` : ''}`;
  }
  return { calls: calls.n, saved, error: status.indexError };
}

// ADR-057: dividends by ex-date, for returns with them counted, and splits (ADR-064: a consolidation paid for with a special
// dividend leaves the price where it was, so no big move gives it away): 2 calls a code, once a week. `unadjustedValue` is as paid on the
// day; two on one ex-date (a special beside the ordinary) are added together.
const DIVIDEND_DAYS = 6.5; // so that the same refresh a week later asks again
async function updateDividends({ codes, now = new Date(), get = eodhd, store = priceStore, maxMs = MAX_RUN_MS }) {
  const calls = { n: 0 };
  const errors = [];
  const { from } = historyWindow(now);
  const until = Date.now() + maxMs;
  let saved = 0;
  let splits = 0;
  await each(await store.dividendsDue([...new Set(codes.filter(Boolean))], new Date(now - DIVIDEND_DAYS * 86400000)), async (code) => {
    if (Date.now() > until) return; // the next refresh carries on
    const ask = (kind) => get(`${kind}/${code}.LSE?from=${from}`, calls).catch((err) => { if (/HTTP 404/.test(err.message)) return []; throw err; });
    const found = await store.saveSplits((await ask('splits')).map((r) => splitRow(code, r)).filter(Boolean));
    splits += found;
    const rows = await ask('div');
    const byDate = new Map();
    for (const r of rows) {
      const [date, amount, currency] = [String(r.date).slice(0, 10), Number(r.unadjustedValue ?? r.value), String(r.currency || '').toUpperCase()];
      if (!/^\d{4}-\d\d-\d\d$/.test(date) || !(amount > 0) || !currency) continue;
      const same = byDate.get(date);
      byDate.set(date, { date, amount: amount + (same && same.currency === currency ? same.amount : 0), currency });
    }
    const n = await store.saveDividends(code, [...byDate.values()]);
    saved += n;
  }, errors, {});
  return { calls: calls.n, saved, splits, errors: errors.slice(0, 20) };
}

// ADR-040: one real request (1 call) to see whether prices can be fetched now. Throws in plain words when they can't.
async function check({ now = new Date(), get = eodhd } = {}) {
  try {
    await get(`eod/VOD.LSE?from=${addDays(ukDate(now), -7)}`, { n: 0 });
  } catch (err) {
    const status = (/HTTP (\d+)/.exec(err.message) || [])[1];
    if (status === '401' || status === '403') throw new Error(`EODHD rejected the API key (HTTP ${status}).`);
    if (status === '402' || status === '429') throw new Error(`EODHD's call limit has been reached (HTTP ${status}).`);
    throw err;
  }
}

// ADR-049: the closes of companies that have left the market, asked for once each: the exchange's de-listed symbols (1
// call), then a company's 5 years of closes and its splits (2 calls). companies: [{ lei, name, ticker, last_day, code }],
// `code` being what to store them under. A symbol is taken by its ticker or name, and only if its closes end near the last
// trading day: a reused ticker brings another company's. save(lei, outcome) records what was found (delistedStore.js); a
// failed request isn't recorded, so the next refresh tries again.
const NAME_NOISE = /\b(PLC|LIMITED|LTD|GROUP|GRP|HOLDINGS?|HLDGS?|THE|COMPANY|CO|INC|SA|NV|AG|REIT|ORD|PUBLIC|INTERNATIONAL|INTL)\b/g;
const nameWords = (name) => String(name || '').toUpperCase().replace(/&/g, ' AND ').replace(/[.'’]/g, '').replace(/[^A-Z0-9]+/g, ' ').replace(NAME_NOISE, ' ').trim().split(/\s+/).filter(Boolean);
// The same company: every word of the shorter name is in the longer one.
function sameName(a, b) {
  const [short, long] = [nameWords(a), nameWords(b)].sort((x, y) => x.length - y.length);
  return short.length > 0 && short.every((w) => long.includes(w));
}
let fetchingDelisted = false;
async function updateDelisted({ companies, save, now = new Date(), get = eodhd, store = priceStore, maxMs = MAX_RUN_MS }) {
  const out = { calls: 0, found: 0, notFound: 0, errors: [] };
  if (fetchingDelisted || !companies.length) return out;
  fetchingDelisted = true;
  const calls = { n: 0 };
  const until = Date.now() + maxMs;
  try {
    const symbols = await get('exchange-symbol-list/LSE?delisted=1', calls);
    const { from } = historyWindow(now);
    await each(companies, async (c) => {
      if (Date.now() > until) return; // the next refresh carries on
      const wanted = eodhdCode(c.ticker);
      const code = (s) => String(s.Code).toUpperCase();
      const byTicker = (s) => code(s) === wanted || code(s).startsWith(`${wanted}_`);
      const match = symbols.filter((s) => /^(Common Stock|FUND)$/i.test(s.Type) && (byTicker(s) || sameName(s.Name, c.name)))
        .sort((a, b) => byTicker(b) - byTicker(a)).slice(0, 3);
      let error = match.length ? '' : 'EODHD has no de-listed share with this ticker or name';
      for (const s of match) {
        const path = `${encodeURIComponent(s.Code)}.LSE?from=${from}`;
        const rows = (await get(`eod/${path}`, calls)).map((r) => row(c.code, r, s.Currency || '')).filter(Boolean).sort((a, b) => a.date.localeCompare(b.date));
        const last = rows.length ? rows[rows.length - 1].date : null;
        if (!last || !nearLastDay(last, c.last_day)) {
          error = last ? `EODHD's prices for ${s.Code} end on ${last}, not near ${c.last_day}` : `EODHD has no prices for ${s.Code}`;
          continue;
        }
        const splits = (await get(`splits/${path}`, calls)).map((r) => splitRow(c.code, r)).filter(Boolean);
        await store.deleteCode(c.code); // an earlier search's, under another ticker
        await store.saveSplits(splits);
        await store.saveCloses(rows);
        await save(c.lei, { ticker: c.ticker, closes: rows.length, first: rows[0].date, last });
        out.found++;
        return;
      }
      await save(c.lei, { ticker: c.ticker, last_day: c.last_day, error });
      out.notFound++;
    }, out.errors, {}, (c) => c.name);
  } catch (err) {
    out.errors.push(err.message || String(err));
  } finally {
    fetchingDelisted = false;
  }
  out.calls = calls.n;
  return out;
}

module.exports = { updateDelisted, sameName, check, historyWindow, MAX_CALLS, enabled, eodhdCode, tradingDay, weekdays, addDays, update, updateFx, updateIndex, updateDividends, FX_CODES, INDEX_CODE, status };
