# SDE — ticker-sidebar (ADR-017)
- style.css: width cap removed; `--sidebar-width` 104px; `.watchlist` is a size container; `@container watchlist (max-width:160px)` hides heading, `.wide-only` text, × button, visually hides names on `.has-ticker` items, ticker takes the row.
- app.js: key `rns-sidebar-width-v2`, default 104, min 88; items get `has-ticker`, `title` (name / "All trusts"); all-row is `All<span class="wide-only"> trusts</span>` (textContent unchanged).
- index.html: "Group" text wrapped in `.wide-only`.
Known gap: list is sorted by name, so tickers read out of order (CTY, NAIT after TEM). Not in the approved design; raised with user.
