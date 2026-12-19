# EM — key-figures (ADR-012)
1. `lib/figures.js` + unit tests (validation, URL allow-list, HTML to text)
2. `lib/figuresStore.js` + store test against local Postgres
3. MCP tools (`get_document`, `save_figures` gated, `get_figures`) + tests
4. `GET /api/figures` + test
5. Page: history "Key figures" table, trend lines, CSV + browser test
6. README, notes, review, push, deploy; user sets `MCP_ALLOW_WRITES=1`; live check
Risk: the FCA fetch in `get_document` (mitigated: verified 200/text/html from the server network).
