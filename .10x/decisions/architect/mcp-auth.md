# mcp-auth — Architect (2026-12-19)

See ADR-007. Request order on `/mcp`: IP allowlist (403) → header token
(401) → POST only (405) → JSON-RPC. All of it stays before Basic Auth in
`server.js`; the check lives in `lib/mcpServer.js` (`ipAllowed`,
`requestToken`). `net.BlockList` (Node stdlib) does the CIDR matching;
IPv4-mapped IPv6 (`::ffff:a.b.c.d`) is normalised first.
