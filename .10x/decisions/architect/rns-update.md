# rns-update — Architect [DISCOVERED]

## Data flow
Browser (`app.js`) → `/api/reports` → `lib/fetchReports.js` → per-LEI NSM search (paged, ADR-003) → cache (`lib/cacheStore.js` Postgres, else in-memory Map) → filter by window/category/keyword → normalised JSON.

## Key components
- `lib/fetchReports.js` — NSM client, cache (TTL + delta fetch + merge), filtering, `findReport` for server-side re-derivation.
- `lib/viewToken.js` — AES-256-GCM tokens so URLs/feeds don't expose LEIs.
- `lib/watchlistStore.js`, `lib/seenStore.js` — shared state when Postgres is set; else browser `localStorage`.
- `lib/dueDates.js` — estimated half-year/annual due dates from 5 years of history.
- `config/watchlist.js` — default companies.

## Failure modes
- NSM failure for all companies → 502; partial failure → `failedLeis`, rest served.
- Delta refresh failure → stale cache served.
- DB read failure → treated as cold cache.
