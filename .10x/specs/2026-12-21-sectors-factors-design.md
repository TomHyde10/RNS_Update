# Sectors and factors (value, growth, momentum) — design

**Date:** 2026-12-21
**Status:** Approved by the user 2026-12-21; built (see `decisions/sde/sectors-factors.md`)
**Feature slug:** `sectors-factors`

## Goal
Every company on the watchlist carries a GICS sector. Each company gets value, growth, price-momentum and
earnings-momentum figures, calculated by the app from data it already stores, plus a percentile rank within its
sector. These appear in a new Screen view, on the company page, in the sidebar (grouped by sector) and through MCP.

## Decisions taken with the user
- No EODHD Fundamentals plan: everything is calculated by the app (prices from `price_closes`, earnings from the
  ESEF statements in `reported_statements`).
- GICS for every company, trusts included (they fall in Financials).
- Show the raw metrics and a percentile rank per factor within each sector.
- Shown in: Screen table, company page, sidebar grouping, MCP.

## 1. Sectors
- New column `watchlist_companies.sector TEXT NOT NULL DEFAULT ''`. Valid values: the 11 GICS sectors —
  Energy, Materials, Industrials, Consumer Discretionary, Consumer Staples, Health Care, Financials,
  Information Technology, Communication Services, Utilities, Real Estate. Empty = not set.
- `config/sectors.js`: a seed map LEI → sector, drafted by Claude for all current companies. Applied once to
  companies whose sector is empty (never overwrites a saved sector). The user corrects it in Edit companies.
- Edit companies: a sector dropdown per row; export/import carry it. `PUT /api/companies` validates it against the list.
- MCP `add_company` takes an optional `sector`; `list_companies` returns it.
- Trusts: Financials. Consequence accepted: in Financials, trusts and banks/insurers share momentum ranks. If this
  reads badly in use, a later one-line rule can rank trusts only against trusts.

## 2. Data fixes needed first
### 2a. Per-share values with their unit (builder v3)
Statement lines keep printed values, and EPS may be printed in pence or pounds; the unit isn't stored.
- The ESEF builder adds to each line whose fact has a per-share unit: `per_share: { value, currency }`, where
  `value` is the tagged decimal (e.g. 0.452) and `currency` the ISO code from the unit (e.g. GBP).
- `BUILDER_VERSION` goes up by one. Existing statements become "outdated" and the nightly run (and startup targets,
  ADR-036) rebuild them automatically by filing link.
- Statements Claude transcribed (source `claude`) have no `per_share`; their EPS is not used for factors.

### 2b. Exchange rates
Some companies report in USD or EUR while their LSE price is in GBX.
- Each price update also fetches the latest GBP/USD and GBP/EUR closes from EODHD (`eod/GBPUSD.FOREX`,
  `eod/GBPEUR.FOREX`, last 10 days): 2 calls a run. Stored in `price_closes` under those codes.
- Prices are converted to the statement currency: GBX ÷ 100 → GBP, then × the rate. The four listings EODHD quotes
  in USD/EUR (CPG, IHG, BCG, MTLN) use their own currency directly.
- A company whose price or statement currency has no rate gets no value metrics (shown as "—"), not a guess.

## 3. Metrics
Per company, from its latest annual ESEF statement (`period_type = 'annual'`, `source = 'esef'`) and earlier annuals.
Concepts are matched by IFRS name on statement lines:
- Basic EPS: `ifrs-full:BasicEarningsLossPerShare` (its `per_share`).
- Profit attributable to owners: `ifrs-full:ProfitLossAttributableToOwnersOfParent`.
- Equity attributable to owners: `ifrs-full:EquityAttributableToOwnersOfParent` (else `ifrs-full:Equity`).
- Revenue: `ifrs-full:Revenue` (else the first income-statement line whose concept ends in `Revenue`).

