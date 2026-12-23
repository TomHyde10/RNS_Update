# ADR-065: What a check of the score's calculations put right

**Status:** Accepted, asked for by the owner (amends ADR-037, ADR-042, ADR-046, ADR-057)
**Date:** 2026-12-22
**Feature:** factors, valuation, factor history

## Decision
1. **Results day** is the day of the announcement: "Final Results" and "Preliminary Results" count beside the annual and half-year
   reports. An annual report within 130 days of a company's last annual results is the same news and doesn't count, nor does a
   half-year report uploaded as a file after the announcement. Before, 36 scored companies had the move on the day the annual report was posted.
2. **A dividend line for shareholders and minorities together** (HSBC, Bridgepoint) is the dividend when there is no line for shareholders alone.
3. **Shares worked out from earnings per share** are the year's average. Where share capital rose over 25% in the year they aren't
   used, so without an announced count the company has no market value and no score (Princes: 96.5m, really 244.7m).
4. **"Costs excluding/before depreciation"** isn't depreciation (QinetiQ).
5. **Equity printed as a negative** together with total equity and liabilities is turned round (B&M).
6. **A period of 6-10 or 14-18 months** counts at its rate for a year (Mobico, NCC). Longer ones are wrong start dates: 18 months is the
   legal limit, and Chesnara, Games Workshop and Regional REIT tag a year's cash flow as 24 months.
7. **Growth** isn't worked out across a change of reporting currency (City of London Investment Group, Rentokil).

## Consequences
- Past months are worked out again once (history version 8). They have no announced counts, so 3 leaves out more companies there.
- The saved reports don't change.
- HSBC's dividend includes what it pays minorities.
- A rate for a year takes no account of seasons.
- Left as they are, for the owner to decide: interest paid counts against cash only where it is in operating cash flow, and a company
  with no dividend line has no dividend yield, not nought.
