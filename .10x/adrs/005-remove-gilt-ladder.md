# ADR-005: Remove the Gilt Ladder from this repo

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** gilt-ladder
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
`gilt-ladder/` is a separate product mounted in `server.js` at `/gilt-ladder/`,
with an hourly re-costing job, Bank of England curve fetches at startup, and
~200 tests. The user confirmed it is no longer used. It still costs a BoE fetch
on every start, a scheduler hook, and half the test suite.

## Decision
Delete `gilt-ladder/` and every hook into it: the mount, `runGiltRecosting` /
`sendGiltAlert` and their scheduler calls, `giltLadder.start()`, the header link
and its CSS, the `gilt:*` npm scripts and test glob, `GILT_*` env vars, and the
README sections. **Do not drop the `gilt_plans` Postgres table**: deleting code
is reversible from git, deleting saved plans is not.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Keep but unmount | Code stays at hand | Dead code, tests still run | Git history already keeps it |
| Split into its own repo | Preserves a separate product | Work for something unused | Not wanted |
| Also drop `gilt_plans` | Clean database | Irreversible data loss | Not needed; table is inert |

## Consequences
### Positive
- Smaller app, faster tests, no BoE call at startup, one fewer scheduled job.
### Negative
- Restoring it means reverting this change from git history.
### Risks
- An orphaned `gilt_plans` table remains; drop manually later if wanted (`DROP TABLE gilt_plans;`).

## Dependencies
- Supersedes `decisions/*/gilt-ladder.md`.
