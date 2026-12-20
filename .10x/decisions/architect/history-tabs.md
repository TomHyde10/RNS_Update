# Architect — history-tabs (ADR-013)

- Root cause: `.history-header { flex: 0 0 auto }` holds the figures table; `.feed { flex: 1; min-height: 0 }` gets 0px.
- Fix by structure, not CSS caps: `#history-figures` leaves the header and becomes a `main` child after `#feed`.
- One piece of state: `historyTab` ('filings' | 'figures'), reset to 'filings' when `state.trust` changes or history exits.
- `applyHistoryTab()` toggles `hidden` on: feed controls, status, new section, feed (figures tab) vs `#history-figures`.
- Groups are a static table in `app.js` next to `FIGURE_ORDER` (front-end only; no API or DB change).
- Failure modes: figures fetch fails → no tab bar, filings as today.
