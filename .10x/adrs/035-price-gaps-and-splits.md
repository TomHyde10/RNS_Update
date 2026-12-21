# ADR-035: Price gaps filled behind the splash; moves adjusted for splits

**Status:** Accepted (amends ADR-034's fetching rules)
**Date:** 2026-12-21
**Feature:** price-feed
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
ADR-034 filled at most 5 missing weekdays and ran after the refresh, unseen. The user wants every empty date filled
at startup behind the splash screen, and share splits not to show as huge moves.

## Decision
1. The price step runs inside every filing refresh (startup, 07:15, 13:15), after the filings, behind the splash
   ("Updating prices: n of m requests"). Up to date costs nothing.
2. It fills every weekday of the last 5 years that has no close and isn't in `price_days` (weekdays EODHD has
   answered for, so bank holidays aren't asked again): one whole-exchange call per day, or one call per code from the
   first empty day when that is cheaper (more than ~4 days for ~370 codes). The newest day isn't marked when EODHD
   answers with an earlier day: it may not be published yet.
3. Stored closes stay as traded. `price_splits (code, date, ratio = new/old shares)`; every move multiplies the close by
   the splits since the previous close. Splits are fetched once per new code (1 call), and for any fetched day that
   moved 20% or more either way (1 call per code).
4. Dividends are not adjusted: an ex-dividend drop is a real move.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Store EODHD `adjusted_close` | No split table | Restated backwards at every later split/dividend; stored history goes stale | Would need re-fetching history |
| Whole-exchange splits per day | Catches every split | 100 calls a day, doubling spend | 20% check costs 0-2 calls |
| Keep the 5-day cap, run unseen | Shorter splash | Longer outages leave holes; page shows before prices | User asked for full fill behind the splash |

## Consequences
- First deploy: splash stays up for about 2 x 367 calls (closes + splits), a minute or two.
- A split that moves the price less than 20% is missed; real splits and consolidations move it far more.
