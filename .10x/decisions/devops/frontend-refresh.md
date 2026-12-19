# DevOps: frontend-refresh (ADR-008)

- Deploy: push to `main`; Northflank builds and rolls out. No new env vars, no
  migrations, no new dependencies (Playwright is only used by tests).
- Static files are preloaded at startup, so the new page goes live with the new
  container, not before.
- Rollback: revert `ad9d053` and `ff628a9` on `main` and push. Seen keys and the
  watchlist are unchanged in format, so rolling back loses nothing.
