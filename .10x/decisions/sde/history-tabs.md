# SDE — history-tabs (ADR-013)

Built 2026-12-20, as planned:
- `index.html`: `#history-tabs` (role=tablist) in the header; `#history-figures` (role=tabpanel) moved after `#feed`.
- `app.js`: `FIGURE_GROUPS` replaces `FIGURE_ORDER`; `renderHistoryFigures()` renders tabs + grouped table (one
  `<tbody>` per group, `scope=colgroup` heading row), muted "–" for missing values, `.figures-latest` on the newest
  column; `historyTab {lei, tab}` resets to Filings on a new trust; `selectHistoryTab()`; click + ArrowLeft/Right.
  `renderHistoryHeader()` now calls `renderHistoryFigures()` on exit too, so `.show-figures` is cleared.
- `style.css`: tabs; `.feed-pane.show-figures` hides controls/status/new/feed; figures panel `flex:1; overflow:auto`;
  sticky thead; zebra; group rows; newest column bold. Old `.figures-scroll` wrapper dropped.
Deviation: none. Tech debt: tab not kept in the URL (out of scope).
