# ADR-027: Statement build progress in the menu

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** build-progress
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The ESEF build (ADR-026) runs unattended at startup and 02:30 UK; its progress and failures were only in the logs.

## Decision
- `lib/backgroundJobs.js` keeps `esefStatus` in memory: the run in progress (trigger, start, companies done of total,
  current company and period, built/failed counts), the last finished run, and filings that failed (name, period, error,
  link). A second run while one is going is refused (startup still busy at 02:30).
- `GET /api/jobs` (behind the login) returns it with the next scheduled run; `enabled: false` without a database.
- Menu → "Statement builds…" overlay, polled every 3 s only while open (stops on close, Escape or backdrop).

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Store run history in Postgres | Survives restarts, full history | New table for status that matters mostly while running | In-memory is enough; last run is in the logs too |
| Server-sent events | Instant updates | New streaming path, proxies | 3 s polling is cheap and simple |

## Consequences
- Positive: progress and failures visible without Northflank logs.
- Negative: status resets on restart (the startup run then repopulates it).
