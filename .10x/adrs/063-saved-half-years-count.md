# ADR-063: Half-years Claude reads count in the scores at once

**Status:** Accepted, asked for by the owner (extends ADR-046, ADR-062)
**Date:** 2026-12-22
**Feature:** screener

## Context
Scores are worked out again whenever closes, exchange rates, dividends, share counts, directors' dealings or statements change. Two
changes were missed: a half-year report saved with `save_statements` started a recalculation that then ignored it, and an
edited, added or removed company waited for the next closes. 79 companies had no usable latest half-year on this date.

## Decision
1. `factors.halfFigures` turns a saved half-year into the figures the page reader (`lib/halfYear.js`) gives, and it goes through the same
   checks (`trailing`): its year-end equity must match the annual report's. Where both read a period, Claude's is used.
2. Second-quarter columns are told from six-month ones by their length, so the columns need `period_start`.
3. `save_statements` refuses a half-year without its key tags, as it does an annual report.
4. Past months are worked out again when a half-year is saved. Changing the list of companies recalculates too.

## Consequences
- A saved half-year whose year end was restated, or is in another currency (Hill & Smith), still isn't used.
- Every save works out all 60 past months again; saves close together share a run.
