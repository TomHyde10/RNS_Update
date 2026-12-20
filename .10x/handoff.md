# Handoff

**Feature:** key-figures (ADR-012) · **Date:** 2026-12-20 · **State:** live and verified

Claude reads filings (`get_document`), saves figures (`save_figures`, on via the `MCP_ALLOW_WRITES` secret file), and
reads them back (`get_figures`, which also reports `saving_enabled`). History page shows a Key figures table; Menu
has a figures CSV. Back up `filing_figures` (not rebuildable).

Open user items: Northflank backup schedules + test restore (now incl. `filing_figures`); `gilt_plans` drop;
Murray International LEI.
