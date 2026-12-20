# History page layout: UX review (2026-12-20)

Source: user screenshot of Merchants Trust history (Filings tab), ~1910px wide viewport. No code changed.

## High
1. **Row eye-travel.** `.filing` puts title at the left and tag + date at the far right; on a wide screen that is ~1,200px of empty space per row. Rows are hard to read across. Cause: no max content width on the main column.
2. **Tag column repeats the title.** "Director/PDMR Shareholding" / "Directorate change" / "Geographical Distribution" restate the headline. The column adds noise, not information, for `other` categories.
3. **Chip taxonomy doesn't match row labels.** Chips are Results / Dividends / Portfolio / Other, but rows show raw NSM categories. "Top 10 and Geographical Holdings" is filed under Other (`chipFor`), though a user would look under Portfolio.
4. **Vertical space before the first filing.** Back link, title, LEI, chart, tabs, chips and count take ~370px; about 13 filings fit on a 910px-tall screen.

## Medium
5. **Activity chart floats centre.** SVG is `width=100%` with a viewBox and default `preserveAspectRatio`, so it centres, detached from the left-aligned header. Single-letter month labels (J J, M M, A A) are ambiguous; no counts visible without hover; bars not clickable.
6. **Period mismatch.** Chart says "last 12 months", list says "502 filings · last 5 years". Two time frames on one screen without explanation.
7. **Two styles in one tag column.** `tag-other` renders as plain grey text, the others as outlined pills ("Half-year"), so the column reads as two different things.
8. **"Key figures 26" badge** uses the same filled accent pill as the unseen count, so it reads as 26 unread items.

## Low
9. "← All trusts" link duplicates the sidebar's "All trusts" entry.
10. Group filter sits at the bottom of the sidebar, away from the "Watchlist" heading it filters; the "+" button has no label.
11. LEI shown in the header: low value to most readers; could sit behind a tooltip or the Menu.
12. Two adjacent scrollbars (sidebar and feed) with native arrows sit ~20px apart.
13. Stale comment in app.js (~line 1300) says history is 365 days; ADR-010 made it 5 years.
