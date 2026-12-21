# SDE — nsm-concurrency, 2026-12-21
- Process-wide limit of 8 in-flight NSM search requests (`withNsmSlot` around `fetchPage`); slot handed straight to the
  next waiter so the count can't overshoot. Covers feed, digests, push and MCP. Timeout starts once a slot is held.
- `/api/figures` and `/api/statements` no longer drop LEIs past 200; the CSV export asks 200 LEIs per request (URL stays
  ~4 KB) and re-sorts newest first.
- Test: 50 companies against a slow fake NSM peak at exactly 8 in flight.
- Not done: the feed's `/api/reports?leis=` URL still grows with the watchlist (~6.5 KB at 300 companies).
- No ADR: no change to structure or contracts, a throttle and a removed cap.
- Follow-up: the page now POSTs the feed query (`/api/reports` accepts a JSON body with the same fields), so the URL no
  longer grows with the watchlist. GET kept for RSS/view links, Diagnostics and tests. Test: POST with 400 LEIs.
