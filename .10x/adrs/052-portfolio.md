# ADR-052: Portfolio

**Status:** Accepted (extends ADR-051; ROADMAP Phase 4)
**Date:** 2026-12-22
**Feature:** portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The Screener ranks companies. Nothing turned that into a portfolio, or remembered what was held.

## Decision
1. `lib/portfolio.js` is a pure function: ranked companies, holdings and rules in, new holdings and trades out.
2. Rules: 25 holdings in equal parts, at most 6 from a sector, and a holding stays while it is in the top 50. Holdings
   are placed before new companies, so the sector limit removes the lowest ranked holding first.
3. Whole shares, after costs: 0.5% stamp duty on purchases and 0.25% a trade for the spread. If fewer than 25 companies
   qualify, their parts stay in cash. If a part won't buy one share, the page says how much is needed.
4. There is no scheduled job. A proposal exists whenever the quarter of the latest closing price has no saved rebalance,
   so it appears after the first trading day of the quarter and follows prices and ranks until it is accepted.
5. Accepting sends the proposal's id, a hash of what the page shows (not the four ranks, which move by a point
   whenever another company's figures are read). If anything has changed since the
   page loaded, nothing is saved and the owner sees the new version.
6. `portfolio_rebalances` holds one row a quarter. The app only ever adds rows. Claude can read it with `get_portfolio`
   but can't accept.

## Consequences
- Cash dividends aren't added, so the portfolio's worth is slightly low until Phase 5 deals with them.
- A holding taken over or de-listed is sold at its last known price, which may differ from what was really paid.
- Some shares (most AIM companies, those registered abroad) are free of stamp duty, so costs are on the high side.
- The first portfolio, saved in the last days of a quarter, is up for its first rebalance days later.
- A saved rebalance can't be corrected in the app.
