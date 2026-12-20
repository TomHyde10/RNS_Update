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
- Go-live fix 2: with writes on, `save_figures` still didn't reach claude.ai or this session (both go through
  Anthropic's connector service), while the other new tools did. It was the only tool with non-ASCII text (£ €),
  a nested open-ended object schema and extra annotations. Rewritten plain: ASCII only, `figures` as a list of
  `{ id, value, unit }`, units as codes (pct, p, c, GBP, USD, EUR, GBPm, USDm, EURm) mapped to the stored symbols;
  only `readOnlyHint: false`. The object form is still accepted. Unconfirmed which trait was rejected.
- Diagnosis (2026-12-20): live `get_figures` returns `saving_enabled: false`, so the process serving
  rns.tomhyde.co.uk/mcp doesn't see `MCP_ALLOW_WRITES`; the "on" startup line the user saw came from another
  process. The ASCII rewrite (fix 2) was not the cause, but is kept. Action is on Northflank, not in code.
- Root cause (2026-12-20): the Northflank secret file `/etc/secrets/MCP_ALLOW_WRITES` contained `MCP_ALLOW_WRITES=1`;
  the whole content is the value, so it read as "MCP_ALLOW_WRITES=1" and saving stayed off. The secret-file loader
  now drops a leading `NAME=`; verified locally with that exact file content ("MCP figure saving: on").
- Verified live 2026-12-20: 4 Merchants periods saved through Claude, shown on the history page. Observed: extra
  names drift between saves ("Average discount over period" vs "... over year"), so they render as separate rows.
