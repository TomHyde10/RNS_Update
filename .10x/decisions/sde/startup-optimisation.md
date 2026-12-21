# Startup optimisation (2026-12-21, ADR-036)

Audit findings 2-11, after the price feed stalled startup builds.

- `lib/db.js`: one shared pool; the seven stores import `{ enabled, getPool }` from it. Tests use `require('../lib/db').getPool()`.
- `server.js refreshFilings`: startup skips companies refreshed in the last hour; `updatePrices` is not awaited
  (`prices.update` marks itself running synchronously, so the splash doesn't lift between steps).
- `buildNight('startup')`: targets only = outdated statements + failures whose `builder_version` < current, for enabled
  companies. No planning; 02:30 plans. Startup still plans every company when `build_state.planned_at` is missing
  or over 24 h old (code review: a missed 02:30 would otherwise never be caught up).
- `buildLogStore.failedUrls(version)` / `buildAllEsef` passes `version`.
- `codesByLei` cached 60 s (promise cached; a failure isn't kept); cleared on PUT `/api/companies`.
- `app.js`: `exclude` sent on screen requests too; the routine toggle reloads; stale loads (kind or toggle changed) are
  dropped without touching `loading`. A `storage` listener follows the toggle changed in another tab (code review:
  that tab's stale load would otherwise leave it loading).
- Deleted: `scripts/eodhd-check.js`, the `nsm_cache` copy (`cacheStore.getLegacy`, `readStates`) and its test.
- New `test/priceStore.test.js` (TEST_DATABASE_URL): split day, holiday gap, weekend filing.

Tests: 210 pass without a database; 231 with a local Postgres 16. `test/mcpCompanies.test.js` is flaky in database
mode on the committed code too (passes alone; fails some full runs): not from this change.

## Follow-up (2026-12-21)
- A statement whose rebuild fails keeps its old row, so it stayed "outdated" and was rebuilt at every startup and 02:30. `rebuildTargets` (lib/backgroundJobs.js) now leaves out filings that already failed with the current builder (`failedUrls(version)`; `listLog` hides them because a row exists). Retry failed and Rebuild with vN still force them.
- Repeat-work pass: (1) a code the last price run found isn't on EODHD (PAC) no longer forces the symbol-list call
  every run (rechecked after a restart or when a gap needs the list anyway); (2) the extraction plan reads only saved
  filing links (`savedUrls`), not every statement's JSON, for each company each night; (3) a factor refresh asked for
  mid-calculation runs once after it instead of being dropped (no automated test for 3).
- Checked and fine: each built filing is saved before the next; the plan skips saved links and failures with the
  current builder; plans read the filing cache, not the NSM; one ESEF, price and refresh run at a time.
- Second repeat-work pass: exchange rates skip a code whose last weekday's rate is stored; factors recalculate only
  when a price run saved closes or rates, and once per night's builds; the full plan (every company) runs weekly,
  otherwise only companies with results filed since 2 days before the last plan (`build_state.checked_at`) or never
  planned (`unplannedLeis`), at startup and 02:30 alike (`backgroundJobs.planLeis`), replacing ADR-036's "full plan
  if over a day old"; the Background jobs panel re-reads the build log, outdated statements and coverage only when a
  run finishes, a filing builds or fails, the panel acts, or after 30 s.
- `.xbri` report packages (same zip inside) are read as ESEF: 27 watchlist companies' latest annual reports (26 filed
  in 2026, e.g. BAT 2025) had been logged as needs_claude and never built. `planLeis` also plans any company with a
  needs_claude filing the server can now read, so they build at the next startup or 02:30, not the weekly full plan.
