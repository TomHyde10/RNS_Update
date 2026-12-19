# QA — key-figures (ADR-012)
- Unit (`figures.test.js`): URL allow-list (scheme, lookalike host, query trick, port, credentials, path, `..`),
  HTML to text incl. a real FCA page fixture, validation per kind, units, dates (invalid and future), period types,
  extras cap/duplicates/name length, empty save.
- MCP (`mcpFigures.test.js`): get_document text + `redirect: 'manual'`; refuses other hosts, redirects, PDFs by
  extension and by content type; never fetched another host; save_figures hidden/refused without the switch;
  watchlist + validation errors; no-database errors; with TEST_DATABASE_URL: save, replace, read back, history.
- Store (`figuresStore.test.js`, Postgres): supersede keeps old row, ordering, empty input.
- Server: `/api/figures` disabled answer and login gate (`hardening.test.js`); MCP tool list (`mcpServer.test.js`).
- Browser: table rows/order, value text and links, trend lines, CSV header/rows, formula quoting, negative numbers
  kept, section hidden when none saved.
- `npm test`: 162 tests, 159 pass, 3 skipped (DB-only); with TEST_DATABASE_URL the DB suites pass too.
- Not covered: a real Claude round trip (needs the deploy and `MCP_ALLOW_WRITES=1`).
