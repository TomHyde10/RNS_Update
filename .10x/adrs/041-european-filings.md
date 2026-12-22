# ADR-041: French and Dutch filings alongside the NSM

**Status:** Accepted
**Date:** 2026-12-22
**Feature:** eu-filings

## Context
The user wants annual and half-year reports for watchlist companies listed in France and the Netherlands. ESAP should replace this by July 2027,
so it must be small and easy to delete. Norway is left out: Oslo Bors' terms bar copying except for private use. Source tests:
`../reviews/2026-12-22-eu-filings-phase0.md`.

## Decision
- `lib/filingsFR.js` and `lib/filingsNL.js` each export `fetchFilings(company, from, to)` returning common records. `lib/euFilings.js` picks one by
  country and reads documents; `lib/politeFetch.js` is the only code that calls these hosts (one request at a time per host, 1 s apart, 3 attempts).
- Records are saved in the existing `nsm_filings` rows in the shape the readers already use, plus `country`, `source_type`, `period_end` and
  `language`. Key: `<country>:<source filing ID>`. No new filing store.
- `watchlist_companies` gains `country` (default GB) and `source_id`: the AMF company ID for France, the exact filed name for the Netherlands.
- France uses two sources: the AMF database for universal registration documents, info-financiere for the rest. If one fails, the other's
  filings are saved, but the refresh time is not moved on, so the next run asks again from the same point.
- Readers never call these sources; only the scheduled refresh and add_company do.
- Documents read are kept in a small table (`eu_documents`), so none is downloaded twice.
- ESEF statement builds, factors and prices stay UK only.

## Alternatives considered
| Alternative | Why not |
|---|---|
| filings.xbrl.org | Late or missing recent filings |
| A paid aggregator | Outside service and cost for two countries |
| AMF RSS feed only | 100 items at most, no document links; the site's own search gives one complete answer per company |
| A separate EU table | Every reader (feed, digests, search) would need a second path |

## Consequences
- The feed, digests and push include the European companies on the watchlist, like any other.
- The AMF search is the site's own page backend: public, but undocumented. A changed shape is reported as a failure, never as no filings.
- The AFM states no time zone; its times are read as Amsterdam time.
- To remove: see the README section.
