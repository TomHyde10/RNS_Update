# ADR-025: Claude can find and add watchlist companies over MCP

**Status:** Accepted
**Date:** 2026-12-21
**Feature:** mcp-add-company
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Companies are added in the web app only (sidebar name search → LEI, ADR-011). The user wants Claude to add them over
MCP, looked up by LEI or name, so extraction can start without leaving Claude.

## Decision
- `lookupCompanies` (NSM register search) also accepts an LEI: it goes in the register's LEI slot instead of the name slot.
  The sidebar search gains this too.
- MCP `find_company` (read-only): name or LEI → up to 8 NSM filers with LEI, register name, filing count, last filing,
  whether they file as a listed share issuer.
- MCP `add_company` (write, `MCP_ALLOW_WRITES`, needs `DATABASE_URL`): `lei`, `kind` (trust | company), optional
  `ticker`. The LEI must be found on the NSM; the name is the register's. Single-row insert (`watchlistStore.addCompany`,
  ON CONFLICT DO NOTHING), so it can't race the app's full-list save into deleting rows. Already on the list → returned
  unchanged with `added: false`.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| GLEIF LEI API | Every LEI worldwide | Knows nothing about NSM filings; a valid LEI may never file | Watchlist is only useful for NSM filers; NSM lookup already exists |
| Reuse `replaceCompanies` (full list) | No new store code | Read-modify-write race with the page can drop rows | Single insert is safer and as short |

## Consequences
- Positive: Claude can go from "add Tesco" to an extraction plan in one conversation.
- Negative: the page picks the new company up on its next load of `/api/companies`.
- Risks: a write-token holder can add companies (same trust level as saving figures).
