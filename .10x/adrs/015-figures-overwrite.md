# ADR-015: Re-saving key figures overwrites; no history kept

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** figures-overwrite
**Author:** 10x-Team (Architect + Staff Engineer)
**Supersedes:** ADR-012's "Replace, keep old" resubmission rule

## Context
The user wants a re-save of a filing's figures to replace the old values outright (re-saving Merchants for ADR-014).

## Decision
`saveFigures` deletes the row for (lei, filing_url) and inserts the new one in one transaction. Superseded rows left
from ADR-012 are deleted once at schema setup. `include_history` is removed from `get_figures`. The
`superseded_at` column and partial unique index stay (harmless; dropping them is a separate migration nobody needs).

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Keep history, hide it everywhere | Undo possible | Table grows; user doesn't want it | User asked for overwrite |

## Consequences
- A bad extraction can't be undone from the DB; re-run Claude on the filing instead (figures are re-extractable).
