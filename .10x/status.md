# Project status

**Phase:** Discovery confirmed in part; Discovery confirmed; ADR-004 and ADR-005 delivered — ready for new work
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
- [ ] Set `main` as GitHub default branch (currently `claude/compact-mode-9eihjg`) — user action, needs repo settings
- [ ] No CI: tests only run locally (`npm test`)
- [ ] README drift: "Known limitations" still says no pagination beyond a cap, and the history modal note predates paging
- [x] Removed `render.yaml`, `api/`, `middleware.js`; docs updated (ADR-004) — user confirmed Northflank only
- [ ] `scripts/phase0-check-headlines.js` probes NAV data, which the app now excludes
- [ ] No database backup policy on record (check Northflank Postgres addon backups)
- [ ] Optional: `DROP TABLE gilt_plans;` (orphaned by ADR-005; irreversible, user's call)
- [x] `DATABASE_URL` is set on Northflank (user-confirmed): cache, watchlist, digests, push persist

## Blockers
None.
