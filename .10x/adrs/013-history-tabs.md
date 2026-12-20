# ADR-013: Filings and key figures as tabs on the history page

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** history-tabs
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
ADR-012 put the key-figures table inside the history header. The feed pane is a fixed-height flex column whose
header does not shrink, so a long figures table leaves the filings list with zero height (Merchants, 22 rows).

## Decision
Split the history page into two ARIA tabs, Filings (default) and Key figures. The figures section becomes a sibling
of the feed in `main` and scrolls on its own; the tab bar exists only when figures exist. Core figures are grouped
under fixed headings per kind; extras sit under "Other reported figures".

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Collapsible panel above filings | Both visible at once | Expanded table still squeezes filings | Doesn't fix the root cause |
| Whole pane scrolls | Smallest change | Chips and period select scroll away | Worse for the main use (filings) |
| Cap the table height | One CSS line | Two nested scroll areas, both cramped | Poor on laptop screens |

## Consequences
- Positive: each view gets full height; trusts without figures are unchanged.
- Negative: figures and filings can't be seen side by side; the tab isn't remembered.
- Risk: hidden feed controls must come back on every exit path (exit history, change trust) — tested.
