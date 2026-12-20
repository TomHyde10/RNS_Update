# DBA — figures-overwrite (ADR-015)
- One-off `DELETE FROM filing_figures WHERE superseded_at IS NOT NULL` runs in `ensureSchema()` (idempotent; after the
  first run it deletes nothing). Destroys old values by design (user request). Column and partial index kept.
