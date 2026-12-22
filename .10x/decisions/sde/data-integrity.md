# SDE — data-integrity (ADR-040)
- `lib/integrity.js` (report, live checks), `priceStore.gaps`/`markUnavailable`, `prices.update({ fillGaps })`,
  `prices.check`, `checkNsm`, `/api/integrity`, `/api/integrity/request`, the window in `app.js`.
- `refreshFailed` is in memory: a restart refreshes everything anyway.
- Limit: the gap query takes about 0.8 s for 367 companies over 5 years; several seconds right after a bulk load.
