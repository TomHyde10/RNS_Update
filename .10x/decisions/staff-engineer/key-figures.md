# Staff Engineer — key-figures (ADR-012)
- Follow the store pattern of `watchlistStore.js` (own pool, `ensureSchema`, error listener, `enabled`).
- Validation is pure and unit-tested; the store only persists already-valid rows.
- MCP errors are tool results (`isError`), as now. Writes check watchlist membership via the same `listCompanies()`.
- Front end: reuse `escapeHtml`, `toCsvField`, `downloadBlob`, the activity-chart SVG style; no new dependency.
- Store test runs only with `TEST_DATABASE_URL`, like `subscriptionStore.test.js`.
