# Staff Engineer — index

## Conventions [DISCOVERED]
- CommonJS, no transpile, no framework, no linter config. Node ≥18 (`fetch` built in).
- Comments explain *why* at length; README is the primary design doc and is kept in sync with code.
- Each optional feature gated on its env var, degrading to "unavailable" rather than erroring.
- Every secret readable from env var or a file under `SECRET_FILE_DIR` (default `/etc/secrets`) — list in `server.js`.
- POST routes require `Content-Type: application/json` (CSRF defence for Basic Auth).
- Store modules duplicate small helpers (e.g. `sslOptions`) deliberately rather than share.
- Tests: `node:test` + `assert/strict`; module fakes injected via `require.cache`; network mocked via `global.fetch`.
- Known shortcuts are marked `// shortcut: <limit>, <when to upgrade>`.
- 2026-12-19: [frontend-refresh](frontend-refresh.md) (ADR-008)
- `operating-companies.md` — operating companies alongside trusts (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-tabs.md` — Filings | Key figures tabs (ADR-013), 2026-12-20
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
