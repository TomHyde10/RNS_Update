# Security — as-written-statements (ADR-024), 2026-12-21

- `build_statements` and `save_statements` are write tools: hidden and refused unless `MCP_ALLOW_WRITES`.
- `readEsef` fetches only `https://data.fca.org.uk/artefacts/...zip`, no redirects, 60 MB cap; zip entries parsed in memory,
  nothing written to disk (no zip-slip surface).
- LEI must be a watchlist company of kind `company`.
- `save_statements` input is validated at the boundary (dates, currency, scale, column/line counts, kinds, numeric values,
  sums); `.zip` URLs refused there.
- The page renders labels with the existing escaping helper; no new HTML sinks.
- Risk accepted: a large ESEF package costs ~350 MB RAM for under a second; a write-token holder could call it repeatedly
  (cache of 20 results limits repeats of the same URL).
