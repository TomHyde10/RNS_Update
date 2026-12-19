# Handoff

**From:** SDE/QA/Security → DevOps/SRE · **Feature:** key-figures (ADR-012) · **Date:** 2026-12-19

Pushed to `main`: MCP `get_document`, `get_figures`, `save_figures` (needs `MCP_ALLOW_WRITES=1`), `filing_figures`
table, `/api/figures`, history-page Key figures table + trend lines, figures CSV, CSV formula guard.
Notes: `decisions/*/key-figures.md`; review `reviews/2026-12-19-key-figures-qa-security.md`.

Next
1. User: set `MCP_ALLOW_WRITES=1` on Northflank; refresh the connector in Claude.
2. Live: read one results announcement, save its figures, see them on the history page.
3. Parked user items unchanged (backups — now include `filing_figures`; `gilt_plans`; Murray International LEI).
