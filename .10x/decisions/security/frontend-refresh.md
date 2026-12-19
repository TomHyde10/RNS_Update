# Security: frontend-refresh (ADR-008)

**Date:** 2026-12-19

- Attack surface shrank: `/api/notify` (sent email from the verified domain),
  `/api/due-dates` and `/api/calendar.ics` removed.
- New input: `all=1` is a boolean flag; anything else is ignored. No new routes.
- URL params `trust`, `type`, `days`, `q` are read client-side only: `trust` must
  match the LEI pattern (any LEI, watched or not, loads its history; the server
  validates LEIs again), `type` must match a chip id, `days` must be in
  `DAY_OPTIONS`, `q` is only used as a filter string. All rendering goes through
  `escapeHtml`; no `innerHTML` of unescaped data found in the new code.
- Address bar no longer carries the watchlist, so shared URLs leak less than before.
- RSS link keeps the encrypted token when `VIEW_TOKEN_SECRET` is set.
- CSP and other headers unchanged; the page loads no third-party scripts.
- No findings open.
