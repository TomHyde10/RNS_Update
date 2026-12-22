# ADR-046: Factor and valuation history, with half-year reports

**Status:** Accepted (extends ADR-037, ADR-042)
**Date:** 2026-12-22
**Feature:** factor-history
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Factors and valuations show today only. The user wants them across a company's history, and wants half-year reports used
too. UK half-year reports aren't tagged (no ESEF), so the app held no figures from them.

## Decision
1. One calculation for today and the past: `factors.compute()` for a date, given only what was published by then. Each
   completed month end of the last five years is stored in `factor_history`; the newest point is today's live table.
2. No hindsight: a report counts from its filing date (when unknown, 122 days after the year end, 90 after the half),
   prices, splits and exchange rates are as at the date, and a results move only once its two days have passed.
3. Months are recalculated together, in the background after a factor refresh, only when their inputs changed (statements,
   half-year figures, closes before the last month end, splits, exchange rates, the company list, HISTORY_VERSION).
4. Half-year figures are read from the HTML tables by `lib/halfYear.js` into `half_year_figures`, not
   `reported_statements`: they aren't checked statements and must not mark a filing as done for Claude.
5. A half-year is used only if the shareholders' equity it prints for the last year end matches the tagged annual report.
   Then each figure passes its own check (its full-year column, its year-earlier half, or the share count it implies) or
   the annual figure is used instead.
6. At a half-year end: profits, revenue, depreciation and dividends are for the latest twelve months (last year + this
   half - the same half a year before); equity, debt, leases, minority interests, cash and shares are the half-year's.
   This changes today's figures and ranks too, so today's table and the chart agree.
7. Sector medians are worked out on the server, stored with each month.

## Alternatives Considered
| Alternative | Why Not |
|-------------|---------|
| Calculate history when a page opens | Ranks need every company at every date: seconds of work per view |
| Claude reads the half-year reports | About 2,200 documents |
| Buy fundamentals | User: calculate these ourselves |
| Annual reports only | The user asked for half-years too |

## Consequences
- The first run reads about 2,200 reports, one a second or slower: roughly an hour. It carries on after a restart.
- On 78 real half-year reports 64 could be read; most of the rest are summaries without full statements, or PDFs. Those
  periods use the annual figures.
- Past ranks compare today's watchlist only. Companies since taken over or de-listed are missing, which flatters the past:
  not for backtests. **Future: add de-listed companies** (user, 2026-12-22).
- ESEF starts with 2021 year ends, so reported figures begin around 2022; three-year growth later. The annual report is
  often filed weeks after the results announcement; figures count from the report.
