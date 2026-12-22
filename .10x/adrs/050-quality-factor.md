# ADR-050: Quality factor

**Status:** Accepted (extends ADR-037, ADR-042; ROADMAP Phase 2)
**Date:** 2026-12-22
**Feature:** quality-factor
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The screener ranks on value, quality, momentum and growth; quality was missing. Gross margin was considered, but only 26 of
40 sampled companies report gross profit.

## Decision
1. `quality` is the mean of the sector ranks of: return on capital (operating profit / (total assets - current
   liabilities)), cash return (operating cash flow / total assets) and equity / total assets.
2. Financials are ranked on return on equity alone: their assets are mostly customers' money.
3. Always from the latest annual report. Half-year figures have no total assets, so the page names quality among the
   measures still from the annual report.
4. Total assets is the larger of the tagged total and non-current + current assets. Some reports print no total (Tesco), and
   Johnson Service tags its net assets as the total.
5. Cash return replaced the roadmap's cash backing ((operating cash flow - profit) / total assets) the same day. Live, the
   17 companies with operating losses averaged a rank of 87 on it against 45 for the rest: a loss or write-down bigger
   than the cash burned scored as good (Ceres Power, Kenmare).
6. A measure that can't be read is left out, never guessed. The rank uses those that remain, as the other factors do.

## Consequences
- On 57 companies' real statements, every figure recalculated matched a separate calculation, and all 48 eligible ones had a rank.
- Operating profit is as reported, so revaluations move return on capital for property companies.
- Cash return doesn't show profits that aren't turning into cash; a red-flag test for that could be added in Phase 3.
- The history is worked out again once after deploy (`HISTORY_VERSION` 6).
