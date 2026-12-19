# Project status

**Phase:** Implementation — fixing all 13 review findings (ADR-006, plan in decisions/senior-engineer/perf-security-pass.md)
**Last updated:** 2026-12-19

All decisions under `decisions/` are tagged `[DISCOVERED]`: reverse-engineered
from the code, README and git history, not actively decided by this team.
Remove the tag once the user confirms or corrects each one.

## Products / feature slugs

| Slug | What | State |
|------|------|-------|
| `rns-update` | FCA NSM filing watchlist web app (core) | Live at rns.tomhyde.co.uk (Northflank only) |
| `notifications` | Email digests, Web Push, RSS, .ics feeds | Built |
| `mcp-endpoint` | Read-only MCP server for Claude at `/mcp/<token>` | Live, 2026-12-19 |
| `gilt-ladder` | Gilt ladder planner | Removed 2026-12-19 (ADR-005); `gilt_plans` table left in Postgres |

## Recent work (2026-12-19, outside the 10x flow; retro ADRs 001–003)
- [x] MCP endpoint (`lib/mcpServer.js`) — ADR-001
- [x] MCP requests reuse cache up to 1 hour — ADR-002
- [x] NSM paging, MCP 5-year window, NAV filings excluded app-wide — ADR-003

## Open items found during discovery
- [x] `main` is the GitHub default branch (changed by user, verified 2026-12-19)
- [x] Old branches deleted by user (verified 2026-12-19); only `main` remains
- [x] CI: decided against (user, 2026-12-19); run `npm test` before pushing
- [x] README drift fixed: paging and NAV exclusion documented in the NSM section and Known limitations
- [x] Removed `render.yaml`, `api/`, `middleware.js`; docs updated (ADR-004) — user confirmed Northflank only
- [x] Deleted `scripts/phase0-check-headlines.js` (NAV probe)
- [x] Backup policy written (README "Database backups", `decisions/sre/backups.md`)
- [ ] PARKED (user, 2026-12-19): create the two backup schedules in Northflank, then do one test restore
- [ ] PARKED (user, 2026-12-19): take a one-off backup, then run `DROP TABLE IF EXISTS gilt_plans;`
- [x] `DATABASE_URL` is set on Northflank (user-confirmed): cache, watchlist, digests, push persist

## Optimisation and security review (2026-12-19)
Report: `reviews/2026-12-19-optimisation-security-review.md`. 8 security/reliability findings (S1 High), 5 optimisation (O1 High). User chose: fix everything.

## Blockers
None.
