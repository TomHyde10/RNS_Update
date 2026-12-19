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
// feeds, calendar, MCP) - daily NAV announcements are noise for this use.
const EXCLUDED_TYPES = new Set(['net asset value(s)']);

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

// Nothing asks for more than 5 years (MCP, due dates), so older cached
// filings are dead weight; a month's margin covers date-field differences.
const CACHE_KEEP_MS = (5 * 365 + 31) * 24 * 60 * 60 * 1000;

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
const MAX_WINDOW_DAYS = 365;

// `maxDays` lets a server-side caller that knows what it's asking for (see
// server.js's /api/due-dates, which wants years of Half-year/Annual history
// rather than the general 365-day cap) opt into a wider ceiling than
// MAX_WINDOW_DAYS. The public /api/reports route never passes it through
// from a request, so an arbitrary client `days=` is still capped at
// MAX_WINDOW_DAYS as before - this only widens what an internal caller can
// explicitly ask fetchReports() for.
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

async function fetchPage(lei, toIso, from, size) {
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
// shortcut: NSM won't page past NSM_MAX_RESULTS (10,000) filings per
// company; that's decades for a typical issuer once NAVs are excluded.
async function fetchForLei(lei, toIso, size, cutoff) {
  const limit = Math.min(size, NSM_MAX_RESULTS);
  const items = [];
  for (let from = 0; from < limit; from += NSM_PAGE_SIZE) {
    const pageSize = Math.min(NSM_PAGE_SIZE, limit - from);
    const page = await fetchPage(lei, toIso, from, pageSize);
    if (page.error) return { lei, ...page };
    items.push(...page.items);
    const oldest = page.items[page.items.length - 1];
    if (page.items.length < pageSize || (cutoff && oldest && new Date(oldest.submitted_date) < cutoff)) break;
  }
  return { lei, items: items.filter((item) => !isExcluded(item)).map(slimItem) };
}

// Caches each company's raw NSM results for CACHE_TTL_MS, keyed by LEI - a
// refresh (or another visitor) within the TTL reuses the cached items
// instead of hitting NSM again, cutting request volume for a personal
// watchlist that gets checked repeatedly through the day. Keyed only by
// LEI, not by the requested window/categories, because the day window and
// category filters are both applied afterwards in fetchReports() against
// the same raw item list - so a cache entry fetched with a large enough
// `size` already covers a smaller, later request for the same LEI. A
// request asking for a bigger `size` than what's cached (e.g. someone
// widens the time period) is treated as a miss and re-fetched.
//
// Backed by Postgres (lib/cacheStore.js) when DATABASE_URL is set, so the
// cache survives a restart or redeploy - without persistence, a restart
// wipes the cache and re-hits NSM for every watched company at once. With
// no DATABASE_URL, this falls back to the original in-memory Map - zero
// setup required, same as before.
const parsedCacheTtlMinutes = parseInt(process.env.NSM_CACHE_TTL_MINUTES, 10);
// Explicit 0 disables caching (every request is a miss); anything else
// invalid/unset falls back to the 10-minute default. `|| 10` would have
// silently turned an explicit 0 back into 10, since 0 is falsy in JS.
const CACHE_TTL_MINUTES = Number.isNaN(parsedCacheTtlMinutes) ? 10 : parsedCacheTtlMinutes;
const CACHE_TTL_MS = CACHE_TTL_MINUTES * 60 * 1000;
const nsmCache = new Map(); // lei -> { items, size, fetchedAt } - always used; Postgres backs it when enabled

// maxAgeMs lets a caller (the MCP endpoint) accept older cached data than
// the default TTL, so it only goes back to NSM when the cache is older than that.
function isFresh(cached, size, maxAgeMs = CACHE_TTL_MS) {
  return cached && Date.now() - cached.fetchedAt < maxAgeMs && cached.size >= size;
}

// A stable identity for a filing across two separate NSM responses - most
// items carry a real disclosure_id/_id, but the handful that don't (same
// fallback findReport() below and reportKey() in app.js use) still need to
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
  if (nsmCache.has(lei)) return nsmCache.get(lei);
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
  nsmCache.set(lei, entry);
  return entry;
}

