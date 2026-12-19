# Handoff

**From:** QA + Security (review) — 2026-12-19
**To:** User (choose fixes), then Architect/SDE

Report: `.10x/reviews/2026-12-19-optimisation-security-review.md`.
Recommended first: S1 (handler errors crash the server), S2 (NSM timeout),
O1 (whole cache read from Postgres twice per page load).

Fixes that change architecture (O1's in-memory layer and trimmed cache
format) need an ADR before code. S1, S2, S4–S8, O2, O3 are small fixes.

Still parked by the user: Northflank backup schedules and the `gilt_plans` drop.
