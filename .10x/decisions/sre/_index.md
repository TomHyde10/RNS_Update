# SRE — index [DISCOVERED]

- No monitoring, alerting, health endpoint or SLOs.
- Logging: `console.log/error` only (DB failures, NSM cache errors).
- External dependencies that can fail: FCA NSM search (undocumented), Bank of England curve, Resend, push services, Postgres.
- Degradation is built in: partial NSM failure served with `failedLeis`; stale cache served when refresh fails.
- Schedulers run in-process; a restart catches up on due digests at startup.
