# SDE: five-year-feed (ADR-010)

**Date:** 2026-12-19
- `lib/fetchReports.js`: `MAX_WINDOW_DAYS` 1825; delta top-up with no new or changed
  items calls `touchCache` (memory + `cacheStore.touchCached`) instead of `writeCache`.
- `lib/cacheStore.js`: `touchCached(lei, size)` updates `size` and `fetched_at` only.
- `lib/buildFeed.js`: newest 200 items, sorted (input is per-LEI, not date-ordered).
- `app.js`/`index.html`: periods 180/365/730/1825, `periodLabel`, `historyDays()`,
  300-row batches with Show more (reset when trust/type/days/search/group change).
- Removed an orphaned due-dates comment in `server.js` and a stale README limitation.
- Tests: window cap and touch-only write (fake cache store), RSS cap, browser test
  for 5 years + Show more. 138 tests: 137 pass, 1 skipped.
