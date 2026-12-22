# ADR-047: French filings come from info-financiere, matched on LEI or ISIN

**Status:** Accepted
**Date:** 2026-12-22
**Feature:** eu-filings (amends ADR-041)

## Context
The user wants the 328 main-market Paris companies watched. ADR-041 took registration documents from the AMF, matched on an AMF ID the user
confirms, because info-financiere seemed not to have them. It does: they carry two codes, `["300005", "003000"]`, which an exact match on `003000`
missed. Also, 206 of 2,286 reports since January 2025 have no LEI, and some have an old one (AXA), so LEI alone misses reports of 48 of the 328.

## Decision
- info-financiere supplies every French report, matched on LEI or on the ISIN stored as `source_id`. The LEI and ISIN pair comes from ESMA's register.
- An AMF ID as `source_id` still works (LVMH): its registration documents then come from the AMF, which has the PDFs.
- A refresh of up to 31 days asks once for all of France and shares the answer, so more companies don't lengthen the refresh and its splash screen.

## Alternatives considered
| Alternative | Why not |
|---|---|
| Match 328 AMF IDs by name | Needs the user to confirm each; subsidiaries share names |
| Drop the AMF source | LVMH would lose its PDFs, the only readable text of the full document |

## Consequences
- Companies without an AMF ID have registration documents as figures only, not text.
- Foreign companies listed in Paris that report in another country are not covered.
