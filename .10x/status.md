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
- [x] `main` is the GitHub default branch (changed by user, verified 2026-12-19)
- [ ] Delete old branches on GitHub (user action; this session can't delete branches): `claude/compact-mode-9eihjg`, `claude/eager-carson-e0e576`, `claude/gilt-ladder-features-j53yil` (all on `main`), `fca-nsm-api` (1 unmerged commit, standalone NSM client — user chose to discard)
- [ ] No CI: tests only run locally (`npm test`)
- [x] README drift fixed: paging and NAV exclusion documented in the NSM section and Known limitations
- [x] Removed `render.yaml`, `api/`, `middleware.js`; docs updated (ADR-004) — user confirmed Northflank only
- [x] Deleted `scripts/phase0-check-headlines.js` (NAV probe)
- [ ] No database backup policy on record (check Northflank Postgres addon backups)
- [ ] Optional: `DROP TABLE gilt_plans;` (orphaned by ADR-005; irreversible, user's call)
- [x] `DATABASE_URL` is set on Northflank (user-confirmed): cache, watchlist, digests, push persist

## Blockers
None.
