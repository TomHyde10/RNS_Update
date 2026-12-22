# Architect — ui-redesign (ADR-038), 2026-12-22
- New `lib/market.js` (pure: beta, returns, group averages), called with the factor table; `chart.js` in the frontend.
- New routes `/api/chart`, `/api/years`; `/api/factors` rows gain returns and beta. One additive column, `starred`.
- Order: index feed alone, then calculations, then routes, then all pages in one release.
- Failure: no index means no Indices page and no betas; everything else is unaffected.
