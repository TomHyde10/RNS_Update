# Staff engineer — history-tabs (ADR-013)

- Reuse: `.chip`-style buttons are not tabs; use plain buttons with ARIA tab roles and the existing link/hover tokens.
- `FIGURE_GROUPS` replaces `FIGURE_ORDER` (order = groups flattened) so there is one source of truth; CSV keeps using labels.
- No new dependencies; all markup still built with `escapeHtml`.
