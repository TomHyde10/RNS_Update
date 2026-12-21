# SDE — build-progress (ADR-027), 2026-12-21
- `esefStatus` in `lib/backgroundJobs.js`; `scheduleAt` returns `{ next }`; overlapping runs refused.
- `GET /api/jobs`; menu item + overlay in index.html/app.js; polling stops when hidden by any means.
- Tests: esefStatus during a run and refusal of a second run; browser test of the panel and of polling stopping.
  192 pass, 5 skipped. Screenshot checked by eye.
- Pause/resume (ADR-028): pause gate before each company and filing; `run.busy` drives "Pausing after this filing…";
  POST /api/jobs/esef. Tests: gate order and resume, run started while paused, endpoint without DB, panel button.
  195 pass, 5 skipped.
- ADR-030: BUILDER_VERSION; builder_version columns; retry-failed / rebuild-outdated actions (409 while running);
  rebuild set bypasses the skip list. Tests: loop rebuild + version on failure, clearFailed by version, stored version
  and outdated(), panel builder line and disabled buttons. 197 pass; DB 17 pass. Live: 2 rows set to v0 → rebuild
  rebuilt exactly those 2; retry cleared a failure and ran for that company only.
- When changing lib/esef.js in a way that changes output: bump BUILDER_VERSION.
