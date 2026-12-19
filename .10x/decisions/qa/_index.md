# QA — index [DISCOVERED]

- `npm test` runs `test/*.test.js` and `gilt-ladder/test/*.test.js` with `node:test`.
- RNS suite at 2026-12-19: 130 tests, 129 pass, 1 skipped (Postgres store test needs `TEST_DATABASE_URL`).
- Network is mocked; no live NSM calls in tests. No frontend tests for RNS (`gilt-ladder/test/frontend.test.js` exists for gilts).
- No CI: tests run only when someone runs them.