async function writeCache(lei, items, size) {
  const kept = pruneOld(items);
  nsmCache.set(lei, { items: kept, size, fetchedAt: Date.now() });
  if (cacheStore.enabled) {
    try {
      await cacheStore.setCached(lei, kept, size);
    } catch (err) {
      console.error(`nsm_cache write failed for ${lei}:`, err.message || err);
    }
  }
}

async function fetchForLeiCached(lei, toIso, size, maxAgeMs, cutoff) {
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
    const delta = await fetchForLei(lei, toIso, catchUpSize(Date.now() - cached.fetchedAt));
    if (delta.error) {
      // The catch-up request failed, but what's already cached is still
      // usable (just slightly stale) - serving it beats failing this
      // company outright over what's meant to be an incremental refresh.
      return { lei, items: cached.items, cached: true };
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

  const result = await fetchForLei(lei, toIso, size, cutoff);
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

// Also shared by lib/sendDigest.js and lib/sendPush.js - both need to know
// whether one already-fetched report was published strictly after a given
// cutoff, tolerating a missing/unparseable publishedAt the same way.
function isPublishedAfter(report, since) {
  const published = report.publishedAt ? new Date(report.publishedAt) : null;
  return Boolean(published) && !Number.isNaN(published.getTime()) && published > since;
}

async function fetchReports({ leis, days, categories, keyword, maxDays, maxAgeMs } = {}) {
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

  const matchesCategory = (item) => typeof item.type === 'string' && categorySet.has(item.type.toLowerCase());
  // A keyword match surfaces a filing regardless of its category - the
  // whole point is finding e.g. every "delisting" mention even if it landed
  // under a report type you haven't selected - so this is OR'd with
  // matchesCategory below, not AND'd.
  const matchesKeyword = (item) => Boolean(keywordNorm) && (
    (typeof item.headline === 'string' && item.headline.toLowerCase().includes(keywordNorm)) ||
    (typeof item.type === 'string' && item.type.toLowerCase().includes(keywordNorm))
  );

  const allItems = results.flatMap((r) => r.items || []);
  const withinWindow = allItems.filter((item) => {
    const d = itemDate(item);
    return d && !Number.isNaN(d.getTime()) && d >= cutoff;
  });
  const reports = withinWindow.filter((item) => matchesCategory(item) || matchesKeyword(item)).map(normalise);

  const scannedItems = withinWindow.map((item) => ({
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
      categories: categoryList,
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

// Used by /api/notify to authoritatively re-derive a report's content
// server-side instead of trusting whatever the client's POST body claims
// (see lib/sendNotification.js) - refetches the real NSM items for `lei`
// and returns the one matching `id` (disclosure_id/_id), or, for the
// handful of items with no id, a title+publishedAt match (same fields
// reportKey() in app.js falls back to client-side). Returns null on no
// match, so the caller can only ever send an email built from a filing NSM
// actually returned - never attacker-authored text or an attacker-chosen
// attachment URL.
async function findReport({ lei, id, title, publishedAt }) {
  const [cleanLei] = parseLeis(lei);
  if (!cleanLei) return null;

  const toIso = toIsoNoMillis(new Date());
  const size = resultsPerCompany(MAX_WINDOW_DAYS);
  const result = await fetchForLeiCached(cleanLei, toIso, size, undefined, dateCutoff(MAX_WINDOW_DAYS));
  if (result.error) return null;

  const match = (result.items || []).find((item) => {
    const n = normalise(item);
    if (n.id) return id != null && String(n.id) === String(id);
    return id == null && title === n.title && publishedAt === n.publishedAt;
  });

  return match ? normalise(match) : null;
}

module.exports = {
  fetchReports,
  findReport,
  parseLeis,
  parseWindowDays,
  parseCategories,
  normaliseKeyword,
  daysSinceAsWindow,
  isPublishedAfter,
  LEI_RE,
  MAX_WINDOW_DAYS,
  // Exported for unit testing only (see test/fetchReports.test.js) - not
  // part of this module's real public surface.
  mergeItems,
  slimItem,
  pruneOld,
  itemKey,
  catchUpSize,
};
