# backups — SRE (2026-12-19)

Policy (user asked for one; documented in README "Database backups"):
- Northflank Postgres addon scheduled backups, native dumps (downloadable).
- Daily 03:00 UTC, kept 30 days. Weekly Sunday 03:30 UTC, kept 90 days.
- One-off backup before any manual data change.
- Restore test once after setup: import latest dump into a temporary addon, check tables, delete it.

Why these numbers: the data is small (watchlist, subscriptions, push, seen) and
changes rarely, so daily is enough; 30 days covers "noticed a week later"; the
weekly 90-day copy covers slower-noticed damage. Hourly rejected: nothing
changes that fast. Disk snapshots rejected: can't be downloaded.

Not done here (no Northflank access from the session): creating the schedules
and the restore test. Both are user actions, tracked in `status.md`.

## Restore runbook
1. Northflank → project → Postgres addon → Backups.
2. Pick the backup → Restore backup (live addon is unavailable while it runs), or
   download the dump and import it into a new addon to inspect first.
3. App needs no change: it reconnects via `DATABASE_URL`; tables are created if missing.
