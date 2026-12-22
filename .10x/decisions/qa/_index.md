# QA — index [DISCOVERED]

- `npm test` runs `test/*.test.js` with `node:test` (gilt-ladder suite removed with ADR-005).
- RNS suite at 2026-12-19 (after review fixes): 142 tests, 141 pass, 1 skipped (Postgres store test needs `TEST_DATABASE_URL`).
- Network is mocked; no live NSM calls in tests. No frontend tests.
- No CI: tests run only when someone runs them.
- 2026-12-19 review: both reproduced crashes (non-JSON NSM response; malformed `%`) and the pg-pool crash are fixed; the first two have regression tests in `test/hardening.test.js`. The pg-pool fix was verified by hand against a local Postgres 16 (no automated test: it needs a real database).

- `frontend-refresh.md` — feed + watchlist redesign (ADR-008), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-tabs.md` — Filings | Key figures tabs (ADR-013), 2026-12-20
- `trust-figure-sections.md` — analyst sections, calculated cover (ADR-014), 2026-12-20
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
- `ticker-sidebar` — ticker-only sidebar, feed fills width (ADR-017), 2026-12-20
- `as-written-statements.md` — statements as printed, ESEF builder + Claude (ADR-024), 2026-12-21
- `mcp-add-company.md` — find/add watchlist companies over MCP (ADR-025), 2026-12-21
- [ui-redesign](ui-redesign.md) — 26 browser tests, phone and dark checks (ADR-038)
- [data-integrity](data-integrity.md) — gap SQL, refill, browser (ADR-040)
- [eu-filings](eu-filings.md) — French and Dutch filings (ADR-041), 2026-12-22
