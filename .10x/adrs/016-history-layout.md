# ADR-016: History page layout refinement

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** history-layout
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The UX review of 2026-12-20 found 13 layout issues on the trust history page (long rows on wide screens, tags repeating titles, a tall header, a centred chart, mismatched periods). Spec: `specs/2026-12-20-history-layout-design.md`.

## Decision
CSS-first fixes inside the existing structure: cap the feed pane at 64rem; render a row tag only for named chips (Other rows carry the category as a tooltip); move `#status` into `.feed-controls`; fold the LEI into the title tooltip; left-align the activity chart at fixed size with clickable bars that scroll to the month heading (headings get `data-month` ids). No new components, no data or API change.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Keep the tag column, show the category only when it differs from the title | Keeps category visible | Fuzzy string match; still two tag styles | User chose to drop Other tags |
| Make the chart span the full 5-year list (60 bars) | One period on screen | Too dense to read at 56px tall | Label the 12-month total instead |
| Move tag next to the title instead of capping width | Fixes eye travel for tag only | Date still far right | Width cap fixes both |

## Consequences
### Positive
- Rows readable on wide screens; ~3 more filings visible; one tag style.
### Negative
- Category of Other rows only visible on hover.
### Risks
- Tests that query `#history-exit` or `.count-badge` on the tab must change; covered in the plan.

## Dependencies
ADR-008 (feed layout), ADR-013 (history tabs).
