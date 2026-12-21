# Sectors and factors (ADR-037)

- Data: `watchlist_companies.sector`; `config/sectors.js` fallback; `price_closes` gains `GBPUSD.FOREX`, `GBPEUR.FOREX`.
- Builder v3: `per_share` on per-share statement lines.
- `lib/factors.js` (pure): metrics from annual ESEF statements + closes + splits + FX; ranks per sector.
- Server: latest factor table in memory; recomputed after prices and ESEF runs; `GET /api/factors`.
- UI: Screen view, company page Factors box, sidebar group-by-sector. MCP: `get_factors`.
- Failure: factor errors are logged and never block refresh, builds or pages; the last good table is served.
