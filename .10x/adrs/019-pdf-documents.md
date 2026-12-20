# ADR-019: get_document reads PDF filings

**Status:** Accepted
**Date:** 2026-12-20
**Feature:** pdf-documents
**Amends:** ADR-012 ("HTML filings only; PDFs refused")

## Context
Some half-year statements are only in the PDF filed alongside the announcement (Tesco), and full annual
reports are often PDFs. ADR-018 left those unreadable.

## Decision
- `pdfjs-dist` (Mozilla, pure JS, no native build) turns PDFs into text in `lib/pdfText.js`: items on one baseline
  form a line, gaps over 10pt become tabs, `[page N]` markers between pages.
- `get_document` gains `offset` (paging, 200,000 characters per call) and `find` (start at a match), because a full
  annual report is over a million characters. Full text is cached (20 documents, 10 minutes).
- PDF cap 40 MB (HTML stays 5 MB). Scanned PDFs without a text layer are refused with a message.
- Node raised to 22.13+ (Dockerfile `node:22-alpine`, `engines`): every current pdfjs-dist needs it; Node 18 is end of life.

## Alternatives Considered
| Alternative | Why Not |
|---|---|
| pdf-parse | Wraps an old pdfjs; same dependency underneath, less control over layout |
| poppler `pdftotext` | Native binary in the image; buildpack builds wouldn't have it |
| OCR for scanned PDFs | Heavy; results filings carry a text layer |

## Consequences
- Positive: half-year and annual PDFs readable; tables keep their columns.
- Negative: ~38 MB dependency; a 26 MB annual report takes ~5 s and ~350 MB of memory while parsing.
- Risk: a Northflank instance with little memory could be killed on a very large PDF; the 40 MB cap limits it.
