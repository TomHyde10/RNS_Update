# ADR-009: Ticker per company

**Status:** Accepted
**Date:** 2026-12-19
**Feature:** company-tickers
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
The user wants a searchable ticker (e.g. MRCH) for each watched LEI. The FCA NSM
has no ticker or ISIN field, so tickers can't come from filings.

## Decision
- `ticker` is a company field alongside `name` and `group`: a `ticker` column on
  `watchlist_companies` (`ADD COLUMN IF NOT EXISTS`, default `''`), validated on
  `PUT /api/companies` (upper case, `A-Z 0-9 .`, up to 12 characters, else blank).
- Defaults live in `config/tickers.js` (LEI → ticker). A company with a blank
  ticker shows the default. `/api/watchlist` returns the map as `tickers`.
- The page shows tickers in the watchlist and on feed rows, matches them in search,
  and edits them in Edit companies.
- MCP: `list_companies` returns `ticker`; `search_reports` accepts `tickers`.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|---|---|---|---|
| Look tickers up from an external API (OpenFIGI, GLEIF→ISIN→exchange) | Automatic for new companies | New dependency, network host, API key, rate limits | Overkill for ~24 trusts that change rarely |
| Defaults only in config, no editing | Smallest | Every change needs a deploy | The user adds companies from the page |

## Consequences
- Positive: search and MCP can use tickers; no external dependency.
- Negative: tickers are maintained by hand; clearing a ticker that has a default
  shows the default again.
- Risk: a wrong default. Mitigation: editable in the page; defaults listed in the
  handoff for the user to check.
