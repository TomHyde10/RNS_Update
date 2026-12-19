# ADR-003: Page through NSM; exclude NAV filings app-wide

**Status:** Accepted (retrospective, written during discovery)
**Date:** 2026-12-19
**Feature:** rns-update
**Author:** 10x-Team (Architect + Staff Engineer)

## Context
Each company fetch asked NSM for at most 1,000 newest filings. Daily-NAV trusts
hit that in ~2 years, so long windows silently truncated. The user wanted MCP
to search 5 years back and said NAV announcements have no value.

## Decision
- `fetchForLei` pages 1,000 at a time (`from` offset, verified live), stopping at
  end of history or once a page passes the window start; hard limit 10,000
  (Elasticsearch `max_result_window`). Any failed page fails the fetch.
- `resultsPerCompany` is uncapped because it is the cache's depth key; a cap made
  every long window look equally deep.
- `Net Asset Value(s)` filtered on fetch and on cache read (`EXCLUDED_TYPES`), and
  removed from UI category lists.
- MCP `search_reports` accepts up to 1,825 days; the web app stays at 365.

## Alternatives Considered
| Alternative | Pros | Cons | Why Not |
|-------------|------|------|---------|
| Raise cap only | Trivial | Still truncates heavy filers | Incomplete results |
| Filter NAV server-side in the NSM query | Fewer bytes | Criteria name unverified | Risky on an undocumented API |
| Hide NAV in UI only | Smaller change | Still in digests, feeds, MCP, cache | User asked to remove it from the app |

## Consequences
### Positive
- Complete history for long windows; due-date estimates get full 5-year coverage.
### Negative
- First long-window fetch per company costs 2–3 NSM requests.
### Risks
- NSM is undocumented and may rate-limit paging. Mitigation: cache + delta fetch.

## Dependencies
- Depends on NSM honouring `from`. Constrains: re-adding NAV means removing it from `EXCLUDED_TYPES`.
