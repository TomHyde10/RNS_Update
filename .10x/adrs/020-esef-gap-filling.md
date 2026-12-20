# ADR-020: Fill ESEF map gaps from anchors, sums and wider concepts

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** esef-gap-filling
**Extends:** ADR-018

## Context
The user asked for company-specific (extension) tags to be linked to the template through their ESEF anchors.
Probe of Tesco, Shell and Unilever FY2025: 26 template lines missing, of which anchors could fill 1 (Tesco capex,
anchored wider than ifrs-full purchase of PP&E). 4 more were standard IFRS concepts the map didn't combine
(Goodwill + IntangibleAssetsOtherThanGoodwill; PropertyPlantAndEquipmentIncludingRightofuseAssets). The other 21 are
not tagged at all.

## Decision
- Read every `*_def.xml` in the zip; keep `wider-narrower` arcs as [wider, narrower] QNames.
- Per line, in order: listed concept; sum of listed concepts (all tagged, exact); listed wider concept (flagged);
  then a company concept anchored as wider than a listed concept (flagged).
- Flagged lines carry `approx` and a `note`, raise a warning, show "≈" on the page, and lose to Claude's figure.
  Exact tags still beat Claude's figure (ADR-018).
- Narrower anchors (a company tag that is part of a line) are not used: one part isn't the line, and summing
  parts risks double counting. No filing probed needed it.

## Consequences
- Positive: 5 of 26 probed gaps filled; the source of every approximate value is visible.
- Negative: approximate values (e.g. Tesco capex including investment property) differ from the line's strict meaning.
- Stored `concept` is now a full QName (`ifrs-full:Revenue`); rows saved before this show without the prefix until re-saved
  (none on the live site: ADR-018 isn't deployed yet).
