# QA — operating-companies (ADR-011)

- Unit: kind validation and MCP `kind` (mcpServer.test.js), Form 8 exclusion fresh and cached, 10k continuation with a fake
  register that refuses from+size>10,000 (25,000 items → 3 runs, 20,000 kept), `exclude` (fetchReports.test.js), lookup
  validation/ranking/cache/502 (hardening.test.js).
- Browser (frontend.test.js, real server + fake register): switch → empty companies list, company chips, routine toggle;
  add Tesco by name; Form 8.3 never shown, buyback hidden until ticked; RSS link carries `exclude`; chip + kind survive
  reload; Trusts view unchanged (5 filings, no Tesco); Back restores companies; LEI under the other kind → confirm → moved.
- Manual: local server against the real register, "tesco" → Tesco PLC first; added; feed shows non-routine filings only.
- `npm test`: 143 tests, 142 pass, 1 skipped (Postgres-only test). No console errors in the browser suite.
- Not covered: digest overlay label (render-only), import of a file with `kind`.
