# ADR-031: One scheduled FCA refresh, site locked behind a splash screen

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** scheduled-refresh
**Author:** 10x-Team (Architect + Staff Engineer)
**Supersedes:** the feed cache rule and warm-up of ADR-026, and ADR-002 (MCP 1-hour cache)

## Context
Filings were refreshed from the NSM in many places: the feed (10-minute TTL for one company and the ↻ button),
the twice-daily warm-up, MCP (1 hour), push (polled every minute), digests and RSS. The user wants one rule:
refresh at startup (each redeploy) and at the current times (07:15, 13:15 UK weekdays), and nobody uses the site
while a refresh runs; its progress is shown on a splash screen.

## Decision
- `refreshAll` (lib/backgroundJobs.js) refreshes every watchlist company (enabled or not), 8 at a time, through
  `refreshCompany` (lib/fetchReports.js): a delta fetch when cached, else the whole history back `REFRESH_DAYS`
  (8 years, fixed so cached depth doesn't fall behind daily). One run at a time; progress in `refreshStatus`.
- Readers never refresh: `fetchReports`' default max age is infinite (NSM_CACHE_TTL_MINUTES only as an override,
  used by tests). A company not cached (or cached shallower than asked) is still fetched when asked for.
- A company added (PUT /api/companies with a new LEI, MCP add_company) is refreshed at once (user's choice).
- Push, digests and RSS read the cache (user's choice): alerts arrive after each refresh.
- `GET /api/refresh` -> { running, last, next }. The page waits on it before loading (splash with progress bar
  and "N of M companies refreshed (k failed)", polled every 2 s) and checks every 30 s while open; after a
  refresh it reloads its data. MCP is not locked.
- The startup ESEF build waits for the startup refresh.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Lock only on redeploy | Site usable at 07:15/13:15 | Two rules; partly refreshed data visible | User chose every refresh |
| Server returns 503 for data APIs during a refresh | Also locks API clients | Every fetch site in app.js needs handling; MCP would need an exception | Page-side gate is enough for one user-facing page |
| Keep alerts near-real-time | Faster push | FCA hit outside the schedule | User chose cache only |

## Consequences
### Positive
- One place talks to the FCA on a schedule; memory and FCA load are predictable.
### Negative
- The first refresh after this deploy re-fetches every company's full history once (cached depth was shallower).
- Push alerts lag by up to the gap between refreshes.
### Risks
- A hung refresh keeps the site locked; each NSM request has a timeout, so a run always ends.
