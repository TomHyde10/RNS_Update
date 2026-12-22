# Architect — index

## System shape [DISCOVERED]
- Monolith: one Node process (`server.js`) serves static files, ~25 `/api/*` routes and `/mcp/<token>`.
- In-process scheduler (self-rescheduling setTimeout): email digests and Web Push checks.
- Optional Postgres; each store module creates its own table at first use (`CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... IF NOT EXISTS`).

## Features
- [rns-update](rns-update.md) · [notifications](notifications.md) · [mcp-endpoint](mcp-endpoint.md) · [gilt-ladder](gilt-ladder.md) (removed)

## ADRs
- 001 MCP endpoint in-process · 002 MCP cache max age · 003 NSM paging + NAV exclusion · 004 Northflank-only deployment · 005 remove Gilt Ladder · 006 in-memory trimmed cache
- 2026-12-19: [mcp-auth](mcp-auth.md) — MCP token moves to a header, Anthropic IP allowlist (ADR-007).
- 2026-12-19: [frontend-refresh](frontend-refresh.md) (ADR-008)
- `operating-companies.md` — operating companies alongside trusts (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-tabs.md` — Filings | Key figures tabs on the history page (ADR-013), 2026-12-20
- `trust-figure-sections.md` — analyst sections, wider core set, calculated cover (ADR-014), 2026-12-20
- `figures-overwrite` — ADR-015 supersedes ADR-012 'keep old' rule, 2026-12-20
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
- `ticker-sidebar` — ticker-only sidebar, feed fills width (ADR-017), 2026-12-20
- `as-written-statements.md` — statements as written, step 1 (ADR-024), 2026-12-21
- [price-feed](price-feed.md) — EODHD closing prices in Postgres (ADR-034), 2026-12-21
- [sectors-factors](sectors-factors.md) — GICS sectors, value/growth/momentum computed in-app (ADR-037), 2026-12-21
- [ui-redesign](ui-redesign.md) — company-centred pages, FTSE All-Share beta (ADR-038), 2026-12-22
- [data-integrity](data-integrity.md) — reuses the refresh and price run (ADR-040)
- [eu-filings](eu-filings.md) — French and Dutch filings, ADR-041, 2026-12-22
- 046 factor history and half-year reports
