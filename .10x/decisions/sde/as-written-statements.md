# SDE — as-written-statements (ADR-024), 2026-12-21

## Built
- `lib/esef.js` rewritten: `buildStatements` rebuilds income, balance sheet and cash flow as printed from an ESEF zip
  (presentation role → first run of tables mostly that role's facts → printed rows, labels, signs; calc linkbase → totals,
  `sum_of` / `minus`). Columns = period + dimension members; single-line breakdown members fold into the plain column.
- Converted-PDF reports (no `<table>`, text placed by CSS `xNN`/`yNN` classes, e.g. Tesco 2022/23): each page is read as a
  table, rows = text sharing a baseline, cells ordered by left position, split at spacer spans.
- Cash flow balances: a row is read as all openings or all closings (whichever places more facts), so prior-year closing
  cash no longer collides with this year's opening (bug found in every build, fixed).
- A concept printed twice (opening/closing cash) is a calc total on its last row only.
- `lib/reportedStatements.js`: validation + `checkSums` for statements Claude sends.
- `lib/statementsStore.js`: `reported_statements`; old `filing_statements` / `adjustment_rules` dropped.
- MCP: `get_extraction_plan`, `build_statements`, `save_statements`, `get_statements`; old template/rules tools removed.
- Page: Key figures tab shows saved statements as printed, filing picker, warnings.
- Removed: `lib/statements.js`, `lib/prices.js`, `lib/pricesStore.js` and their tests (template, bridge, ratios, valuation).

## Deviations / debt
- shortcut: trailing 1–2 digit note numbers are stripped from converted-PDF labels (word-spaced, no tag); a real label
  ending in a small number would lose it.
- shortcut: text inside pdf2htmlEX clip boxes (class `c`) is skipped (box-relative positions).
- Peak memory per build 120–340 MB (Shell 2025 zip 57 MB is the largest seen). Reduced 2026-12-21 to 86–168 MB (see esef-memory.md).
- Half-year interims filed under "Miscellaneous" are not in the plan (noted in the tool description).
