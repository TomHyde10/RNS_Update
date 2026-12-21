# ADR-032: One Postgres row per filing; readers query a date window; alerts run after each refresh

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** optimisation-review
**Author:** 10x-Team (Architect + Staff Engineer)
**Supersedes:** the per-company JSON cache of ADR-006 and the memory LRU (b8173c0); the 1-minute push poll

## Context
The deep optimisation audit (2026-12-21) found that at about 300 companies the memory cache (an LRU capped at
20,000 filings) can't hold 8 years of the watchlist. A feed, push check or digest then reads every company's
whole JSON array back from Postgres, one query per company, and parses years of filings to show a week. A new
filing also rewrites the company's whole array. The user chose to fix both (audit findings 1 and 7). Since
ADR-031 the cache only changes at a refresh, but push and "as they occur" digests still poll every minute
(finding 3).

## Decision
- `nsm_filings (lei, key, filed_at, item)`, primary key `(lei, key)`, index `(lei, filed_at)`. `key` is
  `itemKey()`; `filed_at` is the date the feed filters on (publication, else document, else submitted date).
  `nsm_refresh (lei, size, fetched_at)` records how deep and how recently each company was fetched.
- Readers ask for the companies' state in one query, then their filings inside the window in one query
  (`lei = ANY($1) AND filed_at >= $2`). No memory cache when Postgres is set; Postgres's own buffer cache
  serves repeats. With no `DATABASE_URL`, `lib/cacheStore.js` keeps the same shape in a Map.
- A refresh delta upserts only the new filings; unchanged rows aren't rewritten
  (`WHERE item IS DISTINCT FROM EXCLUDED.item`). A full fetch replaces the company's rows in one transaction.
  Rows older than 8 years are deleted on each write.
- The old `nsm_cache` table is read once per company (the first time it has no `nsm_refresh` row) and copied
  across, so the deploy doesn't re-fetch 8 years of filings from the FCA. The old table is left in place: the
  user drops it after the deploy is confirmed, like `gilt_plans`.
- If Postgres can't be read, a reader fetches its window straight from the FCA (as before ADR-032) and saves
  nothing, so an outage slows the site instead of breaking it.
- Readers never expire the cache (the NSM_CACHE_TTL_MINUTES and maxAgeMs overrides are deleted, finding 4). A
  company with no cached state is fetched (its whole 8 years) when first asked for.
- Push and "as they occur" digests run once at the end of each refresh. A 5-minute timer, rescheduled only
  once a run has finished (so runs never overlap), sends the daily and monthly digests.
- Readers and company searches don't wait out the refresh's FCA throttle pause; only the refresh does.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Raise the LRU cap after measuring | One-line change | Memory grows with the watchlist; still parses 8 years to show a week; every new filing still rewrites a whole array | Doesn't fix 7, and only moves 1's limit |
| Batch the per-company reads into one query, keep the JSON rows | Small change | Still parses all 8 years per request | Half a fix |
| Migrate `nsm_cache` in SQL at startup | No per-company step | A bad date string aborts the cast and the whole migration | Per-company copy in JS treats bad dates as unknown |

## Consequences
### Positive
- A week's feed for 300 companies reads a week of rows, not 8 years. Node memory no longer grows with the
  watchlist. A new filing writes one row.
- About 1,400 needless push and digest sweeps a day are gone.
### Negative
- Two code paths for storage (Postgres and the Map); both sit behind the same five `cacheStore` functions.
- A rollback to the previous build reads the old `nsm_cache`, frozen at the deploy: it is stale until its next
  refresh, not empty.
### Risks
- The first request per company after the deploy copies its old row across (one read, one write). Mitigated:
  the startup refresh does this for every company before the splash lifts.

## Dependencies
- ADR-031 (scheduled refresh) is unchanged: readers are cache-only, refreshes run at startup, 07:15 and 13:15.
