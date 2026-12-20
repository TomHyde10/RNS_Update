# Senior engineer — history-tabs (ADR-013)

- Render tab bar inside `renderHistoryFigures()` (it already knows the row count) into `#history-tabs` in the header.
- `applyHistoryTab()` called from `renderHistoryFigures()` and wherever `history-header` is shown/hidden.
- Newest column = first data column (rows are newest-first); mark with a class on th/td.
- Group heading row: `<tr class="figures-group"><th colspan=N scope="colgroup">`.
