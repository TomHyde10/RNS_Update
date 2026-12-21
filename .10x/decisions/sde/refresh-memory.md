# FCA refresh memory, refresh progress, unfinished rebuilds (2026-12-21)

User report: the FCA refresh uses too much memory and its progress can't be seen; no way to resume rebuilds if paused.

- **Memory.** `nsmCache` (lib/fetchReports.js) kept every company's filings (up to 8 years) in memory for good,
  though Postgres holds them too: ~30 MB heap per 25 companies over 5 years, so several hundred MB at 300.
  Now, with Postgres, it is a most-recently-used cache capped at 20,000 filings (`MEMORY_CACHE_ITEMS`); misses
  read Postgres (`readCache` already did). Without Postgres, unbounded as before (memory is the only copy).
- **Progress.** `warmCache` updates `backgroundJobs.warmStatus` ({ running: {companies, done, failed}, last });
  `/api/jobs` returns `warm` with `next`; the menu panel is renamed "Background jobs" and shows an
  "FCA filing refresh" section above Statement builds.
- **Resume.** Pause/Resume works for a rebuild locally (Playwright: rebuild, pause, resume, finished). The
  likely cause on Northflank is a restart (e.g. memory) mid-rebuild, which loses the run and the pause. The
  startup and nightly runs now finish outdated statements after their plan run, so a cut-short rebuild completes.
  Follow-up (user confirmed the pause vanished on a restart): the pause is saved in `build_state` (Postgres) and
  restored before the startup run.
