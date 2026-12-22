const watchlist = require('../config/watchlist');
const cacheStore = require('./cacheStore');
const watchlistStore = require('./watchlistStore');
const eu = require('./euFilings');

// Confirmed by capturing the real browser request/response from
// data.fca.org.uk's National Storage Mechanism (NSM) search page - this is
// an undocumented, reverse-engineered endpoint (no public API docs, no key),
// so it could change or start blocking non-browser traffic without notice.
// No API key needed, and critically, company_lei actually filters
// server-side (confirmed: every hit for a given LEI is that one company).
// That means one request per watched company is enough - no multi-page
// pagination workaround needed.
const NSM_SEARCH_URL = 'https://api.data.fca.org.uk/search?index=nsm-search';
const NSM_ARTEFACT_BASE = 'https://data.fca.org.uk/artefacts/';

const DEFAULT_WINDOW_DAYS = 7;

// Scales with the requested window since the real capture showed roughly
// 1-2 filings/day for one company - 15/day gives comfortable headroom for a
// busier issuer. Deliberately uncapped: it doubles as the cache's "how far
// back does this entry go" record (nsm_refresh.size), so every longer window
// must map to a bigger number. fetchForLei() pages through it and stops early
// once it's past the window, so a large value doesn't mean a large fetch.
const RESULTS_PER_DAY_ESTIMATE = 15;
// Filings per NSM request; longer windows take several pages.
const NSM_PAGE_SIZE = 1000;
// NSM is Elasticsearch-backed and refuses from + size beyond 10,000.
const NSM_MAX_RESULTS = 10000;
const NSM_TIMEOUT_MS = 20000;

function resultsPerCompany(windowDays) {
  return Math.max(100, windowDays * RESULTS_PER_DAY_ESTIMATE);
}

// Report types dropped everywhere in the app (search, cache, digests,
// feeds, MCP): daily NAV announcements, and takeover dealing disclosures,
// which a bank or trader files about its dealings in *other* companies'
// shares (Barclays files ~5,000 a year; ADR-011). Form 8 (OPD/DD), filed by
// a company in its own bid, is kept.
const EXCLUDED_TYPES = new Set([
  'net asset value(s)',
  'form 8.3',
  'form 8.5 (ept/non-ri)',
  'form 8.5 (ept/ri)',
  'irish takeover panel',
  'disclosure table (takeover panel use only)',
]);

function isExcluded(item) {
  return typeof item.type === 'string' && EXCLUDED_TYPES.has(item.type.toLowerCase());
}

// The only NSM fields anything in the app reads (normalise(), itemKey(),
// date filtering, documentUrlOf()). Filings arrive with ~29 fields; keeping
// just these halves the cache. Add a field here before using a new one, or
// cached filings won't have it until they're refetched (ADR-006).
const KEPT_FIELDS = ['lei', 'company', 'headline', 'type', 'disclosure_id', '_id', 'publication_date', 'document_date', 'submitted_date', 'download_link', 'html_link'];

function slimItem(item) {
  const slim = {};
  for (const key of KEPT_FIELDS) if (item[key] !== undefined) slim[key] = item[key];
  return slim;
}

// The page and search_reports ask for up to 5 years; the extraction plan (ADR-024) goes back to the
// NSM's start in April 2020, so 8 years are kept.
const CACHE_KEEP_MS = 8 * 365 * 24 * 60 * 60 * 1000;

// Confirmed exact values of the `type` field for the two report kinds we
// care about (e.g. the 08/09/2026 Fidelity European Trust filing came back
// with "type": "Half-year Financial Report", "type_code": "IR"). This is an
// exact match against a real confirmed value, not a keyword-substring
// guess.
const REPORT_TYPES = new Set(['Half-year Financial Report', 'Annual Financial Report']);

// Standard LEI (ISO 17442) format: 20 alphanumeric characters.
const LEI_RE = /^[A-Z0-9]{20}$/;

