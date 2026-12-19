# mcp-endpoint — SDE (2026-12-19)
- Files: `lib/mcpServer.js` (new), `server.js` (route + `MCP_TOKEN` secret file), `lib/fetchReports.js` (maxAgeMs, paging, NAV filter), `app.js`/`index.html` (NAV options removed), README, `.env.example`, `render.yaml`.
- Tests: `test/mcpServer.test.js`; cache max-age and paging/NAV tests in `test/fetchReports.test.js`.
- Verified live: 5-year Fidelity European search = 2 NSM requests, 23 reports, no NAVs; repeat call served from cache.
- Deviation: none from ADRs. Not done: OAuth; write tools.
