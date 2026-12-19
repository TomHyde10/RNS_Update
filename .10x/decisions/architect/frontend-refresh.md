# frontend-refresh — Architect (2026-12-19)
See ADR-008. Components in app.js: data (watchlist, seen, push, subscriptions — kept), state (`state = {trust, type, days, q, group}` ↔ URL), load (`loadFeed()` → `/api/reports?…&all=1`), derive (`visibleFilings()`, `unseenCounts()`), render (`renderWatchlist()`, `renderFeed()`, `renderStatus()`), menu/overlays (kept windows: notifications, add/edit companies, diagnostics, notify-email).
Failure modes: feed fetch fails → inline retry, watchlist still works; seen save fails → console only; partial NSM failure → status note.
