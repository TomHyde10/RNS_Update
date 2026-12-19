# SDE: company-tickers (ADR-009)

**Date:** 2026-12-19

## Built
- `config/tickers.js`: default LSE ticker per LEI for the 24 live watchlist trusts,
  except JPMorgan Emerging Markets Dividend Income (549300OPJXU72JMCYU09), left
  blank until the user confirms which trust it is.
- `lib/ticker.js` `normaliseTicker`: upper case, `[A-Z0-9.]{1,12}`, else ''.
- `watchlist_companies.ticker` column; `PUT /api/companies` normalises it;
  `/api/watchlist` returns the default map as `tickers`.
- MCP: `list_companies` adds `ticker` (default when blank); `search_reports` takes
  `tickers`, resolved against the watchlist; unknown tickers throw before NSM.
- Page: ticker in watchlist, feed rows, history header, CSV; search and the Edit
  companies filter match it; Edit companies has a ticker field with the default
  as placeholder.

## Tests
`test/mcpServer.test.js`: list_companies ticker, unknown ticker, normaliseTicker.
`test/frontend.test.js`: default tickers shown, search, edit. 134 tests: 133 pass, 1 skipped.

## Notes
- Clearing a ticker that has a default shows the default again (no "no ticker" state).
- Defaults come from general knowledge, not a live source: user to spot-check.
