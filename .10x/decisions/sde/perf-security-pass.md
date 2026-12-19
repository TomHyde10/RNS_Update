# perf-security-pass — SDE (2026-12-19)

Built per `decisions/senior-engineer/perf-security-pass.md` and ADR-006.

- `server.js`: handler split into `handleRequest` behind a catch-all (`handleFailure`: URIError → 400, else 500); `readJsonBody` 1 MB cap, Buffer-based, catches async `onBody` rejections; security headers on every response; login throttle; https-only push endpoints; `publicBaseUrl()` for feed links; `sendCompressible`/`sendJson` (gzip ≥1 KB); static files preloaded with gzip + ETag + `Cache-Control: no-cache`; `scanned=0`; generic DB error messages.
- `lib/basicAuth.js`: `clientKey` (rightmost X-Forwarded-For), `retryAfterSeconds`, `recordFailure`, `recordSuccess`; 10 failures / 15 min, map capped at 10,000.
- `lib/fetchReports.js`: NSM timeout 20 s; unreadable JSON → error result; `KEPT_FIELDS`/`slimItem`; `pruneOld` (5 y + 31 d, undated kept); memory-first `readCache`, write-through `writeCache`; `raw` removed from `normalise()`.
- `lib/*Store.js` (5): `pool.on('error')` (S9).
- `app.js`: main list uses `scanned=0`; Diagnostics fetches on open.
- Tests: `test/hardening.test.js` (10), 2 cache unit tests, send-now/send-test assert the reason is shown.

Deviations: S8 kept the detailed message for send-now/send-test (config errors the user needs). Added S9.
Tech debt: `shortcut:` in `lib/basicAuth.js` — throttle keys on the rightmost X-Forwarded-For; a CDN in front would make clients share an allowance.
