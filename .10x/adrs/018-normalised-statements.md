# ADR-018: Normalised financial statements for operating companies

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** normalised-statements
**Extends:** ADR-012 (Claude extracts, MCP stores)

## Context
The user wants annual and half-year results pulled from the NSM, extracted, and turned into normalised statements.
User choices (2026-12-20): operating companies only; "normalised" means one-off items stripped out; stored in this app;
annual figures from ESEF tags, half-years read by Claude.

Findings: UK annual reports are on the NSM as ESEF zips (inline XBRL). Primary statements are tagged with IFRS concepts
(Tesco, Shell and Unilever checked); one-off items are not tagged in a common way (Tesco uses its own axis), so they
can't come from tags. Half-years have no ESEF; some companies (Tesco) give full half-year statements only in a PDF.

## Decision
- Fixed 37-line template (income statement, balance sheet, cash flow), each line with the IFRS concepts tried in order.
- `lib/esef.js`: unzip (no dependency), regex iXBRL reader, consolidated (no-dimension) facts for the latest period.
- MCP `save_statements`: for an ESEF zip the server's tagged values win over Claude's; Claude fills gaps and supplies
  the one-off adjustments from the company's APM reconciliation. Half-years: Claude supplies everything.
- Normalised = reported + adjustments (minus their tax), computed on read by `normalise()`, never stored.
- Table `filing_statements`, one row per (lei, filing_url), overwrite on resave (as ADR-015). Statements tab on the page.

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| Claude reads everything | Copying 37 numbers per period by hand when the tags already hold them |
| Server parses half-year text too | Layouts differ per company; brittle |
| Arelle / an XBRL library | Python or a heavy dependency for what a 100-line reader does on these files |
| Store normalised figures | They'd drift from the inputs when an adjustment is corrected |

## Consequences
- Positive: annual statements are exact copies of the tags; one-offs are visible line by line.
- Negative: half-years whose statements are only in a PDF get headline lines only, until PDFs can be read.
- Risks: a company tagging a concept differently leaves a line blank (Claude fills it; the gap list is returned);
  a mis-signed adjustment from Claude skews normalised profit (each adjustment is shown on the page).
