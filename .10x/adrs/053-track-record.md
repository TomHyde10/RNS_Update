# ADR-053: Track record and holding alerts

**Status:** Accepted (extends ADR-032, ADR-052; ROADMAP Phase 5)
**Date:** 2026-12-22
**Feature:** portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The portfolio page showed what to hold, not how it had done, and nothing said when a holding stopped qualifying.

## Decision
1. The record is worked out from the saved rebalances and stored closes each time it is asked for. Nothing new is stored,
   so a corrected price corrects the record.
2. It starts at 100 on the first price date, before costs. Each rebalance takes its estimated costs off that day.
3. Money added or taken out at a rebalance changes the value in pounds, not the return.
4. Dividends aren't counted for the portfolio. The comparison is a fund that reinvests them (ADR-054). The page says so.
5. What a holding added or lost is its shares times its price move while held. Those add up to the gain before costs.
6. Every email digest that isn't paused also covers the held companies: annual and half-year results, and holdings that
   can't be kept at the next rebalance. A holding is reported once, and again only if it recovers before a later digest.

## Consequences
- A holding with no more closes (taken over, suspended) stays at its last price until the next rebalance sells it.
- After a split that leaves a fraction of a share, the next rebalance counts whole shares, a difference of pennies.
- Push notifications follow their own settings and don't cover holdings.
- Falling out of the top 50 isn't reported: ranks move daily and only count at the rebalance.
