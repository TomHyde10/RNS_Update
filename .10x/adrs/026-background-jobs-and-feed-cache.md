# ADR-026: Background cache warm-up, nightly ESEF build, feed served from cache

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** background-jobs
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
With 300+ companies, refreshing every stale company whenever the feed loads means hundreds of NSM requests per page
view. ESEF statements (ADR-024) only got built when Claude asked.

## Decision
- **Feed rule (user's):** `/api/reports` for several companies is served from the cache however old; companies never
  cached, or cached too shallow for the window, are still fetched. One company's page refreshes past the 10-minute TTL.
  `refresh=1` (the Refresh button and Retry) refreshes too. Auto-refresh re-reads the cache. RSS, digests, push and MCP
  keep their own rules.
- **Warm-up:** 07:15 and 13:15 UK on weekdays, every enabled company, two per request so it uses at most 2 of the
  8 NSM slots.
- **ESEF build:** at startup and 02:30 UK, every enabled operating company's `server_can_build` filings, one at a time,
  same code as MCP `build_statements`. A failing filing is skipped until restart. Needs `DATABASE_URL`.
- Self-rearming `setTimeout`s (like the digest scheduler), UK wall-clock times via `Intl` (`Europe/London`).
  `BACKGROUND_JOBS=0` turns both off; never run under `node --test`.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Warm every 10 min, always | Always fresh | ~43k NSM requests/day at 300 companies | User chose twice daily |
| External cron (Northflank job) | Separate process | Second deploy target, same code | One process is simpler |
| Persist failed ESEF filings | No nightly retries | Table + cleanup | Few failures expected; revisit if logs show repeats |

## Consequences
- Positive: feed loads cost no NSM calls once cached; statements appear without asking Claude.
- Negative: the feed can show filings up to a warm-up old (morning or lunchtime) until a company is opened or Refresh is
  pressed.
- Risks: ESEF build memory (~350 MB peak per large filing) now also at every deploy; warm-up errors only logged.
