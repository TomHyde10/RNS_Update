# SRE — key-figures (ADR-012)
- Load: one FCA fetch per uncached document read; writes are single small transactions.
- Failure: database down → tools return errors, page hides the section; FCA down → `get_document` errors.
- `filing_figures` is not rebuildable from the FCA: include it in backups (README lists it).
