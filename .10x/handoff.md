# Handoff

**From:** SDE + Security (mcp-auth delivered) — 2026-12-19
**To:** User

ADR-007 is live and the connector has been re-added and verified. For reference, the connector is:
URL `https://rns.tomhyde.co.uk/mcp`, header `Authorization: Bearer <MCP_TOKEN>`.
If every MCP call returns 403, the Northflank logs show `MCP request refused: <ip>`;
set `MCP_ALLOWED_IPS=any` to switch the IP check off.

Still parked: backup schedules, `gilt_plans` drop, Murray International LEI.
