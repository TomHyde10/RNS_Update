# ADR-040: Data integrity window; gaps in one company's prices are found and requested

**Status:** Accepted (amends ADR-035's gap rule)
**Date:** 2026-12-22
**Feature:** data-integrity
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The price run only fills weekdays on which no company has a close (ADR-035), so a hole in one company's history is
never noticed. Nothing in the app says whether the FCA or EODHD can be reached, or how complete the stored data is.

## Decision
1. Settings, Data integrity: a live check of the FCA and of EODHD (1 call), each at most once a minute; the share of
   expected closes that are stored; what is missing; a **Request missing data** button.
2. Expected closes: for each company, from its first stored close, every weekday in the last 5 years on which at least
   a tenth of the companies then listed have a close (bank holidays have none), plus weekdays not yet asked for.
3. The button refreshes companies whose filings were never fetched, are not complete, failed in the last refresh or are
   over 4 days old, then runs the normal price run with `fillGaps`: 1 call per company with a gap, inside the same lock,
   2,000-call cap and 5-minute limit. Only the missing dates are saved.
4. A date EODHD answers without a close goes into `price_unavailable (code, date)` and isn't asked for again. Dates in
   the last 5 days are left out of that: they may be published late.
5. Requests are made by the button only, not by the scheduled refresh.
6. This run doesn't bring up the splash screen; the window shows its progress.

## Alternatives Considered
| Alternative | Why Not |
|-------------|---------|
| Fill gaps in every scheduled refresh | Unknown number of gaps, so unknown spend; can be switched on once seen |
| Re-fetch every company's 5 years | 1 call each too, but for all companies, and rewrites good rows |
| Compare against the FTSE All-Share's dates | Depends on an index feed not yet confirmed on this plan |

## Consequences
- 100% may be out of reach: suspended shares have no close. Those dates are shown apart, and count against the figure.
- A company's prices before its first stored close can't be told from "not listed yet".
- The FCA's own list can't be proved complete. Exchange rates and the index aren't covered.
