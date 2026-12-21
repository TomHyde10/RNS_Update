# ADR-030: Builder version, Retry failed and Rebuild with a newer builder

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** build-progress
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Failed ESEF builds are never retried automatically (ADR-029). When the builder improves, statements it built earlier
stay as they were. The user wants a Retry failed button and, when the builder's version changes, the option to re-run
statements through the improved builder.

## Decision
- `BUILDER_VERSION` in `lib/esef.js` (1 today), bumped when a builder change changes what it reads.
- `reported_statements.builder_version` (null for Claude's statements; existing ESEF rows set to 1) and
  `build_log.builder_version` on failures.
- `POST /api/jobs/esef`:
  - `retry-failed` takes every failure off the log and runs a build for those companies.
  - `rebuild-outdated` rebuilds ESEF statements with an older version, plus failures logged under an older version,
    for those companies only.
  Both are refused (409) while a run is going and use the normal run (progress, pause).
- Requested rebuilds are tried even if they failed before; if a rebuild fails, the old statements stay.
- Panel: "Builder vN · K statements built by an older version (from vM) [Rebuild with vN]" and "Retry failed (n)";
  the statement picker shows "ESEF vN". Nothing rebuilds on its own.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Rebuild automatically on a version change | No user step | Big download/memory burst on deploy | User asked for an option |
| Version from git commit | No manual bump | Every unrelated commit "outdates" everything | Only builder changes should count |

## Consequences
- Positive: improvements reach old statements when the user chooses; failures can be retried in one click.
- Negative: someone must remember to bump `BUILDER_VERSION` with builder changes (comment beside it).
