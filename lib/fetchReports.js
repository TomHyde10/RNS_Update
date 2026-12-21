const watchlist = require('../config/watchlist');
const cacheStore = require('./cacheStore');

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
// back does this entry go" key (see isFresh()), so every longer window must
// map to a bigger number. fetchForLei() pages through it and stops early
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

function pruneOld(items) {
  const oldest = Date.now() - CACHE_KEEP_MS;
  return items.filter((item) => {
    const raw = item.submitted_date || item.publication_date || item.document_date;
    if (!raw) return true; // age unknown: keep rather than guess
    const t = new Date(raw).getTime();
    return Number.isNaN(t) || t >= oldest;
  });
}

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

// The FCA's API answers 403 (or 429/5xx) for a while once a client sends many searches in a short time.
// With `retry` (the scheduled refresh), a throttled page pauses every NSM request until the wait is over, then
// tries again, up to NSM_RETRY.waitsMs.length times. Readers don't retry: a page load shouldn't hang for minutes.
const NSM_RETRY = { waitsMs: [15000, 30000, 60000, 120000] }; // object so tests can shorten the waits
let nsmPausedUntil = 0;
const nsmThrottled = (page) => /returned (403|429|5\d\d)\b|Failed to reach/.test(page.error || '');
async function fetchPage(lei, toIso, from, size, retry = false) {
  for (let attempt = 0; ; attempt++) {
    const wait = nsmPausedUntil - Date.now();
    if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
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
async function fetchForLei(lei, toIso, size, cutoff, retry = false) {
  const byKey = new Map(); // boundary filings come back in both runs
  let to = toIso;
  let fetched = 0;
  for (;;) {
    let oldest = null;
    let finished = false;
    for (let from = 0; ; from += NSM_PAGE_SIZE) {
      const pageSize = Math.min(NSM_PAGE_SIZE, NSM_MAX_RESULTS - from, size - fetched);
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

// Caches each company's raw NSM results, keyed by LEI (not by window or categories, which are applied
// afterwards in fetchReports() against the same raw list, so an entry fetched deep enough covers any
// shallower request). ADR-031: readers never refresh it; the scheduled refresh (refreshCompany, at startup,
// 07:15 and 13:15) does. A company never cached, or cached shallower than a request, is still fetched then.
//
// Backed by Postgres (lib/cacheStore.js) when DATABASE_URL is set, so the cache survives a restart or
// redeploy. With no DATABASE_URL, memory is the only copy.
//
// NSM_CACHE_TTL_MINUTES, if set, makes readers refresh entries older than that (tests set 0 so every request
// reaches their fake NSM). Unset in production: entries never expire for readers.
const parsedCacheTtlMinutes = parseInt(process.env.NSM_CACHE_TTL_MINUTES, 10);
const CACHE_TTL_MS = Number.isNaN(parsedCacheTtlMinutes) ? Infinity : parsedCacheTtlMinutes * 60 * 1000;
const nsmCache = new Map(); // lei -> { items, size, fetchedAt } - always used; Postgres backs it when enabled

// With Postgres behind it, memory keeps only the most recently used companies, up to MEMORY_CACHE_ITEMS filings
// (~25 MB); the rest are read back from Postgres when asked for. Unbounded otherwise: memory is the only copy.
const MEMORY_CACHE_ITEMS = 20000;
let memoryItems = 0;
function memGet(lei) {
  const entry = nsmCache.get(lei);
  if (entry) { nsmCache.delete(lei); nsmCache.set(lei, entry); } // most recently used goes last
  return entry;
}
function memSet(lei, entry) {
  const old = nsmCache.get(lei);
  if (old) { memoryItems -= old.items.length; nsmCache.delete(lei); }
  nsmCache.set(lei, entry);
  memoryItems += entry.items.length;
  if (!cacheStore.enabled) return;
  for (const [key, value] of nsmCache) {
    if (memoryItems <= MEMORY_CACHE_ITEMS || key === lei) break;
    nsmCache.delete(key);
    memoryItems -= value.items.length;
  }
}

// maxAgeMs lets a caller (the MCP endpoint) accept older cached data than
// the default TTL, so it only goes back to NSM when the cache is older than that.
function isFresh(cached, size, maxAgeMs = CACHE_TTL_MS) {
  return cached && Date.now() - cached.fetchedAt < maxAgeMs && cached.size >= size;
}

// A stable identity for a filing across two separate NSM responses - most
// items carry a real disclosure_id/_id, but the handful that don't (same
// fallback reportKey() in app.js uses) still need to
// dedupe correctly when merging an old cached page with a freshly-fetched
// one.
function itemKey(item) {
  return item.disclosure_id || item._id || `${item.lei}|${item.type}|${item.publication_date || item.document_date || item.submitted_date}|${item.headline}`;
}

// Combines a previously-cached page with a freshly re-fetched one, keyed by
// item identity - the fresh copy wins on a collision (in case a filing was
// amended/republished since it was cached), and anything only the old page
// knows about (everything below the fresh fetch's own size) is kept as-is,
// since re-fetching it too would defeat the point of a delta fetch. Sorted
// newest-first to match what a full fetch would have returned.
function mergeItems(oldItems, freshItems) {
  const byKey = new Map();
  for (const item of oldItems) byKey.set(itemKey(item), item);
  for (const item of freshItems) byKey.set(itemKey(item), item);
  const dateOf = (item) => new Date(item.submitted_date || item.publication_date || item.document_date || 0).getTime();
  return [...byKey.values()].sort((a, b) => dateOf(b) - dateOf(a));
}

// How many of the newest items a delta fetch asks for, given how long it's
// been since the cache was last refreshed - generous enough that a normal
// refresh cadence (the TTL expiring, or someone clicking Refresh) can't
// miss a filing that appeared in the gap, without paying for a full
// re-fetch of everything that's already cached and still good.
function catchUpSize(elapsedMs) {
  const elapsedDays = Math.max(1, Math.ceil(elapsedMs / (24 * 60 * 60 * 1000)));
  return Math.min(NSM_PAGE_SIZE, resultsPerCompany(elapsedDays));
}

// Served from memory; Postgres is only read on a miss (i.e. after a
// restart), then kept in memory. One process, so the two can't disagree
// (ADR-006). Rows written before NAV exclusion and field trimming are
// cleaned up as they're loaded, and stored slim on their next write.
async function readCache(lei) {
  const hit = memGet(lei);
  if (hit) return hit;
  if (!cacheStore.enabled) return null;
  let cached;
  try {
    cached = await cacheStore.getCached(lei);
  } catch (err) {
    // A DB hiccup shouldn't take down report loading - treat it as a cold
    // cache and fall through to a fresh NSM fetch.
    console.error(`nsm_cache read failed for ${lei}:`, err.message || err);
    return null;
  }
  if (!cached) return null;
  const entry = { ...cached, items: (cached.items || []).filter((item) => !isExcluded(item)).map(slimItem) };
  memSet(lei, entry);
  return entry;
}

async function writeCache(lei, items, size) {
  const kept = pruneOld(items);
  memSet(lei, { items: kept, size, fetchedAt: Date.now() });
  if (cacheStore.enabled) {
    try {
      await cacheStore.setCached(lei, kept, size);
    } catch (err) {
      console.error(`nsm_cache write failed for ${lei}:`, err.message || err);
    }
  }
}

async function touchCache(lei, cached, size) {
  memSet(lei, { ...cached, size, fetchedAt: Date.now() });
  if (cacheStore.enabled) {
    try {
      await cacheStore.touchCached(lei, size);
    } catch (err) {
      console.error(`nsm_cache touch failed for ${lei}:`, err.message || err);
    }
  }
}

async function fetchForLeiCached(lei, toIso, size, maxAgeMs, cutoff, retry = false) {
  const cached = await readCache(lei);
  if (isFresh(cached, size, maxAgeMs)) return { lei, items: cached.items, cached: true };

  // A stale-but-present cache that already covers the requested size only
  // needs "what's new since last time" from NSM - everything else it
  // already knows about is still good and comes from the cache/db as-is,
  // instead of the full re-fetch a plain cache miss below would do. A cold
  // cache, or one that was never fetched deep enough for what's being
  // asked now (e.g. the time window was widened), still needs that full
  // fetch - there's no "old page" to safely build on.
  if (cached && cached.items && cached.size >= size) {
    const delta = await fetchForLei(lei, toIso, catchUpSize(Date.now() - cached.fetchedAt), undefined, retry);
    if (delta.error) {
      // The catch-up request failed, but what's already cached is still
      // usable (just slightly stale) - serving it beats failing this
      // company outright over what's meant to be an incremental refresh.
      // The scheduled refresh (retry) still counts it as failed; the cache stays as it was.
      return retry ? { lei, error: delta.error } : { lei, items: cached.items, cached: true };
    }
    // Usually nothing new arrived: just mark the saved copy fresh rather than
    // rewriting years of filings in Postgres on every refresh.
    const cachedByKey = new Map(cached.items.map((item) => [itemKey(item), JSON.stringify(item)]));
    if (delta.items.every((item) => cachedByKey.get(itemKey(item)) === JSON.stringify(item))) {
      await touchCache(lei, cached, Math.max(cached.size, size));
      return { lei, items: cached.items, delta: true };
    }
    const merged = mergeItems(cached.items, delta.items);
    // Keeps whichever size is bigger - the current request's, or what was
    // already cached. Storing just the (possibly smaller) requested size
    // here would understate how deep this cache actually still is, and a
    // later, wider request would then wrongly conclude it needs a full
    // re-fetch instead of another cheap delta.
    await writeCache(lei, merged, Math.max(cached.size, size));
    return { lei, items: merged, delta: true };
  }

  const result = await fetchForLei(lei, toIso, size, cutoff, retry);
  if (!result.error) await writeCache(lei, result.items, size);
  return result;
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

// Brings one company's cache up to date: what's new since its last refresh, or its whole history back
// REFRESH_DAYS when never cached (or cached shallower). Returns { lei, error? }.
async function refreshCompany(lei) {
  const result = await fetchForLeiCached(lei, toIsoNoMillis(new Date()), resultsPerCompany(REFRESH_DAYS), 0, dateCutoff(REFRESH_DAYS), true);
  return result.error ? { lei, error: result.error } : { lei };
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
async function fetchReports({ leis, days, categories, keyword, maxDays, maxAgeMs, allTypes = false, exclude = '' } = {}) {
  const requestedLeis = parseLeis(leis);
  const effectiveLeis = requestedLeis.length ? requestedLeis : watchlist.map((c) => c.lei).filter(Boolean);

  if (effectiveLeis.length === 0) {
    return { status: 200, body: { leis: [], scanned: 0, count: 0, reports: [] } };
  }

  const windowDays = parseWindowDays(days, maxDays);
  const { list: categoryList, set: categorySet } = parseCategories(categories);
  const keywordNorm = normaliseKeyword(keyword);
  const cutoff = dateCutoff(windowDays);
  const toIso = toIsoNoMillis(new Date());
  const size = resultsPerCompany(windowDays);

  const results = await Promise.all(effectiveLeis.map((lei) => fetchForLeiCached(lei, toIso, size, maxAgeMs, cutoff)));

  const failed = results.filter((r) => r.error);
  if (failed.length === results.length) {
    // Every company's request failed - surface it as a hard error rather
    // than silently returning an empty report list.
    return { status: 502, body: { error: 'NSM search API request failed for every company.', details: failed } };
  }

  const itemDate = (item) => {
    const raw = item.publication_date || item.document_date || item.submitted_date;
    return raw ? new Date(raw) : null;
  };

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
  const allItems = results.flatMap((r, i) => (r.items || []).filter((item) => notAsShareholder(item, effectiveLeis[i])))
    .filter((item) => !excludeSet.has(String(item.type || '').toLowerCase()));
  const withinWindow = allItems.filter((item) => {
    const d = itemDate(item);
    return d && !Number.isNaN(d.getTime()) && d >= cutoff;
  });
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
  }));

  const cachedLeis = results.filter((r) => r.cached).map((r) => r.lei);
  // A delta fetch still hit NSM (unlike a full cache hit), just for a
  // fraction of what a full re-fetch would have asked for - kept separate
  // from cachedLeis so the frontend doesn't call these "loaded from
  // db/memory" when a real (smaller) network request happened.
  const deltaLeis = results.filter((r) => r.delta).map((r) => r.lei);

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
      cachedLeis: cachedLeis.length ? cachedLeis : undefined,
      deltaLeis: deltaLeis.length ? deltaLeis : undefined,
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
  try {
    const response = await fetch(NSM_SEARCH_URL, { method: 'POST', headers: BROWSER_LIKE_HEADERS, body: JSON.stringify(body), signal: AbortSignal.timeout(NSM_TIMEOUT_MS) });
    if (!response.ok) return { error: `NSM search API returned ${response.status}` };
    data = await response.json();
  } catch (err) {
    return { error: `Failed to reach the NSM search API: ${err.message || err}` };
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
  fetchReports,
  refreshCompany,
  REFRESH_DAYS,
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
  mergeItems,
  memoryCache: { get: memGet, set: memSet, items: () => memoryItems, limit: MEMORY_CACHE_ITEMS },
  slimItem,
  pruneOld,
  itemKey,
  catchUpSize,
};
