# ADR-060: No accruals rank from directors' dealings alone

**Status:** Accepted, asked for by the owner (changes ADR-051, ADR-057)
**Date:** 2026-12-22
**Feature:** screener, portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Financials and Real Estate have no profit-less-cash measure, so for them directors' dealings alone decided a quarter of the score
(63 of 269 companies). That measure also ranks large companies low: 38 on average for the largest 60, against 53 for the rest.
It was noticed when comparing with the holdings of Artemis SmartGARP UK Equity (ROADMAP 10.2).

## Decision
1. A company without `accrual_ratio` has no accruals rank. Its score is the weighted average of growth, value and momentum,
   which are still all needed. Directors' dealings are still shown.
2. The screener's lowest-rank filter passes over a missing accruals rank.
3. GBP/GEL is fetched with the other exchange rates: Lion Finance and TBC Bank report in Georgian lari and had no market value.

## Consequences (live figures of 22 December 2026, before the lari rate)
- Nine or ten of the top 29 change. Financials there go from 10 to 14; the portfolio's limit on a sector still holds.
- 3i and Chesnara have a score for the first time: 271 companies in all.
- The twelve Artemis holdings average 67 rather than 55. The change was thought of after seeing them, so that proves nothing.
- An average of three ranks strays further from 50 than one of four, so these companies reach both ends more easily: 16 of the 63 are
  in the top tenth and 8 in the bottom one, where six each would be even.
- With a lari rate worked out by hand, Lion Finance scores 96 and TBC Bank 100 on a copy of the data. EODHD's `GBPGEL.FOREX`
  gave nothing live, so the rate is worked out from `USDGEL.FOREX`, which its list of currencies has. A feed with no rate in
  the last 10 days isn't stored; without one both banks stay unscored.
