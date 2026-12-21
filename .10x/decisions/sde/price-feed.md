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

Known limits: raw closes, so a split day shows a wrong move; gaps longer than 5 weekdays stay empty; a ticker matching
the wrong listing (one ETF match) still shows that listing's price, flagged in the panel.
