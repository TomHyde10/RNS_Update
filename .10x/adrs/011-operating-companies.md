# ADR-011: Operating companies alongside trusts

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** operating-companies
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants to follow regular UK-listed operating companies as well as investment
trusts and switch between them. Their filings differ (trading statements, deals, board
changes; heavy buyback and dealing noise), and some issuers file 5,000+ times a year,
mostly takeover dealing disclosures about other companies. Spec:
`specs/2026-12-19-operating-companies-design.md`.

## Decision
- A `kind` (`trust` | `company`) per watchlist entry; one page with a Trusts | Companies
  switch; chips and routine filtering chosen per kind from a table in `app.js`.
- Takeover dealing disclosures (Form 8.3, Form 8.5, Irish Takeover Panel, Disclosure
  Table) join `EXCLUDED_TYPES`.
- Deep fetches continue past the register's 10,000-result limit by re-querying with
  `submitted_date.to` = oldest filing seen.
- Name search via the FCA register's own company-name criterion (`GET /api/lookup`).

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Reuse groups | No code | Trust chips for companies, no real switch | User chose kind |
| Separate companies page | Clean split | Duplicates feed/history/seen code | Same engine fits |
| GLEIF name search | Official LEI source | Subsidiaries outrank listed parents; new outside service | Register search returns only filers |
| Keep Form 8s as routine | Nothing dropped | Cache bloat; 10k cap truncates busy issuers | User chose drop |

## Consequences
- Positive: one engine, both universes; smaller cache; full 5 years for busy issuers.
- Negative: chip category names partly unverified (fall into Other if wrong).
- Risks: name search relies on the undocumented register API, like the rest of the app.
