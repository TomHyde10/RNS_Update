# Architect — trust-figure-sections (ADR-014)
- Core ids in `lib/figures.js` (server validation + MCP description). Sections/labels/calcs in `app.js` only.
- Calculated rows are pure functions of the rows already fetched; no API or DB change. CSV stays stored data only.
