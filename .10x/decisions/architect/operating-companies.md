# Architect: operating-companies (ADR-011)
- Data: `kind` on watchlist entries (Postgres column, default trust).
- Server: EXCLUDED_TYPES += takeover dealing forms; fetch continuation past 10k;
  `GET /api/lookup` (validated q, 10-min memory cache, 502 on register failure); MCP kind.
- Client: `state.kind`; KIND table {chips, routine}; feed loads current kind's LEIs only.
- Failure modes: lookup down → LEI paste still works; unknown kind → trust.
