# QA — data-integrity (ADR-040)
- Tests: gap SQL (holiday, late listing, weekend row, no history), refill rules (failed request, 404, recent dates),
  report sums, the window in a browser.
- Run against real Postgres with made-up EODHD and FCA answers: 1 call per gap, 409 while running, no splash.
- Not checked: the real EODHD and FCA.
