# Security — history-layout
- Title now uses innerHTML: name, ticker escaped with `escapeHtml`; LEI set via `.title` property (no HTML).
- Row `title` attribute escaped. `data-month` values are numeric from `monthKey()`, used in a querySelector built from our own markup only.
- No new endpoints, inputs or storage. No findings.
