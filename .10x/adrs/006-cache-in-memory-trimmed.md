# ADR-006: In-memory cache in front of Postgres; store only used fields

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** perf-security-pass
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Review finding O1: every page load reads all 21 companies' cached NSM rows from
Postgres twice (`/api/reports`, `/api/due-dates`), about 18,900 filings and
12.7 MB of JSON, parsed each time; each stale row is rewritten in full. Each
filing has 29 fields but the app reads 11. O5: rows only ever grow. O4: each
normalised report also carries `raw`, an unused full copy of the filing.

## Decision
- `readCache` serves from an in-process `Map` first; Postgres is read only on a
  miss (after a restart) and the result is kept in memory. `writeCache` updates
  both. One process on Northflank, so the copies can't disagree.
- Filings are trimmed to the 11 used fields when fetched, and old untrimmed rows
  are trimmed on read, so they shrink on their next write.
- Items older than 5 years + 31 days are dropped on write (longest window is 1,825 days).
- `normalise()` stops attaching `raw`.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Normalised `nsm_filings` table, query by date | Reads only what's needed | Schema migration, rewrite of cache logic | Too large for the gain at 21 companies |
| Memory only, drop Postgres cache | Simplest | Every deploy refetches ~38 MB from NSM | Postgres keeps restarts cheap |
| Trim fields only | Small change | Still 6 MB parsed twice per page load | Halves the cost, doesn't remove it |

## Consequences
### Positive
- Page loads stop reading Postgres; memory use ~6 MB for the cache.
### Negative
- A second instance (scale-out) would need cache invalidation. Not planned.
### Risks
- A field the app later needs must be added to the kept list, or it will be missing from cached filings until they're refetched.

## Dependencies
- Builds on ADR-002/003 (cache TTL, paging). Constrains: running more than one instance.
