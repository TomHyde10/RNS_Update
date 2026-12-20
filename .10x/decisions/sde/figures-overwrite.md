# SDE — figures-overwrite (ADR-015)
- `lib/figuresStore.js`: save = DELETE (lei, filing_url) + INSERT in one transaction; `replaced` = a row was deleted.
  Schema setup deletes rows superseded under ADR-012 (idempotent). `superseded_at` no longer returned.
- `lib/mcpServer.js`: `include_history` removed from `get_figures`; save description says it overwrites.
- Tests: store test checks the old row is gone; MCP test no longer reads history. DB suites pass against Postgres 16;
  a pre-seeded superseded row was purged at startup. npm test 164 (161 pass, 3 skipped).
