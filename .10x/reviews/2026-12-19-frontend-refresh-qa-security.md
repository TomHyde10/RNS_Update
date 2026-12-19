# Frontend refresh: QA and security review (2026-12-19)

**Scope:** commits `ff628a9`, `7f0ff66`, `ad9d053` (ADR-008).

## QA
| Check | Result |
|-------|--------|
| `npm test` | 131 tests: 130 pass, 1 skipped, 0 fail |
| Browser suite (`test/frontend.test.js`) | 7/7 pass |
| Screenshots: desktop light/dark, history, menu, phone light/dark | OK after fixes |
| Encrypted RSS link with `VIEW_TOKEN_SECRET` | Token link served, 200 RSS |

Fixed during review: phone overflow, history "new" flood, RSS link encryption.

## Security
No open findings. Three routes removed (one sent email). New params validated
client-side and only filter loaded data; all output escaped. Address bar holds
less than before.

## Release readiness
Ready. Users lose the keyword and "Other report types" settings, saved views, the
filing calendar and the per-row email button, as agreed in the spec.
