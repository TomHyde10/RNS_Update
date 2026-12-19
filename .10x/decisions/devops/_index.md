# DevOps — index [DISCOVERED]

- Production: Northflank combined service, build from GitHub (buildpack or `Dockerfile`, node:18-alpine), `npm start`. Domain rns.tomhyde.co.uk.
- Config: env vars or Northflank secret files at `/etc/secrets/<NAME>` (absolute mount path required).
- Branches: `main` is the working branch; GitHub default is still `claude/compact-mode-9eihjg` (to change in repo settings).
- Also present: `render.yaml` (Render blueprint with Postgres), Vercel `api/` + `middleware.js`. Likely unused.
- No CI/CD pipeline beyond Northflank's build-on-push; no staging; rollback = redeploy previous commit in Northflank.
