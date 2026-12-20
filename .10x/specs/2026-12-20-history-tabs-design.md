# History tabs and readable key figures — design

**Date:** 2026-12-20 · **Feature slug:** `history-tabs` · **ADR:** 013 · **Status:** approved by user

## Problem
1. On a trust's history page the filings list disappears. `.feed-pane` is a fixed-height flex column; the
   history header (with the key-figures table inside it) is `flex: 0 0 auto`, so a long table (Merchants: 22 rows)
   takes all the height and `.feed` (`flex: 1; min-height: 0`) shrinks to zero.
2. The key-figures table is one undivided list of 22 rows: hard to scan.

## Design (user choices: "Tabs", "Grouped sections")
- History page gets a tab bar under the activity chart: **Filings | Key figures (N rows)**.
  - Shown only when the trust has saved figures. Filings is the default and is reset on every trust change.
  - ARIA tabs: `role=tablist`, `role=tab` buttons with `aria-selected` + `aria-controls`, panels with `role=tabpanel`.
  - Filings tab: chips, period select, status, new-since-last-visit and feed as today.
  - Key figures tab: those are hidden; `#history-figures` moves out of the header into `main` as a sibling of the
    feed, takes the remaining height (`flex: 1; overflow: auto`), thead sticky.
- Table groups (a group heading row appears only if one of its figures has a value):
  - Trust: Valuation (NAV per share, share price, discount) · Returns (NAV TR, share price TR) · Income (dividend
    per share) · Costs & gearing (gearing, ongoing charge).
  - Company: Results (revenue, operating profit, pre-tax profit, EPS) · Shareholder returns (dividend per share) ·
    Balance sheet (net debt).
  - Extras: "Other reported figures", alphabetical.
- Empty cell: muted "–" (aria-label "No value"). Newest period column bold. Zebra rows. Labels don't wrap.
- Unchanged: CSV export, trend lines, value links to source filing, data API.

## Out of scope
Remembering the tab (URL or storage); change-vs-prior columns; renaming/merging extras.

## Testing
Browser test (`test/frontend.test.js`): with figures, Filings tab is selected and the feed has non-zero height;
Key figures tab shows the table with group headings and hides the feed; switching trust resets to Filings;
without figures no tab bar. Existing figures tests updated for the new markup.
