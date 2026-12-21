# SDE — build-progress (ADR-027), 2026-12-21
- `esefStatus` in `lib/backgroundJobs.js`; `scheduleAt` returns `{ next }`; overlapping runs refused.
- `GET /api/jobs`; menu item + overlay in index.html/app.js; polling stops when hidden by any means.
- Tests: esefStatus during a run and refusal of a second run; browser test of the panel and of polling stopping.
  192 pass, 5 skipped. Screenshot checked by eye.
- Pause/resume (ADR-028): pause gate before each company and filing; `run.busy` drives "Pausing after this filing…";
  POST /api/jobs/esef. Tests: gate order and resume, run started while paused, endpoint without DB, panel button.
  195 pass, 5 skipped.
