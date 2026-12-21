# Review fixes: statement builds and watchlist saves (2026-12-21)

From `/code-review high` over the session's code. Six findings fixed:

1. **One ESEF build at a time.** `mcpServer.buildEsef` goes through a one-slot promise queue, so Claude's
   `build_statements` and the background runs never hold two builds at once. (Lock moved into `readEsef` in esef-memory.md, which also covers get_document.)
2. **Page saves no longer delete MCP-added companies.** `PUT /api/companies` takes `removed` (LEIs the page
   removed since its last save); `watchlistStore.saveCompanies(companies, removed)` upserts and deletes only those.
   No `removed` keeps the old full replace.
3. **Rebuild builds outdated rows directly** from `(lei, filing_url)` (`buildAllEsef({ targets })`), not via the
   plan, so rows the plan no longer picks, or of paused companies, are rebuilt too. Old-version failures are included.
4. **Retry failed** builds every failed row directly and clears only the URLs it is about to build
   (`clearFailed({ urls })`), inside the run.
5. **Retry/Rebuild race.** The route reads first, then checks `esefStatus.running` and starts the run in the same
   tick; `buildAllEsef` claims the run before its first await and clears failures in its `before` hook.
6. **Panel link** uses `safeHref`.

`rebuild` option and `clearFailed({ olderThan })` removed. Tests: backgroundJobs (targets, same-tick claim),
buildLogStore (clear by URL), new esefLock and watchlistSave (DB) tests.
