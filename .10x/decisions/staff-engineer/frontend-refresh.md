# frontend-refresh — Staff Engineer (2026-12-19)
- Stay in one `app.js` (server's STATIC_FILES is an explicit list); delete removed sections rather than comment them out.
- Escape everything with the existing `escapeHtml`/`safeHref`; no new innerHTML without them.
- Reuse existing localStorage keys where meaning is unchanged; leave dead keys in users' browsers (harmless).
- CSS: keep the existing custom properties/theme variables; remove rules for deleted elements.
- Frontend test: Playwright against the real server with stubbed NSM, in `test/`, run by `npm test`.
