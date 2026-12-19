# mcp-endpoint — Architect
- `lib/mcpServer.js`: stateless JSON-RPC over POST; `initialize`, `ping`, `tools/list`, `tools/call`; notifications → 202; GET/DELETE → 405.
- Tools: `list_companies` (DB watchlist else config), `search_reports` (fetchReports, 1-hour cache, ≤1825 days, `all_types`).
- Route checked before Basic Auth in `server.js`. See ADR-001/002/003.
