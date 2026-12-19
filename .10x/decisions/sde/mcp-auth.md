# mcp-auth — SDE (2026-12-19)

Built per ADR-007.
- `lib/mcpServer.js`: `ANTHROPIC_OUTBOUND`, `ipAllowed(ip, list)` (net.BlockList;
  IPv4-mapped IPv6 normalised; invalid entries ignored; `any` disables),
  `requestToken(headers)` (Bearer or X-Api-Key).
- `server.js`: MCP route is now exact `/mcp` (or `/mcp/`): IP check → 403 +
  `MCP request refused:` log; token check → 401 `WWW-Authenticate: Bearer`.
  `/mcp/<token>` falls through to Basic Auth.
- Tests (`test/mcpServer.test.js`): wrong/missing token, X-Api-Key, URL token
  rejected, outside IP 403, forged left-hand X-Forwarded-For 403,
  `MCP_ALLOWED_IPS` override and `any`, `ipAllowed` unit cases.
- Docs: README MCP section, env table, `.env.example`; README days limit
  corrected to 1-1825.
Deviation: none. Tech debt: Anthropic ranges are hard-coded defaults; if
Anthropic adds ranges the user must set `MCP_ALLOWED_IPS`.
