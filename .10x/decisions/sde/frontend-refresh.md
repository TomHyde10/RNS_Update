# SDE: frontend-refresh (ADR-008)

**Date:** 2026-12-19. Commits: `ff628a9` (server), `7f0ff66` (test fix), `ad9d053` (frontend).

## What was built
- Server: `all=1` on `/api/reports` and `/api/feed` (every report type; `allTypes` in
  `fetchReports`, read in both branches of `resolveReportQuery`). Removed
  `/api/due-dates`, `/api/calendar.ics`, `/api/notify` and `lib/dueDates.js`,
  `lib/buildIcs.js`, `lib/sendNotification.js` with their tests.
- `index.html` rewritten: top bar (search, updated, refresh, Menu), watchlist
  aside, feed pane with history header, chips, days, new section, feed.
- `app.js`: kept watchlist/settings/seen/groups/theme/resize/company editing/push/
  CSV/legacy-link adoption/auto-refresh/digests; new feed section (state, load,
  filter, render, events). `style.css`: removed-element rules dropped, new section added.
- `test/frontend.test.js`: 7 Playwright tests against a fake NSM.

## Deviations from the plan
- `trackingSince` cut-off (`localStorage` `rns-tracking-since`) instead of first-visit
  baseline marking: history covers 365 days the old page never marked seen, so
  without it most of a trust's history showed as new.
- "Other" tag is plain grey text; four bordered tags were too noisy.
- Watchlist names fall back to the tidied FCA name (`tidyFcaName`) when the stored
  name is blank.
- RSS link restored to the encrypted `v` token when `VIEW_TOKEN_SECRET` is set
  (the first rewrite had dropped it). `all=1` stays a plain param beside `v`.
- Diagnostics shows the request metadata; `scannedItems` is undefined with `all=1`.

## Behaviour changes users will notice
- Keyword and "Other report types" settings are gone; search covers trust, headline, type.
- Push keeps the stored categories/keyword; they are no longer editable.
- The address bar holds `trust/type/days/q`, never `v` tokens. Legacy links still adopted.
- `MAX_SEEN` 5000 (was 1000) for the local seen set.

## Tech debt
- `app.js` is ~2,200 lines in one file. Fine without a build step; split if it grows.
- `loadSettings().categories/keyword` survive only for push. Remove if push is
  ever moved to all types.
