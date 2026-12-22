# DBA — index

Postgres, optional in code (`DATABASE_URL`); **set in production on Northflank** (user-confirmed 2026-12-19), so cache, shared watchlist, seen tracking, digests and push all persist. TLS verified by default (`DATABASE_SSL_CA`, `DATABASE_SSL_VERIFY`).
No migration tool: each module runs `CREATE TABLE IF NOT EXISTS` and additive `ALTER TABLE ... ADD COLUMN IF NOT EXISTS` on first use.

| Table | Module | Key | Notes |
|-------|--------|-----|-------|
| `nsm_cache` | lib/cacheStore.js | lei | items JSONB, size INT (depth key, ADR-003), fetched_at |
| `watchlist_companies` | lib/watchlistStore.js | lei | name, enabled, group (via ALTER) |
| `seen_reports` | lib/seenStore.js | key | seen_at |
| `notification_subscriptions` | lib/subscriptionStore.js | id | email, frequency, prefs JSONB, last_sent_at (+ALTERs) |
| `push_subscriptions` | lib/pushStore.js | endpoint | auth, leis/categories JSONB, keyword |
| `gilt_plans` | *(none — orphaned)* | id | User decided to drop it (2026-12-19). Pending: one-off backup, then `DROP TABLE IF EXISTS gilt_plans;` via `northflank forward addon` + psql. |

Schema/migration approach above is [DISCOVERED]: no migration tool.
Backups: see `decisions/sre/backups.md` (Northflank scheduled native dumps).
ADR-006 (2026-12-19): `nsm_cache` is read once per company after a restart, then served from memory; items stored with 11 fields only and pruned past 5 years. Old rows are cleaned on load and rewritten slim on their next refresh. Every pool has an `error` listener (S9).

- `company-tickers.md` — ticker per company (ADR-009), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `figures-overwrite.md` — history purge on startup (ADR-015), 2026-12-20
- `as-written-statements.md` — statements as printed, ESEF builder + Claude (ADR-024), 2026-12-21
- `build-log.md` — persistent build log + MCP get_build_log (ADR-029), 2026-12-21
- [data-integrity](data-integrity.md) — price_unavailable table (ADR-040)
