# Key figures from filings — design

**Date:** 2026-12-19 · **Feature slug:** `key-figures` · **Status:** approved in brainstorming

## Goal
Claude, through the MCP connector, reads filings, extracts key figures and sends them back to RNS Update for
storage. The site shows them on each company's history page (table and trend lines) and as a CSV; Claude can read
them back to compare periods and companies without re-reading the documents.

## Decisions from brainstorming
- Stored data: key figures only (no summaries, reviews or tags).
- Figure set: a fixed core list per kind plus optional named extras.
- Used in: the history page, back through Claude, a CSV download and trend charts.
- Document access: a new `get_document` MCP tool; the server fetches the filing.
- Resubmission: replace the current values and keep the old ones with a timestamp.
- Writes: off unless `MCP_ALLOW_WRITES=1`; same token and IP check as now.
- PDF reports: not converted in this version.

## Evidence (2026-12-19)
- Filing links from `search_reports` are `https://data.fca.org.uk/artefacts/NSM/<source>/<id>.html`. Fetched from
  the server's network: 200, `text/html`, 8–14 KB for dividend announcements; tags strip cleanly to readable text.

## Design
### 1. `get_document` (MCP, read)
- Input: `url`. Accepted only if it parses as `https://data.fca.org.uk/artefacts/...` (no other host, scheme or
  port; no redirects followed), so the tool can't be pointed at any other address.
- Fetches with the existing NSM timeout. HTML: scripts and styles removed, tags stripped, entities decoded, whitespace
  collapsed. Returns `{ url, title, text, truncated }`, text capped at 200,000 characters.
- PDF (by content type or `.pdf`): returns an error saying PDFs aren't converted yet and to use the results
  announcement instead. Other content types: an error.
- Cached in memory for 10 minutes per URL (bounded, like `/api/lookup`).

### 2. `save_figures` (MCP, write)
Listed and callable only when `MCP_ALLOW_WRITES=1`; otherwise it isn't offered.
- Input: `lei` (must be on the watchlist), `filing_url` (same rule as `get_document`), `period_end` (YYYY-MM-DD, a
  real date, not in the future), `period_type` (`annual` | `half-year` | `quarter`), `figures` (object of core
  figure ids), `extras` (optional array, at most 20, of `{ name ≤ 60 chars, value, unit }`).
- Each figure is `{ value: number (finite), unit }`, unit one of `%`, `p`, `c`, `£`, `$`, `€`, `£m`, `$m`, `€m`.
- Core ids. Trusts: `nav_per_share`, `share_price`, `discount`, `dividend_per_share`, `gearing`, `ongoing_charge`,
  `nav_total_return`, `share_price_total_return`. Companies: `revenue`, `operating_profit`, `pre_tax_profit`, `eps`,
  `dividend_per_share`, `net_debt`. Unknown core ids are rejected (they belong in `extras`); at least one figure or
  extra is required. Which list applies follows the company's `kind`.
- Storage key is (`lei`, `filing_url`). A save inserts a new current row and marks the previous current row for that
  key as superseded, in one transaction. Nothing is ever deleted.
- Returns the stored row, and `replaced: true` if it superseded one.

### 3. `get_figures` (MCP, read)
- Input: optional `leis`, `tickers` or `kind` (as `search_reports`), `include_history` (default false).
- Returns current rows newest period first: `lei`, `name`, `ticker`, `kind`, `period_end`, `period_type`,
  `filing_url`, `figures`, `extras`, `saved_at`; superseded rows too when asked.

### 4. Storage (Postgres)
- Table `filing_figures`: `id` serial, `lei`, `filing_url`, `period_end` date, `period_type`, `figures` jsonb,
  `extras` jsonb, `saved_at` timestamptz, `superseded_at` timestamptz null. Index on (`lei`, `period_end`) and a
  partial unique index on (`lei`, `filing_url`) where `superseded_at is null`.
- Created with `CREATE TABLE IF NOT EXISTS` at startup, like the other stores. Without `DATABASE_URL` the tools
  return "Key figures need the database (DATABASE_URL)." and the page section is hidden.

### 5. Site
- `GET /api/figures?leis=` (behind the existing login): current rows for those LEIs.
- History page: a "Key figures" section under the activity chart when the company has any. One column per period
  (newest left, labelled by period end and type), one row per figure (core in list order, then extras by name), each
  value linking to its filing. A small trend line per row (SVG, like the activity chart) when there are 2+ values in
  the same unit.
- Menu: "Download key figures (CSV)" for the current Trusts or Companies list: one line per company, period and
  figure (company, ticker, LEI, period end, period type, figure, value, unit, filing URL, saved at).
- Read-only on the page.

### 6. Security
- Writes are opt-in (`MCP_ALLOW_WRITES`), use the existing header token and Anthropic IP check, only add or
  supersede figure rows, and can't touch the watchlist or delete. Old values are kept.
- `get_document` fetches only FCA artefact URLs, without following redirects, with a size cap and timeout.
- All inputs are validated server-side; figures are rendered through `escapeHtml`; CSV cells use the existing
  `toCsvField`.

## Out of scope
Editing figures on the page; PDF conversion; other sources; extraction on the server; summaries, reviews or tags.

## Testing
- Unit: URL allow-list (host, scheme, port, path, lookalike hosts); HTML to text; PDF and other types refused;
  `save_figures` validation (kind-specific ids, units, dates, extras cap, watchlist membership); replace keeps the old
  row; `get_figures` current vs history; tools hidden without `MCP_ALLOW_WRITES`; no database → clear error.
- Browser: history page shows the table, links and a trend line from a fake `/api/figures`; CSV download.
- Store: against a local Postgres when available (as the other store tests).

## Risks
- Extraction quality is Claude's: a wrong figure is stored as given. Mitigation: each value links to its filing and
  old values are kept.
- Figures in full annual reports (PDF only) can't be read until PDF conversion is added.
- Units vary across companies (Shell reports in US dollars), so trend lines only join values with the same unit.
