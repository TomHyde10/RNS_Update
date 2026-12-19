# Staff: operating-companies
- Follow existing patterns: ADD COLUMN IF NOT EXISTS (like group/ticker), validation in
  the PUT route, readJsonBody unchanged, escapeHtml for all rendering, tests mirror
  existing suites (fake fetch for the register, Playwright fake for the page).
- Lookup reuses fetchReports' headers and timeout; export a helper rather than duplicate.
