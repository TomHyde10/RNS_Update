# DBA: company-tickers (ADR-009)

- `ALTER TABLE watchlist_companies ADD COLUMN IF NOT EXISTS ticker TEXT NOT NULL DEFAULT ''`,
  run from `ensureSchema()` on first use after deploy. Metadata-only change in
  Postgres 11+ (constant default), no table rewrite, safe on the live table.
- No index: 24 rows, ticker lookups happen in memory.
- Rollback: old code ignores the column; it can stay.
