# ADR-014: Analyst sections for trust key figures, wider core set, calculated cover

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** trust-figure-sections
**Author:** 10x-Team (Architect + Staff Engineer)
**Extends:** ADR-012 (core figure set) · **Supersedes:** the trust grouping in ADR-013

## Context
The user wants trust figures read as an analyst does: Performance, Income (with dividend and reserve cover), Gearing,
Discount & buybacks. Several of those figures were free-text extras whose names drift between saves, so they can't
be placed reliably.

## Decision
- New trust core ids: net_assets, benchmark_total_return, revenue_return_per_share, dividend_yield,
  revenue_reserve_per_share, borrowings, shares_bought_back (cost in the period). The save tool describes each.
- Page sections (trusts): Performance · Income · Gearing · Discount & buybacks · Other reported figures
  (ongoing charge + extras). Companies unchanged.
- Dividend cover and revenue reserve cover are calculated on the page, not stored: cover = revenue return per share
  ÷ dividend per share (same period); reserve cover = revenue reserve per share ÷ dividend per share of the period if
  annual, else the latest annual period at or before it. Same units required; else blank. Shown as "1.22x", marked
  calculated.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Match extras by name on the page | No re-save | Fragile; drifted names fall into Other | User chose core ids |
| Claude stores cover as reported | Trust's own wording | Often not reported; inconsistent bases | User chose calculated |

## Consequences
- Positive: consistent rows across trusts and saves; cover always on one basis.
- Negative: existing saves keep these as extras until re-saved (Merchants: one re-save through Claude).
- Risk: calculated cover differs from a trust's quoted cover (e.g. paid vs declared basis). Marked "calculated".