const MIN_WINDOW_DAYS = 1;
// 5 years: the page's longest period, the MCP limit and the cache's keep time.
const MAX_WINDOW_DAYS = 5 * 365;

// `maxDays` lets an internal caller ask for a lower ceiling than
// MAX_WINDOW_DAYS; request params never set it.
function parseWindowDays(days, maxDays = MAX_WINDOW_DAYS) {
  const n = parseInt(days, 10);
  if (Number.isNaN(n)) return DEFAULT_WINDOW_DAYS;
  return Math.min(Math.max(n, MIN_WINDOW_DAYS), maxDays);
}

// Accepts a comma-separated string or array of category names to match
// against the response's `type` field (case-insensitive, exact match - the
// confirmed real values are things like "Half-year Financial Report" and
// "Dividend Declaration"). Falls back to REPORT_TYPES when nothing usable is
// given, so an empty/malformed value doesn't silently return everything.
// Returns both the original-cased list (for display) and a lowercased set
// (for matching).
function parseCategories(categories) {
  const raw = Array.isArray(categories) ? categories : String(categories || '').split(',');
  const cleaned = raw.map((s) => String(s).trim()).filter(Boolean);
  const list = cleaned.length ? cleaned : [...REPORT_TYPES];
  return { list, set: new Set(list.map((s) => s.toLowerCase())) };
}

// Mimics a browser request in case the server enforces Origin/Referer
// server-side as informal bot filtering (CORS itself is browser-enforced
// only and doesn't apply to a server-to-server request, but we can't
// confirm from here whether there's an additional check behind it).
const BROWSER_LIKE_HEADERS = {
  'content-type': 'application/json',
  accept: 'application/json, text/plain, */*',
  origin: 'https://data.fca.org.uk',
  referer: 'https://data.fca.org.uk/',
  'user-agent': 'Mozilla/5.0 (compatible; rns-update/1.0)',
};

function parseLeis(leis) {
  const raw = Array.isArray(leis) ? leis : String(leis || '').split(',');
  const cleaned = raw.map((s) => String(s).trim().toUpperCase()).filter((s) => LEI_RE.test(s));
  return [...new Set(cleaned)];
}

// Matches the exact timestamp format seen in a real captured request
// (no fractional seconds - JS's default toISOString() includes
// milliseconds, which this API's date parsing may not accept; a live
// request with a millisecond-bearing "to" returned a 404 "Unable to search
// the data", so this strips them to match the one shape known to work).
function toIsoNoMillis(date) {
  return date.toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function dateCutoff(windowDays) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() - windowDays);
  return d;
}

function documentUrlOf(item) {
  return item.download_link ? `${NSM_ARTEFACT_BASE}${item.download_link}` : item.html_link || null;
}

// Where a filing came from (ADR-041): NSM filings are GB; European ones carry more.
function sourceFields(item) {
  if (!item.country) return { country: 'GB' };
  return { country: item.country, source_type: item.source_type, period_end: item.period_end, language: item.language };
}

function normalise(item) {
  const watched = watchlist.find((c) => c.lei === item.lei);
  return {
    lei: item.lei || null,
    company: (watched && watched.name) || item.company || item.lei,
    title: item.headline || item.type || '(untitled)',
    category: item.type || null,
    publishedAt: item.publication_date || item.document_date || item.submitted_date || null,
    url: documentUrlOf(item),
    id: item.disclosure_id || item._id || null,
    ...sourceFields(item),
  };
}

// One request per watched company. This mirrors a real captured browser
// request as closely as possible - including `from: null` on both
// dateCriteria entries - rather than supplying our own lower bound, since
// this is an undocumented API and deviating from the one known-working
// shape is exactly what caused a live 404 (see toIsoNoMillis above). The
// last-N-days window is instead enforced afterwards, client-side, using the
// dates already present on each returned item (sorted newest-first, so a
// week's worth is always within the first `size` results for a normal
// filing volume). company_lei's value array format (["", "<LEI>",
// "disclose_org", "related_org"]) was also captured verbatim - the leading
// empty string and the two flag strings are unexplained in any docs (there
// are none), so they're kept exactly as observed rather than guessed at.
function buildRequestBody(lei, toIso, from, size) {
  return {
    from,
    size,
    sort: 'submitted_date',
    sortorder: 'desc',
    criteriaObj: {
      criteria: [
        { name: 'company_lei', value: ['', lei, 'disclose_org', 'related_org'] },
        { name: 'latest_flag', value: 'Y' },
      ],
      dateCriteria: [
        { name: 'publication_date', value: { from: null, to: toIso } },
        { name: 'submitted_date', value: { from: null, to: toIso } },
      ],
    },
  };
}

