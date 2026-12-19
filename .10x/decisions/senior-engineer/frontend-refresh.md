# frontend-refresh — Senior Engineer (2026-12-19)
- `all=1`: in fetchReports, `allTypes` makes matchesCategory always true and skips scannedItems; resolveReportQuery passes `all`.
- Removal: grep every require/route/README mention; delete tests with the modules.
- Seen: `markSeen(keys)` adds to the set and saves; link click handler (also middle-click via `auxclick`) calls it before navigation.
- First-visit baseline: if the stored seen set is empty, mark the loaded set seen (existing isBaseline logic).
- Feed grouping: by local calendar day (feed) or month (history); "New since last visit" lists unseen in the current filtered set.
- Names: watchlist name by LEI, fallback FCA name with trailing ";" stripped.
- Keep `notifyNewReports` (browser notifications for new matches on auto-refresh) working off newly arrived unseen filings.
