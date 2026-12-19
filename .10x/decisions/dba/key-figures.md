# DBA — key-figures (ADR-012)
- `filing_figures`: serial id, lei, filing_url, period_end DATE, period_type, figures JSONB, extras JSONB,
  saved_at, superseded_at. `CREATE TABLE/INDEX IF NOT EXISTS` at first use.
- Indexes: (lei, period_end) for reads; partial unique (lei, filing_url) WHERE superseded_at IS NULL, so only one
  current row per filing; a racing second save fails and is reported to Claude.
- Append-only; growth is a few rows per filing saved. Add to backups (README updated). Rollback: older code ignores
  the table.
- Verified against local Postgres 16 (`test/figuresStore.test.js`, `test/mcpFigures.test.js` with TEST_DATABASE_URL).
