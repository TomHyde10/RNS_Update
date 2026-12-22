# DevOps — index

- Production: Northflank combined service, the only deployment (user-confirmed 2026-12-19, ADR-004). Build from GitHub `main` (buildpack or `Dockerfile`, node:22-alpine since ADR-019 (pdfjs-dist needs Node >= 22.13)), `npm start`. Domain rns.tomhyde.co.uk.
- Config: env vars or Northflank secret files at `/etc/secrets/<NAME>` (absolute mount path required).
- Branches: `main` is the working and default branch (verified 2026-12-19). Northflank build branch not verified from here; it should be `main`.
- Render blueprint, Vercel `api/` functions and `middleware.js` removed 2026-12-19 (ADR-004); recoverable from git history.
- **No CI, by decision** (user, 2026-12-19): tests run locally with `npm test` before pushing. Don't propose CI again unless asked.
- Deploy is Northflank's build-on-push; no staging; rollback = redeploy the previous commit in Northflank.
- Deploy note (2026-12-19 review fixes): no new env vars. Optional `APP_URL` (e.g. `https://rns.tomhyde.co.uk`) makes RSS links exact; without it they follow `X-Forwarded-Proto`. First page load after deploy reads the cache from Postgres once.

- `frontend-refresh.md` — feed + watchlist redesign (ADR-008), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
- [ui-redesign](ui-redesign.md) — one release, rollback (ADR-038)
