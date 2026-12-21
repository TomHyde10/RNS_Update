# ADR-028: Pause and resume the ESEF statement builds

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** build-progress
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants to stop the ESEF builds (ADR-026) from the Statement builds panel (ADR-027) and start them again.

## Decision
- A pause flag in `lib/backgroundJobs.js`. The run checks it before each company and each filing: the filing being
  built finishes (a download can't be cut cleanly), then the run waits until resumed and carries on where it was.
- A run that starts while paused (02:30) waits before its first company, so nothing is skipped.
- `POST /api/jobs/esef` `{ action: 'pause' | 'resume' }`, behind the login, JSON only (so not callable cross-site).
- Panel: one Pause/Resume button; status "Pausing after this filing…", "Paused", "Running" or "Idle".
- The flag is in memory: a restart clears it and the startup build runs.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Cancel instead of pause | Simpler state | Loses place; next run redoes plans | User asked to resume |
| Persist pause in Postgres | Survives deploys | New settings row | Not asked; offered to the user |
| Abort the filing in progress | Stops at once | Half-read download, wasted fetch | A filing takes under a second to build |

## Consequences
- Positive: the user controls when the server spends memory and FCA requests on builds.
- Negative: a deploy while paused resumes building (startup run).
