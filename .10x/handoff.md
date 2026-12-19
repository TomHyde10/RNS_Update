# Handoff

**From:** SDE/QA/Security → DevOps/SRE · **Feature:** operating-companies (ADR-011) · **Date:** 2026-12-19

Built and pushed to `main`: Trusts | Companies switch, company chips, hidden routine filings, add-by-name
(`/api/lookup`), Form 8 dealing disclosures dropped app-wide, fetches past the register's 10k cap, MCP `kind`.
Notes: `decisions/*/operating-companies.md`; review `reviews/2026-12-19-operating-companies-qa-security.md`.

Next
1. After Northflank deploys: MCP `list_companies` returns `kind`; page shows the switch; add a company by name.
2. Parked user items unchanged: Northflank backup schedules + test restore; `gilt_plans` drop; Murray International LEI.
