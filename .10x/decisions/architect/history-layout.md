# Architect — history-layout
- Frontend-only change; ADR-016. No new modules.
- Row: tag rendered only when `chipFor(category) !== 'other'`; `<li title=category>` for every row.
- `#status` lives inside `.feed-controls`; the `.show-figures > .status` rule becomes redundant (parent hidden).
- Chart bars carry `data-month="YYYY-M"`; month headings in history mode carry the same key; click handler is delegated on `#history-activity`.
- Failure mode: no heading for that month (filtered or empty) → click is a no-op.
