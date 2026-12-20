# History layout refinement — design (approved 2026-12-20)

Source: `.10x/reviews/2026-12-20-history-layout-ux-review.md` (13 issues). User approved covering all 13, including dropping the tag on Other rows.

## Scope (frontend only: style.css, index.html, app.js; no server or data change)
| # | Change |
|---|--------|
| 1 | Feed pane content capped at 64rem, left-aligned (history and main feed). |
| 2, 7 | Rows show a tag only when the row's chip is not `other`; always an outlined pill. Other rows: no tag; category in the row's `title` tooltip. Search still matches category. |
| 3 | Trust chip Portfolio also claims `Geographical Distribution`. |
| 4, 11 | Name + ticker on one line; LEI (and "not in your watchlist") in the name's tooltip, separate line removed. `#status` moves into the filter row, right-aligned. |
| 5 | Activity chart left-aligned, fixed width; 3-letter month labels every third month; clicking a bar scrolls the list to that month's heading. |
| 6 | Chart label: "Last 12 months: N filings". |
| 8 | Key figures count: plain muted text "Key figures · 26", not the accent badge. |
| 9 | "← All trusts" hidden above 900px; shown on narrow screens. |
| 10 | Group filter moved under the Watchlist heading; "+" button reads "+ Add". |
| 12 | Thin scrollbars on watchlist list, feed, figures. |
| 13 | Stale "365 days" comment corrected. |

## Not in scope
Category taxonomy beyond the one Portfolio addition; company (operating) chips; key figures table layout.

## Edge cases
- Bar for a month with 0 filings, or a month whose filings are all filtered out by a chip: click does nothing (no heading to scroll to).
- Status on narrow screens wraps under the chips (filter row already wraps).
- Feed-pane error/empty messages still centred within the capped width.

## Testing
`npm test` (frontend Playwright tests updated for moved/renamed elements); screenshots at 1910px and 390px.
