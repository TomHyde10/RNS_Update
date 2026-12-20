# SDE — history-layout (ADR-016)
Built as specified, all 13 review items:
- `style.css`: `.feed-pane > *` max-width 64rem; `.tag` right-aligned pill only; `--tag-other`/`.tag-other` removed; `#status` inside filter row (margin-left:auto); `#history-exit` hidden ≥900px; Group filter under heading with bottom border; `.add-button`; `.tab-count`; thin scrollbars; chart cursor/hover.
- `index.html`: `#history-lei` removed; `#status` moved into `.feed-controls`; group label moved to top; "+ Add".
- `app.js`: `monthKey()`; chart fixed size, labels every third month (3-letter), "Last 12 months: N filings", bars `data-month` → click scrolls the month's `.feed-group` into view; headings carry `data-month` in history mode; row `title` = category, tag only when chip ≠ other (empty `.tag-none` keeps the desktop grid column); title shows name + ticker, LEI in tooltip; tab count "· N"; Portfolio chip claims `Geographical Distribution`; stale comment fixed.
Deviation: scroll target is the heading's parent section, not the sticky heading (browsers scroll to a stuck heading's current position).
Tech debt: none new. Category of Other rows now only on hover (accepted in ADR-016).
