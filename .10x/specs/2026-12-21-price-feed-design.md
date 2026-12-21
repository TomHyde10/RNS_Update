# Price feed (EODHD) — design

**Date:** 2026-12-21 · **Status:** Approved by user · **ADR:** 034

## Goal
Show London closing prices across the app while using as few EODHD API calls as possible: prices are fetched into
Postgres and every page and tool reads them from there.

## Tested first (scripts/eodhd-check.js, 2026-12-21)
365 of 367 watchlist tickers found on EODHD's LSE list. Missing: PAC (check the listing) and `JD.` (EODHD drops the
trailing dot). 361 quoted in GBX (pence); CPG and IHG in USD, BCG and MTLN in EUR, all in whole units, as EODHD labels them.

## Storage
`price_closes (code, date, close, volume, currency)`, primary key `(code, date)`, keyed by EODHD code (`MRCH`, `JD`,
`BT-A`), not LEI. Day move = close against the previous stored close. Daily closes kept; 5-year backfill.

## Fetching (EODHD docs checked 2026-12-21)
| When | Calls | What |
|---|---|---|
| After each FCA refresh (startup, 07:15, 13:15 weekdays) | 0 when up to date | Nothing if the last weekday's close is stored |
| Same, when behind | 100 per day (max 5 days) + 1 | `eod-bulk-last-day/LSE?date=` per missing weekday; `exchange-symbol-list/LSE` for currencies |
| Any watchlist code with no rows | 1 each | `eod/{code}.LSE?from=<5 years ago>` |
Whole-exchange bulk rows carry no previous close, so moves come from stored history. Bulk is not on the free plan.

## Display
- Sidebar: last close and day move per company.
- Company page: last close, move and date.
- Feed items: the reaction — close and move on the filing's trading day (published before 16:30 UK on that day,
  otherwise the next trading day).
- MCP `get_prices`: latest, or daily closes for a range; reads Postgres only.
- Background jobs panel: last price run, calls used, tickers EODHD lacks.

## Off / failure
No `EODHD_API_KEY` or no database: the feature is off and nothing shows. A failed run logs and shows in the panel;
the next refresh tries again. Tickers EODHD lacks are skipped and listed.

## Out of scope
Intraday prices, conversion to GBP, charts, discount to NAV, alerts.
