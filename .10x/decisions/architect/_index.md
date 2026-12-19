# Architect — index

## System shape [DISCOVERED]
- Monolith: one Node process (`server.js`) serves static files, ~25 `/api/*` routes, `/mcp/<token>`, and mounts `gilt-ladder/router.js` at `/gilt-ladder/`.
- In-process schedulers (setTimeout/setInterval): email digests, Web Push checks, daily gilt plan re-costing. Only run on the persistent server.
- Optional Postgres; each store module creates its own table at first use (`CREATE TABLE IF NOT EXISTS` + `ALTER TABLE ... IF NOT EXISTS`).
- Secondary Vercel path: `api/*.js` serverless functions + `middleware.js` (Edge Basic Auth). Covers only reports, feed, notify, view, watchlist.

## Features
- [rns-update](rns-update.md) · [notifications](notifications.md) · [mcp-endpoint](mcp-endpoint.md) · [gilt-ladder](gilt-ladder.md)

## ADRs
- 001 MCP endpoint in-process · 002 MCP cache max age · 003 NSM paging + NAV exclusion
