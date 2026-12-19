# DevOps — key-figures (ADR-012)
- Deploy via Northflank build-on-push; table created on first use.
- New optional env var `MCP_ALLOW_WRITES=1` (user sets it on Northflank, then restarts) to offer `save_figures`.
- Claude's connector may need reconnecting/refreshing to see the new tools.
- Rollback: redeploy previous commit; `filing_figures` is ignored by older code. Unset `MCP_ALLOW_WRITES` to stop writes.
