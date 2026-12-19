# Handoff

**From:** SRE / DBA — 2026-12-19
**To:** User (Northflank actions), then whichever role the next request needs

Decided today:
- No CI (user decision). Run `npm test` before pushing.
- Backup policy: Northflank scheduled native dumps, daily/30 days + weekly/90 days. See `decisions/sre/backups.md`.
- Drop the orphaned `gilt_plans` table.

Parked by the user on 2026-12-19 — resume only when they ask (no Northflank or database access from the session):
1. Create the daily and weekly backup schedules on the Postgres addon.
2. Take a one-off backup, then run `DROP TABLE IF EXISTS gilt_plans;`.
3. Do one test restore into a temporary addon.

Next feature work starts at Phase 0 (Brainstorming) with a new `<feature-slug>`.
