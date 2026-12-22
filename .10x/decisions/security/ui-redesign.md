# Security — ui-redesign (ADR-038)
- `/api/chart` and `/api/years` sit behind the app's sign-in, take only a well-formed LEI on the watchlist, and answer
  errors without detail.
- Names, headlines and links are escaped (`escapeHtml`, `safeHref`), in the chart's SVG and tooltip too.
- The font is served by the app: no request leaves for a font host. No new dependency or secret.
