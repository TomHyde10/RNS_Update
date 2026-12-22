# ADR-057: Growth, value, momentum and accruals, ranked against the whole market

**Status:** Accepted, the owner's plan (ROADMAP Stage 7; changes ADR-037, ADR-042, ADR-050, ADR-051 and ADR-053)
**Date:** 2026-12-22
**Feature:** factors, screener, portfolio
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The owner wants a UK version of the SmartGARP process: many small measures, grouped into factors and ranked across the
whole market. The old score had value on P/B alone, a quality factor, and ranks within each sector.

## Decision
1. Four factors with equal weights. The README lists their measures. Quality joins growth, and earnings momentum joins
   momentum and growth.
2. Every measure is ranked against all companies, whatever the sector. A factor is the average of its measures' ranks,
   ranked again, so that all four spread from 0 to 100 however many measures they have.
3. Financials have no measure on assets, cash flow or enterprise value. Real Estate has no profit-less-cash measure, as
   its profit holds revaluations. A factor needs two measures, accruals one.
4. Cash from operations is after rent. IFRS 16 puts rent among debt repayments, which would flatter every shop chain.
5. Directors' dealings are net shares bought in the market over six months, to shares in issue. An announcement that
   can't be read leaves the company without the measure, never with a guess. None filed counts as nothing bought.
6. Dividends come from EODHD, one call a company a week, by ex-date. They count in the momentum returns and in the
   portfolio's record, where they are spent at the next rebalance.
7. Sector medians stay beside the multiples on the Valuation tab, for information.

## Checks (on a copy of the live data, 22 December 2026)
- Ten companies and then the new top tenth were worked out again from the tagged accounts: every figure matched.
- 292 companies have a score; the old code gives 282 on the same data. 52 of 2,092 directors' announcements (2.5%) are unclear.
- Old and new over 51 past months, the same companies, top fifth less bottom fifth over the next three months: new
  2.2%, old 1.4%. The new one was ahead in 28 of the 51.

## Consequences
- **That comparison proves little.** Over 17 separate quarters the new score's t-statistic is 1.6, under the usual 2, and
  its lead over the old one is about half the months. It leaves out dividends, costs, directors' dealings and most
  companies that have since gone. The growth factor alone was slightly negative. Stage 10 is the proper test.
- Past months have no directors' dealings, so Financials and Real Estate have no accruals rank there.
- For Financials and Real Estate the accruals rank today is directors' dealings alone, which is thin. Ten of the first top
  29 are Financials. Stage 9 limits sectors.
- A big write-down makes profit less cash look good, as no cash left. Low returns in the growth factor offset part of it.
- Growth from a tiny base still ranks at the top (Funding Circle: 0.1p to 14.6p).
- The saved portfolio doesn't change. Under the present rules the next rebalance would sell 15 of its 25 holdings, a
  one-off cost of about 0.6% of its value. Stage 9 keeps any holding scoring 50 or more, which would sell two (Ocado and Persimmon).
