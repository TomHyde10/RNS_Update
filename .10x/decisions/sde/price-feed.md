# Price feed — what was built (ADR-034), 2026-12-21

- `lib/priceStore.js`: `price_closes (code, date, close, volume, currency)`; dates read as text so time zones can't
  shift them; latest, reactions (LATERAL join per (code, day) pair), closes for a range.
- `lib/prices.js`: EODHD client; `update()` fetches missing weekdays (whole-exchange, 100 calls each, newest 5),
  backfills codes with no rows (5 years, 1 call each, 4 at a time), symbol list (1 call) only when there is work.
  Up to date = 0 calls. Days already fetched by the process aren't fetched again (bank holidays).
- `lib/secretFiles.js`: secret-file loader moved out of server.js so scripts read the same keys; adds EODHD_API_KEY.
- `server.js`: update after each FCA refresh, not awaited; `GET /api/prices`; `price` on `/api/reports` items;
  `prices` in `/api/jobs`.
- `lib/mcpServer.js`: `get_prices`.
- `app.js` / `style.css`: sidebar close + move under the ticker; company header close, move and date; a move column
  on filing rows (close in the tooltip); Closing prices section in Background jobs.
- `scripts/eodhd-check.js`: coverage check, run on Northflank: 365/367 matched.

Tests: `test/prices.test.js` (ticker mapping, trading day, missing weekdays, update with a fake EODHD). Store SQL
checked against a local Postgres 16; UI checked in Chromium at 1280 and 390 px.

Known limits: a ticker matching
the wrong listing (one ETF match) still shows that listing's price, flagged in the panel.

## Amended 2026-12-21 (ADR-035)
- `price_splits` and `price_days` tables; `missingDays`, `bigMoves`, `markDays`; every move split-adjusted in SQL.
- `update()` fills every empty weekday of 5 years (bulk per day or per code, whichever is cheaper), backfills new
  codes' splits, checks splits on 20% moves; counts requests for the splash.
- `server.js`: the price step is awaited inside `refreshFilings`, codes read before the refresh so the splash never
  lifts between the two; `/api/refresh` reports the price step as `step: 'prices'`.
- Tests: fake store and EODHD covering first run, short gap (bulk), unpublished newest day, long gap (per code),
  split check. SQL re-checked on Postgres 16 (split day 680p -> 345p on 2-for-1 shows +1.47%).
- `price_codes` history log (code, history_from, fetched_at, row_count); backfill reads it. 2,000-call limit per
  run (`maxCalls`), stops cleanly and resumes next refresh. `/api/jobs` returns coverage; panel shows it.
  Tests: empty-history code fetched once; limit stops and resumes. SQL checked on Postgres 16.
- 2026-12-21 fix: live build log showed no statement build after the price feed deployed (last tried 19:01). The
  price step holds the splash and the startup builds, and EODHD requests had no timeout. Added a 30 s request
  timeout and a 5-minute limit per run (stops cleanly, resumes next refresh). Root cause on the server not yet
  confirmed from logs.
