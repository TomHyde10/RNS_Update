# SDE — trust-figure-sections (ADR-014)
- `lib/figures.js`: 7 trust ids added. `lib/mcpServer.js`: description explains each new id.
- `app.js`: `FIGURE_GROUPS.trust` rewritten; group entries may be `{ calc }` rows (dividend_cover,
  revenue_reserve_cover) computed by `calcFigure()`; calculated cells styled `.figures-calc`, formatted "1.22x".
- Tests: figures.test.js (new ids), frontend.test.js (sections + calc).
