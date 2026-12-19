# perf-security-pass — Senior Engineer (2026-12-19)

Implementation plan for the review's 13 findings (`reviews/2026-12-19-optimisation-security-review.md`), in order:

1. **S1** `server.js`: move the handler body into `handleRequest`; outer wrapper catches any throw → 400 for `URIError`, else 500 (logged). `readJsonBody` wraps `onBody` so async rejections land in the same handler. `fetchPage`: `response.json()` inside try → returns an error result.
2. **S2** `fetchPage`: `signal: AbortSignal.timeout(20000)`.
3. **S4** `readJsonBody`: stop at 1 MB → 413.
4. **S5** every response: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: same-origin`, `Strict-Transport-Security: max-age=31536000`.
5. **S3** `lib/basicAuth.js`: per-client failure counter, 10 failures in 15 min → 429 for 15 min; client = rightmost `X-Forwarded-For` (set by Northflank's proxy) else socket address. Bounded map.
6. **S6** push subscribe: endpoint must parse as `https:` URL.
7. **S7** feed URLs: `APP_URL` if set, else `x-forwarded-proto` + host.
8. **S8** route errors: log detail, return generic text.
9. **O1/O5** (ADR-006) `lib/fetchReports.js`: memory read-through, field trimming, age pruning; drop `raw` from `normalise()`.
10. **O2/O3** gzip for big responses (reports, due-dates, feed, ics, MCP, static); static files read once with ETag + 304.
11. **O4** `scanned=0` omits `scannedItems`; main list uses it; Diagnostics fetches on open.

Tests: crash cases return 5xx/4xx and the server stays up; 413; throttle; https-only push; trimming/pruning; gzip + 304.
