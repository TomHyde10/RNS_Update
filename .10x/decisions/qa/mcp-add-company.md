# QA / Security — mcp-add-company (ADR-025), 2026-12-21
- npm test 182 pass, 0 fail, 5 skipped; DB suites serial 13 pass, 2 skipped.
- Security: add is write-gated like save_figures; input validated (LEI regex, kind enum, ticker rule); name comes from the
  FCA register, not the caller; insert-only, cannot delete or overwrite existing rows.
