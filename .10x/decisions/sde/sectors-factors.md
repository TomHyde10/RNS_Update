# Sectors and factors — what was built (ADR-037)

Spec: `specs/2026-12-21-sectors-factors-design.md`. Commits 038bfd6 (sectors), eab3f16 (builder v3, FX),
767435a (factors, Screen, MCP), 027e6df (continuing EPS).

## Built
- `watchlist_companies.sector`; `config/sectors.js` (11 GICS sectors, a default per LEI for the 343 operating
  companies, trusts → Financials); Edit companies dropdown; import/export; `PUT /api/companies` validates;
  MCP `list_companies` returns and `add_company` takes a sector; sidebar sector filter and Group by sector.
- Builder v3: `per_share: { currency, values: [...] }` on per-share lines. The nightly run rebuilds older statements.
- `prices.updateFx()`: GBPUSD/GBPEUR closes (2 calls a run) into `price_closes`; `missingDays` ignores `.FOREX`.
- `lib/factors.js` (pure `compute`, `load` reads the stores); store queries `factorLines`, `pointCloses`,
  `splitsFor`, `closesAround`, `marketDaily`, `latestResults`.
- `GET /api/factors`; MCP `get_factors`; Screen table; company page Factors box.

## Deviations from the spec
- `per_share` holds a `values` array (one per column), not a single value: statements have several columns.
- The previous year's figures come from any statement's comparative columns (map period_end → figures; the
  newest statement wins), not only from an earlier annual statement.
- Sectors are seeded as a read-time fallback (`sectorOf`), not written once: a blank saved sector follows the file.
- The factor table is cached in `lib/mcpServer.js` (shared by `/api/factors` and `get_factors`).
- EPS: continuing-operations basic EPS where tagged (`ifrs-full:BasicEarningsLossPerShareFromContinuingOperations`),
  else total, compared year on year on the same basis; implied shares use total EPS. Added after the user saw
  odd figures: Unilever 2025 total €4.33 (ice-cream demerger) vs €2.60 continuing; Tesco 2024 total 16.74p
  (Tesco Bank sale) vs 24.80p continuing.
- Missing figures show one generic tooltip, not a per-figure reason.

## Known limits / debt
- Statutory EPS only (ESEF has no adjusted EPS): one-offs still move P/E and growth (BAT 2025 growth +157%).
- Default sectors are a hand draft; uncertain: FVA, FOUR, ATG, COA, CAPD, MTLN, RM, SWC, MKS, GRG.
- `get_factors` filters/sort have no automated test (tool list only).
- Checked against real reports: Tesco, Unilever, BAT only.

## Share splits (2026-12-22)
- Bug: a split after the latest annual report left EPS on the old share count against a post-split price (AEP Plantations, 10-for-1 on 2026-06-25: P/E 0.8, top of value).
- Fix in `annualFigures`: each statement's EPS is divided by the splits after that report's publication date. Not the period end: IAS 33.64 already restates EPS for a split before the accounts are authorised.
- Publication dates come from `cacheStore.filedDates` (nsm_filings, by link), read only for companies with a split. Unknown date: the period end.
- Limit: a consolidation paired with a special dividend (IAS 33.29) is treated like any other split.
