# QA — as-written-statements (ADR-024), 2026-12-21

- `npm test`: 183 tests, 179 pass, 0 fail, 4 skipped (DB suites skip without TEST_DATABASE_URL).
- DB suites against local Postgres 16 (statementsStore, figuresStore, mcpFigures): 10 pass, 1 skipped.
- Fixtures: `tesco-2025-esef.json.gz` (table layout), `tesco-2023-esef-pages.json.gz` (converted-PDF layout), both cut
  from real NSM filings.
- Live builds, no warnings, all totals add up: Tesco 2022, 2023, 2024, 2025, 2026; Shell 2025; Unilever 2025.
  Checked by eye: labels, printed signs, before/after adjusting columns, opening = prior closing cash.
- Live plan for Tesco: 13 filings (7 annual 2020–2026, 6 half-years), no duplicates; 5 server_can_build, 8 claude_must_read.
- Not tested: Claude's `save_statements` path end to end against the live server (needs deploy).
