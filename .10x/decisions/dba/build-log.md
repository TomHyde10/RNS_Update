# DBA — build-log (ADR-029), 2026-12-21
- New table `build_log`, PK (lei, filing_url); created on first use. Rows per company are few (tens).
- Reads LEFT JOIN `reported_statements` on the same PK, so saved filings never show. No extra index needed at this size.
- ADR-030: `reported_statements.builder_version INTEGER` (ADD COLUMN IF NOT EXISTS; ESEF rows backfilled to 1) and
  `build_log.builder_version INTEGER`. Both nullable; no index (outdated() scans a small table).
