# SDE — key-figures (ADR-012)

**Date:** 2026-12-19

## Built
- `lib/figures.js`: core ids per kind, units, `validateFigures`, `isFcaArtefactUrl`, `htmlToText`/`title`,
  `fetchDocument` (FCA artefacts only, `redirect: 'manual'`, 20 s timeout, 5 MB / 200k-char caps, PDF refused,
  10-minute cache of 200 entries).
- `lib/figuresStore.js`: `filing_figures` (append-only), `saveFigures` supersedes in a transaction, `listFigures`.
- `lib/mcpServer.js`: `get_document`, `get_figures`, `save_figures` (listed and callable only with
  `MCP_ALLOW_WRITES=1`; checks watchlist membership incl. paused entries, then validates, then needs the database).
- `server.js`: `GET /api/figures?leis=` (≤200 LEIs, behind login; `enabled:false` without a database).
- Page: history "Key figures" table (period columns newest left, value links to filing), SVG trend lines (period
  amounts only join the same period type; extras treated as point-in-time), Menu → Download key figures (CSV)
  shown only when the database is on.
- `toCsvField` now prefixes text starting `= + - @ tab CR` with `'` (formula injection); applies to the existing
  filings CSV too.

## Deviations
- Extras are drawn as point-in-time trend lines; a period amount given as an extra may zig-zag across period types.
- The CSV menu item's visibility comes from one `/api/figures` call at start-up (or the first history load).

## Debt
- PDF conversion not built (spec out of scope).
- Go-live fix: `save_figures` didn't appear after deploy. `MCP_ALLOW_WRITES` wasn't in server.js's secret-file list
  (the way `MCP_TOKEN` is supplied) and only the exact value `1` counted. Now read from `/etc/secrets` too, accepts
  1/true/yes/on, and the startup log prints "MCP figure saving: on|off".
