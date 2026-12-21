# Scheduled FCA refresh with splash (ADR-031), 2026-12-21

Built as designed in chat ("Looks correct - proceed"):
- lib/fetchReports.js: `refreshCompany`, `REFRESH_DAYS` (8y fixed); readers' default max age infinite.
- lib/backgroundJobs.js: `refreshAll` + `refreshStatus` replace `warmCache`/`warmStatus`.
- server.js: `refreshFilings` at startup and 07:15/13:15; startup ESEF build after it; `GET /api/refresh`;
  `/api/jobs.refresh`; `refresh=1` rule removed; new LEIs in PUT /api/companies refreshed at once.
- lib/mcpServer.js: 1-hour MCP max age removed; add_company refreshes the new company (`filings_fetched`).
- index.html/style.css/app.js: splash screen; ↻ button and refresh flag removed.
Deviation: depth is a fixed 8 years rather than "since April 2020" (a growing window forces full re-fetches).
Verified: suite 199 pass + splash browser test; live: cold refresh of 22 companies 5 s, warm restart 1 s,
splash shown then site loaded.

## Follow-up: "no healthy upstream" and a recurring splash (2026-12-21)
Most likely the container is killed (memory) during the first refresh, which re-fetches every company's full
8 years; each restart starts a new refresh, so the splash recurs. Not confirmed: no access to Northflank logs.
Changes: `fetchForLei` trims and drops excluded filings as each page arrives (it held raw ~29-field records
until the end); refresh concurrency 8 -> 4. Cold refresh of 29 companies incl. HSBC, Barclays, Shell with
Postgres: peak RSS 193 -> 144 MB, same time (~10 s).

## Follow-up: 93 companies failed on a refresh (2026-12-21)
Cause found locally: the FCA's search API answers 403 for a short while after many searches (a second or third
cold refresh of 160 real companies in a row triggered it; it cleared within a minute or two). The first refresh
after ADR-031 re-fetches every company's full history, so production hit it.
Fix: with `retry` (refresh only), a 403/429/5xx/network failure pauses all NSM requests (`nsmPausedUntil`) and
retries the page after 15 s, 30 s, 1 min, 2 min. Readers don't retry. A failed delta now counts as failed in
the refresh (cache untouched). `refreshStatus.last.errors` tallies reasons; the panel lists them.
Live: a third back-to-back run saw two 403s, both retried successfully; 1 failure left (a 404 for one LEI).
Not pushed: user asked to hold pushes to main.
