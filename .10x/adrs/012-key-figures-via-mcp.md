# ADR-012: Key figures extracted by Claude, stored through MCP

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** key-figures
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants Claude to pull filings through the MCP connector, extract key figures, and send them back for storage,
then see them on the site (history table, trend lines, CSV) and read them back through Claude. The MCP server has been
read-only since ADR-001; the token is the access control and Anthropic's IP ranges are shared (ADR-007).

## Decision
- Three MCP tools: `get_document` (server fetches an FCA artefact URL and returns text), `save_figures` (write, listed
  only when `MCP_ALLOW_WRITES=1`), `get_figures` (read).
- Fixed core figure ids per kind plus up to 20 named extras; every value carries a unit from a closed list.
- Postgres table `filing_figures`, append-only: a save supersedes the current row for (lei, filing_url) in one
  transaction; nothing is deleted. Database required; no in-memory fallback.
- Validation is pure code in `lib/figures.js`; storage in `lib/figuresStore.js`, same pattern as the other stores.
- Page reads through `GET /api/figures` behind the existing login; history page table with SVG trend lines; CSV.
- HTML filings only; PDFs refused with a pointer to the results announcement.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Free-form name/value figures | Flexible | Names drift; periods don't compare | User chose fixed core + extras |
| Claude fetches FCA links itself | No server change | Depends on Claude's web tools and their reach | Less reliable across clients |
| Overwrite on resubmit | Simplest table | A bad extraction loses the good value | User chose keep-old |
| Separate write token | Stronger split | Second connector needed | User chose a switch on the same token |
| Server-side extraction (parse filings) | No Claude needed | Brittle per-company parsing | Out of scope; Claude does the reading |

## Consequences
### Positive
- Figures become queryable and comparable without re-reading documents.
- Writes are opt-in and can only add or supersede figure rows.
### Negative
- First write path on the MCP endpoint; a leaked token could store wrong figures (kept history limits damage).
- Figures from PDF-only annual reports aren't reachable yet.
### Risks
- Wrong extraction stored as given → each value links to its filing; old rows kept.
- `get_document` as a fetch proxy → strict host/scheme/port allow-list, no redirects, size cap, timeout.

## Dependencies
- ADR-007 (MCP auth), ADR-011 (kind decides the core list), Postgres (`DATABASE_URL`).
