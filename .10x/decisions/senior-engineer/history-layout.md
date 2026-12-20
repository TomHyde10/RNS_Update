# Senior engineer — history-layout
- Tricky part: chart click. Month keys must match between `renderHistoryActivity` and `renderGroups` headings; use `${year}-${month}` from local dates in both.
- `#history-exit` hidden on desktop: test must leave history via the sidebar "All trusts" entry instead.
- Width cap goes on `.feed-pane > *` (max-width) so the pane keeps its scroll container behaviour.
