# ADR-017: Ticker-only sidebar; feed fills the width

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** ticker-sidebar
**Author:** 10x-Team (Architect + Staff Engineer)
**Supersedes:** ADR-016's 64rem width cap (rest of ADR-016 stands)

## Context
After ADR-016 went live the user found the blank space right of the capped feed worse than long rows, and asked for a ticker-based sidebar to save space.

## Decision
- Remove the `.feed-pane > *` max-width; rows fill the pane.
- Sidebar default 104px (min 88px, max 480px unchanged). A container query on `.watchlist` (≤160px) shows ticker only (name visually hidden, still read by screen readers, and in the hover title), "All" for the all-row, no heading/Group label text, no hover ×. Wider than 160px (by dragging) shows names as before.
- Width storage key changes to `rns-sidebar-width-v2`, so saved 280px widths are ignored once.
- Narrow screens (<900px) unchanged: the folded watchlist is full width and shows names.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Fixed ticker rail, no resizing | Simpler CSS | No way to see names | User kept resizable |
| Ticker first, name after (220px) | Names visible | Less space saved | User chose tickers only |
| Key facts panel in the blank space | Uses space | New feature | User chose fill the width |

## Consequences
### Positive
- ~175px more for filings; no blank strip.
### Negative
- Long rows again on very wide screens (accepted). Remove-by-× only when the sidebar is widened; otherwise via Edit companies.
### Risks
- Trusts with no ticker show a truncated name — mitigated by editing the ticker.
