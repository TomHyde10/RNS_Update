# SDE: factor-history (ADR-046)
- `lib/halfYear.js` (reader), `lib/factorHistory.js` (tables, reading job, months), `trailing()`, `gather()` and dated
  `compute()` in `lib/factors.js`, `/api/factor-history`, monthly mode in `chart.js`, `renderHistory` in `app.js`.
- GBP/USD and GBP/EUR now go back 5 years (2 calls, once). Sector medians moved from the page to the server.
- Checked on 78 real half-year reports: 64 read; where they print the full year, 29 of 30 revenues and 28 of 29 operating
  profits matched the tagged annual report. Not run against the live database.
- Raise READER_VERSION after changing the reader, HISTORY_VERSION after changing the calculation.
- Future: de-listed companies (user, 2026-12-22). Not built: history in MCP get_factors.
- Review fixes (2026-12-22): continuing EPS never replaced by total; `as_of.annual_metrics` names what is still annual;
  corrected half-years used from their filing date; history reruns on new results filings and drops months over 5 years old.
