# Security — index [DISCOVERED]

- Auth: optional HTTP Basic Auth (`APP_PASSWORD`), constant-time compare, brute-force throttle, in `server.js` only (ADR-004). Live site has it enabled.
- `/mcp/<token>` bypasses Basic Auth by design; token-in-URL, 404 on mismatch, read-only tools (ADR-001). Token may appear in hosting logs.
- CSRF: JSON-only POST bodies force a CORS preflight that never succeeds.
- Email abuse: without `APP_PASSWORD`, mail only goes to `NOTIFY_EMAIL_TO`; `/api/notify` re-derives content server-side.
- View tokens: AES-256-GCM (`VIEW_TOKEN_SECRET`) hide watchlist from URLs/logs; not access control.
- Secrets: env vars or files under `/etc/secrets`; none committed.
- Review 2026-12-19: `reviews/2026-12-19-optimisation-security-review.md`. All findings S1–S8 fixed, plus S9 (pg pool errors crashed the app). Now: errors can't exit the process; login throttled (10/15 min per client); 1 MB body cap; nosniff/X-Frame-Options/Referrer-Policy/HSTS; push endpoints https only; DB error text not exposed.
- Assumption to recheck if the hosting changes: the throttle trusts the rightmost X-Forwarded-For (one proxy hop).
- 2026-12-19 mcp-auth (ADR-007): MCP token moved from URL to header; callers limited to Anthropic outbound ranges (shared by all Anthropic customers, so the token remains the access control). Live check confirmed the app sees the real client IP, which also confirms the login throttle's assumption.

- `frontend-refresh.md` — feed + watchlist redesign (ADR-008), 2026-12-19
- `operating-companies.md` — trusts and operating companies (ADR-011), 2026-12-19
- `key-figures.md` — key figures via MCP (ADR-012), 2026-12-19
- `history-tabs.md` — Filings | Key figures tabs (ADR-013), 2026-12-20
- `trust-figure-sections.md` — analyst sections, calculated cover (ADR-014), 2026-12-20
- `history-layout` — history page layout refinement (ADR-016), 2026-12-20
- `ticker-sidebar` — ticker-only sidebar, feed fills width (ADR-017), 2026-12-20
- `as-written-statements.md` — statements as printed, ESEF builder + Claude (ADR-024), 2026-12-21
- [ui-redesign](ui-redesign.md) — two read-only endpoints, escaping (ADR-038)
- [data-integrity](data-integrity.md) — no input, capped calls (ADR-040)
- [eu-filings](eu-filings.md) — French and Dutch filings (ADR-041), 2026-12-22
