# ADR-042: Background jobs and Data integrity lead with the state; details are folded

**Status:** Accepted (amends ADR-027, ADR-034 and ADR-040's layout)
**Date:** 2026-12-22

## Context
Both windows listed every figure at the same weight, so it was hard to see what was running or what needed doing.

## Decision
1. Background jobs has one block per job: its state, what it is doing now, last and next run, then what needs attention
   with its button. Failed reports are folded and grouped by reason.
2. The closing prices section is removed, along with its data in `GET /api/jobs`.
3. Data integrity opens with whether anything is missing and the request button, then the checks, then folded lists.
4. What only the closing prices section showed and still needs action moves to Data integrity: the FTSE All-Share's last
   error, and tickers matched to a listing that isn't a share.

## Consequences
- The last price update's time, closes saved, API calls and errors are no longer shown (calls and counts are in the server log).
