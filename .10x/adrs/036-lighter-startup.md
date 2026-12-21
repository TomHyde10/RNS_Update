# ADR-036: Lighter startup: fresh companies skipped, prices not awaited, targeted startup build

**Status:** Accepted (amends ADR-029 and ADR-031; ADR-035's "behind the splash" stands)
**Date:** 2026-12-21
**Feature:** startup-optimisation
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
After the price feed (ADR-034/035) shipped, no statement build ran: the startup build waited for the refresh,
which waited for the EODHD step, which had no request timeout. Startup also re-asked the NSM for every company even
after a redeploy minutes after a refresh, and re-planned all ~367 companies (an NSM read each) before building.
A failure was skipped for good, so builder v2 never retried v1's 268 failures on its own. Each of the seven stores
held its own Postgres pool (up to 70 connections).

## Decision
- Startup refresh skips companies whose `nsm_refresh.fetched_at` is under an hour old.
- The price update starts when the filing refresh ends but isn't awaited. The splash still covers it
  (`refreshState` reports the price step); digests, push and the startup build go ahead.
- Startup build targets only statements from an older builder (`statementsStore.outdated`) and logged failures from
  an older builder; it plans no company. The 02:30 run plans every company, as before. A run that planned every
  company records `build_state.planned_at`; if that is missing or over a day old (a missed 02:30, the first deploy),
  startup plans every company instead.
- `buildLogStore.failedUrls(version)` skips only failures by the current builder or later, so a new builder version
  retries older failures automatically (nightly via the plan, startup via the targets). Retry failed and Rebuild
  stay as they were.
- One shared pool in `lib/db.js` for every store.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Keep startup planning every company | Finds new filings at once | ~367 NSM reads before the first build | New filings arrive at most a day later at 02:30 |
| Await prices but with timeouts only (55020cb) | Simpler | Builds and alerts still wait up to 5 min | The splash already shows the price step |
| Keep failures skipped until Retry | User decides | Old-builder failures never retried | Same as Rebuild outdated, which already runs nightly |

## Consequences
### Positive
- Builds and alerts start minutes sooner; a quick redeploy costs few NSM calls; one Postgres pool.
### Negative
- A filing new since 02:30 waits until the next 02:30 to be built (or the next startup after a missed one).
- After a builder version bump, the next runs retry every older failure (268 today) once.
### Risks
- The price step and the ESEF build now run together; both are light (EODHD HTTP; one build at a time).
