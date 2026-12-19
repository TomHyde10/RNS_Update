# ADR-001: Serve MCP from the existing Node server, auth by path token

**Status:** Accepted (retrospective, written during discovery)
**Date:** 2026-12-19
**Feature:** mcp-endpoint
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants Claude (claude.ai connectors, Claude Code) to pull watchlist and
filing data. The app is a single persistent Node process on Northflank behind
optional HTTP Basic Auth (`APP_PASSWORD`). claude.ai custom connectors support
OAuth or no auth; they can't send Basic Auth or custom headers.

## Decision
- Hand-rolled, stateless Streamable HTTP MCP server in `lib/mcpServer.js`
  (JSON responses only, no SSE, no sessions), mounted in `server.js` at
  `/mcp/<MCP_TOKEN>` before the Basic Auth gate.
- Two read-only tools: `list_companies`, `search_reports` (wraps `fetchReports`).
- Off unless `MCP_TOKEN` is set; wrong token returns 404. Constant-time compare.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| `@modelcontextprotocol/sdk` | Spec-complete, maintained | Adds sdk + zod deps for ~60 lines of JSON-RPC | Not needed for 2 stateless tools |
| Separate MCP service | Isolated | Second deploy, duplicate config | Same data, same process is simpler |
| OAuth | No secret in URL | Auth server to build/run | Disproportionate for a single user |

## Consequences
### Positive
- Deploys wherever the app runs; no new dependencies.
### Negative
- Token is in the URL, so it can appear in hosting request logs.
- Not served by the Vercel `api/` functions.
### Risks
- MCP spec evolves; `SUPPORTED_VERSIONS` needs occasional updates. Mitigation: switch to the SDK if tools grow or the spec moves.

## Dependencies
- `lib/fetchReports.js`, `lib/watchlistStore.js`. Constrains: any write tools would need stronger auth (OAuth) first.