// At most NSM_CONCURRENCY NSM requests in flight across the whole process (feed, digests, push, MCP),
// so a large watchlist queues instead of firing hundreds of searches at the FCA at once.
const NSM_CONCURRENCY = 8;
let nsmActive = 0;
const nsmWaiting = [];
async function withNsmSlot(fn) {
  // A released slot is handed straight to the next waiter, so the count never overshoots.
  if (nsmActive >= NSM_CONCURRENCY) await new Promise((resolve) => nsmWaiting.push(resolve));
  else nsmActive++;
  try {
    return await fn();
  } finally {
    const next = nsmWaiting.shift();
    if (next) next();
    else nsmActive--;
  }
}

// The FCA's API answers 403 (or 429) for a while once a client sends many searches in a short time.
// With `retry` (the scheduled refresh), a throttled page pauses every NSM request until the wait is over, then
// tries again, up to NSM_RETRY.waitsMs.length times. Readers don't retry: a page load shouldn't hang for minutes.
// A timeout or 5xx is an outage, not throttling: that one company fails at once, so it can't hold up the others.
const NSM_RETRY = { waitsMs: [15000, 30000, 60000, 120000] }; // object so tests can shorten the waits
let nsmPausedUntil = 0;
const nsmThrottled = (page) => /returned (403|429)\b/.test(page.error || '');
async function fetchPage(lei, toIso, from, size, retry = false) {
  for (let attempt = 0; ; attempt++) {
    // Only the refresh waits out a pause; a reader asks now and gets the throttle error at once.
    const wait = nsmPausedUntil - Date.now();
    if (retry && wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
    const page = await withNsmSlot(() => fetchPageNow(lei, toIso, from, size));
    if (!retry || !nsmThrottled(page) || attempt >= NSM_RETRY.waitsMs.length) return page;
    nsmPausedUntil = Math.max(nsmPausedUntil, Date.now() + NSM_RETRY.waitsMs[attempt]);
  }
}

async function fetchPageNow(lei, toIso, from, size) {
  let response;
  try {
    response = await fetch(NSM_SEARCH_URL, {
      method: 'POST',
      headers: BROWSER_LIKE_HEADERS,
      body: JSON.stringify(buildRequestBody(lei, toIso, from, size)),
      // A hung NSM would otherwise hold the request (and the digest/push
      // scheduler, which awaits the same call) for Node's 300s default.
      signal: AbortSignal.timeout(NSM_TIMEOUT_MS),
    });
  } catch (err) {
    return { error: `Failed to reach the NSM search API: ${err}` };
  }

  if (!response.ok) {
    const details = await response.text().catch(() => '');
    return { error: `NSM search API returned ${response.status}`, details: details.slice(0, 2000) };
  }

  // A 200 that isn't JSON (e.g. a block page) must fail this fetch, not throw:
  // an uncaught throw here used to crash the whole server.
  let data;
  try {
    data = await response.json();
  } catch (err) {
    return { error: `NSM search API returned an unreadable response: ${err.message || err}` };
  }
  const hits = data && data.hits && Array.isArray(data.hits.hits) ? data.hits.hits : [];
  return { items: hits.map((h) => h._source).filter(Boolean) };
}

// Fetches up to `size` of a company's newest filings, NSM_PAGE_SIZE at a
// time. Results come newest-first, so it stops at the end of the company's
// history or, given `cutoff`, once a page reaches back past it. Any failed
// page fails the whole fetch, so a partial history is never cached as if
// complete.
// NSM won't page past NSM_MAX_RESULTS per query, but filters submitted_date
// itself, so a busy issuer (Barclays: 23,000+ filings) is fetched in runs:
// each run restarts at from=0 with `to` moved back to the oldest filing seen.
async function fetchForLei(lei, toIso, size, cutoff, retry = false, firstPage = NSM_PAGE_SIZE) {
  const byKey = new Map(); // boundary filings come back in both runs
  let to = toIso;
  let fetched = 0;
  for (;;) {
    let oldest = null;
    let finished = false;
    for (let from = 0, pageSize; ; from += pageSize) {
      pageSize = Math.min(from === 0 ? firstPage : NSM_PAGE_SIZE, NSM_MAX_RESULTS - from, size - fetched);
      if (pageSize <= 0) break;
      const page = await fetchPage(lei, to, from, pageSize, retry);
      if (page.error) return { lei, ...page };
      // Trimmed as each page arrives, not at the end: a busy issuer's 8 years are tens of thousands of filings.
      for (const item of page.items) if (!isExcluded(item)) byKey.set(itemKey(item), slimItem(item));
      fetched += page.items.length;
      oldest = page.items[page.items.length - 1] || oldest;
      if (page.items.length < pageSize || (cutoff && oldest && new Date(oldest.submitted_date) < cutoff)) { finished = true; break; }
    }
    // Stop at the end of history, the size asked for, or if the run made no
    // progress (10,000 filings in one second can't happen, but never loop).
    if (finished || fetched >= size || !oldest || !oldest.submitted_date || oldest.submitted_date === to) break;
    to = oldest.submitted_date;
  }
  return { lei, items: [...byKey.values()] };
}

// ADR-032: each company's filings are cached as one row per filing (lib/cacheStore.js), with its state
// { size, fetchedAt }. ADR-031: readers never refresh the cache; the scheduled refresh (refreshCompany, at
// startup, 07:15 and 13:15) does. A company with no cached state is fetched (its whole REFRESH_DAYS) when first
// asked for.

// A stable identity for a filing across two separate NSM responses - most
// items carry a real disclosure_id/_id, but the handful that don't (same
// fallback reportKey() in app.js uses) still need to dedupe correctly.
function itemKey(item) {
  return item.disclosure_id || item._id || `${item.lei}|${item.type}|${item.publication_date || item.document_date || item.submitted_date}|${item.headline}`;
}

// The date the feed filters on; null when missing or unreadable (such a filing is kept but never shown).
function filedAtOf(item) {
  const raw = item.publication_date || item.document_date || item.submitted_date;
  const t = raw ? new Date(raw) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString() : null;
}

// One row per key (a duplicate key in one write would fail the whole upsert).
function toRows(items) {
  const byKey = new Map();
  for (const item of items) byKey.set(itemKey(item), { key: itemKey(item), filedAt: filedAtOf(item), item });
  return [...byKey.values()];
}

const oldestKept = () => new Date(Date.now() - CACHE_KEEP_MS);


// Fetches what's new since the last refresh (a delta: back to 2 days before it, for filings the NSM lists late,
// however many there are), or the whole history back REFRESH_DAYS when the company was never cached or cached
// shallower, and saves it. The refresh time saved is when the fetch started (lib/fetchReports.js coveredUntil).
// Concurrent calls for one company share one fetch. Returns { lei } or { lei, error }.
const updating = new Map();
function updateCompany(lei, state, retry) {
  if (!updating.has(lei)) updating.set(lei, fetchAndSave(lei, state, retry).finally(() => updating.delete(lei)));
  return updating.get(lei);
}
async function fetchAndSave(lei, state, retry) {
  const started = Date.now();
  let company;
  try {
    company = await europeanCompany(lei);
  } catch (err) {
    return { lei, error: `Reading the watchlist failed: ${err.message || err}` };
  }
  if (company) return fetchAndSaveEuropean(company, state, retry, started);
  const toIso = toIsoNoMillis(new Date(started));
  const size = resultsPerCompany(REFRESH_DAYS);
  const delta = fullyFetched(state);
  const cutoff = delta ? new Date(state.fetchedAt - 2 * 24 * 60 * 60 * 1000) : dateCutoff(REFRESH_DAYS);
  // A refresh usually finds a handful of new filings, so its first page is small.
  const result = await fetchForLei(lei, toIso, size, cutoff, retry, delta ? 100 : NSM_PAGE_SIZE);
  if (result.error) return result;
  try {
    await cacheStore.write(lei, toRows(result.items), { size: delta ? state.size : size, fetchedAt: started, oldest: oldestKept(), replace: !delta });
  } catch (err) {
    return { lei, error: `Saving to the filing cache failed: ${err.message || err}` };
  }
  return { lei };
}

// ADR-041. The watched company when it files outside the UK, else null.
const europeanLeis = new Set(); // as last read, for when the database is down
async function europeanCompany(lei) {
  if (!watchlistStore.enabled) return null;
  const company = (await watchlistStore.listCompanies()).find((c) => c.lei === lei);
  if (!company || !eu.isEuropean(company.country)) { europeanLeis.delete(lei); return null; }
  europeanLeis.add(lei);
  return company;
}

function allFailed(failed) {
  const european = failed.filter((r) => europeanLeis.has(r.lei));
  return european.length ? `Could not check any company. ${european.map((r) => `${r.lei}: ${r.error}`).join(' ')}` : 'NSM search API request failed for every company.';
}

// As fetchAndSave, from the company's national source. Only the scheduled refresh and add_company (`retry`) ask it; a
// reader is told it hasn't been fetched. When a source fails, what the others gave is saved but the refresh doesn't count.
async function fetchAndSaveEuropean(company, state, retry, started) {
  const { lei, country } = company;
  if (!retry) return { lei, error: (refreshErrors.get(lei) || {}).error || `Its filings have not been fetched yet (${country}).` };
  const from = state ? new Date(state.fetchedAt - 2 * 24 * 60 * 60 * 1000) : dateCutoff(MAX_WINDOW_DAYS);
  const { items, error } = await eu.fetchItems(company, from);
  try {
    if (items.length || !error) await cacheStore.write(lei, toRows(items), { size: resultsPerCompany(REFRESH_DAYS), fetchedAt: error ? null : started, oldest: oldestKept(), replace: false });
  } catch (err) {
    return { lei, error: `Saving to the filing cache failed: ${err.message || err}` };
  }
  return error ? { lei, error } : { lei };
}

// Why each company's last refresh failed: Map(lei -> { error, at }). Lost on restart, which refreshes at once.
const refreshErrors = new Map();
// The weekday refreshes leave at most a weekend between them.
const STALE_MS = 3 * 24 * 60 * 60 * 1000;
// One entry per company whose last refresh failed or is old, so "no filings" never hides "could not check".
function refreshWarnings(leis, states, unread) {
  return leis.flatMap((lei) => {
    const failed = refreshErrors.get(lei) || (europeanLeis.has(lei) && unread.find((r) => r.lei === lei));
    const state = states.get(lei);
    const stale = state && Date.now() - state.fetchedAt > STALE_MS;
    if (!failed && !stale) return [];
    return [{ lei, problem: failed ? `The last check failed: ${failed.error}` : 'Not checked for over 3 days.', last_successful_refresh: state ? new Date(state.fetchedAt).toISOString() : null }];
  });
}

// Trimmed/lowercased once per request, not per item. Exported so callers
// that build their own keyword-matching logic against `normalise()`'s
// output (e.g. lib/sendDigest.js's filterDigestReports) apply it the same
// way this module does, instead of re-deriving it.
function normaliseKeyword(keyword) {
  return typeof keyword === 'string' ? keyword.trim().toLowerCase() : '';
}

// Shared by lib/sendDigest.js and lib/sendPush.js, which both need to turn
// a "since" cutoff into a `days` window wide enough for this module's own
// fetchReports() to search, capped the same way a request/`days` window
// always is.
function daysSinceAsWindow(since, now) {
  return Math.min(MAX_WINDOW_DAYS, Math.max(1, Math.ceil((now.getTime() - since.getTime()) / (24 * 60 * 60 * 1000)) + 1));
}

// ADR-031: how deep the scheduled refresh keeps every company. Fixed (a window that grew daily would make
// every cached entry look too shallow and force a full re-fetch); 8 years covers the NSM's start in April 2020
// and matches CACHE_KEEP_MS.
const REFRESH_DAYS = 8 * 365;

// The scheduled refresh's step for one company: retries while the FCA throttles. Returns { lei, error? }.
async function refreshCompany(lei) {
  let states;
  try {
    states = await cacheStore.getStates([lei]);
  } catch (err) {
    return { lei, error: `Reading the filing cache failed: ${err.message || err}` };
  }
  const r = await updateCompany(lei, states.get(lei), true);
  if (r.error) refreshErrors.set(lei, { error: r.error, at: Date.now() }); else refreshErrors.delete(lei);
  return r.error ? { lei, error: r.error } : { lei };
}

// ADR-040: one small search to see whether the FCA answers now. Throws its reason when it doesn't.
async function checkNsm(lei) {
  const page = await fetchPageNow(lei, toIsoNoMillis(new Date()), 0, 1);
  if (page.error) throw new Error(nsmThrottled(page) ? `${page.error}: the FCA is limiting requests for now.` : page.error);
}

// Whether a company's cached filings go back as far as they should (its state from cacheStore.getStates).
const fullyFetched = (state) => Boolean(state && state.size >= resultsPerCompany(REFRESH_DAYS));

// How far the cache is complete for these companies: the oldest of their last refreshes, less an hour for filings
// the NSM lists late. A digest or push covers filings up to here and the next one carries on from it, so a filing
// that reaches the cache after a send (published 07:30, cached at 13:15) is still sent, once. A company not
// refreshed for 2 days doesn't hold the others back.
const COVERAGE_MARGIN_MS = 60 * 60 * 1000;
const COVERAGE_MAX_LAG_MS = 2 * 24 * 60 * 60 * 1000;
async function coveredUntil(leis, now = new Date()) {
  let states = new Map();
  try { states = await cacheStore.getStates(leis); } catch { /* no database: the live fetch is current */ }
  const times = leis.map((l) => states.get(l) && states.get(l).fetchedAt).filter(Boolean);
  const oldest = times.length ? Math.min(...times) : now.getTime();
  return new Date(Math.max(oldest, now.getTime() - COVERAGE_MAX_LAG_MS) - COVERAGE_MARGIN_MS);
}

// Also shared by lib/sendDigest.js and lib/sendPush.js - both need to know
// whether one already-fetched report was published strictly after a given
// cutoff, tolerating a missing/unparseable publishedAt the same way.
function isPublishedAfter(report, since) {
  const published = report.publishedAt ? new Date(report.publishedAt) : null;
  return Boolean(published) && !Number.isNaN(published.getTime()) && published > since;
}

// allTypes (ADR-008): every non-NAV filing in the window is a match, whatever
// `categories` says, and scannedItems is left out (it would duplicate reports).
async function fetchReports({ leis, days, categories, keyword, maxDays, allTypes = false, exclude = '' } = {}) {
  const requestedLeis = parseLeis(leis);
  const effectiveLeis = requestedLeis.length ? requestedLeis : watchlist.map((c) => c.lei).filter(Boolean);

  if (effectiveLeis.length === 0) {
    return { status: 200, body: { leis: [], scanned: 0, count: 0, reports: [] } };
  }

  const windowDays = parseWindowDays(days, maxDays);
  const { list: categoryList, set: categorySet } = parseCategories(categories);
  const keywordNorm = normaliseKeyword(keyword);
  const cutoff = dateCutoff(windowDays);

  // Two queries however many companies (ADR-032): their state, then their filings inside the window.
  let states;
  let rows;
  let failed;
  try {
    states = await cacheStore.getStates(effectiveLeis);
    const missing = effectiveLeis.filter((lei) => !states.has(lei));
    failed = (await Promise.all(missing.map((lei) => updateCompany(lei, null, false)))).filter((r) => r.error);
    // A failed company can still have rows: a European one whose other source answered (ADR-041).
    rows = await cacheStore.readFilings(effectiveLeis, cutoff);
    if (failed.length === effectiveLeis.length && !rows.length) {
      // Every company's request failed - surface it as a hard error rather
      // than silently returning an empty report list.
      return { status: 502, body: { error: allFailed(failed), details: failed } };
    }
  } catch (err) {
    // Postgres is down: fetch the window straight from the FCA, as before ADR-032. Nothing is saved.
    console.error('Filing cache read failed, fetching from the FCA instead:', err.message || err);
    const toIso = toIsoNoMillis(new Date());
    const results = await Promise.all(effectiveLeis.map((lei) => (europeanLeis.has(lei) ? { lei, error: 'The filing cache is unavailable just now.' } : fetchForLei(lei, toIso, resultsPerCompany(windowDays), cutoff))));
    failed = results.filter((r) => r.error);
    if (failed.length === effectiveLeis.length) {
      return { status: 502, body: { error: allFailed(failed), details: failed } };
    }
    states = new Map();
    rows = results.flatMap((r) => (r.items || [])
      .filter((item) => filedAtOf(item) && new Date(filedAtOf(item)) >= cutoff)
      .map((item) => ({ lei: r.lei, item })));
  }

  const matchesCategory = (item) => allTypes || (typeof item.type === 'string' && categorySet.has(item.type.toLowerCase()));
  // A keyword match surfaces a filing regardless of its category - the
  // whole point is finding e.g. every "delisting" mention even if it landed
  // under a report type you haven't selected - so this is OR'd with
  // matchesCategory below, not AND'd.
  const matchesKeyword = (item) => Boolean(keywordNorm) && (
    (typeof item.headline === 'string' && item.headline.toLowerCase().includes(keywordNorm)) ||
    (typeof item.type === 'string' && item.type.toLowerCase().includes(keywordNorm))
  );

  // Bounded: at most 20 names of up to 100 characters.
  const excludeSet = new Set(String(exclude || '').split(',').map((s) => s.trim().toLowerCase()).filter((s) => s && s.length <= 100).slice(0, 20));
  // A holdings notice filed by another company names the watched one as the shareholder
  // (HSBC holding Informa shares), not news about it. Other related filings stay: joint
  // trust circulars, FCA suspensions.
  const notAsShareholder = (item, lei) => item.lei === lei || String(item.type || '').toLowerCase() !== 'holding(s) in company';
  const withinWindow = rows.filter((r) => notAsShareholder(r.item, r.lei)).map((r) => r.item)
    .filter((item) => !excludeSet.has(String(item.type || '').toLowerCase()));
  const reports = withinWindow.filter((item) => matchesCategory(item) || matchesKeyword(item)).map(normalise);

  const scannedItems = allTypes ? undefined : withinWindow.map((item) => ({
    lei: item.lei,
    company: item.company,
    headline: item.headline,
    type: item.type,
    url: documentUrlOf(item),
    publishedAt: item.publication_date || item.document_date || null,
    matchedReportType: matchesCategory(item),
    matchedKeyword: matchesKeyword(item),
    ...sourceFields(item),
  }));

  const cachedLeis = effectiveLeis.filter((lei) => states.has(lei));
  const sourceWarnings = refreshWarnings(effectiveLeis, states, failed);

  return {
    status: 200,
    body: {
      leis: effectiveLeis,
      dateFrom: cutoff.toISOString(),
      days: windowDays,
      categories: allTypes ? [] : categoryList,
      allTypes: allTypes || undefined,
      keyword: keywordNorm || null,
      scanned: withinWindow.length,
      count: reports.length,
      reports,
      scannedItems,
      failedLeis: failed.length ? failed : undefined,
      source_warnings: sourceWarnings.length ? sourceWarnings : undefined,
      cachedLeis: cachedLeis.length ? cachedLeis : undefined,
      // So the frontend can say what a cache hit actually was, rather than
      // a "loaded from db" label that's misleading whenever DATABASE_URL
      // isn't set and cachedLeis are really just in-memory Map hits that
      // won't survive a restart.
      cacheBackend: cacheStore.enabled ? 'postgres' : 'memory',
    },
  };
}

// Finds filers by name with the register's own company-name criterion (the
// first element of company_lei), newest 200 filings, ranked by how many of
// those each single LEI filed (ADR-011). Joint filings ("A;B") are skipped.
// Types only a company with listed shares files.
const LISTED_EQUITY_TYPES = new Set(['total voting rights', 'transaction in own shares', 'director/pdmr shareholding', 'dividend declaration', 'annual financial report', 'half-year financial report', 'final results', 'preliminary results', 'interim results', 'trading statement', '1st quarter results', '3rd quarter results']);
async function lookupCompanies(q) {
  // An LEI goes in the register's LEI slot (second element); anything else is a company name.
  const lei = String(q).trim().toUpperCase();
  const value = LEI_RE.test(lei) ? ['', lei, 'disclose_org', 'related_org'] : [q, '', 'disclose_org', 'related_org'];
  const body = {
    from: 0,
    size: 200,
    sort: 'submitted_date',
    sortorder: 'desc',
    criteriaObj: { criteria: [{ name: 'company_lei', value }, { name: 'latest_flag', value: 'Y' }], dateCriteria: [] },
  };
  let data;
  // Shares the request cap with every other NSM search (it doesn't wait out the refresh's throttle pause).
  try {
    data = await withNsmSlot(async () => {
      const response = await fetch(NSM_SEARCH_URL, { method: 'POST', headers: BROWSER_LIKE_HEADERS, body: JSON.stringify(body), signal: AbortSignal.timeout(NSM_TIMEOUT_MS) });
      if (!response.ok) throw new Error(`NSM search API returned ${response.status}`);
      return response.json();
    });
  } catch (err) {
    return { error: /^NSM search API returned/.test(err.message) ? err.message : `Failed to reach the NSM search API: ${err.message || err}` };
  }
  const hits = data && data.hits && Array.isArray(data.hits.hits) ? data.hits.hits : [];
  const byLei = new Map();
  for (const { _source: item } of hits) {
    if (!item || typeof item.lei !== 'string' || !LEI_RE.test(item.lei)) continue;
    const found = byLei.get(item.lei);
    // Newest first, so the first sighting has the current name and last filing.
    const entry = found || { lei: item.lei, name: String(item.company || '').replace(/;+$/, ''), filings: 0, lastFiled: item.submitted_date || null, listed: false };
    entry.filings++;
    if (LISTED_EQUITY_TYPES.has(String(item.type || '').toLowerCase())) entry.listed = true;
    if (!found) byLei.set(item.lei, entry);
  }
  // Listed share issuers first: otherwise a busy bond-issuing subsidiary or ETF outranks the parent (HSBC).
  return { companies: [...byLei.values()].sort((a, b) => (b.listed - a.listed) || (b.filings - a.filings)).slice(0, 8) };
}

module.exports = {
  coveredUntil,
  fetchReports,
  refreshCompany,
  checkNsm,
  fullyFetched,
  NSM_RETRY,
  lookupCompanies,
  parseLeis,
  parseWindowDays,
  parseCategories,
  normaliseKeyword,
  daysSinceAsWindow,
  isPublishedAfter,
  LEI_RE,
  MAX_WINDOW_DAYS,
  NSM_CONCURRENCY,
  // Exported for unit testing only (see test/fetchReports.test.js) - not
  // part of this module's real public surface.
  slimItem,
  itemKey,
};
