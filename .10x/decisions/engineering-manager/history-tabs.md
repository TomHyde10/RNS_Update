# EM — history-tabs (ADR-013)

1. index.html: tab bar in header; move `#history-figures` after `#feed`.
2. app.js: `FIGURE_GROUPS`, grouped render, empty-dash cells, `historyTab` + `applyHistoryTab`, reset on trust change/exit.
3. style.css: tabs, figures panel flex/scroll, sticky thead, zebra, group rows, newest column.
4. Tests: update figures browser tests; add tab tests. README line.
Estimate: half a day. Risk: exit paths leaving controls hidden.
