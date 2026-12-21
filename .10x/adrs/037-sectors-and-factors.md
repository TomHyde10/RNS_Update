# ADR-037: GICS sectors and value, growth and momentum factors, calculated in-app

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** sectors-factors
**Author:** 10x-Team (Architect + Staff Engineer)
**Spec:** .10x/specs/2026-12-21-sectors-factors-design.md

## Context
The user wants companies split into GICS sectors and value, growth and momentum (price and earnings) measures,
without an EODHD Fundamentals plan. The app already stores split-adjusted closes (ADR-034/035) and ESEF statements
as written (ADR-024), whose lines carry their XBRL concept.

## Decision
- `watchlist_companies.sector` (one of the 11 GICS sectors, or empty). A blank sector falls back to
  `config/sectors.js` (LEI -> sector, drafted by Claude), then to Financials for trusts: the same pattern as tickers
  (ADR-009), rather than a one-off seed write, so a deploy never overwrites what the user saved.
- Builder v3 records `per_share: { value, currency }` (the tagged decimal and its ISO currency) on per-share lines,
  so EPS isn't read from a printed figure of unknown unit. Older statements are rebuilt by the existing outdated
  rebuild.
- Each price update fetches GBPUSD and GBPEUR closes (2 calls) into `price_closes`.
- `lib/factors.js` calculates metrics and within-sector percentile ranks from those inputs; the server keeps the latest
  table in memory, recomputed after each price update and ESEF build run, and on first request.
- Shown in a Screen view, the company page, the sidebar (group by sector) and MCP `get_factors`.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| EODHD Fundamentals (10 calls/company) | Forecasts, official GICS | Another plan | User chose to calculate in-app |
| Read EPS from printed values | No rebuild | Pence vs pounds unknown | Wrong P/E by 100x |
| Store factors in a table | History over time | More schema, stale rows | Inputs are in Postgres; 367 rows compute in ms |
| Seed sectors once into the table | Simple reads | Deploy-time writes, races the page's save | Fallback at read time matches tickers |

## Consequences
### Positive
- No new paid data; every figure traceable to a statement and a close.
### Negative
- Value and growth only for operating companies with ESEF statements, and only after the v3 rebuild.
- Earnings momentum is reported-earnings based (no estimate revisions).
- Trusts sit in Financials with banks and insurers for momentum ranks.
### Risks
- IFRS concept names vary (extensions); a company with custom EPS tags gets no value metrics rather than a wrong one.
- Claude's drafted sectors can be wrong; the user reviews them in Edit companies.
