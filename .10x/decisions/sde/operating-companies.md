# SDE — operating-companies (ADR-011)

**Date:** 2026-12-19

## Built
- Server (`a9d4dff`, `a8a6a7c`): `kind` column and validation, MCP `kind`; `GET /api/lookup` (name search, 10-min cache, 500-entry cap);
  Form 8.3/8.5, Irish Takeover Panel and Disclosure Table added to `EXCLUDED_TYPES`; `fetchForLei` continues past the
  register's 10,000-result cap by moving `submitted_date.to` back; `exclude` parameter on `/api/reports` and `/api/feed`.
- Page: `KINDS` table in `app.js` (chips, routine types, wording per kind), `state.kind` (URL `kind=company`, localStorage
  `rns-kind`), `selectKind()`/`applyKind()`, top-bar switch, kind-filtered watchlist/feed/edit list, routine filter inside
  `chipAndGroupFiltered()` (so feed, counts, new section, Mark all as seen and CSV all follow it), "Show routine filings"
  (`rns-show-routine`), RSS link sends `exclude` (also kept beside the sealed `v` token).
- Add dialog: Trust/Company radio (defaults to current view), name search (3+ chars, 300 ms debounce, stale answers
  dropped by sequence number), LEI box and bulk paste take the chosen kind; an LEI under the other kind gets a
  `confirm()` and is moved. Import keeps a file's `kind`. Digest overlay rows carry a Trust/Company label.

## Deviations
- Edit companies lists only the current kind (spec silent; matches "each kind has its own watchlist").
- Group dropdown lists groups from both kinds; filtering still only applies within the current kind.
- Lookup error for a non-JSON register answer reads "Failed to reach the NSM search API" (minor wording).
- Legacy shared links (`leis=`) still add trusts.

## Debt
- Routine type names and four company chip names are unverified guesses (see spec §3).

## Fix (2026-12-19, after go-live)
- User added "HSBC" and saw no results: the lookup's top match was HSBC Bank plc (bond subsidiary, debt notices only);
  HSBC Holdings plc ranked third. Lookup now ranks filers with a listed-equity filing type (voting rights, buybacks,
  PDMR dealings, dividends, results, trading statements) first, then by filing count. Checked on the real register:
  hsbc, tesco, barclays, bp, rolls-royce, lloyds, helios, merchants trust all put the listed parent first.
- "Still not loading" (HSBC Holdings, Shell): data loaded; neither had results in the 30-day window, so the Results chip
  was empty. Empty filtered views under 12 months now say "Try a longer period". Also found: a watched company's feed
  carried other companies' "Holding(s) in Company" notices naming it as shareholder (75 of HSBC's 320 a year); these
  are now dropped on read. Other related-party filings stay (trusts rely on joint circulars and FCA suspension notices).
- Shell history showed "0 filings" under a full activity chart: the top-bar search carries into history mode (by design,
  ADR-008) and still held text. The empty message now names the search and offers "Clear search".
- Side-panel remove (user request): × on each watchlist row (shown on hover/focus, always on touch screens), with a
  confirm; shares `removeCompany()` with Edit companies. Defaults from `config/watchlist.js` now only seed an empty
  watchlist; before, every load re-added a removed default, which would have undone the removal.
