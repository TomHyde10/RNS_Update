# SRE: frontend-refresh (ADR-008)

- Load: the feed now fetches every type (`all=1`) for the chosen days, default
  30 (was 7). Served from the per-LEI cache, so NSM calls don't increase; responses
  are larger but gzip-compressed.
- History mode loads 365 days for one trust: one cached request.
- Watch after deploy: Northflank logs for `/api/reports` errors or slow responses.
- If the page breaks: check the browser console first (the suite asserts none on
  load), then roll back per `decisions/devops/frontend-refresh.md`.
