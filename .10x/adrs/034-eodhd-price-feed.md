# ADR-034: Daily closing prices from EODHD, stored in Postgres

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** price-feed
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants prices beside filings, in the sidebar, on the company page and through MCP, using as few of a
100,000/day EODHD allowance as possible. The app refreshes filings at startup and twice each weekday (ADR-031).

## Decision
1. One table, `price_closes`, keyed by EODHD code and date; all reads come from it.
2. Prices are brought up to date after each FCA refresh: a whole-exchange call per missing weekday (100 calls, at most
   5 days), and a one-call 5-year history for any watched code with no rows. Up to date costs nothing.
3. Moves are computed from stored closes (whole-exchange rows have no previous close).
4. Currency is stored as EODHD gives it (GBX, USD, EUR); nothing is converted.
5. The feed's reaction for a filing is the first stored trading day on or after its UK date, moved a day when it was
   published at or after 16:30.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| One `eod/` call per ticker per day | Simple, gives any range | 367 calls/day vs 100 | Bulk is cheaper and one request |
| Bulk with `symbols=` | Rows include previous close | 100 + 1 per ticker (467) | Previous close is in our own history |
| Latest close only | Smallest table | Feed can't show a filing's reaction | User chose history + backfill |
| Fetch on page load | Always fresh | Calls scale with visits | User asked for sparing use |

## Consequences
### Positive
- About 100 calls a weekday; redeploys cost nothing once up to date.
### Negative
- Closes only; prices lag a day in the morning. Splits make one day's move wrong (raw closes).
### Risks
- EODHD's bulk endpoint isn't on the free plan; the user has a paid allowance.
- A wrong ticker silently matches another listing (one watchlist ticker matched an ETF); the panel lists types.

## Dependencies
ADR-009 (ticker rule), ADR-031 (refresh schedule), ADR-026 (Background jobs panel).
