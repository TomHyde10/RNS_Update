# DevOps — index

- Production: Northflank combined service, the only deployment (user-confirmed 2026-12-19, ADR-004). Build from GitHub `main` (buildpack or `Dockerfile`, node:18-alpine), `npm start`. Domain rns.tomhyde.co.uk.
- Config: env vars or Northflank secret files at `/etc/secrets/<NAME>` (absolute mount path required).
- Branches: `main` is the working and default branch (verified 2026-12-19). Northflank build branch not verified from here; it should be `main`.
- Render blueprint, Vercel `api/` functions and `middleware.js` removed 2026-12-19 (ADR-004); recoverable from git history.
- No CI/CD pipeline beyond Northflank's build-on-push; no staging; rollback = redeploy previous commit in Northflank. [DISCOVERED]
