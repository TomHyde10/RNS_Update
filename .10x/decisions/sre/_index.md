# SRE — index

- [backups](backups.md): Northflank scheduled native dumps, daily/30d + weekly/90d, restore runbook (2026-12-19).

- 2026-12-19: crash paths closed (route errors, unreadable NSM responses, dropped DB connections) and NSM requests time out after 20 s. Errors are logged as `Request failed:` / `Postgres idle connection error:` in the Northflank logs.

## Discovered

- No monitoring, alerting, health endpoint or SLOs.
- Logging: `console.log/error` only (DB failures, NSM cache errors).
- External dependencies that can fail: FCA NSM search (undocumented), Resend, push services, Postgres.
- Degradation is built in: partial NSM failure served with `failedLeis`; stale cache served when refresh fails.
- Schedulers run in-process; a restart catches up on due digests at startup.

- `frontend-refresh.md` — feed + watchlist redesign (ADR-008), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
