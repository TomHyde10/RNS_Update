# SDE — mcp-add-company (ADR-025), 2026-12-21
- `lookupCompanies` puts an LEI in the register's LEI slot (verified live: name slot returns 0 hits for an LEI).
- MCP `find_company` (read-only) and `add_company` (write-gated; validates LEI, kind, ticker; LEI must be on the NSM).
- `watchlistStore.addCompany`: single INSERT … ON CONFLICT DO NOTHING; returns `{ company, added }`.
- Tests: `test/mcpCompanies.test.js` (fake NSM; DB round trip with TEST_DATABASE_URL). DB suites must run with
  `--test-concurrency=1` (mcpFigures' cleanup rewrites the watchlist).