| Factor | Metric | Definition |
|---|---|---|
| Value | Earnings yield | EPS ÷ price (both in statement currency). P/E = 1 ÷ earnings yield, shown blank when EPS ≤ 0 |
| Value | Book yield | (Equity ÷ implied shares) ÷ price, where implied shares = profit attributable ÷ basic EPS (needs EPS ≠ 0) |
| Growth | EPS growth | Latest EPS ÷ previous year's − 1; blank when the previous EPS ≤ 0 |
| Growth | Revenue growth | Latest revenue ÷ previous − 1 |
| Growth | 3-year EPS growth | Annualised, when four annuals exist and the oldest EPS > 0 |
| Price momentum | 12-1 month return | Close a month ago ÷ close 12 months ago − 1, split-adjusted |
| Price momentum | 6-month return | Latest close ÷ close 6 months ago − 1, split-adjusted |
| Earnings momentum | EPS acceleration | This year's EPS growth − last year's (percentage points) |
| Earnings momentum | Results reaction | Split-adjusted move from the close before to the second trading day after the latest annual or half-year results filing, minus the median move of all watchlist companies over the same days |

"Latest" means the annual with the newest `period_end`; "previous" the annual about a year earlier
(period_end 300–430 days before). Price is the latest stored close. Split adjustment uses `price_splits` as in ADR-035.

## 4. Ranks
- Each metric is ranked within the company's sector as a percentile (0–100, higher = more of the factor; for value,
  higher yield = cheaper = higher rank).
- A factor's rank is the mean of its available metric ranks. No metric, no rank.
- If fewer than 5 companies in the sector have the metric, it is ranked across the whole watchlist and flagged
  `ranked_across: 'watchlist'`.
- Companies with no sector are ranked across the watchlist.
- Only enabled companies are ranked.

## 5. Calculation and storage
- `lib/factors.js`: pure functions (metrics from statements and closes; ranks), unit-tested.
- Computed in one pass after each price update and after each ESEF build run, held in memory as the latest table,
  and also on demand if none exists (first request after start). No new table: inputs are all in Postgres, and
  367 companies take one query per input.
- `GET /api/factors` → `{ computed_at, sectors: [...], companies: [{ lei, sector, metrics: {...}, ranks: {...},
  as_of: { statement, price } }] }`.

## 6. Where it shows
- **Screen** (new view, header button "Screen"): sortable table — company, ticker, sector, price, P/E, earnings
  yield, book yield, EPS growth, revenue growth, 12-1m, 6m, EPS acceleration, results reaction, and the value,
  growth, momentum (price) and momentum (earnings) ranks. Filters: sector, trusts/companies (the existing kind switch).
  Clicking a row opens the company page. Missing figures show "—" with a tooltip saying why.
- **Company page**: a "Factors" box under the history header with the figures, each factor's rank ("72nd percentile
  in Industrials"), and the statement period and price date used.
- **Sidebar**: a "Group by sector" option beside the existing group filter; companies listed under sector headings.
- **MCP**: `get_factors({ leis?, tickers?, sector?, factor?, top? })` returning the same rows; sorted by the chosen
  factor's rank when `factor` is given.

## 7. Errors and edge cases
- No ESEF statement (all trusts, some companies): momentum only.
- Negative or zero EPS: earnings yield shown (negative), P/E blank; growth from a negative base blank.
- Missing prices (PAC, unlisted): no price-based metrics.
- A statement and price in currencies with no rate: no value metrics.
- Factor calculation failure never blocks the refresh or the page; the Screen shows the last good table and when it
  was computed.

## 8. Testing
- `test/factors.test.js`: each metric (pence vs pounds, USD reporter with FX, negative EPS, missing prior year,
  split inside the momentum window), rank percentiles, small-sector fallback.
- ESEF builder test: `per_share` recorded with value and currency on an EPS line.
- `test/priceStore.test.js`: FX codes stored and read.
- Frontend test: Screen renders, sorts and filters by sector; sidebar groups by sector.
- MCP test: `get_factors` in the tool list and filters.

## 9. Out of scope
Forecasts and estimate revisions, dividend yield, half-year EPS (ESEF annuals only), factor history over time,
AIC sectors for trusts.

## 10. Build order
1. Sector column, seed, Edit companies, MCP fields.
2. Builder v3 `per_share`; FX in the price update.
3. `lib/factors.js` with tests; `/api/factors`.
4. Screen view; company page box; sidebar grouping; MCP `get_factors`.
5. ADR-037, notes, README.
