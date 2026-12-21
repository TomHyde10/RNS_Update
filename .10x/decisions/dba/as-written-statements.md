# DBA — as-written-statements (ADR-024), 2026-12-21

- New table `reported_statements` (lei, filing_url PK, period_end, period_type, source, currency, scale BIGINT,
  statements JSONB, warnings JSONB, saved_at). Upsert on filing_url.
- `ensureSchema` drops `filing_statements` and `adjustment_rules` (already emptied by the user 2026-12-21; nothing lost).
- No index beyond the PK: reads are by lei for one company (tens of rows).
