# SDE — build-log (ADR-029), 2026-12-21
- `lib/buildLogStore.js` (table build_log); `statementsStore.ensureSchema` exported for the join.
- `buildAllEsef` takes `log`: skips logged failures, records plans/failures/plan errors; log errors never stop a run.
- `/api/jobs` failed list from the log; MCP `get_build_log`.
- Tests: unit (skip/record/survive a throwing log), DB suite for the store (attempts, plan replace, saved filings drop
  out). 196 pass + DB 15 pass. Live: Tesco first run 5 built + 8 needs_claude logged; second run 0 built.
