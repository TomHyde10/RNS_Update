# ADR-002: MCP requests reuse cached NSM data for up to an hour

**Status:** Accepted (retrospective, written during discovery)
**Date:** 2026-12-19
**Feature:** mcp-endpoint
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The web app's NSM cache TTL is 10 minutes (`NSM_CACHE_TTL_MINUTES`). The user
wanted MCP requests to call NSM only if a company wasn't fetched in the last hour.

## Decision
Optional `maxAgeMs` threaded `fetchReports` → `fetchForLeiCached` → `isFresh`.
MCP passes 1 hour; every other caller keeps the default TTL. Per company, shared cache.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Set `NSM_CACHE_TTL_MINUTES=60` | No code | Web app data goes stale too | User asked for MCP only |
| Separate MCP cache | Independent | Duplicate storage, two sources of truth | No benefit |

## Consequences
### Positive
- Fewer NSM calls from Claude; existing delta-fetch still applies on refresh.
### Negative
- Claude may see data up to an hour old (stated in the tool description).
### Risks
- Without `DATABASE_URL` the cache is in memory and lost on restart (first call refetches).

## Dependencies
- Cache design in `lib/fetchReports.js` / `lib/cacheStore.js`.
