# ADR-029: Persistent build log, readable over MCP

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** build-log
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The nightly ESEF build (ADR-026) already skips filings with saved statements, but its failures lived in memory: retried
after every restart and invisible to Claude. The user wants a log, readable over MCP, of what can't be completed.

## Decision
- Table `build_log` (lei, filing_url PK; kind, period_end, filed, status, error, attempts, first_seen, last_tried):
  `failed` (server couldn't read an ESEF filing), `needs_claude` (PDF annual reports, half-years), `plan_failed`
  (filing list couldn't be fetched; filing_url '').
- Each run: a company's plan replaces its `needs_claude` rows and clears `plan_failed`; failures upsert with attempts+1.
- Failed filings are never retried by the nightly job; Claude can retry with `build_statements`.
- Reads leave out any filing that has saved statements (join on `reported_statements`), so no clean-up hooks.
- MCP `get_build_log` (read-only): grouped by company with counts; by leis/tickers and status.
- The panel's failed list reads the same log, so it survives restarts.
- A log write that fails is logged and never stops a build run.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Retry failures each night | Picks up builder fixes | Same download + memory nightly for known-bad filings | Claude can retry on demand |
| Compute "needs Claude" live from plans in the MCP tool | No stored rows | One NSM plan per company per call | The nightly run already has them |
| Delete rows when statements are saved | Smaller table | Hooks in every save path | The join is simpler and can't drift |

## Consequences
- Positive: Claude can ask what's left and work through it; failures stop being re-downloaded.
- Negative: a builder fix doesn't retry old failures by itself (ask Claude, or delete the rows).
