// The Data integrity window (ADR-040): can the FCA and EODHD be reached, how complete are the stored filings and
// closes, and what is missing. Reads only; server.js requests what is missing.
const cacheStore = require('./cacheStore');
const priceStore = require('./priceStore');
const prices = require('./prices');
const { refreshFailed } = require('./backgroundJobs');
const { checkNsm, fullyFetched } = require('./fetchReports');

const label = (c) => c.name || c.ticker || c.lei;
const TRIGGER = 'missing data';
const STALE_MS = 4 * 86400000; // refreshes run each weekday, so a weekend passes

// Each live check runs at most once a minute, however often the window is opened.
const checked = {};
function live(name, fn) {
  if (!checked[name] || Date.now() - checked[name].at > 60 * 1000) {
    const at = Date.now();
    checked[name] = {
      at,
      result: fn().then(() => ({ ok: true }), (err) => ({ ok: false, error: err.message || String(err) }))
        .then((r) => ({ ...r, ms: Date.now() - at, at: new Date(at).toISOString() })),
    };
  }
  return checked[name].result;
}
async function checks(companies) {
  const [fca, feed] = await Promise.all([
    live('fca', () => checkNsm(companies[0].lei)),
    prices.enabled() ? live('prices', () => prices.check()) : null,
  ]);
  return { fca, prices: feed };
}

// companies: the watchlist; states: cacheStore.getStates. missing: [{ lei, name, reason }].
function filingsReport(companies, states, failed, now = Date.now()) {
  const reason = (lei) => {
    const s = states.get(lei);
    if (!s) return 'never fetched';
    if (!fullyFetched(s)) return 'history not complete';
    if (failed.has(lei)) return 'last refresh failed';
    return now - s.fetchedAt > STALE_MS ? 'not refreshed for over 4 days' : null;
  };
  const missing = companies.map((c) => ({ lei: c.lei, name: label(c), reason: reason(c.lei) })).filter((c) => c.reason);
  const times = [...states.values()].map((s) => s.fetchedAt);
  return { companies: companies.length, missing, refreshed: times.length ? new Date(Math.max(...times)).toISOString() : null };
}

// rows: priceStore.gaps; emptyDays: weekdays no code has a close for and EODHD hasn't answered for; unfetched and
// noData: codes without history, and those EODHD had nothing for; notListed: codes the last run found EODHD doesn't list.
function pricesReport({ rows, emptyDays, unfetched, noData, notListed = [], names }) {
  const name = (code) => names.get(code) || code;
  let expected = 0;
  let stored = 0;
  let unavailable = 0;
  const gaps = [];
  for (const r of rows) {
    const missing = [...r.missing, ...emptyDays.filter((d) => d >= r.first)].sort();
    expected += r.expected + missing.length - r.missing.length;
    stored += r.stored;
    unavailable += r.unavailable;
    if (missing.length) gaps.push({ name: name(r.code), code: r.code, missing: missing.length, from: missing[0], to: missing[missing.length - 1] });
  }
  gaps.sort((a, b) => b.missing - a.missing || a.name.localeCompare(b.name));
  const ask = unfetched.filter((c) => !notListed.includes(c));
  const work = rows.filter((r) => r.missing.length).length + ask.length * 2 + (rows.length ? Math.min(emptyDays.length * 100, rows.length) : 0);
  return {
    // Rounded down, so 100% means every one.
    pct: expected ? Math.floor((stored / expected) * 1000) / 10 : null,
    expected, stored, unavailable,
    missing: gaps.reduce((n, g) => n + g.missing, 0),
    gaps,
    unfetched: ask.map(name),
    notListed: unfetched.filter((c) => notListed.includes(c)).map(name),
    noData: noData.map(name),
    calls: work ? Math.min(work + 1, prices.MAX_CALLS) : 0, // and the exchange's list
  };
}

// codes: Map(lei -> EODHD code), empty when prices are off. leis: the companies whose filings need fetching.
async function report({ companies, codes, now = new Date() }) {
  const filings = filingsReport(companies, await cacheStore.getStates(companies.map((c) => c.lei)), refreshFailed, now.getTime());
  const leis = filings.missing.map((c) => c.lei);
  if (!prices.enabled()) return { filings, prices: null, leis };
  const all = [...new Set(codes.values())];
  const { from, to } = prices.historyWindow(now);
  const { last, indexError } = prices.status;
  const [rows, logged, coverage] = await Promise.all([priceStore.gaps(all, from, to), priceStore.loggedCodes(all), priceStore.coverage(all)]);
  const names = new Map(companies.filter((c) => codes.has(c.lei)).map((c) => [codes.get(c.lei), label(c)]));
  return {
    filings,
    prices: {
      from,
      to,
      indexError,
      unusual: (last && last.unusual) || [],
      noTicker: companies.filter((c) => !codes.has(c.lei) && (c.country || 'GB') === 'GB').map((c) => label(c)),
      ...pricesReport({
        rows,
        emptyDays: logged.size ? await priceStore.missingDays(from, to) : [],
        unfetched: all.filter((c) => !logged.has(c)),
        noData: coverage.noData,
        notListed: (last && last.notListed) || [],
        names,
      }),
    },
    leis,
  };
}

module.exports = { TRIGGER, checks, report, filingsReport, pricesReport };
