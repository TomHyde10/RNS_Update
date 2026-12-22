# ADR-058: Portfolio by the SmartGARP rules, with a check on every purchase

**Status:** Accepted, the owner's plan (ROADMAP Stage 9; changes ADR-052, extends ADR-053)
**Date:** 2026-12-22
**Feature:** portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
SmartGARP buys from the top tenth, sells below 50, sizes by conviction and has a person check every purchase. The old
rules held 25 equal parts and, with the new score, would have sold 15 of them in January.

## Decision
1. Buy at a score of 90 or more, sell below 50, once a month. At most 40 holdings and 5% in any one.
2. Size follows the score, times one to two as the holding goes from new to a year old. With 40 holdings a new one starts
   at 2% to 3%. A holding within half a point of its size is left alone, which saves pointless trades.
3. Each sector stays within 10 points of its part of the market, by market value of every eligible company. A sector
   too far under takes its best company scoring 50 or more, so this can mean buying below 90. When no company there scores
   50, the page says so and the sector stays under.
4. Every new company must be passed by the owner before a rebalance can be accepted. The page points out takeover filings
   in six months, one-off profits, old accounts and one-day moves of 20% in 90 days, and shows what drives the score.
   A rejection needs a reason, brings in the next company, and lasts for the month. The reason is shown if it comes back.
5. The portfolio goes on from what is held, so moving to these rules is one ordinary rebalance with its cost shown first.
6. The old rules carry on by themselves on paper from the same start. Their rebalance is saved with the first one accepted
   in each quarter, at the same prices. Both records share `portfolio_rebalances`: '2027-01' is a month, '2027-Q1' the old rules.

## Checks
- Moving the saved portfolio over at 21 December prices: 40 holdings, 17 new, two sold outright, £432 of costs. The old
  rules would have cost £593.
- 5,760 made-up months, with the real companies and scores and prices moving at random: no rule broken beyond the
  rounding of whole shares and costs, at most 0.4 points on a sector.

## Consequences
- When 40 are held and none falls below 50, nothing new is bought, however high it scores. The page names those passed over.
- In those made-up months about 7% changed hands a month, some 19 trades. Real scores may move more or less.
- The automatic checks find candidates for a look, not answers. One-off profit is inferred from totals, not read from the notes.
- Both records use the new score, so comparing them judges the portfolio rules, not the score.
- The first rebalance asks for 17 or so checks; a usual month a few.
