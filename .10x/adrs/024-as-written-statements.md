# ADR-024: Statements stored as written; ESEF rebuilt by the server, the rest transcribed by Claude

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** as-written-statements
**Supersedes:** ADR-018 (template), ADR-020 (gap filling), ADR-021 (bridge), ADR-022 (ratios), ADR-023 (valuation)

## Context
The user wants a procedural extraction: first a faithful copy of each filing's primary statements, then later steps.
The template approach mixed copying, mapping and judgement in one save. The NSM only holds filings from April 2020.
ESEF zips carry the company's own presentation (order, labels) and calculation (subtotals) linkbases.

## Decision
- One row per filing in `reported_statements`, three statements as printed (columns, lines, kinds, sum_of).
- ESEF: built by the server from presentation + label + calculation linkbases and consolidated facts. Sign and
  label follow the presentation arc's preferredLabel (negated labels print negative). Scale from the facts' `scale`.
- Non-ESEF: Claude sends the same shape; the server verifies each subtotal from `sum_of` and refuses a bad save.
- Run per company through MCP: get_extraction_plan → build_statements / save_statements.
- Template, gap filling, bridge, rules, ratios, valuation and Yahoo prices removed; their tables dropped (empty).

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Keep template, add as-written later | Ratios stay | Two extractions that can disagree | User chose replace now |
| Claude transcribes ESEF too | One path | Hand-copied numbers where exact ones exist | Tags are exact |
| Server parses half-year HTML | No Claude | Layouts differ per company | Brittle |

## Consequences
- Positive: exact annual statements; every Claude-copied statement is arithmetic-checked; later steps can be redone
  without re-extracting.
- Negative: ratios and valuation disappear until the mapping step; no cross-year view yet.
- Risks: ESEF facts with dimensions or custom presentation quirks (sign conventions) print wrongly — covered by
  checking the calc linkbase sums against the built lines; a failed check is stored as a warning, not hidden.
