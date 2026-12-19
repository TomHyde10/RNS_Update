# Optimisation and security review — 2026-12-19

**Scope:** the whole RNS app as deployed (server.js, lib/, app.js, index.html, sw.js), single persistent Node process on Northflank, Postgres set, `APP_PASSWORD` set, MCP on.
**Method:** read the server and libraries in full, scanned every `innerHTML` in app.js for unescaped values, ran `npm audit`, and reproduced findings against a local server and the live NSM API.
**Status:** all findings fixed on 2026-12-19 (user chose "fix everything"), plus S9, found while verifying. See "Outcome" at the end.

Severity is for this deployment: one user, behind Basic Auth, on the public internet.

## Security and reliability

| # | Severity | Finding | Evidence | Suggested fix |
|---|---|---|---|---|
| S1 | **High** | **Any error that escapes a request handler crashes the whole server.** The handler is `async` and nothing catches its rejections, so Node exits. Two confirmed triggers: (a) NSM answering 200 with something that isn't JSON (e.g. a block page) — `fetchPage` calls `response.json()` outside any `try`, so **one ordinary page load takes the site down**; (b) a malformed `%` sequence in `/api/subscriptions/<id>` (`decodeURIComponent` throws; needs login). | Reproduced locally: both end with `process exit code 1`. | Wrap the handler body in one `try/catch` that returns 500; move `response.json()` inside `fetchPage`'s error handling. |
| S2 | Medium | **No timeout on NSM requests.** A hung NSM holds page loads for up to Node's default 300 s, and the digest/push scheduler `await`s the same calls, so it stalls too. | `fetch(NSM_SEARCH_URL, …)` has no `signal`. | `signal: AbortSignal.timeout(20000)`. |
| S3 | Medium | **No brute-force protection on the login.** Basic Auth failures aren't counted or slowed, so the password can be guessed as fast as the server answers. Safe only while `APP_PASSWORD` is long and random. | `checkBasicAuth` has no state. | Per-IP failure counter with a short lockout (in memory is enough). |
| S4 | Low | **Request bodies have no size limit.** `readJsonBody` appends chunks without a cap, so a logged-in user or the MCP token holder can exhaust memory. Unauthenticated requests can't reach it. | `raw += chunk` | Stop at 1 MB and return 413. |
| S5 | Low | **No security headers.** No `X-Content-Type-Options`, `X-Frame-Options`/`frame-ancestors`, `Referrer-Policy` or HSTS. | Response headers are only `Content-Type`. | Add those four to every response. |
| S6 | Low | **Push subscription endpoint is any URL.** The server later POSTs to it, so a logged-in user could make the server call internal or arbitrary addresses. | `/api/push/subscribe` only checks it's a string. | Require `https:`. |
| S7 | Low | **RSS feed links use `http://` and the request's Host header.** Behind Northflank's TLS the links are wrong (`http`), and the host comes from the client. | `` `http://${req.headers.host}/` `` | Use `APP_URL` when set. |
| S8 | Low | **Database error text is returned to the browser** (`Failed to … : <pg message>`). | Several routes. | Log the detail, return a generic message. Optional for a single-user app. |

**Checked and fine:** every `innerHTML` value in app.js is escaped or a fixed string, and links pass through `safeHref`; JSON-only POSTs block cross-site form posts; Basic Auth and MCP token comparisons are constant-time; the MCP token is checked before any body is read; `/api/notify` rebuilds emails from NSM data, not client input; `npm audit`: 0 vulnerabilities. Email digest links aren't scheme-checked, but the URLs come from the FCA, so not listed.

## Optimisation

| # | Impact | Finding | Evidence | Suggested fix |
|---|---|---|---|---|
| O1 | **High** | **Every page load reads the whole cache from Postgres twice.** `/api/reports` and `/api/due-dates` each read all 21 companies' cached rows. Since the 5-year due-date window and paging, those rows hold ~18,900 filings, **12.7 MB of JSON**, parsed on every request. Every 10 minutes each row is also rewritten in full. | Measured against live NSM: 18,873 stored filings, 12.7 MB. | (a) Keep an in-memory copy in front of Postgres (the process is persistent), so Postgres is only read on startup. (b) Store only the 11 fields the app uses: 12.7 → 6.1 MB. |
| O2 | Medium | **No compression.** `/api/reports` for 365 days returns 1.1 MB; gzip makes it 119 KB. Static files (180 KB) are also sent uncompressed. | Measured. | gzip with Node's built-in `zlib` when the browser accepts it. |
| O3 | Low | **Static files are re-read from disk on every request and sent with no caching headers**, so the browser re-downloads 180 KB each visit. | `fs.readFile` per request, no `Cache-Control`/`ETag`. | Read once at startup; send an `ETag` and answer 304. |
| O4 | Low | **The main report list carries `scannedItems`** (93% of its payload), which only the debug panel and the per-company history use. | 1,025,810 of 1,104,912 bytes at 365 days. | Leave out unless asked for. Mostly covered by O2. |
| O5 | Low | **Cached rows only ever grow.** Delta merges keep every filing forever. | `mergeItems` never drops items. | Drop items older than the longest window (5 years) on write. |

## Suggested order
1. **S1** (crash) and **S2** (timeout): small, and they stop the site going down because of NSM.
2. **O1** (cache reads): the biggest speed and database win.
3. **O2** (gzip) and **S5** (headers): small, one place each.
4. **S3** (login throttling): worth it unless the password is long and random.
5. The rest when convenient.

## Outcome (2026-12-19)

All 13 findings fixed in commit "Fix all review findings…", plus:

| # | Severity | Finding | Fix |
|---|---|---|---|
| S9 | **High** | **A dropped idle database connection crashed the app.** None of the five `pg` pools had an `error` listener, so when Postgres closes an idle connection (restart, maintenance, failover) Node treats the emitted error as fatal. Found while testing O1 against a real Postgres. | `pool.on('error', …)` logs it in every store; the pool reconnects on next use. Verified: the process survives a forced disconnect. |

One deviation from the plan: S8 was not applied to "Send now" and "Send test". Their errors are configuration messages the user needs ("Email notifications aren't configured"), not database internals; the test now checks the reason is shown.

### Verification
- `npm test`: 141 pass, 1 skipped (needs `TEST_DATABASE_URL`). New `test/hardening.test.js` covers S1, S3–S7, O2–O4 through the real server; `test/fetchReports.test.js` covers trimming and pruning.
- Live NSM, local server: `/api/reports` for 21 companies over 365 days is **3.7 KB** gzipped with `scanned=0` (was 1.1 MB); a repeat request takes 11 ms; 5-year due dates 12.7 KB gzipped, 30 ms when cached; static files gzipped with ETag.
- Real Postgres 16, locally: an old-format row (NAV filing, unused fields) is cleaned when loaded; after a restart the cache loads from Postgres once, then a second request succeeds with the database refusing all connections (served from memory); a forced disconnect no longer crashes the process.
- Not verified here: behaviour behind Northflank's proxy (X-Forwarded-For/Proto values), which S3 and S7 rely on.
