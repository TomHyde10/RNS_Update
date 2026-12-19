# DevOps — operating-companies (ADR-011)

- Northflank build-on-push from `main`; no new env vars; the `kind` column is added on startup.
- Rollback: redeploy the previous commit; the extra column is ignored by older code.
- Live check: MCP `list_companies` shows `kind`; page shows the Trusts | Companies switch.
