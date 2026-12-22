# ADR-051: Combined score and Screener page

**Status:** Accepted (extends ADR-037, ADR-048, ADR-050; ROADMAP Phase 3)
**Date:** 2026-12-22
**Feature:** screener
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Each company had separate factor ranks, with nothing putting them together or listing them across sectors.

## Decision
1. The score is the weighted average of the value, quality, momentum and growth ranks (even weights by default), then
   placed from 100 (best) to 0 across every eligible company. Earnings momentum stays outside it.
2. A company missing a weighted rank has no score. It is listed with the reason, never given an average.
3. `score.js` does the sum for both the page and the server, so the page and `get_factors` can't disagree.
4. Equal averages: the higher lowest rank first, then LEI, so the order never depends on chance (Phase 4 needs this).
5. Filters choose which companies are shown and never change a score. Every setting is in the address.
6. Weights are menus from 0 to 4, relative to each other, so any choice is valid and nothing has to add up to 100.

## Consequences
- The first top 25 was read against the companies' accounts: every figure matched.
- A company with losses in both years has no EPS growth, so its growth rank rests on sales alone. This lifts Ocado and
  Vodafone into the first top 25. The owner chose to keep loss-makers in (22 December 2026).
- 14 eligible companies have no EPS because it isn't on their income statement (Persimmon): the same applies.
- Growth from a tiny base ranks at the top (Funding Circle: 0.1p to 14.6p).
- Past months have no score yet; Phase 5 needs one.
