# Security — history-tabs (ADR-013)

Front-end layout only; no new input, endpoint or data. Group titles are constants; labels, extras names and values
still go through `escapeHtml`, links through `safeHref`. No change to auth or the figures API. No findings.
