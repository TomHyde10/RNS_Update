# Security — index [DISCOVERED]

- Auth: optional HTTP Basic Auth (`APP_PASSWORD`), constant-time compare; `middleware.js` mirrors it on Vercel. Live site has it enabled.
- `/mcp/<token>` bypasses Basic Auth by design; token-in-URL, 404 on mismatch, read-only tools (ADR-001). Token may appear in hosting logs.
- CSRF: JSON-only POST bodies force a CORS preflight that never succeeds.
- Email abuse: without `APP_PASSWORD`, mail only goes to `NOTIFY_EMAIL_TO`; `/api/notify` re-derives content server-side.
- View tokens: AES-256-GCM (`VIEW_TOKEN_SECRET`) hide watchlist from URLs/logs; not access control.
- Secrets: env vars or files under `/etc/secrets`; none committed (`render.yaml` uses `sync: false` / `generateValue`).
- No formal threat model or audit on record.
