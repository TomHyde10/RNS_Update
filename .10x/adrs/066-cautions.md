# ADR-066: Checks for figures that disagree

**Status:** Accepted, asked for by the owner (extends ADR-048, ADR-065)
**Date:** 2026-12-23
**Feature:** factors, screener

## Context
ADR-065 put right seven faults, each found by hand. Lines are matched by tag and label, so a layout nobody has seen is misread without
a word, and one wrong figure typically moves a score 8 to 20 places in 100 (35 for profit less cash). Most figures can be held against another
that should agree with it.

## Decision
1. `cautions` on every company in `get_factors` and `/api/factors`, said on its page and marked "check" in the screener and its CSV:
   - equity isn't assets less liabilities (within 1% of assets)
   - depreciation is over half of sales
   - the annual accounts cover a period that isn't a year
   - the announced shares are 25% from those the accounts rest on
   - dividends in the accounts are 1.5 times from those in the price data, which come from another source
   - a value or accruals figure is over 2.5 times what 95% of companies have: the net for what the others don't know of
2. The score doesn't change and the company stays eligible: some are true (shares issued to buy a company).
3. An announced share count over 400 days old is used only within 15% of the accounts' (was 50%). Of 44 such counts, 43 are within 11%;
   Aston Martin's, from July 2023, is 33% out.
4. A past close over 10 days older than the day asked for isn't used in a return.
5. Two annual reports for one period: the same one is always read, by address.
6. A test puts every saved company's newest report through the calculation and fails when equity stops agreeing or a kind of figure
   is found in fewer reports.

## Consequences
- On the code before ADR-065 these find the faults in its points 2 to 6; 1 (results day) and 7 (currency) have no check here, only their own tests.
- Barclays is new: its dividend line includes coupons on other equity, so its dividend yield is about twice the shareholders'. Put right by ADR-067.
- Growth, returns and directors' dealings have no check against another source.
- Past months are worked out again once (history version 9). They have no cautions.
