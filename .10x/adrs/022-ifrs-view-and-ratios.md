# ADR-022: IFRS statements view and in-app ratios

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** statements-ratios
**Extends:** ADR-018; takes the ADR-021 bridge off the page

## Context
The user asked to present statements in a standard IFRS format first, delete the other views (bridge, reported,
company adjusted, your adjusted), and add financial ratios worked out in the app, so Claude spends no tokens on them.

## Decision
- The Statements tab shows only the reported statements in IFRS order (IAS 1, IAS 7). Brackets mark costs, outflows
  and liabilities. Total assets, total liabilities and the net change in cash are summed from their parts when missing.
- The page's basis switch, rules editor and `PUT /api/adjustment-rules` are removed. `bridge()`, the adjustment_rules
  table and the MCP `save_adjustment_rules` tool stay, so saved data is kept.
- `ratios(row, rows)` in lib/statements.js, computed on read for `/api/statements` and `get_statements`.
  - Margins and interest and dividend cover use the period's own flows.
  - Flow-against-balance ratios and dividend ratios need a year: an annual period's own flows, or for a half-year the
    last twelve months (annual + this half − the prior-year half). They are left out when those periods aren't saved.
  - Values are rounded to 4 decimal places.
- Closing balances, not averages. Debt = borrowings + leases. Net debt/EBITDA and other multiples are omitted on a
  zero or negative base.

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Annualise a half by ×2 | Retail and other seasonal businesses would be misstated |
| Average balances | Needs the prior period for every ratio; closing is simpler and the inputs are visible |
| Valuation ratios (P/E, EV/EBITDA, yield) | No share price or market cap in the app |
| Delete the bridge entirely | It would drop saved data and the MCP tool; removing it from the page was what was asked |

## Consequences
- A half-year's returns, turnover and leverage appear only once the same half of the year before is saved.
- Receivables and payables turnover, SG&A, per-employee figures and FFO need lines the app doesn't save yet.
