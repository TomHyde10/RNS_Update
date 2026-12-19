# QA — index [DISCOVERED]

- `npm test` runs `test/*.test.js` with `node:test` (gilt-ladder suite removed with ADR-005).
- RNS suite at 2026-12-19: 130 tests, 129 pass, 1 skipped (Postgres store test needs `TEST_DATABASE_URL`).
- Network is mocked; no live NSM calls in tests. No frontend tests.
- No CI: tests run only when someone runs them.
- 2026-12-19 review reproduced two process crashes (non-JSON NSM response; malformed `%` in a subscription path). No test covers either yet.
