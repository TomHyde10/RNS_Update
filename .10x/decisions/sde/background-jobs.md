# SDE — background-jobs (ADR-026), 2026-12-21
- `lib/backgroundJobs.js`: `nextUkTime` (Europe/London via Intl, weekdays option), `scheduleAt`, `warmCache` (2 LEIs a
  request, in turn), `buildAllEsef` (one filing at a time, in-memory skip list of failures).
- `server.js`: `startBackgroundJobs()` on listen; `/api/reports` sets `maxAgeMs = Infinity` unless one LEI or
  `refresh=1`.
- `lib/mcpServer.js`: `buildEsef` shared by `build_statements` and the nightly job; `extractionPlan` exported.
- `app.js`: Refresh button and Retry send `refresh: '1'`; auto-refresh and normal loads don't.
- Tests: `test/backgroundJobs.test.js` (GMT/BST, weekends, clock change, batching, skip list); hardening test of the feed
  cache rule. 190 pass, 5 skipped; DB suites 13 pass.
- shortcut: failed ESEF filings are retried after each restart (in-memory skip list).
