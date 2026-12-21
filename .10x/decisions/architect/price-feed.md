# Price feed — architecture (ADR-034)

- `lib/priceStore.js`: Postgres table `price_closes`; upsert rows, latest per code, reactions for (code, day) pairs,
  closes for a range. Off without DATABASE_URL.
- `lib/prices.js`: EODHD client and the update run (gap days by bulk, backfill by ticker), status for the jobs panel,
  ticker→code mapping (`JD.`→`JD`, `BT.A`→`BT-A`), filing→trading-day rule.
- `server.js`: runs the update after each FCA refresh (not blocking the splash); `GET /api/prices` (latest per LEI);
  reactions attached to `/api/reports` items as `price`; prices status in `/api/jobs`.
- `lib/mcpServer.js`: `get_prices`.
- `app.js`: sidebar, history header and filing rows show prices.
- Failure: a run that errors records the error and stops; nothing partial is lost (rows upserted per batch).
