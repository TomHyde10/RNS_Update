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
