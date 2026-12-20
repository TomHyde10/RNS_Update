# ADR-021: Bridge from reported to company adjusted to self adjusted

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** adjusted-bridge
**Extends:** ADR-018 (replaces its single "normalised" step)

## Context
The user wants a bridge between reported figures, the company's adjusted figures and their own adjusted figures.
User choices (2026-12-20): own adjustments entered on the page and through Claude; standing rules per company; the
company's stated adjusted figures stored as a check; bridge for operating profit, PBT, PAT and EPS, and EBITDA.

## Decision
- `bridge()` replaces `normalise()`: reported → company adjusted → self adjusted for EBITDA, operating profit, PBT,
  PAT, profit to owners and basic EPS; computed on read, never stored.
- EBITDA = operating profit + D&A (new line, tagged in the cash flow). Adjustments carry `in_depreciation` so items
  already inside D&A don't move EBITDA.
- New lines: depreciation_amortisation, impairment, share_based_payments (ESEF-tagged); stated_* (Claude-read) with a
  check = stated − company adjusted.
- Own rules: `reverse` (by company item name) and `add` (a statement line × sign, taxed at a rate), one list per
  company in `adjustment_rules`, replaced whole by `PUT /api/adjustment-rules/<LEI>` or MCP `save_adjustment_rules`.

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Per-period own items | User chose standing rules; per-period entry repeats work every period |
| Store bridge results | Would go stale when rules or adjustments change |
| Match reverse rules by category | Companies don't share categories; names are what the reconciliations give |

## Consequences
- Positive: each adjusted figure is traceable item by item; mismatches with the company's own figure are visible.
- Negative: reverse rules depend on consistent item names across periods; "add" rules can double count a line the
  company already adjusts (warned in the page and tool text, not prevented).
- Risk: non-controlling interests' share of adjustments ignored (Tesco H1: £1m).
