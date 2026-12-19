# QA: frontend-refresh (ADR-008)

**Date:** 2026-12-19

## Strategy
- Unit: `fetchReports` `allTypes`; route test that removed routes 404 and `all=1`
  returns every type (`test/hardening.test.js`).
- Browser: `test/frontend.test.js`, headless Chromium, real server, fake NSM, all
  non-localhost requests blocked. Covers feed + tidy names, chips/search with no
  requests, tracking-since + link click marks seen, Mark all as seen, history +
  Back, bookmarked URL, no console errors.
- Manual (Playwright screenshots): light/dark desktop, history, menu, phone (390px)
  with watchlist open, dark phone.
- Encrypted RSS link checked with `VIEW_TOKEN_SECRET` set: token link returns 200 RSS.

## Results
`npm test`: 131 tests, 130 pass, 1 skipped (Postgres store, needs TEST_DATABASE_URL).

## Bugs found and fixed
- Horizontal overflow at phone width with the watchlist open (grid `minmax(0,1fr)`).
- History mode showed a year of filings as new (tracking-since cut-off).
- RSS link lost its encryption in the rewrite (restored).

## Not covered
Push and digest overlays have no browser test; Postgres-backed seen/watchlist only
tested live.
