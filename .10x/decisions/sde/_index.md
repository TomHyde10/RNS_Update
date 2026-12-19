# SDE — index

## Built so far [DISCOVERED unless dated]
- rns-update: watchlist (LEI-based), search settings, report list with NEW badges, filter/sort, CSV export, per-company history, filing calendar with estimated due dates, sector groups and saved views, encrypted share links, theme toggle, debug panel.
- notifications: Send Notification email, automatic digests, Web Push, RSS, .ics.
- gilt-ladder: removed 2026-12-19 (ADR-005).
- 2026-12-19: MCP endpoint (ADR-001), MCP 1-hour cache (ADR-002), NSM paging + 5-year MCP window + NAV exclusion (ADR-003). See [mcp-endpoint](mcp-endpoint.md).
- 2026-12-19: removed Render/Vercel deployment files (ADR-004). See [rns-update](rns-update.md).
- 2026-12-19: removed the Gilt Ladder (ADR-005). See [rns-update](rns-update.md).

## Tech debt
- README "Known limitations" outdated after paging.
- `scripts/phase0-check-headlines.js` targets NAV data now excluded.
