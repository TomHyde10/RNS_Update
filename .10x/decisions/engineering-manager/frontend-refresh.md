# frontend-refresh — EM (2026-12-19)
Order (each step committed with tests passing):
1. Server: `all=1` on /api/reports and /api/feed (+ tests).
2. Server: remove due-dates, calendar.ics, notify (+ tests, README).
3. Frontend: remove views, calendar, due dates, per-row send, history modal, settings panel.
4. Frontend: new markup + CSS layout (top bar, menu, watchlist, feed).
5. Frontend: state/URL, loadFeed, render feed/watchlist/status, seen-on-open, history mode.
6. Playwright test + screenshots (desktop/phone, light/dark).
7. Verification notes, deploy, live check.
Risk: app.js size — work section by section; run the page after each step.
