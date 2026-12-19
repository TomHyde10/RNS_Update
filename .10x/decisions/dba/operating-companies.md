# DBA — operating-companies (ADR-011)

- `watchlist_companies.kind TEXT NOT NULL DEFAULT 'trust'`, added with `ADD COLUMN IF NOT EXISTS` at startup: existing
  rows become trusts, no backfill, no index (the table is tens of rows and always read whole).
- `PUT /api/companies` coerces anything but `company` to `trust`.
- `nsm_cache` unchanged in shape; excluded types are filtered on read, so old cached Form 8 rows vanish without a migration
  and are dropped from storage on the company's next rewrite.
- Rollback: the column is harmless to older code (it ignores it).
