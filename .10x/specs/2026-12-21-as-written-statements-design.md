# As-written financial statements (extraction step 1) — design

**Date:** 2026-12-21 · **Slug:** `as-written-statements` · **ADR:** 024 · **Status:** approved by user

## Goal
A procedural extraction pipeline. Step 1 stores, per results filing, the income statement, balance sheet and cash
flow exactly as the company printed them. Later steps (mapping to a standard set, adjustments, ratios) are separate
designs built on this stored copy.

## User choices (2026-12-21)
- Source: server rebuilds ESEF annual reports; Claude transcribes the rest (PDF annuals, half-years).
- History: every annual and half-year results filing on the NSM (it starts April 2020), all columns as printed, so
  coverage reaches about FY2019 through comparatives. 10 years accrues over time; no pre-2020 sources.
- Replace the template now: 37-line template, gap-filling, bridge, own rules, ratios, valuation and Yahoo prices go.
- Run by Claude via MCP; operating companies only.

## Stored shape (one row per lei + filing_url, overwrite on resave)
`reported_statements`: lei, filing_url, period_end, period_type (annual|half-year), source (esef|claude), currency,
scale (1|1000|1000000 as printed), statements JSONB, saved_at.
statements = { income, balance, cashflow }, each { title, columns: [{ label, period_end, period_start? }],
lines: [{ label, kind: heading|line|subtotal|total, values: [number|null per column], sum_of?: [line indexes] }] }.
Values signed as printed (brackets = negative), in the printed scale.

## MCP
- `get_extraction_plan(ticker|lei)`: results filings since 2020-04 (annual financial reports, half-year reports,
  final/interim results announcements are listed but annual reports and half-year reports are preferred), each with
  status done | server_can_build (ESEF zip) | claude_must_read, and the period it covers.
- `build_statements(filing_url)`: ESEF only; server parses presentation + label + calculation linkbases and facts.
- `save_statements(...)`: Claude's transcription in the stored shape. Checks: every subtotal/total equals the sum of
  its `sum_of` lines per column within rounding (1 unit per component); refused with the failing line named.
- `get_statements(ticker|lei)`: stored rows.

## Page
Company Statements tab: filing picker (newest first, "FY2025 annual · ESEF"), three statements as printed, both
columns, source link. Scale shown in the header ("£m").

## Removed
lib/statements.js template/bridge/ratios/valuation, ESEF gap filling (mapStatements, anchors), save_adjustment_rules,
lib/prices.js + pricesStore usage, /api/statements valuation fields, tables filing_statements and adjustment_rules
(dropped; empty after the 2026-12-21 wipe). price tables left in Postgres.

## Out of scope
Comprehensive income, changes in equity, parent-company statements, pre-2020 reports, multi-year views, mapping.

## Tests
ESEF builder against a trimmed real Tesco filing (fixture), save_statements arithmetic checks, store round trip
(TEST_DATABASE_URL), browser test of the tab.
