# rns-update — SDE

## 2026-12-19: Northflank-only deployment (ADR-004)
- Deleted: `render.yaml`, `api/` (5 Vercel functions), `middleware.js`.
- Docs: README "Two ways to run this" replaced by "How it runs"; Vercel/Render deploy sections, Render free-tier notes and Vercel-only route notes removed. Gilt Ladder README, `.env.example`, and comments in `server.js`, `lib/basicAuth.js`, `lib/cacheStore.js`, `lib/fetchReports.js`, `lib/subscriptionStore.js`, `lib/sendNotification.js` updated.
- Verified: nothing imported the deleted files; `npm test` 346 pass / 2 skipped (DB); server starts and serves `/`.
- Deviations: none. Kept `Dockerfile` (Northflank fallback build).
