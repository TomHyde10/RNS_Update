# CTO — index

## Principles [DISCOVERED]
- Zero-cost, zero-account data: FCA NSM (undocumented public search API) and (Bank of England curves until the Gilt Ladder was removed). No paid feeds, no API keys.
- Minimal dependencies: plain Node `http` server, no framework, no build step, vanilla JS frontend. Runtime deps: `pg`, `resend`, `web-push` only.
- Every feature optional by env var; app runs with none set.
- Single-user / small-team tool, not multi-tenant SaaS.

## Products
- [rns-update](rns-update.md) — core filings watchlist
- [notifications](notifications.md)
- [mcp-endpoint](mcp-endpoint.md)
- [gilt-ladder](gilt-ladder.md) — removed (ADR-005)
- 2026-12-19: [frontend-refresh](frontend-refresh.md)
- `operating-companies.md` — operating companies alongside trusts (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
