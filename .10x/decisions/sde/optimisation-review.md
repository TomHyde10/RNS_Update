# Optimisation review fixes (2026-12-21, ADR-032)

All nine findings from the 2026-12-21 deep optimisation audit, as the user chose them.

| # | Finding | What changed |
|---|---|---|
| 1, 7 | Memory cache can't hold 300 companies; a new filing rewrote a whole JSON array | `nsm_filings` (one row per filing) + `nsm_refresh` (size, fetched_at). Readers: one state query + one windowed filings query. Memory LRU deleted. Refresh delta upserts only new/changed rows. Old `nsm_cache` copied across per company on first read, then left for the user to drop. |
| 2 | One slow company held the splash for minutes | Retry only on 403/429; timeouts and 5xx fail that company at once |
| 3 | Push and "as they occur" digests polled every minute | Run once after each refresh; fixed 5-minute timer for daily/monthly digests. `computePollIntervalMinutes` and the 5 reschedule calls deleted |
| 4 | Dead TTL code | `NSM_CACHE_TTL_MINUTES`, `maxAgeMs`, `isFresh`, `mergeItems`, `pruneOld` deleted |
| 5 | Browser auto-refresh did nothing useful | Menu setting, timer and in-tab notifications deleted (web push stays) |
| 6 | Company lookup skipped the FCA request cap | Runs in an NSM slot and waits out a throttle pause |
| 8 | Change check stringified every cached filing | Gone: Postgres skips unchanged rows (`IS DISTINCT FROM`) |
| 9 | Stale ADR-026 comment in server.js | Points at ADR-031/032 |

## Deviations
- A company never cached is fetched for its whole 8 years when a reader first asks (it used to be the
  reader's window only). Companies are fetched at once when added, so this is rare.
- Without Postgres, `lib/cacheStore.js` keeps the same rows in a Map (one storage API, two backends).
- Filings published more than 8 years ago but uploaded later (NSM back-filing in April 2020) are no longer
  kept: the 8-year cut is by publication date now, like the feed's window. No window reaches them.

## Verified
- `npm test`: 187 pass, 0 fail, 7 skipped. DB suites: 19 pass, 2 skipped (new `test/nsmStore.test.js`:
  copy from the old table, unchanged rows not rewritten (xmin), 8-year cut).
- Live, local Postgres, 21 real companies: the old build filled `nsm_cache` (22,396 filings, already past
  the old 20,000 cap); the new build copied it in 2 s (cold fetch: 8 s), 0 failed; a second refresh rewrote
  no rows; feed for 21 companies: 7 days 7 ms, 5 years 104 ms; RSS 117 MB.

## Review fixes (same day)
- Digest timer rescheduled only after a run finishes (no overlapping runs, no double sends).
- Readers and company searches no longer wait out the refresh's throttle pause.
- Postgres outage: readers fall back to fetching their window from the FCA, nothing saved.

## Tech debt / follow-ups
- After the deploy is confirmed, the user runs `DROP TABLE IF EXISTS nsm_cache;` in the Northflank shell.
- Rollback to the previous build reads `nsm_cache` frozen at the deploy (stale, not empty).
