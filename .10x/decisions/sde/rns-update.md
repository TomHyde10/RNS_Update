# rns-update — SDE

## 2026-12-19: Northflank-only deployment (ADR-004)
- Deleted: `render.yaml`, `api/` (5 Vercel functions), `middleware.js`.
- Docs: README "Two ways to run this" replaced by "How it runs"; Vercel/Render deploy sections, Render free-tier notes and Vercel-only route notes removed. Gilt Ladder README, `.env.example`, and comments in `server.js`, `lib/basicAuth.js`, `lib/cacheStore.js`, `lib/fetchReports.js`, `lib/subscriptionStore.js`, `lib/sendNotification.js` updated.
- Verified: nothing imported the deleted files; `npm test` 346 pass / 2 skipped (DB); server starts and serves `/`.
- Deviations: none. Kept `Dockerfile` (Northflank fallback build).

## 2026-12-19: Gilt Ladder removed (ADR-005)
- Deleted `gilt-ladder/` (app, tests, scripts). `server.js`: mount, `runGiltRecosting`/`sendGiltAlert`, scheduler call, `giltLadder.start()` removed; the no-subscriptions branch that only existed for gilt re-costing is gone.
- Also: header link (`index.html`) + `.app-link` CSS, `gilt:*` npm scripts and test glob, `.dockerignore` entry, `GILT_LADDER_DATA_DIR` in `.env.example`, README intro/contents/config rows/testing/layout/section.
- Not done on purpose: `gilt_plans` table left in Postgres.
- Verified: `npm test` 129 pass / 1 skipped; server serves `/`, `/app.js`, `/api/watchlist`; `/gilt-ladder/` → 404.

## 2026-12-19: README paging fix, NAV script deleted
- README: NSM step 4 now describes paging; the "No pagination" caveat replaced with how paging works (1,000/page, stop at window start, 10,000 hard limit, any failed page fails the fetch) and a new NAV-exclusion note; Known limitations cross-reference updated.
- Deleted `scripts/phase0-check-headlines.js` (only probed NAV/dividend headlines; NAV is excluded per ADR-003). `scripts/` is now empty and gone.
- No ADR: docs and a dead script, no architectural change. `npm test` 129 pass.
