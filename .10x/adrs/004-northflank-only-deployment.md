# ADR-004: Northflank is the only deployment target

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** rns-update
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The repo carried three deployment paths: the persistent server (Northflank),
a Render blueprint (`render.yaml`), and Vercel serverless functions (`api/*.js`)
with Edge Basic Auth (`middleware.js`). The user confirmed Northflank is the only
deployment. The Vercel path covered only 5 of ~25 routes (no digests, push,
due dates, shared watchlist, MCP, Gilt Ladder), so every new feature either
skipped it or had to be written twice.

## Decision
Remove `render.yaml`, `api/`, and `middleware.js`. `server.js` on Northflank is the
only supported runtime. Keep the `Dockerfile` (Northflank build fallback) and the
secret-file loading in `server.js`. Update README, `.env.example` and code comments
to match.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Keep files, mark unsupported | No deletion | Dead code keeps misleading readers and docs | Nobody deploys them |
| Keep Render only | Free-tier fallback | Untested, drifts from Northflank config | User doesn't use it |

## Consequences
### Positive
- One runtime to reason about; Basic Auth logic exists once (`lib/basicAuth.js`).
### Negative
- Redeploying to Vercel or Render later would mean restoring these files from git history.
### Risks
- None for production: nothing imports these files. Recoverable from git (last commit containing them is this ADR's parent).

## Dependencies
- Supersedes the multi-platform statements in `decisions/devops/_index.md`.
