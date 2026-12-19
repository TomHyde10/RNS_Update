# Architect — key-figures (ADR-012)
Components
- `lib/figures.js` (pure): core ids per kind, units, `validateFigures(input, company)`, `isFcaArtefactUrl(url)`,
  `htmlToText(html)`.
- `lib/figuresStore.js` (Postgres): `filing_figures` table; `saveFigures(row)` supersedes in a transaction;
  `listFigures({ leis, includeHistory })`.
- `lib/mcpServer.js`: `get_document`, `save_figures` (gated), `get_figures`; tools list filtered by the flag.
- `server.js`: `GET /api/figures?leis=`.
- `app.js`: history-page "Key figures" section, trend lines, CSV menu item.
Failure modes
- No database → tools return a clear error; page section hidden (`/api/figures` answers `enabled: false`).
- FCA fetch fails or non-HTML → tool error, nothing stored.
- Two saves race for one filing → partial unique index on current rows makes one fail; the tool reports it.
