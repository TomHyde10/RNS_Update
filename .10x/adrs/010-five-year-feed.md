# ADR-010: 5-year periods on the page, served from the saved cache

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** five-year-feed
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants the period dropdown to go up to 5 years, using Postgres so the FCA
isn't asked again every time. The per-LEI Postgres cache with delta top-ups
(ADR-002, ADR-006) already exists; the page was capped at 365 days.

## Decision
- `MAX_WINDOW_DAYS` = 5 × 365 for every caller (page, RSS, MCP). New options:
  6 months, 12 months, 2 years, 5 years. History mode covers max(12 months, period).
- The existing cache is the store: one deep fetch per company the first time a
  longer period is asked for, then only delta top-ups.
- A top-up that brings nothing new updates `fetched_at` only (`touchCached`), instead
  of rewriting the company's whole JSONB history.
- The page draws 300 rows at a time ("Show more"); RSS keeps the newest 200 items.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| A filings table (one row per filing) with SQL date filters | Smaller writes, queryable | Migration of the cache, new store code, two sources of truth during change-over | The JSONB-per-LEI cache already does the job at 24 trusts; touch-only fixes the write cost |
| Longer TTL for the page | Fewer FCA calls | "New since last visit" gets slower to show filings | Kept 10 min; it's an env var if wanted |

## Consequences
- Positive: long periods with no new infrastructure; fewer Postgres writes than before.
- Negative: first 5-year load per company is slow (several NSM pages); a 5-year
  response can be several MB before gzip.
- Risk: very busy issuers past NSM's 10,000-result paging limit (none on this watchlist).
