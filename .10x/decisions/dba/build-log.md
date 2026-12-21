# DBA — build-log (ADR-029), 2026-12-21
- New table `build_log`, PK (lei, filing_url); created on first use. Rows per company are few (tens).
- Reads LEFT JOIN `reported_statements` on the same PK, so saved filings never show. No extra index needed at this size.
