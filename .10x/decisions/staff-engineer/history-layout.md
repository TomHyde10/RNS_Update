# Staff engineer — history-layout
- Follow existing patterns: template strings + `escapeHtml`, CSS variables, the 900px breakpoint.
- No new colours; tag pill uses `currentColor` border as today.
- Keep the `aria-live` on `#status`; keep tab roles unchanged; bars get `role=button`-free SVG `<rect>` with `<title>` plus `cursor:pointer` (mouse affordance only — the list headings remain the keyboard path).
