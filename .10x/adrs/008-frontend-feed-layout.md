# ADR-008: Frontend as a filtered all-types feed with history mode

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** frontend-refresh
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The page loads only the selected report types per request, shows trust
history in a modal with its own fetch path, and marks filings seen on load.
The user wants a feed of every type with instant type filtering, history
inside the page, and "new" that persists (spec 2026-12-19).

## Decision
- `/api/reports` and `/api/feed` accept `all=1`: categories are ignored and
  every non-NAV filing in the window is returned as `reports` (normalised:
  watchlist name, id, type, url). `scannedItems` is omitted with `all=1`.
- The browser holds one loaded set per (days, trust) and derives everything
  else from it: chips, search, group, unseen counts. Switching chips or
  searching makes no request.
- History mode is the same feed with `leis=<one LEI>&days=365&all=1`, grouped
  by month. The history modal and its separate cache are removed.
- Seen state: unchanged storage (`/api/seen` or localStorage); writes happen
  on link open and "Mark all as seen", not on load. First visit with an
  empty seen set still marks everything seen.
- State lives in the URL (`trust`, `type`, `days`, `q`, plus the existing
  `v` view token); `popstate` re-renders.
- Removed: `/api/due-dates` + `lib/dueDates.js`, `/api/calendar.ics` +
  `lib/buildIcs.js`, `/api/notify` + `lib/sendNotification.js` +
  `findReport`, and their frontend.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Keep per-category requests, chips re-fetch | No server change | A request per chip click; "Other" can't be expressed as categories | Slower and can't do Other |
| Use `scannedItems` as the feed | No server change | No ids (seen keys break), raw company names, 2× payload alongside `reports` | Wrong shape |
| Framework (React/Vite) | Structure | Build step, full rewrite | User chose plain JS |

## Consequences
- Positive: instant filtering; one code path for feed and history; ~1,000 fewer frontend lines.
- Negative: an all-types 90-day load is larger than a 2-category one (bounded: ~20 filings/trust/month).
- Risks: unseen set grows (cap stays MAX_SEEN=1000, oldest dropped); encrypted view links keep their categories but the page shows all types — acceptable, links still open the right trusts and period.
