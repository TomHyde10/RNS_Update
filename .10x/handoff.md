# Handoff

**From:** SDE + Security (mcp-auth delivered) — 2026-12-19
**To:** User

ADR-007 is live. The old connector URL no longer works. Re-add the connector:
URL `https://rns.tomhyde.co.uk/mcp`, header `Authorization: Bearer <MCP_TOKEN>`.
If every MCP call returns 403, the Northflank logs show `MCP request refused: <ip>`;
set `MCP_ALLOWED_IPS=any` to switch the IP check off.

Still parked: backup schedules, `gilt_plans` drop, Murray International LEI.
