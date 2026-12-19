# Handoff

**From:** SDE (ADR-005 delivered) — 2026-12-19
**To:** Whichever role the next request needs

All discovery questions answered:
- Northflank is the only deployment (ADR-004 removed Render/Vercel files).
- Postgres (`DATABASE_URL`) is set in production.
- Gilt Ladder unused and removed (ADR-005). Its `gilt_plans` table remains in Postgres, unused; dropping it is a manual, irreversible step for the user.

Remaining open items (see `status.md`): no CI, no DB backup policy on record,
optional drop of the orphaned `gilt_plans` table.

Next feature work starts at Phase 0 (Brainstorming) with a new `<feature-slug>`.
